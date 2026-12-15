import { FeishuError, FeishuTransport } from "../feishu/transport";
import { requireValue } from "./mapping";
import type { NativeBlock } from "./ranges";
export interface AnnotationClient {
  document(doc: string): Promise<any>;
  snapshot(doc: string): Promise<{ document: any; blocks: NativeBlock[] }>;
  block(doc: string, block: string, revision: number): Promise<NativeBlock>;
  comments(doc: string): Promise<any[]>;
  rootReply(doc: string, comment: string): Promise<any>;
  replies(doc: string, comment: string): Promise<any[]>;
  resolve(doc: string, comment: string, solved?: boolean): Promise<void>;
  deleteReply(doc: string, comment: string, reply: string): Promise<void>;
  create(
    doc: string,
    block: string,
    comment: string,
    marker: string,
    links?: string[],
  ): Promise<{ comment_id: string }>;
  update(
    doc: string,
    comment: string,
    reply: string,
    text: string,
    marker: string,
    links?: string[],
  ): Promise<void>;
  anchor(
    doc: string,
    block: string,
    revision: number,
    elements: any[],
  ): Promise<void>;
  uploadImage?(
    name: string,
    bytes: Uint8Array,
    mimeType: string,
    folderToken?: string,
  ): Promise<{ fileToken: string; url: string }>;
  downloadMedia?(
    fileToken: string,
  ): Promise<{ bytes: Uint8Array; mimeType: string }>;
}
function escaped(text: string): string {
  return text.replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
export function commentText(text: string): string {
  return (text || "Zotero 高亮") + "\n";
}
const markerPattern =
  /\n\[Zotero Feishu Sync\] (https:\/\/www\.zotero\.org\/users\/(?:[0-9]+|local)\/items\/[A-Z0-9]{8}#zfs=[a-f0-9]+(?:&duplicate=[A-Za-z0-9_-]+)?(?:&deleted=1)?)\n?$/;
const hiddenPattern =
  /\u2063\u2060\u2063([\uFE00-\uFE0F]+)\u2063\u2064\u2063(?=\n?$)/;
const validSource =
  /^https:\/\/www\.zotero\.org\/users\/(?:[0-9]+|local)\/items\/[A-Z0-9]{8}(?:#zfs=[a-f0-9]+(?:&duplicate=[A-Za-z0-9_-]+)?(?:&deleted=1)?)?$/;
export function hiddenMarker(marker: string): string {
  requireValue(
    marker.length <= 2048 && /^[\x20-\x7E]+$/.test(marker),
    "invalid annotation source marker",
  );
  // Default-ignorable Unicode selectors carry the provenance without adding
  // visible text. Delimiters keep selectors away from the last visible glyph.
  return (
    "\u2063\u2060\u2063" +
    [...marker]
      .map((c) =>
        String.fromCharCode(
          0xfe00 + (c.charCodeAt(0) >> 4),
          0xfe00 + (c.charCodeAt(0) & 15),
        ),
      )
      .join("") +
    "\u2063\u2064\u2063"
  );
}
function rawReplyText(reply: any): string {
  return (reply.content?.elements || [])
    .map((e: any) => e.text_run?.text || "")
    .join("");
}
export function hiddenSourceMarker(reply: any): string | undefined {
  const encoded = rawReplyText(reply).match(hiddenPattern)?.[1];
  if (!encoded || encoded.length % 2 || encoded.length > 4096) return;
  let decoded = "";
  for (let i = 0; i < encoded.length; i += 2)
    decoded += String.fromCharCode(
      ((encoded.charCodeAt(i) - 0xfe00) << 4) |
        (encoded.charCodeAt(i + 1) - 0xfe00),
    );
  return validSource.test(decoded) ? decoded : undefined;
}
export function createElements(
  text: string,
  marker: string,
  links: string[] = [],
): any[] {
  const raw = commentText(text).replace(/\n$/, hiddenMarker(marker) + "\n");
  requireValue([...raw].length <= 10000, "批注过长（飞书评论最多 10000 字符）");
  const chars = [...raw],
    elements: any[] = [];
  // Do not create a standalone whitespace-only run; it is rejected by Feishu.
  for (let i = 0; i < chars.length; i += 900)
    elements.push({
      type: "text",
      text: escaped(chars.slice(i, i + 900).join("")),
    });
  if (elements.length > 1 && !elements[elements.length - 1].text.trim())
    elements[elements.length - 2].text += elements.pop().text;
  for (const link of links) {
    if (link) elements.push({ type: "link", link });
  }
  return elements;
}
const imageFileLinkPattern = /^https:\/\/[^/]+\/file\/[A-Za-z0-9]+$/;
export function replyImageLinks(reply: any): string[] {
  return (reply.content?.elements || [])
    .map((e: any) => e.docs_link?.url)
    .filter(
      (url: unknown): url is string =>
        typeof url === "string" && imageFileLinkPattern.test(url),
    );
}
export function replyMediaTokens(reply: any): string[] {
  const list = reply?.extra?.image_list;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (token: unknown): token is string =>
      typeof token === "string" && Boolean(token.trim()),
  );
}
export function replyText(reply: any): string {
  const raw = rawReplyText(reply);
  return (
    hiddenSourceMarker(reply) ? raw.replace(hiddenPattern, "") : raw
  ).replace(markerPattern, "\n");
}
export function sourceMarker(reply: any, key: string): string | undefined {
  const text = rawReplyText(reply);
  const marker = text.match(markerPattern)?.[1];
  const links = (reply.content?.elements || [])
    .map((e: any) => e.docs_link?.url)
    .filter((x: any) => typeof x === "string");
  return [hiddenSourceMarker(reply), marker, ...links]
    .filter(Boolean)
    .find((url: string) =>
      new RegExp(
        "^https://www\\.zotero\\.org/users/(?:[0-9]+|local)/items/" +
          key +
          "(?:#zfs=[a-f0-9]+(?:&duplicate=[A-Za-z0-9_-]+)?(?:&deleted=1)?)?$",
      ).test(url),
    );
}
export function sourceIdentity(
  reply: any,
): { user: string; key: string; marker: string } | undefined {
  const candidates = [
    hiddenSourceMarker(reply),
    rawReplyText(reply).match(markerPattern)?.[1],
    ...(reply.content?.elements || []).map((e: any) => e.docs_link?.url),
  ];
  for (const marker of candidates) {
    if (typeof marker !== "string" || !validSource.test(marker)) continue;
    const m = marker.match(/\/users\/([0-9]+|local)\/items\/([A-Z0-9]{8})/)!;
    return { user: m[1], key: m[2], marker };
  }
}
export class FeishuAnnotationClient implements AnnotationClient {
  private readonly imageFolderCache = new Map<string, string>();
  constructor(private readonly transport: FeishuTransport) {}
  private async request(
    ...args: Parameters<FeishuTransport["request"]>
  ): Promise<Record<string, unknown>> {
    try {
      return await this.transport.request(...args);
    } catch (error) {
      if (!(error instanceof FeishuError)) throw error;
      throw new FeishuError(
        args[0] +
          " " +
          args[1].split("?")[0] +
          ": " +
          error.message +
          " (HTTP " +
          error.status +
          ", code " +
          error.code +
          ")",
        error.status,
        error.code,
      );
    }
  }
  private path(doc: string): string {
    return "/drive/v1/files/" + encodeURIComponent(doc);
  }
  async document(doc: string): Promise<any> {
    const data = await this.request(
      "GET",
      "/docx/v1/documents/" + encodeURIComponent(doc),
    );
    requireValue(data.document, "document metadata missing");
    return data.document;
  }
  async snapshot(
    doc: string,
  ): Promise<{ document: any; blocks: NativeBlock[] }> {
    const document = await this.document(doc),
      blocks: NativeBlock[] = [];
    let token = "";
    for (let page = 0; page < 1000; page++) {
      const query = new URLSearchParams({
        page_size: "500",
        document_revision_id: String(document.revision_id),
      });
      if (token) query.set("page_token", token);
      const data = await this.request(
        "GET",
        "/docx/v1/documents/" + encodeURIComponent(doc) + "/blocks?" + query,
      );
      requireValue(Array.isArray(data.items), "document blocks missing");
      blocks.push(...(data.items as NativeBlock[]));
      if (!data.has_more) {
        requireValue(
          (await this.document(doc)).revision_id === document.revision_id,
          "文档在读取期间发生变化，请重试",
        );
        return { document, blocks };
      }
      requireValue(
        typeof data.page_token === "string" && data.page_token !== token,
        "invalid block pagination",
      );
      token = data.page_token;
    }
    throw new Error("too many document blocks");
  }
  async block(
    doc: string,
    block: string,
    revision: number,
  ): Promise<NativeBlock> {
    const data = await this.request(
      "GET",
      "/docx/v1/documents/" +
        encodeURIComponent(doc) +
        "/blocks/" +
        encodeURIComponent(block) +
        "?document_revision_id=" +
        revision,
    );
    requireValue(data.block, "target block missing");
    return data.block as NativeBlock;
  }
  async comments(doc: string): Promise<any[]> {
    const result: any[] = [];
    // Both active and resolved comments participate in recovery and deduplication.
    for (const solved of [false, true]) {
      let token = "";
      for (let page = 0; page < 1000; page++) {
        const query = new URLSearchParams({
          file_type: "docx",
          page_size: "100",
          is_whole: "false",
          is_solved: String(solved),
          need_relation: "true",
        });
        if (token) query.set("page_token", token);
        const data = await this.request(
          "GET",
          this.path(doc) + "/comments?" + query,
        );
        requireValue(Array.isArray(data.items), "comment list missing");
        result.push(...data.items);
        if (!data.has_more) break;
        requireValue(
          typeof data.page_token === "string" &&
            data.page_token !== token &&
            page < 999,
          "invalid comment pagination",
        );
        token = data.page_token;
      }
    }
    return [...new Map(result.map((c) => [c.comment_id, c])).values()];
  }
  async rootReply(doc: string, comment: string): Promise<any> {
    const replies = await this.replies(doc, comment);
    requireValue(replies.length, "comment has no root reply");
    return replies[0];
  }
  async replies(doc: string, comment: string): Promise<any[]> {
    const items: any[] = [];
    let token = "";
    for (let page = 0; page < 1000; page++) {
      const data = await this.request(
        "GET",
        this.path(doc) +
          "/comments/" +
          encodeURIComponent(comment) +
          "/replies?file_type=docx&page_size=100" +
          (token ? "&page_token=" + encodeURIComponent(token) : ""),
      );
      requireValue(Array.isArray(data.items), "comment replies missing");
      items.push(...data.items);
      if (!data.has_more) return items;
      requireValue(
        typeof data.page_token === "string" && data.page_token !== token,
        "invalid reply pagination",
      );
      token = data.page_token;
    }
    throw new Error("too many comment replies");
  }
  async resolve(doc: string, comment: string, solved = true): Promise<void> {
    await this.transport.waitForDocumentWrite();
    await this.request(
      "PATCH",
      this.path(doc) +
        "/comments/" +
        encodeURIComponent(comment) +
        "?file_type=docx",
      { is_solved: solved },
    );
  }
  async deleteReply(
    doc: string,
    comment: string,
    reply: string,
  ): Promise<void> {
    await this.transport.waitForDocumentWrite();
    await this.request(
      "DELETE",
      this.path(doc) +
        "/comments/" +
        encodeURIComponent(comment) +
        "/replies/" +
        encodeURIComponent(reply) +
        "?file_type=docx",
    );
  }
  async create(
    doc: string,
    block: string,
    text: string,
    marker: string,
    links: string[] = [],
  ): Promise<{ comment_id: string }> {
    await this.transport.waitForDocumentWrite();
    // POST creation must not be blindly retried on a lost response/5xx.
    const data = await this.request(
      "POST",
      this.path(doc) + "/new_comments",
      {
        file_type: "docx",
        anchor: { block_id: block },
        reply_elements: createElements(text, marker, links),
      },
      false,
    );
    requireValue(
      typeof data.comment_id === "string" && data.comment_id,
      "missing created comment ID",
    );
    return { comment_id: data.comment_id };
  }
  async update(
    doc: string,
    comment: string,
    reply: string,
    text: string,
    marker: string,
    links: string[] = [],
  ): Promise<void> {
    const elements = createElements(text, marker, links).map((e) =>
      e.type === "text"
        ? { type: "text_run", text_run: { text: e.text } }
        : { type: "docs_link", docs_link: { url: e.link } },
    );
    await this.transport.waitForDocumentWrite();
    await this.request(
      "PUT",
      this.path(doc) +
        "/comments/" +
        encodeURIComponent(comment) +
        "/replies/" +
        encodeURIComponent(reply) +
        "?file_type=docx",
      { content: { elements } },
    );
  }
  async uploadImage(
    name: string,
    bytes: Uint8Array,
    mimeType: string,
    folderToken?: string,
  ): Promise<{ fileToken: string; url: string }> {
    const targetFolder = await this.resolveImageFolder(folderToken || "");
    const safeName =
      name.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 120) || "image.png";
    const win = Zotero.getMainWindow() as any;
    const formData = new win.FormData();
    formData.append("file_name", safeName);
    formData.append("parent_type", "explorer");
    formData.append("parent_node", targetFolder);
    formData.append("size", String(bytes.byteLength));
    formData.append(
      "file",
      new win.Blob([bytes], { type: mimeType || "image/png" }),
      safeName,
    );
    const data = await this.transport.mediaRequest(
      "/drive/v1/files/upload_all",
      formData,
    );
    const fileToken =
      typeof data.file_token === "string" ? data.file_token : "";
    requireValue(fileToken, "飞书未返回上传图片的 file_token");
    return {
      fileToken,
      url: "https://my.feishu.cn/file/" + fileToken,
    };
  }
  async downloadMedia(
    fileToken: string,
  ): Promise<{ bytes: Uint8Array; mimeType: string }> {
    try {
      return await this.transport.downloadBinary(
        "/drive/v1/medias/" + encodeURIComponent(fileToken) + "/download",
      );
    } catch (error) {
      if (
        error instanceof FeishuError &&
        (error.status === 403 || error.code === 99991672)
      ) {
        throw new FeishuError(
          "下载飞书评论图片需要重新连接飞书补充媒体下载权限 (docs:document.media:download)",
          error.status,
          error.code,
        );
      }
      throw error;
    }
  }
  private async resolveImageFolder(baseFolder: string): Promise<string> {
    const parsed = parseFolderInput(baseFolder);
    const key = parsed || "__root__";
    const cached = this.imageFolderCache.get(key);
    if (cached) return cached;
    let parentToken = parsed;
    if (!parentToken) {
      const root = await this.request(
        "GET",
        "/drive/explorer/v2/root_folder/meta",
      );
      parentToken = typeof root.token === "string" ? root.token : "";
      requireValue(parentToken, "无法获取飞书云盘根目录");
    }
    try {
      const list = await this.request(
        "GET",
        "/drive/v1/files?page_size=200&folder_token=" +
          encodeURIComponent(parentToken),
      );
      const files = Array.isArray(list.files) ? (list.files as any[]) : [];
      const existing = files.find(
        (f) =>
          f?.type === "folder" && f?.name === "_annotation_images" && f?.token,
      );
      if (existing?.token) {
        this.imageFolderCache.set(key, String(existing.token));
        return String(existing.token);
      }
      const created = await this.request(
        "POST",
        "/drive/v1/files/create_folder",
        {
          name: "_annotation_images",
          folder_token: parentToken,
        },
      );
      if (typeof created.token === "string" && created.token) {
        this.imageFolderCache.set(key, created.token);
        return created.token;
      }
    } catch {
      // Fall back to uploading directly into the parent/root folder if listing or creating subfolder is not permitted.
    }
    this.imageFolderCache.set(key, parentToken);
    return parentToken;
  }
  async anchor(
    doc: string,
    block: string,
    revision: number,
    elements: any[],
  ): Promise<void> {
    await this.transport.waitForDocumentWrite();
    await this.request(
      "PATCH",
      "/docx/v1/documents/" +
        encodeURIComponent(doc) +
        "/blocks/" +
        encodeURIComponent(block) +
        "?document_revision_id=" +
        revision,
      { update_text_elements: { elements } },
    );
  }
}

function parseFolderInput(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const match = trimmed.match(/\/folder\/([A-Za-z0-9]+)/);
  if (match) return match[1];
  return /^[A-Za-z0-9]+$/.test(trimmed) ? trimmed : "";
}
