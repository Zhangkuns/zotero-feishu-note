import { hashValue } from "../../utils/hash";
import {
  replyMediaTokens,
  replyText,
  sourceIdentity,
  type AnnotationClient,
} from "./client";
import {
  ANNOTATION_IMAGES_FIELD,
  extensionForMime,
  normalizeImageRefs,
  saveImageAttachment,
  trashAnnotationImageAttachment,
  type AnnotationImageRef,
} from "./images";
import { requireValue } from "./mapping";
import { pdfAnchorLookup } from "./pdfAnchor";
import {
  blockText,
  commentRanges,
  textContainer,
  type NativeBlock,
} from "./ranges";
import type { AnnotationDetail } from "./store";

const relation = "dc:relation" satisfies _ZoteroTypes.RelationsPredicate;
const provenancePattern =
  /^https:\/\/my\.feishu\.cn\/docx\/[A-Za-z0-9]+\?zotero-feishu-note=[A-Za-z0-9_-]+#zfs-import=[a-f0-9]{64}$/;

const provenanceField = "zoteroFeishuNoteSource";

function legacyRelations(item: Zotero.Item) {
  return item
    .getRelationsByPredicate(relation)
    .filter((url) => provenancePattern.test(url));
}

function annotationPosition(item: Zotero.Item): Record<string, unknown> {
  const position = JSON.parse(item.annotationPosition);
  requireValue(
    position && typeof position === "object" && !Array.isArray(position),
    "Zotero 批注选区格式无效",
  );
  return position;
}

function incomingSource(item: Zotero.Item) {
  const legacy = legacyRelations(item)[0];
  try {
    const source = annotationPosition(item)[provenanceField];
    if (typeof source === "string" && provenancePattern.test(source))
      return source;
  } catch {
    // An unreadable position must not hide a legacy source from outgoing sync.
  }
  return legacy;
}

function positionWithSource(
  position: object,
  source: string,
  images?: AnnotationImageRef[],
) {
  // Zotero sync treats annotationPosition as a string, and the reader uses
  // only the geometry or selector fields inside it.
  const next: Record<string, unknown> = {
    ...position,
    [provenanceField]: source,
  };
  if (images && images.length) {
    next[ANNOTATION_IMAGES_FIELD] = images;
  } else {
    delete next[ANNOTATION_IMAGES_FIELD];
  }
  const serialized = JSON.stringify(next);
  requireValue(
    new TextEncoder().encode(serialized).length <= 65000,
    "Zotero 批注选区超过大小限制",
  );
  return serialized;
}

export function isIncomingAnnotation(item: Zotero.Item): boolean {
  return Boolean(incomingSource(item));
}

