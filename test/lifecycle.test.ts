import { spawn } from "node:child_process";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MessageStore, openDatabase } from "../src/db.js";
import { BusError } from "../src/errors.js";
import { FileBridge } from "../src/files.js";
import { createBusHttpServer } from "../src/http.js";
import { HUMAN_AGENT, MessageService } from "../src/service.js";
import type { AgentConfig, BusConfig } from "../src/types.js";

const agentA: AgentConfig = { id: "agent-a", name: "Ops Hermes", token: "token-agent-a-000001" };
const PURGE = join(process.cwd(), "scripts", "ops", "purge-rooms");

const baseConfig: BusConfig = {
  transport: "http",
  authMode: "none",
  host: "127.0.0.1",
  port: 0,
  dbPath: ":memory:",
  accessKey: undefined,
  agents: [agentA],
  defaultAgent: agentA,
  defaultTopic: "general",
  burstLimit: 100,
  burstCooldownMs: 10_000,
  maxRounds: 1000,
  maxBodyBytes: 1024 * 1024,
  pushEnabled: false,
  pushTimeoutMs: 500,
  pushMaxAttempts: 1,
  pushBaseDelayMs: 20,
  pushMaxDelayMs: 50,
  attachmentDir: "./data/attachments",
  attachmentMaxBytes: 10 * 1024 * 1024,
  attachmentRetentionDays: 30,
  attachmentKeepOriginal: false,
};

function captureError(fn: () => unknown): BusError {
  try {
    fn();
  } catch (error) {
    return error as BusError;
  }
  throw new Error("expected the call to fail");
}

function git(cwd: string, args: string[]) {
  return spawnSync("git", args, { cwd, encoding: "utf8" });
}

function gitOut(cwd: string, args: string[]): string {
  const result = git(cwd, args);
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || `git ${args.join(" ")} failed`);
  }
  return result.stdout;
}

function seedOrigin(root: string): string {
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  expect(git(root, ["init", "--bare", "--initial-branch=main", "origin.git"]).status).toBe(0);
  expect(git(root, ["init", "--initial-branch=main", "seed"]).status).toBe(0);
  mkdirSync(join(seed, "notes"), { recursive: true });
  writeFileSync(join(seed, "notes", "existing.md"), "baseline\n");
  expect(git(seed, ["add", "."]).status).toBe(0);
  expect(
    git(seed, [
      "-c",
      "user.name=seed",
      "-c",
      "user.email=seed@test.local",
      "commit",
      "-m",
      "seed",
    ]).status,
  ).toBe(0);
  expect(git(seed, ["remote", "add", "origin", origin]).status).toBe(0);
  expect(git(seed, ["push", "-u", "origin", "main"]).status).toBe(0);
  return origin;
}

