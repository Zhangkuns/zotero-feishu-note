import {
  attachAnnotationImage,
  getAnnotationImages,
  readAnnotationImageBytes,
  removeAnnotationImage,
  type AnnotationImageRef,
} from "./images";
import {
  hasCommentRichText,
  renderCommentMarkdownToFragment,
} from "./commentMath";
import { renderMermaidPreview } from "./mermaidPreview";

const STYLE_ID = "zfn-annotation-images-style";
const CONTAINER_CLASS = "zfn-comment-images";
const MATH_CLASS = "zfn-comment-math";
const MATH_ACTIVE_CLASS = "zfn-math-rendered";
const LIGHTBOX_CLASS = "zfn-comment-lightbox";
const SIDEBAR_CARD_SELECTOR =
  ".annotation[data-sidebar-annotation-id], .annotation[data-annotation-id]";

function sidebarAnnotationKey(card: Element | null | undefined): string | null {
  return (
    card?.getAttribute("data-sidebar-annotation-id") ||
    card?.getAttribute("data-annotation-id") ||
    null
  );
}

const STYLES = `
.comment.${MATH_ACTIVE_CLASS} > :not(.${MATH_CLASS}):not(.${CONTAINER_CLASS}) {
  display: none !important;
}
.comment:not(.${MATH_ACTIVE_CLASS}) > .${MATH_CLASS} {
  display: none;
}
/* The rendered preview sits outside Zotero's scrollable .content editor. */
.annotation-popup .comment.${MATH_ACTIVE_CLASS} {
  max-height: min(50vh, 320px);
  overflow-y: auto;
  overscroll-behavior-y: contain;
}
.${MATH_CLASS} {
  white-space: normal;
  word-break: break-word;
  overflow-wrap: break-word;
  line-height: 1.55;
  cursor: text;
  user-select: text;
  padding: 2px 0;
}
.${MATH_CLASS} > :first-child {
  margin-top: 0;
}
.${MATH_CLASS} > :last-child {
  margin-bottom: 0;
}
.${MATH_CLASS} p {
  margin: 4px 0;
}
.${MATH_CLASS} h1,
.${MATH_CLASS} h2,
.${MATH_CLASS} h3,
.${MATH_CLASS} h4,
.${MATH_CLASS} h5,
.${MATH_CLASS} h6 {
  margin: 6px 0 3px;
  font-weight: 700;
  line-height: 1.35;
}
.${MATH_CLASS} h1 { font-size: 1.28em; }
.${MATH_CLASS} h2 { font-size: 1.18em; }
.${MATH_CLASS} h3 { font-size: 1.1em; }
.${MATH_CLASS} h4 { font-size: 1.04em; }
.${MATH_CLASS} h5 { font-size: 1em; }
.${MATH_CLASS} h6 { font-size: 0.95em; opacity: 0.9; }
.${MATH_CLASS} ul,
.${MATH_CLASS} ol {
  margin: 4px 0;
  padding-left: 1.35em;
}
.${MATH_CLASS} li {
  margin: 2px 0;
}
.${MATH_CLASS} li > p {
  margin: 2px 0;
}
.${MATH_CLASS} li.zfn-md-task-item {
  list-style: none;
  margin-left: -1.1em;
}
.${MATH_CLASS} .zfn-md-checkbox {
  display: inline-block;
  margin-right: 4px;
}
.${MATH_CLASS} blockquote {
  margin: 5px 0;
  padding: 2px 0 2px 9px;
  border-left: 3px solid rgba(128, 128, 128, 0.45);
  opacity: 0.9;
}
.${MATH_CLASS} blockquote > :first-child {
  margin-top: 0;
}
.${MATH_CLASS} blockquote > :last-child {
  margin-bottom: 0;
}
.${MATH_CLASS} hr {
  border: none;
  border-top: 1px solid rgba(128, 128, 128, 0.35);
  margin: 7px 0;
}
.${MATH_CLASS} del,
.${MATH_CLASS} s {
  text-decoration: line-through;
  opacity: 0.78;
}
.${MATH_CLASS} mark {
  background: rgba(255, 213, 79, 0.38);
  padding: 0 2px;
  border-radius: 2px;
}
.${MATH_CLASS} sub,
.${MATH_CLASS} sup {
  font-size: 0.8em;
  line-height: 0;
}
.${MATH_CLASS} .zfn-mermaid-preview img {
  display: block;
  max-width: 100%;
  height: auto;
  margin: 6px auto;
  background: white;
  border-radius: 4px;
}
.${MATH_CLASS} .zfn-md-table-wrap {
  margin: 6px 0;
  max-width: 100%;
  overflow-x: auto;
  border-radius: 4px;
}
.${MATH_CLASS} table.zfn-md-table {
  border-collapse: collapse;
  width: max-content;
  min-width: 100%;
  font-size: 0.92em;
  line-height: 1.45;
}
.${MATH_CLASS} table.zfn-md-table th,
.${MATH_CLASS} table.zfn-md-table td {
  border: 1px solid rgba(128, 128, 128, 0.32);
  padding: 4px 7px;
  text-align: left;
  vertical-align: top;
  max-width: 240px;
  overflow-wrap: break-word;
  word-break: break-word;
}
.${MATH_CLASS} table.zfn-md-table th {
  font-weight: 600;
  background: rgba(128, 128, 128, 0.14);
}
.${MATH_CLASS} table.zfn-md-table tbody tr:nth-child(even) {
  background: rgba(128, 128, 128, 0.05);
}
.${MATH_CLASS} .zfn-math-inline {
  display: inline-block;
  vertical-align: middle;
  line-height: 1;
  margin: 0 1px;
}
.${MATH_CLASS} .zfn-math-inline svg {
  vertical-align: -0.15em;
  max-width: 100%;
}
.${MATH_CLASS} .zfn-math-block {
  display: block;
  text-align: center;
  margin: 6px 0;
  overflow-x: auto;
  overflow-y: hidden;
  max-width: 100%;
}
.${MATH_CLASS} .zfn-math-block svg {
  max-width: 100%;
  height: auto;
}
.${MATH_CLASS} code.zfn-comment-inline-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.9em;
  padding: 1px 4px;
  border-radius: 3px;
  background: rgba(128, 128, 128, 0.18);
}
.${MATH_CLASS} pre.zfn-comment-code-block {
  margin: 6px 0;
  padding: 8px 10px;
  border-radius: 6px;
  background: rgba(128, 128, 128, 0.14);
  overflow-x: auto;
  white-space: pre;
  font-size: 0.9em;
  line-height: 1.45;
}
.${MATH_CLASS} pre.zfn-comment-code-block code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  white-space: pre;
}
.${MATH_CLASS} a {
  color: #1677ff;
  text-decoration: underline;
  cursor: pointer;
}
.${CONTAINER_CLASS} {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
  padding-top: 4px;
}
.${CONTAINER_CLASS} .zfn-img-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  max-width: 100%;
  border-radius: 6px;
  overflow: hidden;
  border: 1px solid rgba(128, 128, 128, 0.25);
  background: rgba(128, 128, 128, 0.06);
}
.${CONTAINER_CLASS} .zfn-img-thumb {
  display: block;
  max-width: 220px;
  max-height: 120px;
  width: auto;
  height: auto;
  object-fit: contain;
  cursor: zoom-in;
}
.${CONTAINER_CLASS} .zfn-img-del {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 18px;
  height: 18px;
  border: none;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.65);
  color: #fff;
  font-size: 12px;
  line-height: 18px;
  text-align: center;
  padding: 0;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.15s ease;
}
.${CONTAINER_CLASS} .zfn-img-wrap:hover .zfn-img-del {
  opacity: 1;
}
.${LIGHTBOX_CLASS} {
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.78);
  padding: 24px;
  cursor: zoom-out;
}
.${LIGHTBOX_CLASS} img {
  max-width: 92vw;
  max-height: 90vh;
  object-fit: contain;
  border-radius: 6px;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.45);
  background: #fff;
}
`;

