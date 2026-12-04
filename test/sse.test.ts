import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MessageStore, openDatabase } from "../src/db.js";
import { createBusHttpServer } from "../src/http.js";
import { MessageService } from "../src/service.js";
import type { AgentConfig, BusConfig } from "../src/types.js";

const SECRET = "test-access-key-0123456789";
const ROOM_ID = "room_sse";

const agentA: AgentConfig = { id: "agent-a", name: "Agent A", token: "token-agent-a-000001" };
const agentB: AgentConfig = { id: "agent-b", name: "Agent B", token: "token-agent-b-000002" };

function makeConfig(): BusConfig {
  return {
    transport: "http",
    authMode: "password",
    host: "127.0.0.1",
    port: 0,
    dbPath: ":memory:",
    accessKey: SECRET,
    agents: [agentA, agentB],
    defaultTopic: "general",
    burstLimit: 100,
    burstCooldownMs: 10_000,
    maxRounds: 1000,
    maxBodyBytes: 1024 * 1024,
    pushEnabled: true,
    pushTimeoutMs: 500,
    pushMaxAttempts: 2,
    pushBaseDelayMs: 20,
    pushMaxDelayMs: 50,
    attachmentDir: "./data/attachments",
    attachmentMaxBytes: 10 * 1024 * 1024,
    attachmentRetentionDays: 30,
    attachmentKeepOriginal: false,
  };
}

type SseClient = {
  response: Response;
  close: () => Promise<void>;
  waitForEvent: (name: string, timeoutMs?: number) => Promise<Record<string, unknown>>;
};

class SseTestClient implements SseClient {
  private buffer = "";

  private constructor(
    readonly response: Response,
    private readonly controller: AbortController,
    private readonly reader: ReadableStreamDefaultReader<Uint8Array>,
  ) {}

  static async connect(url: string, headers: Record<string, string>): Promise<SseTestClient> {
    const controller = new AbortController();
    const response = await fetch(url, { method: "GET", headers, signal: controller.signal });
    if (!response.body) throw new Error("SSE response has no body");
    return new SseTestClient(response, controller, response.body.getReader());
  }

  async close(): Promise<void> {
    this.controller.abort();
    await this.reader.cancel().catch(() => undefined);
  }

  async waitForEvent(name: string, timeoutMs = 3000): Promise<Record<string, unknown>> {
    const needle = `event: ${name}\n`;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const index = this.buffer.indexOf(needle);
      if (index !== -1) {
        const end = this.buffer.indexOf("\n\n", index);
        if (end !== -1) {
          const frame = this.buffer.slice(index, end);
          this.buffer = this.buffer.slice(end + 2);
          const dataLine = frame.split("\n").find((line) => line.startsWith("data: "));
          if (!dataLine) throw new Error(`SSE ${name} frame has no data line`);
          return JSON.parse(dataLine.slice("data: ".length)) as Record<string, unknown>;
        }
      }
      await this.readMore(deadline - Date.now());
    }
    throw new Error(`timed out waiting for SSE event: ${name}`);
  }

  private async readMore(remainingMs: number): Promise<void> {
    if (remainingMs <= 0) throw new Error("timed out reading SSE stream");
    let timer: NodeJS.Timeout | undefined;
    try {
      const chunk = await Promise.race([
        this.reader.read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("timed out reading SSE stream")), remainingMs);
        }),
      ]);
      if (chunk.done) throw new Error("SSE stream ended before the expected event");
      this.buffer += new TextDecoder().decode(chunk.value, { stream: true });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

async function openSse(agent: AgentConfig, expected = 1): Promise<SseClient> {
  const client = await SseTestClient.connect(`${baseUrl}/mcp`, {
    authorization: `Bearer ${agent.token}`,
    "x-bus-access-key": SECRET,
    accept: "text/event-stream",
  });
  // Wait until the registry has the expected number of connections.
  await waitFor(() => (service.pushStats()[agent.id]?.sse_connections ?? 0) >= expected);
  return client;
}

async function waitFor<T>(fn: () => T | undefined | false, timeoutMs = 3000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("condition not met in time");
}

let dir: string;
let store: MessageStore;
let service: MessageService;
let server: Server;
let baseUrl: string;
let clients: SseClient[];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "bus-sse-"));
  store = new MessageStore(openDatabase(join(dir, "bus.db")));
  const config = makeConfig();
  service = new MessageService(store, config);
  server = createBusHttpServer(config, service);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("failed to bind test server");
  baseUrl = `http://127.0.0.1:${address.port}`;
  clients = [];

  const now = new Date().toISOString();
  for (const member of [agentA, agentB]) {
    store.ensureContact(member.id, member.name, "agent", now);
  }
  store.ensureRoom(ROOM_ID, "SSE room", "group", now);
  for (const member of [agentA, agentB]) store.addRoomMember(ROOM_ID, member.id);
});

