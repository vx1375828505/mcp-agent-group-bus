import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CloudAssistService,
  FREE_COMMAND_ID,
  MAX_FREE_COMMAND_BYTES,
  OPS_COMMANDS,
  createAliyunEcsClient,
  readAliyunCredentials,
} from "../src/cloudassist.js";
import type { EcsClient, FetchLike } from "../src/cloudassist.js";
import { MessageStore, openDatabase } from "../src/db.js";
import { BusError } from "../src/errors.js";
import { createBusHttpServer } from "../src/http.js";
import { HUMAN_AGENT, MessageService } from "../src/service.js";
import type { AgentConfig, BusConfig } from "../src/types.js";
import type { OpsAuditStore } from "../src/types.js";

const agentA: AgentConfig = {
  id: "agent-a",
  name: "Agent A",
  token: "token-agent-a-000001",
};

const CREDS_ENV = {
  ALIYUN_ACCESS_KEY_ID: "test-key-id",
  ALIYUN_ACCESS_KEY_SECRET: "test-key-secret",
  ALIYUN_REGION_ID: "cn-shanghai",
  ALIYUN_INSTANCE_ID: "i-uf6isgfj830rxeuaqde3",
} as NodeJS.ProcessEnv;

const noSleep = async () => undefined;

const successClient = (): EcsClient => {
  let polls = 0;
  return {
    async runCommand() {
      return "inv-test-1";
    },
    async describeInvocationResults() {
      polls += 1;
      if (polls === 1) {
        return {
          status: "Running",
          exitCode: null,
          output: "",
          finishedAt: null,
        };
      }
      return {
        status: "Success",
        exitCode: 0,
        output: "deployed ok\n",
        finishedAt: new Date().toISOString(),
      };
    },
  };
};

/** 真实云助手成功结束时返回 Finished，而不是 Success。 */
const finishedClient = (): EcsClient => ({
  async runCommand() {
    return "inv-finished";
  },
  async describeInvocationResults() {
    return {
      status: "Finished",
      exitCode: 0,
      output: "deployed ok\n",
      finishedAt: new Date().toISOString(),
    };
  },
});

const failingClient = (): EcsClient => ({
  async runCommand() {
    return "inv-failed";
  },
  async describeInvocationResults() {
    return {
      status: "Failed",
      exitCode: 1,
      output: "npm ERR!\n",
      finishedAt: new Date().toISOString(),
      errorCode: "CommandError",
      errorInfo: "script exited with 1",
    };
  },
});

let dir = "";
let store: MessageStore | undefined;
let service: MessageService | undefined;
let server: Server | undefined;
let baseUrl = "";
let config: BusConfig;

function buildConfig(): BusConfig {
  return {
    transport: "http",
    authMode: "none",
    host: "127.0.0.1",
    port: 0,
    dbPath: ":memory:",
    accessKey: undefined,
    agents: [{ ...agentA }],
    defaultAgent: undefined,
    defaultTopic: "general",
    burstLimit: 100,
    burstCooldownMs: 10_000,
    maxRounds: 1000,
    maxBodyBytes: 1024 * 1024,
    pushEnabled: false,
    pushTimeoutMs: 500,
    pushMaxAttempts: 2,
    pushBaseDelayMs: 20,
    pushMaxDelayMs: 50,
    attachmentDir: "./data/attachments",
    attachmentMaxBytes: 10 * 1024 * 1024,
    attachmentRetentionDays: 30,
    attachmentKeepOriginal: false,
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bus-ops-"));
  store = new MessageStore(openDatabase(":memory:"));
  service = new MessageService(store, buildConfig());
  config = buildConfig();
});

afterEach(async () => {
  if (server) {
    const active = server;
    await new Promise<void>((resolve) => {
      active.close(() => resolve());
      active.closeAllConnections();
    });
    server = undefined;
  }
  store?.close();
  store = undefined;
  service = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

async function startServer(cloud: CloudAssistService): Promise<void> {
  server = createBusHttpServer(
    config,
    service!,
    undefined,
    undefined,
    undefined,
    undefined,
    cloud,
  );
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("failed to bind test server");
  baseUrl = `http://127.0.0.1:${address.port}`;
}

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

describe("阿里云凭据", () => {
  it("缺任意一项都报错并列出全部缺失变量，不回落到默认值", () => {
    expect(() => readAliyunCredentials({} as NodeJS.ProcessEnv)).toThrowError(BusError);
    try {
      readAliyunCredentials({
        ALIYUN_ACCESS_KEY_ID: "id",
        ALIYUN_REGION_ID: "cn-shanghai",
      } as NodeJS.ProcessEnv);
    } catch (error) {
      expect(error).toBeInstanceOf(BusError);
      const message = (error as BusError).message;
      expect(message).toContain("ALIYUN_ACCESS_KEY_SECRET");
      expect(message).toContain("ALIYUN_INSTANCE_ID");
      expect((error as BusError).httpStatus).toBe(503);
    }
  });

  it("四个变量齐全时读取成功", () => {
    const credentials = readAliyunCredentials(CREDS_ENV);
    expect(credentials.regionId).toBe("cn-shanghai");
    expect(credentials.instanceId).toBe("i-uf6isgfj830rxeuaqde3");
  });
});

describe("云助手客户端", () => {
  it("RunCommand 带齐参数并解码 Base64 输出", async () => {
    const urls: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      urls.push(url);
      const action = new URL(url).searchParams.get("Action");
      if (action === "RunCommand") {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ InvokeId: "inv-1" }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            Invocation: {
              Results: {
                InvocationResult: [
                  {
                    InstanceId: CREDS_ENV.ALIYUN_INSTANCE_ID,
                    InvokeRecordStatus: "Success",
                    ExitCode: 0,
                    Output: Buffer.from("hello\n").toString("base64"),
                    FinishedTime: "2026-01-01T00:00:01Z",
                  },
                ],
              },
            },
          }),
      };
    };

    const client = createAliyunEcsClient(
      {
        accessKeyId: CREDS_ENV.ALIYUN_ACCESS_KEY_ID!,
        accessKeySecret: CREDS_ENV.ALIYUN_ACCESS_KEY_SECRET!,
        regionId: CREDS_ENV.ALIYUN_REGION_ID!,
        instanceId: CREDS_ENV.ALIYUN_INSTANCE_ID!,
      },
      { fetch: fetchImpl, now: () => new Date("2026-01-01T00:00:00Z") },
    );

    const invokeId = await client.runCommand("echo hello", 30);
    expect(invokeId).toBe("inv-1");

    const runUrl = new URL(urls[0]);
    expect(runUrl.searchParams.get("InstanceId.1")).toBe(CREDS_ENV.ALIYUN_INSTANCE_ID);
    expect(runUrl.searchParams.get("Type")).toBe("RunShellScript");
    // 命令原文只以 base64 传输，避免特殊字符参与 URL/签名拼接。
    expect(runUrl.searchParams.get("CommandContent")).toBe(
      Buffer.from("echo hello", "utf8").toString("base64"),
    );
    expect(runUrl.searchParams.get("ContentEncoding")).toBe("Base64");
    expect(runUrl.searchParams.get("Timeout")).toBe("30");
    expect(runUrl.searchParams.get("RegionId")).toBe("cn-shanghai");
    expect(runUrl.searchParams.get("Signature")).toBeTruthy();

    const snapshot = await client.describeInvocationResults("inv-1");
    expect(snapshot.status).toBe("Success");
    expect(snapshot.exitCode).toBe(0);
    expect(snapshot.output).toBe("hello\n");
  });

  it("带引号、换行、$() 的命令按原字节 base64 传输，不经过 shell 拼接", async () => {
    let captured = "";
    const fetchImpl: FetchLike = async (url) => {
      const parsed = new URL(url);
      if (parsed.searchParams.get("Action") === "RunCommand") {
        captured = parsed.searchParams.get("CommandContent") || "";
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ InvokeId: "inv-special" }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ Invocation: { Results: { InvocationResult: [] } } }),
      };
    };
    const command = `printf '%s\\n' "a b" 'c'\n$(echo sub) \`id\``;
    const client = createAliyunEcsClient(
      {
        accessKeyId: CREDS_ENV.ALIYUN_ACCESS_KEY_ID!,
        accessKeySecret: CREDS_ENV.ALIYUN_ACCESS_KEY_SECRET!,
        regionId: CREDS_ENV.ALIYUN_REGION_ID!,
        instanceId: CREDS_ENV.ALIYUN_INSTANCE_ID!,
      },
      { fetch: fetchImpl, now: () => new Date("2026-01-01T00:00:00Z") },
    );

    await client.runCommand(command, 30);
    expect(captured).toBe(Buffer.from(command, "utf8").toString("base64"));
    expect(Buffer.from(captured, "base64").toString("utf8")).toBe(command);
  });
});

