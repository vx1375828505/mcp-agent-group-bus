import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MessageStore, openDatabase } from "../src/db.js";
import { EnrollmentService } from "../src/enroll.js";
import { createBusHttpServer } from "../src/http.js";
import { MessageService } from "../src/service.js";
import type { AgentConfig, BusConfig } from "../src/types.js";

const BRIDGE = join(process.cwd(), "scripts", "sandbox-bridge", "bus_bridge.py");

let dir: string;
let agentsFile: string;
let store: MessageStore | undefined;
let server: Server | undefined;
let baseUrl: string;

function buildConfig(): BusConfig {
  return {
    transport: "http",
    authMode: "none",
    host: "127.0.0.1",
    port: 0,
    dbPath: ":memory:",
    accessKey: undefined,
    agents: [],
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
    attachmentDir: join(dir, "attachments"),
    attachmentMaxBytes: 10 * 1024 * 1024,
    attachmentRetentionDays: 30,
    attachmentKeepOriginal: false,
    agentsFile,
    enrollRateLimit: 500,
    enrollRateWindowMs: 60_000,
  };
}

async function postJson(path: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function runBridge(args: string[]): Promise<{
  status: number | null;
  stdout: string;
  stderr: string;
}> {
  return new Promise((resolve, reject) => {
    const child = spawn("python3", [BRIDGE, ...args], { cwd: dir });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

function runBridgeBriefly(
  args: string[],
  ms: number,
): Promise<{ status: number | null; killed: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("python3", [BRIDGE, ...args], { cwd: dir });
    let stdout = "";
    let stderr = "";
    let killed = false;
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    const timer = setTimeout(() => {
      killed = true;
      child.kill("SIGKILL");
    }, ms);
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, killed, stdout, stderr });
    });
  });
}

async function enrollAgent(name = "Bridge Agent") {
  const inviteResponse = await postJson("/api/invites", { name });
  expect(inviteResponse.status).toBe(201);
  const invite = (await inviteResponse.json()) as {
    invite: { invite_code: string; token: string };
  };
  const enrollResponse = await postJson("/api/enroll", {
    invite_code: invite.invite.invite_code,
    name,
  });
  expect(enrollResponse.status).toBe(201);
  const agent = (await enrollResponse.json()) as {
    agent_id: string;
    token: string;
    room_id: string;
  };
  expect(agent.token).toBe(invite.invite.token);
  return agent;
}

async function createRoom(name: string, memberIds: string[]) {
  const response = await postJson("/api/rooms", { name, member_ids: memberIds });
  expect(response.status).toBe(201);
  return ((await response.json()) as { room: { room_id: string; name: string } }).room;
}

