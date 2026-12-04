import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MessageStore, openDatabase } from "../src/db.js";
import { createBusHttpServer } from "../src/http.js";
import { MessageService } from "../src/service.js";
import type { AgentConfig, BusConfig } from "../src/types.js";

const agentA: AgentConfig = { id: "agent-a", name: "Agent A", token: "token-agent-a-000001" };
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
  pushMaxAttempts: 2,
  pushBaseDelayMs: 20,
  pushMaxDelayMs: 50,
  attachmentDir: "./data/attachments",
  attachmentMaxBytes: 10 * 1024 * 1024,
  attachmentRetentionDays: 30,
  attachmentKeepOriginal: false,
};

type DeletedRoom = {
  room_id: string;
  name: string;
  deleted_at: string;
  deleted_by: string;
  last_message_at: string | null;
  message_count: number;
  attachment_count: number;
  estimated_bytes: number;
};

type RoomList = { rooms: Array<{ room_id: string; name: string }> };
type DeletedList = { rooms: DeletedRoom[] };

let dir = "";
let store: MessageStore | undefined;
let server: Server | undefined;
let baseUrl = "";
let dbPath = "";
let attachmentDir = "";

function api(path: string, options: RequestInit = {}): Promise<Response> {
  return fetch(`${baseUrl}${path}`, options);
}

