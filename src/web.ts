import { existsSync, readFileSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { isAuthorizedWeb, safeEqual, sessionToken } from "./auth.js";
import type { AttachmentService } from "./attachments.js";
import type { CloudAssistService } from "./cloudassist.js";
import { validateSlug } from "./config.js";
import { EnrollmentService, inviteTtlFromHours } from "./enroll.js";
import type { PublicInvite } from "./enroll.js";
import { BusError, isBusError } from "./errors.js";
import type { FileService } from "./files.js";
import { resolveFileStorage } from "./files.js";
import { applySecurityHeaders, readBody, readRawBody, writeJson } from "./http-util.js";
import { log } from "./logger.js";
import { requirePermission } from "./permissions.js";
import type { Capability } from "./permissions.js";
import { HUMAN_AGENT } from "./service.js";
import type { MessageService } from "./service.js";
import { HUMAN_ID, HUMAN_NAME } from "./types.js";
import type { AgentConfig, BoardPostStatus, BusConfig, SendMessageInput } from "./types.js";

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = [resolve(MODULE_DIR, "..", "web"), resolve(MODULE_DIR, "web")].find((path) =>
  existsSync(path),
) ?? resolve(MODULE_DIR, "..", "web");
const MAX_JSON_BYTES = 1024 * 1024;
const SESSION_COOKIE = "bus_session";

type StaticAsset = {
  file: string;
  type: string;
  cache: string;
};

const STATIC_ASSETS: Record<string, StaticAsset> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8", cache: "no-cache" },
  "/index.html": { file: "index.html", type: "text/html; charset=utf-8", cache: "no-cache" },
  "/manifest.webmanifest": {
    file: "manifest.webmanifest",
    type: "application/manifest+json; charset=utf-8",
    cache: "no-cache",
  },
  "/sw.js": { file: "sw.js", type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/ui/app.js": { file: "app.js", type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/ui/style.css": { file: "style.css", type: "text/css; charset=utf-8", cache: "no-cache" },
  "/ui/icon-192.png": { file: "icon-192.png", type: "image/png", cache: "public, max-age=86400" },
  "/ui/icon-512.png": { file: "icon-512.png", type: "image/png", cache: "public, max-age=86400" },
  "/ui/icon-maskable-512.png": {
    file: "icon-maskable-512.png",
    type: "image/png",
    cache: "public, max-age=86400",
  },
  "/ui/apple-touch-icon.png": {
    file: "apple-touch-icon.png",
    type: "image/png",
    cache: "public, max-age=86400",
  },
};

const gzipCache = new Map<string, Buffer>();

const JOIN_TEMPLATE_CANDIDATES = [
  resolve(MODULE_DIR, "..", "web", "join.sh"),
  resolve(MODULE_DIR, "web", "join.sh"),
  resolve(process.cwd(), "web", "join.sh"),
];
const AGENTS_DOC_CANDIDATES = [
  resolve(MODULE_DIR, "..", "AGENTS.md"),
  resolve(MODULE_DIR, "AGENTS.md"),
  resolve(process.cwd(), "AGENTS.md"),
];

function readFirstExisting(candidates: string[]): string | undefined {
  for (const candidate of candidates) {
    try {
      return readFileSync(candidate, "utf8");
    } catch {
      // 继续尝试下一个位置：dist 与源码目录结构不同。
    }
  }
  return undefined;
}

function defaultHost(config: BusConfig): string {
  const host = config.host === "0.0.0.0" || config.host === "::" ? "127.0.0.1" : config.host;
  return `${host}:${config.port}`;
}

/**
 * 对外地址：优先 BUS_PUBLIC_BASE_URL；否则用请求的 Host 头。
 * Host 只影响返回给请求者自己的配置内容，仍做白名单校验，避免把奇怪字符写进脚本。
 */
function requestOrigin(req: IncomingMessage, config: BusConfig, secure: boolean): string {
  if (config.publicBaseUrl) return config.publicBaseUrl.replace(/\/+$/, "");
  const raw = req.headers.host;
  const host =
    typeof raw === "string" && /^[A-Za-z0-9.\-:[\]]+$/.test(raw) ? raw : defaultHost(config);
  return `${secure ? "https" : "http"}://${host}`;
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function joinCommand(origin: string, invite: PublicInvite): string {
  const name = invite.name || "your-agent";
  return `curl -fsSL ${origin}/join.sh | sh -s -- --invite ${shellQuote(invite.invite_code)} --name ${shellQuote(name)}`;
}

function invitePayload(origin: string, invite: PublicInvite): Record<string, unknown> {
  return { ...invite, join_command: joinCommand(origin, invite) };
}

/**
 * 给任意 AI 的直接粘贴文本：只给 MCP 接入方式——一次性激活命令 + mcpServers 配置。
 * token 在生成接入码时就已经固定，网页直接填入；access_key 和房间同样来自当前服务配置与网页当前房间。
 */
function buildAiHandoff(
  origin: string,
  invite: PublicInvite,
  accessKey?: string,
  roomId?: string,
): string {
  const mcpUrl = `${origin}/mcp`;
  const token = invite.token;
  const name = invite.name || "your-agent";
  const roomLine = roomId
    ? `【房间】${roomId}（注册后自动建好的 human↔你的单聊，已在其中）`
    : "【房间】未指定（激活后以返回值里的 room_id 为准）";
  const accessLine = accessKey
    ? `access-key：${accessKey}`
    : "access-key：无（no-auth 模式，不用带）";
  const headers = accessKey
    ? `{"Authorization":"Bearer ${token}","X-Bus-Access-Key":"${accessKey}"}`
    : `{"Authorization":"Bearer ${token}"}`;
  const mcpConfig = `{"mcpServers":{"agent-bus":{"type":"http","url":"${mcpUrl}","headers":${headers}}}}`;
  const activate = `curl -fsSL ${origin}/join.sh | sh -s -- --invite ${shellQuote(invite.invite_code)} --name ${shellQuote(name)}`;
  return [
    `这是 MCP 服务器（Model Context Protocol，Streamable HTTP，POST ${mcpUrl}）。`,
    `【总线】${origin}`,
    `【token】${token}（属于你，不要外传）`,
    accessLine,
    roomLine,
    `【先激活，只跑一次】${activate}`,
    "把这段合并进客户端的 mcpServers，然后重启客户端：",
    mcpConfig,
    "只支持 MCP 接入；客户端不能添加自定义 MCP 服务器时，当前环境无法接入。",
    "按需接入：会话开始时调用一次 read_messages 拉取离线消息，有需要处理的再回复；不要求常驻，不要求实时响应，也不要自己设定时器轮询。",
  ].join("\n");
}

function serveText(
  req: IncomingMessage,
  res: ServerResponse,
  content: string,
  type: string,
): void {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { allow: "GET, HEAD" });
    res.end();
    return;
  }
  res.writeHead(200, {
    "content-type": type,
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(content),
  });
  res.end(req.method === "HEAD" ? undefined : content);
}


