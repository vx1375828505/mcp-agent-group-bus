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
    maxMessagesPerTurn: 100,
    maxRounds: 1000,
    maxBodyBytes: 1024 * 1024,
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

describe("MessageService", () => {
  it("deduplicates the same sender + client_msg_id and returns the original message", () => {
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

  it("derives sender identity from the agent, ignoring any extra sender field", () => {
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

  it("long-polls until a new message arrives", async () => {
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
