import { createHmac, randomUUID } from "node:crypto";
import { BusError } from "./errors.js";
import { actorKind } from "./permissions.js";
import type { PermissionActor } from "./permissions.js";
import type {
  OpsAuditStore,
  OpsCloudInvocationRecord,
  OpsRunPatch,
  OpsRunRecord,
  OpsRunStatus,
  OpsRunView,
} from "./types.js";

/**
 * 服务器助理面板有两种执行入口：
 * - 预设命令：前端只传命令 id，命令内容来自后端常量；
 * - 自由命令：主人在网页输入任意 shell 命令，原样交给云助手执行（仅 human）。
 * 两者都会写同一条审计记录，自由命令不做白名单或前缀过滤。
 */
export type OpsCommandId = "deploy" | "restart" | "status" | "logs" | "purge-pending";

export const FREE_COMMAND_ID = "free";
/** 自由命令的云助手超时（秒）；执行较久的运维命令也够用。 */
export const FREE_COMMAND_TIMEOUT_SECONDS = 600;
/**
 * 云助手 RunCommand 的 CommandContent 上限是 16 KB，base64 编码后体积约 4/3。
 * 因此明文命令限制在 12 KB，编码后正好不超过 16 KB。
 */
export const MAX_FREE_COMMAND_BYTES = 12 * 1024;

export type OpsCommandSpec = {
  id: OpsCommandId;
  label: string;
  description: string;
  command: string;
  /** RunCommand 的 Timeout（秒），同时用于推算本地轮询上限。 */
  timeoutSeconds: number;
};

const PURGE_PENDING_COMMAND = [
  "set -e",
  "cd /opt/mcp-agent-group-bus",
  "set -a",
  ". ./.env",
  "set +a",
  'echo "== 清理待删除会话 =="',
  "python3 scripts/ops/purge-rooms --older-than 0d --apply",
  'echo "== 清理待删除项目 =="',
  "python3 - <<'PY'",
  "import os",
  "import sqlite3",
  "",
  'path = os.environ.get("BUS_DB_PATH", "/opt/mcp-agent-group-bus/data/bus.db")',
  "conn = sqlite3.connect(path)",
  'conn.execute("PRAGMA foreign_keys = ON")',
  'rows = conn.execute("SELECT board_id FROM board_deletions").fetchall()',
  "deleted = 0",
  "with conn:",
  "    for (board_id,) in rows:",
  '        conn.execute("DELETE FROM board_posts WHERE board_id = ?", (board_id,))',
  '        conn.execute("DELETE FROM boards WHERE id = ?", (board_id,))',
  '        conn.execute("DELETE FROM board_deletions WHERE board_id = ?", (board_id,))',
  "        deleted += 1",
  'print("已清理 %d 个待删除项目" % deleted)',
  "conn.close()",
  "PY",
].join("\n");

export const OPS_COMMANDS: Record<OpsCommandId, OpsCommandSpec> = {
  deploy: {
    id: "deploy",
    label: "部署",
    description: "拉取 main、构建并重启总线",
    command: "/usr/local/sbin/hermes-deploy-bus",
    timeoutSeconds: 900,
  },
  restart: {
    id: "restart",
    label: "重启总线",
    description: "重启 mcp-agent-group-bus 服务",
    command: "systemctl restart mcp-agent-group-bus",
    timeoutSeconds: 120,
  },
  status: {
    id: "status",
    label: "查看状态",
    description: "查看两个服务与 healthz",
    command: [
      'echo "== mcp-agent-group-bus =="',
      "systemctl is-active mcp-agent-group-bus",
      "systemctl status mcp-agent-group-bus --no-pager -n 10 || true",
      'echo "== hermes-bus-agent =="',
      "systemctl is-active hermes-bus-agent",
      "systemctl status hermes-bus-agent --no-pager -n 10 || true",
      'echo "== healthz =="',
      "curl -fsS http://127.0.0.1:8787/healthz",
    ].join("\n"),
    timeoutSeconds: 60,
  },
  logs: {
    id: "logs",
    label: "最近日志",
    description: "拉取总线与 Hermes 最近日志",
    command: [
      'echo "== mcp-agent-group-bus =="',
      "journalctl -u mcp-agent-group-bus -n 100 --no-pager",
      'echo "== hermes-bus-agent =="',
      "journalctl -u hermes-bus-agent -n 50 --no-pager",
    ].join("\n"),
    timeoutSeconds: 60,
  },
  "purge-pending": {
    id: "purge-pending",
    label: "清理待删除",
    description: "清理待删除的会话与项目记录",
    command: PURGE_PENDING_COMMAND,
    timeoutSeconds: 300,
  },
};

export function isOpsCommandId(value: unknown): value is OpsCommandId {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(OPS_COMMANDS, value)
  );
}

function parseOpsCommandId(value: unknown): OpsCommandId {
  if (!isOpsCommandId(value)) {
    throw new BusError(
      "INVALID_ARGUMENT",
      `unknown ops command id: ${typeof value === "string" ? value : String(value)}`,
    );
  }
  return value;
}

export type AliyunCredentials = {
  accessKeyId: string;
  accessKeySecret: string;
  regionId: string;
  instanceId: string;
};

const CREDENTIAL_ENV = {
  accessKeyId: "ALIYUN_ACCESS_KEY_ID",
  accessKeySecret: "ALIYUN_ACCESS_KEY_SECRET",
  regionId: "ALIYUN_REGION_ID",
  instanceId: "ALIYUN_INSTANCE_ID",
} as const;

/**
 * 凭据全部来自环境变量；缺任意一项都直接报错并列出缺失项。
 * 这里刻意不提供默认 Region/Instance，避免“配错了却打到别的机器”。
 */
