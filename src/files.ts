import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, extname, join, resolve, sep } from "node:path";
import sharp from "sharp";
import { sniffImageMime } from "./attachments.js";
import { validateSlug as validateProject } from "./config.js";
import { BusError } from "./errors.js";
import { requirePermission } from "./permissions.js";
import type { AgentConfig, FileStorageConfig } from "./types.js";

const MANIFEST_NAME = ".bus-files.json";
const MAX_PATH_LENGTH = 512;
const MAX_NAME_LENGTH = 180;
const MIN_FREE_DISK_BYTES = 16 * 1024 * 1024;

const VIDEO_EXTENSIONS = new Set([
  ".mp4",
  ".m4v",
  ".mov",
  ".avi",
  ".mkv",
  ".webm",
  ".flv",
  ".wmv",
  ".mpeg",
  ".mpg",
  ".3gp",
  ".3g2",
  ".ogv",
  ".ts",
  ".m2ts",
  ".mts",
  ".vob",
  ".rm",
  ".rmvb",
  ".asf",
]);

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

const TEXT_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".json",
  ".jsonl",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".css",
  ".scss",
  ".less",
  ".html",
  ".htm",
  ".xml",
  ".svg",
  ".yml",
  ".yaml",
  ".toml",
  ".ini",
  ".cfg",
  ".conf",
  ".csv",
  ".tsv",
  ".log",
  ".sh",
  ".bash",
  ".zsh",
  ".fish",
  ".py",
  ".rb",
  ".go",
  ".rs",
  ".java",
  ".kt",
  ".c",
  ".h",
  ".cc",
  ".cpp",
  ".hpp",
  ".cs",
  ".php",
  ".sql",
  ".env",
  ".lock",
  ".gitignore",
  ".dockerignore",
]);

const OFFICE_EXTENSIONS = new Set([
  ".doc",
  ".docx",
  ".ppt",
  ".pptx",
  ".xls",
  ".xlsx",
  ".odt",
  ".ods",
  ".odp",
]);

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jsonl": "application/x-ndjson; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".ts": "text/plain; charset=utf-8",
  ".tsx": "text/plain; charset=utf-8",
  ".jsx": "text/plain; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".xml": "text/xml; charset=utf-8",
  ".svg": "image/svg+xml",
  ".yml": "text/yaml; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".tsv": "text/tab-separated-values; charset=utf-8",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

export type FileKind = "image" | "text" | "pdf" | "office" | "binary";

export type FileEntry = {
  name: string;
  path: string;
  type: "file" | "dir";
  size: number | null;
  kind: FileKind | null;
  mime: string | null;
  uploader: string | null;
  uploader_id: string | null;
  uploaded_at: string | null;
  modified_at: string | null;
};

export type FileUsage = {
  used_bytes: number;
  limit_bytes: number;
  free_bytes: number | null;
  file_count: number;
  project_count: number;
};

export type FileReadResult = {
  name: string;
  path: string;
  size: number;
  mime: string;
  kind: FileKind;
  modified_at: string;
  uploader: string | null;
  encoding: "utf8" | "base64";
  content?: string;
  content_base64?: string;
};

export type FileUploadInput = {
  project: string;
  path?: string;
  filename: string;
  data: Buffer;
};

export type FileMetaEntry = {
  size: number;
  uploader: string;
  uploader_id: string;
  uploaded_at: string;
  modified_at: string;
};

export type ProjectFileStatus = {
  project: string;
  files: Record<string, FileMetaEntry>;
  pending_delete: boolean;
  updated_at: string;
  deleted_at?: string;
  deleted_by?: string;
};

export const DEFAULT_FILE_STORAGE: FileStorageConfig = {
  rootDir: "./data/files",
  maxBytes: 10 * 1024 * 1024,
  totalMaxBytes: 2 * 1024 * 1024 * 1024,
  imageMaxBytes: 512 * 1024,
  imageMaxDimension: 1600,
};

export function resolveFileStorage(config: { fileStorage?: FileStorageConfig }): FileStorageConfig {
  return config.fileStorage ?? DEFAULT_FILE_STORAGE;
}

