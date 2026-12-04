import { createHmac } from "node:crypto";
import { request as httpRequest } from "node:http";
import type { RequestOptions } from "node:http";
import { request as httpsRequest } from "node:https";
import type { MessageRow, MessageStore } from "./db.js";
import { senderKind } from "./db.js";
import { log } from "./logger.js";
import { SseRegistry } from "./sse.js";
import type { AgentConfig, BusConfig, RoomKind } from "./types.js";

export const PUSH_EVENT = "message.created";
const PREVIEW_CHARS = 200;
const MAX_RESPONSE_BYTES = 8 * 1024;
// A mention must end at a token boundary. Latin word characters continue the
// token, so "@Trae" never matches "@Traefik"; whitespace, punctuation, CJK
// text, or the end of the message all terminate it.
const MENTION_CONTINUATION = /^[A-Za-z0-9_]$/;

export type PushPayload = {
  event: typeof PUSH_EVENT;
  agent_id: string;
  room_id: string;
  topic_id: string;
  message_id: string;
  seq: number;
  sender: { id: string; name: string; kind: "agent" | "human" };
  content: string;
  content_truncated: boolean;
  created_at: string;
};

/**
 * GET /mcp SSE frame data. It mirrors the HTTP callback payload and adds the
 * fields a streaming client needs without another lookup: room kind, a flat
 * sender name, and an explicit 200-character preview.
 */
export type SsePushPayload = PushPayload & {
  room_kind: RoomKind;
  sender_name: string;
  preview: string;
};

/**
 * HMAC-SHA256 over "<timestamp>.<body>". Receivers must recompute the same
 * value with the shared secret and compare it using a constant-time check.
 */
export function signPushBody(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

export type MentionCandidate = { id: string; name: string };

/**
 * Resolve the members mentioned in message text. The web picker writes plain
 * `@<display name> ` tokens, so a mention is an `@` followed by one of the
 * room members' display names at a token boundary. Longer names win, which
 * keeps "Hermes 运维" from also matching a member called "Hermes".
 */
export function mentionedMemberIds(
  content: string,
  members: ReadonlyArray<MentionCandidate>,
): Set<string> {
  const matched = new Set<string>();
  if (!content.includes("@")) return matched;

  const known = members
    .filter((member) => Boolean(member.name))
    .sort((left, right) => right.name.length - left.name.length);
  if (known.length === 0) return matched;

  for (let at = content.indexOf("@"); at !== -1; at = content.indexOf("@", at + 1)) {
    const rest = content.slice(at + 1);
    for (const member of known) {
      if (!rest.startsWith(member.name)) continue;
      const next = rest[member.name.length];
      if (next !== undefined && MENTION_CONTINUATION.test(next)) continue;
      matched.add(member.id);
      break;
    }
  }
  return matched;
}

export function buildPushPayload(row: MessageRow, agentId: string): PushPayload {
  const chars = Array.from(row.content);
  const truncated = chars.length > PREVIEW_CHARS;
  return {
    event: PUSH_EVENT,
    agent_id: agentId,
    room_id: row.room_id,
    topic_id: row.topic_id,
    message_id: row.message_id,
    seq: row.seq,
    sender: {
      id: row.sender_id,
      name: row.sender_name,
      kind: senderKind(row.sender_id),
    },
    content: truncated ? chars.slice(0, PREVIEW_CHARS).join("") : row.content,
    content_truncated: truncated,
    created_at: row.created_at,
  };
}

export function buildSsePayload(
  row: MessageRow,
  agentId: string,
  roomKind: RoomKind,
): SsePushPayload {
  const base = buildPushPayload(row, agentId);
  return {
    ...base,
    room_kind: roomKind,
    sender_name: row.sender_name,
    preview: base.content,
  };
}

type PostResult = {
  ok: boolean;
  status?: number;
  error?: string;
  retryable: boolean;
};

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

function postNotification(
  agent: AgentConfig,
  body: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<PostResult> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (result: PostResult) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };

    const options: RequestOptions = {
      method: "POST",
      headers: {
        ...headers,
        "content-type": "application/json; charset=utf-8",
        "content-length": String(Buffer.byteLength(body)),
      },
    };

    let create: typeof httpRequest;
    if (agent.callbackUrl) {
      let url: URL;
      try {
        url = new URL(agent.callbackUrl);
      } catch {
        finish({ ok: false, error: "invalid callback_url", retryable: false });
        return;
      }
      options.protocol = url.protocol;
      options.hostname = url.hostname;
      options.port = url.port || undefined;
      options.path = `${url.pathname}${url.search}`;
      create = url.protocol === "https:" ? (httpsRequest as typeof httpRequest) : httpRequest;
    } else if (agent.callbackSocket) {
      options.socketPath = agent.callbackSocket;
      options.path = "/push";
      create = httpRequest;
    } else {
      finish({ ok: false, error: "missing callback target", retryable: false });
      return;
    }

    let request: ReturnType<typeof httpRequest>;
    try {
      request = create(options, (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          if (size >= MAX_RESPONSE_BYTES) return;
          size += chunk.length;
          chunks.push(chunk);
        });
        response.on("end", () => {
          const status = response.statusCode ?? 0;
          if (status >= 200 && status < 300) {
            finish({ ok: true, status, retryable: false });
            return;
          }
          const text = Buffer.concat(chunks).toString("utf8").slice(0, 200);
          finish({
            ok: false,
            status,
            error: `HTTP ${status}${text ? `: ${text}` : ""}`,
            retryable: isRetryableStatus(status),
          });
        });
        response.on("error", (error) => {
          finish({ ok: false, error: error.message, retryable: true });
        });
      });
    } catch (error) {
      finish({
        ok: false,
        error: error instanceof Error ? error.message : "request setup failed",
        retryable: false,
      });
      return;
    }

    timer = setTimeout(() => {
      request.destroy(new Error(`push timeout after ${timeoutMs}ms`));
    }, timeoutMs);

    request.on("error", (error) => {
      finish({ ok: false, error: error.message, retryable: true });
    });
    request.end(body);
  });
}

