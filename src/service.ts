import { createHash, randomBytes } from "node:crypto";
import { v7 as uuidv7 } from "uuid";
import { validateSlug } from "./config.js";
import { MessageStore, senderKind, toPublicMessage } from "./db.js";
import type { BoardPostViewRow, ContactRow, MessageRow, RoomRow } from "./db.js";
import type { AttachmentService } from "./attachments.js";
import { BusError } from "./errors.js";
import { requirePermission } from "./permissions.js";
import { PushDispatcher, mentionedMemberIds } from "./push.js";
import { SessionRecords } from "./sessions.js";
import { HUMAN_ID, HUMAN_NAME } from "./types.js";
import type {
  AgentConfig,
  AgentPushStats,
  BoardCategory,
  BoardPost,
  BoardPostKind,
  BoardPostStatus,
  BoardSummary,
  BusConfig,
  Contact,
  ContactKind,
  CreateBoardInput,
  CreateBoardPostInput,
  CreateRoomInput,
  ListBoardPostsInput,
  DeletedBoardSummary,
  DeletedRoomSummary,
  GetLatestIdInput,
  HistoryPage,
  ListHistoryInput,
  ListMembersInput,
  OpsAuditStore,
  PublicMessage,
  ReadMessagesInput,
  RoomKind,
  RoomMember,
  RoomSummary,
  SendMessageInput,
  TopicState,
  UpdateContactInput,
} from "./types.js";

const MAX_CONTENT_BYTES = 16 * 1024;
const MAX_ID_LENGTH = 128;
const MAX_ATTACHMENTS = 10;
const MAX_ROOM_NAME_LENGTH = 60;
const MAX_ROOM_MEMBERS = 50;
const MAX_CONTACT_NAME_LENGTH = 40;
const MAX_CONTACT_ROLE_LENGTH = 200;
const ONLINE_WINDOW_MS = 10 * 60 * 1000;
const DEFAULT_EMPTY_GROUP_NAME = "新群聊";
const MAX_BOARD_NAME_LENGTH = 60;
const MAX_BOARD_DESC_LENGTH = 500;
const MAX_BOARD_TITLE_LENGTH = 200;
const MAX_BOARD_CATEGORY_LABEL_LENGTH = 20;
const MAX_BOARD_POSTS_LIMIT = 200;
const BOARD_STATUSES: readonly BoardPostStatus[] = ["open", "claimed", "done", "closed"];

// 单聊房间 ID 只由对方 agent id 决定：注册时自动建房与接入码里预填的房间必须一致。
export function directRoomId(agentId: string): string {
  return `dm_${createHash("sha256").update(agentId).digest("hex").slice(0, 16)}`;
}

export const HUMAN_AGENT: AgentConfig = {
  id: HUMAN_ID,
  name: HUMAN_NAME,
  token: "",
};

