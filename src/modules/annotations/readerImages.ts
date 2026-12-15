import {
  attachAnnotationImage,
  getAnnotationImages,
  readAnnotationImageBytes,
  removeAnnotationImage,
  type AnnotationImageRef,
} from "./images";

const STYLE_ID = "zfn-annotation-images-style";
const CONTAINER_CLASS = "zfn-comment-images";
const LIGHTBOX_CLASS = "zfn-comment-lightbox";

const STYLES = `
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
  blobUrls: Map<string, string>;
  onPaste: (event: ClipboardEvent) => void;
  onUnload: () => void;
  rafId?: number;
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

    if (!doc.getElementById(STYLE_ID)) {
      const style = doc.createElement("style");
      style.id = STYLE_ID;
      style.textContent = STYLES;
      (doc.head || doc.documentElement)?.appendChild(style);
    }

    const binding: ReaderBinding = {
      reader,
      win,
      doc,
      blobUrls: new Map(),
      pasting: false,
      observer: new win.MutationObserver(() => {
        this.scheduleRender(binding);
      }),
      onPaste: (event: ClipboardEvent) => {
        void this.handlePaste(binding, event);
      },
      onUnload: () => {
        this.detachWindow(win);
      },
    };

    doc.addEventListener("paste", binding.onPaste, true);
    win.addEventListener("unload", binding.onUnload, { once: true });
    binding.observer.observe(doc.body, { childList: true, subtree: true });

    this.bindings.set(win, binding);
    this.scheduleRender(binding);
  }

  private detachWindow(win: Window): void {
    const binding = this.bindings.get(win);
    if (!binding) return;
    this.bindings.delete(win);
    if (binding.rafId !== undefined) {
      try {
        win.cancelAnimationFrame(binding.rafId);
      } catch {
        // Window may already be closed.
      }
    }
    try {
      binding.observer.disconnect();
      binding.doc.removeEventListener("paste", binding.onPaste, true);
      win.removeEventListener("unload", binding.onUnload);
      binding.doc.getElementById(STYLE_ID)?.remove();
      binding.doc
        .querySelectorAll(`.${CONTAINER_CLASS}, .${LIGHTBOX_CLASS}`)
        .forEach((el: Element) => el.remove());
      for (const url of binding.blobUrls.values()) {
        win.URL.revokeObjectURL(url);
      }
    } catch {
      // Ignore errors when window is already torn down.
    }
    binding.blobUrls.clear();
  }

  private scheduleRenderAll(): void {
    for (const binding of this.bindings.values()) {
      this.scheduleRender(binding);
    }
  }

  private scheduleRender(binding: ReaderBinding): void {
    if (!this.alive || binding.rafId !== undefined) return;
    try {
      binding.rafId = binding.win.requestAnimationFrame(() => {
        binding.rafId = undefined;
        if (this.alive && this.bindings.has(binding.win)) {
          void this.renderReader(binding);
        }
      });
    } catch {
      this.detachWindow(binding.win);
    }
  }

  private resolveAnnotationKey(
    binding: ReaderBinding,
    target: Element | null,
  ): string | undefined {
    const sidebarCard = target?.closest("[data-annotation-id]");
    const sidebarId = sidebarCard?.getAttribute("data-annotation-id");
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
    if (!imageFile) return;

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
      const buffer = await imageFile.arrayBuffer();
      const winUint8 = (binding.win as any).Uint8Array || Uint8Array;
      const bytes = Uint8Array.from(new winUint8(buffer) as Uint8Array);
      if (!bytes.byteLength) return;
      await attachAnnotationImage(
        annotation,
        bytes,
        imageFile.type || "image/png",
      );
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
    const sidebarCards = doc.querySelectorAll(
      ".annotation[data-annotation-id]",
    );
    for (const card of sidebarCards) {
      const key = card.getAttribute("data-annotation-id");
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
      return;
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
    const cached = binding.blobUrls.get(ref.attachmentKey);
    if (cached) return cached;
    const loaded = await readAnnotationImageBytes(libraryID, ref.attachmentKey);
    if (!loaded) return undefined;
    const winAny = binding.win as any;
    const blob = new winAny.Blob([loaded.bytes], {
      type: loaded.mimeType || ref.mimeType || "image/png",
    });
    const url = binding.win.URL.createObjectURL(blob);
    binding.blobUrls.set(ref.attachmentKey, url);
    return url;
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
