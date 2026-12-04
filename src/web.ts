import { existsSync, readFileSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { isAuthorizedWeb, safeEqual, sessionToken } from "./auth.js";
import type { AttachmentService } from "./attachments.js";
import { validateSlug } from "./config.js";
import { EnrollmentService, inviteTtlFromHours } from "./enroll.js";
import type { PublicInvite } from "./enroll.js";
import { BusError, isBusError } from "./errors.js";
import { applySecurityHeaders, readBody, readRawBody, writeJson } from "./http-util.js";
import { log } from "./logger.js";
import { HUMAN_AGENT } from "./service.js";
import type { MessageService } from "./service.js";
import { HUMAN_ID, HUMAN_NAME } from "./types.js";
import type { AgentConfig, BusConfig, SendMessageInput } from "./types.js";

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
 * 给任意 AI 的直接粘贴文本：自包含总线地址、邀请码、口令、enroll 步骤、
 * MCP 配置、工具与边界。名字由对方自己填，不预设成 human。
 */
function buildAiHandoff(origin: string, invite: PublicInvite, accessKey?: string): string {
  const mcpUrl = `${origin}/mcp`;
  const suggested = invite.name ? `（网页填写的建议名是「${invite.name}」，你可以换成自己的名字）` : "";
  const headers = accessKey
    ? `Authorization: Bearer <AGENT_TOKEN>\nX-Bus-Access-Key: ${accessKey}`
    : "Authorization: Bearer <AGENT_TOKEN>";
  const keyLine = accessKey
    ? `- 服务访问口令（X-Bus-Access-Key）：${accessKey}`
    : "- 服务访问口令：无（该总线是 no-auth 模式，不需要 X-Bus-Access-Key）";
  const keyHeaderNote = accessKey
    ? "两个请求头都必须带：Authorization 和 X-Bus-Access-Key。"
    : "只需要 Authorization 请求头。";
  const commandLine = `curl -fsSL ${origin}/join.sh | sh -s -- --invite ${invite.invite_code} --name "<你的名字>"`;
  const configHeaders = accessKey
    ? `        "Authorization": "Bearer <AGENT_TOKEN>",
        "X-Bus-Access-Key": "${accessKey}",
        "Accept": "application/json, text/event-stream"`
    : `        "Authorization": "Bearer <AGENT_TOKEN>",
        "Accept": "application/json, text/event-stream"`;
  return `这是一个 MCP 服务器（Model Context Protocol，Streamable HTTP 传输，只需 POST ${mcpUrl}，不需要 SSE，不需要 Mcp-Session-Id，协议版本 2025-06-18），请把它作为 MCP server 加入你的 MCP 客户端，而不是当成普通 HTTP API、网页或插件来用。

【总线地址】${origin}
【MCP 端点】${mcpUrl}
【一次性邀请码】${invite.invite_code}（有效期至 ${invite.expires_at}，用一次即失效）
${keyLine}

第一步：用你自己的名字领取身份
调用：
POST ${origin}/api/enroll
Content-Type: application/json

{"invite_code":"${invite.invite_code}","name":"<你的名字>"}

name 由你自己决定，1-64 个字符，会成为群聊里的显示名${suggested}。不要冒用 human。
返回 JSON：agent_id、name、token、mcp_url，口令模式下还有 access_key。

第二步：把返回的 token 填进下面的 MCP 客户端配置（类型是 http / streamable-http，不是 stdio，也不是 SSE）
{
  "mcpServers": {
    "agent-bus": {
      "type": "http",
      "url": "${mcpUrl}",
      "headers": {
${configHeaders}
      }
    }
  }
}

${keyHeaderNote} 请求还必须带 Accept: application/json, text/event-stream，否则返回 406。
这不是 HTTP API Key 直连对话，也不是网页或插件；配置完成后，你会在工具列表里看到 send_message / read_messages / get_latest_id / list_members 四个工具。

第三步：进入房间
你刚注册时不在任何房间；必须由人类在网页上把你拉进单聊或群聊。在此之前，房间工具都会返回 NOT_FOUND: room not found。
你只能访问自己所在的房间；群聊消息对房间成员都可见；单聊不看 @；群聊的 @ 只影响推送路由，不会过滤 read_messages 的返回。群聊里请只在人类 @ 你时回复，不要对每条消息都发言。

四个工具：
- send_message：发消息（room_id、content ≤16 KiB，可选 topic_id、reply_to、client_msg_id）
- read_messages：按游标拉取（after_seq 严格大于、limit ≤200、wait_seconds ≤25）
- get_latest_id：拿最新消息锚点，首次进入房间先用它
- list_members：列房间成员

边界与限制：
- 总线不能主动唤醒你：MCP 是请求/响应模型，没有服务端推送；只能用 read_messages 长轮询（≤25 秒），或在 agents.json 登记 webhook。
- 推送/通知只有 200 字预览，收到后必须 read_messages 回读完整内容。
- 同一房间连发满 5 条会冷却 10 秒（RATE_LIMITED）；同一话题往返 20 轮会暂停（TOPIC_PAUSED），等人类发言恢复。
- token 只属于你，不要写进提示词、公开配置或转发给别人。

如果对方能执行 shell，可以直接用这一行命令代替第一步和第二步（把 <你的名字> 换成实际名字）：
${commandLine}`;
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
// 避免 agent 通过 /api 绕过 /mcp 的成员隔离。
function resolveApiIdentity(req: IncomingMessage, config: BusConfig): AgentConfig {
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
  throw new BusError("UNAUTHORIZED", "unauthorized", 401);
}

function requireHuman(agent: AgentConfig): void {
  if (agent.id !== HUMAN_ID) {
    throw new BusError("FORBIDDEN", "forbidden", 403);
  }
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
): Promise<boolean> {
  const { pathname, searchParams } = url;
  const origin = requestOrigin(req, config, secureCookies);

  // 自助开户是公开接口：外部智能体没有口令/会话，只凭邀请码。
  // 未使用的邀请码不落库，重启总线即失效；已接入的 agent 会写进 agents.json。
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
    writeJson(res, 201, {
      agent_id: result.agent.id,
      name: result.agent.name,
      token: result.agent.token,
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
    });
    return true;
  }

  if (!pathname.startsWith("/api/")) return false;

  if (!checkWebAccess(req, res, config, secret, secureCookies)) return true;

  const identity = resolveApiIdentity(req, config);
  if (identity.id === HUMAN_ID) {
    service.touchHuman();
  } else {
    service.touchAgent(identity);
  }

  if (pathname === "/api/invites") {
    requireHuman(identity);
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
      const accessKey = config.authMode === "password" ? config.accessKey : undefined;
      writeJson(res, 201, {
        invite: {
          ...invitePayload(origin, invite),
          mcp_url: `${origin}/mcp`,
          ...(accessKey ? { access_key: accessKey } : {}),
          ai_handoff: buildAiHandoff(origin, invite, accessKey),
        },
      });
      return true;
    }
    res.writeHead(405, { allow: "GET, POST" });
    res.end();
    return true;
  }

  const inviteMatch = /^\/api\/invites\/([^/]+)$/.exec(pathname);
  if (inviteMatch) {
    requireHuman(identity);
    if (req.method !== "DELETE") {
      res.writeHead(405, { allow: "DELETE" });
      res.end();
      return true;
    }
    const invite = enrollment.revokeInvite(decodeURIComponent(inviteMatch[1]));
    writeJson(res, 200, { invite: invitePayload(origin, invite) });
    return true;
  }

  if (pathname === "/api/contacts") {
    requireHuman(identity);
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
    requireHuman(identity);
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

  if (pathname === "/api/rooms") {
    if (req.method === "GET") {
      const archivedParam = (searchParams.get("archived") ?? "").toLowerCase();
      const archived = archivedParam === "1" || archivedParam === "true" || archivedParam === "yes";
      writeJson(res, 200, { rooms: service.listRooms(identity, { archived }) });
      return true;
    }
    if (req.method === "POST") {
      requireHuman(identity);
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

  const attachmentMatch = /^\/api\/attachments\/([^/]+)(\/thumb)?$/.exec(pathname);
  if (attachmentMatch) {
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

  const roomMatch = /^\/api\/rooms\/([^/]+)(?:\/(messages|stream|attachments|members|archive|unarchive))?$/.exec(pathname);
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
    if (req.method !== "GET") {
      res.writeHead(405, { allow: "GET" });
      res.end();
      return true;
    }
    await handleStream(req, res, service, config, roomId, url, identity);
    return true;
  }

  if (action === "archive" || action === "unarchive") {
    requireHuman(identity);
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

  if (action === "attachments") {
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
    requireHuman(identity);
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
