import { getString } from "../utils/locale";
import { mappingTaskGuid } from "./annotations/mapping";
import { FeishuError } from "./feishu/transport";
import type { FeishuTaskStatus, TaskClient } from "./feishu/taskClient";
import type { OAuthService } from "./oauthService";

export type TaskCellKind =
  "todo" | "done" | "loading" | "updating" | "missing" | "needs-auth" | "error";

interface CachedTask {
  kind: "todo" | "done" | "missing" | "error";
  fetchedAt: number;
  completedAt?: string;
  error?: string;
}

export interface TaskStatusDependencies {
  oauth?: Pick<OAuthService, "isAuthorized" | "missingTaskScopes">;
  tasks?: TaskClient;
  resolveTaskGuid?: (item: Zotero.Item) => string | undefined;
  now?: () => number;
  confirm?: (win: Window | null, message: string) => boolean;
  alert?: (win: Window | null, message: string) => void;
  refreshItems?: (itemIDs: number[]) => void;
  refreshAllVisible?: () => void;
}

const FRESH_TTL_MS = 5 * 60 * 1000;
const ERROR_TTL_MS = 60 * 1000;
const FETCH_CONCURRENCY = 4;

export class TaskStatusService {
  private readonly guidCache = new Map<string, string | undefined>();
  private readonly taskCache = new Map<string, CachedTask>();
  private readonly guidItems = new Map<string, Set<number>>();
  private readonly pendingQueue: string[] = [];
  private readonly queuedGuids = new Set<string>();
  private readonly inFlightFetches = new Set<string>();
  private readonly updatingGuids = new Set<string>();
  private activeWorkers = 0;
  private registeredDataKey?: string;
  private notifierID?: string;

  constructor(private readonly deps: TaskStatusDependencies = {}) {}

  get isRegistered(): boolean {
    return Boolean(
      this.registeredDataKey &&
      Zotero.ItemTreeManager.isCustomColumn(this.registeredDataKey),
    );
  }

  register(): void {
    if (this.registeredDataKey) return;
    const namespacedDataKey = taskColumnDataKey();
    if (Zotero.ItemTreeManager.isCustomColumn(namespacedDataKey)) {
      Zotero.ItemTreeManager.unregisterColumn(namespacedDataKey);
    }
    const dataKey = Zotero.ItemTreeManager.registerColumn({
      dataKey: "feishuTaskStatus",
      label: getString("task-status-column"),
      pluginID: addon.data.config.addonID,
      enabledTreeIDs: ["main"],
      defaultIn: ["default"],
      flex: 0,
      width: "34",
      minWidth: 34,
      fixedWidth: true,
      staticWidth: true,
      iconPath: `chrome://${addon.data.config.addonRef}/content/icons/task.svg`,
      showInColumnPicker: true,
      dataProvider: (item) => this.cellData(item),
      renderCell: (index, data, column, _isFirstColumn, doc) =>
        this.renderCell(index, data, column.className, doc),
      zoteroPersist: ["hidden"],
    });
    if (!dataKey) {
      throw new Error("Unable to register Feishu task status column");
    }
    this.registeredDataKey = dataKey;
    this.registerNotifier();
  }

  unregister(): void {
    this.unregisterNotifier();
    if (this.registeredDataKey) {
      Zotero.ItemTreeManager.unregisterColumn(this.registeredDataKey);
      this.registeredDataKey = undefined;
    }
    this.guidCache.clear();
    this.taskCache.clear();
    this.guidItems.clear();
    this.pendingQueue.length = 0;
    this.queuedGuids.clear();
    this.inFlightFetches.clear();
    this.updatingGuids.clear();
  }

  refreshAll(): void {
    this.guidCache.clear();
    this.taskCache.clear();
    this.pendingQueue.length = 0;
    this.queuedGuids.clear();
    this.refreshAllVisible();
  }

  invalidateItem(libraryID: number, itemKey: string, itemID?: number): void {
    this.guidCache.delete(itemCacheKey(libraryID, itemKey));
    if (itemID !== undefined) this.refreshItemRows([itemID]);
  }

