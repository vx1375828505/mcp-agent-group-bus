import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MessageStore, openDatabase } from "../src/db.js";
import { createBusHttpServer } from "../src/http.js";
import { MessageService } from "../src/service.js";
import type { AgentConfig, BusConfig } from "../src/types.js";

const agentA: AgentConfig = { id: "agent-a", name: "Agent A", token: "token-agent-a-000001" };
const agentB: AgentConfig = { id: "agent-b", name: "Agent B", token: "token-agent-b-000002" };

const baseConfig: BusConfig = {
  transport: "http",
  authMode: "none",
  host: "127.0.0.1",
  port: 0,
  dbPath: ":memory:",
  accessKey: undefined,
  agents: [agentA, agentB],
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

type RoomList = { rooms: Array<{ room_id: string; name: string }> };

let dir = "";
let store: MessageStore | undefined;
let service: MessageService | undefined;
let server: Server | undefined;
let baseUrl = "";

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

async function listRooms(path = "/api/rooms"): Promise<RoomList> {
  const response = await api(path);
  expect(response.status).toBe(200);
  return (await response.json()) as RoomList;
}

async function sendHuman(roomId: string, content: string): Promise<void> {
  const response = await postJson(`/api/rooms/${roomId}/messages`, { content });
  expect(response.status).toBe(201);
}

function seedRoom(roomId: string, name: string, members: AgentConfig[]): void {
  const now = new Date().toISOString();
  for (const member of members) store!.ensureContact(member.id, member.name, "agent", now);
  store!.ensureRoom(roomId, name, members.length === 1 ? "single" : "group", now);
  for (const member of members) store!.addRoomMember(roomId, member.id);
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "bus-archive-"));
  const db = openDatabase(join(dir, "bus.db"));
  store = new MessageStore(db);
  const config: BusConfig = { ...baseConfig, attachmentDir: join(dir, "attachments") };
  service = new MessageService(store, config);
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