describe("CloudAssistService", () => {
  it("缺凭据时 start 返回明确错误，且不写审计", () => {
    const cloud = new CloudAssistService({
      audit: store!,
      env: {} as NodeJS.ProcessEnv,
    });
    expect(() => cloud.start(HUMAN_AGENT, "deploy")).toThrowError(BusError);
    expect(cloud.get("ops_missing")).toBeUndefined();
    const rows = store!.raw.prepare("SELECT COUNT(*) AS count FROM ops_runs").get() as {
      count: number;
    };
    expect(rows.count).toBe(0);
  });

  it("非法命令 id 在检查凭据之前被拒绝", () => {
    const cloud = new CloudAssistService({
      audit: store!,
      env: {} as NodeJS.ProcessEnv,
    });
    expect(() => cloud.start(HUMAN_AGENT, "rm -rf /")).toThrowError(/unknown ops command/);
    expect(() => cloud.start(HUMAN_AGENT, undefined)).toThrowError(/unknown ops command/);
  });

  it("成功执行后写审计并保留输出与退出码", async () => {
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client: successClient(),
      sleep: noSleep,
      pollIntervalMs: 1,
    });
    const started = cloud.start(HUMAN_AGENT, "deploy");
    expect(started.status).toBe("running");
    expect(started.command).toBe(OPS_COMMANDS.deploy.command);
    expect(started.actor_id).toBe("human");
    expect(started.actor_kind).toBe("human");

    await cloud.waitFor(started.run_id);
    const run = cloud.get(started.run_id)!;
    expect(run.status).toBe("success");
    expect(run.exit_code).toBe(0);
    expect(run.output).toBe("deployed ok\n");
    expect(run.invoke_id).toBe("inv-test-1");
    expect(run.finished_at).toBeTruthy();
    expect(run.elapsed_ms).toBeGreaterThanOrEqual(0);
  });

  it("云助手返回 Finished 也算正常结束，不再一直停在执行中", async () => {
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client: finishedClient(),
      sleep: noSleep,
      pollIntervalMs: 1,
    });
    const started = cloud.start(HUMAN_AGENT, "deploy");

    await cloud.waitFor(started.run_id);
    const run = cloud.get(started.run_id)!;
    expect(run.status).toBe("success");
    expect(run.exit_code).toBe(0);
    expect(run.output).toBe("deployed ok\n");
    expect(run.error).toBeNull();
  });

  it("失败时记录云助手状态、退出码与 ErrorCode", async () => {
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client: failingClient(),
      sleep: noSleep,
      pollIntervalMs: 1,
    });
    const started = cloud.start(HUMAN_AGENT, "deploy");

    await cloud.waitFor(started.run_id);
    const run = cloud.get(started.run_id)!;
    expect(run.status).toBe("failed");
    expect(run.exit_code).toBe(1);
    expect(run.error).toContain("云助手状态 Failed");
    expect(run.error).toContain("退出码 1");
    expect(run.error).toContain("ErrorCode CommandError");
    expect(run.error).toContain("script exited with 1");
    expect(run.output).toBe("npm ERR!\n");
  });

  it("把命令超时与前端可用的最后期限一起返回", async () => {
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client: successClient(),
      sleep: noSleep,
      pollIntervalMs: 1,
    });
    const started = cloud.start(HUMAN_AGENT, "deploy");
    expect(started.timeout_seconds).toBe(OPS_COMMANDS.deploy.timeoutSeconds);
    expect(started.deadline_at).toBeTruthy();
    const span =
      Date.parse(started.deadline_at!) - Date.parse(started.started_at);
    // 服务端轮询上限 = 命令超时 + 30 秒宽限，前端按同一 deadline 停止等待。
    expect(span).toBe((OPS_COMMANDS.deploy.timeoutSeconds + 30) * 1000);

    await cloud.waitFor(started.run_id);
  });

  it("进程重启后接着用 invoke_id 恢复中断的执行", async () => {
    const runId = "ops_resume_1";
    store!.createOpsRun({
      run_id: runId,
      actor_id: "human",
      actor_kind: "human",
      command_id: "restart",
      command: OPS_COMMANDS.restart.command,
      status: "running",
      invoke_id: "inv-resume",
      exit_code: null,
      output: "",
      error: null,
      started_at: new Date(Date.now() - 1_000).toISOString(),
      finished_at: null,
    });

    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client: finishedClient(),
      sleep: noSleep,
      pollIntervalMs: 1,
    });

    await cloud.waitFor(runId);
    const run = cloud.get(runId)!;
    expect(run.status).toBe("success");
    expect(run.output).toBe("deployed ok\n");
    expect(run.invoke_id).toBe("inv-resume");
  });

  it("执行中进程被杀后，重启服务会按已落库的 invoke_id 补写成功结果", async () => {
    const dbFile = join(dir, "ops-recovery.db");
    const firstStore = new MessageStore(openDatabase(dbFile));
    const first = new CloudAssistService({
      audit: firstStore,
      env: CREDS_ENV,
      client: {
        async runCommand() {
          return "inv-killed";
        },
        async describeInvocationResults() {
          return {
            status: "Running",
            exitCode: null,
            output: "",
            finishedAt: null,
          };
        },
      },
      // 模拟进程在轮询中途被杀：这个 sleep 永不返回，后续不会再写库。
      sleep: () => new Promise<void>(() => undefined),
      pollIntervalMs: 1,
    });

    const started = first.start(HUMAN_AGENT, "deploy");
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (firstStore.getOpsRun(started.run_id)?.invoke_id === "inv-killed") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const killedRow = firstStore.getOpsRun(started.run_id)!;
    expect(killedRow.status).toBe("running");
    // RunCommand 返回后立刻落库，进程被杀也不丢 invoke_id。
    expect(killedRow.invoke_id).toBe("inv-killed");
    firstStore.close();

    const secondStore = new MessageStore(openDatabase(dbFile));
    const second = new CloudAssistService({
      audit: secondStore,
      env: CREDS_ENV,
      client: finishedClient(),
      sleep: noSleep,
      pollIntervalMs: 1,
    });

    await second.waitFor(started.run_id);
    const run = second.get(started.run_id)!;
    expect(run.status).toBe("success");
    expect(run.invoke_id).toBe("inv-killed");
    expect(run.exit_code).toBe(0);
    expect(run.output).toBe("deployed ok\n");
    expect(run.finished_at).toBeTruthy();
    secondStore.close();
  });

  it("自重启后按真实云助手响应（Invocation.InvocationResults）恢复终态，不再停在执行中", async () => {
    const runId = "ops_resume_real_shape";
    store!.createOpsRun({
      run_id: runId,
      actor_id: "human",
      actor_kind: "human",
      command_id: FREE_COMMAND_ID,
      command: "cd /opt/mcp-agent-group-bus && systemctl restart mcp-agent-group-bus",
      status: "running",
      invoke_id: "t-real-shape",
      exit_code: null,
      output: "",
      error: null,
      started_at: new Date(Date.now() - 20_000).toISOString(),
      finished_at: null,
    });

    // 与阿里云真实响应一致：单实例结果在 Invocation.InvocationResults 下。
    const fetchImpl: FetchLike = async (url) => {
      const action = new URL(url).searchParams.get("Action");
      if (action !== "DescribeInvocationResults") {
        throw new Error(`unexpected action ${action}`);
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            RequestId: "req-real-shape",
            Invocation: {
              PageSize: 1,
              PageNumber: 1,
              TotalCount: 1,
              InvocationResults: {
                InvocationResult: [
                  {
                    InstanceId: CREDS_ENV.ALIYUN_INSTANCE_ID,
                    InvocationStatus: "Success",
                    InvokeRecordStatus: "Finished",
                    ExitCode: 0,
                    Output: Buffer.from("deployed ok\n").toString("base64"),
                    StartTime: "2026-12-05T10:21:10Z",
                    FinishedTime: "2026-12-05T10:21:42Z",
                  },
                ],
              },
            },
          }),
      };
    };
    const client = createAliyunEcsClient(
      {
        accessKeyId: CREDS_ENV.ALIYUN_ACCESS_KEY_ID!,
        accessKeySecret: CREDS_ENV.ALIYUN_ACCESS_KEY_SECRET!,
        regionId: CREDS_ENV.ALIYUN_REGION_ID!,
        instanceId: CREDS_ENV.ALIYUN_INSTANCE_ID!,
      },
      { fetch: fetchImpl },
    );

    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client,
      sleep: noSleep,
      pollIntervalMs: 1,
    });

    await cloud.waitFor(runId);
    const run = cloud.get(runId)!;
    // 修复前响应层级取错会读成 Unknown，状态一直是“执行中”、输出为空。
    expect(run.status).toBe("success");
    expect(run.exit_code).toBe(0);
    expect(run.output).toBe("deployed ok\n");
    expect(run.finished_at).toBe("2026-12-05T10:21:42Z");
  });

  it("启动恢复扫描遇到临时数据库错误会重试，不会静默放弃", async () => {
    const runId = "ops_recovery_retry";
    store!.createOpsRun({
      run_id: runId,
      actor_id: "human",
      actor_kind: "human",
      command_id: "restart",
      command: OPS_COMMANDS.restart.command,
      status: "running",
      invoke_id: "inv-retry",
      exit_code: null,
      output: "",
      error: null,
      started_at: new Date(Date.now() - 1_000).toISOString(),
      finished_at: null,
    });

    let failures = 1;
    const flakyAudit: OpsAuditStore = {
      createOpsRun: (run) => store!.createOpsRun(run),
      updateOpsRun: (id, patch) => store!.updateOpsRun(id, patch),
      getOpsRun: (id) => store!.getOpsRun(id),
      listRunningOpsRuns: () => {
        if (failures > 0) {
          failures -= 1;
          throw new Error("SQLITE_BUSY");
        }
        return store!.listRunningOpsRuns();
      },
      listOpsRuns: (limit) => store!.listOpsRuns(limit),
    };

    const cloud = new CloudAssistService({
      audit: flakyAudit,
      env: CREDS_ENV,
      client: finishedClient(),
      sleep: noSleep,
      pollIntervalMs: 1,
    });

    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (store!.getOpsRun(runId)?.status === "success") break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const run = store!.getOpsRun(runId)!;
    expect(run.status).toBe("success");
    expect(run.output).toBe("deployed ok\n");
    expect(failures).toBe(0);
    // 恢复任务已结束，避免测试结束时还有后台轮询。
    await cloud.waitFor(runId);
  });

  it("对账接口按 invoke_id 把已超时记录纠正为成功，终态不重复写", async () => {
    const runId = "ops_reconcile_timeout";
    store!.createOpsRun({
      run_id: runId,
      actor_id: "human",
      actor_kind: "human",
      command_id: "deploy",
      command: OPS_COMMANDS.deploy.command,
      status: "timeout",
      invoke_id: "inv-reconcile",
      exit_code: null,
      output: "",
      error: "命令在 900 秒内未完成，服务端已停止等待",
      started_at: new Date(Date.now() - 5_000).toISOString(),
      finished_at: new Date().toISOString(),
    });

    let calls = 0;
    const client: EcsClient = {
      async runCommand() {
        return "unused";
      },
      async describeInvocationResults(invokeId) {
        calls += 1;
        expect(invokeId).toBe("inv-reconcile");
        return {
          status: "Finished",
          exitCode: 0,
          output: "deployed ok\n",
          finishedAt: "2026-12-05T08:46:30Z",
        };
      },
    };
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client,
      sleep: noSleep,
      pollIntervalMs: 1,
    });

    const refreshed = await cloud.refresh(runId);
    expect(refreshed?.status).toBe("success");
    expect(refreshed?.exit_code).toBe(0);
    expect(refreshed?.output).toBe("deployed ok\n");
    expect(refreshed?.finished_at).toBe("2026-12-05T08:46:30Z");
    expect(refreshed?.error).toBeNull();
    expect(calls).toBe(1);

    // success 是权威终态，再次对账不再查询、不重复写。
    const again = await cloud.refresh(runId);
    expect(again?.status).toBe("success");
    expect(calls).toBe(1);
  });

  it("对账查到仍在运行时保留原超时状态，不把记录改回执行中", async () => {
    const runId = "ops_reconcile_still_running";
    store!.createOpsRun({
      run_id: runId,
      actor_id: "human",
      actor_kind: "human",
      command_id: "restart",
      command: OPS_COMMANDS.restart.command,
      status: "timeout",
      invoke_id: "inv-still-running",
      exit_code: null,
      output: "",
      error: "命令在 120 秒内未完成，服务端已停止等待",
      started_at: new Date(Date.now() - 200_000).toISOString(),
      finished_at: new Date(Date.now() - 1_000).toISOString(),
    });

    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client: {
        async runCommand() {
          return "unused";
        },
        async describeInvocationResults() {
          return {
            status: "Running",
            exitCode: null,
            output: "still working\n",
            finishedAt: null,
          };
        },
      },
      sleep: noSleep,
      pollIntervalMs: 1,
    });

    const refreshed = await cloud.refresh(runId);
    expect(refreshed?.status).toBe("timeout");
    expect(refreshed?.output).toBe("still working\n");
  });

  it("进程重启时还没拿到 invoke_id 的执行标记为可读的出错原因", () => {
    const runId = "ops_resume_no_invoke";
    store!.createOpsRun({
      run_id: runId,
      actor_id: "human",
      actor_kind: "human",
      command_id: "restart",
      command: OPS_COMMANDS.restart.command,
      status: "running",
      invoke_id: null,
      exit_code: null,
      output: "",
      error: null,
      started_at: new Date().toISOString(),
      finished_at: null,
    });

    new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client: finishedClient(),
      sleep: noSleep,
      pollIntervalMs: 1,
    });

    const run = store!.getOpsRun(runId)!;
    expect(run.status).toBe("error");
    expect(run.error).toContain("总线进程已重启");
    expect(run.finished_at).toBeTruthy();
  });

  it("DescribeInvocationResults 短暂失败会重试而不是立刻判死", async () => {
    let calls = 0;
    const flaky: EcsClient = {
      async runCommand() {
        return "inv-flaky";
      },
      async describeInvocationResults() {
        calls += 1;
        if (calls < 3) throw new Error("network blip");
        return {
          status: "Finished",
          exitCode: 0,
          output: "ok\n",
          finishedAt: new Date().toISOString(),
        };
      },
    };
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client: flaky,
      sleep: noSleep,
      pollIntervalMs: 1,
    });
    const started = cloud.start(HUMAN_AGENT, "status");
    await cloud.waitFor(started.run_id);
    const run = cloud.get(started.run_id)!;
    expect(run.status).toBe("success");
    expect(calls).toBe(3);
  });

  it("自由命令原样执行，审计记录命令原文、执行人、退出码与完整输出", async () => {
    const captured: Array<{ command: string; timeout: number }> = [];
    const bigOutput = "x".repeat(70 * 1024);
    const client: EcsClient = {
      async runCommand(command, timeoutSeconds) {
        captured.push({ command, timeout: timeoutSeconds });
        return "inv-free";
      },
      async describeInvocationResults() {
        return {
          status: "Finished",
          exitCode: 0,
          output: bigOutput,
          finishedAt: new Date().toISOString(),
        };
      },
    };
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client,
      sleep: noSleep,
      pollIntervalMs: 1,
    });
    const command = `set -e\nprintf '%s\\n' "hello world" 'a b'\nls -la /tmp`;
    const started = cloud.startFree(HUMAN_AGENT, command);
    expect(started.command_id).toBe(FREE_COMMAND_ID);
    expect(started.command).toBe(command);
    expect(started.actor_id).toBe("human");
    expect(started.status).toBe("running");

    await cloud.waitFor(started.run_id);
    const run = cloud.get(started.run_id)!;
    expect(captured).toEqual([{ command, timeout: 600 }]);
    expect(run.status).toBe("success");
    expect(run.exit_code).toBe(0);
    expect(run.command).toBe(command);
    expect(run.actor_id).toBe("human");
    expect(run.actor_kind).toBe("human");
    expect(run.output).toBe(bigOutput);
    expect(run.error).toBeNull();
    expect(run.started_at).toBeTruthy();
  });

  it("自由命令不做白名单或前缀过滤，rm 也会直接提交", async () => {
    const commands: string[] = [];
    const client: EcsClient = {
      async runCommand(command) {
        commands.push(command);
        return "inv-rm";
      },
      async describeInvocationResults() {
        return {
          status: "Finished",
          exitCode: 0,
          output: "",
          finishedAt: new Date().toISOString(),
        };
      },
    };
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client,
      sleep: noSleep,
      pollIntervalMs: 1,
    });
    const command = "rm -f /tmp/bus-free-command-test";
    const started = cloud.startFree(HUMAN_AGENT, command);
    await cloud.waitFor(started.run_id);
    expect(commands).toEqual([command]);
    expect(cloud.get(started.run_id)!.status).toBe("success");
  });

  it("自由命令为空或超过长度上限时拒绝，且不写审计", () => {
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client: successClient(),
      sleep: noSleep,
      pollIntervalMs: 1,
    });
    expect(() => cloud.startFree(HUMAN_AGENT, "   \n")).toThrowError(BusError);
    expect(() =>
      cloud.startFree(HUMAN_AGENT, "a".repeat(MAX_FREE_COMMAND_BYTES + 1)),
    ).toThrowError(/命令过长/);
    const rows = store!.raw.prepare("SELECT COUNT(*) AS count FROM ops_runs").get() as {
      count: number;
    };
    expect(rows.count).toBe(0);
  });

  it("审计列表按时间倒序返回预设与自由命令", async () => {
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client: finishedClient(),
      sleep: noSleep,
      pollIntervalMs: 1,
    });
    const first = cloud.start(HUMAN_AGENT, "status");
    await cloud.waitFor(first.run_id);
    const second = cloud.startFree(HUMAN_AGENT, "echo free");
    await cloud.waitFor(second.run_id);

    const runs = cloud.list(50);
    expect(runs.length).toBeGreaterThanOrEqual(2);
    expect(runs[0].run_id).toBe(second.run_id);
    expect(runs[0].command_id).toBe(FREE_COMMAND_ID);
    expect(runs.some((run) => run.run_id === first.run_id)).toBe(true);
  });
});

