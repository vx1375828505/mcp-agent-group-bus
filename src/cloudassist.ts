import { createHmac, randomUUID } from "node:crypto";
import { BusError } from "./errors.js";
import { actorKind } from "./permissions.js";
import type { PermissionActor } from "./permissions.js";
import type {
  OpsAuditStore,
  OpsRunPatch,
  OpsRunRecord,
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

export interface EcsClient {
  runCommand(command: string, timeoutSeconds: number): Promise<string>;
  describeInvocationResults(invokeId: string): Promise<InvocationSnapshot>;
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

      const invocation = isRecord(payload.Invocation) ? payload.Invocation : {};
      const results = isRecord(invocation.Results)
        ? invocation.Results.InvocationResult
        : undefined;
      const list = Array.isArray(results) ? results : results ? [results] : [];
      const matched =
        list.find(
          (item) => isRecord(item) && item.InstanceId === credentials.instanceId,
        ) ?? list[0];
      const data = isRecord(matched) ? matched : {};

      const status = String(
        data.InvokeRecordStatus ?? data.InvokeStatus ?? invocation.InvokeStatus ?? "Unknown",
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
        finishedAt:
          typeof data.FinishedTime === "string" ? data.FinishedTime : null,
        errorCode:
          typeof data.ErrorCode === "string" && data.ErrorCode ? data.ErrorCode : null,
        errorInfo:
          typeof data.ErrorInfo === "string" && data.ErrorInfo ? data.ErrorInfo : null,
      };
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
  "cancelled",
  "canceled",
]);

const DEFAULT_POLL_INTERVAL_MS = 1_500;
const POLL_GRACE_MS = 30_000;
const MAX_DESCRIBE_FAILURES = 3;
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
    const ended = row.finished_at ? Date.parse(row.finished_at) : this.now().getTime();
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