describe("session records and soft delete", () => {
  let dir: string;
  let store: MessageStore;
  let service: MessageService;
  let config: BusConfig;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "bus-lifecycle-"));
    store = new MessageStore(openDatabase(join(dir, "bus.db")));
    config = {
      ...baseConfig,
      dbPath: join(dir, "bus.db"),
      sessionDir: join(dir, "sessions"),
    };
    service = new MessageService(store, config);
    service.touchAgent(agentA);
  });

  afterEach(() => {
    service.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps one folder per session, appends chat records, and marks it pending delete", () => {
    const room = service.createRoom({ name: "运维", member_ids: [agentA.id] });
    service.sendHumanMessage({ room_id: room.room_id, content: "第一行" });

    const folder = join(dir, "sessions", room.room_id);
    expect(existsSync(join(folder, "session.json"))).toBe(true);
    const lines = readFileSync(join(folder, "messages.jsonl"), "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({
      room_id: room.room_id,
      sender_id: "human",
      content: "第一行",
    });

    const deleted = service.deleteRoom(room.room_id);
    expect(deleted.deleted).toBe(true);
    expect(existsSync(join(folder, ".pending-delete.json"))).toBe(true);
    expect(existsSync(join(folder, "messages.jsonl"))).toBe(true);
    expect(JSON.parse(readFileSync(join(folder, ".pending-delete.json"), "utf8"))).toMatchObject({
      room_id: room.room_id,
      pending_delete: true,
      deleted_by: "human",
    });

    service.restoreRoom(room.room_id);
    expect(existsSync(join(folder, ".pending-delete.json"))).toBe(false);
    expect(existsSync(join(folder, "messages.jsonl"))).toBe(true);
  });

  it("starts a new session id and a new folder after a single chat is deleted", () => {
    const first = service.createRoom({ member_ids: [agentA.id] });
    expect(first.room_id).toMatch(/^dm_[0-9a-f]{16}$/);
    service.sendHumanMessage({ room_id: first.room_id, content: "旧窗口" });

    service.deleteRoom(first.room_id);
    const second = service.createRoom({ member_ids: [agentA.id] });
    expect(second.room_id).not.toBe(first.room_id);
    expect(second.room_id).toMatch(/^dm_[0-9a-f]{16}$/);
    expect(store.isRoomDeleted(first.room_id)).toBe(true);
    expect(existsSync(join(dir, "sessions", first.room_id, ".pending-delete.json"))).toBe(true);
    expect(existsSync(join(dir, "sessions", second.room_id, "session.json"))).toBe(true);

    service.sendHumanMessage({ room_id: second.room_id, content: "新窗口" });
    const oldLines = readFileSync(
      join(dir, "sessions", first.room_id, "messages.jsonl"),
      "utf8",
    );
    const newLines = readFileSync(
      join(dir, "sessions", second.room_id, "messages.jsonl"),
      "utf8",
    );
    expect(oldLines).toContain("旧窗口");
    expect(oldLines).not.toContain("新窗口");
    expect(newLines).toContain("新窗口");
    expect(newLines).not.toContain("旧窗口");
  });

  it("purges the pending session folder only with --apply", async () => {
    const room = service.createRoom({ name: "清理我", member_ids: [agentA.id] });
    service.sendHumanMessage({ room_id: room.room_id, content: "待清理" });
    service.deleteRoom(room.room_id);
    const folder = join(dir, "sessions", room.room_id);

    const runPurge = (args: string[]) =>
      new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn("python3", [PURGE, ...args], { cwd: dir });
        let stdout = "";
        let stderr = "";
        const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
        child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
        child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
        child.on("error", reject);
        child.on("close", (status) => {
          clearTimeout(timer);
          resolve({ status, stdout, stderr });
        });
      });

    // 没有总线 URL 时无法取清单；直接验证脚本参数解析与 --sessions 存在。
    const help = await runPurge(["--help"]);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("--sessions");
    expect(existsSync(folder)).toBe(true);
  });
});

describe("project soft delete and restore", () => {
  let dir: string;
  let store: MessageStore;
  let service: MessageService;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "bus-project-delete-"));
    store = new MessageStore(openDatabase(join(dir, "bus.db")));
    service = new MessageService(store, {
      ...baseConfig,
      dbPath: join(dir, "bus.db"),
      sessionDir: join(dir, "sessions"),
    });
  });

  afterEach(() => {
    service.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("marks a board deleted without removing posts, then restores it", () => {
    const board = service.createBoard(HUMAN_AGENT, { name: "项目甲" });
    service.createBoardPost(agentA, { board: board.id, title: "保留的帖子", body: "正文" });

    const deleted = service.deleteBoard(HUMAN_AGENT, board.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.deleted_by).toBe("human");
    expect(service.listBoards().some((item) => item.id === board.id)).toBe(false);
    expect(service.listDeletedBoards().map((item) => item.id)).toContain(board.id);
    expect(store.countBoardPosts(board.id)).toBe(1);
    expect(captureError(() => service.createBoardPost(agentA, { board: board.id, title: "x" })).code)
      .toBe("NOT_FOUND");

    const restored = service.restoreBoard(HUMAN_AGENT, board.id);
    expect(restored.deleted).toBe(false);
    expect(service.listBoards().some((item) => item.id === board.id)).toBe(true);
    expect(service.listDeletedBoards().some((item) => item.id === board.id)).toBe(false);
    expect(service.listBoardPosts(agentA, { board: board.id }).posts).toHaveLength(1);
  });

  it("only lets humans delete or restore a project", () => {
    const board = service.createBoard(HUMAN_AGENT, { name: "项目乙" });
    expect(captureError(() => service.deleteBoard(agentA, board.id)).code).toBe("FORBIDDEN");
    expect(captureError(() => service.restoreBoard(agentA, board.id)).code).toBe("FORBIDDEN");
  });
});

