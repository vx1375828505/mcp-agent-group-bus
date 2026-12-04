import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MessageStore, openDatabase } from "../src/db.js";
import { createBusHttpServer } from "../src/http.js";
import { MessageService } from "../src/service.js";
import type { AgentConfig, BusConfig } from "../src/types.js";

const agentA: AgentConfig = { id: "claude", name: "Claude Code", token: "token-claude-0000001" };
const agentB: AgentConfig = { id: "codex", name: "Codex", token: "token-codex-00000002" };

const config: BusConfig = {
  transport: "http",
  host: "127.0.0.1",
  port: 0,
  dbPath: ":memory:",
  accessKey: "test-access-key-0123456789",
  agents: [agentA, agentB],
  defaultTopic: "general",
  maxBodyBytes: 1024 * 1024,
};

const authA = {
  authorization: `Bearer ${agentA.token}`,
  "x-bus-access-key": config.accessKey,
};
const authB = {
  authorization: `Bearer ${agentB.token}`,
  "x-bus-access-key": config.accessKey,
};

let dir: string;
let store: MessageStore;
let server: Server;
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

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "bus-http-"));
  const db = openDatabase(join(dir, "bus.db"));
  store = new MessageStore(db);
  const service = new MessageService(store, config);
  server = createBusHttpServer(config, service);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("failed to bind test server");
  }
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("HTTP transport auth", () => {
  it("rejects requests without credentials", async () => {
    const response = await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    expect(response.status).toBe(401);
    const payload = (await response.json()) as { error: { code: number } };
    expect(payload.error.code).toBe(-32001);
  });

  it("rejects a wrong access key", async () => {
    const response = await rpc(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { ...authA, "x-bus-access-key": "wrong-access-key-0000" },
    );
    expect(response.status).toBe(401);
  });

  it("rejects an unknown agent token", async () => {
    const response = await rpc(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { ...authA, authorization: "Bearer token-not-configured-000" },
    );
    expect(response.status).toBe(401);
  });

  it("keeps /healthz public", async () => {
    const response = await fetch(`${baseUrl}/healthz`);
    expect(response.status).toBe(200);
    const payload = (await response.json()) as { ok: boolean };
    expect(payload.ok).toBe(true);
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
      authA,
    );
    expect(init.status).toBe(200);
    const initPayload = (await init.json()) as {
      result: { serverInfo: { name: string }; protocolVersion: string };
    };
    expect(initPayload.result.serverInfo.name).toBe("mcp-agent-group-bus");

    const list = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }, authA);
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
    const sent = await callTool(authA, "send_message", {
      room_id: "main",
      content: "hello from claude",
      client_msg_id: "http-1",
      sender_id: "codex",
    });

    const message = sent.message as {
      sender: { id: string; name: string };
      content: string;
    };
    expect(message.sender).toEqual({ id: "claude", name: "Claude Code", kind: "agent" });
    expect(message.content).toBe("hello from claude");

    const read = await callTool(authB, "read_messages", { room_id: "main" });
    const messages = read.messages as Array<{ sender: { id: string }; content: string }>;
    expect(messages).toHaveLength(1);
    expect(messages[0].sender.id).toBe("claude");
  });

  it("deduplicates a retried HTTP send by client_msg_id", async () => {
    const first = await callTool(authA, "send_message", {
      room_id: "main",
      content: "retry me",
      client_msg_id: "http-retry",
    });
    const second = await callTool(authA, "send_message", {
      room_id: "main",
      content: "retry me",
      client_msg_id: "http-retry",
    });

    expect(first.deduplicated).toBe(false);
    expect(second.deduplicated).toBe(true);
    expect((second.message as { message_id: string }).message_id).toBe(
      (first.message as { message_id: string }).message_id,
    );
    expect(store.count("main", "general")).toBe(1);
  });
});
