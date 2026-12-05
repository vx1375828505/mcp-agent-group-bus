import { readFileSync } from "node:fs";
import { BusError } from "./errors.js";
import { HUMAN_ID } from "./types.js";
import type { AgentConfig, AuthMode, BusConfig, TransportKind } from "./types.js";

const SLUG = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new BusError("INVALID_ARGUMENT", `missing required environment variable ${name}`);
  }
  return value;
}

function optional(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new BusError("INVALID_ARGUMENT", "BUS_PORT/PORT must be an integer between 1 and 65535");
  }
  return value;
}

function parseInteger(
  name: string,
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new BusError("INVALID_ARGUMENT", `${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function parseBoolean(name: string, raw: string | undefined, fallback: boolean): boolean {
  if (!raw) return fallback;
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  throw new BusError("INVALID_ARGUMENT", `${name} must be true or false`);
}

export function validateSlug(value: string, field: string): string {
  if (!SLUG.test(value)) {
    throw new BusError(
      "INVALID_ARGUMENT",
      `${field} must match ${SLUG.source}`,
    );
  }
  return value;
}

function parseCallbackUrl(raw: unknown, index: number): string | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (typeof raw !== "string") {
    throw new BusError("INVALID_ARGUMENT", `BUS_AGENTS[${index}].callback_url must be a string`);
  }
  const value = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new BusError("INVALID_ARGUMENT", `BUS_AGENTS[${index}].callback_url is not a valid URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new BusError(
      "INVALID_ARGUMENT",
      `BUS_AGENTS[${index}].callback_url must use http or https`,
    );
  }
  return parsed.toString();
}

function parseCallbackSocket(raw: unknown, index: number): string | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (typeof raw !== "string" || !raw.trim().startsWith("/")) {
    throw new BusError(
      "INVALID_ARGUMENT",
      `BUS_AGENTS[${index}].callback_socket must be an absolute unix socket path`,
    );
  }
  return raw.trim();
}

function parseAgents(raw: string): AgentConfig[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BusError("INVALID_ARGUMENT", "BUS_AGENTS must be valid JSON");
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new BusError("INVALID_ARGUMENT", "BUS_AGENTS must be a non-empty JSON array");
  }
  if (parsed.length > 100) {
    throw new BusError("INVALID_ARGUMENT", "BUS_AGENTS supports at most 100 agents in M1");
  }

  const seenIds = new Set<string>();
  const seenTokens = new Set<string>();
  return parsed.map((entry, index) => {
    if (!entry || typeof entry !== "object") {
      throw new BusError("INVALID_ARGUMENT", `BUS_AGENTS[${index}] must be an object`);
    }
    const item = entry as Record<string, unknown>;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const name = typeof item.name === "string" ? item.name.trim() : "";
    const token = typeof item.token === "string" ? item.token.trim() : "";
    const callbackUrl = parseCallbackUrl(item.callback_url, index);
    const callbackSocket = parseCallbackSocket(item.callback_socket, index);
    const callbackSecret =
      typeof item.callback_secret === "string" ? item.callback_secret.trim() : "";

    validateSlug(id, `BUS_AGENTS[${index}].id`);
    if (id === HUMAN_ID) {
      throw new BusError("INVALID_ARGUMENT", `agent id "${HUMAN_ID}" is reserved`);
    }
    if (!name || name.length > 64) {
      throw new BusError("INVALID_ARGUMENT", `BUS_AGENTS[${index}].name must be 1-64 characters`);
    }
    if (token.length > 0 && token.length < 16) {
      throw new BusError(
        "INVALID_ARGUMENT",
        `BUS_AGENTS[${index}].token must be empty or at least 16 characters`,
      );
    }
    if (callbackUrl && callbackSocket) {
      throw new BusError(
        "INVALID_ARGUMENT",
        `BUS_AGENTS[${index}] must set only one of callback_url or callback_socket`,
      );
    }
    if (callbackSecret && callbackSecret.length < 16) {
      throw new BusError(
        "INVALID_ARGUMENT",
        `BUS_AGENTS[${index}].callback_secret must be empty or at least 16 characters`,
      );
    }
    if (seenIds.has(id)) {
      throw new BusError("INVALID_ARGUMENT", `duplicate agent id: ${id}`);
    }
    if (token && seenTokens.has(token)) {
      throw new BusError("INVALID_ARGUMENT", `duplicate agent token for id: ${id}`);
    }
    seenIds.add(id);
    if (token) seenTokens.add(token);
    return {
      id,
      name,
      token,
      ...(callbackUrl ? { callbackUrl } : {}),
      ...(callbackSocket ? { callbackSocket } : {}),
      ...(callbackSecret ? { callbackSecret } : {}),
    };
  });
}

