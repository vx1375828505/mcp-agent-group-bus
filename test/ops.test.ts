import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CloudAssistService,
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
    expect(runUrl.searchParams.get("CommandContent")).toBe("echo hello");
    expect(runUrl.searchParams.get("Timeout")).toBe("30");
    expect(runUrl.searchParams.get("RegionId")).toBe("cn-shanghai");
    expect(runUrl.searchParams.get("Signature")).toBeTruthy();

    const snapshot = await client.describeInvocationResults("inv-1");
    expect(snapshot.status).toBe("Success");
    expect(snapshot.exitCode).toBe(0);
    expect(snapshot.output).toBe("hello\n");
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
});

describe("HTTP 运维接口", () => {
  it("agent 调用执行与查询都返回 403", async () => {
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

    const readResponse = await fetch(`${baseUrl}/api/ops/runs/ops_anything`, {
      headers: bearer(agentA.token),
    });
    expect(readResponse.status).toBe(403);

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
});
