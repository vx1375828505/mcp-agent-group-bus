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

const PASSWORD = "test-access-key-0123456789";

const config: BusConfig = {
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

const tokenA = { authorization: `Bearer ${agentA.token}` };
const tokenB = { authorization: `Bearer ${agentB.token}` };

let dir: string;
let store: MessageStore | undefined;
let server: Server | undefined;
let baseUrl: string;

function rpc(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

async function callTool(headers: Record<string, string>, name: string, args: unknown) {
  const response = await rpc(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    },
    headers,
  );
  expect(response.status).toBe(200);
  const payload = (await response.json()) as {
    result: { structuredContent: Record<string, unknown> };
  };
  return payload.result.structuredContent;
}

async function callToolRaw(headers: Record<string, string>, name: string, args: unknown) {
  const response = await rpc(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    },
    headers,
  );
  expect(response.status).toBe(200);
  const payload = (await response.json()) as {
    result: {
      isError?: boolean;
      content?: Array<{ type: string; text: string }>;
    };
  };
  return payload.result;
}

function seedRoom(roomId: string, members: AgentConfig[]): void {
  const now = new Date().toISOString();
  for (const member of members) store!.ensureContact(member.id, member.name, "agent", now);
  store!.ensureRoom(roomId, roomId, "group", now);
  for (const member of members) store!.addRoomMember(roomId, member.id);
}

async function startServer(overrides: Partial<BusConfig> = {}): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), "bus-http-"));
  const db = openDatabase(join(dir, "bus.db"));
  store = new MessageStore(db);
  const activeConfig: BusConfig = { ...config, ...overrides };
  server = createBusHttpServer(activeConfig, new MessageService(store, activeConfig));
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("failed to bind test server");
  }
  baseUrl = `http://127.0.0.1:${address.port}`;
}

