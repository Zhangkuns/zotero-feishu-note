import { matchingOffsets, type AnchorLookup } from "./incoming";
import { requireValue } from "./mapping";

type Rect = [number, number, number, number];
type PDFChar = {
  c: string;
  inlineRect: Rect;
  ignorable?: boolean;
  lineBreakAfter?: boolean;
  spaceAfter?: boolean;
  paragraphBreakAfter?: boolean;
};

export async function pdfAnchorLookup(path: string): Promise<AnchorLookup> {
  const base = "resource://zotero/reader/pdf/";
  const { HiddenFrame } = ChromeUtils.importESModule(
    "resource://gre/modules/HiddenFrame.sys.mjs",
  );
  // Load Zotero’s own PDF viewer in a separate window so that no reader tab opens.
  const frame = new HiddenFrame();
  const pages: {
    chars: PDFChar[];
    viewBox: Rect;
    label: string;
    text: string;
    owners: number[];
  }[] = [];
  try {
    const host = await frame.get();
    const browser = host.document.createXULElement("browser");
    browser.setAttribute("type", "content");
    browser.setAttribute("disableglobalhistory", "true");
    const url = base + "web/viewer.html";
    browser.setAttribute("src", url);
    host.document.documentElement.appendChild(browser);
    let pdfjs;
    for (let i = 0; i < 100 && !pdfjs; i++) {
      await Zotero.Promise.delay(50);
      if (browser.currentURI?.spec === url) {
        const content = browser.contentWindow as any;
        pdfjs = (content?.wrappedJSObject ?? content)?.pdfjsLib;
      }
    }
    const content = browser.contentWindow as any;
    requireValue(pdfjs, "无法加载 Zotero PDF 阅读器");
    // Export callbacks into the viewer so its promises can call them across compartments.
    const fromViewer = <T, U>(promise: Promise<T>, copy: (value: T) => U) =>
      new Promise<U>((resolve, reject) => {
        promise.then(
          Components.utils.exportFunction((value: T) => {
            try {
              resolve(copy(value));
            } catch (error) {
              reject(error);
            }
          }, content),
          Components.utils.exportFunction((error: Error) => {
            reject(new Error(String(error?.message || error)));
          }, content),
        );
      });
    const copyJSON = (value: unknown) => JSON.parse(JSON.stringify(value));
    pdfjs.GlobalWorkerOptions.workerSrc = base + "build/pdf.worker.mjs";
    const bytes = await IOUtils.read(path);
    const task = pdfjs.getDocument(
      Components.utils.cloneInto(
        {
          data: bytes,
          cMapUrl: base + "web/cmaps/",
          standardFontDataUrl: base + "web/standard_fonts/",
          wasmUrl: base + "web/wasm/",
          useWorkerFetch: false,
          disableFontFace: true,
          isEvalSupported: false,
        },
        content,
      ),
    );
    try {
      const pdf = await fromViewer(task.promise, (pdf: any) =>
        Components.utils.waiveXrays(pdf),
      );
      const labels = await fromViewer(pdf.getPageLabels(), copyJSON);
      for (let pageIndex = 0; pageIndex < pdf.numPages; pageIndex++) {
        const data = await fromViewer(
          pdf.getPageData(Components.utils.cloneInto({ pageIndex }, content)),
          copyJSON,
        );
        requireValue(
          Array.isArray(data?.chars) && Array.isArray(data.viewBox),
          "无法读取 PDF 页面的文字位置",
        );
        const chars: PDFChar[] = data.chars;
        const chunks: string[] = [];
        const owners: number[] = [];
        for (const [index, char] of chars.entries()) {
          if (char.ignorable) continue;
          const chunk =
            char.c +
            (char.spaceAfter || char.lineBreakAfter || char.paragraphBreakAfter
              ? " "
              : "");
          chunks.push(chunk);
          for (let i = 0; i < chunk.length; i++) owners.push(index);
        }
        pages.push({
          chars,
          viewBox: data.viewBox,
          label: labels?.[pageIndex] || String(pageIndex + 1),
          text: chunks.join(""),
          owners,
        });
      }
    } finally {
      await fromViewer(task.destroy(), () => undefined);
    }
  } finally {
    frame.destroy();
  }
  return (quote) => {
    let match: { start: number; end: number; pageIndex: number } | undefined;
    for (const [pageIndex, page] of pages.entries()) {
      for (const offsets of matchingOffsets(page.text, quote)) {
        requireValue(!match, "无法在 Zotero PDF 附件中唯一定位飞书选区");
        match = { ...offsets, pageIndex };
      }
    }
    requireValue(match, "无法在 Zotero PDF 附件中唯一定位飞书选区");
    const { start, end, pageIndex } = match;
    const { chars, owners, text, viewBox, label } = pages[pageIndex];
    const first = owners[start],
      last = owners[end - 1];
    requireValue(
      owners[start - 1] !== first || /\s/u.test(text[start - 1]),
      "飞书选区从 PDF 合字中间开始",
    );
    requireValue(
      owners[end] !== last || /\s/u.test(text[end]),
      "飞书选区在 PDF 合字中间结束",
    );
    const rects: Rect[] = [];
    let line: Rect | undefined;
    for (const char of chars.slice(first, last + 1)) {
      const r = char.inlineRect;
      requireValue(
        r?.length === 4 && r.every(Number.isFinite),
        "飞书选区没有有效 PDF 坐标",
      );
      line = line
        ? [
            Math.min(line[0], r[0]),
            Math.min(line[1], r[1]),
            Math.max(line[2], r[2]),
            Math.max(line[3], r[3]),
          ]
        : [...r];
      if (char.lineBreakAfter || char.paragraphBreakAfter) {
        rects.push(line);
        line = undefined;
      }
    }
    if (line) rects.push(line);
    for (const rect of rects) {
      for (let index = 0; index < rect.length; index++) {
        rect[index] = Number(rect[index].toFixed(3));
      }
    }
    requireValue(rects.length, "飞书选区没有有效 PDF 坐标");
    const top = Math.max(
      0,
      Math.floor(viewBox[3] - Math.max(...rects.map((r) => r[3]))),
    );
    return {
      text: text.slice(start, end),
      pageLabel: label,
      sortIndex: [
        String(pageIndex).padStart(5, "0"),
        String(first).padStart(6, "0"),
        String(top).padStart(5, "0"),
      ].join("|"),
      position: { pageIndex, rects },
    };
  };
}