interface ReaderBinding {
  reader: any;
  win: Window;
  doc: Document;
  observer: MutationObserver;
  dataUrls: Map<string, string>;
  editingComments: WeakSet<Element>;
  onPaste: (event: ClipboardEvent) => void;
  onFocusIn: (event: FocusEvent) => void;
  onFocusOut: (event: FocusEvent) => void;
  onInput: (event: Event) => void;
  onUnload: () => void;
  renderTimer?: ReturnType<typeof setTimeout>;
  pasting: boolean;
}

export class AnnotationImageReader {
  private readonly bindings = new Map<Window, ReaderBinding>();
  private notifierID?: string;
  private toolbarHandler?: (event: any) => void;
  private scanTimer?: ReturnType<typeof setInterval>;
  private alive = false;

  register(): void {
    if (this.alive) return;
    this.alive = true;

    this.toolbarHandler = (event: any) => {
      if (this.alive && event?.reader) {
        this.attachReader(event.reader);
      }
    };
    try {
      Zotero.Reader.registerEventListener(
        "renderToolbar",
        this.toolbarHandler,
        addon.data.config.addonID,
      );
    } catch (error) {
      ztoolkit.log("Failed to register reader toolbar listener", error);
    }

    this.notifierID = Zotero.Notifier.registerObserver(
      {
        notify: (event, type, ids) => {
          if (!this.alive) return;
          if (type === "tab" && (event === "add" || event === "select")) {
            this.scanReaders();
            return;
          }
          if (type === "item" && (event === "modify" || event === "add")) {
            for (const id of ids) {
              const item = Zotero.Items.get(Number(id));
              if (item?.isAnnotation()) {
                this.scheduleRenderAll();
                break;
              }
            }
          }
        },
      },
      ["tab", "item"],
      "zotero-feishu-annotation-images-ui",
    );

    this.scanReaders();
    this.scanTimer = setInterval(() => {
      if (this.alive) this.scanReaders();
    }, 3000);
  }

