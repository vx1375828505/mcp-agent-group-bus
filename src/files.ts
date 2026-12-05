import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import sharp from "sharp";
import { sniffImageMime } from "./attachments.js";
import { validateSlug } from "./config.js";
import { BusError } from "./errors.js";
import type { AgentConfig, FileBridgeConfig } from "./types.js";

const MAX_PATH_LENGTH = 512;
const BRANCH_RE = /^feature\/([A-Za-z0-9][A-Za-z0-9_-]*)\/([A-Za-z0-9][A-Za-z0-9_-]{0,63})$/;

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

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".ts": "text/plain; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".yml": "text/yaml; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
};

export type FileEntry = {
  name: string;
  path: string;
  type: "file" | "dir";
  size: number | null;
};

export type FileChange = {
  path: string;
  status: string;
  additions: number | null;
  deletions: number | null;
};

export type FileBranchSummary = {
  branch: string;
  agent_id: string;
  slug: string;
  commits: number;
  files: FileChange[];
  updated_at: string | null;
  unpushed: boolean;
};

export type FileStatusResult = {
  main: string;
  current: string | null;
  branches: FileBranchSummary[];
};

export type FileReadResult = {
  branch: string;
  path: string;
  size: number;
  mime: string;
  encoding: "utf8" | "base64";
  content?: string;
  content_base64?: string;
};

export type FileWriteInput = {
  path: string;
  content?: string;
  content_base64?: string;
  branch_slug?: string;
  /** Alias for branch_slug. */
  slug?: string;
  /** Project (board id/name); writes are classified under files/<project>/. */
  project?: string;
  message?: string;
};

export type ProjectFileMark = {
  project: string;
  files: Record<string, { bytes: number; commit: string | null; updated_at: string }>;
  pending_delete: boolean;
  updated_at: string;
  deleted_at?: string;
  deleted_by?: string;
};

export type FileWriteResult = {
  branch: string;
  agent_id: string;
  slug: string;
  path: string;
  bytes: number;
  changed: boolean;
  commit: string | null;
  pushed: false;
};

type GitOptions = {
  cwd?: string;
  allowFailure?: boolean;
  env?: NodeJS.ProcessEnv;
  input?: string | Buffer;
};

type GitResult = {
  status: number;
  stdout: string;
  stderr: string;
};

function normalizeSubdir(raw: string | undefined): string {
  const value = (raw ?? "").trim().replaceAll("\\", "/");
  if (!value || value === "." || value === "./") return "";
  if (value.startsWith("/") || value.includes("\0")) {
    throw new BusError("INVALID_ARGUMENT", "repository subdir must be a relative path");
  }
  const parts = value.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new BusError("INVALID_ARGUMENT", "repository subdir must not contain . or ..");
  }
  return parts.join("/");
}

function normalizeRelativePath(raw: string): string {
  const value = String(raw ?? "").trim().replaceAll("\\", "/");
  if (!value) {
    throw new BusError("INVALID_ARGUMENT", "path is required");
  }
  if (value.length > MAX_PATH_LENGTH) {
    throw new BusError("INVALID_ARGUMENT", `path must be at most ${MAX_PATH_LENGTH} characters`);
  }
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value) || value.includes("\0")) {
    throw new BusError("INVALID_ARGUMENT", "path must stay inside the configured repository subdir");
  }
  const parts = value.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new BusError("INVALID_ARGUMENT", "path must stay inside the configured repository subdir");
  }
  return parts.join("/");
}

function assertBranchName(branch: string): { agentId: string; slug: string } {
  const match = BRANCH_RE.exec(branch);
  if (!match) {
    throw new BusError("INVALID_ARGUMENT", "invalid branch name");
  }
  return { agentId: match[1], slug: match[2] };
}

const RESERVED_FILE_ROOTS = new Set(["sessions", "boards"]);