export function readAliyunCredentials(
  env: NodeJS.ProcessEnv = process.env,
): AliyunCredentials {
  const missing: string[] = [];
  const read = (name: string): string => {
    const value = env[name]?.trim();
    if (!value) {
      missing.push(name);
      return "";
    }
    return value;
  };

  const accessKeyId = read(CREDENTIAL_ENV.accessKeyId);
  const accessKeySecret = read(CREDENTIAL_ENV.accessKeySecret);
  const regionId = read(CREDENTIAL_ENV.regionId);
  const instanceId = read(CREDENTIAL_ENV.instanceId);

  if (missing.length > 0) {
    throw new BusError(
      "INVALID_ARGUMENT",
      `missing required environment variable(s): ${missing.join(", ")}`,
      503,
    );
  }

  return { accessKeyId, accessKeySecret, regionId, instanceId };
}

export type InvocationSnapshot = {
  status: string;
  exitCode: number | null;
  output: string;
  finishedAt: string | null;
  /** 云助手返回的 ErrorCode / ErrorInfo，用于给前端可读的失败原因。 */
  errorCode?: string | null;
  errorInfo?: string | null;
};

/** DescribeInvocations 返回的单条命令执行摘要（不含完整输出）。 */
export type CloudInvocationSummary = {
  invokeId: string;
  command: string;
  /** 云助手原始状态，如 Finished / Failed / Running。 */
  status: string;
  exitCode: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  errorCode: string | null;
  errorInfo: string | null;
};

export type DescribeInvocationsOptions = {
  maxResults?: number;
  nextToken?: string;
  /** 只查指定 invoke_id（详情页缺少列表元数据时补齐命令原文）。 */
  invokeId?: string;
};

export type DescribeInvocationsResult = {
  invocations: CloudInvocationSummary[];
  nextToken: string | null;
};

export interface EcsClient {
  runCommand(command: string, timeoutSeconds: number): Promise<string>;
  describeInvocationResults(invokeId: string): Promise<InvocationSnapshot>;
  describeInvocations?(
    options?: DescribeInvocationsOptions,
  ): Promise<DescribeInvocationsResult>;
}

export type FetchLike = (
  input: string,
  init?: { method?: string; headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
}>;

export type AliyunClientOptions = {
  fetch?: FetchLike;
  now?: () => Date;
  /** 单次云助手 HTTP 请求超时；避免接口挂起时轮询永远不返回、记录一直停在 running。 */
  requestTimeoutMs?: number;
};

const ECS_API_VERSION = "2014-05-26";
/** 云助手 API 单次请求上限：远小于命令超时，挂起时会失败重试而不是一直卡住。 */
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const ECS_ENDPOINT_PREFIX = "https://ecs.";
const ECS_ENDPOINT_SUFFIX = ".aliyuncs.com/";

function percentEncode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** DescribeInvocations 的 CommandContent 通常是 base64；不像 base64 时按原文使用。 */
function decodeCloudCommand(value: unknown): string {
  if (typeof value !== "string" || !value) return "";
  const trimmed = value.trim();
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) && trimmed.length % 4 === 0) {
    const decoded = Buffer.from(trimmed, "base64").toString("utf8");
    if (!decoded.includes("\uFFFD")) return decoded;
  }
  return value;
}

function pickString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value) return value;
  }
  return null;
}