  unregister(): void {
    this.alive = false;
    if (this.scanTimer) {
      clearInterval(this.scanTimer);
      this.scanTimer = undefined;
    }
    if (this.notifierID) {
      Zotero.Notifier.unregisterObserver(this.notifierID);
      this.notifierID = undefined;
    }
    if (this.toolbarHandler) {
      try {
        (Zotero.Reader as any).unregisterEventListener?.(
          "renderToolbar",
          this.toolbarHandler,
        );
      } catch {
        // Ignore if already unregistered on shutdown.
      }
      this.toolbarHandler = undefined;
    }
    for (const win of [...this.bindings.keys()]) {
      this.detachWindow(win);
    }
  }

  private scanReaders(): void {
    const readers: any[] = (Zotero.Reader as any)._readers || [];
    for (const reader of readers) {
      this.attachReader(reader);
    }
  }

  private attachReader(reader: any): void {
    const win: Window | undefined = reader?._iframeWindow;
    const doc: Document | undefined = win?.document;
    if (!win || !doc || !doc.body || this.bindings.has(win)) return;

    try {
      if (!doc.getElementById(STYLE_ID)) {
        const style = doc.createElement("style");
        style.id = STYLE_ID;
        style.textContent = STYLES;
        (doc.head || doc.documentElement)?.appendChild(style);
      }

      const chromeWin = Zotero.getMainWindow() as any;
      const ObserverCtor = chromeWin?.MutationObserver || MutationObserver;

      const binding: ReaderBinding = {
        reader,
        win,
        doc,
        dataUrls: new Map(),
        editingComments: new WeakSet(),
        pasting: false,
        observer: new ObserverCtor(() => {
          this.scheduleRender(binding);
        }),
        onPaste: (event: ClipboardEvent) => {
          void this.handlePaste(binding, event);
        },
        onFocusIn: (event: FocusEvent) => {
          const target = this.eventElement(event.target);
          const commentEl = target?.closest(".comment");
          if (
            commentEl &&
            !commentEl.classList.contains(MATH_ACTIVE_CLASS) &&
            !target?.closest(`.${MATH_CLASS}`)
          ) {
            binding.editingComments.add(commentEl);
          }
        },
        onFocusOut: (event: FocusEvent) => {
          const target = this.eventElement(event.target);
          const commentEl = target?.closest(".comment");
          if (!commentEl) return;
          setTimeout(() => {
            if (!this.alive || !this.bindings.has(win)) return;
            const active = doc.activeElement;
            if (!active || !commentEl.contains(active)) {
              binding.editingComments.delete(commentEl);
              this.scheduleRender(binding);
            }
          }, 50);
        },
        onInput: (event: Event) => {
          const target = this.eventElement(event.target);
          const commentEl = target?.closest(".comment");
          if (commentEl) {
            binding.editingComments.add(commentEl);
            commentEl.classList.remove(MATH_ACTIVE_CLASS);
          }
        },
        onUnload: () => {
          this.detachWindow(win);
        },
      };

      doc.addEventListener("paste", binding.onPaste, true);
      doc.addEventListener("focusin", binding.onFocusIn, true);
      doc.addEventListener("focusout", binding.onFocusOut, true);
      doc.addEventListener("input", binding.onInput, true);
      win.addEventListener("unload", binding.onUnload, { once: true });
      binding.observer.observe(doc.body, { childList: true, subtree: true });

      this.bindings.set(win, binding);
      this.scheduleRender(binding);
    } catch (error) {
      Zotero.logError(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }

  private detachWindow(win: Window): void {
    const binding = this.bindings.get(win);
    if (!binding) return;
    this.bindings.delete(win);
    if (binding.renderTimer !== undefined) {
      clearTimeout(binding.renderTimer);
      binding.renderTimer = undefined;
    }
    try {
      binding.observer.disconnect();
      binding.doc.removeEventListener("paste", binding.onPaste, true);
      binding.doc.removeEventListener("focusin", binding.onFocusIn, true);
      binding.doc.removeEventListener("focusout", binding.onFocusOut, true);
      binding.doc.removeEventListener("input", binding.onInput, true);
      win.removeEventListener("unload", binding.onUnload);
      binding.doc.getElementById(STYLE_ID)?.remove();
      binding.doc
        .querySelectorAll(`.${MATH_ACTIVE_CLASS}`)
        .forEach((el: Element) => el.classList.remove(MATH_ACTIVE_CLASS));
      binding.doc
        .querySelectorAll(
          `.${CONTAINER_CLASS}, .${MATH_CLASS}, .${LIGHTBOX_CLASS}`,
        )
        .forEach((el: Element) => el.remove());
    } catch {
      // Ignore errors when window is already torn down.
    }
    binding.dataUrls.clear();
  }

  private scheduleRenderAll(): void {
    for (const binding of this.bindings.values()) {
      this.scheduleRender(binding);
    }
  }

  private scheduleRender(binding: ReaderBinding): void {
    if (!this.alive || binding.renderTimer !== undefined) return;
    binding.renderTimer = setTimeout(() => {
      binding.renderTimer = undefined;
      if (this.alive && this.bindings.has(binding.win)) {
        void this.renderReader(binding).catch((error) =>
          Zotero.logError(
            error instanceof Error ? error : new Error(String(error)),
          ),
        );
      }
    }, 30);
  }

  private eventElement(raw: EventTarget | null): Element | null {
    const node = raw as Node | null;
    if (!node) return null;
    return node.nodeType === 1 ? (node as Element) : node.parentElement || null;
  }

  private syncCommentMath(
    binding: ReaderBinding,
    annotation: Zotero.Item,
    commentEl: Element,
  ): void {
    const comment = (annotation.annotationComment || "").trim();
    const existing = commentEl.querySelector(`:scope > .${MATH_CLASS}`);

    if (!comment || !hasCommentRichText(comment)) {
      commentEl.classList.remove(MATH_ACTIVE_CLASS);
      existing?.remove();
      return;
    }

    if (binding.editingComments.has(commentEl)) {
      commentEl.classList.remove(MATH_ACTIVE_CLASS);
      return;
    }

    const container = existing || binding.doc.createElement("div");
    if (!existing) {
      container.className = MATH_CLASS;
      container.addEventListener("click", () => {
        const sel = binding.win.getSelection()?.toString();
        if (sel) return;
        binding.editingComments.add(commentEl);
        commentEl.classList.remove(MATH_ACTIVE_CLASS);
        setTimeout(() => {
          const editable = commentEl.querySelector(
            '[contenteditable="true"], [contenteditable]',
          ) as HTMLElement | null;
          editable?.focus?.();
        }, 0);
      });
      const imagesEl = commentEl.querySelector(`:scope > .${CONTAINER_CLASS}`);
      if (imagesEl) {
        commentEl.insertBefore(container, imagesEl);
      } else {
        commentEl.appendChild(container);
      }
    }

    if (container.getAttribute("data-zfn-math-src") !== comment) {
      container.setAttribute("data-zfn-math-src", comment);
      const fragment = renderCommentMarkdownToFragment(binding.doc, comment, {
        parseSvg: (svgMarkup) => parseSvgNode(binding.doc, svgMarkup),
        renderMermaid: renderMermaidPreview,
        openLink: (url) => {
          try {
            (Zotero as any).launchURL?.(url);
          } catch {
            // Ignore launch failures.
          }
        },
      });
      container.replaceChildren(fragment);
    }

    commentEl.classList.add(MATH_ACTIVE_CLASS);
  }

  private resolveAnnotationKey(
    binding: ReaderBinding,
    target: Element | null,
  ): string | undefined {
    const sidebarId = sidebarAnnotationKey(
      target?.closest(SIDEBAR_CARD_SELECTOR),
    );
    if (sidebarId) return sidebarId;

    if (target?.closest(".annotation-popup")) {
      return this.popupAnnotationKey(binding.reader);
    }
    return undefined;
  }

  private popupAnnotationKey(reader: any): string | undefined {
    const internal = reader?._internalReader;
    const state = internal?._state;
    const primaryPopupId = state?.primaryViewAnnotationPopup?.annotation?.id;
    if (typeof primaryPopupId === "string" && primaryPopupId) {
      return primaryPopupId;
    }
    const secondaryPopupId =
      state?.secondaryViewAnnotationPopup?.annotation?.id;
    if (typeof secondaryPopupId === "string" && secondaryPopupId) {
      return secondaryPopupId;
    }
    const selected = state?.selectedAnnotationIDs;
    if (Array.isArray(selected) && selected.length === 1) {
      return String(selected[0]);
    }
    const primarySelected = internal?._primaryView?._selectedAnnotationIDs;
    if (Array.isArray(primarySelected) && primarySelected.length === 1) {
      return String(primarySelected[0]);
    }
    const secondarySelected = internal?._secondaryView?._selectedAnnotationIDs;
    if (Array.isArray(secondarySelected) && secondarySelected.length === 1) {
      return String(secondarySelected[0]);
    }
    return undefined;
  }

  private readerLibraryID(reader: any): number {
    const item = reader?.itemID ? Zotero.Items.get(reader.itemID) : undefined;
    return item?.libraryID || Zotero.Libraries.userLibraryID;
  }

  private async handlePaste(
    binding: ReaderBinding,
    event: ClipboardEvent,
  ): Promise<void> {
    if (!this.alive || binding.pasting) return;
    const rawTarget = event.target as Node | null;
    const target: Element | null =
      rawTarget && rawTarget.nodeType === 1
        ? (rawTarget as Element)
        : rawTarget?.parentElement || null;
    if (!target || !target.closest(".comment")) return;

    const imageFile = extractClipboardImage(event.clipboardData);
    const nativeImage = imageFile ? undefined : readNativeClipboardImage();
    if (!imageFile && !nativeImage) return;

    const annotationKey = this.resolveAnnotationKey(binding, target);
    if (!annotationKey) return;

    event.preventDefault();
    event.stopPropagation();

    binding.pasting = true;
    try {
      const libraryID = this.readerLibraryID(binding.reader);
      const annotation = Zotero.Items.getByLibraryAndKey(
        libraryID,
        annotationKey,
      );
      if (!annotation || !annotation.isAnnotation() || annotation.deleted) {
        return;
      }
      const payload = imageFile
        ? {
            bytes: await readFileBytes(imageFile),
            mimeType: imageFile.type || "image/png",
          }
        : nativeImage!;
      if (!payload.bytes.byteLength) return;
      await attachAnnotationImage(annotation, payload.bytes, payload.mimeType);
      this.scheduleRender(binding);
    } catch (error) {
      Zotero.logError(
        error instanceof Error ? error : new Error(String(error)),
      );
    } finally {
      binding.pasting = false;
    }
  }

  private async renderReader(binding: ReaderBinding): Promise<void> {
    const libraryID = this.readerLibraryID(binding.reader);
    const { doc } = binding;

    // 1. Sidebar annotation cards
    const sidebarCards = doc.querySelectorAll(SIDEBAR_CARD_SELECTOR);
    for (const card of sidebarCards) {
      const key = sidebarAnnotationKey(card);
      if (!key) continue;
      const mountHost = card.querySelector(".comment") || card;
      await this.syncContainer(binding, libraryID, key, mountHost, card);
    }

    // 2. Active annotation popup
    const popup = doc.querySelector(".annotation-popup");
    if (popup) {
      const key = this.popupAnnotationKey(binding.reader);
      const commentEl = popup.querySelector(".comment");
      if (key && commentEl) {
        await this.syncContainer(binding, libraryID, key, commentEl, popup);
      }
    }
  }

  private async syncContainer(
    binding: ReaderBinding,
    libraryID: number,
    annotationKey: string,
    mountHost: Element,
    scope: Element,
  ): Promise<void> {
    const annotation = Zotero.Items.getByLibraryAndKey(
      libraryID,
      annotationKey,
    );
    if (!annotation || !annotation.isAnnotation() || annotation.deleted) {
      scope.querySelector(`.${CONTAINER_CLASS}`)?.remove();
      scope.querySelector(`.${MATH_CLASS}`)?.remove();
      scope
        .querySelector(`.${MATH_ACTIVE_CLASS}`)
        ?.classList.remove(MATH_ACTIVE_CLASS);
      return;
    }

    const commentEl = mountHost.classList.contains("comment")
      ? mountHost
      : scope.querySelector(".comment");
    if (commentEl) {
      this.syncCommentMath(binding, annotation, commentEl);
    }

    if (!annotation.annotationPosition) {
      await Zotero.Items.loadDataTypes([annotation], ["annotationDeferred"]);
    }
    const images = getAnnotationImages(annotation);
    const existing = scope.querySelector(`.${CONTAINER_CLASS}`);

    if (!images.length) {
      existing?.remove();
      return;
    }

    const signature = images.map((img) => img.attachmentKey).join(",");
    if (
      existing &&
      existing.parentElement === mountHost &&
      existing.getAttribute("data-zfn-keys") === signature
    ) {
      return;
    }

    const container =
      existing && existing.parentElement === mountHost
        ? existing
        : binding.doc.createElement("div");
    container.className = CONTAINER_CLASS;
    container.setAttribute("data-zfn-keys", signature);

    if (container.parentElement !== mountHost) {
      existing?.remove();
      const tagsEl = mountHost.querySelector(":scope > .tags");
      if (tagsEl) {
        mountHost.insertBefore(container, tagsEl);
      } else {
        mountHost.appendChild(container);
      }
    }

    const nodes: HTMLElement[] = [];
    for (const ref of images) {
      const url = await this.getBlobUrl(binding, libraryID, ref);
      if (!url) continue;
      nodes.push(this.createThumbNode(binding, annotation, ref, url));
    }

    if (
      !this.alive ||
      !this.bindings.has(binding.win) ||
      container.getAttribute("data-zfn-keys") !== signature
    ) {
      return;
    }
    container.replaceChildren(...nodes);
  }

  private createThumbNode(
    binding: ReaderBinding,
    annotation: Zotero.Item,
    ref: AnnotationImageRef,
    blobUrl: string,
  ): HTMLElement {
    const { doc } = binding;
    const wrap = doc.createElement("div");
    wrap.className = "zfn-img-wrap";

    const img = doc.createElement("img");
    img.className = "zfn-img-thumb";
    img.src = blobUrl;
    img.alt = ref.name;
    img.title = ref.name;
    img.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.openLightbox(binding, blobUrl, ref.name);
    });

    const del = doc.createElement("button");
    del.type = "button";
    del.className = "zfn-img-del";
    del.textContent = "×";
    del.title = "移除图片";
    del.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      void removeAnnotationImage(annotation, ref.attachmentKey)
        .then(() => this.scheduleRender(binding))
        .catch((error) =>
          ztoolkit.log("Failed to remove annotation image", error),
        );
    });

    wrap.append(img, del);
    return wrap;
  }

  private openLightbox(
    binding: ReaderBinding,
    blobUrl: string,
    alt: string,
  ): void {
    const { doc, win } = binding;
    doc
      .querySelectorAll(`.${LIGHTBOX_CLASS}`)
      .forEach((el: Element) => el.remove());

    const overlay = doc.createElement("div");
    overlay.className = LIGHTBOX_CLASS;
    const img = doc.createElement("img");
    img.src = blobUrl;
    img.alt = alt;
    overlay.appendChild(img);

    const close = () => {
      overlay.remove();
      win.removeEventListener("keydown", onKey, true);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    };
    overlay.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      close();
    });
    win.addEventListener("keydown", onKey, true);
    doc.body?.appendChild(overlay);
  }

  private async getBlobUrl(
    binding: ReaderBinding,
    libraryID: number,
    ref: AnnotationImageRef,
  ): Promise<string | undefined> {
    const cached = binding.dataUrls.get(ref.attachmentKey);
    if (cached) return cached;
    const loaded = await readAnnotationImageBytes(libraryID, ref.attachmentKey);
    if (!loaded) return undefined;
    const mime = loaded.mimeType || ref.mimeType || "image/png";
    const dataUrl = `data:${mime};base64,${bytesToBase64(loaded.bytes)}`;
    binding.dataUrls.set(ref.attachmentKey, dataUrl);
    return dataUrl;
  }
}