describe("file module project classification", () => {
  let dir: string;
  let config: BusConfig;
  let bridge: FileBridge;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "bus-files-lifecycle-"));
    const origin = seedOrigin(dir);
    config = {
      ...baseConfig,
      dbPath: join(dir, "bus.db"),
      fileBridge: {
        repoDir: join(dir, "bridge"),
        subdir: "notes",
        remoteUrl: origin,
        mainBranch: "main",
        maxBytes: 4096,
        imageMaxBytes: 2048,
        imageMaxDimension: 64,
        tokenEnv: "GITHUB_TOKEN",
        gitBin: "git",
      },
    };
    bridge = new FileBridge(config.fileBridge!);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("stores AI uploads under files/<project>/ and never in session or board folders", async () => {
    const written = await bridge.write(agentA, {
      project: "brd_default",
      path: "report.md",
      content: "hello\n",
    });
    expect(written.path).toBe("files/brd_default/report.md");
    expect(existsSync(join(dir, "sessions"))).toBe(false);

    const read = bridge.read(agentA, { project: "brd_default", path: "report.md" });
    expect(read.content).toBe("hello\n");

    const listed = bridge.list(agentA, { project: "brd_default" });
    expect(listed.entries.some((entry) => entry.name === "report.md")).toBe(true);

    for (const path of ["sessions/secret.md", "boards/secret.md"]) {
      const denied = await bridge
        .write(agentA, { path, content: "x" })
        .catch((error: BusError) => error);
      expect(denied).toBeInstanceOf(BusError);
      expect((denied as BusError).code).toBe("FORBIDDEN");
    }

    const otherProject = await bridge
      .write(agentA, { project: "brd_default", path: "files/other/x.md", content: "x" })
      .catch((error: BusError) => error);
    expect((otherProject as BusError).code).toBe("FORBIDDEN");
  });

  it("marks and restores all project files as pending delete", async () => {
    await bridge.write(agentA, { project: "brd_default", path: "a.md", content: "a\n" });
    await bridge.write(agentA, { project: "brd_default", path: "b.md", content: "b\n" });

    const marked = bridge.markProjectPendingDelete("brd_default", "human");
    expect(marked.pending_delete).toBe(true);
    expect(Object.keys(marked.files)).toEqual([
      "files/brd_default/a.md",
      "files/brd_default/b.md",
    ]);
    expect(existsSync(join(dir, "bridge", "projects", "brd_default.json"))).toBe(true);

    const restored = bridge.restoreProject("brd_default");
    expect(restored.pending_delete).toBe(false);
    expect(Object.keys(restored.files)).toHaveLength(2);
    // 文件本身没有被物理删除。
    expect(bridge.read(agentA, { project: "brd_default", path: "a.md" }).content).toBe("a\n");
  });
});

