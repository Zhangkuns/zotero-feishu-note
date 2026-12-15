import { assert } from "chai";
import {
  createElements,
  replyImageLinks,
  replyMediaTokens,
  type AnnotationClient,
} from "../src/modules/annotations/client";
import { AnnotationEngine } from "../src/modules/annotations/engine";
import {
  extensionForMime,
  mimeForExtension,
  positionWithImages,
  readAnnotationImagesFromPosition,
  type AnnotationImageRef,
} from "../src/modules/annotations/images";
import {
  emptyAnnotationState,
  type AnnotationState,
  type AnnotationStateRepository,
} from "../src/modules/annotations/store";
import type { NativeBlock } from "../src/modules/annotations/ranges";

function memoryStore(): AnnotationStateRepository {
  let saved: AnnotationState = emptyAnnotationState();
  return {
    async load() {
      return structuredClone(saved);
    },
    async save(state) {
      saved = structuredClone(state);
    },
  };
}

describe("annotation image metadata and sync", function () {
  it("round-trips image refs inside annotationPosition without clobbering geometry", function () {
    const base = {
      type: "TextPositionSelector",
      start: 10,
      end: 42,
      zoteroFeishuNoteSource:
        "https://my.feishu.cn/docx/DOC1?zotero-feishu-note=C1#zfs-import=" +
        "a".repeat(64),
    };
    const refs: AnnotationImageRef[] = [
      {
        attachmentKey: "IMG12345",
        name: "note.png",
        mimeType: "image/png",
        feishuToken: "Tok123",
        feishuUrl: "https://my.feishu.cn/file/Tok123",
      },
    ];
    const serialized = positionWithImages(base, refs);
    const parsed = JSON.parse(serialized);
    assert.equal(parsed.start, 10);
    assert.equal(parsed.end, 42);
    assert.equal(parsed.zoteroFeishuNoteSource, base.zoteroFeishuNoteSource);
    assert.deepEqual(readAnnotationImagesFromPosition(serialized), refs);

    const cleared = positionWithImages(parsed, []);
    assert.deepEqual(readAnnotationImagesFromPosition(cleared), []);
    assert.isUndefined(JSON.parse(cleared).zoteroFeishuNoteImages);
  });

  it("maps mime types and extensions", function () {
    assert.equal(extensionForMime("image/jpeg; charset=binary"), "jpg");
    assert.equal(extensionForMime("image/webp"), "webp");
    assert.equal(extensionForMime("image/png"), "png");
    assert.equal(mimeForExtension("figure.jpg"), "image/jpeg");
    assert.equal(mimeForExtension("figure.webp"), "image/webp");
    assert.equal(mimeForExtension("unknown.bin"), "image/png");
  });

  it("appends image docs_link elements and reads reply image links and media tokens", function () {
    const marker =
      "https://www.zotero.org/users/1/items/ANN12345#zfs=" + "b".repeat(64);
    const url = "https://my.feishu.cn/file/FileTok123";
    const elements = createElements("查看附图", marker, [url]);
    assert.equal(elements.length, 2);
    assert.equal(elements[0].type, "text");
    assert.deepEqual(elements[1], { type: "link", link: url });

    const reply = {
      content: {
        elements: [
          { type: "text_run", text_run: { text: elements[0].text } },
          { type: "docs_link", docs_link: { url } },
          {
            type: "docs_link",
            docs_link: { url: "https://my.feishu.cn/docx/NotAnImage" },
          },
        ],
      },
      extra: {
        image_list: ["MediaTok1", "", "MediaTok2"],
      },
    };
    assert.deepEqual(replyImageLinks(reply), [url]);
    assert.deepEqual(replyMediaTokens(reply), ["MediaTok1", "MediaTok2"]);
  });

  it("syncs image-only highlights and updates Feishu comment links when images change", async function () {
    const block: NativeBlock = {
      block_id: "blk1",
      block_type: 2,
      text: {
        elements: [{ text_run: { content: "Target highlighted sentence." } }],
      },
    };
    let revision = 1;
    const replies = new Map<string, any>();
    const createdCalls: Array<{ text: string; links: string[] }> = [];
    const updatedCalls: Array<{ text: string; links: string[] }> = [];

    const client: AnnotationClient = {
      async document() {
        return { revision_id: revision };
      },
      async snapshot() {
        return {
          document: { revision_id: revision },
          blocks: [structuredClone(block)],
        };
      },
      async block() {
        return structuredClone(block);
      },
      async comments() {
        return [...replies.entries()].map(([id, reply]) => ({
          comment_id: id,
          is_solved: false,
          extra: { content_anchor_id: block.block_id },
          reply_list: { replies: [structuredClone(reply)] },
        }));
      },
      async rootReply(_doc, comment) {
        return structuredClone(replies.get(comment));
      },
      async replies(_doc, comment) {
        return [structuredClone(replies.get(comment))];
      },
      async resolve() {},
      async deleteReply() {},
      async create(_doc, _block, text, marker, links = []) {
        createdCalls.push({ text, links });
        const elems = createElements(text, marker, links).map((e) =>
          e.type === "text"
            ? { type: "text_run", text_run: { text: e.text } }
            : { type: "docs_link", docs_link: { url: e.link } },
        );
        const commentId = "c_img_1";
        replies.set(commentId, {
          reply_id: "r_img_1",
          content: { elements: elems },
        });
        return { comment_id: commentId };
      },
      async update(_doc, comment, replyId, text, marker, links = []) {
        updatedCalls.push({ text, links });
        const elems = createElements(text, marker, links).map((e) =>
          e.type === "text"
            ? { type: "text_run", text_run: { text: e.text } }
            : { type: "docs_link", docs_link: { url: e.link } },
        );
        replies.set(comment, {
          reply_id: replyId,
          content: { elements: elems },
        });
      },
      async anchor(_doc, _block, _rev, elements) {
        block.text!.elements = structuredClone(elements);
        revision++;
      },
    };

    const store = memoryStore();
    const state = await store.load();
    const engine = new AnnotationEngine(client, store);
    const link1 = "https://my.feishu.cn/file/ImgFile1";
    const link2 = "https://my.feishu.cn/file/ImgFile2";

    const first = await engine.sync(
      {
        itemKey: "PAPER1",
        title: "Paper",
        documentId: "DOC1",
        documentUrl: "https://my.feishu.cn/docx/DOC1",
        userId: "1",
        annotations: [
          {
            key: "ANNIMG01",
            type: "highlight",
            text: "Target highlighted sentence.",
            comment: "",
            imageLinks: [link1],
          },
        ],
      },
      state,
      { relaxed: false, includeHighlights: false },
    );
    assert.equal(first[0].status, "synced");
    assert.equal(createdCalls.length, 1);
    assert.deepEqual(createdCalls[0].links, [link1]);

    const second = await engine.sync(
      {
        itemKey: "PAPER1",
        title: "Paper",
        documentId: "DOC1",
        documentUrl: "https://my.feishu.cn/docx/DOC1",
        userId: "1",
        annotations: [
          {
            key: "ANNIMG01",
            type: "highlight",
            text: "Target highlighted sentence.",
            comment: "补充说明",
            imageLinks: [link1, link2],
          },
        ],
      },
      state,
      { relaxed: false, includeHighlights: false },
    );
    assert.equal(second[0].status, "synced");
    assert.equal(updatedCalls.length, 1);
    assert.deepEqual(updatedCalls[0].links, [link1, link2]);
  });
});
