import { v7 as uuidv7 } from "uuid";
import { validateSlug } from "./config.js";
import { MessageStore, senderKind, toPublicMessage } from "./db.js";
import type { MessageRow } from "./db.js";
import type { AttachmentService } from "./attachments.js";
import { BusError } from "./errors.js";
import { HUMAN_ID, HUMAN_NAME } from "./types.js";
import type {
  AgentConfig,
  BusConfig,
  GetLatestIdInput,
  HistoryPage,
  ListHistoryInput,
  ListMembersInput,
  PublicMessage,
  ReadMessagesInput,
  RoomSummary,
  SendMessageInput,
  TopicState,
} from "./types.js";

const MAX_CONTENT_BYTES = 16 * 1024;
const MAX_ID_LENGTH = 128;
const MAX_ATTACHMENTS = 10;

export const HUMAN_AGENT: AgentConfig = {
  id: HUMAN_ID,
  name: HUMAN_NAME,
  token: "",
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function asTopic(input: string | undefined, fallback: string): string {
  return validateSlug(input ?? fallback, "topic_id");
}

function asLimit(value: number | undefined): number {
  const limit = value ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new BusError("INVALID_ARGUMENT", "limit must be an integer between 1 and 200");
  }
  return limit;
}

function asWaitSeconds(value: number | undefined): number {
  const wait = value ?? 0;
  if (!Number.isInteger(wait) || wait < 0 || wait > 25) {
    throw new BusError("INVALID_ARGUMENT", "wait_seconds must be an integer between 0 and 25");
  }
  return wait;
}

function asCursor(value: number | undefined): number {
  if (value === undefined) return 0;
  if (!Number.isInteger(value) || value < 0) {
    throw new BusError("INVALID_ARGUMENT", "after_seq must be a non-negative integer");
  }
  return value;
}

function asBeforeSeq(value: number | undefined): number | null {
  if (value === undefined) return null;
  if (!Number.isInteger(value) || value < 0) {
    throw new BusError("INVALID_ARGUMENT", "before_seq must be a non-negative integer");
  }
  return value;
}

function asId(value: string | undefined, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (!value || value.length > MAX_ID_LENGTH) {
    throw new BusError("INVALID_ARGUMENT", `${field} must be 1-${MAX_ID_LENGTH} characters`);
  }
  return value;
}

export class MessageService {
  private readonly store: MessageStore;
  private readonly config: BusConfig;
  private readonly attachments?: AttachmentService;

  constructor(store: MessageStore, config: BusConfig, attachments?: AttachmentService) {
    this.store = store;
    this.config = config;
    this.attachments = attachments;
  }

  async prepareAttachments(roomId: string, refs: string[] | undefined): Promise<string[]> {
    if (!refs || refs.length === 0) return [];
    if (!this.attachments) {
      throw new BusError("INVALID_ARGUMENT", "attachments are not enabled on this server");
    }
    if (refs.length > MAX_ATTACHMENTS) {
      throw new BusError("INVALID_ARGUMENT", `at most ${MAX_ATTACHMENTS} attachments per message`);
    }
    const validRoom = validateSlug(roomId, "room_id");
    return this.attachments.resolveRefs(validRoom, refs);
  }

  sendMessage(agent: AgentConfig, input: SendMessageInput): {
    message: PublicMessage;
    deduplicated: boolean;
    topic_state: TopicState;
  } {
    return this.send(agent, input);
  }

  sendHumanMessage(input: SendMessageInput): {
    message: PublicMessage;
    deduplicated: boolean;
    topic_state: TopicState;
  } {
    return this.send(HUMAN_AGENT, input);
  }