function writeApiError(res: ServerResponse, error: unknown): void {
  if (isBusError(error)) {
    const message = error.code === "UNAUTHORIZED" ? "unauthorized" : error.message;
    const body: Record<string, unknown> = { code: error.code, message };
    if (error.details !== undefined) body.details = error.details;
    writeJson(res, error.httpStatus, { error: body });
    return;
  }
  log("error", "web_request_failed", {
    message: error instanceof Error ? error.message : "unknown error",
  });
  writeJson(res, 500, { error: { code: "INTERNAL", message: "internal server error" } });
}

function sessionCookie(config: BusConfig, secret: Buffer, secure: boolean): string {
  const value = encodeURIComponent(sessionToken(config.accessKey ?? "", secret));
  const securePart = secure ? "; Secure" : "";
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400${securePart}`;
}

function checkWebAccess(
  req: IncomingMessage,
  res: ServerResponse,
  config: BusConfig,
  secret: Buffer,
  secureCookies: boolean,
): boolean {
  const result = isAuthorizedWeb(config, req.headers, secret);
  if (!result.ok) {
    writeJson(res, 401, { error: { code: "UNAUTHORIZED", message: "unauthorized" } });
    return false;
  }
  if (result.viaHeader && config.authMode === "password") {
    res.setHeader("set-cookie", sessionCookie(config, secret, secureCookies));
  }
  return true;
}

// /api/* 默认是网页（human 身份）；如果显式带了 Bearer token，则按该 agent 的身份做同样的房间校验，
// 避免 agent 通过 /api 绕过 /mcp 的成员隔离。尚未激活的接入码 token 直接 403。
function resolveApiIdentity(
  req: IncomingMessage,
  config: BusConfig,
  enrollment: EnrollmentService,
): AgentConfig {
  const raw = req.headers.authorization;
  const header = Array.isArray(raw) ? raw[0] : raw;
  if (!header) return HUMAN_AGENT;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1]?.trim();
  if (!token) {
    throw new BusError("UNAUTHORIZED", "unauthorized", 401);
  }
  for (const agent of config.agents) {
    if (safeEqual(token, agent.token)) return agent;
  }
  if (enrollment.hasInactiveInviteToken(token)) {
    throw new BusError("FORBIDDEN", "invite is not active", 403);
  }
  throw new BusError("UNAUTHORIZED", "unauthorized", 401);
}

/**
 * “删码即删人”：接入码绑定成员时，连同成员身份、房间关系和 token 一起删除。
 * 成员已经被单独删过时只清理 token，不重复报错。
 */
async function deleteMemberForInvite(
  service: MessageService,
  enrollment: EnrollmentService,
  agentId: string | null,
): Promise<boolean> {
  if (!agentId) return false;
  const exists = service.listContacts().some((contact) => contact.id === agentId);
  if (exists) service.assertDeletableMember(agentId);
  await enrollment.removeAgent(agentId);
  if (!exists) return false;
  service.deleteMember(agentId);
  return true;
}

function sendStatic(req: IncomingMessage, res: ServerResponse, pathname: string): boolean {
  const asset = STATIC_ASSETS[pathname];
  if (!asset) return false;
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { allow: "GET, HEAD" });
    res.end();
    return true;
  }

  let content: Buffer;
  try {
    content = readFileSync(join(WEB_ROOT, asset.file));
  } catch {
    log("error", "static_asset_missing", { path: pathname });
    writeJson(res, 500, { error: { code: "INTERNAL", message: "page asset missing" } });
    return true;
  }

  const acceptsGzip =
    !asset.type.startsWith("image/") &&
    /\bgzip\b/.test(req.headers["accept-encoding"] ?? "");
  let body = content;
  const headers: Record<string, string | number> = {
    "content-type": asset.type,
    "cache-control": asset.cache,
    vary: "Accept-Encoding",
  };
  if (acceptsGzip) {
    const cached = gzipCache.get(pathname);
    body = cached ?? gzipSync(content);
    if (!cached) gzipCache.set(pathname, body);
    headers["content-encoding"] = "gzip";
  }
  headers["content-length"] = body.length;
  res.writeHead(200, headers);
  res.end(req.method === "HEAD" ? undefined : body);
  return true;
}

function parseIntegerParam(
  value: string | null,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new BusError(
      "INVALID_ARGUMENT",
      `${name} must be an integer between ${min} and ${max}`,
    );
  }
  return parsed;
}

function asOptionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new BusError("INVALID_ARGUMENT", `${field} must be a string`);
  }
  return value;
}

function decodeHeader(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  try {
    return decodeURIComponent(trimmed);
  } catch {
    return trimmed;
  }
}

function decodeRoomId(raw: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    throw new BusError("INVALID_ARGUMENT", "invalid room id");
  }
  return validateSlug(decoded, "room_id");
}

async function handleUpload(
  req: IncomingMessage,
  res: ServerResponse,
  config: BusConfig,
  attachments: AttachmentService | undefined,
  roomId: string,
): Promise<void> {
  if (!attachments) {
    throw new BusError("INVALID_ARGUMENT", "attachments are not enabled on this server", 503);
  }
  const mime = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(mime)) {
    throw new BusError(
      "UNSUPPORTED_MEDIA_TYPE",
      "only png, jpeg, webp and gif images are accepted",
      415,
    );
  }
  const rawName = req.headers["x-filename"];
  const encodedName =
    (Array.isArray(rawName) ? rawName[0] : rawName)?.trim() || "";
  let filename = encodedName;
  if (encodedName) {
    try {
      filename = decodeURIComponent(encodedName);
    } catch {
      filename = encodedName;
    }
  }
  if (!filename) filename = `upload-${Date.now()}.${mime.split("/")[1]}`;
  const buffer = await readRawBody(req, config.attachmentMaxBytes);
  const row = await attachments.ingestBuffer(buffer, {
    roomId,
    filename,
    declaredMime: mime,
  });
  writeJson(res, 201, { attachment: attachments.toRef(row) });
}

async function handleStream(
  req: IncomingMessage,
  res: ServerResponse,
  service: MessageService,
  config: BusConfig,
  roomId: string,
  url: URL,
  identity: AgentConfig,
): Promise<void> {
  const topicId = url.searchParams.get("topic_id") ?? config.defaultTopic;
  const afterSeq = parseIntegerParam(url.searchParams.get("after_seq"), "after_seq", 0, 0, Number.MAX_SAFE_INTEGER);

  // 先验证 room/topic 与调用者身份，避免已经发出 200 再报参数错误。
  service.getLatestId(identity, { room_id: roomId, topic_id: topicId });

  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  res.flushHeaders();
  res.write("retry: 3000\n\n");
  res.write(`event: state\ndata: ${JSON.stringify(service.getTopicState(roomId, topicId))}\n\n`);

  let cursor = afterSeq;
  let closed = false;
  req.on("close", () => {
    closed = true;
  });

  try {
    while (!closed && !res.writableEnded) {
      const page = await service.readMessages(identity, {
        room_id: roomId,
        topic_id: topicId,
        after_seq: cursor,
        limit: 100,
        wait_seconds: 10,
      });
      if (closed || res.writableEnded) break;
      if (page.messages.length === 0) {
        res.write(`: ping ${Date.now()}\n\n`);
        continue;
      }
      for (const message of page.messages) {
        if (closed || res.writableEnded) break;
        res.write(`id: ${message.seq}\nevent: message\ndata: ${JSON.stringify(message)}\n\n`);
        cursor = message.seq;
      }
      if (!closed && !res.writableEnded) {
        res.write(`event: state\ndata: ${JSON.stringify(page.topic_state)}\n\n`);
      }
    }
  } catch (error) {
    if (!closed) {
      log("warn", "sse_failed", {
        message: error instanceof Error ? error.message : "unknown error",
      });
    }
  } finally {
    if (!res.writableEnded) res.end();
  }
}

async function handleApi(
  req: IncomingMessage,
  res: ServerResponse,
  config: BusConfig,
  service: MessageService,
  attachments: AttachmentService | undefined,
  enrollment: EnrollmentService,
  secret: Buffer,
  secureCookies: boolean,
  url: URL,
  files: FileService,
  cloudAssist?: CloudAssistService,
): Promise<boolean> {
  const { pathname, searchParams } = url;
  const origin = requestOrigin(req, config, secureCookies);
  const fileStorage = resolveFileStorage(config);

  // 自助开户是公开接口：外部智能体没有口令/会话，只凭接入码。
  // 未使用的接入码不落库，重启总线即失效；已接入的 agent 会写进 agents.json。
  if (pathname === "/api/enroll") {
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST" });
      res.end();
      return true;
    }
    const body = (await readBody(req, Math.min(config.maxBodyBytes, MAX_JSON_BYTES))) as
      | Record<string, unknown>
      | null;
    if (!body || typeof body !== "object") {
      throw new BusError("INVALID_ARGUMENT", "body must be a JSON object");
    }
    const ip = req.socket.remoteAddress ?? "unknown";
    const result = await enrollment.enroll({
      inviteCode: body.invite_code,
      name: body.name,
      ip,
    });
    // 立即进通讯录，人类才能在网页里把新成员拉进房间。
    service.touchAgent(result.agent);
    // 注册成功即建立 human↔该成员的单聊，网页刷新会话列表就能看到并直接开聊；
    // 只建这一个单聊，不自动加入任何群，保持房间隔离。
    const directRoom = service.ensureDirectRoom(result.agent);
    writeJson(res, 201, {
      agent_id: result.agent.id,
      name: result.agent.name,
      token: result.agent.token,
      room_id: directRoom.room_id,
      mcp_url: `${origin}/mcp`,
      ...(config.authMode === "password" && config.accessKey
        ? { access_key: config.accessKey }
        : {}),
    });
    return true;
  }

  if (pathname === "/api/meta") {
    if (req.method !== "GET") {
      res.writeHead(405, { allow: "GET" });
      res.end();
      return true;
    }
    if (config.authMode === "password" && req.headers["x-bus-access-key"]) {
      const result = isAuthorizedWeb(config, req.headers, secret);
      if (result.ok && result.viaHeader) {
        res.setHeader("set-cookie", sessionCookie(config, secret, secureCookies));
      }
    }
    writeJson(res, 200, {
      auth_mode: config.authMode,
      default_topic: config.defaultTopic,
      human: { id: HUMAN_ID, name: HUMAN_NAME },
      limits: {
        max_messages_per_turn: config.burstLimit,
        burst_cooldown_ms: config.burstCooldownMs,
        max_rounds: config.maxRounds,
      },
      attachments: {
        enabled: Boolean(attachments),
        max_bytes: config.attachmentMaxBytes,
        retention_days: config.attachmentRetentionDays,
        keep_original: config.attachmentKeepOriginal,
      },
      enrollment: { enabled: enrollment.enabled() },
      files: {
        enabled: true,
        root_configured: Boolean(fileStorage.rootDir),
        max_bytes: fileStorage.maxBytes,
        total_max_bytes: fileStorage.totalMaxBytes,
      },
    });
    return true;
  }

  if (!pathname.startsWith("/api/")) return false;

  if (!checkWebAccess(req, res, config, secret, secureCookies)) return true;

  const identity = resolveApiIdentity(req, config, enrollment);
  if (identity.id === HUMAN_ID) {
    service.touchHuman();
  } else {
    service.touchAgent(identity);
  }

  // 只给持有 Bearer token 的成员：返回它自己可见、未删除的会话。
  // 桥启动时据此发现“我被拉进了哪些房间”，不需要人工抄 room_id。
  if (pathname === "/api/me/rooms") {
    if (req.method !== "GET") {
      res.writeHead(405, { allow: "GET" });
      res.end();
      return true;
    }
    if (!req.headers.authorization) {
      throw new BusError("UNAUTHORIZED", "unauthorized", 401);
    }
    requirePermission(identity, "room.read");
    const archivedParam = (searchParams.get("archived") ?? "").toLowerCase();
    const archived = archivedParam === "1" || archivedParam === "true" || archivedParam === "yes";
    writeJson(res, 200, { rooms: service.listRooms(identity, { archived }) });
    return true;
  }

  if (pathname === "/api/push-stats") {
    requirePermission(identity, "ops.stats");
    if (req.method !== "GET") {
      res.writeHead(405, { allow: "GET" });
      res.end();
      return true;
    }
    writeJson(res, 200, { agents: service.pushStats() });
    return true;
  }

  // ------------------------------------------------------------ 服务器助理面板（仅 human）

  if (pathname === "/api/ops/run") {
    requirePermission(identity, "ops.run");
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST" });
      res.end();
      return true;
    }
    if (!cloudAssist) {
      throw new BusError("INTERNAL", "ops runner is not configured", 503);
    }
    const body = (await readBody(req, Math.min(config.maxBodyBytes, MAX_JSON_BYTES))) as
      | Record<string, unknown>
      | null;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new BusError("INVALID_ARGUMENT", "body must be a JSON object");
    }
    // 只接受 { "id": "..." }；命令内容永远来自后端预设，不能由前端注入。
    const keys = Object.keys(body);
    if (keys.length !== 1 || keys[0] !== "id") {
      throw new BusError("INVALID_ARGUMENT", "body must contain only id");
    }
    const run = cloudAssist.start(identity, body.id);
    writeJson(res, 202, { run });
    return true;
  }

  // 自由命令：主人在网页输入任意 shell 命令，原样交给云助手以 root 执行。
  // 权限检查与预设命令共用 ops.run（仅 human），不做白名单或前缀过滤。
  if (pathname === "/api/ops/command") {
    requirePermission(identity, "ops.run");
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST" });
      res.end();
      return true;
    }
    if (!cloudAssist) {
      throw new BusError("INTERNAL", "ops runner is not configured", 503);
    }
    const body = (await readBody(req, Math.min(config.maxBodyBytes, MAX_JSON_BYTES))) as
      | Record<string, unknown>
      | null;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new BusError("INVALID_ARGUMENT", "body must be a JSON object");
    }
    const keys = Object.keys(body);
    if (keys.length !== 1 || keys[0] !== "command") {
      throw new BusError("INVALID_ARGUMENT", "body must contain only command");
    }
    const run = cloudAssist.startFree(identity, body.command);
    writeJson(res, 202, { run });
    return true;
  }

  // 审计回看：预设命令与自由命令的统一记录，按时间倒序。
  if (pathname === "/api/ops/runs") {
    requirePermission(identity, "ops.read");
    if (req.method !== "GET") {
      res.writeHead(405, { allow: "GET" });
      res.end();
      return true;
    }
    if (!cloudAssist) {
      throw new BusError("INTERNAL", "ops runner is not configured", 503);
    }
    const requested = Number(searchParams.get("limit") ?? "50");
    const limit = Number.isFinite(requested) ? requested : 50;
    // 本地审计 + 云端控制台历史合并；云端读取失败只降级为本地，并附一行提示。
    const { runs, notice } = await cloudAssist.listMerged(limit);
    writeJson(res, 200, { runs, notice });
    return true;
  }

  // 对账：按 invoke_id 向云助手即时查询一次真实状态并回写。
  // 用于服务端已停止等待（timeout/error）或前端轮询无进展时的最后兜底。
  const opsRunRefreshMatch = /^\/api\/ops\/runs\/([^/]+)\/refresh$/.exec(pathname);
  if (opsRunRefreshMatch) {
    requirePermission(identity, "ops.run");
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST" });
      res.end();
      return true;
    }
    if (!cloudAssist) {
      throw new BusError("INTERNAL", "ops runner is not configured", 503);
    }
    const run = await cloudAssist.refresh(decodeURIComponent(opsRunRefreshMatch[1]));
    if (!run) {
      throw new BusError("NOT_FOUND", "ops run not found", 404);
    }
    writeJson(res, 200, { run });
    return true;
  }

  const opsRunMatch = /^\/api\/ops\/runs\/([^/]+)$/.exec(pathname);
  if (opsRunMatch) {
    requirePermission(identity, "ops.read");
    if (req.method !== "GET") {
      res.writeHead(405, { allow: "GET" });
      res.end();
      return true;
    }
    if (!cloudAssist) {
      throw new BusError("INTERNAL", "ops runner is not configured", 503);
    }
    const runId = decodeURIComponent(opsRunMatch[1]);
    // 云端独有记录：首次打开按需拉取输出并写入本地缓存，之后直接读缓存。
    const run = cloudAssist.isCloudRunId(runId)
      ? await cloudAssist.getCloudRun(runId)
      : cloudAssist.get(runId);
    if (!run) {
      throw new BusError("NOT_FOUND", "ops run not found", 404);
    }
    writeJson(res, 200, { run });
    return true;
  }

  // ------------------------------------------------------------ 服务器文件板块

  if (pathname === "/api/files" || pathname === "/api/files/list") {
    requirePermission(identity, "file.read");
    if (req.method !== "GET") {
      res.writeHead(405, { allow: "GET" });
      res.end();
      return true;
    }
    const project = searchParams.get("project") ?? "";
    if (!project) {
      throw new BusError("INVALID_ARGUMENT", "project is required");
    }
    writeJson(res, 200, {
      ...files.list(project, searchParams.get("path") ?? undefined),
      usage: files.usage(),
    });
    return true;
  }

  if (pathname === "/api/files/usage") {
    requirePermission(identity, "file.read");
    if (req.method !== "GET") {
      res.writeHead(405, { allow: "GET" });
      res.end();
      return true;
    }
    writeJson(res, 200, { usage: files.usage() });
    return true;
  }

  if (pathname === "/api/files/upload") {
    requirePermission(identity, "file.upload");
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST" });
      res.end();
      return true;
    }
    const project = decodeHeader(req.headers["x-project"]) ?? "";
    const path = decodeHeader(req.headers["x-path"]) || undefined;
    const filename = decodeHeader(req.headers["x-filename"]) ?? "";
    if (!project || !filename) {
      throw new BusError("INVALID_ARGUMENT", "x-project and x-filename headers are required");
    }
    let data: Buffer;
    try {
      data = await readRawBody(req, fileStorage.maxBytes);
    } catch (error) {
      if (isBusError(error) && error.code === "ATTACHMENT_TOO_LARGE") {
        const limit = Math.round(fileStorage.maxBytes / (1024 * 1024));
        throw new BusError(
          "FILE_TOO_LARGE",
          `超过 ${limit}M 上限，请先压缩或换种方式传`,
          413,
          { max_bytes: fileStorage.maxBytes },
        );
      }
      throw error;
    }
    const entry = await files.upload(identity, { project, path, filename, data });
    writeJson(res, 201, { file: entry, usage: files.usage() });
    return true;
  }

  if (pathname === "/api/files/download" || pathname === "/api/files/preview") {
    requirePermission(identity, "file.read");
    if (req.method !== "GET") {
      res.writeHead(405, { allow: "GET" });
      res.end();
      return true;
    }
    const project = searchParams.get("project") ?? "";
    const path = searchParams.get("path") ?? "";
    if (!project || !path) {
      throw new BusError("INVALID_ARGUMENT", "project and path are required");
    }
    const file = files.readFile(project, path);
    if (pathname === "/api/files/download") {
      res.writeHead(200, {
        "content-type": file.mime,
        "content-length": file.data.length,
        "cache-control": "no-store",
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      });
      res.end(file.data);
      return true;
    }
    if (file.kind === "text") {
      writeJson(res, 200, {
        file: {
          name: file.name,
          path: file.path,
          size: file.size,
          mime: file.mime,
          kind: file.kind,
          modified_at: file.modified_at,
          uploader: file.uploader,
        },
        content: file.data.toString("utf8"),
      });
      return true;
    }
    if (file.kind === "image" || file.kind === "pdf") {
      res.writeHead(200, {
        "content-type": file.mime,
        "content-length": file.data.length,
        "cache-control": "no-store",
        "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      });
      res.end(file.data);
      return true;
    }
    throw new BusError("UNSUPPORTED_MEDIA_TYPE", "该文件只支持下载，不能在线预览", 415);
  }

  if (pathname === "/api/files/content") {
    requirePermission(identity, "file.upload");
    if (req.method !== "PUT" && req.method !== "POST") {
      res.writeHead(405, { allow: "PUT, POST" });
      res.end();
      return true;
    }
    const body = (await readBody(req, Math.min(config.maxBodyBytes, MAX_JSON_BYTES))) as
      | Record<string, unknown>
      | null;
    if (!body || typeof body !== "object") {
      throw new BusError("INVALID_ARGUMENT", "body must be a JSON object");
    }
    const entry = files.saveText(
      identity,
      String(body.project ?? ""),
      String(body.path ?? ""),
      typeof body.content === "string" ? body.content : "",
    );
    writeJson(res, 200, { file: entry, usage: files.usage() });
    return true;
  }

  if (pathname === "/api/files/dirs" || pathname === "/api/files/mkdir") {
    requirePermission(identity, "file.manage");
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST" });
      res.end();
      return true;
    }
    const body = (await readBody(req, Math.min(config.maxBodyBytes, MAX_JSON_BYTES))) as
      | Record<string, unknown>
      | null;
    if (!body || typeof body !== "object") {
      throw new BusError("INVALID_ARGUMENT", "body must be a JSON object");
    }
    const entry = files.mkdir(
      identity,
      String(body.project ?? ""),
      String(body.path ?? ""),
      String(body.name ?? ""),
    );
    writeJson(res, 201, { entry });
    return true;
  }

  if (pathname === "/api/files/rename") {
    requirePermission(identity, "file.manage");
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST" });
      res.end();
      return true;
    }
    const body = (await readBody(req, Math.min(config.maxBodyBytes, MAX_JSON_BYTES))) as
      | Record<string, unknown>
      | null;
    if (!body || typeof body !== "object") {
      throw new BusError("INVALID_ARGUMENT", "body must be a JSON object");
    }
    const entry = files.renameDir(
      identity,
      String(body.project ?? ""),
      String(body.path ?? ""),
      String(body.name ?? ""),
    );
    writeJson(res, 200, { entry });
    return true;
  }

  if (pathname === "/api/files/delete") {
    requirePermission(identity, "file.manage");
    if (req.method !== "POST" && req.method !== "DELETE") {
      res.writeHead(405, { allow: "POST, DELETE" });
      res.end();
      return true;
    }
    let project = "";
    let path = "";
    if (req.method === "DELETE") {
      project = searchParams.get("project") ?? "";
      path = searchParams.get("path") ?? "";
    } else {
      const body = (await readBody(req, Math.min(config.maxBodyBytes, MAX_JSON_BYTES))) as
        | Record<string, unknown>
        | null;
      if (!body || typeof body !== "object") {
        throw new BusError("INVALID_ARGUMENT", "body must be a JSON object");
      }
      project = String(body.project ?? "");
      path = String(body.path ?? "");
    }
    const result = files.remove(identity, project, path);
    writeJson(res, 200, { ...result, usage: files.usage() });
    return true;
  }

  if (pathname === "/api/invites/cleanup") {
    requirePermission(identity, "invite.cleanup");
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST" });
      res.end();
      return true;
    }
    // 一键清理已过期、已撤销的接入码；绑定了成员的按“删码即删人”处理。
    const targets = enrollment
      .listInvites()
      .filter((invite) => invite.status === "expired" || invite.status === "revoked");
    const removedMembers: string[] = [];
    let cleaned = 0;
    for (const invite of targets) {
      if (await deleteMemberForInvite(service, enrollment, invite.used_by)) {
        removedMembers.push(invite.used_by!);
      }
      if (enrollment.deleteInvite(invite.invite_id)) cleaned += 1;
    }
    writeJson(res, 200, { cleaned, removed_members: removedMembers });
    return true;
  }

  if (pathname === "/api/invites") {
    requirePermission(identity, req.method === "POST" ? "invite.create" : "invite.list");
    if (req.method === "GET") {
      writeJson(res, 200, {
        invites: enrollment.listInvites().map((invite) => invitePayload(origin, invite)),
      });
      return true;
    }
    if (req.method === "POST") {
      const body = (await readBody(req, Math.min(config.maxBodyBytes, MAX_JSON_BYTES))) as
        | Record<string, unknown>
        | null;
      if (!body || typeof body !== "object") {
        throw new BusError("INVALID_ARGUMENT", "body must be a JSON object");
      }
      const invite = enrollment.createInvite({
        ttlMs: inviteTtlFromHours(body.expires_in_hours),
        name: asOptionalString(body.name, "name"),
      });
      const roomId = asOptionalString(body.room_id, "room_id");
      if (roomId) validateSlug(roomId, "room_id");
      const accessKey = config.authMode === "password" ? config.accessKey : undefined;
      // 没有显式指定房间时，默认填注册后自动建立的单聊：它的 agent id 已在
      // 生成接入码时预留，所以 room_id 在 enroll 前后保持一致，命令可直接跑。
      const handoffRoomId = roomId ?? invite.room_id;
      writeJson(res, 201, {
        invite: {
          ...invitePayload(origin, invite),
          mcp_url: `${origin}/mcp`,
          ...(accessKey ? { access_key: accessKey } : {}),
          ai_handoff: buildAiHandoff(origin, invite, accessKey, handoffRoomId),
        },
      });
      return true;
    }
    res.writeHead(405, { allow: "GET, POST" });
    res.end();
    return true;
  }

  const inviteRevokeMatch = /^\/api\/invites\/([^/]+)\/revoke$/.exec(pathname);
  if (inviteRevokeMatch) {
    requirePermission(identity, "invite.revoke");
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST" });
      res.end();
      return true;
    }
    const invite = enrollment.revokeInvite(decodeURIComponent(inviteRevokeMatch[1]));
    writeJson(res, 200, { invite: invitePayload(origin, invite) });
    return true;
  }

  const inviteMatch = /^\/api\/invites\/([^/]+)$/.exec(pathname);
  if (inviteMatch) {
    requirePermission(identity, "invite.delete");
    if (req.method !== "DELETE") {
      res.writeHead(405, { allow: "DELETE" });
      res.end();
      return true;
    }
    const id = decodeURIComponent(inviteMatch[1]);
    const invite = enrollment.listInvites().find((item) => item.invite_id === id);
    if (!invite) {
      throw new BusError("NOT_FOUND", "invite not found", 404);
    }
    // 先删成员再删码：成员删除失败时接入码还在，可以重试，不会出现“码没了人还在”。
    const removedMember = await deleteMemberForInvite(service, enrollment, invite.used_by);
    enrollment.deleteInvite(id);
    writeJson(res, 200, {
      deleted: true,
      invite_id: id,
      removed_member: removedMember ? invite.used_by : null,
    });
    return true;
  }

  if (pathname === "/api/contacts") {
    requirePermission(identity, "member.read");
    if (req.method !== "GET") {
      res.writeHead(405, { allow: "GET" });
      res.end();
      return true;
    }
    writeJson(res, 200, { contacts: service.listContacts() });
    return true;
  }

  const contactMatch = /^\/api\/contacts\/([^/]+)$/.exec(pathname);
  if (contactMatch) {
    const contactCapability: Capability =
      req.method === "DELETE"
        ? "member.delete"
        : req.method === "PATCH"
          ? "member.update"
          : "member.read";
    requirePermission(identity, contactCapability);
    const id = decodeURIComponent(contactMatch[1]);
    if (req.method === "DELETE") {
      // 先校验能否删除，避免为不存在的联系人提前摘掉 token。
      service.assertDeletableMember(id);
      // 再摘除身份（token 立即 401），最后清理房间成员、推送记录与归档状态。
      await enrollment.removeAgent(id);
      const result = service.deleteMember(id);
      writeJson(res, 200, { deleted: true, id: result.id, rooms: result.rooms });
      return true;
    }
    if (req.method !== "PATCH") {
      res.writeHead(405, { allow: "PATCH, DELETE" });
      res.end();
      return true;
    }
    const body = (await readBody(req, Math.min(config.maxBodyBytes, MAX_JSON_BYTES))) as
      | Record<string, unknown>
      | null;
    if (!body || typeof body !== "object") {
      throw new BusError("INVALID_ARGUMENT", "body must be a JSON object");
    }
    writeJson(res, 200, {
      contact: service.updateContact(id, {
        name: asOptionalString(body.name, "name"),
        role: asOptionalString(body.role, "role"),
      }),
    });
    return true;
  }

  // ------------------------------------------------------------ 留言板

  if (pathname === "/api/boards") {
    if (req.method === "GET") {
      requirePermission(identity, "board.read");
      const archivedParam = (searchParams.get("archived") ?? "").toLowerCase();
      const archived = archivedParam === "1" || archivedParam === "true" || archivedParam === "yes";
      writeJson(res, 200, { boards: service.listBoards(archived) });
      return true;
    }
    if (req.method === "POST") {
      requirePermission(identity, "project.create");
      const body = (await readBody(req, Math.min(config.maxBodyBytes, MAX_JSON_BYTES))) as
        | Record<string, unknown>
        | null;
      if (!body || typeof body !== "object") {
        throw new BusError("INVALID_ARGUMENT", "body must be a JSON object");
      }
      const board = service.createBoard(identity, {
        name: asOptionalString(body.name, "name") ?? "",
        description: asOptionalString(body.description, "description"),
      });
      // 一个项目一个文件根目录：建项目时就把目录准备好。
      if (config.fileStorage) files.ensureProject(board.id);
      writeJson(res, 201, { board });
      return true;
    }
    res.writeHead(405, { allow: "GET, POST" });
    res.end();
    return true;
  }

  // 已删除项目清单只给人类，用于回档；普通列表不展示。
  if (pathname === "/api/boards/deleted") {
    requirePermission(identity, "project.restore");
    if (req.method !== "GET") {
      res.writeHead(405, { allow: "GET" });
      res.end();
      return true;
    }
    writeJson(res, 200, { boards: service.listDeletedBoards() });
    return true;
  }

  const boardMetaMatch =
    /^\/api\/boards\/([^/]+)(?:\/(archive|unarchive|delete|restore))?$/.exec(pathname);
  if (boardMetaMatch) {
    const boardId = decodeURIComponent(boardMetaMatch[1]);
    const action = boardMetaMatch[2];
    const boardCapability: Capability =
      action === "restore"
        ? "project.restore"
        : action === "delete" || (action === undefined && req.method === "DELETE")
          ? "project.delete"
          : "project.manage";
    requirePermission(identity, boardCapability);
    if (action === "archive" || action === "unarchive") {
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST" });
        res.end();
        return true;
      }
      writeJson(
        res,
        200,
        {
          board:
            action === "archive"
              ? service.archiveBoard(identity, boardId)
              : service.unarchiveBoard(identity, boardId),
        },
      );
      return true;
    }
    if (action === "delete" || action === "restore") {
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST" });
        res.end();
        return true;
      }
      if (action === "delete") {
        // 项目删除是软删除入口：要求显式二次确认，且只有人类能调用。
        const body = (await readBody(req, Math.min(config.maxBodyBytes, MAX_JSON_BYTES))) as
          | Record<string, unknown>
          | null;
        if (!body || body.confirm !== true) {
          throw new BusError(
            "CONFIRMATION_REQUIRED",
            "project deletion requires confirm=true",
            400,
          );
        }
        const board = service.deleteBoard(identity, boardId);
        if (config.fileStorage) files.markProjectPendingDelete(board.id, HUMAN_ID, board.deleted_at);
        writeJson(res, 200, { board });
        return true;
      }
      const board = service.restoreBoard(identity, boardId);
      if (config.fileStorage) files.restoreProject(board.id);
      writeJson(res, 200, { board });
      return true;
    }
    if (req.method === "DELETE") {
      // REST 风格删除也要求二次确认；没有确认体时不执行。
      const body = (await readBody(req, Math.min(config.maxBodyBytes, MAX_JSON_BYTES))) as
        | Record<string, unknown>
        | null;
      if (!body || body.confirm !== true) {
        throw new BusError(
          "CONFIRMATION_REQUIRED",
          "project deletion requires confirm=true",
          400,
        );
      }
      const board = service.deleteBoard(identity, boardId);
      files.markProjectPendingDelete(board.id, HUMAN_ID, board.deleted_at);
      writeJson(res, 200, { board });
      return true;
    }
    if (req.method !== "PATCH") {
      res.writeHead(405, { allow: "PATCH, POST, DELETE" });
      res.end();
      return true;
    }
    const body = (await readBody(req, Math.min(config.maxBodyBytes, MAX_JSON_BYTES))) as
      | Record<string, unknown>
      | null;
    if (!body || typeof body !== "object") {
      throw new BusError("INVALID_ARGUMENT", "body must be a JSON object");
    }
    writeJson(res, 200, {
      board: service.updateBoard(identity, boardId, {
        name: asOptionalString(body.name, "name"),
        description: asOptionalString(body.description, "description"),
      }),
    });
    return true;
  }

  if (pathname === "/api/board/categories") {
    requirePermission(identity, "project.manage");
    if (req.method === "GET") {
      writeJson(res, 200, { categories: service.listBoardCategories() });
      return true;
    }
    if (req.method === "POST") {
      requirePermission(identity, "project.manage");
      const body = (await readBody(req, Math.min(config.maxBodyBytes, MAX_JSON_BYTES))) as
        | Record<string, unknown>
        | null;
      if (!body || typeof body !== "object") {
        throw new BusError("INVALID_ARGUMENT", "body must be a JSON object");
      }
      writeJson(res, 201, {
        category: service.createBoardCategory(identity, {
          slug: asOptionalString(body.slug, "slug"),
          label: asOptionalString(body.label, "label") ?? "",
        }),
      });
      return true;
    }
    if (req.method === "DELETE") {
      requirePermission(identity, "project.manage");
      // 兼容三种写法：?slug=、JSON body {slug}、以及 /api/board/categories/:slug。
      let slug = searchParams.get("slug") ?? "";
      if (!slug && Number(req.headers["content-length"] ?? 0) > 0) {
        const body = (await readBody(req, Math.min(config.maxBodyBytes, MAX_JSON_BYTES))) as
          | Record<string, unknown>
          | null;
        if (body && typeof body === "object") {
          slug = asOptionalString(body.slug, "slug") ?? "";
        }
      }
      if (!slug) {
        throw new BusError("INVALID_ARGUMENT", "slug is required");
      }
      writeJson(res, 200, service.deleteBoardCategory(identity, slug));
      return true;
    }
    res.writeHead(405, { allow: "GET, POST, DELETE" });
    res.end();
    return true;
  }

  const boardCategoryMatch = /^\/api\/board\/categories\/([^/]+)$/.exec(pathname);
  if (boardCategoryMatch) {
    requirePermission(identity, "project.manage");
    if (req.method !== "DELETE") {
      res.writeHead(405, { allow: "DELETE" });
      res.end();
      return true;
    }
    writeJson(
      res,
      200,
      service.deleteBoardCategory(identity, decodeURIComponent(boardCategoryMatch[1])),
    );
    return true;
  }

  if (pathname === "/api/board") {
    if (req.method === "GET") {
      requirePermission(identity, "board.read");
      const statusRaw = searchParams.get("status") || undefined;
      const limit = parseIntegerParam(searchParams.get("limit"), "limit", 50, 1, 200);
      writeJson(
        res,
        200,
        service.listBoardPosts(identity, {
          board: searchParams.get("board") || undefined,
          category: searchParams.get("category") || undefined,
          status: statusRaw as BoardPostStatus | undefined,
          limit,
          before: searchParams.get("before") || undefined,
        }),
      );
      return true;
    }
    if (req.method === "POST") {
      requirePermission(identity, "board.post");
      const body = (await readBody(req, Math.min(config.maxBodyBytes, MAX_JSON_BYTES))) as
        | Record<string, unknown>
        | null;
      if (!body || typeof body !== "object") {
        throw new BusError("INVALID_ARGUMENT", "body must be a JSON object");
      }
      const kind = asOptionalString(body.kind, "kind");
      if (kind !== undefined && kind !== "note" && kind !== "task") {
        throw new BusError("INVALID_ARGUMENT", "kind must be note or task");
      }
      writeJson(res, 201, {
        post: service.createBoardPost(identity, {
          board: asOptionalString(body.board, "board"),
          kind: kind as "note" | "task" | undefined,
          category: asOptionalString(body.category, "category"),
          title: asOptionalString(body.title, "title") ?? "",
          body: asOptionalString(body.body, "body") ?? "",
        }),
      });
      return true;
    }
    res.writeHead(405, { allow: "GET, POST" });
    res.end();
    return true;
  }

  const boardPostMatch = /^\/api\/board\/([^/]+)(?:\/(claim|release|done|close))?$/.exec(pathname);
  if (boardPostMatch) {
    const postId = decodeURIComponent(boardPostMatch[1]);
    const action = boardPostMatch[2];
    if (!action) {
      requirePermission(identity, "board.delete");
      if (req.method !== "DELETE") {
        res.writeHead(405, { allow: "DELETE" });
        res.end();
        return true;
      }
      writeJson(res, 200, service.deleteBoardPost(identity, postId));
      return true;
    }
    const postCapability: Capability =
      action === "claim"
        ? "board.claim"
        : action === "release"
          ? "board.release"
          : action === "close"
            ? "board.close"
            : "board.done";
    requirePermission(identity, postCapability);
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST" });
      res.end();
      return true;
    }
    if (action === "claim") {
      writeJson(res, 200, { post: service.claimBoardPost(identity, postId) });
      return true;
    }
    if (action === "release") {
      writeJson(res, 200, { post: service.releaseBoardPost(identity, postId) });
      return true;
    }
    if (action === "close") {
      writeJson(res, 200, { post: service.closeBoardPost(identity, postId) });
      return true;
    }
    const body = (await readBody(req, Math.min(config.maxBodyBytes, MAX_JSON_BYTES))) as
      | Record<string, unknown>
      | null;
    if (!body || typeof body !== "object") {
      throw new BusError("INVALID_ARGUMENT", "body must be a JSON object");
    }
    writeJson(res, 200, {
      post: service.completeBoardPost(
        identity,
        postId,
        asOptionalString(body.result, "result") ?? "",
      ),
    });
    return true;
  }

  if (pathname === "/api/rooms") {
    if (req.method === "GET") {
      requirePermission(identity, "room.read");
      const archivedParam = (searchParams.get("archived") ?? "").toLowerCase();
      const archived = archivedParam === "1" || archivedParam === "true" || archivedParam === "yes";
      writeJson(res, 200, { rooms: service.listRooms(identity, { archived }) });
      return true;
    }
    if (req.method === "POST") {
      requirePermission(identity, "room.create");
      const body = (await readBody(req, Math.min(config.maxBodyBytes, MAX_JSON_BYTES))) as
        | Record<string, unknown>
        | null;
      if (!body || typeof body !== "object") {
        throw new BusError("INVALID_ARGUMENT", "body must be a JSON object");
      }
      const rawIds = body.member_ids;
      if (rawIds !== undefined && !Array.isArray(rawIds)) {
        throw new BusError("INVALID_ARGUMENT", "member_ids must be an array");
      }
      const memberIds = (rawIds ?? []).map((value, index) => {
        if (typeof value !== "string") {
          throw new BusError("INVALID_ARGUMENT", `member_ids[${index}] must be a string`);
        }
        return value;
      });
      writeJson(res, 201, {
        room: service.createRoom({
          name: asOptionalString(body.name, "name"),
          member_ids: memberIds,
        }),
      });
      return true;
    }
    res.writeHead(405, { allow: "GET, POST" });
    res.end();
    return true;
  }

  // 清理候选清单只给主人/命令行使用，网页不调用也不展示；包含删除时间、删除人和占用估算，不能暴露给 agent。
  if (pathname === "/api/rooms/deleted") {
    requirePermission(identity, "room.deleted.list");
    if (req.method !== "GET") {
      res.writeHead(405, { allow: "GET" });
      res.end();
      return true;
    }
    writeJson(res, 200, { rooms: service.listDeletedRooms() });
    return true;
  }

  const attachmentMatch = /^\/api\/attachments\/([^/]+)(\/thumb)?$/.exec(pathname);
  if (attachmentMatch) {
    requirePermission(identity, "message.read");
    if (!attachments) {
      throw new BusError("NOT_FOUND", "attachment not found", 404);
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { allow: "GET, HEAD" });
      res.end();
      return true;
    }
    const id = decodeURIComponent(attachmentMatch[1]);
    const row = attachments.find(id);
    if (!row) throw new BusError("NOT_FOUND", "attachment not found", 404);
    if (!service.canAccessRoom(identity, row.room_id)) {
      // 与不存在的附件返回同一个错误，避免泄露其他房间的附件是否存在。
      throw new BusError("NOT_FOUND", "attachment not found", 404);
    }
    const kind = attachmentMatch[2] ? "thumb" : "stored";
    const file = attachments.filePath(row, kind);
    let stat;
    try {
      stat = statSync(file);
    } catch {
      throw new BusError("NOT_FOUND", "attachment file not found", 404);
    }
    res.writeHead(200, {
      "content-type": row.mime,
      "content-length": stat.size,
      "cache-control": "private, max-age=86400",
      "x-content-type-options": "nosniff",
    });
    if (req.method === "HEAD") {
      res.end();
    } else {
      res.end(readFileSync(file));
    }
    return true;
  }

  const roomMatch = /^\/api\/rooms\/([^/]+)(?:\/(messages|stream|attachments|members|archive|unarchive|delete|restore))?$/.exec(pathname);
  if (!roomMatch) {
    writeJson(res, 404, { error: { code: "NOT_FOUND", message: "not found" } });
    return true;
  }
  const roomId = decodeRoomId(roomMatch[1]);
  const action = roomMatch[2];

  if (!action) {
    writeJson(res, 404, { error: { code: "NOT_FOUND", message: "not found" } });
    return true;
  }

  if (action === "stream") {
    requirePermission(identity, "message.read");
    if (req.method !== "GET") {
      res.writeHead(405, { allow: "GET" });
      res.end();
      return true;
    }
    await handleStream(req, res, service, config, roomId, url, identity);
    return true;
  }

  if (action === "archive" || action === "unarchive") {
    requirePermission(identity, "room.archive");
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST" });
      res.end();
      return true;
    }
    writeJson(
      res,
      200,
      action === "archive"
        ? service.archiveRoom(roomId)
        : service.unarchiveRoom(roomId),
    );
    return true;
  }

  // 网页只调用 delete；restore 保留给主人/命令行手动恢复，网页不提供入口。
  if (action === "delete" || action === "restore") {
    requirePermission(identity, action === "delete" ? "room.delete" : "room.restore");
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST" });
      res.end();
      return true;
    }
    writeJson(
      res,
      200,
      action === "delete" ? service.deleteRoom(roomId) : service.restoreRoom(roomId),
    );
    return true;
  }

  if (action === "attachments") {
    requirePermission(identity, "message.send");
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST" });
      res.end();
      return true;
    }
    service.assertRoomAccess(identity, roomId);
    await handleUpload(req, res, config, attachments, roomId);
    return true;
  }

  if (action === "members") {
    requirePermission(identity, "room.members.manage");
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST" });
      res.end();
      return true;
    }
    const body = (await readBody(req, Math.min(config.maxBodyBytes, MAX_JSON_BYTES))) as
      | Record<string, unknown>
      | null;
    if (!body || typeof body !== "object") {
      throw new BusError("INVALID_ARGUMENT", "body must be a JSON object");
    }
    const rawIds = body.member_ids;
    if (!Array.isArray(rawIds)) {
      throw new BusError("INVALID_ARGUMENT", "member_ids must be an array");
    }
    const memberIds = rawIds.map((value, index) => {
      if (typeof value !== "string") {
        throw new BusError("INVALID_ARGUMENT", `member_ids[${index}] must be a string`);
      }
      return value;
    });
    writeJson(res, 200, {
      room: service.addRoomMembers(roomId, memberIds),
    });
    return true;
  }

  if (action === "messages") {
    if (req.method === "GET") {
      requirePermission(identity, "message.read");
      const topicId = searchParams.get("topic_id") ?? config.defaultTopic;
      const beforeRaw = searchParams.get("before_seq");
      const beforeSeq =
        beforeRaw === null || beforeRaw === ""
          ? undefined
          : parseIntegerParam(beforeRaw, "before_seq", 0, 0, Number.MAX_SAFE_INTEGER);
      const limit = parseIntegerParam(searchParams.get("limit"), "limit", 50, 1, 200);
      writeJson(
        res,
        200,
        service.listHistory(identity, {
          room_id: roomId,
          topic_id: topicId,
          before_seq: beforeSeq,
          limit,
        }),
      );
      return true;
    }

    if (req.method === "POST") {
      requirePermission(identity, "message.send");
      const body = (await readBody(req, Math.min(config.maxBodyBytes, MAX_JSON_BYTES))) as
        | Record<string, unknown>
        | null;
      if (!body || typeof body !== "object") {
        throw new BusError("INVALID_ARGUMENT", "body must be a JSON object");
      }
      const content = asOptionalString(body.content, "content") ?? "";
      const topicId = asOptionalString(body.topic_id, "topic_id");
      const replyTo = asOptionalString(body.reply_to, "reply_to");
      const clientMsgId = asOptionalString(body.client_msg_id, "client_msg_id");
      const rawIds = body.attachment_ids;
      if (rawIds !== undefined && !Array.isArray(rawIds)) {
        throw new BusError("INVALID_ARGUMENT", "attachment_ids must be an array");
      }
      const attachmentIds = (rawIds ?? []).map((value, index) => {
        if (typeof value !== "string") {
          throw new BusError("INVALID_ARGUMENT", `attachment_ids[${index}] must be a string`);
        }
        return value;
      });
      const input: SendMessageInput = {
        room_id: roomId,
        content,
        topic_id: topicId,
        reply_to: replyTo,
        client_msg_id: clientMsgId,
        attachments: attachmentIds,
      };
      const sent = identity.id === HUMAN_ID
        ? service.sendHumanMessage(input)
        : service.sendMessage(identity, input);
      writeJson(res, sent.deduplicated ? 200 : 201, sent);
      return true;
    }

    res.writeHead(405, { allow: "GET, POST" });
    res.end();
    return true;
  }

  writeJson(res, 404, { error: { code: "NOT_FOUND", message: "not found" } });
  return true;
}

export async function handleWebRequest(
  req: IncomingMessage,
  res: ServerResponse,
  config: BusConfig,
  service: MessageService,
  attachments: AttachmentService | undefined,
  enrollment: EnrollmentService,
  secret: Buffer,
  secureCookies: boolean,
  url: URL,
  files: FileService,
  cloudAssist?: CloudAssistService,
): Promise<boolean> {
  applySecurityHeaders(res);

  if (url.pathname === "/favicon.ico") {
    res.writeHead(204);
    res.end();
    return true;
  }

  try {
    if (url.pathname === "/join.sh") {
      const template = readFirstExisting(JOIN_TEMPLATE_CANDIDATES);
      if (!template) {
        throw new BusError("INTERNAL", "join.sh template missing", 500);
      }
      serveText(
        req,
        res,
        template.replaceAll("{{BUS_URL}}", requestOrigin(req, config, secureCookies)),
        "text/x-shellscript; charset=utf-8",
      );
      return true;
    }

    if (url.pathname === "/AGENTS.md" || url.pathname === "/llms.txt") {
      const template = readFirstExisting(AGENTS_DOC_CANDIDATES);
      if (!template) {
        throw new BusError("INTERNAL", "AGENTS.md missing", 500);
      }
      serveText(
        req,
        res,
        template.replaceAll("{{BUS_URL}}", requestOrigin(req, config, secureCookies)),
        url.pathname === "/llms.txt"
          ? "text/plain; charset=utf-8"
          : "text/markdown; charset=utf-8",
      );
      return true;
    }

    if (sendStatic(req, res, url.pathname)) return true;

    return await handleApi(
      req,
      res,
      config,
      service,
      attachments,
      enrollment,
      secret,
      secureCookies,
      url,
      files,
      cloudAssist,
    );
  } catch (error) {
    if (res.headersSent) {
      res.end();
    } else {
      writeApiError(res, error);
    }
    return true;
  }
}