function pickNumber(...values: unknown[]): number | null {
  for (const value of values) {
    if (value === undefined || value === null || value === "") continue;
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/** 单实例查询时结果可能直接挂在命令上，也可能在 InvocationResults / InvokeInstances 里。 */
function nestedInvocationResult(
  item: Record<string, unknown>,
  instanceId: string,
): Record<string, unknown> {
  const fromResults = isRecord(item.InvocationResults)
    ? item.InvocationResults.InvocationResult
    : undefined;
  const fromInstances = isRecord(item.InvokeInstances)
    ? item.InvokeInstances.InvokeInstance
    : undefined;
  const list = [fromResults, fromInstances]
    .flatMap((value) => (Array.isArray(value) ? value : value ? [value] : []))
    .filter(isRecord);
  return (
    list.find((entry) => entry.InstanceId === instanceId) ?? list[0] ?? {}
  );
}

function toCloudInvocationSummary(
  item: Record<string, unknown>,
  instanceId: string,
): CloudInvocationSummary | null {
  const invokeId = pickString(item.InvokeId, item.invokeId);
  if (!invokeId) return null;
  const nested = nestedInvocationResult(item, instanceId);
  return {
    invokeId,
    command: decodeCloudCommand(item.CommandContent ?? item.commandContent),
    // 汇总记录的状态字段是 InvocationStatus；兼容 InvokeStatus / InvokeRecordStatus。
    status:
      pickString(
        item.InvocationStatus,
        item.InvokeStatus,
        item.InvokeRecordStatus,
        nested.InvocationStatus,
        nested.InvokeRecordStatus,
        nested.InvokeStatus,
      ) ?? "Unknown",
    exitCode: pickNumber(item.ExitCode, nested.ExitCode),
    startedAt: pickString(nested.StartTime, item.StartTime, item.CreationTime),
    // 实例级结束时间是 FinishTime；兼容 FinishedTime / EndTime。
    finishedAt: pickString(
      nested.FinishTime,
      nested.FinishedTime,
      item.EndTime,
      item.FinishTime,
      item.FinishedTime,
    ),
    errorCode: pickString(item.ErrorCode, nested.ErrorCode),
    errorInfo: pickString(item.ErrorInfo, nested.ErrorInfo),
  };
}

/**
 * 命令内容统一走 base64 + ContentEncoding=Base64：
 * 既避开 URL/签名里的特殊字符转义，也避免把命令拼进另一层 shell 字符串。
 */
export function encodeCommandContent(command: string): string {
  const bytes = Buffer.byteLength(command, "utf8");
  if (bytes === 0) {
    throw new BusError("INVALID_ARGUMENT", "command must not be empty");
  }
  if (bytes > MAX_FREE_COMMAND_BYTES) {
    throw new BusError(
      "INVALID_ARGUMENT",
      `命令过长：${bytes} 字节，最多 ${MAX_FREE_COMMAND_BYTES} 字节（base64 后需不超过云助手 16 KB 上限）`,
    );
  }
  return Buffer.from(command, "utf8").toString("base64");
}

export function createAliyunEcsClient(
  credentials: AliyunCredentials,
  options: AliyunClientOptions = {},
): EcsClient {
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  async function request(
    action: string,
    params: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    const all: Record<string, string> = {
      Format: "JSON",
      Version: ECS_API_VERSION,
      AccessKeyId: credentials.accessKeyId,
      SignatureMethod: "HMAC-SHA1",
      SignatureNonce: randomUUID(),
      SignatureVersion: "1.0",
      Timestamp: now().toISOString().replace(/\.\d{3}Z$/, "Z"),
      Action: action,
      RegionId: credentials.regionId,
      ...params,
    };

    const canonical = Object.keys(all)
      .sort()
      .map((key) => `${percentEncode(key)}=${percentEncode(all[key])}`)
      .join("&");
    const stringToSign = `GET&${percentEncode("/")}&${percentEncode(canonical)}`;
    const signature = createHmac("sha1", `${credentials.accessKeySecret}&`)
      .update(stringToSign)
      .digest("base64");
    const query = `${canonical}&Signature=${percentEncode(signature)}`;
    const url = `${ECS_ENDPOINT_PREFIX}${credentials.regionId}${ECS_ENDPOINT_SUFFIX}?${query}`;

    let response: Awaited<ReturnType<FetchLike>>;
    // 没有超时的 fetch 一旦卡住，轮询就再也不会检查 deadline，记录会永远停在 running。
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    try {
      try {
        response = await fetcher(url, {
          method: "GET",
          headers: { Accept: "application/json" },
          signal: controller.signal,
        });
      } catch (error) {
        const aborted = controller.signal.aborted;
        throw new BusError(
          "INTERNAL",
          `Aliyun ${action} request failed: ${
            aborted
              ? `timeout after ${requestTimeoutMs}ms`
              : error instanceof Error
                ? error.message
                : "network error"
          }`,
          502,
        );
      }

      const text = await response.text();
      let payload: Record<string, unknown> = {};
      if (text.trim()) {
        try {
          payload = JSON.parse(text) as Record<string, unknown>;
        } catch {
          throw new BusError(
            "INTERNAL",
            `Aliyun ${action} returned a non-JSON response`,
            502,
            { status: response.status },
          );
        }
      }

      if (!response.ok) {
        const code = String(payload.Code ?? payload.code ?? response.status);
        const message = String(payload.Message ?? payload.message ?? "");
        throw new BusError(
          "INTERNAL",
          `Aliyun ${action} failed: ${code}${message ? `: ${message}` : ""}`,
          502,
          { status: response.status, code },
        );
      }
      return payload;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async runCommand(command, timeoutSeconds) {
      const payload = await request("RunCommand", {
        // RunCommand 的实例参数是数组形式，单个实例也使用 InstanceId.1。
        "InstanceId.1": credentials.instanceId,
        Type: "RunShellScript",
        // 命令原文只作为 base64 载荷传递，不参与任何 shell 拼接。
        CommandContent: encodeCommandContent(command),
        ContentEncoding: "Base64",
        Timeout: String(timeoutSeconds),
      });
      const invokeId = payload.InvokeId ?? payload.invokeId;
      if (typeof invokeId !== "string" || !invokeId) {
        throw new BusError("INTERNAL", "Aliyun RunCommand did not return InvokeId", 502);
      }
      return invokeId;
    },

    async describeInvocationResults(invokeId) {
      const payload = await request("DescribeInvocationResults", {
        InvokeId: invokeId,
        InstanceId: credentials.instanceId,
      });

      // 阿里云真实响应把单实例结果放在 Invocation.InvocationResults.InvocationResult；
      // 兼容旧响应/测试桩里的 Invocation.Results、顶层 InvocationResults 和
      // InvokeInstances.InvokeInstance。取错层级会得到空对象，状态永远读成 Unknown。
      const invocation = isRecord(payload.Invocation) ? payload.Invocation : {};
      const results = [
        isRecord(invocation.InvocationResults)
          ? invocation.InvocationResults.InvocationResult
          : undefined,
        isRecord(invocation.Results) ? invocation.Results.InvocationResult : undefined,
        isRecord(payload.InvocationResults)
          ? payload.InvocationResults.InvocationResult
          : undefined,
        isRecord(invocation.InvokeInstances)
          ? invocation.InvokeInstances.InvokeInstance
          : undefined,
      ]
        .flatMap((value) => (Array.isArray(value) ? value : value ? [value] : []))
        .filter(isRecord);
      const data =
        results.find((entry) => entry.InstanceId === credentials.instanceId) ??
        results[0] ??
        {};

      // 单实例执行结果优先看 InvocationStatus（Running/Success/Failed/Timeout），
      // 再退回 InvokeRecordStatus 等字段；任一处取不到才是 Unknown。
      const status = String(
        data.InvocationStatus ??
          data.InvokeRecordStatus ??
          data.InvokeStatus ??
          invocation.InvocationStatus ??
          invocation.InvokeStatus ??
          "Unknown",
      );
      const rawExitCode = data.ExitCode;
      const exitCode =
        rawExitCode === undefined || rawExitCode === null || rawExitCode === ""
          ? null
          : Number(rawExitCode);
      const rawOutput = typeof data.Output === "string" ? data.Output : "";
      const output = rawOutput
        ? Buffer.from(rawOutput, "base64").toString("utf8")
        : "";

      return {
        status,
        exitCode: Number.isFinite(exitCode) ? exitCode : null,
        output,
        // DescribeInvocationResults 用 FinishedTime，DescribeInvocations 用 FinishTime。
        finishedAt: pickString(data.FinishedTime, data.FinishTime),
        errorCode:
          typeof data.ErrorCode === "string" && data.ErrorCode ? data.ErrorCode : null,
        errorInfo:
          typeof data.ErrorInfo === "string" && data.ErrorInfo ? data.ErrorInfo : null,
      };
    },

    async describeInvocations(options = {}) {
      const params: Record<string, string> = {
        "InstanceId.1": credentials.instanceId,
        MaxResults: String(Math.min(Math.max(Math.trunc(options.maxResults ?? 50), 1), 50)),
      };
      if (options.invokeId) params.InvokeId = options.invokeId;
      if (options.nextToken) params.NextToken = options.nextToken;

      const payload = await request("DescribeInvocations", params);
      const container = isRecord(payload.Invocations) ? payload.Invocations : {};
      const raw = container.Invocation;
      const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
      const invocations = list
        .filter(isRecord)
        .map((item) => toCloudInvocationSummary(item, credentials.instanceId))
        .filter((item): item is CloudInvocationSummary => item !== null);
      const nextToken =
        typeof payload.NextToken === "string" && payload.NextToken
          ? payload.NextToken
          : null;
      return { invocations, nextToken };
    },
  };
}

// 真实云助手在成功结束时返回 Finished；Success 是部分接口/测试里的写法，两者都算终态。
const TERMINAL_STATUSES = new Set([
  "success",
  "finished",
  "failed",
  "stopped",
  "timeout",
  "invalid",
  "error",
  "aborted",
  "partialfailed",
  "terminated",
  "cancelled",
  "canceled",
]);

const DEFAULT_POLL_INTERVAL_MS = 1_500;
const POLL_GRACE_MS = 30_000;
const MAX_DESCRIBE_FAILURES = 3;
/** 云端历史列表的 run_id 前缀；本地记录使用 ops_ 前缀，二者不会冲突。 */
const CLOUD_RUN_PREFIX = "cloud_";
/** 一次合并视图最多拉取多少条云端记录（默认 50，允许前端请求到 100）。 */
const MAX_CLOUD_HISTORY = 100;
const CLOUD_HISTORY_PAGE_SIZE = 50;
/** 启动恢复扫描遇到临时错误时的退避重试次数与基数。 */
const MAX_RECOVERY_ATTEMPTS = 5;
const RECOVERY_RETRY_BASE_MS = 500;

/** 预设命令用各自的超时；自由命令用统一的 600 秒。 */
function timeoutFor(commandId: string): number {
  const spec = OPS_COMMANDS[commandId as OpsCommandId];
  if (spec) return spec.timeoutSeconds;
  return commandId === FREE_COMMAND_ID ? FREE_COMMAND_TIMEOUT_SECONDS : 0;
}

function parseFreeCommand(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new BusError("INVALID_ARGUMENT", "command must be a non-empty string");
  }
  // 只做长度校验，不解析、不白名单、不前缀过滤；原文原样执行。
  encodeCommandContent(value);
  return value;
}

/** 服务端等待云助手结果的上限：命令超时 + 固定宽限。前端直接读这个值。 */
function deadlineFor(startedAt: string, timeoutSeconds: number): number {
  const started = Date.parse(startedAt);
  return (Number.isFinite(started) ? started : Date.now()) +
    timeoutSeconds * 1000 +
    POLL_GRACE_MS;
}

function invocationSucceeded(snapshot: InvocationSnapshot): boolean {
  const status = snapshot.status.toLowerCase();
  if (snapshot.exitCode !== null && snapshot.exitCode !== 0) return false;
  return status === "success" || status === "finished";
}

function describeInvocationFailure(snapshot: InvocationSnapshot): string {
  const parts = [`云助手状态 ${snapshot.status || "Unknown"}`];
  if (snapshot.exitCode !== null) parts.push(`退出码 ${snapshot.exitCode}`);
  if (snapshot.errorCode) parts.push(`ErrorCode ${snapshot.errorCode}`);
  if (snapshot.errorInfo) parts.push(snapshot.errorInfo);
  return `命令执行失败：${parts.join(" · ")}`;
}

function describeError(error: unknown): string {
  if (error instanceof BusError) {
    const details = isRecord(error.details) ? error.details : {};
    const parts: string[] = [];
    if (details.status !== undefined) parts.push(`HTTP ${String(details.status)}`);
    if (details.code !== undefined) parts.push(`ErrorCode ${String(details.code)}`);
    return parts.length > 0 ? `${error.message}（${parts.join(" · ")}）` : error.message;
  }
  return error instanceof Error ? error.message : "unknown error";
}

function actorId(actor: PermissionActor): string {
  return typeof actor === "string" ? actor : actor.id;
}

/** 云助手状态映射到面板统一状态；退出码非 0 一律算失败。 */
function mapCloudStatus(raw: string, exitCode: number | null): OpsRunStatus {
  const status = raw.toLowerCase();
  if (status === "finished" || status === "success") {
    return exitCode !== null && exitCode !== 0 ? "failed" : "success";
  }
  if (status === "timeout") return "timeout";
  if (
    status === "failed" ||
    status === "stopped" ||
    status === "stopping" ||
    status === "invalid" ||
    status === "error" ||
    status === "aborted" ||
    status === "partialfailed" ||
    status === "terminated" ||
    status === "cancelled" ||
    status === "canceled"
  ) {
    return "failed";
  }
  return "running";
}

function cloudErrorMessage(
  mapped: OpsRunStatus,
  rawStatus: string,
  exitCode: number | null,
  errorCode?: string | null,
  errorInfo?: string | null,
): string | null {
  if (mapped === "success" || mapped === "running") return null;
  const parts = [`云助手状态 ${rawStatus || "Unknown"}`];
  if (exitCode !== null) parts.push(`退出码 ${exitCode}`);
  if (errorCode) parts.push(`ErrorCode ${errorCode}`);
  if (errorInfo) parts.push(errorInfo);
  return mapped === "timeout"
    ? `命令超时：${parts.join(" · ")}`
    : `命令执行失败：${parts.join(" · ")}`;
}

/** 403 / NoPermission 说明 RAM 没授权读云端历史，应降级而不是让整个列表失败。 */
function isCloudPermissionError(error: unknown): boolean {
  if (!(error instanceof BusError)) return false;
  const details = isRecord(error.details) ? error.details : {};
  const status = Number(details.status);
  const code = String(details.code ?? "");
  return (
    status === 403 ||
    /NoPermission|AccessDenied|Forbidden|Unauthorized/i.test(code) ||
    /NoPermission|AccessDenied|Forbidden|Unauthorized/i.test(error.message)
  );
}

function cloudRunId(invokeId: string): string {
  return `${CLOUD_RUN_PREFIX}${invokeId}`;
}

function timeline(view: OpsRunView): number {
  const started = Date.parse(view.started_at);
  return Number.isFinite(started) ? started : 0;
}

export type CloudAssistOptions = {
  audit: OpsAuditStore;
  env?: NodeJS.ProcessEnv;
  /** 固定客户端（测试用）；不传时按凭据创建真实的阿里云客户端。 */
  client?: EcsClient;
  createClient?: (credentials: AliyunCredentials) => EcsClient;
  sleep?: (ms: number) => Promise<void>;
  pollIntervalMs?: number;
  now?: () => Date;
};

const sleepDefault = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export class CloudAssistService {
  private readonly audit: OpsAuditStore;
  private readonly env: NodeJS.ProcessEnv;
  private readonly client?: EcsClient;
  private readonly createClient: (credentials: AliyunCredentials) => EcsClient;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly pollIntervalMs: number;
  private readonly now: () => Date;
  private readonly tasks = new Map<string, Promise<void>>();
  private recoveryAttempts = 0;
  private recoveryTimer?: ReturnType<typeof setTimeout>;

  constructor(options: CloudAssistOptions) {
    this.audit = options.audit;
    this.env = options.env ?? process.env;
    this.client = options.client;
    this.createClient =
      options.createClient ??
      ((credentials) => createAliyunEcsClient(credentials));
    this.sleep = options.sleep ?? sleepDefault;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.now = options.now ?? (() => new Date());
    this.recoverInterruptedRuns();
  }

  /**
   * 预设命令：校验命令 id → 校验凭据 → 写审计 → 后台执行。
   * 命令 id 与凭据错误都在这里同步抛出，HTTP 层能直接给出明确状态码。
   */
  start(actor: PermissionActor, commandIdInput: unknown): OpsRunView {
    const commandId = parseOpsCommandId(commandIdInput);
    const credentials = readAliyunCredentials(this.env);
    const spec = OPS_COMMANDS[commandId];
    const client =
      this.client ??
      this.createClient(credentials);
    return this.startRun(
      actor,
      commandId,
      spec.command,
      spec.timeoutSeconds,
      client,
    );
  }

  /**
   * 自由命令：主人在网页输入的任意 shell 命令。
   * 只校验非空与 base64 后的长度上限，不解析内容、不做白名单或前缀过滤。
   */
  startFree(actor: PermissionActor, commandInput: unknown): OpsRunView {
    const command = parseFreeCommand(commandInput);
    const credentials = readAliyunCredentials(this.env);
    const client =
      this.client ??
      this.createClient(credentials);
    return this.startRun(
      actor,
      FREE_COMMAND_ID,
      command,
      FREE_COMMAND_TIMEOUT_SECONDS,
      client,
    );
  }

  private startRun(
    actor: PermissionActor,
    commandId: string,
    command: string,
    timeoutSeconds: number,
    client: EcsClient,
  ): OpsRunView {
    const runId = `ops_${randomUUID()}`;
    const startedAt = this.now().toISOString();

    this.audit.createOpsRun({
      run_id: runId,
      actor_id: actorId(actor),
      actor_kind: actorKind(actor),
      command_id: commandId,
      command,
      status: "running",
      invoke_id: null,
      exit_code: null,
      output: "",
      error: null,
      started_at: startedAt,
      finished_at: null,
    });

    const task = this.execute(runId, command, timeoutSeconds, client).finally(() => {
      this.tasks.delete(runId);
    });
    this.tasks.set(runId, task);

    return this.view(this.audit.getOpsRun(runId)!);
  }

  get(runId: string): OpsRunView | undefined {
    const row = this.audit.getOpsRun(runId);
    return row ? this.view(row) : undefined;
  }

  /** 审计回看：按时间倒序列出最近的执行记录（含预设与自由命令）。 */
  list(limit = 50): OpsRunView[] {
    const safeLimited = Math.min(Math.max(Math.trunc(limit) || 50, 1), 200);
    return this.audit.listOpsRuns(safeLimited).map((row) => this.view(row));
  }

  /**
   * 合并视图：本地审计记录 + 云控制台/外部直发的命令历史。
   * - 按 invoke_id 去重，本地记录优先（保留是谁发的）；
   * - 云端独有记录标 source=cloud、没有发送人；
   * - 读取云端失败时降级为本地记录，并返回一行可读提示，不抛 500。
   */
  async listMerged(
    limit = 50,
  ): Promise<{ runs: OpsRunView[]; notice: string | null }> {
    const safeLimited = Math.min(Math.max(Math.trunc(limit) || 50, 1), 200);
    const local = this.audit.listOpsRuns(safeLimited).map((row) => this.view(row));

    let client: EcsClient;
    if (this.client) {
      client = this.client;
    } else {
      try {
        client = this.createClient(readAliyunCredentials(this.env));
      } catch {
        return {
          runs: local,
          notice: "未配置阿里云凭据，仅显示本地执行记录。",
        };
      }
    }
    // 测试桩或旧客户端可能没有 DescribeInvocations；跳过云端即可。
    if (!client.describeInvocations) return { runs: local, notice: null };

    let cloudItems: CloudInvocationSummary[];
    try {
      cloudItems = await this.fetchCloudInvocations(client, safeLimited);
    } catch (error) {
      return {
        runs: local,
        notice: isCloudPermissionError(error)
          ? "未授权读取云端历史记录（RAM 策略缺少 ecs:DescribeInvocations）。"
          : `云端历史记录暂时不可用，仅显示本地执行记录：${describeError(error)}`,
      };
    }

    const localInvokeIds = new Set(
      local
        .map((run) => run.invoke_id)
        .filter((invokeId): invokeId is string => Boolean(invokeId)),
    );
    const merged = [...local];
    for (const item of cloudItems) {
      if (!item.invokeId) continue;
      if (
        localInvokeIds.has(item.invokeId) ||
        this.audit.findOpsRunByInvokeId(item.invokeId)
      ) {
        continue;
      }
      const cached = this.audit.getCloudInvocation(item.invokeId);
      // 列表阶段只补命令原文与状态等元数据；完整输出等点开时再取。
      this.audit.upsertCloudInvocation({
        invoke_id: item.invokeId,
        command: item.command,
        status: item.status,
        exit_code: item.exitCode,
        error: null,
        started_at: item.startedAt,
        finished_at: item.finishedAt,
      });
      merged.push(this.cloudSummaryView(item, cached));
      localInvokeIds.add(item.invokeId);
    }

    merged.sort((left, right) => timeline(right) - timeline(left));
    return { runs: merged.slice(0, safeLimited), notice: null };
  }

  /** 云端记录使用 cloud_ 前缀，避免与本地 ops_ 记录冲突。 */
  isCloudRunId(runId: string): boolean {
    return runId.startsWith(CLOUD_RUN_PREFIX);
  }

  /** 详情入口：本地记录走 get，云端独有记录按需要拉取输出并落缓存。 */
  async getCloudRun(runId: string): Promise<OpsRunView | undefined> {
    if (!this.isCloudRunId(runId)) return undefined;
    const invokeId = runId.slice(CLOUD_RUN_PREFIX.length);
    return this.getCloud(invokeId);
  }

  /**
   * 按需读取云端独有记录的完整输出：
   * - 已有终态输出缓存时直接返回，不再请求阿里云；
   * - 否则调用 DescribeInvocationResults，并把结果写回本地库。
   */
  async getCloud(invokeId: string): Promise<OpsRunView | undefined> {
    if (!invokeId) return undefined;
    let cached = this.audit.getCloudInvocation(invokeId);
    if (cached?.output_cached) return this.cloudViewFromRecord(cached);

    let client: EcsClient | undefined;
    try {
      client = this.client ?? this.createClient(readAliyunCredentials(this.env));
    } catch {
      client = undefined;
    }
    if (!client) return cached ? this.cloudViewFromRecord(cached) : undefined;

    // 直接打开详情、库里还没有列表元数据时，补一次命令原文与时间。
    if (!cached && client.describeInvocations) {
      try {
        const found = await client.describeInvocations({
          invokeId,
          maxResults: 10,
        });
        const item =
          found.invocations.find((entry) => entry.invokeId === invokeId) ??
          found.invocations[0];
        if (item) {
          this.audit.upsertCloudInvocation({
            invoke_id: item.invokeId,
            command: item.command,
            status: item.status,
            exit_code: item.exitCode,
            error: null,
            started_at: item.startedAt,
            finished_at: item.finishedAt,
          });
          cached = this.audit.getCloudInvocation(item.invokeId);
        }
      } catch {
        // 元数据失败不影响输出读取，下面仍会尝试 DescribeInvocationResults。
      }
    }

    let snapshot: InvocationSnapshot;
    try {
      snapshot = await client.describeInvocationResults(invokeId);
    } catch {
      // 云端暂时不可用时保留已缓存内容，前端仍能看到列表里的状态。
      return cached ? this.cloudViewFromRecord(cached) : undefined;
    }

    const mapped = mapCloudStatus(snapshot.status, snapshot.exitCode);
    const terminal = mapped !== "running";
    this.audit.upsertCloudInvocation({
      invoke_id: invokeId,
      command: cached?.command ?? "",
      status: snapshot.status,
      exit_code: snapshot.exitCode,
      error: cloudErrorMessage(
        mapped,
        snapshot.status,
        snapshot.exitCode,
        snapshot.errorCode,
        snapshot.errorInfo,
      ),
      started_at: cached?.started_at ?? null,
      finished_at: snapshot.finishedAt ?? cached?.finished_at ?? null,
      output: snapshot.output,
      // 只有终态才永久缓存；执行中下次打开仍会重新拉取。
      output_cached: terminal,
    });
    const updated = this.audit.getCloudInvocation(invokeId);
    return updated ? this.cloudViewFromRecord(updated) : undefined;
  }

  private async fetchCloudInvocations(
    client: EcsClient,
    limit: number,
  ): Promise<CloudInvocationSummary[]> {
    const describe = client.describeInvocations;
    if (!describe) return [];
    const want = Math.min(Math.max(limit, 1), MAX_CLOUD_HISTORY);
    const items: CloudInvocationSummary[] = [];
    let nextToken: string | undefined;
    // 阿里云单页最多 50 条；按 NextToken 翻页，最多 4 页覆盖 100 条。
    for (let page = 0; page < 4 && items.length < want; page += 1) {
      const result = await describe.call(client, {
        maxResults: Math.min(CLOUD_HISTORY_PAGE_SIZE, want - items.length),
        nextToken,
      });
      items.push(...result.invocations);
      if (!result.nextToken || result.nextToken === nextToken) break;
      nextToken = result.nextToken;
    }
    return items.slice(0, want);
  }

  private cloudSummaryView(
    item: CloudInvocationSummary,
    cached: OpsCloudInvocationRecord | undefined,
  ): OpsRunView {
    return this.cloudViewFromRecord({
      invoke_id: item.invokeId,
      command: item.command,
      status: item.status,
      exit_code: item.exitCode,
      output: "",
      error: cloudErrorMessage(
        mapCloudStatus(item.status, item.exitCode),
        item.status,
        item.exitCode,
        item.errorCode,
        item.errorInfo,
      ),
      started_at: item.startedAt,
      finished_at: item.finishedAt,
      output_cached: cached?.output_cached ?? false,
      cached_at: cached?.cached_at ?? "",
    });
  }

  private cloudViewFromRecord(record: OpsCloudInvocationRecord): OpsRunView {
    const status = mapCloudStatus(record.status, record.exit_code);
    const started = record.started_at ? Date.parse(record.started_at) : NaN;
    const finished = record.finished_at ? Date.parse(record.finished_at) : NaN;
    // 终态耗时只认 FinishTime - StartTime；只有仍在执行时才用当前时间推算，
    // 否则回看一条 32 秒的云端命令会显示成“现在 - 开始时间”的几十分钟。
    const ended = Number.isFinite(finished)
      ? finished
      : status === "running"
        ? this.now().getTime()
        : started;
    const elapsed =
      Number.isFinite(started) && Number.isFinite(ended)
        ? Math.max(0, ended - started)
        : 0;
    return {
      run_id: cloudRunId(record.invoke_id),
      actor_id: "",
      actor_kind: "cloud",
      command_id: "cloud",
      command: record.command,
      status,
      invoke_id: record.invoke_id,
      exit_code: record.exit_code,
      output: record.output,
      error: record.error,
      started_at: record.started_at ?? "",
      finished_at: record.finished_at,
      elapsed_ms: elapsed,
      timeout_seconds: 0,
      deadline_at: null,
      source: "cloud",
      output_cached: record.output_cached,
    };
  }

  /** 测试或脚本可以等待某次执行结束；运行中的任务才会被等待。 */
  async waitFor(runId: string): Promise<void> {
    await this.tasks.get(runId);
  }

  /**
   * 重启/部署会打断正在执行命令的总线进程。进程重启后，数据库里仍会留下
   * status=running 的记录和 invoke_id；这里接着用 invoke_id 轮询云助手，
   * 让前端重连后能看到真实结果，而不是永远停在“执行中”。
   *
   * 恢复扫描本身也可能撞上启动瞬间的 SQLITE_BUSY 等临时错误；旧实现直接
   * `catch { return }` 吞掉，之后再无重试，记录就会永远停在 running。这里
   * 改成有限次退避重试，确保扫描失败不会变成“静默放弃”。
   */
  private recoverInterruptedRuns(): void {
    let rows: OpsRunRecord[];
    try {
      rows = this.audit.listRunningOpsRuns();
    } catch {
      this.scheduleRecoveryRetry();
      return;
    }
    this.recoveryAttempts = 0;
    if (rows.length === 0) return;

    let client: EcsClient | undefined;
    try {
      client = this.client ?? this.createClient(readAliyunCredentials(this.env));
    } catch {
      client = undefined;
    }

    for (const row of rows) {
      if (this.tasks.has(row.run_id)) continue;
      if (!client) {
        this.markInterrupted(row.run_id, "缺少阿里云凭据，无法继续查询云助手");
        continue;
      }
      const preset = OPS_COMMANDS[row.command_id as OpsCommandId];
      if (!preset && row.command_id !== FREE_COMMAND_ID) {
        this.markInterrupted(row.run_id, "命令已不存在");
        continue;
      }
      if (!row.command) {
        this.markInterrupted(row.run_id, "审计记录缺少命令原文");
        continue;
      }
      if (!row.invoke_id) {
        this.markInterrupted(row.run_id, "进程重启时命令尚未提交到云助手");
        continue;
      }
      const timeoutSeconds = timeoutFor(row.command_id);
      const deadline = deadlineFor(row.started_at, timeoutSeconds);
      const task = this.pollExisting(
        row.run_id,
        timeoutSeconds,
        client,
        row.invoke_id,
        deadline,
      ).finally(() => {
        this.tasks.delete(row.run_id);
      });
      this.tasks.set(row.run_id, task);
    }
  }

  private scheduleRecoveryRetry(): void {
    if (this.recoveryTimer || this.recoveryAttempts >= MAX_RECOVERY_ATTEMPTS) return;
    this.recoveryAttempts += 1;
    const delay = RECOVERY_RETRY_BASE_MS * this.recoveryAttempts;
    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = undefined;
      this.recoverInterruptedRuns();
    }, delay);
    // 只为补扫，不因为它阻止进程正常退出。
    this.recoveryTimer.unref?.();
  }

  /**
   * 按 invoke_id 向云助手即时查询一次真实状态并回写。
   * - success / failed 是权威终态，不重复查询、不重复写；
   * - timeout / error / running 且已有 invoke_id 时才查询，用于纠正
   *   “服务端已停止等待，但云助手其实已经成功/失败”的旧记录；
   * - 查询失败或没有 invoke_id 时原样返回，前端再显示“结果未知”。
   */
  async refresh(runId: string): Promise<OpsRunView | undefined> {
    const row = this.audit.getOpsRun(runId);
    if (!row) return undefined;
    if (row.status === "success" || row.status === "failed") return this.view(row);
    if (!row.invoke_id) return this.view(row);

    let client: EcsClient | undefined;
    try {
      client = this.client ?? this.createClient(readAliyunCredentials(this.env));
    } catch {
      client = undefined;
    }
    if (!client) return this.view(row);

    const timeoutSeconds = timeoutFor(row.command_id);
    try {
      const snapshot = await client.describeInvocationResults(row.invoke_id);
      this.applySnapshot(
        runId,
        timeoutSeconds,
        snapshot,
        deadlineFor(row.started_at, timeoutSeconds),
      );
    } catch {
      // 查询失败保留原记录，由前端显示“结果未知”作为最后兜底。
    }
    const updated = this.audit.getOpsRun(runId);
    return updated ? this.view(updated) : undefined;
  }

  private markInterrupted(runId: string, reason: string): void {
    this.audit.updateOpsRun(runId, {
      status: "error",
      error: `总线进程已重启，无法继续跟踪本次执行：${reason}`,
      finished_at: this.now().toISOString(),
    });
  }

  private async pollExisting(
    runId: string,
    timeoutSeconds: number,
    client: EcsClient,
    invokeId: string,
    deadline: number,
  ): Promise<void> {
    try {
      await this.poll(runId, timeoutSeconds, client, invokeId, deadline);
    } catch (error) {
      this.audit.updateOpsRun(runId, {
        status: "error",
        error: describeError(error),
        finished_at: this.now().toISOString(),
      });
    }
  }

  private view(row: OpsRunRecord): OpsRunView {
    const started = Date.parse(row.started_at);
    const finished = row.finished_at ? Date.parse(row.finished_at) : NaN;
    // 与云端记录一致：终态用起止时间，只有仍在执行时才用当前时间推算。
    const ended = Number.isFinite(finished)
      ? finished
      : row.status === "running"
        ? this.now().getTime()
        : started;
    const elapsed =
      Number.isFinite(started) && Number.isFinite(ended)
        ? Math.max(0, ended - started)
        : 0;
    const timeoutSeconds = timeoutFor(row.command_id);
    return {
      ...row,
      elapsed_ms: elapsed,
      timeout_seconds: timeoutSeconds,
      deadline_at:
        timeoutSeconds > 0
          ? new Date(deadlineFor(row.started_at, timeoutSeconds)).toISOString()
          : null,
      source: "local",
    };
  }

  private async execute(
    runId: string,
    command: string,
    timeoutSeconds: number,
    client: EcsClient,
  ): Promise<void> {
    const row = this.audit.getOpsRun(runId);
    const deadline = deadlineFor(
      row?.started_at ?? this.now().toISOString(),
      timeoutSeconds,
    );

    try {
      // RunCommand 返回后第一时间把 invoke_id 落库；之后即使命令自身的
      // systemctl restart 杀掉本进程，新进程也能凭这条记录继续查询云助手。
      const invokeId = await client.runCommand(command, timeoutSeconds);
      this.audit.updateOpsRun(runId, { invoke_id: invokeId });
      await this.poll(runId, timeoutSeconds, client, invokeId, deadline);
    } catch (error) {
      this.audit.updateOpsRun(runId, {
        status: "error",
        error: describeError(error),
        finished_at: this.now().toISOString(),
      });
    }
  }

  private async poll(
    runId: string,
    timeoutSeconds: number,
    client: EcsClient,
    invokeId: string,
    deadline: number,
  ): Promise<void> {
    let describeFailures = 0;

    for (;;) {
      let snapshot: InvocationSnapshot;
      try {
        snapshot = await client.describeInvocationResults(invokeId);
        describeFailures = 0;
      } catch (error) {
        describeFailures += 1;
        // 单次网络抖动不判死；连续失败或已到上限才放弃，并留下可读原因。
        if (describeFailures >= MAX_DESCRIBE_FAILURES || this.now().getTime() >= deadline) {
          throw error;
        }
        this.audit.updateOpsRun(runId, {
          status: "running",
          error: `轮询云助手失败，正在重试（${describeFailures}/${MAX_DESCRIBE_FAILURES}）：${describeError(error)}`,
        });
        await this.sleep(this.pollIntervalMs);
        continue;
      }

      const terminal = this.applySnapshot(
        runId,
        timeoutSeconds,
        snapshot,
        deadline,
      );
      if (terminal || this.now().getTime() >= deadline) return;
      await this.sleep(this.pollIntervalMs);
    }
  }

  /**
   * 把一次云助手快照写回审计记录。返回是否已进入终态。
   * 写回本身幂等：值没变就不写，避免恢复任务和前端对账同时命中时重复更新。
   */
  private applySnapshot(
    runId: string,
    timeoutSeconds: number,
    snapshot: InvocationSnapshot,
    deadline: number,
  ): boolean {
    const status = snapshot.status.toLowerCase();
    if (TERMINAL_STATUSES.has(status)) {
      const succeeded = invocationSucceeded(snapshot);
      this.writeIfChanged(runId, {
        status: succeeded ? "success" : status === "timeout" ? "timeout" : "failed",
        exit_code: snapshot.exitCode,
        output: snapshot.output,
        error: succeeded ? null : describeInvocationFailure(snapshot),
        finished_at: snapshot.finishedAt ?? this.now().toISOString(),
      });
      return true;
    }

    if (this.now().getTime() >= deadline) {
      const current = this.audit.getOpsRun(runId);
      if (current && (current.status === "timeout" || current.status === "error")) {
        // 已经判定“停止等待”的记录只补最新输出，不把终态改回 running。
        this.writeIfChanged(runId, { output: snapshot.output });
      } else {
        this.writeIfChanged(runId, {
          status: "timeout",
          output: snapshot.output,
          error: `命令在 ${timeoutSeconds} 秒内未完成，服务端已停止等待（云助手最终状态 ${snapshot.status || "Unknown"}）`,
          finished_at: current?.finished_at ?? this.now().toISOString(),
        });
      }
      return true;
    }

    const current = this.audit.getOpsRun(runId);
    if (current && (current.status === "timeout" || current.status === "error")) {
      // 对账时即使还没到 deadline，也不把“已停止等待”的记录改回执行中。
      this.writeIfChanged(runId, { output: snapshot.output });
      return true;
    }

    this.writeIfChanged(runId, {
      status: "running",
      output: snapshot.output,
      error: null,
    });
    return false;
  }

  private writeIfChanged(runId: string, patch: OpsRunPatch): void {
    const current = this.audit.getOpsRun(runId);
    if (!current) return;
    const record = current as unknown as Record<string, unknown>;
    const changed = Object.entries(patch).some(
      ([key, value]) => record[key] !== value,
    );
    if (changed) this.audit.updateOpsRun(runId, patch);
  }
}