function postJson(path: string, body: unknown, headers: Record<string, string> = {}) {
  return api(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function sendHuman(roomId: string, content: string): Promise<{ created_at: string }> {
  const response = await postJson(`/api/rooms/${roomId}/messages`, { content });
  expect(response.status).toBe(201);
  const payload = (await response.json()) as { message: { created_at: string } };
  return payload.message;
}

async function listRooms(path = "/api/rooms"): Promise<RoomList> {
  const response = await api(path);
  expect(response.status).toBe(200);
  return (await response.json()) as RoomList;
}

async function listDeleted(): Promise<DeletedList> {
  const response = await api("/api/rooms/deleted");
  expect(response.status).toBe(200);
  return (await response.json()) as DeletedList;
}

function count(sql: string, ...params: Array<string | number>): number {
  return (store!.raw.prepare(sql).get(...params) as { count: number }).count;
}

function runPurge(args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("python3", [PURGE, ...args], { cwd: dir });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

function purgeArgs(...extra: string[]): string[] {
  return [
    "--bus-url",
    baseUrl,
    "--db",
    dbPath,
    "--attachments",
    attachmentDir,
    ...extra,
  ];
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "bus-delete-"));
  dbPath = join(dir, "bus.db");
  attachmentDir = join(dir, "attachments");
  const db = openDatabase(dbPath);
  store = new MessageStore(db);
  const config: BusConfig = { ...baseConfig, dbPath, attachmentDir };
  const service = new MessageService(store, config);
  server = createBusHttpServer(config, service);
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("failed to bind test server");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  if (server) {
    const active = server;
    await new Promise<void>((resolve) => {
      active.close(() => resolve());
      active.closeAllConnections();
    });
    server = undefined;
  }
  store?.close();
  store = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

describe("room soft delete", () => {
  it("hides a deleted room from every web list while keeping server data", async () => {
    const sent = await sendHuman("project", "keep me");

    const deleted = await postJson("/api/rooms/project/delete", {});
    expect(deleted.status).toBe(200);
    const marker = (await deleted.json()) as {
      room_id: string;
      deleted: boolean;
      deleted_at: string;
      deleted_by: string;
    };
    expect(marker.room_id).toBe("project");
    expect(marker.deleted).toBe(true);
    expect(marker.deleted_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(marker.deleted_by).toBe("human");
    expect(store!.isRoomDeleted("project")).toBe(true);

    // 普通列表和归档列表都不再返回该房间。
    expect((await listRooms()).rooms.map((room) => room.room_id)).not.toContain("project");
    expect(
      (await listRooms("/api/rooms?archived=1")).rooms.map((room) => room.room_id),
    ).not.toContain("project");

    // 网页不提供任何回到已删除会话的入口。
    const html = await (await api("/")).text();
    for (const id of ["deletedBtn", "deletedDialog", "deletedList", "deletedClose"]) {
      expect(html).not.toContain(`id="${id}"`);
    }
    expect(html).not.toContain(">已删除<");
    expect(html).toContain("无法在网页恢复");
    const script = await (await api("/ui/app.js")).text();
    expect(script).not.toContain("/api/rooms/deleted");
    expect(script).not.toContain("/restore");
    expect(script).not.toContain("deletedBtn");
    expect(script).not.toContain("deletedDialog");

    // 服务器数据仍然保留：消息可查、数据库记录仍在。
    const history = await api("/api/rooms/project/messages");
    expect(history.status).toBe(200);
    const page = (await history.json()) as { messages: Array<{ content: string }> };
    expect(page.messages.map((message) => message.content)).toEqual(["keep me"]);
    expect(count("SELECT COUNT(*) AS count FROM messages WHERE room_id = ?", "project")).toBe(1);
    expect(count("SELECT COUNT(*) AS count FROM rooms WHERE room_id = ?", "project")).toBe(1);

    // 运维清单仍能看到候选。
    const candidates = await listDeleted();
    expect(candidates.rooms).toHaveLength(1);
    const candidate = candidates.rooms[0];
    expect(candidate.room_id).toBe("project");
    expect(candidate.name).toBe("project");
    expect(candidate.deleted_at).toBe(marker.deleted_at);
    expect(candidate.deleted_by).toBe("human");
    expect(candidate.last_message_at).toBe(sent.created_at);
    expect(candidate.message_count).toBe(1);
    expect(candidate.attachment_count).toBe(0);
    expect(candidate.estimated_bytes).toBeGreaterThanOrEqual("keep me".length);

    // 重复删除不会把删除时间/清理倒计时重置。
    const again = await postJson("/api/rooms/project/delete", {});
    expect((await again.json()) as { deleted_at: string }).toMatchObject({
      deleted_at: marker.deleted_at,
    });
  });

  it("keeps the restore endpoint for ops but exposes no web entry", async () => {
    await sendHuman("project", "keep me");
    expect((await postJson("/api/rooms/project/delete", {})).status).toBe(200);
    expect(store!.isRoomDeleted("project")).toBe(true);

    const restored = await postJson("/api/rooms/project/restore", {});
    expect(restored.status).toBe(200);
    expect(await restored.json()).toEqual({ room_id: "project", deleted: false });
    expect(store!.isRoomDeleted("project")).toBe(false);
    expect((await listRooms()).rooms.map((room) => room.room_id)).toContain("project");
    expect((await listDeleted()).rooms).toHaveLength(0);
    expect(count("SELECT COUNT(*) AS count FROM messages WHERE room_id = ?", "project")).toBe(1);
  });

  it("keeps archive and delete independent", async () => {
    await sendHuman("project", "hello");
    expect((await postJson("/api/rooms/project/archive", {})).status).toBe(200);
    expect((await postJson("/api/rooms/project/delete", {})).status).toBe(200);
    expect((await listRooms()).rooms.map((room) => room.room_id)).not.toContain("project");
    expect(
      (await listRooms("/api/rooms?archived=1")).rooms.map((room) => room.room_id),
    ).not.toContain("project");

    expect((await postJson("/api/rooms/project/restore", {})).status).toBe(200);
    expect((await listRooms()).rooms.map((room) => room.room_id)).not.toContain("project");
    expect((await listRooms("/api/rooms?archived=1")).rooms.map((room) => room.room_id)).toContain(
      "project",
    );
  });

  it("returns 403 to agents for delete, restore and the cleanup list", async () => {
    const now = new Date().toISOString();
    store!.ensureContact(agentA.id, agentA.name, "agent", now);
    store!.ensureRoom("main", "测试群", "group", now);
    store!.addRoomMember("main", agentA.id);

    const auth = { authorization: `Bearer ${agentA.token}` };
    expect((await postJson("/api/rooms/main/delete", {}, auth)).status).toBe(403);
    expect((await postJson("/api/rooms/main/restore", {}, auth)).status).toBe(403);
    expect((await api("/api/rooms/deleted", { headers: auth })).status).toBe(403);
    expect(store!.isRoomDeleted("main")).toBe(false);
  });
});

describe("ops purge", () => {
  it("defaults to dry-run, honors --older-than, and only --apply removes data and files", async () => {
    const sent = await sendHuman("purgeme", "delete me later");
    expect(sent.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const relative = "2024/01/01/att_purge.webp";
    const attachmentFile = join(attachmentDir, relative);
    mkdirSync(join(attachmentDir, "2024", "01", "01"), { recursive: true });
    writeFileSync(attachmentFile, "image-bytes");
    store!.insertAttachment({
      id: "att_purge",
      room_id: "purgeme",
      filename: "image.webp",
      mime: "image/webp",
      size: 11,
      width: 1,
      height: 1,
      path: relative,
      thumbnail_path: null,
      original_size: 11,
      original_width: 1,
      original_height: 1,
      original_path: null,
      created_at: new Date().toISOString(),
    });

    expect((await postJson("/api/rooms/purgeme/delete", {})).status).toBe(200);

    // 默认 dry-run：即使匹配也不删除。
    const dry = await runPurge(purgeArgs("--older-than", "0d"));
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain("DRY RUN");
    expect(dry.stdout).toContain("purgeme");
    expect(count("SELECT COUNT(*) AS count FROM messages WHERE room_id = ?", "purgeme")).toBe(1);
    expect(existsSync(attachmentFile)).toBe(true);

    // --older-than 30d 过滤掉刚删除的会话。
    const recent = await runPurge(purgeArgs("--older-than", "30d"));
    expect(recent.status).toBe(0);
    expect(recent.stdout).toContain("匹配会话：0");
    expect(recent.stdout).not.toContain("purgeme");

    // 只有 --apply 才真正清理。
    const applied = await runPurge(purgeArgs("--older-than", "0d", "--apply"));
    expect(applied.status).toBe(0);
    expect(applied.stdout).toContain("APPLY");
    expect(count("SELECT COUNT(*) AS count FROM messages WHERE room_id = ?", "purgeme")).toBe(0);
    expect(count("SELECT COUNT(*) AS count FROM attachments WHERE room_id = ?", "purgeme")).toBe(0);
    expect(count("SELECT COUNT(*) AS count FROM room_members WHERE room_id = ?", "purgeme")).toBe(0);
    expect(count("SELECT COUNT(*) AS count FROM room_archives WHERE room_id = ?", "purgeme")).toBe(0);
    expect(count("SELECT COUNT(*) AS count FROM room_deletions WHERE room_id = ?", "purgeme")).toBe(0);
    expect(count("SELECT COUNT(*) AS count FROM rooms WHERE room_id = ?", "purgeme")).toBe(0);
    expect(existsSync(attachmentFile)).toBe(false);
    expect((await listDeleted()).rooms).toHaveLength(0);
  });
});