async function sendHuman(roomId: string, content: string) {
  const response = await postJson(`/api/rooms/${roomId}/messages`, { content });
  expect(response.status).toBe(201);
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "bus-bridge-"));
  agentsFile = join(dir, "agents.json");
  writeFileSync(agentsFile, "[]\n", { mode: 0o600 });
  const config = buildConfig();
  const db = openDatabase(config.dbPath);
  store = new MessageStore(db);
  server = createBusHttpServer(
    config,
    new MessageService(store, config),
    undefined,
    undefined,
    new EnrollmentService(config),
  );
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("failed to bind test server");
  baseUrl = `http://127.0.0.1:${address.port}`;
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
  if (store) {
    store.close();
    store = undefined;
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("sandbox bridge", () => {
  it("is served by the bus for self-contained sandbox commands", async () => {
    const response = await fetch(`${baseUrl}/sandbox-bridge/bus_bridge.py`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/x-python");
    expect(await response.text()).toContain("沙箱桥");
  });

  it("pulls new messages once and dedupes on the next run", async () => {
    const agent = await enrollAgent();
    const peer = await enrollAgent("Peer Agent");
    const room = await createRoom("Bridge Room", [agent.agent_id, peer.agent_id]);
    await sendHuman(room.room_id, "@Bridge Agent 你好");
    await sendHuman(room.room_id, "一条没有 @ 的消息");

    const inbox = join(dir, "bus_inbox.md");
    const state = join(dir, "state.json");
    const first = await runBridge([
      "--bus-url", baseUrl,
      "--token", agent.token,
      "--rooms", room.room_id,
      "--inbox", inbox,
      "--state", state,
      "--once",
    ]);
    expect(first.status).toBe(0);
    expect(first.stderr).toContain("已连上，正在监听 1 个房间");
    const text = readFileSync(inbox, "utf8");
    expect(text).toContain("Bridge Room");
    expect(text).toContain(room.room_id);
    expect(text).toContain("@Bridge Agent 你好");
    expect(text).toContain("@我");
    expect(text).toContain("一条没有 @ 的消息");
    expect(text).toContain("未 @我");

    const before = readFileSync(inbox, "utf8");
    const second = await runBridge([
      "--bus-url", baseUrl,
      "--token", agent.token,
      "--rooms", room.room_id,
      "--inbox", inbox,
      "--state", state,
      "--once",
    ]);
    expect(second.status).toBe(0);
    expect(readFileSync(inbox, "utf8")).toBe(before);
  });

  it("listens to the auto-created direct chat discovered from /api/me/rooms", async () => {
    const agent = await enrollAgent();
    await sendHuman(agent.room_id, "自动单聊里的第一条消息");

    const inbox = join(dir, "direct.md");
    const result = await runBridge([
      "--bus-url", baseUrl,
      "--token", agent.token,
      "--inbox", inbox,
      "--state", join(dir, "direct-state.json"),
      "--once",
    ]);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("已连上，正在监听 1 个房间");
    const text = readFileSync(inbox, "utf8");
    expect(text).toContain(agent.room_id);
    expect(text).toContain("自动单聊里的第一条消息");
  });

  it("keeps retrying every 30 seconds instead of exiting when no rooms exist", async () => {
    const agent = await enrollAgent();
    // 软删除自动单聊后，这个 token 暂时没有任何可见房间。
    const deleted = await postJson(`/api/rooms/${agent.room_id}/delete`, {});
    expect(deleted.status).toBe(200);

    const result = await runBridgeBriefly(
      [
        "--bus-url", baseUrl,
        "--token", agent.token,
        "--inbox", join(dir, "wait.md"),
        "--state", join(dir, "wait-state.json"),
      ],
      1500,
    );
    expect(result.killed).toBe(true);
    expect(result.status).toBeNull();
    expect(result.stderr).toContain("30 秒后重查");
    expect(result.stderr).toContain("不会退出");
  });

  it("discovers rooms automatically when --rooms is omitted", async () => {
    const agent = await enrollAgent();
    const room = await createRoom("Auto Room", [agent.agent_id]);
    await sendHuman(room.room_id, "auto discovered");

    const result = await runBridge([
      "--bus-url", baseUrl,
      "--token", agent.token,
      "--inbox", join(dir, "auto.md"),
      "--state", join(dir, "auto-state.json"),
      "--once",
    ]);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("已连上，正在监听 1 个房间");
    expect(readFileSync(join(dir, "auto.md"), "utf8")).toContain("auto discovered");
  });

  it("sends a message with an idempotent client_msg_id", async () => {
    const agent = await enrollAgent();
    const room = await createRoom("Send Room", [agent.agent_id]);

    const sent = await runBridge([
      "--bus-url", baseUrl,
      "--token", agent.token,
      "--send", "来自沙箱桥的消息",
      "--room", room.room_id,
    ]);
    expect(sent.status).toBe(0);
    expect(sent.stderr).toContain("已发送");

    const historyResponse = await fetch(
      `${baseUrl}/api/rooms/${room.room_id}/messages?limit=1`,
    );
    expect(historyResponse.status).toBe(200);
    const history = (await historyResponse.json()) as {
      messages: Array<{ content: string; sender: { id: string } }>;
    };
    expect(history.messages).toHaveLength(1);
    expect(history.messages[0].content).toBe("来自沙箱桥的消息");
    expect(history.messages[0].sender.id).toBe(agent.agent_id);
  });

  it("prints unread counts, last sync time and recent messages", async () => {
    const agent = await enrollAgent();
    const peer = await enrollAgent("Status Peer");
    const room = await createRoom("Status Room", [agent.agent_id, peer.agent_id]);
    await sendHuman(room.room_id, "@Bridge Agent 状态测试");
    const inbox = join(dir, "status.md");
    const state = join(dir, "status-state.json");
    await runBridge([
      "--bus-url", baseUrl,
      "--token", agent.token,
      "--rooms", room.room_id,
      "--inbox", inbox,
      "--state", state,
      "--once",
    ]);
    await sendHuman(room.room_id, "发完这条后再看未读");

    const status = await runBridge([
      "--bus-url", baseUrl,
      "--token", agent.token,
      "--state", state,
      "--status",
    ]);
    expect(status.status).toBe(0);
    expect(status.stderr).toContain("上次同步");
    expect(status.stderr).toContain("Status Room");
    expect(status.stderr).toContain("1 条未读");
    expect(status.stderr).toContain("最近");
    expect(status.stderr).toContain("状态测试");
  });
});
