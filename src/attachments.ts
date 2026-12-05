import { mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { v7 as uuidv7 } from "uuid";
import sharp from "sharp";
import type { Metadata, OutputInfo } from "sharp";
import { BusError } from "./errors.js";
import type { AttachmentRow } from "./db.js";
import { MessageStore } from "./db.js";
import type { AttachmentRef, BusConfig } from "./types.js";

const ALLOWED_MIME = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

const MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

const MAX_ATTACHMENTS_PER_MESSAGE = 10;
const MAX_LONG_EDGE = 1600;
const THUMB_LONG_EDGE = 320;
const WEBP_QUALITY = 80;
const THUMB_QUALITY = 72;

export function sniffImageMime(buffer: Buffer): string | null {
  if (buffer.length < 12) return null;
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return "image/png";
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  const header = buffer.subarray(0, 6).toString("ascii");
  if (header === "GIF87a" || header === "GIF89a") {
    return "image/gif";
  }
  if (
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

function safeFilename(name: string, mime: string): string {
  const raw = basename(name || `image.${MIME_EXT[mime] ?? "bin"}`);
  const cleaned = raw
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, "_")
    .trim()
    .slice(0, 120);
  return cleaned || `image.${MIME_EXT[mime] ?? "bin"}`;
}

function dateBucket(iso: string): string {
  return iso.slice(0, 10).replace(/-/g, "/");
}

export class AttachmentService {
  private readonly store: MessageStore;
  private readonly config: BusConfig;
  private readonly root: string;

  constructor(store: MessageStore, config: BusConfig) {
    this.store = store;
    this.config = config;
    this.root = resolve(config.attachmentDir);
    mkdirSync(this.root, { recursive: true });
  }

  async ingestBuffer(
    buffer: Buffer,
    options: { roomId: string; filename?: string; declaredMime?: string },
  ): Promise<AttachmentRow> {
    if (options.declaredMime && !ALLOWED_MIME.has(options.declaredMime)) {
      throw new BusError(
        "UNSUPPORTED_MEDIA_TYPE",
        "only png, jpeg, webp and gif images are accepted",
        415,
      );
    }
    if (buffer.length === 0) {
      throw new BusError("INVALID_ARGUMENT", "empty image", 400);
    }
    if (buffer.length > this.config.attachmentMaxBytes) {
      throw new BusError(
        "ATTACHMENT_TOO_LARGE",
        `image exceeds the ${this.config.attachmentMaxBytes} byte limit`,
        413,
      );
    }

    const sourceMime = sniffImageMime(buffer);
    if (!sourceMime) {
      throw new BusError(
        "UNSUPPORTED_MEDIA_TYPE",
        "only png, jpeg, webp and gif images are accepted",
        415,
      );
    }

    let metadata: Metadata;
    let compressed: { data: Buffer; info: OutputInfo };
    let thumbnail: Buffer;
    try {
      metadata = await sharp(buffer).metadata();
      compressed = await sharp(buffer)
        .rotate()
        .resize({
          width: MAX_LONG_EDGE,
          height: MAX_LONG_EDGE,
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: WEBP_QUALITY })
        .toBuffer({ resolveWithObject: true });
      thumbnail = await sharp(compressed.data)
        .resize({
          width: THUMB_LONG_EDGE,
          height: THUMB_LONG_EDGE,
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: THUMB_QUALITY })
        .toBuffer();
    } catch {
      throw new BusError(
        "UNSUPPORTED_MEDIA_TYPE",
        "cannot decode image; the file may be corrupt",
        415,
      );
    }

    const id = `att_${uuidv7()}`;
    const createdAt = new Date().toISOString();
    const relativeDir = dateBucket(createdAt);
    const absoluteDir = join(this.root, relativeDir);
    mkdirSync(absoluteDir, { recursive: true });

    const relativePath = join(relativeDir, `${id}.webp`);
    const relativeThumb = join(relativeDir, `${id}_thumb.webp`);
    const absolutePath = join(this.root, relativePath);
    const absoluteThumb = join(this.root, relativeThumb);

    let originalPath: string | null = null;
    let absoluteOriginal: string | null = null;
    if (this.config.attachmentKeepOriginal) {
      originalPath = join(relativeDir, `${id}_original.${MIME_EXT[sourceMime]}`);
      absoluteOriginal = join(this.root, originalPath);
    }

    try {
      writeFileSync(absolutePath, compressed.data);
      writeFileSync(absoluteThumb, thumbnail);
      if (absoluteOriginal) writeFileSync(absoluteOriginal, buffer);

      const row: AttachmentRow = {
        id,
        room_id: options.roomId,
        filename: safeFilename(options.filename ?? "", sourceMime),
        mime: "image/webp",
        size: compressed.data.length,
        width: compressed.info.width ?? null,
        height: compressed.info.height ?? null,
        path: relativePath,
        thumbnail_path: relativeThumb,
        original_size: buffer.length,
        original_width: metadata.width ?? null,
        original_height: metadata.height ?? null,
        original_path: originalPath,
        created_at: createdAt,
      };
      this.store.insertAttachment(row);
      return row;
    } catch (error) {
      for (const file of [absolutePath, absoluteThumb, absoluteOriginal]) {
        if (file) {
          try {
            unlinkSync(file);
          } catch {
            // best effort cleanup
          }
        }
      }
      if (error instanceof BusError) throw error;
      throw new BusError("INTERNAL", "failed to store attachment", 500);
    }
  }

  async ingestFile(roomId: string, filePath: string): Promise<AttachmentRow> {
    let size: number;
    try {
      const stat = statSync(filePath);
      if (!stat.isFile()) {
        throw new BusError("INVALID_ARGUMENT", "attachment path is not a file");
      }
      size = stat.size;
    } catch {
      throw new BusError("INVALID_ARGUMENT", "attachment file not found");
    }
    if (size > this.config.attachmentMaxBytes) {
      throw new BusError(
        "ATTACHMENT_TOO_LARGE",
        `image exceeds the ${this.config.attachmentMaxBytes} byte limit`,
        413,
      );
    }
    return this.ingestBuffer(readFileSync(filePath), {
      roomId,
      filename: basename(filePath),
    });
  }

  async resolveRefs(roomId: string, refs: string[]): Promise<string[]> {
    if (refs.length > MAX_ATTACHMENTS_PER_MESSAGE) {
      throw new BusError(
        "INVALID_ARGUMENT",
        `at most ${MAX_ATTACHMENTS_PER_MESSAGE} attachments per message`,
      );
    }
    const ids: string[] = [];
    for (const ref of refs) {
      if (/^att_[A-Za-z0-9-]+$/.test(ref)) {
        const row = this.store.getAttachment(ref);
        if (!row || row.room_id !== roomId) {
          throw new BusError("INVALID_ARGUMENT", "attachment not found in this room");
        }
        ids.push(row.id);
        continue;
      }
      const row = await this.ingestFile(roomId, ref);
      ids.push(row.id);
    }
    return [...new Set(ids)];
  }

  listForMessage(messageId: string): AttachmentRef[] {
    return this.store
      .listMessageAttachments(messageId)
      .map((row) => this.toRef(row));
  }

  find(id: string): AttachmentRow | undefined {
    return this.store.getAttachment(id);
  }

  filePath(row: AttachmentRow, kind: "stored" | "thumb" | "original"): string {
    const relative =
      kind === "stored"
        ? row.path
        : kind === "thumb"
          ? row.thumbnail_path
          : row.original_path;
    if (!relative) {
      throw new BusError("NOT_FOUND", "attachment file not found", 404);
    }
    const full = resolve(this.root, relative);
    if (full !== this.root && !full.startsWith(this.root + sep)) {
      throw new BusError("INTERNAL", "invalid attachment path", 500);
    }
    return full;
  }

  cleanup(): { deleted: number; freed_bytes: number } {
    const days = this.config.attachmentRetentionDays;
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const rows = this.store.deleteAttachmentsBefore(cutoff);
    let freed = 0;
    for (const row of rows) {
      for (const kind of ["stored", "thumb", "original"] as const) {
        try {
          const file = this.filePath(row, kind);
          freed += statSync(file).size;
          unlinkSync(file);
        } catch {
          // file may already be missing
        }
      }
    }
    return { deleted: rows.length, freed_bytes: freed };
  }

  toRef(row: AttachmentRow): AttachmentRef {
    const base = this.config.publicBaseUrl?.replace(/\/+$/, "") ?? "";
    return {
      id: row.id,
      filename: row.filename,
      mime: row.mime,
      size: row.size,
      original_size: row.original_size,
      width: row.width,
      height: row.height,
      original_width: row.original_width,
      original_height: row.original_height,
      url: `${base}/api/attachments/${encodeURIComponent(row.id)}`,
      thumbnail_url: row.thumbnail_path
        ? `${base}/api/attachments/${encodeURIComponent(row.id)}/thumb`
        : null,
    };
  }
}