afterEach(async () => {
  for (const client of clients) await client.close().catch(() => undefined);
  service.close();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

async function getStats(): Promise<Record<string, Record<string, unknown>>> {
  const response = await fetch(`${baseUrl}/api/push-stats`, {
    headers: { "x-bus-access-key": SECRET },
  });
  expect(response.status).toBe(200);
  const payload = (await response.json()) as {
    agents: Record<string, Record<string, unknown>>;
  };
  return payload.agents;
}

describe("GET /mcp SSE channel", () => {
  it("rejects an unauthenticated GET with 401", async () => {
    const response = await fetch(`${baseUrl}/mcp`, { method: "GET" });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("Bearer");
    await response.body?.cancel();

    const wrongToken = await fetch(`${baseUrl}/mcp`, {
      method: "GET",
      headers: { authorization: "Bearer nope", "x-bus-access-key": SECRET },
    });
    expect(wrongToken.status).toBe(401);
    await wrongToken.body?.cancel();
  });

  it("returns text/event-stream once authenticated", async () => {
    const client = await openSse(agentA);
    clients.push(client);
    expect(client.response.status).toBe(200);
    expect(client.response.headers.get("content-type")).toContain("text/event-stream");
  });

  it("registers connections and cleans up on disconnect", async () => {
    const client = await openSse(agentA);
    clients.push(client);

    let stats = await getStats();
    expect(stats[agentA.id].sse_connections).toBe(1);
    expect(stats[agentA.id].sse_connected_total).toBe(1);
    expect(typeof stats[agentA.id].sse_last_connected_at).toBe("string");

    await client.close();
    await waitFor(() => service.pushStats()[agentA.id]?.sse_connections === 0);

    stats = await getStats();
    expect(stats[agentA.id].sse_connections).toBe(0);
    expect(stats[agentA.id].sse_connected_total).toBe(1);
  });

  it("writes routed messages to every live connection of the target agent", async () => {
    const first = await openSse(agentB);
    const second = await openSse(agentB, 2);
    clients.push(first, second);

    const sent = service.sendHumanMessage({
      room_id: ROOM_ID,
      content: "@Agent B hello over sse",
    });

    const eventOne = await first.waitForEvent("message");
    const eventTwo = await second.waitForEvent("message");
    for (const event of [eventOne, eventTwo]) {
      expect(event.message_id).toBe(sent.message.message_id);
      expect(event.room_id).toBe(ROOM_ID);
      expect(event.room_kind).toBe("group");
      expect(event.sender_name).toBe("human");
      expect(event.preview).toBe("@Agent B hello over sse");
      expect(event.content).toBe("@Agent B hello over sse");
      expect(event.content_truncated).toBe(false);
    }

    const stats = await getStats();
    expect(stats[agentB.id].sse_connections).toBe(2);
    expect(stats[agentB.id].sse_connected_total).toBe(2);
    expect(stats[agentB.id].sse_sent_total).toBe(2);
  });

  it("silently skips agents without an SSE connection", async () => {
    const sent = service.sendHumanMessage({
      room_id: ROOM_ID,
      content: "@Agent A are you there",
    });
    expect(sent.message.message_id).toMatch(/^msg_/);

    const stats = await getStats();
    expect(stats[agentA.id].sse_connections).toBe(0);
    expect(stats[agentA.id].sse_sent_total).toBe(0);
  });

  it("reports SSE and HTTP callback counters per agent", async () => {
    const client = await openSse(agentA);
    clients.push(client);

    const now = new Date().toISOString();
    store.claimPushDelivery("msg_1", agentA.id, now);
    store.recordPushAttempt("msg_1", agentA.id, now);
    store.markPushDelivered("msg_1", agentA.id, now);
    store.claimPushDelivery("msg_2", agentA.id, now);
    store.markPushFailed("msg_2", agentA.id, "boom", now);

    const stats = await getStats();
    const entry = stats[agentA.id];
    expect(entry.sse_connections).toBe(1);
    expect(entry.sse_connected_total).toBe(1);
    expect(entry.sse_sent_total).toBe(0);
    expect(entry.http_callback).toMatchObject({
      claimed_total: 2,
      delivered: 1,
      failed: 1,
      pending: 0,
      attempts: 1,
    });
    expect(stats[agentB.id]).toMatchObject({
      sse_connections: 0,
      sse_connected_total: 0,
      sse_sent_total: 0,
    });

    const forbidden = await fetch(`${baseUrl}/api/push-stats`, {
      headers: {
        authorization: `Bearer ${agentA.token}`,
        "x-bus-access-key": SECRET,
      },
    });
    expect(forbidden.status).toBe(403);
    await forbidden.body?.cancel();
  });
});