  cellData(item: Zotero.Item): string {
    const guid = this.taskGuidForItem(item);
    if (!guid) return "";

    this.trackGuidItem(guid, item.id);

    const oauth = this.oauth();
    if (!oauth?.isAuthorized()) return "";
    if (this.missingScopes().length) return "needs-auth";
    if (this.updatingGuids.has(guid)) return "updating";

    const cached = this.taskCache.get(guid);
    const now = this.now();
    if (cached) {
      const ttl =
        cached.kind === "todo" || cached.kind === "done"
          ? FRESH_TTL_MS
          : ERROR_TTL_MS;
      if (now - cached.fetchedAt >= ttl) {
        this.scheduleFetch(guid);
      }
      return cached.kind;
    }

    this.scheduleFetch(guid);
    return "loading";
  }

  async toggleTask(
    item: Zotero.Item,
    guid: string,
    completed: boolean,
    win: Window | null,
  ): Promise<void> {
    if (this.updatingGuids.has(guid)) return;
    const tasks = this.tasks();
    if (!tasks) return;
    this.trackGuidItem(guid, item.id);
    this.updatingGuids.add(guid);
    this.refreshGuidRows(guid);
    try {
      const updated = await tasks.setTaskCompleted(guid, completed);
      this.storeTask(guid, updated);
    } catch (error) {
      const message = errorMessage(error);
      if (!this.taskCache.has(guid)) {
        this.taskCache.set(guid, {
          kind: "error",
          fetchedAt: this.now(),
          error: message,
        });
      }
      this.alert(
        win,
        getString("task-status-update-failed", { args: { error: message } }),
      );
    } finally {
      this.updatingGuids.delete(guid);
      this.refreshGuidRows(guid);
    }
  }

  async retryFetch(guid: string): Promise<void> {
    this.taskCache.delete(guid);
    this.refreshGuidRows(guid);
    await this.fetchGuid(guid);
  }

  private renderCell(
    index: number,
    data: string,
    columnClassName: string,
    doc: Document,
  ): HTMLElement {
    const view = (doc.defaultView as any)?.ZoteroPane?.itemsView;
    const item = view?.getRow?.(index)?.ref as Zotero.Item | undefined;
    const guid = item ? this.taskGuidForItem(item) : undefined;
    const cached = guid ? this.taskCache.get(guid) : undefined;
    const tooltip = this.tooltipFor(data, cached);
    return renderTaskCell(data, columnClassName, doc, tooltip, () => {
      if (!item || !guid) return;
      void this.handleCellClick(item, guid, data, doc.defaultView);
    });
  }

  private async handleCellClick(
    item: Zotero.Item,
    guid: string,
    currentKind: string,
    win: Window | null,
  ): Promise<void> {
    if (currentKind === "loading" || currentKind === "updating") return;
    if (currentKind === "needs-auth") {
      const scopes = this.missingScopes().join(", ");
      this.alert(
        win,
        getString("task-status-needs-auth", { args: { scopes } }),
      );
      return;
    }
    if (currentKind === "error" || currentKind === "missing") {
      await this.retryFetch(guid);
      return;
    }
    if (currentKind === "todo") {
      await this.toggleTask(item, guid, true, win);
      return;
    }
    if (currentKind === "done") {
      const title = String(item.getField?.("title") || item.key);
      if (
        !this.confirm(
          win,
          getString("task-reopen-confirm", { args: { title } }),
        )
      ) {
        return;
      }
      await this.toggleTask(item, guid, false, win);
    }
  }

  private taskGuidForItem(item: Zotero.Item): string | undefined {
    if (!item || !item.key) return undefined;
    const cacheKey = itemCacheKey(item.libraryID, item.key);
    if (this.guidCache.has(cacheKey)) {
      return this.guidCache.get(cacheKey);
    }
    const resolver = this.deps.resolveTaskGuid || mappingTaskGuid;
    const guid = resolver(item);
    this.guidCache.set(cacheKey, guid);
    return guid;
  }