/**
 * AI 上传的文件只能进文件模块：会话目录（sessions/）和留言板目录（boards/）
 * 由服务端自己管理，拒绝智能体写入。
 */
function assertFileModulePath(rel: string): void {
  const root = rel.split("/")[0];
  if (RESERVED_FILE_ROOTS.has(root)) {
    throw new BusError(
      "FORBIDDEN",
      "sessions/ and boards/ are managed by the server; upload into the file module instead",
      403,
    );
  }
}

function normalizeProject(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === null || `${raw}`.trim() === "") return undefined;
  return validateSlug(`${raw}`.trim(), "project");
}

/** Prefix a path with files/<project>/ unless it already points at that project. */
function withProjectPath(rel: string, project: string | undefined): string {
  if (!project) return rel;
  const prefix = `files/${project}/`;
  if (rel.startsWith(prefix)) return rel;
  if (rel.startsWith("files/")) {
    throw new BusError(
      "FORBIDDEN",
      `path belongs to another project; use files/${project}/...`,
      403,
    );
  }
  return `${prefix}${rel}`;
}

/** Video sniffing is deliberately conservative: reject when either the
 * extension or the first bytes look like a video container. */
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

function decodeBase64(value: string): Buffer {
  const cleaned = value.replace(/\s+/g, "");
  if (cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    throw new BusError("INVALID_ARGUMENT", "content_base64 is not valid base64");
  }
  return Buffer.from(cleaned, "base64");
}

/**
 * Server-side file bridge.
 *
 * A bare mirror lives at `<repoDir>/mirror.git`; writes happen in disposable
 * worktrees. Only confirmed pushes update the main branch on origin, and the
 * mirror itself is never the source of truth (it can be deleted at any time).
 */
export class FileBridge {
  private readonly repoDir: string;
  private readonly mirror: string;
  private readonly worktreeRoot: string;
  private readonly subdir: string;
  private readonly mainBranch: string;
  private readonly remoteUrl?: string;
  private readonly maxBytes: number;
  private readonly imageMaxBytes: number;
  private readonly imageMaxDimension: number;
  private readonly tokenEnv: string;
  private readonly gitBin: string;

  constructor(config: FileBridgeConfig) {
    this.repoDir = resolve(config.repoDir);
    this.mirror = join(this.repoDir, "mirror.git");
    this.worktreeRoot = join(this.repoDir, "worktrees");
    this.subdir = normalizeSubdir(config.subdir);
    this.mainBranch = config.mainBranch || "main";
    this.remoteUrl = config.remoteUrl;
    this.maxBytes = config.maxBytes;
    this.imageMaxBytes = config.imageMaxBytes;
    this.imageMaxDimension = config.imageMaxDimension;
    this.tokenEnv = config.tokenEnv || "GITHUB_TOKEN";
    this.gitBin = config.gitBin || "git";
  }

  /** Clone the mirror from origin when it does not exist yet. */
  ensureRepo(): void {
    if (existsSync(join(this.mirror, "HEAD"))) return;
    if (!this.remoteUrl) {
      throw new BusError(
        "INTERNAL",
        "file bridge is not initialized; run scripts/ops/file-bridge clone",
        503,
      );
    }
    mkdirSync(this.repoDir, { recursive: true });
    const result = this.git(
      ["clone", "--mirror", this.remoteUrl, "mirror.git"],
      { cwd: this.repoDir, allowFailure: true, env: this.authEnv() },
    );
    if (result.status !== 0) {
      throw new BusError("INTERNAL", this.gitMessage(result), 502);
    }
  }

  /** Refresh refs from origin. */
  fetch(): void {
    this.ensureRepo();
    // Do not --prune: a mirror maps refs/* directly, so pruning would delete
    // local-only feature/<agent>/<slug> work branches.
    const result = this.git(["-C", this.mirror, "fetch", "origin"], {
      allowFailure: true,
      env: this.authEnv(),
    });
    if (result.status !== 0) {
      throw new BusError("INTERNAL", this.gitMessage(result), 502);
    }
  }