function parseSvgNode(doc: Document, svgMarkup: string): Element | undefined {
  try {
    const chromeWin = Zotero.getMainWindow() as any;
    const ParserCtor = chromeWin?.DOMParser || DOMParser;
    const parsed = new ParserCtor().parseFromString(svgMarkup, "image/svg+xml");
    const root = parsed?.documentElement;
    if (!root || root.nodeName.toLowerCase() !== "svg") return undefined;
    return doc.importNode(root, true) as Element;
  } catch {
    return undefined;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const win = Zotero.getMainWindow() as any;
  return win?.btoa ? win.btoa(binary) : btoa(binary);
}

function readFileBytes(file: File): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chromeWin = Zotero.getMainWindow() as any;
    const ReaderCtor = chromeWin?.FileReader || FileReader;
    const reader = new ReaderCtor();
    reader.onload = () => {
      const result = reader.result;
      if (result && typeof result.byteLength === "number") {
        const winU8 = chromeWin?.Uint8Array || Uint8Array;
        resolve(Uint8Array.from(new winU8(result) as Uint8Array));
      } else {
        resolve(new Uint8Array());
      }
    };
    reader.onerror = () =>
      reject(reader.error || new Error("Failed to read pasted image"));
    reader.readAsArrayBuffer(file);
  });
}