export async function migrateIncomingAnnotationRelations(): Promise<void> {
  // Include trashed annotations too: Zotero uploads their deleted status.
  const ids: number[] = await Zotero.DB.columnQueryAsync(
    `SELECT DISTINCT R.itemID FROM itemRelations R
     JOIN relationPredicates P USING (predicateID)
     JOIN itemAnnotations A USING (itemID)
     JOIN items I USING (itemID)
     WHERE P.predicate = ? AND I.libraryID = ? AND R.object GLOB ?`,
    [
      relation,
      Zotero.Libraries.userLibraryID,
      "https://my.feishu.cn/docx/*?zotero-feishu-note=*#zfs-import=*",
    ],
  );
  const items = await Zotero.Items.getAsync(ids);
  // Zotero defers loading saved positions until a reader needs them.
  await Zotero.Items.loadDataTypes(items, ["relations", "annotationDeferred"]);
  for (const item of items) {
    try {
      const legacy = legacyRelations(item);
      if (!legacy.length) continue;
      const source = incomingSource(item)!;
      item.annotationPosition = positionWithSource(
        annotationPosition(item),
        source,
      );
      for (const url of legacy) item.removeRelation(relation, url);
      await item.saveTx({ skipSelect: true });
    } catch (error) {
      Zotero.logError(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }
}

function selectedText(blocks: NativeBlock[], id: string): string {
  const ranges = blocks.flatMap((block) => {
    const elements = textContainer(block)?.elements;
    if (!elements) return [];
    const offsets = commentRanges(elements, id);
    if (!offsets.length) return [];
    const start = offsets[0];
    const end = offsets[offsets.length - 1] + 1;
    requireValue(end - start === offsets.length, "飞书评论的选区不连续");
    return [blockText(block).slice(start, end)];
  });
  requireValue(ranges.length === 1, "无法在飞书正文中核实单一选区");
  requireValue(
    ranges[0].trim() && !ranges[0].includes("\ufffc"),
    "飞书评论没有可定位的纯文字选区",
  );
  return ranges[0];
}

// Index normalized whitespace while retaining UTF-16 offsets into the raw text.
export function searchableText(raw: string) {
  let text = "";
  const starts: number[] = [];
  const ends: number[] = [];
  for (const token of raw.matchAll(/\s+|\S/gu)) {
    const value = /^\s/u.test(token[0]) ? " " : token[0];
    text += value;
    for (let index = 0; index < value.length; index++) {
      starts.push(token.index + (value === " " ? 0 : index));
      ends.push(token.index + (value === " " ? token[0].length : index + 1));
    }
  }
  return { text, starts, ends };
}

export function* matchingOffsets(raw: string, quote: string) {
  const needle = quote.trim().replace(/\s+/gu, " ");
  if (!needle) return;
  const { text, starts, ends } = searchableText(raw);
  for (
    let at = text.indexOf(needle);
    at !== -1;
    at = text.indexOf(needle, at + 1)
  )
    yield { start: starts[at], end: ends[at + needle.length - 1] };
}

export function htmlAnchor(body: HTMLElement, quote: string) {
  requireValue(quote.trim(), "飞书评论没有选中文字");
  const raw = body.textContent || "";
  const matches = matchingOffsets(raw, quote);
  const first = matches.next().value;
  requireValue(
    first && matches.next().done,
    "无法在 Zotero HTML 附件中唯一定位飞书选区",
  );
  // Zotero's snapshot reader counts the body's DOM text nodes in document order.
  // Reject hidden text and matches that bridge block boundaries in the HTML.
  const iterator = body.ownerDocument!.createNodeIterator(body, 4);
  let offset = 0;
  let block: Element | null | undefined;
  let count = 0;
  let sortOffset: number | undefined;
  for (let node = iterator.nextNode(); node; node = iterator.nextNode()) {
    const value = node.nodeValue || "";
    if (offset < first.end && offset + value.length > first.start) {
      const element = node.parentElement;
      requireValue(
        element && !element.closest("script,style,template,noscript,[hidden]"),
        "选区包含 HTML 中隐藏的文字",
      );
      const current = element.closest(
        "p,li,dt,dd,h1,h2,h3,h4,h5,h6,div,section,blockquote,pre,td,th,figcaption",
      );
      if (block === undefined) block = current;
      requireValue(block === current, "选区跨越多个 HTML 正文块");
      sortOffset ??= count + first.start - offset;
    }
    offset += value.length;
    count += value.trim().length;
    if (offset >= first.end) break;
  }
  return {
    text: raw.slice(first.start, first.end),
    pageLabel: "",
    sortIndex: String(sortOffset ?? first.start).padStart(7, "0"),
    position: { type: "TextPositionSelector", ...first },
  };
}

type Anchor =
  | ReturnType<typeof htmlAnchor>
  | {
      text: string;
      pageLabel: string;
      sortIndex: string;
      position: { pageIndex: number; rects: number[][] };
    };
export type AnchorLookup = (quote: string) => Anchor | Promise<Anchor>;

async function anchorLookup(attachment: Zotero.Item): Promise<AnchorLookup> {
  const path = await attachment.getFilePathAsync();
  requireValue(path, "请先在 Zotero 下载对应的阅读附件");
  if (attachment.attachmentReaderType === "pdf") return pdfAnchorLookup(path);
  requireValue(
    attachment.attachmentReaderType === "snapshot",
    "请将阅读附件更新为 Zotero 可批注的 HTML 或 PDF",
  );
  const html = await Zotero.File.getContentsAsync(path);
  requireValue(typeof html === "string", "无法读取 Zotero HTML 附件");
  const body = new DOMParser().parseFromString(html, "text/html").body;
  // The snapshot reader removes these nodes before resolving text positions.
  body
    ?.querySelectorAll("noscript,base")
    .forEach((node: Element) => node.remove());
  requireValue(body, "无法读取 Zotero HTML 正文");
  return (quote) => htmlAnchor(body, quote);
}

async function importedKey(source: string) {
  const digest = await hashValue(source);
  const alphabet = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
  let bits = BigInt("0x" + digest.slice(0, 10));
  let key = "";
  for (let index = 0; index < 8; index++) {
    key += alphabet[Number(bits % BigInt(alphabet.length))];
    bits /= BigInt(alphabet.length);
  }
  return key;
}

function anchorHash(
  text: string,
  comment: string,
  position: object,
  mediaTokens: string[] = [],
) {
  if (!mediaTokens.length) return hashValue({ text, comment, position });
  return hashValue({ text, comment, position, mediaTokens });
}

export async function importFeishuComments(
  client: AnnotationClient,
  doc: { document_id: string; url: string },
  blocks: NativeBlock[],
  cards: any[],
  attachment: Zotero.Item,
  outgoingIds: Set<string>,
  dryRun: boolean,
  canWrite: () => boolean,
  isDeleted: (key: string) => Promise<boolean>,
): Promise<AnnotationDetail[]> {
  let locate: Promise<AnchorLookup> | undefined;
  const details: AnnotationDetail[] = [];
  for (const card of cards) {
    const id = card.comment_id;
    if (
      typeof id !== "string" ||
      !/^[A-Za-z0-9_-]+$/.test(id) ||
      card.is_whole ||
      outgoingIds.has(id)
    )
      continue;
    const detail: AnnotationDetail = {
      annotationKey: id,
      commentId: id,
      status: "pending",
    };
    try {
      const root =
        card.reply_list?.replies?.[0] ||
        (await client.rootReply(doc.document_id, id));
      if (sourceIdentity(root)) continue;
      const comment = replyText(root).trim();
      const mediaTokens = replyMediaTokens(root);
      if (!comment && !mediaTokens.length) continue;
      const source = doc.url + "?zotero-feishu-note=" + id + "#zfs-import=";
      const key = await importedKey(source);
      const existing =
        Zotero.Items.getByLibraryAndKey(attachment.libraryID, key) || undefined;
      if (existing?.isAnnotation()) {
        await Zotero.Items.loadDataTypes(
          [existing],
          ["relations", "annotationDeferred"],
        );
      }
      const previous = existing?.isAnnotation() && incomingSource(existing);
      requireValue(
        !existing ||
          (previous &&
            previous.startsWith(source) &&
            existing.parentID === attachment.id),
        "飞书评论与已有 Zotero 条目冲突",
      );
      if (existing?.deleted || (!existing && (await isDeleted(key)))) continue;
      const quote = selectedText(blocks, id);
      locate ??= anchorLookup(attachment);
      const anchor = await (await locate)(quote);
      const checksum = await anchorHash(
        anchor.text,
        comment,
        anchor.position,
        mediaTokens,
      );
      detail.selectedText = anchor.text;
      if (previous === source + checksum) {
        detail.status = "unchanged";
      } else {
        let existingImages: AnnotationImageRef[] = [];
        if (existing) {
          const position = annotationPosition(existing);
          existingImages = normalizeImageRefs(
            position[ANNOTATION_IMAGES_FIELD],
          );
          const existingMediaTokens = existingImages
            .map((img) => img.sourceMediaToken)
            .filter((token): token is string => Boolean(token));
          delete position[provenanceField];
          delete position[ANNOTATION_IMAGES_FIELD];
          const current = await anchorHash(
            existing.annotationText,
            existing.annotationComment,
            position,
            existingMediaTokens,
          );
          requireValue(
            previous === source + current,
            "Zotero 中的飞书批注已被本地编辑，保留本地修改",
          );
        }
        if (dryRun) detail.status = "matched";
        else {
          requireValue(canWrite(), "飞书评论回写已停用或映射已变化");
          const nextImages = await syncIncomingImages(
            client,
            attachment,
            key,
            existingImages,
            mediaTokens,
          );
          const position = positionWithSource(
            anchor.position,
            source + checksum,
            nextImages,
          );
          const annotation = existing || new Zotero.Item("annotation");
          if (!existing) {
            annotation.libraryID = attachment.libraryID;
            annotation.key = key;
            await annotation.loadPrimaryData(false);
            annotation.parentID = attachment.id;
            annotation.annotationType = "highlight";
            annotation.annotationColor = "#2ea8e5";
          } else {
            for (const url of legacyRelations(annotation))
              annotation.removeRelation(relation, url);
          }
          annotation.annotationText = anchor.text;
          annotation.annotationComment = comment;
          annotation.annotationPageLabel = anchor.pageLabel;
          // Zotero serializes the sort index as a string.
          (
            annotation as unknown as { annotationSortIndex: string }
          ).annotationSortIndex = anchor.sortIndex;
          annotation.annotationPosition = position;
          await annotation.saveTx({ skipSelect: true });
          detail.status = "imported";
        }
      }
    } catch (error) {
      detail.error = error instanceof Error ? error.message : String(error);
    }
    details.push(detail);
  }
  return details;
}

async function syncIncomingImages(
  client: AnnotationClient,
  readingAttachment: Zotero.Item,
  annotationKey: string,
  existingImages: AnnotationImageRef[],
  mediaTokens: string[],
): Promise<AnnotationImageRef[]> {
  const localOnly = existingImages.filter((img) => !img.sourceMediaToken);
  const byToken = new Map<string, AnnotationImageRef>();
  for (const img of existingImages) {
    if (img.sourceMediaToken) byToken.set(img.sourceMediaToken, img);
  }
  const wanted = new Set(mediaTokens);
  for (const img of existingImages) {
    if (img.sourceMediaToken && !wanted.has(img.sourceMediaToken)) {
      await trashAnnotationImageAttachment(
        readingAttachment.libraryID,
        img.attachmentKey,
      );
    }
  }
  const parentItem =
    (readingAttachment.parentID
      ? Zotero.Items.get(readingAttachment.parentID)
      : undefined) || readingAttachment;
  const imported: AnnotationImageRef[] = [];
  for (let i = 0; i < mediaTokens.length; i++) {
    const token = mediaTokens[i];
    const reused = byToken.get(token);
    if (reused) {
      const existingAtt = Zotero.Items.getByLibraryAndKey(
        readingAttachment.libraryID,
        reused.attachmentKey,
      );
      if (existingAtt && !existingAtt.deleted) {
        imported.push(reused);
        continue;
      }
    }
    requireValue(client.downloadMedia, "当前客户端不支持下载飞书评论图片");
    const { bytes, mimeType } = await client.downloadMedia(token);
    const ext = extensionForMime(mimeType);
    const name = `feishu-${annotationKey}-${i + 1}.${ext}`;
    const saved = await saveImageAttachment(parentItem, bytes, mimeType, name);
    imported.push({
      attachmentKey: saved.key,
      name,
      mimeType,
      sourceMediaToken: token,
    });
  }
  return [...localOnly, ...imported];
}
