import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MessageStore, openDatabase } from "../src/db.js";
import { BusError } from "../src/errors.js";
import { MessageService } from "../src/service.js";
import type { AgentConfig, BusConfig } from "../src/types.js";

const agentA: AgentConfig = { id: "claude", name: "Claude Code", token: "token-claude-0000001" };
const agentB: AgentConfig = { id: "codex", name: "Codex", token: "token-codex-00000002" };

let dir: string;
let store: MessageStore;
let service: MessageService;
let config: BusConfig;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bus-service-"));
  const dbPath = join(dir, "bus.db");
  const db = openDatabase(dbPath);
  store = new MessageStore(db);
  config = {
    transport: "http",
    authMode: "none",
    host: "127.0.0.1",
    port: 0,
    dbPath,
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
    attachmentDir: join(dir, "attachments"),
    attachmentMaxBytes: 10 * 1024 * 1024,
    attachmentRetentionDays: 30,
    attachmentKeepOriginal: false,
  };
  service = new MessageService(store, config);
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

function seedRoom(roomId: string, members: AgentConfig[]): void {
  const now = new Date().toISOString();
  for (const member of members) service.touchAgent(member);
  store.ensureRoom(roomId, roomId, "group", now);
  for (const member of members) store.addRoomMember(roomId, member.id);
}

function captureError(fn: () => unknown): BusError {
  try {
    fn();
  } catch (error) {
    return error as BusError;
  }
  throw new Error("expected the call to fail");
}