describe("云控制台执行历史", () => {
  const localRun = (runId = "ops_merge_local") => ({
    run_id: runId,
    actor_id: "human",
    actor_kind: "human",
    command_id: "deploy",
    command: "local deploy",
    status: "success" as const,
    invoke_id: "inv-shared",
    exit_code: 0,
    output: "local output\n",
    error: null,
    started_at: "2026-12-05T08:00:00.000Z",
    finished_at: "2026-12-05T08:00:05.000Z",
  });

  it("DescribeInvocations 解码命令原文并支持 NextToken 翻页", async () => {
    const urls: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      urls.push(url);
      const parsed = new URL(url);
      if (parsed.searchParams.get("Action") !== "DescribeInvocations") {
        throw new Error(`unexpected action ${parsed.searchParams.get("Action")}`);
      }
      const token = parsed.searchParams.get("NextToken");
      const invocation = token
        ? {
            InvokeId: "inv-page-2",
            CommandContent: Buffer.from("systemctl status nginx").toString("base64"),
            InvokeStatus: "Failed",
            ExitCode: 3,
            StartTime: "2026-12-05T09:00:00Z",
            EndTime: "2026-12-05T09:00:01Z",
          }
        : {
            InvokeId: "inv-page-1",
            CommandContent: Buffer.from("echo first").toString("base64"),
            InvokeStatus: "Finished",
            ExitCode: 0,
            StartTime: "2026-12-05T08:00:00Z",
            EndTime: "2026-12-05T08:00:02Z",
          };
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            Invocations: { Invocation: [invocation] },
            NextToken: token ? "" : "next-page",
          }),
      };
    };
    const client = createAliyunEcsClient(
      {
        accessKeyId: CREDS_ENV.ALIYUN_ACCESS_KEY_ID!,
        accessKeySecret: CREDS_ENV.ALIYUN_ACCESS_KEY_SECRET!,
        regionId: CREDS_ENV.ALIYUN_REGION_ID!,
        instanceId: CREDS_ENV.ALIYUN_INSTANCE_ID!,
      },
      { fetch: fetchImpl, now: () => new Date("2026-12-05T00:00:00Z") },
    );

    const first = await client.describeInvocations!({ maxResults: 1 });
    expect(first.invocations[0]).toMatchObject({
      invokeId: "inv-page-1",
      command: "echo first",
      status: "Finished",
      exitCode: 0,
    });
    expect(first.nextToken).toBe("next-page");
    const firstUrl = new URL(urls[0]);
    expect(firstUrl.searchParams.get("InstanceId.1")).toBe(
      CREDS_ENV.ALIYUN_INSTANCE_ID,
    );
    expect(firstUrl.searchParams.get("MaxResults")).toBe("1");

    const second = await client.describeInvocations!({
      maxResults: 1,
      nextToken: first.nextToken ?? undefined,
    });
    expect(second.invocations[0]).toMatchObject({
      invokeId: "inv-page-2",
      command: "systemctl status nginx",
      status: "Failed",
      exitCode: 3,
    });
    expect(new URL(urls[1]).searchParams.get("NextToken")).toBe("next-page");
  });

  it("合并本地与云端记录：按 invoke_id 去重，云端独有记录标来源且无发送人", async () => {
    store!.createOpsRun(localRun());
    let resultsCalls = 0;
    let describeCalls = 0;
    const client: EcsClient = {
      async runCommand() {
        throw new Error("not used");
      },
      async describeInvocationResults() {
        resultsCalls += 1;
        throw new Error("列表阶段不应拉取输出");
      },
      async describeInvocations() {
        describeCalls += 1;
        return {
          invocations: [
            {
              invokeId: "inv-shared",
              command: "cloud duplicate",
              status: "Finished",
              exitCode: 0,
              startedAt: "2026-12-05T08:00:01.000Z",
              finishedAt: "2026-12-05T08:00:06.000Z",
              errorCode: null,
              errorInfo: null,
            },
            {
              invokeId: "inv-external",
              command: "apt-get update && apt-get install -y nginx",
              status: "Failed",
              exitCode: 2,
              startedAt: "2026-12-05T07:00:00.000Z",
              finishedAt: "2026-12-05T07:00:09.000Z",
              errorCode: "CommandError",
              errorInfo: "exit status 2",
            },
          ],
          nextToken: null,
        };
      },
    };
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client,
      sleep: noSleep,
      pollIntervalMs: 1,
    });

    const { runs, notice } = await cloud.listMerged(50);
    expect(notice).toBeNull();
    expect(describeCalls).toBe(1);
    // 列表阶段不拉完整输出。
    expect(resultsCalls).toBe(0);

    const shared = runs.filter((run) => run.invoke_id === "inv-shared");
    expect(shared).toHaveLength(1);
    expect(shared[0].source).toBe("local");
    expect(shared[0].actor_id).toBe("human");
    expect(shared[0].command).toBe("local deploy");
    expect(shared[0].output).toBe("local output\n");

    const external = runs.find((run) => run.invoke_id === "inv-external")!;
    expect(external).toBeTruthy();
    expect(external.source).toBe("cloud");
    expect(external.actor_id).toBe("");
    expect(external.run_id).toBe("cloud_inv-external");
    expect(external.status).toBe("failed");
    expect(external.exit_code).toBe(2);
    expect(external.command).toBe("apt-get update && apt-get install -y nginx");
    expect(external.started_at).toBe("2026-12-05T07:00:00.000Z");
    expect(external.elapsed_ms).toBe(9_000);
    // 云端元数据已落本地缓存，但输出仍未缓存。
    const cached = store!.getCloudInvocation("inv-external")!;
    expect(cached.output).toBe("");
    expect(cached.output_cached).toBe(false);
  });

  it("云端完成记录按 FinishTime − StartTime 计算耗时，而不是现在减开始时间", async () => {
    // 现在距离开始约 44 分钟；真实执行只有 32 秒。
    const now = new Date("2026-12-05T09:14:48.000Z");
    const fetchImpl: FetchLike = async (url) => {
      const action = new URL(url).searchParams.get("Action");
      if (action !== "DescribeInvocations") {
        throw new Error(`unexpected action ${action}`);
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            Invocations: {
              Invocation: [
                {
                  InvokeId: "inv-finish-time",
                  CommandContent: Buffer.from("apt-get update").toString("base64"),
                  InvocationStatus: "Success",
                  InvokeInstances: {
                    InvokeInstance: [
                      {
                        InstanceId: CREDS_ENV.ALIYUN_INSTANCE_ID,
                        InvocationStatus: "Success",
                        ExitCode: 0,
                        StartTime: "2026-12-05T08:30:00Z",
                        FinishTime: "2026-12-05T08:30:32Z",
                      },
                    ],
                  },
                },
              ],
            },
          }),
      };
    };
    const client = createAliyunEcsClient(
      {
        accessKeyId: CREDS_ENV.ALIYUN_ACCESS_KEY_ID!,
        accessKeySecret: CREDS_ENV.ALIYUN_ACCESS_KEY_SECRET!,
        regionId: CREDS_ENV.ALIYUN_REGION_ID!,
        instanceId: CREDS_ENV.ALIYUN_INSTANCE_ID!,
      },
      { fetch: fetchImpl, now: () => now },
    );
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client,
      sleep: noSleep,
      pollIntervalMs: 1,
      now: () => now,
    });

    const { runs } = await cloud.listMerged(50);
    const entry = runs.find((run) => run.invoke_id === "inv-finish-time")!;
    expect(entry.status).toBe("success");
    expect(entry.started_at).toBe("2026-12-05T08:30:00Z");
    expect(entry.finished_at).toBe("2026-12-05T08:30:32Z");
    expect(entry.elapsed_ms).toBe(32_000);
  });

  it("仍在执行的记录耗时随刷新增长，而不是固定不变", async () => {
    let now = new Date("2026-12-05T08:00:05.000Z");
    const client: EcsClient = {
      async runCommand() {
        throw new Error("not used");
      },
      async describeInvocationResults() {
        throw new Error("not used");
      },
      async describeInvocations() {
        return {
          invocations: [
            {
              invokeId: "inv-cloud-running",
              command: "sleep 30",
              status: "Running",
              exitCode: null,
              startedAt: "2026-12-05T08:00:00.000Z",
              finishedAt: null,
              errorCode: null,
              errorInfo: null,
            },
          ],
          nextToken: null,
        };
      },
    };
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client,
      sleep: noSleep,
      pollIntervalMs: 1,
      now: () => now,
    });

    const first = (await cloud.listMerged(10)).runs.find(
      (run) => run.invoke_id === "inv-cloud-running",
    )!;
    expect(first.status).toBe("running");
    expect(first.elapsed_ms).toBe(5_000);

    now = new Date("2026-12-05T08:00:12.000Z");
    const second = (await cloud.listMerged(10)).runs.find(
      (run) => run.invoke_id === "inv-cloud-running",
    )!;
    expect(second.elapsed_ms).toBe(12_000);
  });

  it("本地执行中记录耗时随刷新增长，终态后固定为起止时间差", () => {
    let now = new Date("2026-12-05T08:00:08.000Z");
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client: finishedClient(),
      sleep: noSleep,
      pollIntervalMs: 1,
      now: () => now,
    });
    store!.createOpsRun({
      run_id: "ops_local_elapsed",
      actor_id: "human",
      actor_kind: "human",
      command_id: FREE_COMMAND_ID,
      command: "sleep 30",
      status: "running",
      invoke_id: "inv-local-elapsed",
      exit_code: null,
      output: "",
      error: null,
      started_at: "2026-12-05T08:00:00.000Z",
      finished_at: null,
    });
    expect(cloud.get("ops_local_elapsed")!.elapsed_ms).toBe(8_000);

    now = new Date("2026-12-05T08:00:21.000Z");
    expect(cloud.get("ops_local_elapsed")!.elapsed_ms).toBe(21_000);

    store!.updateOpsRun("ops_local_elapsed", {
      status: "success",
      finished_at: "2026-12-05T08:00:30.000Z",
    });
    // 终态后不再随 now 增长。
    now = new Date("2026-12-05T09:00:00.000Z");
    expect(cloud.get("ops_local_elapsed")!.elapsed_ms).toBe(30_000);
  });

  it("DescribeInvocations 403 时降级为本地记录并给出可读提示", async () => {
    store!.createOpsRun(localRun("ops_denied_local"));
    const client: EcsClient = {
      async runCommand() {
        throw new Error("not used");
      },
      async describeInvocationResults() {
        throw new Error("not used");
      },
      async describeInvocations() {
        throw new BusError(
          "INTERNAL",
          "Aliyun DescribeInvocations failed: NoPermission: not authorized",
          502,
          { status: 403, code: "NoPermission" },
        );
      },
    };
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client,
      sleep: noSleep,
      pollIntervalMs: 1,
    });

    const { runs, notice } = await cloud.listMerged(50);
    expect(runs.map((run) => run.run_id)).toEqual(["ops_denied_local"]);
    expect(runs[0].source).toBe("local");
    expect(notice).toContain("未授权读取云端历史记录");
  });

  it("云端独有记录点开时才拉输出，终态结果写入本地缓存后不再请求阿里云", async () => {
    let resultsCalls = 0;
    const client: EcsClient = {
      async runCommand() {
        throw new Error("not used");
      },
      async describeInvocations() {
        return {
          invocations: [
            {
              invokeId: "inv-cloud-only",
              command: "cat /etc/os-release",
              status: "Finished",
              exitCode: 0,
              startedAt: "2026-12-05T06:00:00.000Z",
              finishedAt: "2026-12-05T06:00:03.000Z",
              errorCode: null,
              errorInfo: null,
            },
          ],
          nextToken: null,
        };
      },
      async describeInvocationResults(invokeId) {
        resultsCalls += 1;
        expect(invokeId).toBe("inv-cloud-only");
        return {
          status: "Finished",
          exitCode: 0,
          output: "Ubuntu 24.04 LTS\n",
          finishedAt: "2026-12-05T06:00:03.000Z",
        };
      },
    };
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client,
      sleep: noSleep,
      pollIntervalMs: 1,
    });

    const listed = await cloud.listMerged(50);
    const entry = listed.runs.find((run) => run.invoke_id === "inv-cloud-only")!;
    expect(entry.output).toBe("");
    expect(entry.output_cached).toBe(false);
    expect(resultsCalls).toBe(0);

    const detail = await cloud.getCloudRun("cloud_inv-cloud-only");
    expect(detail?.source).toBe("cloud");
    expect(detail?.output).toBe("Ubuntu 24.04 LTS\n");
    expect(detail?.output_cached).toBe(true);
    expect(detail?.command).toBe("cat /etc/os-release");
    expect(resultsCalls).toBe(1);

    // 再次打开走本地缓存，不再请求阿里云。
    const again = await cloud.getCloudRun("cloud_inv-cloud-only");
    expect(again?.output).toBe("Ubuntu 24.04 LTS\n");
    expect(resultsCalls).toBe(1);

    // 换一个客户端模拟服务重启：缓存仍在，输出照常可见。
    const restarted = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client: {
        async runCommand() {
          throw new Error("not used");
        },
        async describeInvocationResults() {
          throw new Error("offline");
        },
      },
      sleep: noSleep,
      pollIntervalMs: 1,
    });
    const fromCache = await restarted.getCloudRun("cloud_inv-cloud-only");
    expect(fromCache?.output).toBe("Ubuntu 24.04 LTS\n");
    expect(resultsCalls).toBe(1);
  });
});