describe("room archive", () => {
  it("hides an archived room from the list without deleting messages, and restores it", async () => {
    await sendHuman("project", "keep me");

    const before = await listRooms();
    expect(before.rooms.map((room) => room.room_id)).toContain("project");
    expect((await listRooms("/api/rooms?archived=1")).rooms).toHaveLength(0);
    expect(store!.count()).toBe(1);

    const archived = await postJson("/api/rooms/project/archive", {});
    expect(archived.status).toBe(200);
    const archivePayload = (await archived.json()) as {
      room_id: string;
      archived: boolean;
      archived_at: string;
    };
    expect(archivePayload.room_id).toBe("project");
    expect(archivePayload.archived).toBe(true);
    expect(archivePayload.archived_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(store!.isRoomArchived("project")).toBe(true);

    const hidden = await listRooms();
    expect(hidden.rooms.map((room) => room.room_id)).not.toContain("project");
    const archivedList = await listRooms("/api/rooms?archived=1");
    expect(archivedList.rooms.map((room) => room.room_id)).toEqual(["project"]);

    const history = await api("/api/rooms/project/messages");
    expect(history.status).toBe(200);
    const page = (await history.json()) as { messages: Array<{ content: string }> };
    expect(page.messages.map((message) => message.content)).toEqual(["keep me"]);
    expect(store!.count()).toBe(1);
    expect(
      store!.raw.prepare("SELECT COUNT(*) AS count FROM messages").get(),
    ).toEqual({ count: 1 });

    const restored = await postJson("/api/rooms/project/unarchive", {});
    expect(restored.status).toBe(200);
    expect(await restored.json()).toEqual({ room_id: "project", archived: false });
    expect(store!.isRoomArchived("project")).toBe(false);
    expect((await listRooms()).rooms.map((room) => room.room_id)).toContain("project");
    expect((await listRooms("/api/rooms?archived=1")).rooms).toHaveLength(0);
    expect(store!.count()).toBe(1);
  });

  it("keeps an archived room readable for its members and rejects agent writes", async () => {
    seedRoom("main", "测试群", [agentA]);
    const sent = await api("/api/rooms/main/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${agentA.token}`,
      },
      body: JSON.stringify({ content: "agent history" }),
    });
    expect(sent.status).toBe(201);

    expect((await postJson("/api/rooms/main/archive", {})).status).toBe(200);

    const agentHistory = await api("/api/rooms/main/messages", {
      headers: { authorization: `Bearer ${agentA.token}` },
    });
    expect(agentHistory.status).toBe(200);
    const page = (await agentHistory.json()) as { messages: Array<{ content: string }> };
    expect(page.messages.map((message) => message.content)).toEqual(["agent history"]);

    const deniedArchive = await postJson(
      "/api/rooms/main/archive",
      {},
      { authorization: `Bearer ${agentA.token}` },
    );
    expect(deniedArchive.status).toBe(403);
    const deniedUnarchive = await postJson(
      "/api/rooms/main/unarchive",
      {},
      { authorization: `Bearer ${agentA.token}` },
    );
    expect(deniedUnarchive.status).toBe(403);

    const agentArchived = await api("/api/rooms?archived=1", {
      headers: { authorization: `Bearer ${agentA.token}` },
    });
    expect(agentArchived.status).toBe(200);
    const agentArchivedPayload = (await agentArchived.json()) as RoomList;
    expect(agentArchivedPayload.rooms.map((room) => room.room_id)).toContain("main");

    const agentDefault = await api("/api/rooms", {
      headers: { authorization: `Bearer ${agentA.token}` },
    });
    expect(agentDefault.status).toBe(200);
    const agentDefaultPayload = (await agentDefault.json()) as RoomList;
    expect(agentDefaultPayload.rooms.map((room) => room.room_id)).not.toContain("main");

    expect((await postJson("/api/rooms/main/unarchive", {})).status).toBe(200);
  });

  it("returns 404 for an unknown room and is idempotent for repeats", async () => {
    expect((await postJson("/api/rooms/missing/archive", {})).status).toBe(404);
    expect((await postJson("/api/rooms/missing/unarchive", {})).status).toBe(404);

    await sendHuman("project", "hello");
    expect((await postJson("/api/rooms/project/archive", {})).status).toBe(200);
    expect((await postJson("/api/rooms/project/archive", {})).status).toBe(200);
    const archived = await listRooms("/api/rooms?archived=1");
    expect(archived.rooms.map((room) => room.room_id)).toEqual(["project"]);
    expect((await postJson("/api/rooms/project/unarchive", {})).status).toBe(200);
    expect((await postJson("/api/rooms/project/unarchive", {})).status).toBe(200);
  });
});

describe("schema migration", () => {
  it("adds room_archives to an existing database without touching old messages", () => {
    const legacyDir = mkdtempSync(join(tmpdir(), "bus-legacy-"));
    const legacyPath = join(legacyDir, "bus.db");
    const legacy = new Database(legacyPath);
    legacy.exec(`
      CREATE TABLE messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        message_id TEXT NOT NULL UNIQUE,
        room_id TEXT NOT NULL,
        topic_id TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        sender_name TEXT NOT NULL,
        content TEXT NOT NULL,
        reply_to TEXT,
        client_msg_id TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE rooms (
        room_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      INSERT INTO rooms (room_id, name, kind, created_at)
        VALUES ('legacy', '旧会话', 'group', '2024-01-01T00:00:00.000Z');
      INSERT INTO messages
        (message_id, room_id, topic_id, sender_id, sender_name, content, created_at)
        VALUES ('msg_legacy', 'legacy', 'general', 'human', 'human', 'old', '2024-01-01T00:00:00.000Z');
    `);
    legacy.close();

    const upgraded = openDatabase(legacyPath);
    try {
      const tables = upgraded
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name: string }>;
      expect(tables.map((table) => table.name)).toContain("room_archives");
      expect(
        upgraded.prepare("SELECT COUNT(*) AS count FROM messages").get(),
      ).toEqual({ count: 1 });

      const migrated = new MessageStore(upgraded);
      migrated.archiveRoom("legacy", "human", "2025-01-01T00:00:00.000Z");
      expect(migrated.isRoomArchived("legacy")).toBe(true);
      expect(
        upgraded.prepare("SELECT COUNT(*) AS count FROM messages").get(),
      ).toEqual({ count: 1 });
    } finally {
      upgraded.close();
      rmSync(legacyDir, { recursive: true, force: true });
    }
  });
});