function contactKind(id: string): ContactKind {
  return id === HUMAN_ID ? "human" : "agent";
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function truncateName(value: string): string {
  return value.length <= MAX_ROOM_NAME_LENGTH
    ? value
    : `${value.slice(0, MAX_ROOM_NAME_LENGTH - 1)}…`;
}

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

// 非成员和不存在的房间返回完全相同的错误，避免调用方用报错差异探测房间是否存在。
function roomNotFound(): BusError {
  return new BusError("NOT_FOUND", "room not found", 404);
}

const BURST_KEY_SEP = "\u0000";

type BurstState = { count: number; cooldownUntil: number };

/**
 * 总线级连发限流：按「房间 + 发送者」统计连续条数。
 *
 * - 发送者在该房间连发达到 limit 条后进入 cooldownMs 冷却；冷却期内的发送被拒绝，
 *   并返回 retry_after_ms / retry_at，避免调用方盲目重试。
 * - 其他人（含 human）在该房间发言后，该发送者的计数与冷却一起清空。
 *   理由是限流要防的是“一个人霸屏”，一旦有人接话，公平条件已满足。
 * - 计数只存在内存中：限流是运行时保护，不是审计数据，进程重启后重新计数。
 */
class BurstLimiter {
  private readonly states = new Map<string, BurstState>();

  constructor(
    private readonly limit: number,
    private readonly cooldownMs: number,
  ) {}

  private key(roomId: string, senderId: string): string {
    return `${roomId}${BURST_KEY_SEP}${senderId}`;
  }

  check(
    roomId: string,
    senderId: string,
    now: number,
  ): { retryAfterMs: number; retryAt: string } | null {
    const key = this.key(roomId, senderId);
    const state = this.states.get(key);
    if (!state) return null;
    if (now < state.cooldownUntil) {
      const retryAfterMs = state.cooldownUntil - now;
      return { retryAfterMs, retryAt: new Date(state.cooldownUntil).toISOString() };
    }
    // 冷却已走完：清掉旧窗口，允许重新开始计数。
    if (state.cooldownUntil > 0) this.states.delete(key);
    return null;
  }

  record(roomId: string, senderId: string, now: number): void {
    const key = this.key(roomId, senderId);
    const state = this.states.get(key) ?? { count: 0, cooldownUntil: 0 };
    state.count += 1;
    if (state.count >= this.limit) {
      state.cooldownUntil = now + this.cooldownMs;
    }
    this.states.set(key, state);
  }

  resetOthers(roomId: string, currentSenderId: string): void {
    const prefix = `${roomId}${BURST_KEY_SEP}`;
    const keep = `${prefix}${currentSenderId}`;
    for (const key of this.states.keys()) {
      if (key.startsWith(prefix) && key !== keep) this.states.delete(key);
    }
  }

  resetRoom(roomId: string): void {
    const prefix = `${roomId}${BURST_KEY_SEP}`;
    for (const key of this.states.keys()) {
      if (key.startsWith(prefix)) this.states.delete(key);
    }
  }
}

export class MessageService {
  private readonly store: MessageStore;
  private readonly config: BusConfig;
  private readonly attachments?: AttachmentService;
  private readonly burst: BurstLimiter;
  private readonly push: PushDispatcher;
  private readonly sessions: SessionRecords;

  constructor(
    store: MessageStore,
    config: BusConfig,
    attachments?: AttachmentService,
    push?: PushDispatcher,
  ) {
    this.store = store;
    this.config = config;
    this.attachments = attachments;
    this.burst = new BurstLimiter(config.burstLimit, config.burstCooldownMs);
    this.push = push ?? new PushDispatcher(store, config);
    this.sessions = new SessionRecords(config);
  }

  /** Per-session chat record folders, shared with the ops cleanup script. */
  get sessionRecords(): SessionRecords {
    return this.sessions;
  }

  /** Ops audit storage, shared with the cloud-assist runner. */
  get opsAudit(): OpsAuditStore {
    return this.store;
  }

  close(): void {
    this.push.close();
  }

  /** Live GET /mcp SSE registry, shared with the HTTP server. */
  get sseRegistry() {
    return this.push.sse;
  }

  /** Per-agent SSE counters plus the existing HTTP callback counters. */
  pushStats(): Record<string, AgentPushStats> {
    const sse = this.push.sse.stats();
    const http = new Map(this.store.pushDeliveryStats().map((row) => [row.agent_id, row]));
    const ids = new Set<string>(this.config.agents.map((agent) => agent.id));
    for (const id of Object.keys(sse)) ids.add(id);
    for (const id of http.keys()) ids.add(id);

    const result: Record<string, AgentPushStats> = {};
    for (const id of ids) {
      const sseStats = sse[id];
      const httpStats = http.get(id);
      result[id] = {
        sse_connections: sseStats?.connections ?? 0,
        sse_connected_total: sseStats?.connectedTotal ?? 0,
        sse_last_connected_at: sseStats?.lastConnectedAt ?? null,
        sse_sent_total: sseStats?.sentTotal ?? 0,
        http_callback: {
          claimed_total: httpStats?.total ?? 0,
          delivered: httpStats?.delivered ?? 0,
          failed: httpStats?.failed ?? 0,
          pending: httpStats?.pending ?? 0,
          attempts: httpStats?.attempts ?? 0,
          last_attempt_at: httpStats?.last_attempt_at ?? null,
        },
      };
    }
    return result;
  }

  // 人类（网页鉴权后的身份）始终是每个会话的成员；agent 必须显式存在于 room_members。
  canAccessRoom(agent: AgentConfig, roomId: string): boolean {
    if (agent.id === HUMAN_ID) return true;
    return this.store.getRoom(roomId) !== undefined && this.store.isRoomMember(roomId, agent.id);
  }

  assertRoomAccess(agent: AgentConfig, roomId: string): void {
    if (!this.canAccessRoom(agent, roomId)) throw roomNotFound();
  }

  async prepareAttachments(
    agent: AgentConfig,
    roomId: string,
    refs: string[] | undefined,
  ): Promise<string[]> {
    const validRoom = validateSlug(roomId, "room_id");
    if (!refs || refs.length === 0) return [];
    // 先做成员校验，避免非成员用 attachment id / 文件路径探测房间内的附件。
    this.assertRoomAccess(agent, validRoom);
    if (!this.attachments) {
      throw new BusError("INVALID_ARGUMENT", "attachments are not enabled on this server");
    }
    if (refs.length > MAX_ATTACHMENTS) {
      throw new BusError("INVALID_ARGUMENT", `at most ${MAX_ATTACHMENTS} attachments per message`);
    }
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

  touchAgent(agent: AgentConfig): void {
    if (agent.id === HUMAN_ID) {
      this.touchHuman();
      return;
    }
    this.store.ensureContact(agent.id, agent.name, "agent", new Date().toISOString());
  }

  touchHuman(): void {
    this.store.ensureContact(HUMAN_ID, HUMAN_NAME, "human", new Date().toISOString());
  }

  /**
   * 新成员注册后自动建立 human 与它的单聊，沿用 createRoom 的单聊命名与 dm_ 房间 ID 规则。
   * human 也写入 room_members（与 agent 双方都在），但展示层会过滤 human：它是每个会话
   * 隐含的参与者，不应出现在成员列表/单聊标题里。
   */
  ensureDirectRoom(agent: AgentConfig): RoomSummary {
    this.touchHuman();
    const room = this.createRoom({ member_ids: [agent.id] });
    this.store.addRoomMember(room.room_id, HUMAN_ID);
    return room;
  }

  listContacts(): Contact[] {
    const now = Date.now();
    return this.store.listContacts().map((row) => this.toContact(row, now));
  }

  updateContact(id: string, input: UpdateContactInput): Contact {
    const current = this.store.getContact(id);
    if (!current) {
      throw new BusError("NOT_FOUND", "contact not found", 404);
    }
    const patch: UpdateContactInput = {};
    if (input.name !== undefined) {
      const name = normalizeText(input.name);
      if (!name || name.length > MAX_CONTACT_NAME_LENGTH) {
        throw new BusError(
          "INVALID_ARGUMENT",
          `name must be 1-${MAX_CONTACT_NAME_LENGTH} characters`,
        );
      }
      patch.name = name;
    }
    if (input.role !== undefined) {
      const role = input.role.trim();
      if (role.length > MAX_CONTACT_ROLE_LENGTH) {
        throw new BusError(
          "INVALID_ARGUMENT",
          `role must be at most ${MAX_CONTACT_ROLE_LENGTH} characters`,
        );
      }
      patch.role = role;
    }
    this.store.updateContact(id, patch, new Date().toISOString());
    return this.toContact(this.store.getContact(id)!, Date.now());
  }

  /**
   * 人类删除成员：校验人类保护后，清理联系人、房间成员关系、推送记录和归档状态。
   * token 的失效由调用方先通过 EnrollmentService.removeAgent 完成。
   */
  assertDeletableMember(id: string): void {
    if (typeof id !== "string" || !id) {
      throw new BusError("INVALID_ARGUMENT", "contact id is required");
    }
    if (id === HUMAN_ID) {
      throw new BusError("INVALID_ARGUMENT", "cannot delete the human account");
    }
    const contact = this.store.getContact(id);
    if (!contact) {
      throw new BusError("NOT_FOUND", "contact not found", 404);
    }
    if (contact.kind === "human") {
      if (this.store.countContactsByKind("human") <= 1) {
        throw new BusError("INVALID_ARGUMENT", "cannot delete the last human");
      }
      throw new BusError("INVALID_ARGUMENT", "cannot delete the human account");
    }
  }

  deleteMember(id: string): { id: string; rooms: string[] } {
    this.assertDeletableMember(id);
    const { rooms } = this.store.removeContact(id);
    return { id, rooms };
  }

  createRoom(input: CreateRoomInput): RoomSummary {
    if (!input || !Array.isArray(input.member_ids)) {
      throw new BusError("INVALID_ARGUMENT", "member_ids must be an array");
    }
    const memberIds = [...new Set(input.member_ids)];
    if (memberIds.length > MAX_ROOM_MEMBERS) {
      throw new BusError("INVALID_ARGUMENT", `at most ${MAX_ROOM_MEMBERS} members per room`);
    }
    if (memberIds.includes(HUMAN_ID)) {
      throw new BusError("INVALID_ARGUMENT", "you are always present in a conversation");
    }
    const members = memberIds.map((id) => {
      if (typeof id !== "string" || !id) {
        throw new BusError("INVALID_ARGUMENT", "member_ids must contain non-empty strings");
      }
      const contact = this.store.getContact(id);
      if (!contact) {
        throw new BusError(
          "INVALID_ARGUMENT",
          `member ${id} is not in the contacts list yet`,
        );
      }
      return contact;
    });

    const rawName = input.name === undefined ? "" : input.name;
    if (typeof rawName !== "string") {
      throw new BusError("INVALID_ARGUMENT", "name must be a string");
    }
    const typedName = normalizeText(rawName);
    if (typedName.length > MAX_ROOM_NAME_LENGTH) {
      throw new BusError(
        "INVALID_ARGUMENT",
        `name must be at most ${MAX_ROOM_NAME_LENGTH} characters`,
      );
    }

    const kind: RoomKind = members.length === 1 ? "single" : "group";
    const name = kind === "single"
      ? members[0].name
      : (typedName || (members.length === 0
        ? DEFAULT_EMPTY_GROUP_NAME
        : truncateName(members.map((member) => member.name).join("、"))));
    const createdAt = new Date().toISOString();

    let roomId: string;
    if (kind === "single") {
      roomId = directRoomId(members[0].id);
      const existing = this.store.getRoom(roomId);
      if (existing && !this.store.isRoomDeleted(roomId)) {
        const singleName = members[0].name;
        if (existing.name !== singleName) {
          this.store.updateRoomName(roomId, singleName);
          existing.name = singleName;
        }
        this.sessions.ensure(roomId, { kind: existing.kind, name: existing.name });
        return this.buildRoomSummary(existing);
      }
      if (existing) {
        // 旧单聊已被人工删除：新对话必须是新的 session id / 新窗口，不接着旧记录。
        do {
          roomId = `dm_${randomBytes(8).toString("hex")}`;
        } while (this.store.getRoom(roomId));
      }
    } else {
      do {
        roomId = `grp_${randomBytes(6).toString("hex")}`;
      } while (this.store.getRoom(roomId));
    }

    const room: RoomRow = {
      room_id: roomId,
      name,
      kind,
      created_at: createdAt,
    };
    this.store.createRoom(room, members.map((member) => member.id));
    this.sessions.ensure(roomId, { kind: room.kind, name: room.name }, createdAt);
    return this.buildRoomSummary(room);
  }

  addRoomMembers(roomId: string, memberIds: string[]): RoomSummary {
    const validRoom = validateSlug(roomId, "room_id");
    if (!Array.isArray(memberIds)) {
      throw new BusError("INVALID_ARGUMENT", "member_ids must be an array");
    }
    const now = new Date().toISOString();
    let room = this.store.getRoom(validRoom);
    if (!room) {
      if (this.store.countRoomMessages(validRoom) === 0) {
        throw new BusError("NOT_FOUND", "room not found", 404);
      }
      this.store.ensureRoom(validRoom, validRoom, "group", now);
      room = this.store.getRoom(validRoom)!;
    }
    if (room.kind === "single") {
      throw new BusError(
        "INVALID_ARGUMENT",
        "a single chat cannot take more members; create a group instead",
        409,
      );
    }

    const existing = new Set(this.store.listRoomMembers(validRoom).map((row) => row.member_id));
    const toAdd: string[] = [];
    for (const id of [...new Set(memberIds)]) {
      if (typeof id !== "string" || !id || id === HUMAN_ID || existing.has(id)) continue;
      if (!this.store.getContact(id)) {
        throw new BusError("INVALID_ARGUMENT", `member ${id} is not in the contacts list yet`);
      }
      toAdd.push(id);
    }
    if (toAdd.length === 0) return this.buildRoomSummary(room);

    const wasEmpty = existing.size === 0;
    for (const id of toAdd) this.store.addRoomMember(validRoom, id);

    const updated = this.store.getRoom(validRoom)!;
    if (wasEmpty && updated.name === DEFAULT_EMPTY_GROUP_NAME) {
      const names = this.store
        .listRoomMembers(validRoom)
        .map((row) => row.member_name);
      if (names.length > 0) {
        const name = truncateName(names.join("、"));
        this.store.updateRoomName(validRoom, name);
        updated.name = name;
      }
    }
    return this.buildRoomSummary(updated);
  }

  private ensureSenderContact(sender: AgentConfig, now: string): string {
    const kind = contactKind(sender.id);
    this.store.ensureContact(sender.id, sender.name, kind, now);
    return this.store.getContact(sender.id)?.name || sender.name;
  }

  private ensureRoomForSender(roomId: string, now: string): void {
    if (!this.store.getRoom(roomId)) {
      this.store.ensureRoom(roomId, roomId, "group", now);
    }
  }

  private toContact(row: ContactRow, now: number): Contact {
    const lastSeen = Date.parse(row.last_seen);
    return {
      id: row.id,
      name: row.name,
      role: row.role,
      kind: contactKind(row.id),
      first_seen: row.first_seen,
      last_seen: row.last_seen,
      online: Number.isFinite(lastSeen) && now - lastSeen <= ONLINE_WINDOW_MS,
    };
  }

  private roomMembers(roomId: string): RoomMember[] {
    return this.store
      .listRoomMembers(roomId)
      .filter((row) => row.member_id !== HUMAN_ID)
      .map((row) => ({
        id: row.member_id,
        name: row.member_name,
        kind: "agent" as const,
      }));
  }

  private roomDisplayName(room: RoomRow, members: RoomMember[]): string {
    if (room.kind === "single" && members.length > 0) return members[0].name;
    return room.name;
  }

  private buildRoomSummary(room: RoomRow): RoomSummary {
    const stats = this.store.getRoomStats(room.room_id, this.config.defaultTopic);
    const state = this.topicState(room.room_id, this.config.defaultTopic);
    const members = this.roomMembers(room.room_id);
    return {
      room_id: room.room_id,
      topic_id: this.config.defaultTopic,
      name: this.roomDisplayName(room, members),
      kind: room.kind === "single" ? "single" : "group",
      members,
      latest_seq: stats?.latest_seq ?? 0,
      message_count: stats?.message_count ?? 0,
      paused: state.paused,
      rounds: state.rounds,
      round_limit: state.round_limit,
      last_sender: stats
        ? {
            id: stats.sender_id,
            name: stats.sender_name,
            kind: senderKind(stats.sender_id),
          }
        : null,
      last_content: stats?.content ?? "",
      last_at: stats?.created_at ?? room.created_at,
    };
  }

  private send(sender: AgentConfig, input: SendMessageInput): {
    message: PublicMessage;
    deduplicated: boolean;
    topic_state: TopicState;
  } {
    const roomId = validateSlug(input.room_id, "room_id");
    this.assertRoomAccess(sender, roomId);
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
      const burst = this.burst.check(roomId, sender.id, Date.now());
      if (burst) {
        throw new BusError(
          "RATE_LIMITED",
          `rate limited: ${this.config.burstLimit} consecutive messages in this room; retry in ${Math.ceil(burst.retryAfterMs / 1000)}s`,
          429,
          {
            limit: this.config.burstLimit,
            retry_after_ms: burst.retryAfterMs,
            retry_at: burst.retryAt,
          },
        );
      }
    }

    const now = new Date().toISOString();
    const senderName = this.ensureSenderContact(sender, now);
    this.ensureRoomForSender(roomId, now);
    const roomMeta = this.store.getRoom(roomId);
    this.sessions.ensure(roomId, {
      kind: roomMeta?.kind ?? "group",
      name: roomMeta?.name ?? roomId,
    }, now);

    const { row, deduplicated } = this.store.insert({
      messageId: `msg_${uuidv7()}`,
      roomId,
      topicId,
      senderId: sender.id,
      senderName,
      content,
      replyTo,
      clientMsgId,
      createdAt: now,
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

    this.sessions.append(row);

    // Fire-and-forget: the message is already committed, so an offline or slow
    // receiver cannot delay or fail this send.
    this.push.notifyNewMessage(row);

    const sentAt = Date.now();
    if (sender.id === HUMAN_ID) {
      // human 是“其他人”里最明确的一种：发言即清空全房间的连发窗口。
      this.burst.resetRoom(roomId);
    } else {
      this.burst.record(roomId, sender.id, sentAt);
      this.burst.resetOthers(roomId, sender.id);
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
      max_messages_per_turn: this.config.burstLimit,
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
    const roomId = validateSlug(input.room_id, "room_id");
    this.assertRoomAccess(agent, roomId);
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

    const mentionsOnly = input.mentions_only === true;
    // 单聊里没有 `@` 语义：对端发来的消息天然就是给自己的。
    const singleChat = this.store.getRoom(roomId)?.kind === "single";
    const mentionMembers = mentionsOnly && !singleChat
      ? this.store
          .listRoomMembers(roomId)
          .map((row) => ({ id: row.member_id, name: row.member_name }))
      : [];
    const addressedToSelf = (row: MessageRow): boolean => {
      if (!mentionsOnly) return true;
      // 自己发的消息不算“被点名”，避免自问自答形成循环。
      if (row.sender_id === agent.id) return false;
      if (singleChat) return true;
      return mentionedMemberIds(row.content, mentionMembers).has(agent.id);
    };

    let rows = this.store.listAfter(roomId, topicId, cursor, limit + 1);
    const deadline = startedAt + waitSeconds * 1000;

    while (rows.length === 0 && Date.now() < deadline) {
      await sleep(Math.min(500, Math.max(50, deadline - Date.now())));
      rows = this.store.listAfter(roomId, topicId, cursor, limit + 1);
    }

    const hasMore = rows.length > limit;
    const scanned = hasMore ? rows.slice(0, limit) : rows;
    const page = scanned.filter(addressedToSelf);
    const latest = this.store.getLatest(roomId, topicId);
    const latestSeq = latest?.seq ?? 0;
    // next_seq 必须推进到“已经看过的最后一条”，否则被过滤掉的消息会在下次重复扫描。
    const nextSeq = scanned.length > 0 ? scanned[scanned.length - 1].seq : cursor;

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

  listHistory(agent: AgentConfig, input: ListHistoryInput): HistoryPage {
    const roomId = validateSlug(input.room_id, "room_id");
    this.assertRoomAccess(agent, roomId);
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

  listRooms(
    agent: AgentConfig = HUMAN_AGENT,
    options: { archived?: boolean } = {},
  ): RoomSummary[] {
    const meta = new Map(this.store.listRoomMeta().map((row) => [row.room_id, row]));
    const archivedIds = this.store.listArchivedRoomIds();
    const deletedIds = this.store.listDeletedRoomIds();
    const wantArchived = options.archived === true;
    const result = new Map<string, RoomSummary>();
    const withMessages = new Set<string>();
    const key = (roomId: string, topicId: string): string => `${roomId}\u0000${topicId}`;

    for (const row of this.store.listRooms()) {
      // 删除优先于归档：待清理的会话不出现在任何网页列表里，网页也不提供恢复入口。
      if (deletedIds.has(row.room_id)) continue;
      if (archivedIds.has(row.room_id) !== wantArchived) continue;
      if (!this.canAccessRoom(agent, row.room_id)) continue;
      const info = meta.get(row.room_id);
      const state = this.topicState(row.room_id, row.topic_id);
      const members = this.roomMembers(row.room_id);
      const kind = info?.kind === "single" ? "single" : "group";
      withMessages.add(row.room_id);
      result.set(key(row.room_id, row.topic_id), {
        room_id: row.room_id,
        topic_id: row.topic_id,
        name: kind === "single" && members.length > 0
          ? members[0].name
          : (info?.name ?? row.room_id),
        kind,
        members,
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
      });
    }

    for (const info of meta.values()) {
      if (withMessages.has(info.room_id)) continue;
      if (deletedIds.has(info.room_id)) continue;
      if (archivedIds.has(info.room_id) !== wantArchived) continue;
      if (!this.canAccessRoom(agent, info.room_id)) continue;
      const mapKey = key(info.room_id, this.config.defaultTopic);
      result.set(mapKey, this.buildRoomSummary(info));
    }

    return [...result.values()].sort((a, b) => b.last_at.localeCompare(a.last_at));
  }

  archiveRoom(roomId: string): {
    room_id: string;
    archived: true;
    archived_at: string;
  } {
    const validRoom = validateSlug(roomId, "room_id");
    this.assertRoomExists(validRoom);
    const now = new Date().toISOString();
    this.store.archiveRoom(validRoom, HUMAN_ID, now);
    return { room_id: validRoom, archived: true, archived_at: now };
  }

  unarchiveRoom(roomId: string): { room_id: string; archived: false } {
    const validRoom = validateSlug(roomId, "room_id");
    this.assertRoomExists(validRoom);
    this.store.unarchiveRoom(validRoom);
    return { room_id: validRoom, archived: false };
  }

  /**
   * 软删除：只标记待清理，不删除消息、附件或成员关系。
   * 网页删除后该会话从所有网页列表彻底消失，网页不提供恢复入口；
   * 数据保留在服务器上，由运维按保留期清理，restore 仅供运维/命令行使用。
   * deleted_at 只记录第一次删除的时间，重复删除不会重置运维的保留期。
   */
  deleteRoom(roomId: string): {
    room_id: string;
    deleted: true;
    deleted_at: string;
    deleted_by: string;
  } {
    const validRoom = validateSlug(roomId, "room_id");
    this.assertRoomExists(validRoom);
    const marker = this.store.deleteRoom(validRoom, HUMAN_ID, new Date().toISOString());
    // 对应的聊天记录文件夹只打“待删除”标记，不物理删除，留给运维统一清理。
    this.sessions.markPendingDelete(validRoom, marker.deleted_by, marker.deleted_at);
    return {
      room_id: validRoom,
      deleted: true,
      deleted_at: marker.deleted_at,
      deleted_by: marker.deleted_by,
    };
  }

  restoreRoom(roomId: string): { room_id: string; deleted: false } {
    const validRoom = validateSlug(roomId, "room_id");
    this.assertRoomExists(validRoom);
    this.store.restoreRoom(validRoom);
    this.sessions.restore(validRoom);
    return { room_id: validRoom, deleted: false };
  }

  listDeletedRooms(): DeletedRoomSummary[] {
    return this.store.listDeletedRooms().map((row) => {
      const room = this.store.getRoom(row.room_id);
      const members = this.roomMembers(row.room_id);
      const name = room?.kind === "single" && members.length > 0
        ? members[0].name
        : row.name;
      return { ...row, name };
    });
  }

  private assertRoomExists(roomId: string): void {
    if (!this.store.getRoom(roomId) && this.store.countRoomMessages(roomId) === 0) {
      throw roomNotFound();
    }
  }

  getLatestId(agent: AgentConfig, input: GetLatestIdInput): {
    room_id: string;
    topic_id: string;
    message_id: string | null;
    seq: number;
    created_at: string | null;
  } {
    const roomId = validateSlug(input.room_id, "room_id");
    this.assertRoomAccess(agent, roomId);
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
    this.assertRoomAccess(agent, roomId);
    return {
      room_id: roomId,
      self: { id: agent.id, name: agent.name },
      // 返回本房间的成员，而不是全局配置的 agent；否则会把不在房间里的
      // agent 也列出来，调用方无法据此判断群聊里真实有谁。
      members: this.store
        .listRoomMembers(roomId)
        .filter((row) => row.member_id !== HUMAN_ID)
        .map((row) => ({
          id: row.member_id,
          name: row.member_name,
          kind: "agent" as const,
          role: "member" as const,
          status: "configured" as const,
        })),
    };
  }

  // ------------------------------------------------------------- 留言板

  private toBoardSummary(row: {
    id: string;
    name: string;
    description: string;
    created_by: string;
    created_at: string;
    archived_at: string | null;
    post_count: number;
    deleted_at?: string | null;
    deleted_by?: string | null;
  }): BoardSummary {
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      created_by: row.created_by,
      created_at: row.created_at,
      archived_at: row.archived_at ?? null,
      post_count: row.post_count,
      ...(row.deleted_at !== undefined
        ? { deleted_at: row.deleted_at, deleted_by: row.deleted_by ?? null }
        : {}),
    };
  }

  listBoards(includeArchived = false): BoardSummary[] {
    return this.store.listBoards(includeArchived).map((row) => this.toBoardSummary(row));
  }

  listDeletedBoards(): DeletedBoardSummary[] {
    return this.store.listDeletedBoards().map((row) => ({
      ...this.toBoardSummary(row),
      deleted_at: row.deleted_at,
      deleted_by: row.deleted_by,
    }));
  }

  /**
   * 按 id 或名字定位项目板；不传时使用最早创建且未归档的板。
   * 归档板默认不参与解析，只有显式查看列表时才允许。
   */
  private resolveBoard(
    ref: string | undefined,
    allowArchived = false,
    allowDeleted = false,
  ): {
    id: string;
    name: string;
    description: string;
    created_by: string;
    created_at: string;
    archived_at: string | null;
  } {
    if (ref === undefined || ref === "") {
      const active = this.store.listBoards(false);
      if (active.length > 0) {
        const board = this.store.getBoard(active[0].id)!;
        return board;
      }
      throw new BusError("NOT_FOUND", "board not found", 404);
    }
    if (typeof ref !== "string" || ref.length > 128) {
      throw new BusError("INVALID_ARGUMENT", "board must be a board id or name");
    }
    const board = this.store.getBoard(ref) ?? this.store.getBoardByName(ref);
    if (!board) {
      throw new BusError("NOT_FOUND", "board not found", 404);
    }
    // 已软删除的项目对普通查看/发帖等同于不存在；只有删除/恢复操作显式允许。
    if (this.store.isBoardDeleted(board.id) && !allowDeleted) {
      throw new BusError("NOT_FOUND", "board not found", 404);
    }
    if (board.archived_at && !allowArchived) {
      throw new BusError("CONFLICT", "board is archived", 409);
    }
    return board;
  }

  createBoard(actor: AgentConfig, input: CreateBoardInput): BoardSummary {
    requirePermission(actor, "project.create");
    const name = normalizeText(input.name ?? "");
    if (!name || name.length > MAX_BOARD_NAME_LENGTH) {
      throw new BusError(
        "INVALID_ARGUMENT",
        `name must be 1-${MAX_BOARD_NAME_LENGTH} characters`,
      );
    }
    const description = (input.description ?? "").trim();
    if (description.length > MAX_BOARD_DESC_LENGTH) {
      throw new BusError(
        "INVALID_ARGUMENT",
        `description must be at most ${MAX_BOARD_DESC_LENGTH} characters`,
      );
    }
    if (this.store.getBoardByName(name)) {
      throw new BusError("CONFLICT", "board name already exists", 409);
    }
    const now = new Date().toISOString();
    this.ensureSenderContact(actor, now);
    const id = `brd_${uuidv7()}`;
    this.store.insertBoard({
      id,
      name,
      description,
      created_by: actor.id,
      created_at: now,
    });
    return this.toBoardSummary({
      ...this.store.getBoard(id)!,
      post_count: 0,
    });
  }

  updateBoard(
    actor: AgentConfig,
    boardRef: string,
    input: { name?: string; description?: string },
  ): BoardSummary {
    requirePermission(actor, "project.manage");
    const board = this.resolveBoard(boardRef, true);
    let name = board.name;
    if (input.name !== undefined) {
      name = normalizeText(input.name);
      if (!name || name.length > MAX_BOARD_NAME_LENGTH) {
        throw new BusError(
          "INVALID_ARGUMENT",
          `name must be 1-${MAX_BOARD_NAME_LENGTH} characters`,
        );
      }
      const existing = this.store.getBoardByName(name);
      if (existing && existing.id !== board.id) {
        throw new BusError("CONFLICT", "board name already exists", 409);
      }
    }
    let description = board.description;
    if (input.description !== undefined) {
      description = input.description.trim();
      if (description.length > MAX_BOARD_DESC_LENGTH) {
        throw new BusError(
          "INVALID_ARGUMENT",
          `description must be at most ${MAX_BOARD_DESC_LENGTH} characters`,
        );
      }
    }
    this.store.updateBoard(board.id, { name, description });
    const updated = this.store.getBoard(board.id)!;
    return this.toBoardSummary({
      ...updated,
      post_count: this.store.countBoardPosts(board.id),
    });
  }

  archiveBoard(actor: AgentConfig, boardRef: string): BoardSummary {
    requirePermission(actor, "project.manage");
    const board = this.resolveBoard(boardRef, true);
    this.store.archiveBoard(board.id, new Date().toISOString());
    return this.toBoardSummary({
      ...this.store.getBoard(board.id)!,
      post_count: this.store.countBoardPosts(board.id),
    });
  }

  unarchiveBoard(actor: AgentConfig, boardRef: string): BoardSummary {
    requirePermission(actor, "project.manage");
    const board = this.resolveBoard(boardRef, true);
    this.store.unarchiveBoard(board.id);
    return this.toBoardSummary({
      ...this.store.getBoard(board.id)!,
      post_count: this.store.countBoardPosts(board.id),
    });
  }

  /**
   * 软删除项目（留言板）：只写删除标记，帖子与文件都不物理删除。
   * 文件模块由调用方把该项目整体标记为待删除；restoreBoard 负责回档。
   */
  deleteBoard(
    actor: AgentConfig,
    boardRef: string,
  ): DeletedBoardSummary & { deleted: true } {
    requirePermission(actor, "project.delete");
    const board = this.resolveBoard(boardRef, true, true);
    const marker = this.store.markBoardDeleted(
      board.id,
      actor.id,
      new Date().toISOString(),
    );
    const updated = this.store.getBoard(board.id)!;
    return {
      ...this.toBoardSummary({
        ...updated,
        post_count: this.store.countBoardPosts(board.id),
      }),
      deleted_at: marker.deleted_at,
      deleted_by: marker.deleted_by,
      deleted: true,
    };
  }

  restoreBoard(actor: AgentConfig, boardRef: string): BoardSummary & { deleted: false } {
    requirePermission(actor, "project.restore");
    const board = this.resolveBoard(boardRef, true, true);
    this.store.clearBoardDeleted(board.id);
    const updated = this.store.getBoard(board.id)!;
    return {
      ...this.toBoardSummary({
        ...updated,
        post_count: this.store.countBoardPosts(board.id),
      }),
      deleted: false,
    };
  }

  listBoardCategories(): BoardCategory[] {
    return this.store.listBoardCategories().map((row) => ({ ...row }));
  }

  createBoardCategory(
    actor: AgentConfig,
    input: { slug?: string; label: string },
  ): BoardCategory {
    requirePermission(actor, "project.manage");
    const slug = validateSlug(input.slug ?? "", "category");
    const label = normalizeText(input.label ?? "");
    if (!label || label.length > MAX_BOARD_CATEGORY_LABEL_LENGTH) {
      throw new BusError(
        "INVALID_ARGUMENT",
        `label must be 1-${MAX_BOARD_CATEGORY_LABEL_LENGTH} characters`,
      );
    }
    if (this.store.getBoardCategory(slug)) {
      throw new BusError("CONFLICT", "category already exists", 409);
    }
    const position = this.store.listBoardCategories().length;
    const row = {
      slug,
      label,
      position,
      created_at: new Date().toISOString(),
    };
    this.store.insertBoardCategory(row);
    return { ...row };
  }

  deleteBoardCategory(actor: AgentConfig, slug: string): { slug: string; deleted: true } {
    requirePermission(actor, "project.manage");
    if (!this.store.getBoardCategory(slug)) {
      throw new BusError("NOT_FOUND", "category not found", 404);
    }
    this.store.deleteBoardCategory(slug);
    return { slug, deleted: true };
  }

  private toBoardPost(row: BoardPostViewRow): BoardPost {
    return {
      id: row.id,
      board_id: row.board_id,
      board_name: row.board_name,
      kind: row.kind,
      category: row.category,
      title: row.title,
      body: row.body,
      status: row.status,
      claimed_by: row.claimed_by,
      claimed_by_name: row.claimed_by_name,
      claimed_at: row.claimed_at,
      created_by: row.created_by,
      created_by_name: row.created_by_name,
      created_at: row.created_at,
      updated_at: row.updated_at,
      result: row.result,
      closed_at: row.closed_at,
    };
  }

  private toBoardPostOrThrow(id: string): BoardPostViewRow {
    const row = this.store.getBoardPostView(id);
    if (!row) {
      throw new BusError("NOT_FOUND", "post not found", 404);
    }
    return row;
  }

  listBoardPosts(actor: AgentConfig, input: ListBoardPostsInput): {
    board: BoardSummary;
    posts: BoardPost[];
  } {
    requirePermission(actor, "board.read");
    this.touchAgent(actor);
    const board = this.resolveBoard(input.board, true);
    const limit = input.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_BOARD_POSTS_LIMIT) {
      throw new BusError(
        "INVALID_ARGUMENT",
        `limit must be an integer between 1 and ${MAX_BOARD_POSTS_LIMIT}`,
      );
    }
    let status: string | undefined;
    if (input.status !== undefined) {
      if (!BOARD_STATUSES.includes(input.status)) {
        throw new BusError("INVALID_ARGUMENT", "invalid status");
      }
      status = input.status;
    }
    const rows = this.store.listBoardPosts({
      boardId: board.id,
      category: input.category || undefined,
      status,
      limit,
      beforeId: input.before || undefined,
    });
    return {
      board: this.toBoardSummary({
        ...board,
        post_count: this.store.countBoardPosts(board.id),
      }),
      posts: rows.map((row) => this.toBoardPost(row)),
    };
  }

  createBoardPost(actor: AgentConfig, input: CreateBoardPostInput): BoardPost {
    requirePermission(actor, "board.post");
    const kind: BoardPostKind = input.kind ?? "note";
    if (kind !== "note" && kind !== "task") {
      throw new BusError("INVALID_ARGUMENT", "kind must be note or task");
    }
    const board = this.resolveBoard(input.board);
    const title = normalizeText(input.title ?? "");
    if (!title || title.length > MAX_BOARD_TITLE_LENGTH) {
      throw new BusError(
        "INVALID_ARGUMENT",
        `title must be 1-${MAX_BOARD_TITLE_LENGTH} characters`,
      );
    }
    const body = input.body ?? "";
    if (typeof body !== "string") {
      throw new BusError("INVALID_ARGUMENT", "body must be a string");
    }
    if (Buffer.byteLength(body, "utf8") > MAX_CONTENT_BYTES) {
      throw new BusError("INVALID_ARGUMENT", `body must be <= ${MAX_CONTENT_BYTES} bytes`);
    }
    const categories = this.store.listBoardCategories();
    let category = input.category;
    if (category === undefined || category === "") {
      category = categories.some((row) => row.slug === "misc")
        ? "misc"
        : categories[0]?.slug;
      if (!category) {
        throw new BusError("INVALID_ARGUMENT", "no board categories configured");
      }
    } else {
      category = validateSlug(category, "category");
      if (!this.store.getBoardCategory(category)) {
        throw new BusError("INVALID_ARGUMENT", "unknown category");
      }
    }

    const now = new Date().toISOString();
    this.ensureSenderContact(actor, now);
    const row = {
      id: `bp_${uuidv7()}`,
      board_id: board.id,
      kind,
      category,
      title,
      body,
      status: "open" as const,
      claimed_by: null,
      claimed_at: null,
      created_by: actor.id,
      created_at: now,
      updated_at: now,
      result: null,
      closed_at: null,
    };
    this.store.insertBoardPost(row);
    return this.toBoardPost(this.store.getBoardPostView(row.id)!);
  }

  private assertPostBoard(post: BoardPostViewRow, boardRef: string | undefined): void {
    if (boardRef === undefined || boardRef === "") return;
    const board = this.resolveBoard(boardRef);
    if (board.id !== post.board_id) {
      // 不区分“帖子在别的板”和“帖子不存在”，避免跨板探测。
      throw new BusError("NOT_FOUND", "post not found", 404);
    }
  }

  claimBoardPost(actor: AgentConfig, id: string, boardRef?: string): BoardPost {
    requirePermission(actor, "board.claim");
    const post = this.toBoardPostOrThrow(id);
    this.assertPostBoard(post, boardRef);
    if (post.status !== "open" || post.claimed_by) {
      throw new BusError("CONFLICT", "post is not open for claiming", 409);
    }
    const now = new Date().toISOString();
    this.ensureSenderContact(actor, now);
    if (!this.store.claimBoardPost(id, actor.id, now)) {
      throw new BusError("CONFLICT", "post is not open for claiming", 409);
    }
    return this.toBoardPost(this.store.getBoardPostView(id)!);
  }

  releaseBoardPost(actor: AgentConfig, id: string, boardRef?: string): BoardPost {
    requirePermission(actor, "board.release");
    const post = this.toBoardPostOrThrow(id);
    this.assertPostBoard(post, boardRef);
    if (post.claimed_by !== actor.id) {
      throw new BusError("FORBIDDEN", "only the claimant can release this post", 403);
    }
    if (!this.store.releaseBoardPost(id, actor.id, new Date().toISOString())) {
      throw new BusError("CONFLICT", "post is not currently claimed", 409);
    }
    return this.toBoardPost(this.store.getBoardPostView(id)!);
  }

  completeBoardPost(
    actor: AgentConfig,
    id: string,
    result: string,
    boardRef?: string,
  ): BoardPost {
    requirePermission(actor, "board.done");
    const post = this.toBoardPostOrThrow(id);
    this.assertPostBoard(post, boardRef);
    if (post.claimed_by !== actor.id) {
      throw new BusError("FORBIDDEN", "only the claimant can complete this post", 403);
    }
    const text = (result ?? "").trim();
    if (!text) {
      throw new BusError("INVALID_ARGUMENT", "result is required");
    }
    if (Buffer.byteLength(text, "utf8") > MAX_CONTENT_BYTES) {
      throw new BusError("INVALID_ARGUMENT", `result must be <= ${MAX_CONTENT_BYTES} bytes`);
    }
    if (!this.store.completeBoardPost(id, actor.id, text, new Date().toISOString())) {
      throw new BusError("CONFLICT", "post is not currently claimed", 409);
    }
    return this.toBoardPost(this.store.getBoardPostView(id)!);
  }

  closeBoardPost(actor: AgentConfig, id: string): BoardPost {
    requirePermission(actor, "board.close");
    const post = this.toBoardPostOrThrow(id);
    if (post.status === "closed") {
      return this.toBoardPost(post);
    }
    this.store.closeBoardPost(id, new Date().toISOString());
    return this.toBoardPost(this.store.getBoardPostView(id)!);
  }

  deleteBoardPost(actor: AgentConfig, id: string): { id: string; deleted: true } {
    requirePermission(actor, "board.delete");
    const post = this.toBoardPostOrThrow(id);
    this.store.deleteBoardPost(post.id);
    return { id: post.id, deleted: true };
  }
}