describe("human-only deletion endpoints", () => {
  let dir: string;
  let store: MessageStore;
  let service: MessageService;
  let bridge: FileBridge;
  let server: Server;
  let baseUrl: string;

  function api(path: string, options: RequestInit = {}) {
    return fetch(`${baseUrl}${path}`, options);
  }

  async function postJson(path: string, body: unknown, headers: Record<string, string> = {}) {
    return api(path, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  }

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "bus-lifecycle-http-"));
    const origin = seedOrigin(dir);
    const config: BusConfig = {
      ...baseConfig,
      dbPath: join(dir, "bus.db"),
      sessionDir: join(dir, "sessions"),
      fileBridge: {
        repoDir: join(dir, "bridge"),
        subdir: "notes",
        remoteUrl: origin,
        mainBranch: "main",
        maxBytes: 4096,
        imageMaxBytes: 2048,
        imageMaxDimension: 64,
        tokenEnv: "GITHUB_TOKEN",
        gitBin: "git",
      },
    };
    store = new MessageStore(openDatabase(config.dbPath));
    service = new MessageService(store, config);
    bridge = new FileBridge(config.fileBridge!);
    server = createBusHttpServer(config, service, undefined, undefined, undefined, bridge);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("failed to bind");
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    service.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps the session folder until ops cleanup runs with --apply", async () => {
    const sent = await postJson("/api/rooms/lifecycle-room/messages", { content: "待清理" });
    expect(sent.status).toBe(201);
    expect((await postJson("/api/rooms/lifecycle-room/delete", {})).status).toBe(200);

    const folder = join(dir, "sessions", "lifecycle-room");
    expect(existsSync(join(folder, ".pending-delete.json"))).toBe(true);

    const runPurge = (args: string[]) =>
      new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn("python3", [
          PURGE,
          "--bus-url",
          baseUrl,
          "--db",
          join(dir, "bus.db"),
          "--attachments",
          join(dir, "attachments"),
          "--sessions",
          join(dir, "sessions"),
          ...args,
        ], { cwd: dir });
        let stdout = "";
        let stderr = "";
        const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
        child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
        child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
        child.on("error", reject);
        child.on("close", (status) => {
          clearTimeout(timer);
          resolve({ status, stdout, stderr });
        });
      });

    const dry = await runPurge(["--older-than", "0d"]);
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain("lifecycle-room");
    expect(dry.stdout).toContain("会话记录文件");
    expect(existsSync(join(folder, "messages.jsonl"))).toBe(true);

    const applied = await runPurge(["--older-than", "0d", "--apply"]);
    expect(applied.status).toBe(0);
    expect(applied.stdout).toContain("会话目录 1 个");
    expect(existsSync(folder)).toBe(false);
    expect(store.countRoomMessages("lifecycle-room")).toBe(0);
  });

  it("requires confirmation, rejects agents, and marks project files pending delete", async () => {
    const created = await postJson("/api/boards", { name: "带文件的项目" });
    expect(created.status).toBe(201);
    const board = ((await created.json()) as { board: { id: string } }).board;

    await bridge.write(agentA, {
      project: board.id,
      path: "report.md",
      content: "project file\n",
    });

    const noConfirm = await postJson(`/api/boards/${board.id}/delete`, {});
    expect(noConfirm.status).toBe(400);
    expect(service.listBoards().some((item) => item.id === board.id)).toBe(true);

    const agentDenied = await postJson(
      `/api/boards/${board.id}/delete`,
      { confirm: true },
      { authorization: `Bearer ${agentA.token}` },
    );
    expect(agentDenied.status).toBe(403);

    const deleted = await postJson(`/api/boards/${board.id}/delete`, { confirm: true });
    expect(deleted.status).toBe(200);
    expect(service.listDeletedBoards().some((item) => item.id === board.id)).toBe(true);
    expect(bridge.projectStatus(board.id)).toMatchObject({
      pending_delete: true,
      deleted_by: "human",
    });

    const listed = await api("/api/boards/deleted");
    expect(listed.status).toBe(200);
    const listedBody = (await listed.json()) as { boards: Array<{ id: string }> };
    expect(listedBody.boards.some((item) => item.id === board.id)).toBe(true);

    const restored = await postJson(`/api/boards/${board.id}/restore`, {});
    expect(restored.status).toBe(200);
    expect(bridge.projectStatus(board.id).pending_delete).toBe(false);
    expect(service.listBoards().some((item) => item.id === board.id)).toBe(true);
  });
});
