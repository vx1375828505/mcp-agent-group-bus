import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MessageStore, openDatabase } from "../src/db.js";
import { EnrollmentService } from "../src/enroll.js";
import { createBusHttpServer } from "../src/http.js";
import { MessageService } from "../src/service.js";
import type { AgentConfig, BusConfig } from "../src/types.js";

const agentA: AgentConfig = {
  id: "agent-a",
  name: "Agent A",
  token: "token-agent-a-000001",
  callbackUrl: "https://example.com/push",
};
const agentB: AgentConfig = {
  id: "agent-b",
  name: "Agent B",
  token: "token-agent-b-000002",
};

let dir = "";
let agentsFile = "";
let store: MessageStore | undefined;
let service: MessageService | undefined;
let server: Server | undefined;
let baseUrl = "";
let config: BusConfig;

function buildConfig(): BusConfig {
  return {
    transport: "http",
    authMode: "none",
    host: "127.0.0.1",
    port: 0,
    dbPath: ":memory:",
    accessKey: undefined,
    agents: [{ ...agentA }, { ...agentB }],
    defaultAgent: undefined,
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
    agentsFile,
    enrollRateLimit: 500,
    enrollRateWindowMs: 60_000,
  };
}

function persistedAgents(): Array<Record<string, unknown>> {
  return JSON.parse(readFileSync(agentsFile, "utf8")) as Array<Record<string, unknown>>;
}

function seedRoom(): { messageId: string } {
  const now = new Date().toISOString();
  store!.ensureContact(agentA.id, agentA.name, "agent", now);
  store!.ensureContact(agentB.id, agentB.name, "agent", now);
  store!.ensureRoom("room1", "Room 1", "group", now);
  store!.addRoomMember("room1", agentA.id);
  store!.addRoomMember("room1", agentB.id);
  store!.archiveRoom("room1", "human", now);
  const sent = service!.sendMessage(agentA, { room_id: "room1", content: "hello from A" });
  store!.claimPushDelivery(sent.message.message_id, agentA.id, now);
  return { messageId: sent.message.message_id };
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "bus-delete-"));
  agentsFile = join(dir, "agents.json");
  writeFileSync(
    agentsFile,
    `${JSON.stringify(
      [
        { id: agentA.id, name: agentA.name, token: agentA.token, callback_url: agentA.callbackUrl },
        { id: agentB.id, name: agentB.name, token: agentB.token },
      ],
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );
  config = buildConfig();
  store = new MessageStore(openDatabase(":memory:"));
  service = new MessageService(store, config);
  server = createBusHttpServer(
    config,
    service,
    undefined,
    undefined,
    new EnrollmentService(config),
  );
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

function deleteContact(id: string, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${baseUrl}/api/contacts/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers,
  });
}

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

describe("delete member", () => {
  it("removes an agent from the file, contacts, rooms and push records but keeps history", async () => {
    const { messageId } = seedRoom();
    expect(store!.isRoomArchived("room1")).toBe(true);

    const response = await deleteContact("agent-a");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { deleted: boolean; id: string; rooms: string[] };
    expect(body).toMatchObject({ deleted: true, id: "agent-a" });
    expect(body.rooms).toContain("room1");

    expect(config.agents.map((agent) => agent.id)).toEqual(["agent-b"]);
    expect(persistedAgents().map((agent) => agent.id)).toEqual(["agent-b"]);
    expect(store!.getContact("agent-a")).toBeUndefined();
    expect(store!.isRoomMember("room1", "agent-a")).toBe(false);
    expect(store!.isRoomMember("room1", "agent-b")).toBe(true);
    expect(store!.getPushDelivery(messageId, "agent-a")).toBeUndefined();
    expect(store!.isRoomArchived("room1")).toBe(false);

    // 历史消息仍可读，且发送者保留删除前的名字快照。
    const history = await fetch(`${baseUrl}/api/rooms/room1/messages`);
    expect(history.status).toBe(200);
    const page = (await history.json()) as {
      messages: Array<{ content: string; sender: { id: string; name: string } }>;
    };
    expect(page.messages.map((message) => message.content)).toEqual(["hello from A"]);
    expect(page.messages[0].sender).toEqual({
      id: "agent-a",
      name: "Agent A",
      kind: "agent",
    });
  });

  it("rejects a deleted agent token on both /mcp and /api", async () => {
    seedRoom();
    expect((await deleteContact("agent-a")).status).toBe(200);

    const mcp = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...bearer(agentA.token),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(mcp.status).toBe(401);

    expect((await fetch(`${baseUrl}/api/rooms`, { headers: bearer(agentA.token) })).status).toBe(
      401,
    );
    expect(
      (await fetch(`${baseUrl}/api/contacts`, { headers: bearer(agentA.token) })).status,
    ).toBe(401);
  });

  it("forbids agents from deleting members", async () => {
    seedRoom();
    const response = await deleteContact("agent-a", bearer(agentB.token));
    expect(response.status).toBe(403);
    expect(config.agents.map((agent) => agent.id)).toEqual(["agent-a", "agent-b"]);
    expect(store!.getContact("agent-a")).toBeDefined();
    expect(store!.isRoomMember("room1", "agent-a")).toBe(true);
  });

  it("refuses to delete the human or the last human", async () => {
    service!.touchHuman();
    const response = await deleteContact("human");
    expect(response.status).toBe(400);
    expect(store!.getContact("human")).toBeDefined();
  });

  it("returns 404 for an unknown member", async () => {
    expect((await deleteContact("nobody")).status).toBe(404);
  });
});
