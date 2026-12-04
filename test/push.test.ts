import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingHttpHeaders, Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MessageStore, openDatabase } from "../src/db.js";
import {
  PushDispatcher,
  buildPushPayload,
  mentionedMemberIds,
  signPushBody,
} from "../src/push.js";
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

function seedRoom(
  store: MessageStore,
  roomId: string,
  members: AgentConfig[],
  kind: "group" | "single" = "group",
): void {
  const now = new Date().toISOString();
  for (const member of members) store.ensureContact(member.id, member.name, "agent", now);
  store.ensureRoom(roomId, roomId, kind, now);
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
      content: "@Agent B hello",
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
    seedRoom(store, "main", [target], "single");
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
    seedRoom(store, "main", [target], "single");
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
    seedRoom(store, "main", [target], "single");
    service = new MessageService(store, config);

    service.sendHumanMessage({ room_id: "main", content: "ignored" });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(receiver.requests).toHaveLength(0);
  });
});

describe("mention parsing", () => {
  it("matches display names including Chinese and multiple members", () => {
    const members = [
      { id: "hermes", name: "Hermes 运维" },
      { id: "codex", name: "Codex 审核" },
      { id: "xiaozhu", name: "小助手" },
    ];
    expect(
      [...mentionedMemberIds("@Hermes 运维 和 @Codex 审核 看一下", members)].sort(),
    ).toEqual(["codex", "hermes"]);
    expect([...mentionedMemberIds("@小助手 在吗", members)]).toEqual(["xiaozhu"]);
  });

  it("prefers the longest name and does not match a prefix of a longer word", () => {
    const members = [
      { id: "short", name: "Hermes" },
      { id: "long", name: "Hermes 运维" },
      { id: "trae", name: "Trae" },
    ];
    expect([...mentionedMemberIds("@Hermes 运维 在吗", members)]).toEqual(["long"]);
    expect(mentionedMemberIds("@Traefik 这个网关挺好用", members).size).toBe(0);
    expect([...mentionedMemberIds("@Trae 在吗", members)]).toEqual(["trae"]);
  });

  it("returns nothing when there is no mention", () => {
    const members = [{ id: "trae", name: "Trae 助手" }];
    expect(mentionedMemberIds("大家好，随便聊聊", members).size).toBe(0);
    expect(mentionedMemberIds("", members).size).toBe(0);
  });
});

describe("group mention routing", () => {
  let store: MessageStore;
  let service: MessageService;
  let receivers: Receiver[];
  let dir: string;

  afterEach(async () => {
    service?.close();
    store?.close();
    await Promise.all((receivers ?? []).map((receiver) => receiver.close()));
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("pushes a group message only to the mentioned members", async () => {
    dir = mkdtempSync(join(tmpdir(), "bus-push-"));
    receivers = [await startReceiver(), await startReceiver(), await startReceiver()];
    const sender: AgentConfig = { id: "sender", name: "Sender", token: "token-sender" };
    const hermes: AgentConfig = {
      id: "hermes",
      name: "Hermes 运维",
      token: "token-hermes",
      callbackUrl: receivers[0].url,
    };
    const trae: AgentConfig = {
      id: "trae",
      name: "Trae 助手",
      token: "token-trae",
      callbackUrl: receivers[1].url,
    };
    const codex: AgentConfig = {
      id: "codex",
      name: "Codex 审核",
      token: "token-codex",
      callbackUrl: receivers[2].url,
    };
    const config = makeConfig([sender, hermes, trae, codex]);
    store = new MessageStore(openDatabase(join(dir, "bus.db")));
    seedRoom(store, "grp", [sender, hermes, trae, codex]);
    service = new MessageService(store, config);

    service.sendHumanMessage({
      room_id: "grp",
      content: "@Hermes 运维 @Trae 助手 一起看下",
    });

    await waitFor(
      () => receivers[0].requests.length === 1 && receivers[1].requests.length === 1,
    );
    // Give the unmentioned member a chance to receive a stray push.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(receivers[0].requests).toHaveLength(1);
    expect(receivers[1].requests).toHaveLength(1);
    expect(receivers[2].requests).toHaveLength(0);
    expect((JSON.parse(receivers[0].requests[0].body) as { agent_id: string }).agent_id).toBe(
      "hermes",
    );
    expect((JSON.parse(receivers[1].requests[0].body) as { agent_id: string }).agent_id).toBe(
      "trae",
    );
  });

  it("pushes nothing to a group when no member is mentioned", async () => {
    dir = mkdtempSync(join(tmpdir(), "bus-push-"));
    receivers = [await startReceiver()];
    const target: AgentConfig = {
      id: "trae",
      name: "Trae 助手",
      token: "token-trae",
      callbackUrl: receivers[0].url,
    };
    const config = makeConfig([target]);
    store = new MessageStore(openDatabase(join(dir, "bus.db")));
    seedRoom(store, "grp", [target]);
    service = new MessageService(store, config);

    service.sendHumanMessage({ room_id: "grp", content: "大家好，随便聊聊" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(receivers[0].requests).toHaveLength(0);
  });

  it("still pushes the peer in a single chat without a mention", async () => {
    dir = mkdtempSync(join(tmpdir(), "bus-push-"));
    receivers = [await startReceiver()];
    const target: AgentConfig = {
      id: "trae",
      name: "Trae 助手",
      token: "token-trae",
      callbackUrl: receivers[0].url,
    };
    const config = makeConfig([target]);
    store = new MessageStore(openDatabase(join(dir, "bus.db")));
    seedRoom(store, "dm", [target], "single");
    service = new MessageService(store, config);

    service.sendHumanMessage({ room_id: "dm", content: "单聊里没有 at 也要推送" });
    await waitFor(() => receivers[0].requests.length === 1);
    expect(receivers[0].requests).toHaveLength(1);
  });

  it("applies the same mention rule to agent senders", async () => {
    dir = mkdtempSync(join(tmpdir(), "bus-push-"));
    receivers = [await startReceiver()];
    const sender: AgentConfig = { id: "sender", name: "Sender", token: "token-sender" };
    const target: AgentConfig = {
      id: "trae",
      name: "Trae 助手",
      token: "token-trae",
      callbackUrl: receivers[0].url,
    };
    const config = makeConfig([sender, target]);
    store = new MessageStore(openDatabase(join(dir, "bus.db")));
    seedRoom(store, "grp", [sender, target]);
    service = new MessageService(store, config);

    service.sendMessage(sender, { room_id: "grp", content: "agent 之间随便聊" });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(receivers[0].requests).toHaveLength(0);

    service.sendMessage(sender, { room_id: "grp", content: "@Trae 助手 请看一下" });
    await waitFor(() => receivers[0].requests.length === 1);
    expect(receivers[0].requests).toHaveLength(1);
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
    seedRoom(store, "main", [target], "single");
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
    seedRoom(store, "main", [target], "single");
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
    seedRoom(store, "main", [target], "single");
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
    seedRoom(store, "main", [target], "single");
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