describe("MessageService", () => {
  it("deduplicates the same sender + client_msg_id and returns the original message", () => {
    seedRoom("main", [agentA]);
    const first = service.sendMessage(agentA, {
      room_id: "main",
      content: "hello",
      client_msg_id: "client-1",
    });
    const second = service.sendMessage(agentA, {
      room_id: "main",
      content: "hello",
      client_msg_id: "client-1",
    });

    expect(first.deduplicated).toBe(false);
    expect(second.deduplicated).toBe(true);
    expect(second.message.message_id).toBe(first.message.message_id);
    expect(second.message.seq).toBe(first.message.seq);
    expect(store.count("main", "general")).toBe(1);
  });

  it("rejects reusing client_msg_id with different content", () => {
    seedRoom("main", [agentA]);
    service.sendMessage(agentA, { room_id: "main", content: "one", client_msg_id: "client-2" });

    try {
      service.sendMessage(agentA, {
        room_id: "main",
        content: "different",
        client_msg_id: "client-2",
      });
      throw new Error("expected conflict");
    } catch (error) {
      expect(error).toBeInstanceOf(BusError);
      expect((error as BusError).code).toBe("CLIENT_MSG_ID_CONFLICT");
    }
  });

  it("orders messages by server seq, not wall clock or sender", () => {
    seedRoom("main", [agentA, agentB]);
    const a = service.sendMessage(agentA, { room_id: "main", content: "a1" });
    const b = service.sendMessage(agentB, { room_id: "main", content: "b1" });
    const c = service.sendMessage(agentA, { room_id: "main", content: "a2" });

    return service.readMessages(agentA, { room_id: "main", limit: 50 }).then((page) => {
      expect(page.messages.map((message) => message.content)).toEqual(["a1", "b1", "a2"]);
      expect(page.messages.map((message) => message.seq)).toEqual([a.message.seq, b.message.seq, c.message.seq]);
      expect(page.next_seq).toBe(c.message.seq);
      expect(page.latest_seq).toBe(c.message.seq);
      expect(page.has_new).toBe(false);
    });
  });

  it("supports after_seq and after_message_id cursors", async () => {
    seedRoom("main", [agentA, agentB]);
    const first = service.sendMessage(agentA, { room_id: "main", content: "first" });
    const second = service.sendMessage(agentB, { room_id: "main", content: "second" });
    const third = service.sendMessage(agentA, { room_id: "main", content: "third" });

    const bySeq = await service.readMessages(agentA, {
      room_id: "main",
      after_seq: first.message.seq,
      limit: 50,
    });
    expect(bySeq.messages.map((message) => message.message_id)).toEqual([
      second.message.message_id,
      third.message.message_id,
    ]);
    expect(bySeq.next_seq).toBe(third.message.seq);

    const byId = await service.readMessages(agentA, {
      room_id: "main",
      after_message_id: first.message.message_id,
      limit: 50,
    });
    expect(byId.messages.map((message) => message.message_id)).toEqual([
      second.message.message_id,
      third.message.message_id,
    ]);
  });

  it("returns every message accumulated while an agent was offline", async () => {
    seedRoom("offline", [agentA, agentB]);
    const sent = [
      service.sendMessage(agentA, { room_id: "offline", content: "offline-1" }),
      service.sendMessage(agentA, { room_id: "offline", content: "offline-2" }),
      service.sendMessage(agentA, { room_id: "offline", content: "offline-3" }),
    ];

    // agentB 在三条消息写入期间都不在线，重新上线后从 0 开始补齐。
    const page = await service.readMessages(agentB, {
      room_id: "offline",
      after_seq: 0,
      limit: 50,
    });
    expect(page.messages.map((message) => message.content)).toEqual([
      "offline-1",
      "offline-2",
      "offline-3",
    ]);
    expect(page.messages.map((message) => message.seq)).toEqual(sent.map((item) => item.message.seq));
    expect(page.next_seq).toBe(sent[2].message.seq);
    expect(page.latest_seq).toBe(sent[2].message.seq);
    expect(page.has_new).toBe(false);
  });

  it("reads incrementally by cursor without replaying or skipping messages", async () => {
    seedRoom("incremental", [agentA, agentB]);
    const first = service.sendMessage(agentA, { room_id: "incremental", content: "first" });
    const second = service.sendMessage(agentA, { room_id: "incremental", content: "second" });

    const pageOne = await service.readMessages(agentB, {
      room_id: "incremental",
      after_seq: 0,
      limit: 1,
    });
    expect(pageOne.messages.map((message) => message.message_id)).toEqual([
      first.message.message_id,
    ]);
    expect(pageOne.has_more).toBe(true);

    const third = service.sendMessage(agentA, { room_id: "incremental", content: "third" });
    const pageTwo = await service.readMessages(agentB, {
      room_id: "incremental",
      after_seq: pageOne.next_seq,
      limit: 50,
    });
    expect(pageTwo.messages.map((message) => message.message_id)).toEqual([
      second.message.message_id,
      third.message.message_id,
    ]);
    expect(pageTwo.next_seq).toBe(third.message.seq);

    const pageThree = await service.readMessages(agentB, {
      room_id: "incremental",
      after_seq: pageTwo.next_seq,
    });
    expect(pageThree.messages).toEqual([]);
    expect(pageThree.next_seq).toBe(third.message.seq);
    expect(pageThree.has_new).toBe(false);
  });

  it("returns only messages that @ the caller when mentions_only is set", async () => {
    seedRoom("mentions", [agentA, agentB]);
    service.sendMessage(agentA, { room_id: "mentions", content: "@Codex 给你看" });
    service.sendMessage(agentB, { room_id: "mentions", content: "@Claude Code 请处理" });
    service.sendMessage(agentA, { room_id: "mentions", content: "大家早" });
    service.sendMessage(agentB, { room_id: "mentions", content: "@Claude CodeX 不是点名" });
    service.sendMessage(agentB, { room_id: "mentions", content: "Claude Code 没有 @" });
    const last = service.sendMessage(agentB, { room_id: "mentions", content: "@Codex 给 Codex" });

    const page = await service.readMessages(agentA, {
      room_id: "mentions",
      after_seq: 0,
      mentions_only: true,
    });
    expect(page.messages.map((message) => message.content)).toEqual(["@Claude Code 请处理"]);
    // 被过滤掉的消息也必须推进游标，否则每次都会重复扫描。
    expect(page.next_seq).toBe(last.message.seq);
    expect(page.latest_seq).toBe(last.message.seq);
    expect(page.has_new).toBe(false);
  });

  it("treats incoming single-chat messages as addressed to the agent", async () => {
    service.touchAgent(agentA);
    const room = service.createRoom({ member_ids: [agentA.id] });
    service.sendHumanMessage({ room_id: room.room_id, content: "在吗" });

    const page = await service.readMessages(agentA, {
      room_id: room.room_id,
      mentions_only: true,
    });
    expect(page.messages.map((message) => message.content)).toEqual(["在吗"]);
  });

  it("derives sender identity from the agent, ignoring any extra sender field", () => {
    seedRoom("main", [agentA, agentB]);
    const forged = service.sendMessage(agentA, {
      room_id: "main",
      content: "hi",
      sender_id: "codex",
    } as unknown as Parameters<MessageService["sendMessage"]>[1]);

    const fromB = service.sendMessage(agentB, { room_id: "main", content: "hi from b" });

    expect(forged.message.sender).toEqual({ id: "claude", name: "Claude Code", kind: "agent" });
    expect(fromB.message.sender.id).toBe("codex");
  });

  it("returns latest id and configured members", async () => {
    seedRoom("main", [agentA, agentB]);
    const empty = service.getLatestId(agentA, { room_id: "main" });
    expect(empty.message_id).toBeNull();
    expect(empty.seq).toBe(0);

    const sent = service.sendMessage(agentA, { room_id: "main", content: "latest" });
    const latest = service.getLatestId(agentB, { room_id: "main" });
    expect(latest.message_id).toBe(sent.message.message_id);
    expect(latest.seq).toBe(sent.message.seq);

    const members = service.listMembers(agentA, { room_id: "main" });
    expect(members.self.id).toBe("claude");
    expect(members.members.map((member) => member.id)).toEqual(["claude", "codex"]);
  });

  it("lists only the agents that actually belong to the room", () => {
    seedRoom("grp_both", [agentA, agentB]);
    seedRoom("grp_a_only", [agentA]);

    expect(
      service.listMembers(agentA, { room_id: "grp_both" }).members.map((member) => member.id),
    ).toEqual(["claude", "codex"]);
    // agentB is configured on the bus but not a member of this room.
    expect(
      service.listMembers(agentA, { room_id: "grp_a_only" }).members.map((member) => member.id),
    ).toEqual(["claude"]);
  });

  it("long-polls until a new message arrives", async () => {
    seedRoom("main", [agentA, agentB]);
    const first = service.sendMessage(agentA, { room_id: "main", content: "anchor" });
    const pending = service.readMessages(agentB, {
      room_id: "main",
      after_seq: first.message.seq,
      wait_seconds: 2,
    });

    setTimeout(() => {
      service.sendMessage(agentA, { room_id: "main", content: "new" });
    }, 150);

    const page = await pending;
    expect(page.messages).toHaveLength(1);
    expect(page.messages[0].content).toBe("new");
    expect(page.has_new).toBe(false);
    expect(page.waited_ms).toBeGreaterThanOrEqual(100);
  });

  it("always names a single chat after the other contact", () => {
    service.touchAgent(agentA);
    const room = service.createRoom({ name: "你好", member_ids: [agentA.id] });

    expect(room.kind).toBe("single");
    expect(room.name).toBe("Claude Code");
    expect(room.members.map((member) => member.name)).toEqual(["Claude Code"]);

    store.updateRoomName(room.room_id, "你好");
    const listed = service.listRooms().find((item) => item.room_id === room.room_id);
    expect(listed?.name).toBe("Claude Code");
  });
});