  private trackGuidItem(guid: string, itemID: number): void {
    if (!Number.isFinite(itemID)) return;
    let ids = this.guidItems.get(guid);
    if (!ids) {
      ids = new Set<number>();
      this.guidItems.set(guid, ids);
    }
    ids.add(itemID);
  }

  private scheduleFetch(guid: string): void {
    if (this.inFlightFetches.has(guid) || this.queuedGuids.has(guid)) return;
    this.queuedGuids.add(guid);
    this.pendingQueue.push(guid);
    this.pumpQueue();
  }

  private pumpQueue(): void {
    while (
      this.activeWorkers < FETCH_CONCURRENCY &&
      this.pendingQueue.length > 0
    ) {
      const guid = this.pendingQueue.shift()!;
      this.queuedGuids.delete(guid);
      this.activeWorkers++;
      void this.fetchGuid(guid).finally(() => {
        this.activeWorkers--;
        this.pumpQueue();
      });
    }
  }

  private async fetchGuid(guid: string): Promise<void> {
    if (this.inFlightFetches.has(guid)) return;
    const tasks = this.tasks();
    if (!tasks) return;
    this.inFlightFetches.add(guid);
    try {
      const task = await tasks.getTask(guid);
      if (!task) {
        this.taskCache.set(guid, {
          kind: "missing",
          fetchedAt: this.now(),
        });
      } else {
        this.storeTask(guid, task);
      }
    } catch (error) {
      if (isAuthScopeError(error)) {
        this.taskCache.set(guid, {
          kind: "error",
          fetchedAt: this.now(),
          error: errorMessage(error),
        });
      } else {
        this.taskCache.set(guid, {
          kind: "error",
          fetchedAt: this.now(),
          error: errorMessage(error),
        });
      }
    } finally {
      this.inFlightFetches.delete(guid);
      this.refreshGuidRows(guid);
    }
  }

  private storeTask(guid: string, task: FeishuTaskStatus): void {
    this.taskCache.set(guid, {
      kind: task.status,
      fetchedAt: this.now(),
      completedAt: task.completedAt,
    });
  }

  private tooltipFor(kind: string, cached?: CachedTask): string {
    switch (kind) {
      case "todo":
        return getString("task-status-todo");
      case "done":
        return getString("task-status-done");
      case "loading":
        return getString("task-status-loading");
      case "updating":
        return getString("task-status-updating");
      case "missing":
        return getString("task-status-missing");
      case "needs-auth":
        return getString("task-status-needs-auth", {
          args: { scopes: this.missingScopes().join(", ") },
        });
      case "error":
        return getString("task-status-error", {
          args: {
            error: cached?.error || getString("sync-status-failed-generic"),
          },
        });
      default:
        return "";
    }
  }

  private oauth():
    Pick<OAuthService, "isAuthorized" | "missingTaskScopes"> | undefined {
    return this.deps.oauth || addon.sync?.oauth;
  }

  private tasks(): TaskClient | undefined {
    return this.deps.tasks || addon.sync?.client?.tasks;
  }