  private send(sender: AgentConfig, input: SendMessageInput): {
    message: PublicMessage;
    deduplicated: boolean;
    topic_state: TopicState;
  } {
    const roomId = validateSlug(input.room_id, "room_id");
    const topicId = asTopic(input.topic_id, this.config.defaultTopic);
    const content = input.content ?? "";
    const attachmentIds = [...new Set(input.attachments ?? [])];
    if (attachmentIds.length > MAX_ATTACHMENTS) {
      throw new BusError("INVALID_ARGUMENT", `at most ${MAX_ATTACHMENTS} attachments per message`);
    }
    if (typeof content !== "string") {
      throw new BusError("INVALID_ARGUMENT", "content must be a string");
    }
    if (content.trim().length === 0 && attachmentIds.length === 0) {
      throw new BusError("INVALID_ARGUMENT", "content or at least one attachment is required");
    }
    if (Buffer.byteLength(content, "utf8") > MAX_CONTENT_BYTES) {
      throw new BusError("INVALID_ARGUMENT", `content must be <= ${MAX_CONTENT_BYTES} bytes`);
    }

    const replyTo = asId(input.reply_to, "reply_to") ?? null;
    const clientMsgId = asId(input.client_msg_id, "client_msg_id") ?? null;

    if (replyTo) {
      const replyTarget = this.store.findByMessageId(replyTo);
      if (!replyTarget || replyTarget.room_id !== roomId || replyTarget.topic_id !== topicId) {
        throw new BusError(
          "INVALID_ARGUMENT",
          "reply_to must reference a message in the same room and topic",
        );
      }
    }

    if (clientMsgId) {
      const existing = this.store.findByClientMsgId(sender.id, clientMsgId);
      if (existing) {
        const resolved = this.resolveDuplicate(existing, {
          roomId,
          topicId,
          content,
          replyTo,
          clientMsgId,
          attachmentIds,
        });
        return { ...resolved, topic_state: this.topicState(roomId, topicId) };
      }
    }

    if (sender.id !== HUMAN_ID) {
      const current = this.topicState(roomId, topicId);
      if (current.paused) {
        throw new BusError(
          "TOPIC_PAUSED",
          `topic paused after ${current.rounds}/${current.round_limit} rounds; a human message resumes it`,
          429,
          { rounds: current.rounds, round_limit: current.round_limit },
        );
      }
      const burst = this.store.countConsecutiveMessages(roomId, topicId, sender.id);
      if (burst >= this.config.maxMessagesPerTurn) {
        throw new BusError(
          "TURN_LIMIT_REACHED",
          `turn limit reached: this agent already sent ${burst} messages; wait for the next trigger`,
          429,
          { limit: this.config.maxMessagesPerTurn, sent: burst },
        );
      }
    }

    const { row, deduplicated } = this.store.insert({
      messageId: `msg_${uuidv7()}`,
      roomId,
      topicId,
      senderId: sender.id,
      senderName: sender.name,
      content,
      replyTo,
      clientMsgId,
      createdAt: new Date().toISOString(),
      attachmentIds,
    });

    if (deduplicated) {
      const resolved = this.resolveDuplicate(row, {
        roomId,
        topicId,
        content,
        replyTo,
        clientMsgId,
        attachmentIds,
      });
      return { ...resolved, topic_state: this.topicState(roomId, topicId) };
    }

    return {
      message: this.toMessage(row),
      deduplicated: false,
      topic_state: this.topicState(roomId, topicId),
    };
  }

  getTopicState(roomId: string, topicId?: string): TopicState {
    const validRoom = validateSlug(roomId, "room_id");
    const validTopic = asTopic(topicId, this.config.defaultTopic);
    return this.topicState(validRoom, validTopic);
  }

  private topicState(roomId: string, topicId: string): TopicState {
    const rounds = this.store.agentTurnsSinceHuman(roomId, topicId);
    return {
      room_id: roomId,
      topic_id: topicId,
      paused: rounds >= this.config.maxRounds,
      rounds,
      round_limit: this.config.maxRounds,
      max_messages_per_turn: this.config.maxMessagesPerTurn,
    };
  }

  private resolveDuplicate(
    row: MessageRow,
    input: {
      roomId: string;
      topicId: string;
      content: string;
      replyTo: string | null;
      clientMsgId: string | null;
      attachmentIds: string[];
    },
  ): { message: PublicMessage; deduplicated: boolean } {
    const existingAttachments = this.store.listAttachmentIds(row.message_id);
    const same =
      row.room_id === input.roomId &&
      row.topic_id === input.topicId &&
      row.content === input.content &&
      row.reply_to === input.replyTo &&
      row.client_msg_id === input.clientMsgId &&
      existingAttachments.length === input.attachmentIds.length &&
      existingAttachments.every((id, index) => id === input.attachmentIds[index]);

    if (!same) {
      throw new BusError(
        "CLIENT_MSG_ID_CONFLICT",
        "client_msg_id already used with different message content",
        409,
      );
    }
    return { message: this.toMessage(row), deduplicated: true };
  }

  private toMessage(row: MessageRow): PublicMessage {
    return toPublicMessage(row, this.attachments?.listForMessage(row.message_id) ?? []);
  }

