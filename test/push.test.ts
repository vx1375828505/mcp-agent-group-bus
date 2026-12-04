import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingHttpHeaders, Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MessageStore, openDatabase } from "../src/db.js";
import { PushDispatcher, buildPushPayload, signPushBody } from "../src/push.js";
import { MessageService } from "../src/service.js";
import type { AgentConfig, BusConfig } from "../src/types.js";

const SECRET = "test-access-key-0123456789";

type Received = {
  body: string;
  headers: IncomingHttpHeaders;
};

type Receiver = {
  url: string;
  requests: Received[];
  close: () => Promise<void>;
};

async function startReceiver(
  respond: (attempt: number) => number = () => 204,
): Promise<Receiver> {
  const requests: Received[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      requests.push({ body, headers: req.headers });
      res.writeHead(respond(requests.length), { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("receiver failed to bind");
  return {
    url: `http://127.0.0.1:${address.port}/push`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

function makeConfig(agents: AgentConfig[], overrides: Partial<BusConfig> = {}): BusConfig {
  return {
    transport: "http",
    authMode: "password",
    host: "127.0.0.1",
    port: 0,
    dbPath: ":memory:",
    accessKey: SECRET,
    agents,
    defaultTopic: "general",
    burstLimit: 100,
    burstCooldownMs: 10_000,
    maxRounds: 1000,
    maxBodyBytes: 1024 * 1024,
    attachmentDir: "./data/attachments",
    attachmentMaxBytes: 10 * 1024 * 1024,
    attachmentRetentionDays: 30,
    attachmentKeepOriginal: false,
    pushEnabled: true,
    pushTimeoutMs: 300,
    pushMaxAttempts: 4,
    pushBaseDelayMs: 20,
    pushMaxDelayMs: 100,
    ...overrides,
  };
}

function seedRoom(store: MessageStore, roomId: string, members: AgentConfig[]): void {
  const now = new Date().toISOString();
  for (const member of members) store.ensureContact(member.id, member.name, "agent", now);
  store.ensureRoom(roomId, roomId, "group", now);
  for (const member of members) store.addRoomMember(roomId, member.id);
}

async function waitFor<T>(
  fn: () => T | undefined | false,
  timeoutMs = 3000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("condition not met in time");
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("failed to bind");
  const port = address.port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe("push delivery filtering", () => {
  let store: MessageStore;
  let service: MessageService;
  let receiver: Receiver;
  let dir: string;

  afterEach(async () => {
    service?.close();
    store?.close();
    await receiver?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("notifies only other room members that registered a callback", async () => {
    dir = mkdtempSync(join(tmpdir(), "bus-push-"));
    receiver = await startReceiver();
    const sender: AgentConfig = {
      id: "agent-a",
      name: "Agent A",
      token: "token-agent-a-000001",
      callbackUrl: `http://127.0.0.1:1/push`,
    };
    const target: AgentConfig = {
      id: "agent-b",
      name: "Agent B",
      token: "token-agent-b-000002",
      callbackUrl: receiver.url,
    };
    const noCallback: AgentConfig = {
      id: "agent-c",
      name: "Agent C",
      token: "token-agent-c-000003",
    };
    const config = makeConfig([sender, target, noCallback]);
    store = new MessageStore(openDatabase(join(dir, "bus.db")));
    seedRoom(store, "grp_room", [sender, target, noCallback]);
    service = new MessageService(store, config);

    const sent = service.sendMessage(sender, {
      room_id: "grp_room",
      content: "hello",
    });

    await waitFor(() => receiver.requests.length === 1);
    // Give the sender's own callback and any stray delivery a chance to fire.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(receiver.requests).toHaveLength(1);

    const { body, headers } = receiver.requests[0];
    const payload = JSON.parse(body) as Record<string, unknown>;
    expect(payload.event).toBe("message.created");
    expect(payload.room_id).toBe("grp_room");
    expect(payload.message_id).toBe(sent.message.message_id);
    expect(payload.seq).toBe(sent.message.seq);
    expect(payload.agent_id).toBe("agent-b");
    expect(payload.sender).toEqual({ id: "agent-a", name: "Agent A", kind: "agent" });

    const timestamp = String(headers["x-bus-timestamp"]);
    const expected = createHmac("sha256", SECRET)
      .update(`${timestamp}.${body}`)
      .digest("hex");
    expect(headers["x-bus-signature"]).toBe(`sha256=${expected}`);
    expect(headers["x-bus-delivery"]).toBe(`${sent.message.message_id}:agent-b`);
    expect(store.getPushDelivery(sent.message.message_id, "agent-b")?.status).toBe("delivered");
  });

  it("pushes human messages as well and labels the sender kind", async () => {
    dir = mkdtempSync(join(tmpdir(), "bus-push-"));
    receiver = await startReceiver();
    const target: AgentConfig = {
      id: "agent-b",
      name: "Agent B",
      token: "token-agent-b-000002",
      callbackUrl: receiver.url,
    };
    const config = makeConfig([target]);
    store = new MessageStore(openDatabase(join(dir, "bus.db")));
    seedRoom(store, "main", [target]);
    service = new MessageService(store, config);

    service.sendHumanMessage({ room_id: "main", content: "from the human" });

    await waitFor(() => receiver.requests.length === 1);
    const payload = JSON.parse(receiver.requests[0].body) as {
      sender: { id: string; kind: string };
    };
    expect(payload.sender).toEqual({ id: "human", name: "human", kind: "human" });
  });

  it("truncates long content previews", async () => {
    dir = mkdtempSync(join(tmpdir(), "bus-push-"));
    receiver = await startReceiver();
    const target: AgentConfig = {
      id: "agent-b",
      name: "Agent B",
      token: "token-agent-b-000002",
      callbackUrl: receiver.url,
    };
    const config = makeConfig([target]);
    store = new MessageStore(openDatabase(join(dir, "bus.db")));
    seedRoom(store, "main", [target]);
    service = new MessageService(store, config);

    service.sendHumanMessage({ room_id: "main", content: "x".repeat(250) });

    await waitFor(() => receiver.requests.length === 1);
    const payload = JSON.parse(receiver.requests[0].body) as {
      content: string;
      content_truncated: boolean;
    };
    expect(payload.content).toHaveLength(200);
    expect(payload.content_truncated).toBe(true);
  });

  it("does nothing when push is disabled", async () => {
    dir = mkdtempSync(join(tmpdir(), "bus-push-"));
    receiver = await startReceiver();
    const target: AgentConfig = {
      id: "agent-b",
      name: "Agent B",
      token: "token-agent-b-000002",
      callbackUrl: receiver.url,
    };
    const config = makeConfig([target], { pushEnabled: false });
    store = new MessageStore(openDatabase(join(dir, "bus.db")));
    seedRoom(store, "main", [target]);
    service = new MessageService(store, config);

    service.sendHumanMessage({ room_id: "main", content: "ignored" });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(receiver.requests).toHaveLength(0);
  });
});

describe("push retry and delivery bookkeeping", () => {
  let store: MessageStore;
  let service: MessageService;
  let receiver: Receiver;
  let dir: string;

  afterEach(async () => {
    service?.close();
    store?.close();
    await receiver?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("retries transient failures with backoff and then succeeds", async () => {
    dir = mkdtempSync(join(tmpdir(), "bus-push-"));
    receiver = await startReceiver((attempt) => (attempt < 3 ? 500 : 204));
    const target: AgentConfig = {
      id: "agent-b",
      name: "Agent B",
      token: "token-agent-b-000002",
      callbackUrl: receiver.url,
    };
    const config = makeConfig([target]);
    store = new MessageStore(openDatabase(join(dir, "bus.db")));
    seedRoom(store, "main", [target]);
    service = new MessageService(store, config);

    const sent = service.sendHumanMessage({ room_id: "main", content: "retry me" });

    await waitFor(
      () => store.getPushDelivery(sent.message.message_id, "agent-b")?.status === "delivered",
    );
    expect(receiver.requests).toHaveLength(3);
    const delivery = store.getPushDelivery(sent.message.message_id, "agent-b");
    expect(delivery?.attempts).toBe(3);
  });

  it("stops after the attempt budget and persists the failure without blocking the sender", async () => {
    dir = mkdtempSync(join(tmpdir(), "bus-push-"));
    const closedPort = await freePort();
    const target: AgentConfig = {
      id: "agent-b",
      name: "Agent B",
      token: "token-agent-b-000002",
      callbackUrl: `http://127.0.0.1:${closedPort}/push`,
    };
    const config = makeConfig([target], { pushMaxAttempts: 3 });
    store = new MessageStore(openDatabase(join(dir, "bus.db")));
    seedRoom(store, "main", [target]);
    service = new MessageService(store, config);

    const startedAt = Date.now();
    const sent = service.sendHumanMessage({ room_id: "main", content: "offline" });
    const elapsed = Date.now() - startedAt;
    expect(elapsed).toBeLessThan(500);
    expect(store.count("main", "general")).toBe(1);

    const delivery = await waitFor(() => {
      const row = store.getPushDelivery(sent.message.message_id, "agent-b");
      return row?.status === "failed" ? row : undefined;
    });
    expect(delivery.attempts).toBe(3);
    expect(delivery.last_error).toBeTruthy();
  });

  it("never sends the same message twice to the same agent", async () => {
    dir = mkdtempSync(join(tmpdir(), "bus-push-"));
    receiver = await startReceiver();
    const target: AgentConfig = {
      id: "agent-b",
      name: "Agent B",
      token: "token-agent-b-000002",
      callbackUrl: receiver.url,
    };
    const config = makeConfig([target]);
    store = new MessageStore(openDatabase(join(dir, "bus.db")));
    seedRoom(store, "main", [target]);
    const { row } = store.insert({
      messageId: "msg_dedupe",
      roomId: "main",
      topicId: "general",
      senderId: "human",
      senderName: "human",
      content: "once",
      replyTo: null,
      clientMsgId: null,
      createdAt: new Date().toISOString(),
      attachmentIds: [],
    });
    const dispatcher = new PushDispatcher(store, config);
    dispatcher.notifyNewMessage(row);
    dispatcher.notifyNewMessage(row);
    await waitFor(() => receiver.requests.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(receiver.requests).toHaveLength(1);
    dispatcher.close();
  });
});

describe("push protocol helpers", () => {
  it("builds a compact payload with the sender kind and preview flags", () => {
    const payload = buildPushPayload(
      {
        seq: 7,
        message_id: "msg_7",
        room_id: "grp_x",
        topic_id: "general",
        sender_id: "human",
        sender_name: "human",
        content: "hello",
        reply_to: null,
        client_msg_id: null,
        created_at: "2026-01-01T00:00:00.000Z",
      },
      "agent-b",
    );
    expect(payload).toEqual({
      event: "message.created",
      agent_id: "agent-b",
      room_id: "grp_x",
      topic_id: "general",
      message_id: "msg_7",
      seq: 7,
      sender: { id: "human", name: "human", kind: "human" },
      content: "hello",
      content_truncated: false,
      created_at: "2026-01-01T00:00:00.000Z",
    });
  });

  it("signs timestamp and body with HMAC-SHA256", () => {
    const body = '{"a":1}';
    const expected = createHmac("sha256", "secret-secret-secret")
      .update(`123.${body}`)
      .digest("hex");
    expect(signPushBody("secret-secret-secret", "123", body)).toBe(`sha256=${expected}`);
  });

  it("delivers over a unix socket", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bus-push-sock-"));
    const socketPath = join(dir, "push.sock");
    const requests: string[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        requests.push(Buffer.concat(chunks).toString("utf8"));
        res.writeHead(204);
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));

    const target: AgentConfig = {
      id: "agent-b",
      name: "Agent B",
      token: "token-agent-b-000002",
      callbackSocket: socketPath,
    };
    const config = makeConfig([target]);
    const store = new MessageStore(openDatabase(":memory:"));
    seedRoom(store, "main", [target]);
    const service = new MessageService(store, config);
    try {
      service.sendHumanMessage({ room_id: "main", content: "via socket" });
      await waitFor(() => requests.length === 1);
      expect(JSON.parse(requests[0]).room_id).toBe("main");
    } finally {
      service.close();
      store.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
