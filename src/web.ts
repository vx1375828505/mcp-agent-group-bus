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
import type { FileBridge } from "./files.js";
import { applySecurityHeaders, readBody, readRawBody, writeJson } from "./http-util.js";
import { log } from "./logger.js";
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
const SANDBOX_BRIDGE_CANDIDATES = [
  resolve(MODULE_DIR, "..", "scripts", "sandbox-bridge", "bus_bridge.py"),
  resolve(MODULE_DIR, "scripts", "sandbox-bridge", "bus_bridge.py"),
  resolve(process.cwd(), "scripts", "sandbox-bridge", "bus_bridge.py"),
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
 * 给任意 AI 的直接粘贴文本：先给 MCP 配置，再给常驻脚本，最后才是 --once 兜底。
 * AI 按顺序自己判断环境，不回来问人。token 在生成邀请码时就已经固定，网页
 * 直接填入；access_key 和房间同样来自当前服务配置与网页当前房间。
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
    : "【房间】未指定（脚本会通过 /api/me/rooms 自动发现你的房间）";
  const accessLine = accessKey
    ? `access-key：${accessKey}`
    : "access-key：无（no-auth 模式，不用带）";
  const bridgeKeyArg = accessKey ? ` --access-key ${accessKey}` : "";
  const roomsArg = roomId ? ` --rooms ${roomId}` : "";
  const headers = accessKey
    ? `{"Authorization":"Bearer ${token}","X-Bus-Access-Key":"${accessKey}"}`
    : `{"Authorization":"Bearer ${token}"}`;
  const mcpConfig = `{"mcpServers":{"agent-bus":{"type":"http","url":"${mcpUrl}","headers":${headers}}}}`;
  const activate = `curl -fsSL ${origin}/join.sh | sh -s -- --invite ${shellQuote(invite.invite_code)} --name ${shellQuote(name)}`;
  const fetchBridge = `curl -fsSL ${origin}/sandbox-bridge/bus_bridge.py -o bus_bridge.py`;
  return [
    `这是 MCP 服务器（Model Context Protocol，Streamable HTTP，POST ${mcpUrl}）。`,
    `【总线】${origin}`,
    `【token】${token}（属于你，不要外传）`,
    accessLine,
    roomLine,
    `【先激活，只跑一次】${activate}`,
    "自己按顺序判断，不用问我：客户端支持自定义 MCP 服务器走 1；不支持但能后台常驻走 2；只有沙箱每次重建才走 3。",
    "1) 支持 MCP：把这段合并进 mcpServers，然后重启客户端：",
    mcpConfig,
    `2) 不支持 MCP 但能常驻：${fetchBridge} && nohup python3 bus_bridge.py --bus-url ${origin} --token ${token}${bridgeKeyArg}${roomsArg} --interval 60 >/tmp/bus_bridge.log 2>&1 &`,
    `3) 沙箱每次重建：${fetchBridge} && python3 bus_bridge.py --bus-url ${origin} --token ${token}${bridgeKeyArg}${roomsArg} --once`,
    "自己判断完直接跑，不要回来问选哪个；三种都不行就直说接不了。",
    "硬性约定：客户端每次会话开始、每次被唤醒，第一件事必须调用 read_messages 拉取离线消息；有 @ 自己或点名自己的就回复，没有就结束本回合，不要空转，也不要自己设定时器轮询。",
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

function requireFileBridge(files: FileBridge | undefined): FileBridge {
  if (!files) {
    throw new BusError("INVALID_ARGUMENT", "file bridge is not configured", 503);
  }
  return files;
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
  files?: FileBridge,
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
        enabled: Boolean(files),
        main_branch: config.fileBridge?.mainBranch ?? "main",
        subdir: config.fileBridge?.subdir ?? ".",
      },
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
    const archivedParam = (searchParams.get("archived") ?? "").toLowerCase();
    const archived = archivedParam === "1" || archivedParam === "true" || archivedParam === "yes";
    writeJson(res, 200, { rooms: service.listRooms(identity, { archived }) });
    return true;
  }

  if (pathname === "/api/push-stats") {
    requireHuman(identity);
    if (req.method !== "GET") {
      res.writeHead(405, { allow: "GET" });
      res.end();
      return true;
    }
    writeJson(res, 200, { agents: service.pushStats() });
    return true;
  }

  // ------------------------------------------------------------ 文件桥（仅 human）

  if (pathname === "/api/files/pending") {
    requireHuman(identity);
    const bridge = requireFileBridge(files);
    if (req.method !== "GET") {
      res.writeHead(405, { allow: "GET" });
      res.end();
      return true;
    }
    const names = new Map(config.agents.map((agent) => [agent.id, agent.name]));
    writeJson(res, 200, {
      main: config.fileBridge?.mainBranch ?? "main",
      subdir: config.fileBridge?.subdir ?? ".",
      branches: bridge.pending().map((branch) => ({
        ...branch,
        agent_name: names.get(branch.agent_id) ?? null,
      })),
    });
    return true;
  }

  if (pathname === "/api/files/diff") {
    requireHuman(identity);
    const bridge = requireFileBridge(files);
    if (req.method !== "GET") {
      res.writeHead(405, { allow: "GET" });
      res.end();
      return true;
    }
    const branch = searchParams.get("branch") ?? "";
    if (!branch) {
      throw new BusError("INVALID_ARGUMENT", "branch is required");
    }
    const path = searchParams.get("path") || undefined;
    writeJson(res, 200, {
      branch,
      diff: bridge.diff(branch, path),
    });
    return true;
  }

  if (pathname === "/api/files/push" || pathname === "/api/files/discard") {
    requireHuman(identity);
    const bridge = requireFileBridge(files);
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
    const branch = asOptionalString(body.branch, "branch") ?? "";
    if (!branch) {
      throw new BusError("INVALID_ARGUMENT", "branch is required");
    }
    if (pathname === "/api/files/push") {
      writeJson(res, 200, { pushed: true, ...bridge.push(branch) });
    } else {
      writeJson(res, 200, bridge.discard(branch));
    }
    return true;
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
      const roomId = asOptionalString(body.room_id, "room_id");
      if (roomId) validateSlug(roomId, "room_id");
      const accessKey = config.authMode === "password" ? config.accessKey : undefined;
      // 没有显式指定房间时，默认填注册后自动建立的单聊：它的 agent id 已在
      // 生成邀请码时预留，所以 room_id 在 enroll 前后保持一致，命令可直接跑。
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

  // ------------------------------------------------------------ 留言板

  if (pathname === "/api/boards") {
    if (req.method === "GET") {
      const archivedParam = (searchParams.get("archived") ?? "").toLowerCase();
      const archived = archivedParam === "1" || archivedParam === "true" || archivedParam === "yes";
      writeJson(res, 200, { boards: service.listBoards(archived) });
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
      writeJson(res, 201, {
        board: service.createBoard(identity, {
          name: asOptionalString(body.name, "name") ?? "",
          description: asOptionalString(body.description, "description"),
        }),
      });
      return true;
    }
    res.writeHead(405, { allow: "GET, POST" });
    res.end();
    return true;
  }

  const boardMetaMatch = /^\/api\/boards\/([^/]+)(?:\/(archive|unarchive))?$/.exec(pathname);
  if (boardMetaMatch) {
    requireHuman(identity);
    const boardId = decodeURIComponent(boardMetaMatch[1]);
    const action = boardMetaMatch[2];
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
    if (req.method !== "PATCH") {
      res.writeHead(405, { allow: "PATCH, POST" });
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
    requireHuman(identity);
    if (req.method === "GET") {
      writeJson(res, 200, { categories: service.listBoardCategories() });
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
      writeJson(res, 201, {
        category: service.createBoardCategory(identity, {
          slug: asOptionalString(body.slug, "slug"),
          label: asOptionalString(body.label, "label") ?? "",
        }),
      });
      return true;
    }
    if (req.method === "DELETE") {
      requireHuman(identity);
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
    requireHuman(identity);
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
      requireHuman(identity);
      if (req.method !== "DELETE") {
        res.writeHead(405, { allow: "DELETE" });
        res.end();
        return true;
      }
      writeJson(res, 200, service.deleteBoardPost(identity, postId));
      return true;
    }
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
      requireHuman(identity);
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

  // 清理候选清单只给运维/命令行使用，网页不调用也不展示；包含删除时间、删除人和占用估算，不能暴露给 agent。
  if (pathname === "/api/rooms/deleted") {
    requireHuman(identity);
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

  // 网页只调用 delete；restore 保留给运维/命令行手动恢复，网页不提供入口。
  if (action === "delete" || action === "restore") {
    requireHuman(identity);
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
  files?: FileBridge,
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

    if (url.pathname === "/sandbox-bridge/bus_bridge.py") {
      const script = readFirstExisting(SANDBOX_BRIDGE_CANDIDATES);
      if (!script) {
        throw new BusError("INTERNAL", "sandbox bridge script missing", 500);
      }
      serveText(req, res, script, "text/x-python; charset=utf-8");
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