  async readMessages(agent: AgentConfig, input: ReadMessagesInput): Promise<{
    messages: PublicMessage[];
    next_seq: number;
    latest_seq: number;
    has_more: boolean;
    has_new: boolean;
    waited_ms: number;
    topic_state: TopicState;
  }> {
    void agent;
    const roomId = validateSlug(input.room_id, "room_id");
    const topicId = asTopic(input.topic_id, this.config.defaultTopic);
    const limit = asLimit(input.limit);
    const waitSeconds = asWaitSeconds(input.wait_seconds);
    const startedAt = Date.now();

    let cursor = asCursor(input.after_seq);
    if (input.after_seq === undefined && input.after_message_id !== undefined) {
      const anchorId = asId(input.after_message_id, "after_message_id");
      if (!anchorId) {
        throw new BusError("INVALID_ARGUMENT", "after_message_id must not be empty");
      }
      const anchor = this.store.findByMessageId(anchorId);
      if (!anchor || anchor.room_id !== roomId || anchor.topic_id !== topicId) {
        throw new BusError("MESSAGE_NOT_FOUND", "after_message_id not found in room/topic", 404);
      }
      cursor = anchor.seq;
    }

    let rows = this.store.listAfter(roomId, topicId, cursor, limit + 1);
    const deadline = startedAt + waitSeconds * 1000;

    while (rows.length === 0 && Date.now() < deadline) {
      await sleep(Math.min(500, Math.max(50, deadline - Date.now())));
      rows = this.store.listAfter(roomId, topicId, cursor, limit + 1);
    }

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const latest = this.store.getLatest(roomId, topicId);
    const latestSeq = latest?.seq ?? 0;
    const nextSeq = page.length > 0 ? page[page.length - 1].seq : cursor;

    return {
      messages: page.map((row) => this.toMessage(row)),
      next_seq: nextSeq,
      latest_seq: latestSeq,
      has_more: hasMore,
      has_new: latestSeq > nextSeq,
      waited_ms: Date.now() - startedAt,
      topic_state: this.topicState(roomId, topicId),
    };
  }

  listHistory(input: ListHistoryInput): HistoryPage {
    const roomId = validateSlug(input.room_id, "room_id");
    const topicId = asTopic(input.topic_id, this.config.defaultTopic);
    const limit = asLimit(input.limit);
    const beforeSeq = asBeforeSeq(input.before_seq);
    const rows = this.store.listRecent(roomId, topicId, beforeSeq, limit + 1);
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(1) : rows;
    const latest = this.store.getLatest(roomId, topicId);
    return {
      room_id: roomId,
      topic_id: topicId,
      messages: page.map((row) => this.toMessage(row)),
      latest_seq: latest?.seq ?? 0,
      has_more: hasMore,
      topic_state: this.topicState(roomId, topicId),
    };
  }

  listRooms(): RoomSummary[] {
    return this.store.listRooms().map((row) => {
      const state = this.topicState(row.room_id, row.topic_id);
      return {
        room_id: row.room_id,
        topic_id: row.topic_id,
        latest_seq: row.latest_seq,
        message_count: row.message_count,
        paused: state.paused,
        rounds: state.rounds,
        round_limit: state.round_limit,
        last_sender: {
          id: row.sender_id,
          name: row.sender_name,
          kind: senderKind(row.sender_id),
        },
        last_content: row.content,
        last_at: row.created_at,
      };
    });
  }

  getLatestId(agent: AgentConfig, input: GetLatestIdInput): {
    room_id: string;
    topic_id: string;
    message_id: string | null;
    seq: number;
    created_at: string | null;
  } {
    void agent;
    const roomId = validateSlug(input.room_id, "room_id");
    const topicId = asTopic(input.topic_id, this.config.defaultTopic);
    const latest = this.store.getLatest(roomId, topicId);
    return {
      room_id: roomId,
      topic_id: topicId,
      message_id: latest?.message_id ?? null,
      seq: latest?.seq ?? 0,
      created_at: latest?.created_at ?? null,
    };
  }

  listMembers(agent: AgentConfig, input: ListMembersInput): {
    room_id: string;
    self: { id: string; name: string };
    members: Array<{
      id: string;
      name: string;
      kind: "agent";
      role: "member";
      status: "configured";
    }>;
  } {
    const roomId = validateSlug(input.room_id, "room_id");
    return {
      room_id: roomId,
      self: { id: agent.id, name: agent.name },
      members: this.config.agents.map((item) => ({
        id: item.id,
        name: item.name,
        kind: "agent",
        role: "member",
        status: "configured",
      })),
    };
  }
}