  /** List one directory on the agent's own branch (or main before any write). */
  list(
    agent: AgentConfig,
    input: { path?: string; branch_slug?: string; slug?: string; project?: string },
  ): {
    branch: string;
    path: string;
    entries: FileEntry[];
  } {
    this.ensureRepo();
    const base = input.path ? normalizeRelativePath(input.path) : "";
    if (base) assertFileModulePath(base);
    const project = normalizeProject(input.project);
    const rel = project
      ? (base ? withProjectPath(base, project) : `files/${project}`)
      : base;
    const { branch, ref } = this.resolveRef(agent, input.branch_slug ?? input.slug);
    const repoPath = this.toRepoPath(rel);
    const spec = repoPath ? `${ref}:${repoPath}` : ref;
    const type = this.git(["-C", this.mirror, "cat-file", "-t", spec], {
      allowFailure: true,
    });
    if (type.status !== 0) {
      throw new BusError("NOT_FOUND", "path not found", 404);
    }
    const kind = type.stdout.trim();
    if (kind === "blob") {
      const name = basename(rel);
      const size = this.blobSize(spec);
      return {
        branch,
        path: rel,
        entries: [{ name, path: rel, type: "file", size }],
      };
    }
    if (kind !== "tree") {
      throw new BusError("NOT_FOUND", "path not found", 404);
    }
    const listed = this.git(["-C", this.mirror, "ls-tree", "-z", "--long", spec]);
    const entries: FileEntry[] = [];
    for (const raw of listed.stdout.split("\0")) {
      if (!raw) continue;
      const tab = raw.indexOf("\t");
      if (tab === -1) continue;
      const meta = raw.slice(0, tab).split(/\s+/);
      const name = raw.slice(tab + 1);
      if (!name) continue;
      const objectType = meta[1] === "tree" ? "dir" : "file";
      const size = meta[3] && meta[3] !== "-" ? Number(meta[3]) : null;
      entries.push({
        name,
        path: rel ? `${rel}/${name}` : name,
        type: objectType,
        size,
      });
    }
    entries.sort((left, right) => {
      if (left.type !== right.type) return left.type === "dir" ? -1 : 1;
      return left.name.localeCompare(right.name);
    });
    return { branch, path: rel, entries };
  }

  /** Read a file from the agent's own branch (or main before any write). */
  read(
    agent: AgentConfig,
    input: {
      path: string;
      branch_slug?: string;
      slug?: string;
      project?: string;
      encoding?: "utf8" | "base64";
    },
  ): FileReadResult {
    this.ensureRepo();
    const base = normalizeRelativePath(input.path);
    assertFileModulePath(base);
    const project = normalizeProject(input.project);
    const rel = withProjectPath(base, project);
    const { branch, ref } = this.resolveRef(agent, input.branch_slug ?? input.slug);
    const spec = `${ref}:${this.toRepoPath(rel)}`;
    const type = this.git(["-C", this.mirror, "cat-file", "-t", spec], {
      allowFailure: true,
    });
    if (type.status !== 0 || type.stdout.trim() !== "blob") {
      throw new BusError("NOT_FOUND", "file not found", 404);
    }
    const size = this.blobSize(spec);
    if (size > this.maxBytes) {
      throw new BusError(
        "FILE_TOO_LARGE",
        `file exceeds the ${this.maxBytes} byte limit`,
        413,
      );
    }
    const data = this.gitBuffer(["-C", this.mirror, "cat-file", "blob", spec]);
    const ext = extname(rel).toLowerCase();
    const mime = MIME_BY_EXT[ext] ?? "application/octet-stream";
    const forceBase64 = input.encoding === "base64" || IMAGE_EXTENSIONS.has(ext);
    if (!forceBase64 && isUtf8Text(data)) {
      return {
        branch,
        path: rel,
        size,
        mime,
        encoding: "utf8",
        content: data.toString("utf8"),
      };
    }
    return {
      branch,
      path: rel,
      size,
      mime,
      encoding: "base64",
      content_base64: data.toString("base64"),
    };
  }