function normalizeDir(raw: string | undefined): string {
  const value = String(raw ?? "").trim().replaceAll("\\", "/");
  if (!value || value === ".") return "";
  if (value.length > MAX_PATH_LENGTH) {
    throw new BusError("INVALID_ARGUMENT", `path must be at most ${MAX_PATH_LENGTH} characters`);
  }
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value) || value.includes("\0")) {
    throw new BusError("INVALID_ARGUMENT", "path must stay inside the project directory");
  }
  const parts = value.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new BusError("INVALID_ARGUMENT", "path must stay inside the project directory");
  }
  if (parts.includes(MANIFEST_NAME)) {
    throw new BusError("INVALID_ARGUMENT", "path is reserved");
  }
  return parts.join("/");
}

function relativePath(raw: string | undefined): string {
  const value = normalizeDir(raw);
  if (!value) {
    throw new BusError("INVALID_ARGUMENT", "path is required");
  }
  return value;
}

function sanitizeName(raw: string, field: string): string {
  const leaf = String(raw ?? "").replaceAll("\\", "/").split("/").pop() ?? "";
  let cleaned = leaf
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, "_")
    .replace(/[. ]+$/g, "")
    .trim();
  if (!cleaned || cleaned === "." || cleaned === "..") {
    throw new BusError("INVALID_ARGUMENT", `${field} is invalid`);
  }
  if (cleaned === MANIFEST_NAME) {
    throw new BusError("INVALID_ARGUMENT", `${field} is reserved`);
  }
  if (cleaned.length > MAX_NAME_LENGTH) {
    const ext = extname(cleaned).slice(0, 16);
    cleaned = `${cleaned.slice(0, MAX_NAME_LENGTH - ext.length)}${ext}`;
  }
  return cleaned;
}

function sniffVideo(buffer: Buffer): string | null {
  if (buffer.length >= 12) {
    const brand = buffer.subarray(4, 8).toString("ascii");
    if (brand === "ftyp") return "mp4/mov";
    if (buffer.subarray(0, 4).toString("ascii") === "RIFF") {
      const kind = buffer.subarray(8, 12).toString("ascii");
      if (kind === "AVI ") return "avi";
    }
  }
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x1a &&
    buffer[1] === 0x45 &&
    buffer[2] === 0xdf &&
    buffer[3] === 0xa3
  ) {
    return "matroska/webm";
  }
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x30 &&
    buffer[1] === 0x26 &&
    buffer[2] === 0xb2 &&
    buffer[3] === 0x75
  ) {
    return "asf/wmv";
  }
  if (buffer.length >= 4 && buffer.subarray(0, 4).toString("ascii") === "FLV\x01") {
    return "flv";
  }
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x00 &&
    buffer[1] === 0x00 &&
    buffer[2] === 0x01 &&
    (buffer[3] === 0xba || buffer[3] === 0xb3)
  ) {
    return "mpeg";
  }
  if (buffer.length >= 189 && buffer[0] === 0x47 && buffer[188] === 0x47) {
    return "mpeg-ts";
  }
  return null;
}

function isUtf8Text(buffer: Buffer): boolean {
  if (buffer.includes(0)) return false;
  const text = buffer.toString("utf8");
  return Buffer.from(text, "utf8").equals(buffer);
}

function mimeFor(name: string): string {
  return MIME_BY_EXT[extname(name).toLowerCase()] ?? "application/octet-stream";
}

function kindFor(name: string): FileKind {
  const ext = extname(name).toLowerCase();
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  if (ext === ".pdf") return "pdf";
  if (OFFICE_EXTENSIONS.has(ext)) return "office";
  if (TEXT_EXTENSIONS.has(ext)) return "text";
  return "binary";
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    const value = bytes / (1024 * 1024 * 1024);
    return `${Number.isInteger(value) ? value : value.toFixed(1)}G`;
  }
  if (bytes >= 1024 * 1024) {
    const value = bytes / (1024 * 1024);
    return `${Number.isInteger(value) ? value : value.toFixed(1)}M`;
  }
  if (bytes >= 1024) return `${Math.round(bytes / 1024)}K`;
  return `${bytes}B`;
}

/**
 * Server-side file store.
 *
 * Every project (board) owns one folder under `rootDir`; no git mirror,
 * worktree or branch is involved. Files live directly on the server disk and
 * a delete really removes them.
 */