describe("room isolation", () => {
  it("rejects non-members on every room-scoped operation with the same error", async () => {
    seedRoom("grp_private", [agentA]);
    service.sendMessage(agentA, { room_id: "grp_private", content: "secret" });

    const operations = [
      () => service.readMessages(agentB, { room_id: "grp_private" }),
      () => service.sendMessage(agentB, { room_id: "grp_private", content: "intrude" }),
      () => service.getLatestId(agentB, { room_id: "grp_private" }),
      () => service.listMembers(agentB, { room_id: "grp_private" }),
      () => service.listHistory(agentB, { room_id: "grp_private" }),
    ];
    for (const operation of operations) {
      await expect(Promise.resolve().then(operation)).rejects.toMatchObject({
        code: "NOT_FOUND",
        message: "room not found",
      });
    }

    const existing = captureError(() => service.getLatestId(agentB, { room_id: "grp_private" }));
    const missing = captureError(() => service.getLatestId(agentB, { room_id: "grp_missing" }));
    expect(existing.code).toBe(missing.code);
    expect(existing.message).toBe(missing.message);
    expect(existing.httpStatus).toBe(missing.httpStatus);
  });

  it("filters room lists by membership while the human view keeps everything", () => {
    seedRoom("grp_a", [agentA]);
    seedRoom("grp_b", [agentB]);
    service.sendMessage(agentA, { room_id: "grp_a", content: "only a" });
    service.sendMessage(agentB, { room_id: "grp_b", content: "only b" });

    expect(service.listRooms(agentA).map((room) => room.room_id)).toEqual(["grp_a"]);
    expect(service.listRooms(agentB).map((room) => room.room_id)).toEqual(["grp_b"]);
    expect(service.listRooms().map((room) => room.room_id).sort()).toEqual(["grp_a", "grp_b"]);
    expect(service.listRooms(agentA)[0].last_content).toBe("only a");
  });

  it("does not leak another room's messages through cursor or pagination parameters", async () => {
    seedRoom("grp_private", [agentA]);
    const secret = service.sendMessage(agentA, {
      room_id: "grp_private",
      content: "top secret",
    });

    await expect(
      service.readMessages(agentB, { room_id: "grp_private", after_seq: 0, limit: 200 }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      service.readMessages(agentB, {
        room_id: "grp_private",
        after_message_id: secret.message.message_id,
        limit: 1,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      Promise.resolve().then(() =>
        service.listHistory(agentB, {
          room_id: "grp_private",
          before_seq: secret.message.seq,
          limit: 200,
        }),
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("no longer auto-creates or auto-joins rooms from send_message", () => {
    seedRoom("grp_private", [agentA]);

    expect(
      captureError(() => service.sendMessage(agentB, { room_id: "grp_private", content: "x" })).code,
    ).toBe("NOT_FOUND");
    expect(store.isRoomMember("grp_private", agentB.id)).toBe(false);

    expect(
      captureError(() => service.sendMessage(agentB, { room_id: "grp_new", content: "x" })).code,
    ).toBe("NOT_FOUND");
    expect(store.getRoom("grp_new")).toBeUndefined();
  });
});

describe("bus burst rate limiting", () => {
  function serviceWith(overrides: Partial<BusConfig>): MessageService {
    return new MessageService(store, { ...config, ...overrides });
  }

  const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  it("rejects the 6th consecutive message with retry info, then recovers after the cooldown", async () => {
    seedRoom("main", [agentA]);
    const svc = serviceWith({ burstLimit: 5, burstCooldownMs: 500 });
    for (let index = 0; index < 5; index += 1) {
      svc.sendMessage(agentA, { room_id: "main", content: `burst-${index}` });
    }

    const error = captureError(() => svc.sendMessage(agentA, { room_id: "main", content: "sixth" }));
    expect(error.code).toBe("RATE_LIMITED");
    expect(error.httpStatus).toBe(429);
    const details = error.details as {
      limit: number;
      retry_after_ms: number;
      retry_at: string;
    };
    expect(details.limit).toBe(5);
    expect(details.retry_after_ms).toBeGreaterThan(0);
    expect(details.retry_after_ms).toBeLessThanOrEqual(500);
    expect(details.retry_at).toBe(new Date(Date.parse(details.retry_at)).toISOString());

    await wait(650);
    const afterCooldown = svc.sendMessage(agentA, { room_id: "main", content: "after cooldown" });
    expect(afterCooldown.message.content).toBe("after cooldown");
  });

  it("resets the counter when another member speaks", () => {
    seedRoom("main", [agentA, agentB]);
    const svc = serviceWith({ burstLimit: 5, burstCooldownMs: 10_000 });
    for (let index = 0; index < 4; index += 1) {
      svc.sendMessage(agentA, { room_id: "main", content: `a-${index}` });
    }
    svc.sendMessage(agentB, { room_id: "main", content: "b-reset" });
    for (let index = 0; index < 4; index += 1) {
      expect(() =>
        svc.sendMessage(agentA, { room_id: "main", content: `a2-${index}` }),
      ).not.toThrow();
    }
  });

  it("lifts an active cooldown as soon as another member speaks", () => {
    seedRoom("main", [agentA, agentB]);
    const svc = serviceWith({ burstLimit: 5, burstCooldownMs: 60_000 });
    for (let index = 0; index < 5; index += 1) {
      svc.sendMessage(agentA, { room_id: "main", content: `a-${index}` });
    }
    expect(
      captureError(() => svc.sendMessage(agentA, { room_id: "main", content: "blocked" })).code,
    ).toBe("RATE_LIMITED");

    svc.sendMessage(agentB, { room_id: "main", content: "peer replies" });
    expect(() =>
      svc.sendMessage(agentA, { room_id: "main", content: "unblocked" }),
    ).not.toThrow();
  });

  it("keeps rooms independent for the same sender", () => {
    seedRoom("grp_one", [agentA]);
    seedRoom("grp_two", [agentA]);
    const svc = serviceWith({ burstLimit: 5, burstCooldownMs: 60_000 });
    for (let index = 0; index < 5; index += 1) {
      svc.sendMessage(agentA, { room_id: "grp_one", content: `one-${index}` });
    }
    expect(
      captureError(() => svc.sendMessage(agentA, { room_id: "grp_one", content: "blocked" })).code,
    ).toBe("RATE_LIMITED");
    expect(() =>
      svc.sendMessage(agentA, { room_id: "grp_two", content: "still allowed" }),
    ).not.toThrow();
  });

  it("exempts human senders and lets a human message clear a cooldown", () => {
    seedRoom("main", [agentA]);
    const svc = serviceWith({ burstLimit: 5, burstCooldownMs: 60_000 });
    for (let index = 0; index < 5; index += 1) {
      svc.sendMessage(agentA, { room_id: "main", content: `a-${index}` });
    }
    expect(
      captureError(() => svc.sendMessage(agentA, { room_id: "main", content: "blocked" })).code,
    ).toBe("RATE_LIMITED");

    for (let index = 0; index < 10; index += 1) {
      expect(() =>
        svc.sendHumanMessage({ room_id: "main", content: `human-${index}` }),
      ).not.toThrow();
    }
    expect(() =>
      svc.sendMessage(agentA, { room_id: "main", content: "unblocked by human" }),
    ).not.toThrow();
  });

  it("does not count deduplicated retries against the burst limit", () => {
    seedRoom("main", [agentA]);
    const svc = serviceWith({ burstLimit: 2, burstCooldownMs: 60_000 });
    svc.sendMessage(agentA, { room_id: "main", content: "one", client_msg_id: "retry-1" });
    svc.sendMessage(agentA, { room_id: "main", content: "two" });
    const retry = svc.sendMessage(agentA, {
      room_id: "main",
      content: "one",
      client_msg_id: "retry-1",
    });
    expect(retry.deduplicated).toBe(true);
    expect(
      captureError(() => svc.sendMessage(agentA, { room_id: "main", content: "three" })).code,
    ).toBe("RATE_LIMITED");
  });
});