async function stopServer(): Promise<void> {
  if (server) {
    const activeServer = server;
    await new Promise<void>((resolve) => {
      activeServer.close(() => resolve());
      activeServer.closeAllConnections();
    });
    server = undefined;
  }
  if (store) {
    store.close();
    store = undefined;
  }
  if (dir) {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function startPasswordMode(): Promise<void> {
  await stopServer();
  await startServer({ authMode: "password", accessKey: PASSWORD });
}

beforeEach(async () => {
  await startServer();
});

afterEach(async () => {
  await stopServer();
});

describe("HTTP auth modes", () => {
  it("accepts a tokenless request in default none mode using the default agent", async () => {
    seedRoom("main", [agentA]);
    const sent = await callTool({}, "send_message", {
      room_id: "main",
      content: "no token",
    });
    const message = sent.message as { sender: { id: string } };
    expect(message.sender.id).toBe("agent-a");
  });

  it("accepts a valid token in none mode and uses that identity", async () => {
    seedRoom("main", [agentB]);
    const sent = await callTool(tokenB, "send_message", {
      room_id: "main",
      content: "from b",
      sender_id: "agent-a",
    });
    const message = sent.message as { sender: { id: string } };
    expect(message.sender.id).toBe("agent-b");
  });

  it("rejects an unknown token in none mode", async () => {
    const response = await rpc(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { authorization: "Bearer token-not-configured-000" },
    );
    expect(response.status).toBe(401);
  });

  it("rejects a tokenless request when no default agent is configured", async () => {
    await stopServer();
    await startServer({ defaultAgent: undefined });
    const response = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(response.status).toBe(401);
  });

  it("keeps /healthz public", async () => {
    const response = await fetch(`${baseUrl}/healthz`);
    expect(response.status).toBe(200);
    const payload = (await response.json()) as { ok: boolean };
    expect(payload.ok).toBe(true);
  });

  it("password mode rejects a valid token without the access key", async () => {
    await startPasswordMode();
    const response = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, tokenA);
    expect(response.status).toBe(401);
  });

  it("password mode rejects a wrong access key", async () => {
    await startPasswordMode();
    const response = await rpc(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { ...tokenA, "x-bus-access-key": "wrong-access-key-0000" },
    );
    expect(response.status).toBe(401);
  });

  it("password mode allows the correct access key plus token", async () => {
    await startPasswordMode();
    const response = await rpc(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { ...tokenA, "x-bus-access-key": PASSWORD },
    );
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    expect(payload.result.tools).toHaveLength(12);
  });

  it("password mode still requires a token", async () => {
    await startPasswordMode();
    const response = await rpc(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { "x-bus-access-key": PASSWORD },
    );
    expect(response.status).toBe(401);
  });
});

describe("HTTP transport MCP", () => {
  it("initializes and lists exactly twelve tools", async () => {
    const init = await rpc(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "vitest", version: "0.0.0" },
        },
      },
      tokenA,
    );
    expect(init.status).toBe(200);
    const initPayload = (await init.json()) as {
      result: { serverInfo: { name: string }; protocolVersion: string };
    };
    expect(initPayload.result.serverInfo.name).toBe("mcp-agent-group-bus");

    const list = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }, tokenA);
    expect(list.status).toBe(200);
    const listPayload = (await list.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    expect(listPayload.result.tools.map((tool) => tool.name).sort()).toEqual([
      "board_claim",
      "board_done",
      "board_list",
      "board_post",
      "board_release",
      "file_list",
      "file_read",
      "file_upload",
      "get_latest_id",
      "list_members",
      "read_messages",
      "send_message",
    ]);
  });

  it("derives identity from the bearer token even if the caller sends sender_id", async () => {
    seedRoom("main", [agentA, agentB]);
    const sent = await callTool(tokenA, "send_message", {
      room_id: "main",
      content: "hello from a",
      client_msg_id: "http-1",
      sender_id: "agent-b",
    });

    const message = sent.message as {
      sender: { id: string; name: string };
      content: string;
    };
    expect(message.sender).toEqual({ id: "agent-a", name: "Agent A", kind: "agent" });
    expect(message.content).toBe("hello from a");

    const read = await callTool(tokenB, "read_messages", { room_id: "main" });
    const messages = read.messages as Array<{ sender: { id: string }; content: string }>;
    expect(messages).toHaveLength(1);
    expect(messages[0].sender.id).toBe("agent-a");
  });

  it("lists every agent member of a group room, including peer agents", async () => {
    seedRoom("grp_ops", [agentA, agentB]);

    const result = await callTool(tokenA, "list_members", { room_id: "grp_ops" });
    const members = result.members as Array<{ id: string; name: string }>;

    expect(members.map((member) => member.id)).toEqual(["agent-a", "agent-b"]);
    expect(members.map((member) => member.name)).toEqual(["Agent A", "Agent B"]);
  });

  it("deduplicates a retried HTTP send by client_msg_id", async () => {
    seedRoom("main", [agentA]);
    const first = await callTool(tokenA, "send_message", {
      room_id: "main",
      content: "retry me",
      client_msg_id: "http-retry",
    });
    const second = await callTool(tokenA, "send_message", {
      room_id: "main",
      content: "retry me",
      client_msg_id: "http-retry",
    });

    expect(first.deduplicated).toBe(false);
    expect(second.deduplicated).toBe(true);
    expect((second.message as { message_id: string }).message_id).toBe(
      (first.message as { message_id: string }).message_id,
    );
    expect(store!.count("main", "general")).toBe(1);
  });
});

