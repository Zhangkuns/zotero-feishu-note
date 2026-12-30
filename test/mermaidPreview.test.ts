import { assert } from "chai";

const FLOWCHART = `flowchart TD
    A[输入实体 tiger] --> B["[MEM] 隐藏状态"]
    B --> C{此时才给出任务指令}
    C --> D[Report Consumer]
    C --> E[Action Consumer]
    D --> F[Vocabulary Unembedding]
    E --> G[随机映射表]
    G --> H[独立 Action Head]
    F --> I[tiger]
    H --> J[north]`;

const fenced = (source: string, language = "mermaid") =>
  `\`\`\`${language}\n${source}\n\`\`\``;

async function waitFor<T>(find: () => T | undefined): Promise<T> {
  for (let i = 0; i < 160; i++) {
    const result = find();
    if (result) return result;
    await Zotero.Promise.delay(50);
  }
  throw new Error("Expected annotation preview did not appear");
}

describe("Mermaid annotation previews", function () {
  it("renders a saved snapshot annotation in the reader and retains source", async function () {
    this.timeout(16000);
    const file = Zotero.getTempDirectory();
    file.append(`zfn-mermaid-${Zotero.Utilities.randomString()}.html`);
    await Zotero.File.putContentsAsync(
      file,
      '<!doctype html><meta charset="utf-8"><p>Unique selected words.</p>',
    );
    let attachment: Zotero.Item | undefined;
    let reader: Zotero.ReaderInstance | undefined;
    try {
      attachment = await Zotero.Attachments.importFromFile({ file: file.path });
      const note = new Zotero.Item("annotation");
      note.libraryID = attachment.libraryID;
      note.parentID = attachment.id;
      note.annotationType = "highlight";
      note.annotationText = "Unique selected words.";
      note.annotationComment = `${fenced(FLOWCHART, "Mermaid")}\n\n${fenced("$HOME", "sh")}\n\n${fenced("not a diagram")}`;
      const original = note.annotationComment;
      note.annotationColor = "#ffd400";
      note.annotationSortIndex = "0000000";
      note.annotationPosition = JSON.stringify({
        type: "CssSelector",
        value: "p",
        refinedBy: { type: "TextPositionSelector", start: 0, end: 21 },
      });
      await note.saveTx();
      reader = await Zotero.Reader.open(attachment.id);
      const readerUI = reader as unknown as {
        _initPromise: Promise<void>;
        _iframeWindow: Window;
        _internalReader: { toggleSidebar: (open: boolean) => void };
      };
      await readerUI._initPromise;
      readerUI._internalReader.toggleSidebar(true);
      const doc = readerUI._iframeWindow.document;
      const img = await waitFor(
        () =>
          doc.querySelector<HTMLImageElement>(".zfn-mermaid-preview img") ||
          undefined,
      ).catch(() => {
        const cards = doc.querySelectorAll(".annotation");
        const preview = doc.querySelector(".zfn-mermaid-preview");
        const errors = Services.console
          .getMessageArray()
          .slice(-40)
          .map((m) => m.message)
          .filter((m) => /mermaid|sandbox|srcdoc|cross-origin|CSP/i.test(m));
        throw new Error(
          `cards=${cards.length}; preview=${preview?.outerHTML.slice(0, 400)}; ${errors.join(" ")}`,
        );
      });
      assert.ok(img.src.startsWith("data:image/svg+xml"));
      const svg = decodeURIComponent(img.src.split(",", 2)[1]);
      const labels = svg.replace(/<[^>]+>/g, "");
      assert.ok(labels.includes("输入实体 tiger"));
      assert.ok(labels.includes("north"));
      const invalid = await waitFor(() =>
        Array.from(doc.querySelectorAll(".zfn-mermaid-preview")).find(
          (el) =>
            el.querySelector("pre")?.textContent === "not a diagram" &&
            !el.querySelector("iframe"),
        ),
      );
      assert.isNull(invalid.querySelector("img"));
      assert.equal(
        doc.querySelector("pre > code[data-lang=sh]")?.textContent,
        "$HOME",
      );
      assert.equal(note.annotationComment, original);
    } finally {
      reader?.close();
      await attachment?.eraseTx();
      if (file.exists()) file.remove(false);
    }
  });
});