function readNativeClipboardImage():
  { bytes: Uint8Array; mimeType: string } | undefined {
  try {
    const flavors = ["image/png", "image/jpeg"];
    const clipType = Ci.nsIClipboard.kGlobalClipboard;
    if (!Services.clipboard.hasDataMatchingFlavors(flavors, clipType)) {
      return undefined;
    }
    const trans = Cc["@mozilla.org/widget/transferable;1"].createInstance(
      Ci.nsITransferable,
    );
    trans.init(null as any);
    for (const flavor of flavors) {
      trans.addDataFlavor(flavor);
    }
    Services.clipboard.getData(trans, clipType);
    const dataObj: any = {};
    const flavorObj: any = {};
    trans.getAnyTransferData(flavorObj, dataObj);
    const mimeType = String(flavorObj.value || "image/png");
    const stream = dataObj.value?.QueryInterface?.(Ci.nsIInputStream);
    if (!stream) return undefined;
    const binStream = Cc["@mozilla.org/binaryinputstream;1"].createInstance(
      Ci.nsIBinaryInputStream,
    );
    binStream.setInputStream(stream);
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const avail = binStream.available();
      if (!avail) break;
      const arr = binStream.readByteArray(avail);
      const u8 = new Uint8Array(arr);
      chunks.push(u8);
      total += u8.byteLength;
    }
    binStream.close();
    if (!total) return undefined;
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const part of chunks) {
      merged.set(part, offset);
      offset += part.byteLength;
    }
    return { bytes: merged, mimeType };
  } catch {
    return undefined;
  }
}

function extractClipboardImage(
  clipboard: DataTransfer | null,
): File | undefined {
  if (!clipboard) return undefined;
  const items = clipboard.items;
  if (items) {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item && item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) return file;
      }
    }
  }
  const files = clipboard.files;
  if (files) {
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (file && file.type.startsWith("image/")) return file;
    }
  }
  return undefined;
}