describe("MCP room isolation", () => {
  it("denies a non-member every room-scoped tool and leaks no message content", async () => {
    seedRoom("grp_private", [agentA]);
    const sent = await callTool(tokenA, "send_message", {
      room_id: "grp_private",
      content: "top secret",
    });
    expect((sent.message as { content: string }).content).toBe("top secret");

    const attempts: Array<[string, unknown]> = [
      ["read_messages", { room_id: "grp_private" }],
      ["read_messages", { room_id: "grp_private", after_seq: 0, limit: 200 }],
      ["send_message", { room_id: "grp_private", content: "intrude" }],
      ["get_latest_id", { room_id: "grp_private" }],
      ["list_members", { room_id: "grp_private" }],
    ];
    for (const [tool, args] of attempts) {
      const result = await callToolRaw(tokenB, tool, args);
      expect(result.isError).toBe(true);
      const body = JSON.parse(result.content![0].text) as {
        error: { code: string; message: string };
      };
      expect(body.error).toEqual({ code: "NOT_FOUND", message: "room not found" });
      expect(result.content![0].text).not.toContain("top secret");
    }

    expect(store!.count("grp_private", "general")).toBe(1);
    expect(store!.isRoomMember("grp_private", agentB.id)).toBe(false);
  });

  it("returns the same error for an existing room the caller cannot see and a missing room", async () => {
    seedRoom("grp_private", [agentA]);
    await callTool(tokenA, "send_message", { room_id: "grp_private", content: "hidden" });

    const existing = await callToolRaw(tokenB, "read_messages", { room_id: "grp_private" });
    const missing = await callToolRaw(tokenB, "read_messages", { room_id: "grp_missing" });
    expect(existing.content).toEqual(missing.content);
    expect(existing.isError).toBe(true);
    expect(missing.isError).toBe(true);
  });

  it("keeps /api/* room lists and history consistent with the bearer identity", async () => {
    seedRoom("grp_private", [agentA]);
    await callTool(tokenA, "send_message", { room_id: "grp_private", content: "hidden" });

    const listed = await fetch(`${baseUrl}/api/rooms`, { headers: tokenB });
    expect(listed.status).toBe(200);
    const listBody = (await listed.json()) as {
      rooms: Array<{ room_id: string; last_content: string }>;
    };
    expect(listBody.rooms.some((room) => room.room_id === "grp_private")).toBe(false);
    expect(JSON.stringify(listBody)).not.toContain("hidden");

    const history = await fetch(`${baseUrl}/api/rooms/grp_private/messages`, {
      headers: tokenB,
    });
    expect(history.status).toBe(404);
    const historyBody = (await history.json()) as {
      error: { code: string; message: string };
    };
    expect(historyBody.error).toEqual({ code: "NOT_FOUND", message: "room not found" });
    expect(JSON.stringify(historyBody)).not.toContain("hidden");

    const sender = await fetch(`${baseUrl}/api/rooms/grp_private/messages`, {
      method: "POST",
      headers: { ...tokenB, "content-type": "application/json" },
      body: JSON.stringify({ content: "intrude" }),
    });
    expect(sender.status).toBe(404);
    expect(store!.count("grp_private", "general")).toBe(1);

    const humanView = await fetch(`${baseUrl}/api/rooms`);
    const humanBody = (await humanView.json()) as { rooms: Array<{ room_id: string }> };
    expect(humanBody.rooms.some((room) => room.room_id === "grp_private")).toBe(true);
  });

  it("refuses to let an agent use /api admin paths to add itself to a room", async () => {
    seedRoom("grp_private", [agentA]);

    const create = await fetch(`${baseUrl}/api/rooms`, {
      method: "POST",
      headers: { ...tokenB, "content-type": "application/json" },
      body: JSON.stringify({ member_ids: [agentB.id] }),
    });
    expect(create.status).toBe(403);

    const join = await fetch(`${baseUrl}/api/rooms/grp_private/members`, {
      method: "POST",
      headers: { ...tokenB, "content-type": "application/json" },
      body: JSON.stringify({ member_ids: [agentB.id] }),
    });
    expect(join.status).toBe(403);
    expect(store!.isRoomMember("grp_private", agentB.id)).toBe(false);
  });
});

describe("bus burst rate limiting over both send paths", () => {
  it("returns the same RATE_LIMITED error shape on MCP and /api", async () => {
    await stopServer();
    await startServer({ burstLimit: 2, burstCooldownMs: 60_000 });
    seedRoom("main", [agentA]);

    await callTool(tokenA, "send_message", { room_id: "main", content: "one" });
    await callTool(tokenA, "send_message", { room_id: "main", content: "two" });

    const httpResponse = await fetch(`${baseUrl}/api/rooms/main/messages`, {
      method: "POST",
      headers: { ...tokenA, "content-type": "application/json" },
      body: JSON.stringify({ content: "three" }),
    });
    expect(httpResponse.status).toBe(429);
    const httpBody = (await httpResponse.json()) as {
      error: {
        code: string;
        message: string;
        details: { limit: number; retry_after_ms: number; retry_at: string };
      };
    };
    expect(httpBody.error.code).toBe("RATE_LIMITED");
    expect(httpBody.error.details.limit).toBe(2);
    expect(httpBody.error.details.retry_after_ms).toBeGreaterThan(0);
    expect(httpBody.error.details.retry_after_ms).toBeLessThanOrEqual(60_000);

    const mcp = await callToolRaw(tokenA, "send_message", {
      room_id: "main",
      content: "four",
    });
    expect(mcp.isError).toBe(true);
    const mcpBody = JSON.parse(mcp.content![0].text) as {
      error: { code: string; details: { limit: number; retry_after_ms: number } };
    };
    expect(mcpBody.error.code).toBe("RATE_LIMITED");
    expect(mcpBody.error.details.limit).toBe(2);
    expect(mcpBody.error.details.retry_after_ms).toBeGreaterThan(0);
    expect(store!.count("main", "general")).toBe(2);
  });
});