  private missingScopes(): string[] {
    const oauth = this.oauth();
    if (!oauth || typeof oauth.missingTaskScopes !== "function") return [];
    return oauth.missingTaskScopes();
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private confirm(win: Window | null, message: string): boolean {
    if (this.deps.confirm) return this.deps.confirm(win, message);
    return Boolean(win?.confirm(message));
  }

  private alert(win: Window | null, message: string): void {
    if (this.deps.alert) {
      this.deps.alert(win, message);
      return;
    }
    win?.alert(message);
  }

  private refreshGuidRows(guid: string): void {
    const ids = this.guidItems.get(guid);
    if (!ids?.size) return;
    this.refreshItemRows([...ids]);
  }

  private refreshItemRows(itemIDs: number[]): void {
    if (this.deps.refreshItems) {
      this.deps.refreshItems(itemIDs);
      return;
    }
    refreshItems(itemIDs);
  }

  private refreshAllVisible(): void {
    if (this.deps.refreshAllVisible) {
      this.deps.refreshAllVisible();
      return;
    }
    for (const win of Zotero.getMainWindows()) {
      const view = (win as any).ZoteroPane?.itemsView as any;
      if (!view?.tree) continue;
      if (view._rowCache) view._rowCache = {};
      view.tree.invalidate?.();
    }
  }

  private registerNotifier(): void {
    if (this.notifierID) return;
    if (typeof Zotero.Notifier?.registerObserver !== "function") return;
    this.notifierID = Zotero.Notifier.registerObserver(
      {
        notify: (event, _type, ids) => {
          if (!["add", "modify", "delete", "trash"].includes(event)) return;
          const touchedParents: number[] = [];
          for (const rawId of ids) {
            const id = Number(rawId);
            const item = Number.isFinite(id) ? Zotero.Items.get(id) : undefined;
            if (!item) {
              this.guidCache.clear();
              continue;
            }
            if (item.isNote?.()) {
              const parentID = item.parentID;
              if (parentID) {
                const parent = Zotero.Items.get(parentID);
                if (parent) {
                  this.guidCache.delete(
                    itemCacheKey(parent.libraryID, parent.key),
                  );
                  touchedParents.push(parent.id);
                }
              }
            } else if (item.isRegularItem?.()) {
              this.guidCache.delete(itemCacheKey(item.libraryID, item.key));
              touchedParents.push(item.id);
            }
          }
          if (touchedParents.length) {
            this.refreshItemRows(touchedParents);
          }
        },
      },
      ["item"],
      "zotero-feishu-task-status",
    );
  }

  private unregisterNotifier(): void {
    if (!this.notifierID) return;
    if (typeof Zotero.Notifier?.unregisterObserver === "function") {
      Zotero.Notifier.unregisterObserver(this.notifierID);
    }
    this.notifierID = undefined;
  }
}

export function renderTaskCell(
  data: string,
  columnClassName: string,
  doc: Document,
  tooltip = "",
  onClick?: () => void,
): HTMLElement {
  const cell = doc.createElement("span");
  cell.className = `cell ${columnClassName} zotero-feishu-task-cell`;
  if (!isTaskCellKind(data)) return cell;

  cell.title = tooltip;
  const control = doc.createElement("span");
  control.className = `zotero-feishu-task-indicator is-${data}`;
  control.setAttribute("role", "button");
  control.setAttribute("aria-label", tooltip);
  control.setAttribute("tabindex", "-1");
  if (data === "done") control.textContent = "✓";
  else if (data === "todo") control.textContent = "×";
  else if (data === "missing") control.textContent = "−";
  else if (data === "needs-auth") control.textContent = "?";
  else if (data === "error") control.textContent = "!";

  const stop = (event: Event) => {
    event.stopPropagation();
    event.preventDefault();
  };
  control.addEventListener("mousedown", stop);
  control.addEventListener("dblclick", stop);
  control.addEventListener("click", (event) => {
    stop(event);
    onClick?.();
  });

  cell.appendChild(control);
  return cell;
}

function isTaskCellKind(value: string): value is TaskCellKind {
  return (
    value === "todo" ||
    value === "done" ||
    value === "loading" ||
    value === "updating" ||
    value === "missing" ||
    value === "needs-auth" ||
    value === "error"
  );
}

function itemCacheKey(libraryID: number, itemKey: string): string {
  return `${libraryID}:${itemKey}`;
}

function taskColumnDataKey(): string {
  const css = (Zotero.getMainWindow() as any).CSS as typeof CSS;
  return css.escape(`${addon.data.config.addonID}-feishuTaskStatus`);
}

function isAuthScopeError(error: unknown): boolean {
  return error instanceof FeishuError && error.status === 403;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function refreshItems(itemIDs: number[]): void {
  const ids = new Set(itemIDs);
  for (const win of Zotero.getMainWindows()) {
    const view = (win as any).ZoteroPane?.itemsView as any;
    if (!view?.tree) continue;
    for (const id of ids) {
      if (view._rowCache) delete view._rowCache[id];
      const row = view._rowMap?.[id];
      if (row !== undefined) view.tree.invalidateRow(row);
    }
  }
}