  /** Write a file into the agent's server-side work branch and commit it. */
  async write(agent: AgentConfig, input: FileWriteInput): Promise<FileWriteResult> {
    const slug = input.branch_slug ?? input.slug ?? "work";
    validateSlug(slug, "branch_slug");
    const base = normalizeRelativePath(input.path);
    assertFileModulePath(base);
    const project = normalizeProject(input.project);
    const rel = withProjectPath(base, project);
    const branch = this.branchFor(agent, slug);

    const hasText = input.content !== undefined;
    const hasBase64 = input.content_base64 !== undefined;
    if (hasText === hasBase64) {
      throw new BusError(
        "INVALID_ARGUMENT",
        "provide exactly one of content or content_base64",
      );
    }
    const data = hasBase64
      ? decodeBase64(input.content_base64 ?? "")
      : Buffer.from(input.content ?? "", "utf8");
    await this.validatePayload(rel, data);

    this.ensureRepo();
    this.assertMainExists();
    const worktree = this.ensureWorktree(branch);
    const repoPath = this.toRepoPath(rel);
    const target = join(worktree, repoPath);
    this.safeMkdir(worktree, dirname(repoPath));
    this.assertNoSymlink(target);
    writeFileSync(target, data);

    this.git(["-C", worktree, "add", "--", repoPath]);
    const status = this.git(["-C", worktree, "status", "--porcelain"]);
    if (!status.stdout.trim()) {
      return {
        branch,
        agent_id: agent.id,
        slug,
        path: rel,
        bytes: data.length,
        changed: false,
        commit: null,
        pushed: false,
      };
    }

    const author = this.authorFor(agent);
    const message =
      input.message?.replace(/[\r\n]+/g, " ").trim().slice(0, 500) ||
      `write ${rel}`;
    this.git(
      [
        "-c",
        `user.name=${author.name}`,
        "-c",
        `user.email=${author.email}`,
        "-C",
        worktree,
        "commit",
        "-m",
        message,
      ],
      { allowFailure: true },
    );
    const commit = this.git(["-C", worktree, "rev-parse", "HEAD"], {
      allowFailure: true,
    });
    if (commit.status !== 0) {
      throw new BusError("INTERNAL", this.gitMessage(commit), 500);
    }
    const commitId = commit.stdout.trim();
    if (project) {
      this.recordProjectFile(project, rel, data.length, commitId);
    }
    return {
      branch,
      agent_id: agent.id,
      slug,
      path: rel,
      bytes: data.length,
      changed: true,
      commit: commitId,
      pushed: false,
    };
  }

  private projectManifestPath(project: string): string {
    return join(this.repoDir, "projects", `${project}.json`);
  }

  private readProjectManifest(project: string): ProjectFileMark {
    const file = this.projectManifestPath(project);
    try {
      return JSON.parse(readFileSync(file, "utf8")) as ProjectFileMark;
    } catch {
      return {
        project,
        files: {},
        pending_delete: false,
        updated_at: new Date().toISOString(),
      };
    }
  }

