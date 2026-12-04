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
  maxMessagesPerTurn: 100,
  maxRounds: 1000,
  maxBodyBytes: 1024 * 1024,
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
    const sent = await callTool({}, "send_message", {
      room_id: "main",
      content: "no token",
    });
    const message = sent.message as { sender: { id: string } };
    expect(message.sender.id).toBe("agent-a");
  });

  it("accepts a valid token in none mode and uses that identity", async () => {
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
    expect(payload.result.tools).toHaveLength(4);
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
  it("initializes and lists exactly four tools", async () => {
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
      "get_latest_id",
      "list_members",
      "read_messages",
      "send_message",
    ]);
  });

  it("derives identity from the bearer token even if the caller sends sender_id", async () => {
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

  it("deduplicates a retried HTTP send by client_msg_id", async () => {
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
