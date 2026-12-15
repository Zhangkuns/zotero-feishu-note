import { requireValue } from "./mapping";

export const ANNOTATION_IMAGES_FIELD = "zoteroFeishuNoteImages";
export const ANNOTATION_IMAGE_TAG = "_zfn-annotation-image";

export interface AnnotationImageRef {
  attachmentKey: string;
  name: string;
  mimeType: string;
  feishuToken?: string;
  feishuUrl?: string;
  sourceMediaToken?: string;
}

const MAX_POSITION_BYTES = 65000;

export function extensionForMime(mimeType: string): string {
  const normalized = mimeType.toLowerCase().split(";")[0].trim();
  if (normalized === "image/jpeg" || normalized === "image/jpg") return "jpg";
  if (normalized === "image/webp") return "webp";
  if (normalized === "image/gif") return "gif";
  if (normalized === "image/bmp") return "bmp";
  if (normalized === "image/svg+xml") return "svg";
  return "png";
}

export function mimeForExtension(name: string): string {
  const ext = name.toLowerCase().split(".").pop() || "";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "webp") return "image/webp";
  if (ext === "gif") return "image/gif";
  if (ext === "bmp") return "image/bmp";
  if (ext === "svg") return "image/svg+xml";
  return "image/png";
}

export function normalizeImageRefs(value: unknown): AnnotationImageRef[] {
  if (!Array.isArray(value)) return [];
  const refs: AnnotationImageRef[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const raw = entry as Record<string, unknown>;
    if (typeof raw.attachmentKey !== "string" || !raw.attachmentKey) continue;
    const name =
      typeof raw.name === "string" && raw.name
        ? raw.name
        : `${raw.attachmentKey}.png`;
    const mimeType =
      typeof raw.mimeType === "string" && raw.mimeType
        ? raw.mimeType
        : mimeForExtension(name);
    const ref: AnnotationImageRef = {
      attachmentKey: raw.attachmentKey,
      name,
      mimeType,
    };
    if (typeof raw.feishuToken === "string" && raw.feishuToken) {
      ref.feishuToken = raw.feishuToken;
    }
    if (typeof raw.feishuUrl === "string" && raw.feishuUrl) {
      ref.feishuUrl = raw.feishuUrl;
    }
    if (typeof raw.sourceMediaToken === "string" && raw.sourceMediaToken) {
      ref.sourceMediaToken = raw.sourceMediaToken;
    }
    refs.push(ref);
  }
  return refs;
}

export function parsePositionObject(
  serialized: string | undefined,
): Record<string, unknown> {
  if (!serialized) return {};
  const parsed = JSON.parse(serialized);
  requireValue(
    parsed && typeof parsed === "object" && !Array.isArray(parsed),
    "Zotero 批注选区格式无效",
  );
  return parsed as Record<string, unknown>;
}

export function readAnnotationImagesFromPosition(
  serialized: string | undefined,
): AnnotationImageRef[] {
  if (!serialized) return [];
  try {
    const position = parsePositionObject(serialized);
    return normalizeImageRefs(position[ANNOTATION_IMAGES_FIELD]);
  } catch {
    return [];
  }
}

export function positionWithImages(
  position: Record<string, unknown>,
  images: AnnotationImageRef[],
): string {
  const next: Record<string, unknown> = { ...position };
  if (images.length) {
    next[ANNOTATION_IMAGES_FIELD] = images;
  } else {
    delete next[ANNOTATION_IMAGES_FIELD];
  }
  const serialized = JSON.stringify(next);
  requireValue(
    new TextEncoder().encode(serialized).length <= MAX_POSITION_BYTES,
    "Zotero 批注选区超过大小限制",
  );
  return serialized;
}

export function getAnnotationImages(item: Zotero.Item): AnnotationImageRef[] {
  return readAnnotationImagesFromPosition(item.annotationPosition);
}

export async function setAnnotationImages(
  item: Zotero.Item,
  images: AnnotationImageRef[],
): Promise<void> {
  await Zotero.Items.loadDataTypes([item], ["annotationDeferred"]);
  const position = parsePositionObject(item.annotationPosition);
  item.annotationPosition = positionWithImages(position, images);
  await item.saveTx({ skipSelect: true });
}