  private writeProjectManifest(manifest: ProjectFileMark): void {
    const dir = join(this.repoDir, "projects");
    mkdirSync(dir, { recursive: true });
    const file = this.projectManifestPath(manifest.project);
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(manifest, null, 2)}\n`);
    renameSync(tmp, file);
  }

  private recordProjectFile(
    project: string,
    rel: string,
    bytes: number,
    commit: string | null,
  ): void {
    const manifest = this.readProjectManifest(project);
    manifest.files[rel] = {
      bytes,
      commit,
      updated_at: new Date().toISOString(),
    };
    manifest.updated_at = new Date().toISOString();
    this.writeProjectManifest(manifest);
  }

  /** Mark every file recorded under a project as pending delete (soft delete). */
  markProjectPendingDelete(
    projectRef: string,
    deletedBy: string,
    deletedAt = new Date().toISOString(),
  ): ProjectFileMark {
    const project = validateSlug(projectRef, "project");
    const manifest = this.readProjectManifest(project);
    manifest.pending_delete = true;
    manifest.deleted_at = deletedAt;
    manifest.deleted_by = deletedBy;
    manifest.updated_at = new Date().toISOString();
    this.writeProjectManifest(manifest);
    return manifest;
  }

  /** Restore a project and clear its pending-delete mark; files were never removed. */
  restoreProject(projectRef: string): ProjectFileMark {
    const project = validateSlug(projectRef, "project");
    const manifest = this.readProjectManifest(project);
    manifest.pending_delete = false;
    delete manifest.deleted_at;
    delete manifest.deleted_by;
    manifest.updated_at = new Date().toISOString();
    this.writeProjectManifest(manifest);
    return manifest;
  }

  projectStatus(projectRef: string): ProjectFileMark {
    return this.readProjectManifest(validateSlug(projectRef, "project"));
  }

  /** Summarize the agent's branches and their un-pushed changes. */
  status(agent: AgentConfig, branchSlug?: string, slug?: string): FileStatusResult {
    this.ensureRepo();
    const wanted = branchSlug ?? slug;
    const branches = wanted
      ? [this.branchFor(agent, validateSlug(wanted, "branch_slug"))]
      : this.listFeatureBranches(`feature/${agent.id}/`);
    const summaries: FileBranchSummary[] = [];
    for (const branch of branches) {
      if (!this.branchExists(branch)) continue;
      summaries.push(this.summarize(branch));
    }
    summaries.sort((left, right) =>
      String(right.updated_at ?? "").localeCompare(String(left.updated_at ?? "")),
    );
    return {
      main: this.mainBranch,
      current: summaries[0]?.branch ?? null,
      branches: summaries,
    };
  }

  /** All pending feature branches, newest first (human/admin view). */
  pending(): FileBranchSummary[] {
    this.ensureRepo();
    const summaries = this.listFeatureBranches()
      .map((branch) => this.summarize(branch))
      .filter((summary) => summary.commits > 0);
    summaries.sort((left, right) =>
      String(right.updated_at ?? "").localeCompare(String(left.updated_at ?? "")),
    );
    return summaries;
  }

  /** Unified diff of one branch relative to main, scoped to the subdir. */
  diff(branch: string, path?: string): string {
    assertBranchName(branch);
    this.ensureRepo();
    if (!this.branchExists(branch)) {
      throw new BusError("NOT_FOUND", "branch not found", 404);
    }
    const scope = path
      ? this.toRepoPath(normalizeRelativePath(path))
      : this.subdir;
    const args = [
      "-C",
      this.mirror,
      "diff",
      `${this.mainBranch}...${branch}`,
      "--",
    ];
    if (scope) args.push(scope);
    return this.git(args).stdout;
  }

  /**
   * Merge a branch into main and push it to origin. Only the human-facing API
   * calls this; agents never reach it. Git errors are returned verbatim.
   */
  push(branch: string): { branch: string; commit: string; output: string } {
    assertBranchName(branch);
    this.ensureRepo();
    if (!this.branchExists(branch)) {
      throw new BusError("NOT_FOUND", "branch not found", 404);
    }
    this.fetch();
    if (!this.branchExists(branch)) {
      throw new BusError("NOT_FOUND", "branch not found", 404);
    }
    this.assertBranchWithinSubdir(branch);

    const commits = this.commitsAhead(branch);
    if (commits === 0) {
      this.removeWorktree(branch);
      this.deleteBranch(branch);
      const head = this.git(["-C", this.mirror, "rev-parse", this.mainBranch]).stdout.trim();
      return { branch, commit: head, output: "already up to date" };
    }

    const mergePath = join(
      this.worktreeRoot,
      `merge-${process.pid}-${Date.now()}`,
    );
    mkdirSync(this.worktreeRoot, { recursive: true });
    this.git(["-C", this.mirror, "worktree", "prune"], { allowFailure: true });
    try {
      this.git(["-C", this.mirror, "worktree", "add", mergePath, this.mainBranch]);
      const author = { name: "file-bridge", email: "file-bridge@bus.local" };
      const merge = this.git(
        [
          "-c",
          `user.name=${author.name}`,
          "-c",
          `user.email=${author.email}`,
          "-C",
          mergePath,
          "merge",
          "--no-ff",
          branch,
          "-m",
          `Merge ${branch}`,
        ],
        { allowFailure: true },
      );
      if (merge.status !== 0) {
        throw new BusError("CONFLICT", this.gitMessage(merge), 409);
      }
      const pushed = this.git(
        [
          // A mirror clone sets remote.origin.mirror=true, which forbids an
          // explicit refspec; disable it for this one push.
          "-c",
          "remote.origin.mirror=false",
          "-C",
          this.mirror,
          "push",
          "origin",
          `${this.mainBranch}:${this.mainBranch}`,
        ],
        { allowFailure: true, env: this.authEnv() },
      );
      if (pushed.status !== 0) {
        throw new BusError("INTERNAL", this.gitMessage(pushed), 502);
      }
      const head = this.git(["-C", this.mirror, "rev-parse", this.mainBranch]).stdout.trim();
      this.removeWorktree(branch);
      this.deleteBranch(branch);
      return { branch, commit: head, output: this.gitMessage(pushed) };
    } finally {
      this.git(["-C", this.mirror, "worktree", "remove", "--force", mergePath], {
        allowFailure: true,
      });
      rmSync(mergePath, { recursive: true, force: true });
      this.git(["-C", this.mirror, "worktree", "prune"], { allowFailure: true });
    }
  }

  /** Discard a work branch and its worktree. */
  discard(branch: string): { branch: string; discarded: true } {
    assertBranchName(branch);
    this.ensureRepo();
    if (!this.branchExists(branch)) {
      throw new BusError("NOT_FOUND", "branch not found", 404);
    }
    this.removeWorktree(branch);
    this.deleteBranch(branch);
    return { branch, discarded: true };
  }

  private branchFor(agent: AgentConfig, slug: string): string {
    return `feature/${agent.id}/${slug}`;
  }

  private resolveRef(
    agent: AgentConfig,
    branchSlug: string | undefined,
  ): { branch: string; ref: string } {
    let branch: string;
    if (branchSlug) {
      branch = this.branchFor(agent, validateSlug(branchSlug, "branch_slug"));
    } else {
      const branches = this.listFeatureBranches(`feature/${agent.id}/`);
      branch = branches[0] ?? this.branchFor(agent, "work");
    }
    const ref = this.branchExists(branch) ? branch : this.mainBranch;
    return { branch, ref };
  }

  private listFeatureBranches(prefix = "feature/"): string[] {
    const result = this.git(
      [
        "-C",
        this.mirror,
        "for-each-ref",
        "--sort=-committerdate",
        "--format=%(refname:short)",
        `refs/heads/${prefix}`,
      ],
      { allowFailure: true },
    );
    if (result.status !== 0) return [];
    return result.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => BRANCH_RE.test(line));
  }

  private summarize(branch: string): FileBranchSummary {
    const parsed = assertBranchName(branch);
    const commits = this.commitsAhead(branch);
    const files = this.changedFiles(branch);
    const updated = this.git(
      ["-C", this.mirror, "log", "-1", "--format=%cI", branch],
      { allowFailure: true },
    );
    return {
      branch,
      agent_id: parsed.agentId,
      slug: parsed.slug,
      commits,
      files,
      updated_at: updated.status === 0 ? updated.stdout.trim() || null : null,
      unpushed: commits > 0,
    };
  }

  private commitsAhead(branch: string): number {
    const result = this.git(
      ["-C", this.mirror, "rev-list", "--count", `${this.mainBranch}..${branch}`],
      { allowFailure: true },
    );
    if (result.status !== 0) return 0;
    const value = Number(result.stdout.trim());
    return Number.isFinite(value) ? value : 0;
  }

  private changedFiles(branch: string): FileChange[] {
    const range = `${this.mainBranch}...${branch}`;
    const scope = this.subdir ? ["--", this.subdir] : [];
    const numbers = new Map<string, { additions: number | null; deletions: number | null }>();
    const numstat = this.git(
      ["-C", this.mirror, "diff", "--numstat", range, ...scope],
      { allowFailure: true },
    );
    for (const line of numstat.stdout.split("\n")) {
      if (!line.trim()) continue;
      const [added, removed, ...rest] = line.split("\t");
      if (rest.length === 0) continue;
      numbers.set(rest.join("\t"), {
        additions: added === "-" ? null : Number(added),
        deletions: removed === "-" ? null : Number(removed),
      });
    }
    const nameStatus = this.git(
      ["-C", this.mirror, "diff", "--name-status", range, ...scope],
      { allowFailure: true },
    );
    const changes: FileChange[] = [];
    for (const line of nameStatus.stdout.split("\n")) {
      if (!line.trim()) continue;
      const parts = line.split("\t");
      if (parts.length < 2) continue;
      const status = parts[0];
      const path = parts[parts.length - 1];
      const stat = numbers.get(path);
      changes.push({
        path,
        status,
        additions: stat?.additions ?? null,
        deletions: stat?.deletions ?? null,
      });
    }
    return changes;
  }

  private assertBranchWithinSubdir(branch: string): void {
    if (!this.subdir) return;
    const result = this.git(
      [
        "-C",
        this.mirror,
        "diff",
        "--name-only",
        `${this.mainBranch}...${branch}`,
      ],
      { allowFailure: true },
    );
    for (const path of result.stdout.split("\n")) {
      const value = path.trim();
      if (!value) continue;
      if (value !== this.subdir && !value.startsWith(`${this.subdir}/`)) {
        throw new BusError(
          "FORBIDDEN",
          `branch touches a path outside ${this.subdir}: ${value}`,
          403,
        );
      }
    }
  }

  private assertMainExists(): void {
    if (this.branchExists(this.mainBranch)) return;
    throw new BusError(
      "INTERNAL",
      `file bridge main branch "${this.mainBranch}" does not exist`,
      503,
    );
  }

  private branchExists(branch: string): boolean {
    return (
      this.git(["-C", this.mirror, "rev-parse", "--verify", `refs/heads/${branch}`], {
        allowFailure: true,
      }).status === 0
    );
  }

  private ensureWorktree(branch: string): string {
    const path = this.worktreePath(branch);
    if (existsSync(join(path, ".git"))) return path;
    rmSync(path, { recursive: true, force: true });
    mkdirSync(this.worktreeRoot, { recursive: true });
    this.git(["-C", this.mirror, "worktree", "prune"], { allowFailure: true });
    const result = this.branchExists(branch)
      ? this.git(["-C", this.mirror, "worktree", "add", path, branch], {
          allowFailure: true,
        })
      : this.git(
          ["-C", this.mirror, "worktree", "add", "-b", branch, path, this.mainBranch],
          { allowFailure: true },
        );
    if (result.status !== 0) {
      throw new BusError("INTERNAL", this.gitMessage(result), 500);
    }
    return path;
  }

  private worktreePath(branch: string): string {
    return join(this.worktreeRoot, branch.replaceAll("/", "__"));
  }

  private removeWorktree(branch: string): void {
    const path = this.worktreePath(branch);
    this.git(["-C", this.mirror, "worktree", "remove", "--force", path], {
      allowFailure: true,
    });
    rmSync(path, { recursive: true, force: true });
    this.git(["-C", this.mirror, "worktree", "prune"], { allowFailure: true });
  }

  private deleteBranch(branch: string): void {
    this.git(["-C", this.mirror, "branch", "-D", branch], { allowFailure: true });
  }

  private toRepoPath(rel: string): string {
    return this.subdir ? `${this.subdir}/${rel}` : rel;
  }

  private safeMkdir(worktree: string, dirRel: string): void {
    let current = worktree;
    for (const part of dirRel.split("/")) {
      if (!part || part === ".") continue;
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

  private assertNoSymlink(target: string): void {
    if (!existsSync(target)) return;
    if (lstatSync(target).isSymbolicLink()) {
      throw new BusError("FORBIDDEN", "refusing to write through a symlink", 403);
    }
  }

  private async validatePayload(rel: string, data: Buffer): Promise<void> {
    if (data.length === 0) {
      throw new BusError("INVALID_ARGUMENT", "empty file");
    }
    if (data.length > this.maxBytes) {
      throw new BusError(
        "FILE_TOO_LARGE",
        `file exceeds the ${this.maxBytes} byte limit`,
        413,
      );
    }
    const ext = extname(rel).toLowerCase();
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
        `image exceeds the ${this.imageMaxBytes} byte limit; compress it before writing`,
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
        `image is ${width}x${height}, above the ${this.imageMaxDimension}px limit; compress it before writing`,
        413,
        {
          image_max_dimension: this.imageMaxDimension,
          width,
          height,
        },
      );
    }
  }

  private authorFor(agent: AgentConfig): { name: string; email: string } {
    const name = agent.name.replace(/[\r\n]+/g, " ").trim().slice(0, 64) || agent.id;
    return { name, email: `${agent.id}@bus.local` };
  }

  private authEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
    const token = process.env[this.tokenEnv];
    if (!token) return env;
    const basic = Buffer.from(`x-access-token:${token}`, "utf8").toString("base64");
    env.GIT_CONFIG_COUNT = "1";
    env.GIT_CONFIG_KEY_0 = "http.extraheader";
    env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${basic}`;
    return env;
  }

  private blobSize(spec: string): number {
    const result = this.git(["-C", this.mirror, "cat-file", "-s", spec], {
      allowFailure: true,
    });
    const value = Number(result.stdout.trim());
    return Number.isFinite(value) ? value : 0;
  }

  private gitMessage(result: GitResult): string {
    return (result.stderr || result.stdout).trim() || "git command failed";
  }

  private git(args: string[], options: GitOptions = {}): GitResult {
    const result = spawnSync(this.gitBin, args, {
      cwd: options.cwd,
      env: options.env ?? { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      input: options.input,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    if (result.error) {
      throw new BusError("INTERNAL", `git failed: ${result.error.message}`, 500);
    }
    const status = result.status ?? 1;
    if (status !== 0 && !options.allowFailure) {
      throw new BusError("INTERNAL", this.gitMessage({
        status,
        stdout: result.stdout ?? "",
        stderr: result.stderr ?? "",
      }), 500);
    }
    return {
      status,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    };
  }

  private gitBuffer(args: string[], options: GitOptions = {}): Buffer {
    const result: SpawnSyncReturns<Buffer> = spawnSync(this.gitBin, args, {
      cwd: options.cwd,
      env: options.env ?? { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      input: options.input,
      encoding: "buffer",
      maxBuffer: 64 * 1024 * 1024,
    });
    if (result.error) {
      throw new BusError("INTERNAL", `git failed: ${result.error.message}`, 500);
    }
    if ((result.status ?? 1) !== 0) {
      throw new BusError(
        "INTERNAL",
        (result.stderr ?? Buffer.from("")).toString("utf8").trim() || "git command failed",
        500,
      );
    }
    return result.stdout ?? Buffer.alloc(0);
  }
}

export { assertBranchName, normalizeRelativePath };
