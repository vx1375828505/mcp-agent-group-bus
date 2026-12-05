import { randomBytes, randomUUID } from "node:crypto";
import { renameSync, statSync, writeFileSync } from "node:fs";
import { safeEqual } from "./auth.js";
import { BusError } from "./errors.js";
import { directRoomId } from "./service.js";
import { HUMAN_ID } from "./types.js";
import type { AgentConfig, BusConfig } from "./types.js";

// 8 位短码：不带横线，去掉容易混淆的 0/O/1/I/l，方便人工抄写。
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;
const DEFAULT_INVITE_HOURS = 24;
const MIN_INVITE_MS = 60_000;
const MAX_INVITE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_NAME_LENGTH = 64;
const DEFAULT_RATE_LIMIT = 10;
const DEFAULT_RATE_WINDOW_MS = 60_000;
const SLUG = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

export type InviteStatus = "pending" | "active" | "expired" | "revoked";

export type PublicInvite = {
  invite_id: string;
  invite_code: string;
  name: string;
  // 归属成员名：待接入时是预留名字，激活后是成员当前显示名。
  member_name: string;
  // 生成接入码时就固定好的成员 token：网页可以把它直接写进接入说明，
  // 接收方用接入码 enroll 后拿到的也是同一个 token（重启/重建后仍然有效）。
  token: string;
  // 注册后自动建立的 human↔该成员单聊。agent id 在生成接入码时就已预留，
  // 因此这里的 room_id 与 enroll 返回、网页接入说明里的完全一致。
  room_id: string;
  created_at: string;
  expires_at: string;
  status: InviteStatus;
  used_by: string | null;
  last_used_at: string | null;
};

type InviteRecord = {
  id: string;
  code: string;
  name: string;
  token: string;
  agentId: string;
  createdAt: number;
  expiresAt: number;
  usedAt: number | null;
  usedBy: string | null;
  revokedAt: number | null;
};

export type EnrollResult = {
  agent: AgentConfig;
  expiresAt?: number;
};

export type CreateInviteOptions = {
  ttlMs?: number;
  name?: string;
};

function normalizeCode(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.trim().toUpperCase().replace(/[\s-]+/g, "");
}

function randomInviteCode(): string {
  const bytes = randomBytes(CODE_LENGTH);
  let code = "";
  for (let index = 0; index < CODE_LENGTH; index += 1) {
    // 256 % 32 === 0，不会引入取模偏差。
    code += CODE_ALPHABET[bytes[index] % CODE_ALPHABET.length];
  }
  return code;
}

// 接入码错误统一返回同一句话：不区分不存在、过期、已激活、已撤销。
function inviteInvalid(): BusError {
  return new BusError("INVITE_INVALID", "invite code is invalid or has expired", 403);
}

function normalizeName(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new BusError("INVALID_ARGUMENT", "name must be a string");
  }
  // 去掉控制字符（含制表符/换行），避免写进配置文件或 shell 生成命令时破坏格式。
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  const length = Array.from(cleaned).length;
  if (length < 1 || length > MAX_NAME_LENGTH) {
    throw new BusError(
      "INVALID_ARGUMENT",
      `name must be 1-${MAX_NAME_LENGTH} characters`,
    );
  }
  if (cleaned.toLowerCase() === "human") {
    throw new BusError("INVALID_ARGUMENT", "name is reserved", 409);
  }
  return cleaned;
}

function slugFromName(name: string): string {
  const stripped = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return stripped;
}

function toFileAgent(agent: AgentConfig): Record<string, string> {
  return {
    id: agent.id,
    name: agent.name,
    token: agent.token,
    ...(agent.callbackUrl ? { callback_url: agent.callbackUrl } : {}),
    ...(agent.callbackSocket ? { callback_socket: agent.callbackSocket } : {}),
    ...(agent.callbackSecret ? { callback_secret: agent.callbackSecret } : {}),
  };
}