describe("HTTP 运维接口", () => {
  it("agent 调用预设、自由命令与审计查询都返回 403", async () => {
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client: successClient(),
      sleep: noSleep,
      pollIntervalMs: 1,
    });
    await startServer(cloud);

    const runResponse = await fetch(`${baseUrl}/api/ops/run`, {
      method: "POST",
      headers: { ...bearer(agentA.token), "content-type": "application/json" },
      body: JSON.stringify({ id: "deploy" }),
    });
    expect(runResponse.status).toBe(403);

    const freeResponse = await fetch(`${baseUrl}/api/ops/command`, {
      method: "POST",
      headers: { ...bearer(agentA.token), "content-type": "application/json" },
      body: JSON.stringify({ command: "id" }),
    });
    expect(freeResponse.status).toBe(403);

    const readResponse = await fetch(`${baseUrl}/api/ops/runs/ops_anything`, {
      headers: bearer(agentA.token),
    });
    expect(readResponse.status).toBe(403);

    const listResponse = await fetch(`${baseUrl}/api/ops/runs`, {
      headers: bearer(agentA.token),
    });
    expect(listResponse.status).toBe(403);

    const rows = store!.raw.prepare("SELECT COUNT(*) AS count FROM ops_runs").get() as {
      count: number;
    };
    expect(rows.count).toBe(0);
  });

  it("human 缺凭据时返回 503 并列出缺失变量", async () => {
    const cloud = new CloudAssistService({
      audit: store!,
      env: {} as NodeJS.ProcessEnv,
    });
    await startServer(cloud);

    const response = await fetch(`${baseUrl}/api/ops/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "deploy" }),
    });
    expect(response.status).toBe(503);
    const payload = (await response.json()) as { error?: { message?: string } };
    expect(payload.error?.message).toContain("ALIYUN_ACCESS_KEY_ID");
  });

  it("human 传非法命令 id 返回 400", async () => {
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client: successClient(),
      sleep: noSleep,
      pollIntervalMs: 1,
    });
    await startServer(cloud);

    const response = await fetch(`${baseUrl}/api/ops/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "rm -rf" }),
    });
    expect(response.status).toBe(400);
    const payload = (await response.json()) as { error?: { code?: string } };
    expect(payload.error?.code).toBe("INVALID_ARGUMENT");
  });

  it("human 只能传 id，不能夹带命令内容", async () => {
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client: successClient(),
      sleep: noSleep,
      pollIntervalMs: 1,
    });
    await startServer(cloud);

    const response = await fetch(`${baseUrl}/api/ops/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "deploy", command: "rm -rf /" }),
    });
    expect(response.status).toBe(400);
  });

  it("human 执行后可轮询到输出与退出码", async () => {
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client: successClient(),
      sleep: noSleep,
      pollIntervalMs: 1,
    });
    await startServer(cloud);

    const started = await fetch(`${baseUrl}/api/ops/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "status" }),
    });
    expect(started.status).toBe(202);
    const startedPayload = (await started.json()) as {
      run: { run_id: string; command: string };
    };
    expect(startedPayload.run.command).toBe(OPS_COMMANDS.status.command);

    await cloud.waitFor(startedPayload.run.run_id);

    const polled = await fetch(
      `${baseUrl}/api/ops/runs/${encodeURIComponent(startedPayload.run.run_id)}`,
    );
    expect(polled.status).toBe(200);
    const payload = (await polled.json()) as {
      run: {
        status: string;
        exit_code: number;
        output: string;
        timeout_seconds: number;
        deadline_at: string | null;
      };
    };
    expect(payload.run.status).toBe("success");
    expect(payload.run.exit_code).toBe(0);
    expect(payload.run.output).toBe("deployed ok\n");
    expect(payload.run.timeout_seconds).toBe(OPS_COMMANDS.status.timeoutSeconds);
    expect(payload.run.deadline_at).toBeTruthy();

    const missing = await fetch(`${baseUrl}/api/ops/runs/ops_not_found`);
    expect(missing.status).toBe(404);
  });

  it("human 可调用对账接口纠正超时记录，agent 调用返回 403", async () => {
    const runId = "ops_http_refresh";
    store!.createOpsRun({
      run_id: runId,
      actor_id: "human",
      actor_kind: "human",
      command_id: "deploy",
      command: OPS_COMMANDS.deploy.command,
      status: "timeout",
      invoke_id: "inv-http-refresh",
      exit_code: null,
      output: "",
      error: "命令在 900 秒内未完成，服务端已停止等待",
      started_at: new Date(Date.now() - 5_000).toISOString(),
      finished_at: new Date().toISOString(),
    });
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client: finishedClient(),
      sleep: noSleep,
      pollIntervalMs: 1,
    });
    await startServer(cloud);

    const denied = await fetch(
      `${baseUrl}/api/ops/runs/${encodeURIComponent(runId)}/refresh`,
      { method: "POST", headers: bearer(agentA.token) },
    );
    expect(denied.status).toBe(403);

    const methodNotAllowed = await fetch(
      `${baseUrl}/api/ops/runs/${encodeURIComponent(runId)}/refresh`,
    );
    expect(methodNotAllowed.status).toBe(405);

    const reconciled = await fetch(
      `${baseUrl}/api/ops/runs/${encodeURIComponent(runId)}/refresh`,
      { method: "POST" },
    );
    expect(reconciled.status).toBe(200);
    const payload = (await reconciled.json()) as {
      run: { status: string; exit_code: number; output: string };
    };
    expect(payload.run.status).toBe("success");
    expect(payload.run.exit_code).toBe(0);
    expect(payload.run.output).toBe("deployed ok\n");

    const missing = await fetch(`${baseUrl}/api/ops/runs/ops_missing/refresh`, {
      method: "POST",
    });
    expect(missing.status).toBe(404);
  });

  it("human 可提交自由命令，并通过审计列表回看完整命令与输出", async () => {
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client: successClient(),
      sleep: noSleep,
      pollIntervalMs: 1,
    });
    await startServer(cloud);

    const command = `printf '%s\\n' "hello world"\necho $HOME`;
    const started = await fetch(`${baseUrl}/api/ops/command`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command }),
    });
    expect(started.status).toBe(202);
    const startedPayload = (await started.json()) as {
      run: { run_id: string; command_id: string; command: string; actor_id: string };
    };
    expect(startedPayload.run.command_id).toBe(FREE_COMMAND_ID);
    expect(startedPayload.run.command).toBe(command);
    expect(startedPayload.run.actor_id).toBe("human");

    await cloud.waitFor(startedPayload.run.run_id);

    const list = await fetch(`${baseUrl}/api/ops/runs?limit=10`);
    expect(list.status).toBe(200);
    const listPayload = (await list.json()) as {
      runs: Array<{
        run_id: string;
        command: string;
        status: string;
        exit_code: number;
        output: string;
      }>;
    };
    const current = listPayload.runs.find(
      (run) => run.run_id === startedPayload.run.run_id,
    );
    expect(current).toBeTruthy();
    expect(current!.command).toBe(command);
    expect(current!.status).toBe("success");
    expect(current!.exit_code).toBe(0);
    expect(current!.output).toBe("deployed ok\n");
  });

  it("自由命令 body 只接受 command 字段", async () => {
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client: successClient(),
      sleep: noSleep,
      pollIntervalMs: 1,
    });
    await startServer(cloud);

    const missing = await fetch(`${baseUrl}/api/ops/command`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(missing.status).toBe(400);

    const extra = await fetch(`${baseUrl}/api/ops/command`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "id", timeout: 1 }),
    });
    expect(extra.status).toBe(400);
  });

  it("云端历史未授权时列表返回 200 并附降级提示，而不是 500", async () => {
    store!.createOpsRun({
      run_id: "ops_http_denied",
      actor_id: "human",
      actor_kind: "human",
      command_id: "status",
      command: "systemctl status",
      status: "success",
      invoke_id: null,
      exit_code: 0,
      output: "ok\n",
      error: null,
      started_at: "2026-12-05T08:00:00.000Z",
      finished_at: "2026-12-05T08:00:01.000Z",
    });
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client: {
        async runCommand() {
          throw new Error("not used");
        },
        async describeInvocationResults() {
          throw new Error("not used");
        },
        async describeInvocations() {
          throw new BusError(
            "INTERNAL",
            "Aliyun DescribeInvocations failed: NoPermission",
            502,
            { status: 403, code: "NoPermission" },
          );
        },
      },
      sleep: noSleep,
      pollIntervalMs: 1,
    });
    await startServer(cloud);

    const response = await fetch(`${baseUrl}/api/ops/runs?limit=10`);
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      runs: Array<{ run_id: string; source: string }>;
      notice: string | null;
    };
    expect(payload.notice).toContain("未授权读取云端历史记录");
    expect(payload.runs.map((run) => run.run_id)).toContain("ops_http_denied");
    expect(payload.runs.every((run) => run.source === "local")).toBe(true);
  });

  it("云端独有记录可从详情接口按需取输出，第二次直接读缓存", async () => {
    let resultsCalls = 0;
    const cloud = new CloudAssistService({
      audit: store!,
      env: CREDS_ENV,
      client: {
        async runCommand() {
          throw new Error("not used");
        },
        async describeInvocations() {
          return {
            invocations: [
              {
                invokeId: "inv-http-cloud",
                command: "uname -a",
                status: "Finished",
                exitCode: 0,
                startedAt: "2026-12-05T05:00:00.000Z",
                finishedAt: "2026-12-05T05:00:02.000Z",
                errorCode: null,
                errorInfo: null,
              },
            ],
            nextToken: null,
          };
        },
        async describeInvocationResults() {
          resultsCalls += 1;
          return {
            status: "Finished",
            exitCode: 0,
            output: "Linux host 6.8.0\n",
            finishedAt: "2026-12-05T05:00:02.000Z",
          };
        },
      },
      sleep: noSleep,
      pollIntervalMs: 1,
    });
    await startServer(cloud);

    const list = await fetch(`${baseUrl}/api/ops/runs?limit=10`);
    expect(list.status).toBe(200);
    const listPayload = (await list.json()) as {
      runs: Array<{ run_id: string; source: string; output: string }>;
    };
    const entry = listPayload.runs.find((run) => run.source === "cloud")!;
    expect(entry.run_id).toBe("cloud_inv-http-cloud");
    expect(entry.output).toBe("");

    const first = await fetch(
      `${baseUrl}/api/ops/runs/${encodeURIComponent(entry.run_id)}`,
    );
    expect(first.status).toBe(200);
    const firstPayload = (await first.json()) as {
      run: { output: string; output_cached: boolean; source: string };
    };
    expect(firstPayload.run.source).toBe("cloud");
    expect(firstPayload.run.output).toBe("Linux host 6.8.0\n");
    expect(firstPayload.run.output_cached).toBe(true);
    expect(resultsCalls).toBe(1);

    const second = await fetch(
      `${baseUrl}/api/ops/runs/${encodeURIComponent(entry.run_id)}`,
    );
    expect(second.status).toBe(200);
    const secondPayload = (await second.json()) as { run: { output: string } };
    expect(secondPayload.run.output).toBe("Linux host 6.8.0\n");
    expect(resultsCalls).toBe(1);
  });
});