/**
 * Best-effort push of one persisted message to the room members it targets
 * (mentioned agents in a group, the peer in a single chat) that have a
 * callback registered. The sender is never notified. Nothing here is awaited
 * by the send path: the caller persists first and this class schedules work
 * on the event loop, so a slow or offline receiver cannot delay or fail it.
 */
export class PushDispatcher {
  /** Live GET /mcp SSE connections, served in addition to HTTP callbacks. */
  readonly sse = new SseRegistry();
  private readonly timers = new Set<NodeJS.Timeout>();
  private closed = false;

  constructor(
    private readonly store: MessageStore,
    private readonly config: BusConfig,
  ) {}

  notifyNewMessage(row: MessageRow): void {
    try {
      if (this.closed || !this.config.pushEnabled) return;
      const members = this.store.listRoomMembers(row.room_id);
      if (members.length === 0) return;
      const room = this.store.getRoom(row.room_id);
      // Group chats only notify the agents that were mentioned; single chats
      // keep notifying the peer no matter what the text says. The same rule
      // applies to human and agent senders.
      let targets = members.filter((member) => member.member_id !== row.sender_id);
      if (room?.kind !== "single") {
        const mentioned = mentionedMemberIds(
          row.content,
          members.map((member) => ({ id: member.member_id, name: member.member_name })),
        );
        targets = targets.filter((member) => mentioned.has(member.member_id));
      }
      if (targets.length === 0) return;
      const roomKind: RoomKind = room?.kind === "single" ? "single" : "group";
      const now = new Date().toISOString();
      for (const member of targets) {
        const agent = this.config.agents.find((item) => item.id === member.member_id);
        if (!agent) continue;
        // SSE is an independent channel: it works even for agents without a
        // callback, and it never touches the HTTP callback dedupe ledger.
        this.sse.send(agent.id, buildSsePayload(row, agent.id, roomKind));
        if (!agent.callbackUrl && !agent.callbackSocket) continue;
        const secret = agent.callbackSecret || this.config.accessKey || agent.token;
        if (!secret) {
          log("warn", "push_no_secret", {
            agent_id: agent.id,
            message_id: row.message_id,
          });
          continue;
        }
        // claimPushDelivery is the cross-request dedupe: a duplicate send or a
        // replayed notify for the same message never schedules a second POST.
        if (!this.store.claimPushDelivery(row.message_id, agent.id, now)) continue;
        this.schedule(row, agent, secret, 1);
      }
    } catch (error) {
      log("error", "push_schedule_failed", {
        message_id: row.message_id,
        message: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  close(): void {
    this.closed = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.sse.close();
  }

  private schedule(row: MessageRow, agent: AgentConfig, secret: string, attempt: number): void {
    if (this.closed) return;
    const delay =
      attempt <= 1
        ? 0
        : Math.min(
            this.config.pushMaxDelayMs,
            this.config.pushBaseDelayMs * 2 ** (attempt - 2),
          );
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      void this.attempt(row, agent, secret, attempt);
    }, delay);
    this.timers.add(timer);
    timer.unref?.();
  }

  private async attempt(
    row: MessageRow,
    agent: AgentConfig,
    secret: string,
    attempt: number,
  ): Promise<void> {
    if (this.closed) return;
    this.store.recordPushAttempt(row.message_id, agent.id, new Date().toISOString());
    const body = JSON.stringify(buildPushPayload(row, agent.id));
    const timestamp = String(Date.now());
    const result = await postNotification(
      agent,
      body,
      {
        "x-bus-event": PUSH_EVENT,
        "x-bus-delivery": `${row.message_id}:${agent.id}`,
        "x-bus-agent": agent.id,
        "x-bus-timestamp": timestamp,
        "x-bus-signature": signPushBody(secret, timestamp, body),
        "user-agent": "mcp-agent-group-bus/0.2.0",
      },
      this.config.pushTimeoutMs,
    );
    if (this.closed) return;

    if (result.ok) {
      this.store.markPushDelivered(row.message_id, agent.id, new Date().toISOString());
      log("info", "push_delivered", {
        agent_id: agent.id,
        message_id: row.message_id,
        seq: row.seq,
        attempt,
      });
      return;
    }

    if (result.retryable && attempt < this.config.pushMaxAttempts) {
      log("warn", "push_retry", {
        agent_id: agent.id,
        message_id: row.message_id,
        attempt,
        error: result.error,
      });
      this.schedule(row, agent, secret, attempt + 1);
      return;
    }

    this.store.markPushFailed(
      row.message_id,
      agent.id,
      result.error ?? "unknown error",
      new Date().toISOString(),
    );
    // Offline receivers only lose the notification; the message itself is
    // already persisted and the client can still catch up by pulling.
    log("warn", "push_failed", {
      agent_id: agent.id,
      message_id: row.message_id,
      attempt,
      error: result.error,
    });
  }
}