/**
 * 自助开户：人类在网页生成一次性接入码，外部智能体调 /api/enroll 换 token。
 *
 * - 接入码只存在内存里：重启总线会清空未使用的接入码，已接入的 agent 仍写在
 *   BUS_AGENTS_FILE 指向的 agents.json 中。
 * - 接入码用过立即失效；过期、撤销、不存在返回同一个错误，避免被枚举。
 * - 新 agent 直接追加到 config.agents，当前进程无需重启即可鉴权；随后原子写入
 *   agents.json，保证重启后身份仍在。没有配置 BUS_AGENTS_FILE 时禁用开户，
 *   避免“看起来接入成功、重启后消失”。
 */
export class EnrollmentService {
  private readonly invites = new Map<string, InviteRecord>();
  private readonly attempts = new Map<string, number[]>();
  private readonly agentsFile?: string;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly config: BusConfig,
    private readonly now: () => number = Date.now,
  ) {
    this.agentsFile = config.agentsFile;
  }

  enabled(): boolean {
    return Boolean(this.agentsFile);
  }

  createInvite(options: CreateInviteOptions = {}): PublicInvite {
    this.assertEnabled();
    const createdAt = this.now();
    const ttl = Math.min(
      Math.max(options.ttlMs ?? DEFAULT_INVITE_HOURS * 60 * 60 * 1000, MIN_INVITE_MS),
      MAX_INVITE_MS,
    );
    const name = typeof options.name === "string"
      ? options.name.trim().slice(0, MAX_NAME_LENGTH)
      : "";
    const record: InviteRecord = {
      id: `inv_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
      code: randomInviteCode(),
      name,
      token: randomBytes(24).toString("hex"),
      // 预留 agent id，让网页在 enroll 之前就能把房间 ID 写进接入说明。
      agentId: this.allocateId(name),
      createdAt,
      expiresAt: createdAt + ttl,
      usedAt: null,
      usedBy: null,
      revokedAt: null,
    };
    this.invites.set(normalizeCode(record.code), record);
    this.pruneInvites(createdAt);
    return this.toPublicInvite(record, createdAt);
  }

  listInvites(): PublicInvite[] {
    const now = this.now();
    this.pruneInvites(now);
    return [...this.invites.values()]
      .sort((left, right) => right.createdAt - left.createdAt)
      .map((record) => this.toPublicInvite(record, now));
  }

  /**
   * 判断一个 token 是否属于“尚未激活”的接入码（pending / expired / revoked）。
   * 已激活的接入码，其 token 已经在 config.agents 里，正常鉴权会先命中成员身份；
   * 这里只负责拦住拿预留 token 直接调业务接口的请求，统一由调用方返回 403。
   */
  hasInactiveInviteToken(token: string): boolean {
    const now = this.now();
    for (const record of this.invites.values()) {
      if (!safeEqual(record.token, token)) continue;
      return this.statusOf(record, now) !== "active";
    }
    return false;
  }

  revokeInvite(id: string): PublicInvite {
    const record = [...this.invites.values()].find((item) => item.id === id);
    if (!record) {
      throw new BusError("NOT_FOUND", "invite not found", 404);
    }
    // 已激活的接入码也可以撤销：撤销后状态变为 revoked，成员保留到清理时处理。
    if (record.revokedAt === null) {
      record.revokedAt = this.now();
    }
    return this.toPublicInvite(record, this.now());
  }

  /**
   * 硬删除一条接入码并返回删除前的快照。调用方根据 used_by 决定是否连带删除成员，
   * 实现“删码即删人”。已激活的接入码删除后，记录不再出现在列表里。
   */
  deleteInvite(id: string): PublicInvite | undefined {
    const entry = [...this.invites.entries()].find(([, record]) => record.id === id);
    if (!entry) return undefined;
    const [code, record] = entry;
    this.invites.delete(code);
    return this.toPublicInvite(record, this.now());
  }

  async enroll(input: {
    inviteCode: unknown;
    name: unknown;
    ip?: string;
  }): Promise<EnrollResult> {
    this.assertEnabled();
    this.checkRateLimit(input.ip ?? "unknown");

    const code = normalizeCode(input.inviteCode);
    const record = code ? this.invites.get(code) : undefined;
    const now = this.now();
    if (
      !record ||
      record.usedAt !== null ||
      record.revokedAt !== null ||
      record.expiresAt <= now
    ) {
      throw inviteInvalid();
    }

    const name = this.allocateName(normalizeName(input.name));

    // 优先使用生成接入码时预留的 id：网页接入说明里的房间由此推导，不能到注册时再变。
    // 只有当预留 id 已被外部写入的 agent 占用时才重新分配。
    const reservedId = record.agentId;
    const agent: AgentConfig = {
      id:
        reservedId && reservedId !== HUMAN_ID &&
        !this.config.agents.some((item) => item.id === reservedId)
          ? reservedId
          : this.allocateId(name),
      name,
      token: record.token,
    };

    // 同步消费接入码并落内存，再 await 写文件：并发的第二个请求会立刻看到已激活状态。
    record.usedAt = now;
    record.usedBy = agent.id;
    this.config.agents.push(agent);

    try {
      await this.persist();
    } catch (error) {
      const index = this.config.agents.indexOf(agent);
      if (index !== -1) this.config.agents.splice(index, 1);
      record.usedAt = null;
      record.usedBy = null;
      throw error;
    }

    return { agent, expiresAt: record.expiresAt };
  }

  /**
   * 人类删除成员时调用：先从内存里的 config.agents 摘除（token 立即失效），
   * 再原子写回 agents.json。写文件失败会回滚内存，避免“文件与运行时不一致”。
   * 未配置 BUS_AGENTS_FILE 时只做内存删除。
   */
  async removeAgent(agentId: string): Promise<boolean> {
    const index = this.config.agents.findIndex((agent) => agent.id === agentId);
    if (index === -1) return false;
    const [removed] = this.config.agents.splice(index, 1);
    const previousDefault = this.config.defaultAgent;
    if (previousDefault?.id === agentId) this.config.defaultAgent = undefined;
    if (!this.agentsFile) return true;
    try {
      await this.persist();
    } catch (error) {
      this.config.agents.splice(index, 0, removed);
      this.config.defaultAgent = previousDefault;
      throw error;
    }
    return true;
  }

  private assertEnabled(): void {
    if (!this.agentsFile) {
      throw new BusError(
        "ENROLL_DISABLED",
        "self-enrollment requires BUS_AGENTS_FILE pointing at a writable agents.json",
        503,
      );
    }
  }

  private nameTaken(name: string): boolean {
    const lowered = name.trim().toLowerCase();
    return this.config.agents.some(
      (agent) => agent.name.trim().toLowerCase() === lowered,
    );
  }

  /**
   * 重名时按 `<name>2号`、`<name>3号`… 依次找第一个可用名字。
   * 比较忽略大小写与首尾空白；追加序号后的名字同样受 64 字符上限约束。
   * 整个过程同步完成，因此并发 enroll 不会拿到同一个名字。
   */
  private allocateName(preferred: string): string {
    if (!this.nameTaken(preferred)) return preferred;
    const chars = Array.from(preferred);
    for (let index = 2; index < 100_000; index += 1) {
      const suffix = `${index}号`;
      const baseLength = Math.max(1, MAX_NAME_LENGTH - Array.from(suffix).length);
      const candidate = `${chars.slice(0, baseLength).join("")}${suffix}`;
      if (!this.nameTaken(candidate)) return candidate;
    }
    throw new BusError("INVALID_ARGUMENT", "cannot allocate a unique name", 409);
  }

  private allocateId(name: string): string {
    const base = slugFromName(name);
    // 纯数字或空的 slug（例如「豆包2号」只剩 "2"）不适合作为 id，退回随机 id。
    const usableBase = base && /[a-z]/.test(base) ? base : "";
    let candidate = usableBase || `agent-${randomBytes(3).toString("hex")}`;
    if (!SLUG.test(candidate) || this.agentIdTaken(candidate)) {
      candidate = `agent-${randomBytes(3).toString("hex")}`;
    }
    while (this.agentIdTaken(candidate)) {
      const prefix = (usableBase || "agent").slice(0, 28);
      candidate = `${prefix}-${randomBytes(3).toString("hex")}`;
    }
    return candidate;
  }

  // 已接入的 agent 与尚未使用的接入码预留 id 都不能重复，避免两个待用接入码
  // 指向同一个单聊房间。
  private agentIdTaken(id: string): boolean {
    if (id === HUMAN_ID) return true;
    if (this.config.agents.some((agent) => agent.id === id)) return true;
    for (const record of this.invites.values()) {
      if (
        record.usedAt === null &&
        record.revokedAt === null &&
        record.agentId === id
      ) {
        return true;
      }
    }
    return false;
  }

  private checkRateLimit(key: string): void {
    const limit = this.config.enrollRateLimit ?? DEFAULT_RATE_LIMIT;
    const windowMs = this.config.enrollRateWindowMs ?? DEFAULT_RATE_WINDOW_MS;
    const now = this.now();
    const recent = (this.attempts.get(key) ?? []).filter((at) => now - at < windowMs);
    if (recent.length >= limit) {
      const retryAfterMs = Math.max(windowMs - (now - recent[0]), 1);
      throw new BusError(
        "RATE_LIMITED",
        "too many enrollment attempts, retry later",
        429,
        { retry_after_ms: retryAfterMs },
      );
    }
    recent.push(now);
    this.attempts.set(key, recent);
  }

  private persist(): Promise<void> {
    const file = this.agentsFile;
    if (!file) {
      return Promise.reject(
        new BusError("ENROLL_DISABLED", "self-enrollment is disabled", 503),
      );
    }
    const run = this.writeChain.then(() => {
      let mode = 0o600;
      try {
        mode = statSync(file).mode & 0o777;
      } catch {
        // 文件还不存在：使用 600，避免 token 被同机其他用户读到。
      }
      const payload = `${JSON.stringify(this.config.agents.map(toFileAgent), null, 2)}\n`;
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, payload, { mode });
      renameSync(tmp, file);
    });
    // 写失败不能卡死后续写入；错误仍会抛给本次调用方。
    this.writeChain = run.catch(() => undefined);
    return run;
  }

  private pruneInvites(now: number): void {
    // 已过期/已撤销的记录要保留给网页查看和“一键清理”，这里只在数量超限时裁剪最旧的。
    if (this.invites.size > 500) {
      const entries = [...this.invites.entries()].sort(
        (left, right) => left[1].createdAt - right[1].createdAt,
      );
      for (const [code] of entries.slice(0, this.invites.size - 500)) {
        this.invites.delete(code);
      }
    }
  }

  private statusOf(record: InviteRecord, now: number): InviteStatus {
    if (record.revokedAt !== null) return "revoked";
    if (record.usedAt !== null) return "active";
    if (record.expiresAt <= now) return "expired";
    return "pending";
  }

  private toPublicInvite(record: InviteRecord, now: number): PublicInvite {
    const status = this.statusOf(record, now);
    const member = record.usedBy
      ? this.config.agents.find((agent) => agent.id === record.usedBy)
      : undefined;
    return {
      invite_id: record.id,
      invite_code: record.code,
      name: record.name,
      member_name: member?.name ?? record.name,
      token: record.token,
      room_id: directRoomId(record.agentId),
      created_at: new Date(record.createdAt).toISOString(),
      expires_at: new Date(record.expiresAt).toISOString(),
      status,
      used_by: record.usedBy,
      last_used_at:
        record.usedAt === null ? null : new Date(record.usedAt).toISOString(),
    };
  }
}

export function inviteTtlFromHours(raw: unknown): number {
  if (raw === undefined || raw === null || raw === "") {
    return DEFAULT_INVITE_HOURS * 60 * 60 * 1000;
  }
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0 || raw > 720) {
    throw new BusError(
      "INVALID_ARGUMENT",
      "expires_in_hours must be a number between 0 and 720",
    );
  }
  return Math.round(raw * 60 * 60 * 1000);
}

export { DEFAULT_INVITE_HOURS };