function loadAgents(): AgentConfig[] {
  const file = optional("BUS_AGENTS_FILE");
  if (file) {
    let raw: string;
    try {
      raw = readFileSync(file, "utf8");
    } catch {
      throw new BusError("INVALID_ARGUMENT", `cannot read BUS_AGENTS_FILE: ${file}`);
    }
    return parseAgents(raw);
  }
  return parseAgents(required("BUS_AGENTS"));
}

export function loadConfig(transportOverride?: TransportKind): BusConfig {
  const transport = transportOverride ?? (process.env.BUS_TRANSPORT as TransportKind) ?? "stdio";
  if (transport !== "stdio" && transport !== "http") {
    throw new BusError("INVALID_ARGUMENT", "transport must be stdio or http");
  }

  const agents = loadAgents();

  // 默认无口令直连；写入口令必须显式切到 password，避免“填了口令却被忽略”。
  const rawAuthMode = optional("BUS_AUTH_MODE") ?? "none";
  if (rawAuthMode !== "password" && rawAuthMode !== "none") {
    throw new BusError("INVALID_ARGUMENT", "BUS_AUTH_MODE must be password or none");
  }
  const authMode: AuthMode = rawAuthMode;

  const accessKey = optional("BUS_ACCESS_KEY");
  if (authMode !== "password" && accessKey !== undefined) {
    throw new BusError(
      "INVALID_ARGUMENT",
      "BUS_ACCESS_KEY requires BUS_AUTH_MODE=password",
    );
  }
  if (transport === "http" && authMode === "password" && (!accessKey || accessKey.length < 16)) {
    throw new BusError(
      "INVALID_ARGUMENT",
      "BUS_ACCESS_KEY is required when BUS_AUTH_MODE=password and must be at least 16 characters",
    );
  }
  if (authMode === "password" && agents.some((agent) => agent.token.length === 0)) {
    throw new BusError(
      "INVALID_ARGUMENT",
      "BUS_AUTH_MODE=password requires every agent token to be at least 16 characters",
    );
  }
  for (const agent of agents) {
    if (!agent.callbackUrl && !agent.callbackSocket) continue;
    if (agent.callbackSecret || accessKey || agent.token.length >= 16) continue;
    throw new BusError(
      "INVALID_ARGUMENT",
      `agent ${agent.id} registers a callback but has no signing secret: set callback_secret, BUS_ACCESS_KEY or a token of at least 16 characters`,
    );
  }

  // 无口令模式下，没有 token 的请求使用这个身份；只有一个 agent 时自动选它。
  const defaultAgentId = optional("BUS_DEFAULT_AGENT");
  let defaultAgent: AgentConfig | undefined;
  if (defaultAgentId) {
    defaultAgent = agents.find((agent) => agent.id === defaultAgentId);
    if (!defaultAgent) {
      throw new BusError(
        "INVALID_ARGUMENT",
        `BUS_DEFAULT_AGENT must match one of: ${agents.map((agent) => agent.id).join(", ")}`,
      );
    }
  } else if (agents.length === 1) {
    defaultAgent = agents[0];
  }

  const tlsCertPath = optional("BUS_TLS_CERT");
  const tlsKeyPath = optional("BUS_TLS_KEY");
  if (Boolean(tlsCertPath) !== Boolean(tlsKeyPath)) {
    throw new BusError(
      "INVALID_ARGUMENT",
      "BUS_TLS_CERT and BUS_TLS_KEY must be provided together",
    );
  }

  // 文件桥默认关闭；只有显式配置了本地镜像目录才启用。
  const fileRepoDir = optional("BUS_FILE_REPO_DIR");
  const fileSubdir = optional("BUS_FILE_REPO_SUBDIR") ?? ".";
  const fileBridge = fileRepoDir
    ? {
        repoDir: fileRepoDir,
        subdir: fileSubdir,
        remoteUrl: optional("BUS_FILE_GIT_REMOTE"),
        mainBranch: optional("BUS_FILE_MAIN_BRANCH") ?? "main",
        maxBytes: parseInteger(
          "BUS_FILE_MAX_BYTES",
          optional("BUS_FILE_MAX_BYTES"),
          5 * 1024 * 1024,
          1024,
          100 * 1024 * 1024,
        ),
        imageMaxBytes: parseInteger(
          "BUS_FILE_IMAGE_MAX_BYTES",
          optional("BUS_FILE_IMAGE_MAX_BYTES"),
          512 * 1024,
          1024,
          100 * 1024 * 1024,
        ),
        imageMaxDimension: parseInteger(
          "BUS_FILE_IMAGE_MAX_DIMENSION",
          optional("BUS_FILE_IMAGE_MAX_DIMENSION"),
          1600,
          16,
          10000,
        ),
        tokenEnv: optional("BUS_FILE_GIT_TOKEN_ENV") ?? "GITHUB_TOKEN",
        gitBin: optional("BUS_FILE_GIT_BIN") ?? "git",
      }
    : undefined;

  return {
    transport,
    authMode,
    host: optional("BUS_HOST") ?? "127.0.0.1",
    port: parsePort(optional("BUS_PORT") ?? optional("PORT"), 8787),
    dbPath: optional("BUS_DB_PATH") ?? "./data/bus.db",
    accessKey,
    agents,
    defaultAgent,
    defaultTopic: optional("BUS_DEFAULT_TOPIC") ?? "general",
    burstLimit: parseInteger(
      "BUS_BURST_LIMIT",
      optional("BUS_BURST_LIMIT"),
      5,
      1,
      100,
    ),
    burstCooldownMs: parseInteger(
      "BUS_BURST_COOLDOWN_MS",
      optional("BUS_BURST_COOLDOWN_MS"),
      10_000,
      1,
      3_600_000,
    ),
    maxRounds: parseInteger("BUS_MAX_ROUNDS", optional("BUS_MAX_ROUNDS"), 20, 1, 1000),
    tlsCertPath,
    tlsKeyPath,
    attachmentDir: optional("BUS_ATTACHMENT_DIR") ?? "./data/attachments",
    sessionDir: optional("BUS_SESSION_DIR") ?? "./data/sessions",
    projectFilesDir: optional("BUS_PROJECT_FILES_DIR") ?? "./data/files",
    attachmentMaxBytes: parseInteger(
      "BUS_ATTACHMENT_MAX_BYTES",
      optional("BUS_ATTACHMENT_MAX_BYTES"),
      10 * 1024 * 1024,
      1024,
      100 * 1024 * 1024,
    ),
    attachmentRetentionDays: parseInteger(
      "BUS_ATTACHMENT_RETENTION_DAYS",
      optional("BUS_ATTACHMENT_RETENTION_DAYS"),
      30,
      1,
      3650,
    ),
    attachmentKeepOriginal: parseBoolean(
      "BUS_ATTACHMENT_KEEP_ORIGINAL",
      optional("BUS_ATTACHMENT_KEEP_ORIGINAL"),
      false,
    ),
    publicBaseUrl: optional("BUS_PUBLIC_BASE_URL")?.replace(/\/+$/, ""),
    maxBodyBytes: 1024 * 1024,
    pushEnabled: parseBoolean("BUS_PUSH_ENABLED", optional("BUS_PUSH_ENABLED"), true),
    pushTimeoutMs: parseInteger(
      "BUS_PUSH_TIMEOUT_MS",
      optional("BUS_PUSH_TIMEOUT_MS"),
      2_500,
      200,
      10_000,
    ),
    pushMaxAttempts: parseInteger(
      "BUS_PUSH_MAX_ATTEMPTS",
      optional("BUS_PUSH_MAX_ATTEMPTS"),
      4,
      1,
      10,
    ),
    pushBaseDelayMs: parseInteger(
      "BUS_PUSH_BASE_DELAY_MS",
      optional("BUS_PUSH_BASE_DELAY_MS"),
      500,
      10,
      60_000,
    ),
    pushMaxDelayMs: parseInteger(
      "BUS_PUSH_MAX_DELAY_MS",
      optional("BUS_PUSH_MAX_DELAY_MS"),
      8_000,
      50,
      600_000,
    ),
    agentsFile: optional("BUS_AGENTS_FILE"),
    enrollRateLimit: parseInteger(
      "BUS_ENROLL_RATE_LIMIT",
      optional("BUS_ENROLL_RATE_LIMIT"),
      10,
      1,
      10_000,
    ),
    enrollRateWindowMs: parseInteger(
      "BUS_ENROLL_RATE_WINDOW_MS",
      optional("BUS_ENROLL_RATE_WINDOW_MS"),
      60_000,
      1_000,
      24 * 60 * 60 * 1000,
    ),
    fileBridge,
  };
}

export function findAgentByToken(agents: AgentConfig[], token: string | undefined): AgentConfig | undefined {
  if (!token) return undefined;
  return agents.find((agent) => agent.token === token);
}

export function requireStdioAgent(config: BusConfig): AgentConfig {
  const token = process.env.BUS_AGENT_TOKEN?.trim();
  if (!token) {
    throw new BusError("UNAUTHORIZED", "BUS_AGENT_TOKEN is required for stdio transport", 401);
  }
  const agent = findAgentByToken(config.agents, token);
  if (!agent) {
    throw new BusError("UNAUTHORIZED", "unknown BUS_AGENT_TOKEN", 401);
  }
  return agent;
}