export function parentPaperForAnnotation(
  annotation: Zotero.Item,
): Zotero.Item | undefined {
  const readingAttachment = annotation.parentID
    ? Zotero.Items.get(annotation.parentID)
    : undefined;
  if (!readingAttachment) return undefined;
  if (readingAttachment.parentID) {
    return Zotero.Items.get(readingAttachment.parentID) || undefined;
  }
  return readingAttachment;
}

export async function saveImageAttachment(
  parentItem: Zotero.Item,
  bytes: Uint8Array,
  mimeType: string,
  fileName: string,
): Promise<Zotero.Item> {
  const ioUtils = ztoolkit.getGlobal("IOUtils") as any;
  const pathUtils = ztoolkit.getGlobal("PathUtils") as any;
  const tempDir = Zotero.getTempDirectory();
  const safeName = fileName.replace(/[^A-Za-z0-9._-]+/g, "_");
  const tempPath = pathUtils.join(
    tempDir.path,
    `zfn-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safeName}`,
  );
  await ioUtils.write(tempPath, bytes);
  try {
    const attachment = await Zotero.Attachments.importFromFile({
      file: tempPath,
      parentItemID: parentItem.id,
      title: safeName,
      contentType: mimeType,
    });
    attachment.addTag(ANNOTATION_IMAGE_TAG);
    await attachment.saveTx({ skipSelect: true });
    return attachment;
  } finally {
    await ioUtils.remove(tempPath, { ignoreAbsent: true }).catch(() => {});
  }
}

export async function attachAnnotationImage(
  annotation: Zotero.Item,
  bytes: Uint8Array,
  mimeType: string,
  name?: string,
  extra?: Partial<AnnotationImageRef>,
): Promise<AnnotationImageRef> {
  await Zotero.Items.loadDataTypes([annotation], ["annotationDeferred"]);
  const parent = parentPaperForAnnotation(annotation);
  requireValue(parent, "无法定位批注所属文献条目");
  const ext = extensionForMime(mimeType);
  const fileName =
    name || `annotation-${annotation.key}-${Date.now().toString(36)}.${ext}`;
  const attachment = await saveImageAttachment(
    parent,
    bytes,
    mimeType,
    fileName,
  );
  const ref: AnnotationImageRef = {
    attachmentKey: attachment.key,
    name: fileName,
    mimeType,
    ...extra,
  };
  const current = getAnnotationImages(annotation);
  await setAnnotationImages(annotation, [...current, ref]);
  return ref;
}

export async function trashAnnotationImageAttachment(
  libraryID: number,
  attachmentKey: string,
): Promise<void> {
  const att = Zotero.Items.getByLibraryAndKey(libraryID, attachmentKey);
  if (!att || att.deleted || !att.isAttachment()) return;
  if (!att.hasTag(ANNOTATION_IMAGE_TAG)) return;
  att.deleted = true;
  await att.saveTx({ skipSelect: true });
}

export async function removeAnnotationImage(
  annotation: Zotero.Item,
  attachmentKey: string,
): Promise<void> {
  await Zotero.Items.loadDataTypes([annotation], ["annotationDeferred"]);
  const current = getAnnotationImages(annotation);
  const next = current.filter((img) => img.attachmentKey !== attachmentKey);
  if (next.length === current.length) return;
  await setAnnotationImages(annotation, next);
  await trashAnnotationImageAttachment(annotation.libraryID, attachmentKey);
}

export async function readAnnotationImageBytes(
  libraryID: number,
  attachmentKey: string,
): Promise<{ bytes: Uint8Array; mimeType: string; name: string } | undefined> {
  const att = Zotero.Items.getByLibraryAndKey(libraryID, attachmentKey);
  if (!att || att.deleted || !att.isAttachment()) return undefined;
  const path = await att.getFilePathAsync();
  if (!path) return undefined;
  const ioUtils = ztoolkit.getGlobal("IOUtils") as any;
  const bytes = (await ioUtils.read(path)) as Uint8Array;
  const name = String(att.attachmentFilename || att.getField("title") || "");
  const mimeType =
    att.attachmentContentType || mimeForExtension(name || "image.png");
  return { bytes, mimeType, name: name || `${attachmentKey}.png` };
}