export class FileService {
  private readonly root: string;
  private readonly maxBytes: number;
  private readonly totalMaxBytes: number;
  private readonly imageMaxBytes: number;
  private readonly imageMaxDimension: number;

  constructor(config: FileStorageConfig) {
    this.root = resolve(config.rootDir);
    this.maxBytes = config.maxBytes;
    this.totalMaxBytes = config.totalMaxBytes;
    this.imageMaxBytes = config.imageMaxBytes;
    this.imageMaxDimension = config.imageMaxDimension;
  }

  /** Create (or reuse) the project root folder. */
  ensureProject(projectRef: string): string {
    const project = validateProject(projectRef, "project");
    mkdirSync(this.root, { recursive: true });
    const dir = join(this.root, project);
    if (existsSync(dir) && lstatSync(dir).isSymbolicLink()) {
      throw new BusError("FORBIDDEN", "refusing to use a symlinked project directory", 403);
    }
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  list(projectRef: string, rawDir?: string): { project: string; path: string; entries: FileEntry[] } {
    const project = validateProject(projectRef, "project");
    const dir = normalizeDir(rawDir);
    const projectRoot = this.ensureProject(project);
    const target = this.assertPath(projectRoot, dir, true);
    const stat = lstatSync(target);
    if (stat.isSymbolicLink()) {
      throw new BusError("FORBIDDEN", "refusing to follow a symlink", 403);
    }
    if (!stat.isDirectory()) {
      throw new BusError("INVALID_ARGUMENT", "path is not a directory");
    }
    const manifest = this.readManifest(project);
    const entries: FileEntry[] = [];
    for (const dirent of readdirSync(target, { withFileTypes: true })) {
      if (dirent.name === MANIFEST_NAME) continue;
      if (dirent.isSymbolicLink()) continue;
      const childRel = dir ? `${dir}/${dirent.name}` : dirent.name;
      const childAbs = join(target, dirent.name);
      const childStat = lstatSync(childAbs);
      if (childStat.isSymbolicLink()) continue;
      if (childStat.isDirectory()) {
        entries.push({
          name: dirent.name,
          path: childRel,
          type: "dir",
          size: null,
          kind: null,
          mime: null,
          uploader: null,
          uploader_id: null,
          uploaded_at: null,
          modified_at: childStat.mtime.toISOString(),
        });
        continue;
      }
      if (!childStat.isFile()) continue;
      const meta = manifest.files[childRel];
      entries.push({
        name: dirent.name,
        path: childRel,
        type: "file",
        size: childStat.size,
        kind: kindFor(dirent.name),
        mime: mimeFor(dirent.name),
        uploader: meta?.uploader ?? null,
        uploader_id: meta?.uploader_id ?? null,
        uploaded_at: meta?.uploaded_at ?? childStat.mtime.toISOString(),
        modified_at: meta?.modified_at ?? childStat.mtime.toISOString(),
      });
    }
    entries.sort((left, right) => {
      if (left.type !== right.type) return left.type === "dir" ? -1 : 1;
      if (left.type === "dir") return left.name.localeCompare(right.name);
      return String(right.uploaded_at ?? "").localeCompare(String(left.uploaded_at ?? ""));
    });
    return { project, path: dir, entries };
  }

  usage(): FileUsage {
    mkdirSync(this.root, { recursive: true });
    let used = 0;
    let files = 0;
    const projects = readdirSync(this.root, { withFileTypes: true }).filter((entry) =>
      entry.isDirectory(),
    );
    for (const project of projects) {
      const projectRoot = join(this.root, project.name);
      const stack = [projectRoot];
      while (stack.length > 0) {
        const current = stack.pop()!;
        for (const dirent of readdirSync(current, { withFileTypes: true })) {
          if (dirent.name === MANIFEST_NAME) continue;
          const abs = join(current, dirent.name);
          const stat = lstatSync(abs);
          if (stat.isSymbolicLink()) continue;
          if (stat.isDirectory()) {
            stack.push(abs);
          } else if (stat.isFile()) {
            used += stat.size;
            files += 1;
          }
        }
      }
    }
    let free: number | null = null;
    try {
      const info = statfsSync(this.root);
      free = Number(info.bavail) * Number(info.bsize);
    } catch {
      free = null;
    }
    return {
      used_bytes: used,
      limit_bytes: this.totalMaxBytes,
      free_bytes: free,
      file_count: files,
      project_count: projects.length,
    };
  }

  async upload(actor: AgentConfig, input: FileUploadInput): Promise<FileEntry> {
    requirePermission(actor, "file.upload");
    const project = validateProject(input.project, "project");
    const dir = normalizeDir(input.path);
    const name = sanitizeName(input.filename, "filename");
    const data = input.data;
    if (data.length === 0) {
      throw new BusError("INVALID_ARGUMENT", "empty file");
    }
    if (data.length > this.maxBytes) {
      throw new BusError(
        "FILE_TOO_LARGE",
        `超过 ${formatBytes(this.maxBytes)} 上限，请先压缩或换种方式传`,
        413,
        { max_bytes: this.maxBytes },
      );
    }
    await this.validatePayload(name, data);

    const projectRoot = this.ensureProject(project);
    this.ensureDir(projectRoot, dir);
    const rel = dir ? `${dir}/${name}` : name;
    const target = this.assertPath(projectRoot, rel, false);
    if (existsSync(target)) {
      const stat = lstatSync(target);
      if (stat.isSymbolicLink()) {
        throw new BusError("FORBIDDEN", "refusing to write through a symlink", 403);
      }
      if (!stat.isFile()) {
        throw new BusError("INVALID_ARGUMENT", `${name} is not a file`);
      }
    }
    const existing = existsSync(target) ? statSync(target).size : 0;
    this.assertCapacity(data.length, existing);
    const now = new Date().toISOString();
    this.writeAtomic(target, data);
    const manifest = this.readManifest(project);
    manifest.files[rel] = {
      size: data.length,
      uploader: actor.name,
      uploader_id: actor.id,
      uploaded_at: now,
      modified_at: now,
    };
    manifest.updated_at = now;
    this.writeManifest(project, manifest);
    return {
      name,
      path: rel,
      type: "file",
      size: data.length,
      kind: kindFor(name),
      mime: mimeFor(name),
      uploader: actor.name,
      uploader_id: actor.id,
      uploaded_at: manifest.files[rel].uploaded_at,
      modified_at: now,
    };
  }

  readFile(projectRef: string, rawPath: string): {
    name: string;
    path: string;
    size: number;
    mime: string;
    kind: FileKind;
    modified_at: string;
    uploader: string | null;
    data: Buffer;
  } {
    const project = validateProject(projectRef, "project");
    const rel = relativePath(rawPath);
    const projectRoot = this.ensureProject(project);
    const target = this.assertPath(projectRoot, rel, true);
    const stat = lstatSync(target);
    if (stat.isSymbolicLink()) {
      throw new BusError("FORBIDDEN", "refusing to follow a symlink", 403);
    }
    if (!stat.isFile()) {
      throw new BusError("INVALID_ARGUMENT", "path is not a file");
    }
    if (stat.size > this.maxBytes) {
      throw new BusError(
        "FILE_TOO_LARGE",
        `file exceeds the ${formatBytes(this.maxBytes)} limit`,
        413,
      );
    }
    const meta = this.readManifest(project).files[rel];
    const name = basename(rel);
    return {
      name,
      path: rel,
      size: stat.size,
      mime: mimeFor(name),
      kind: kindFor(name),
      modified_at: meta?.modified_at ?? stat.mtime.toISOString(),
      uploader: meta?.uploader ?? null,
      data: readFileSync(target),
    };
  }

  /** Read a file for MCP: text is UTF-8, everything else base64. */
  read(
    project: string,
    input: { path: string; encoding?: "utf8" | "base64" },
  ): FileReadResult {
    const file = this.readFile(project, input.path);
    const wantBase64 = input.encoding === "base64" || file.kind !== "text";
    if (wantBase64) {
      return {
        name: file.name,
        path: file.path,
        size: file.size,
        mime: file.mime,
        kind: file.kind,
        modified_at: file.modified_at,
        uploader: file.uploader,
        encoding: "base64",
        content_base64: file.data.toString("base64"),
      };
    }
    if (!isUtf8Text(file.data)) {
      return {
        name: file.name,
        path: file.path,
        size: file.size,
        mime: file.mime,
        kind: file.kind,
        modified_at: file.modified_at,
        uploader: file.uploader,
        encoding: "base64",
        content_base64: file.data.toString("base64"),
      };
    }
    return {
      name: file.name,
      path: file.path,
      size: file.size,
      mime: file.mime,
      kind: file.kind,
      modified_at: file.modified_at,
      uploader: file.uploader,
      encoding: "utf8",
      content: file.data.toString("utf8"),
    };
  }

  /** Save an online-edited text file. */
  saveText(actor: AgentConfig, projectRef: string, rawPath: string, content: string): FileEntry {
    requirePermission(actor, "file.upload");
    const project = validateProject(projectRef, "project");
    const rel = relativePath(rawPath);
    if (kindFor(rel) !== "text") {
      throw new BusError(
        "UNSUPPORTED_MEDIA_TYPE",
        "only text files can be edited online; download and re-upload binaries",
        415,
      );
    }
    const data = Buffer.from(content, "utf8");
    if (data.length > this.maxBytes) {
      throw new BusError(
        "FILE_TOO_LARGE",
        `超过 ${formatBytes(this.maxBytes)} 上限，请先压缩或换种方式传`,
        413,
      );
    }
    const projectRoot = this.ensureProject(project);
    const target = this.assertPath(projectRoot, rel, true);
    const stat = lstatSync(target);
    if (stat.isSymbolicLink()) {
      throw new BusError("FORBIDDEN", "refusing to write through a symlink", 403);
    }
    if (!stat.isFile()) {
      throw new BusError("INVALID_ARGUMENT", "path is not a file");
    }
    this.assertCapacity(data.length, stat.size);
    const now = new Date().toISOString();
    this.writeAtomic(target, data);
    const manifest = this.readManifest(project);
    const previous = manifest.files[rel];
    manifest.files[rel] = {
      size: data.length,
      uploader: previous?.uploader ?? actor.name,
      uploader_id: previous?.uploader_id ?? actor.id,
      uploaded_at: previous?.uploaded_at ?? now,
      modified_at: now,
    };
    manifest.updated_at = now;
    this.writeManifest(project, manifest);
    const name = basename(rel);
    return {
      name,
      path: rel,
      type: "file",
      size: data.length,
      kind: kindFor(name),
      mime: mimeFor(name),
      uploader: manifest.files[rel].uploader,
      uploader_id: manifest.files[rel].uploader_id,
      uploaded_at: manifest.files[rel].uploaded_at,
      modified_at: now,
    };
  }

  mkdir(actor: AgentConfig, projectRef: string, rawDir: string, rawName: string): FileEntry {
    requirePermission(actor, "file.manage");
    const project = validateProject(projectRef, "project");
    const parent = normalizeDir(rawDir);
    const name = sanitizeName(rawName, "name");
    const projectRoot = this.ensureProject(project);
    this.ensureDir(projectRoot, parent);
    const rel = parent ? `${parent}/${name}` : name;
    const target = this.assertPath(projectRoot, rel, false);
    if (existsSync(target)) {
      throw new BusError("CONFLICT", "directory already exists", 409);
    }
    mkdirSync(target);
    const now = new Date().toISOString();
    const manifest = this.readManifest(project);
    manifest.updated_at = now;
    this.writeManifest(project, manifest);
    return {
      name,
      path: rel,
      type: "dir",
      size: null,
      kind: null,
      mime: null,
      uploader: actor.name,
      uploader_id: actor.id,
      uploaded_at: null,
      modified_at: now,
    };
  }

  renameDir(actor: AgentConfig, projectRef: string, rawPath: string, rawName: string): FileEntry {
    requirePermission(actor, "file.manage");
    const project = validateProject(projectRef, "project");
    const rel = relativePath(rawPath);
    const name = sanitizeName(rawName, "name");
    const projectRoot = this.ensureProject(project);
    const target = this.assertPath(projectRoot, rel, true);
    const stat = lstatSync(target);
    if (stat.isSymbolicLink()) {
      throw new BusError("FORBIDDEN", "refusing to follow a symlink", 403);
    }
    if (!stat.isDirectory()) {
      throw new BusError("INVALID_ARGUMENT", "only directories can be renamed");
    }
    const parent = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
    const next = parent ? `${parent}/${name}` : name;
    if (next === rel) {
      throw new BusError("INVALID_ARGUMENT", "new name is unchanged");
    }
    const nextTarget = this.assertPath(projectRoot, next, false);
    if (existsSync(nextTarget)) {
      throw new BusError("CONFLICT", "directory already exists", 409);
    }
    renameSync(target, nextTarget);
    const now = new Date().toISOString();
    const manifest = this.readManifest(project);
    const moved: Record<string, FileMetaEntry> = {};
    const prefix = `${rel}/`;
    for (const [key, value] of Object.entries(manifest.files)) {
      if (key === rel || key.startsWith(prefix)) {
        moved[`${next}${key.slice(rel.length)}`] = value;
      } else {
        moved[key] = value;
      }
    }
    manifest.files = moved;
    manifest.updated_at = now;
    this.writeManifest(project, manifest);
    return {
      name,
      path: next,
      type: "dir",
      size: null,
      kind: null,
      mime: null,
      uploader: actor.name,
      uploader_id: actor.id,
      uploaded_at: null,
      modified_at: now,
    };
  }

  remove(actor: AgentConfig, projectRef: string, rawPath: string): {
    deleted: true;
    path: string;
    type: "file" | "dir";
  } {
    requirePermission(actor, "file.manage");
    const project = validateProject(projectRef, "project");
    const rel = relativePath(rawPath);
    const projectRoot = this.ensureProject(project);
    const target = this.assertPath(projectRoot, rel, true);
    const stat = lstatSync(target);
    if (stat.isSymbolicLink()) {
      throw new BusError("FORBIDDEN", "refusing to follow a symlink", 403);
    }
    const type: "file" | "dir" = stat.isDirectory() ? "dir" : "file";
    if (type === "dir") {
      rmSync(target, { recursive: true, force: false });
    } else {
      rmSync(target, { force: false });
    }
    const now = new Date().toISOString();
    const manifest = this.readManifest(project);
    const prefix = `${rel}/`;
    for (const key of Object.keys(manifest.files)) {
      if (key === rel || key.startsWith(prefix)) delete manifest.files[key];
    }
    manifest.updated_at = now;
    this.writeManifest(project, manifest);
    return { deleted: true, path: rel, type };
  }

  projectStatus(projectRef: string): ProjectFileStatus {
    const project = validateProject(projectRef, "project");
    return this.readManifest(project);
  }

  markProjectPendingDelete(
    projectRef: string,
    deletedBy: string,
    deletedAt = new Date().toISOString(),
  ): ProjectFileStatus {
    const project = validateProject(projectRef, "project");
    const manifest = this.readManifest(project);
    manifest.pending_delete = true;
    manifest.deleted_at = deletedAt;
    manifest.deleted_by = deletedBy;
    manifest.updated_at = new Date().toISOString();
    this.writeManifest(project, manifest);
    return manifest;
  }

  restoreProject(projectRef: string): ProjectFileStatus {
    const project = validateProject(projectRef, "project");
    const manifest = this.readManifest(project);
    manifest.pending_delete = false;
    delete manifest.deleted_at;
    delete manifest.deleted_by;
    manifest.updated_at = new Date().toISOString();
    this.writeManifest(project, manifest);
    return manifest;
  }

  private assertCapacity(incoming: number, replacing: number): void {
    const usage = this.usage();
    const nextUsed = usage.used_bytes - replacing + incoming;
    if (nextUsed > this.totalMaxBytes) {
      throw new BusError(
        "STORAGE_FULL",
        `服务器文件空间不足：已用 ${formatBytes(usage.used_bytes)}，上限 ${formatBytes(
          this.totalMaxBytes,
        )}，请先删除文件`,
        507,
        { used_bytes: usage.used_bytes, limit_bytes: this.totalMaxBytes },
      );
    }
    if (usage.free_bytes !== null && usage.free_bytes < incoming + MIN_FREE_DISK_BYTES) {
      throw new BusError(
        "DISK_FULL",
        `服务器磁盘剩余空间不足（剩余 ${formatBytes(usage.free_bytes)}），已拒绝上传`,
        507,
        { free_bytes: usage.free_bytes },
      );
    }
  }

  private async validatePayload(name: string, data: Buffer): Promise<void> {
    const ext = extname(name).toLowerCase();
    const video = sniffVideo(data);
    if (VIDEO_EXTENSIONS.has(ext) || video) {
      throw new BusError(
        "UNSUPPORTED_MEDIA_TYPE",
        `video files are not accepted (${video ?? ext})`,
        415,
      );
    }
    if (!IMAGE_EXTENSIONS.has(ext)) return;
    const mime = sniffImageMime(data);
    if (!mime) {
      throw new BusError(
        "UNSUPPORTED_MEDIA_TYPE",
        "image extension does not match a png/jpeg/webp/gif header",
        415,
      );
    }
    if (data.length > this.imageMaxBytes) {
      throw new BusError(
        "FILE_TOO_LARGE",
        `image exceeds the ${this.imageMaxBytes} byte limit; compress it before upload`,
        413,
        { image_max_bytes: this.imageMaxBytes },
      );
    }
    let metadata;
    try {
      metadata = await sharp(data).metadata();
    } catch {
      throw new BusError("UNSUPPORTED_MEDIA_TYPE", "cannot decode image", 415);
    }
    const width = metadata.width ?? 0;
    const height = metadata.height ?? 0;
    if (width > this.imageMaxDimension || height > this.imageMaxDimension) {
      throw new BusError(
        "FILE_TOO_LARGE",
        `image is ${width}x${height}, above the ${this.imageMaxDimension}px limit; compress it before upload`,
        413,
        { image_max_dimension: this.imageMaxDimension, width, height },
      );
    }
  }

  private assertPath(projectRoot: string, rel: string, mustExist: boolean): string {
    const root = resolve(projectRoot);
    const target = resolve(root, rel);
    if (target !== root && !target.startsWith(`${root}${sep}`)) {
      throw new BusError("FORBIDDEN", "path escapes the project directory", 403);
    }
    let current = root;
    if (rel) {
      for (const part of rel.split("/")) {
        current = join(current, part);
        if (!existsSync(current)) break;
        if (lstatSync(current).isSymbolicLink()) {
          throw new BusError("FORBIDDEN", "refusing to follow a symlink", 403);
        }
      }
    }
    if (mustExist && !existsSync(target)) {
      throw new BusError("NOT_FOUND", "path not found", 404);
    }
    return target;
  }

  private ensureDir(projectRoot: string, rel: string): void {
    let current = resolve(projectRoot);
    if (!rel) return;
    for (const part of rel.split("/")) {
      current = join(current, part);
      if (existsSync(current)) {
        const stat = lstatSync(current);
        if (stat.isSymbolicLink()) {
          throw new BusError("FORBIDDEN", "refusing to write through a symlink", 403);
        }
        if (!stat.isDirectory()) {
          throw new BusError("INVALID_ARGUMENT", `${part} is not a directory`);
        }
      } else {
        mkdirSync(current);
      }
    }
  }

  private writeAtomic(target: string, data: Buffer): void {
    const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(tmp, data, { mode: 0o600 });
    renameSync(tmp, target);
  }

  private manifestPath(project: string): string {
    return join(this.root, project, MANIFEST_NAME);
  }

  private readManifest(projectRef: string): ProjectFileStatus {
    const project = validateProject(projectRef, "project");
    const file = this.manifestPath(project);
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<ProjectFileStatus>;
      return {
        project,
        files: parsed.files && typeof parsed.files === "object" ? parsed.files : {},
        pending_delete: Boolean(parsed.pending_delete),
        updated_at: parsed.updated_at ?? new Date().toISOString(),
        ...(parsed.deleted_at ? { deleted_at: parsed.deleted_at } : {}),
        ...(parsed.deleted_by ? { deleted_by: parsed.deleted_by } : {}),
      };
    } catch {
      return {
        project,
        files: {},
        pending_delete: false,
        updated_at: new Date().toISOString(),
      };
    }
  }

  private writeManifest(project: string, manifest: ProjectFileStatus): void {
    const dir = join(this.root, project);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, MANIFEST_NAME);
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  }
}

export { sanitizeName, normalizeDir };
