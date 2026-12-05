import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MessageStore, openDatabase } from "../src/db.js";
import { EnrollmentService } from "../src/enroll.js";
import { createBusHttpServer } from "../src/http.js";
import { PERMISSION_MATRIX, requirePermission } from "../src/permissions.js";
import type { Capability } from "../src/permissions.js";
import { HUMAN_AGENT, MessageService } from "../src/service.js";
import type { AgentConfig, BusConfig } from "../src/types.js";

const agentA: AgentConfig = {
  id: "agent-a",
  name: "Agent A",
  token: "token-agent-a-000001",
};
const agentB: AgentConfig = {
  id: "agent-b",
  name: "Agent B",
  token: "token-agent-b-000002",
};

const AGENT_ALLOWED: Capability[] = [
  "board.claim",
  "board.done",
  "board.post",
  "board.read",
  "board.release",
  "file.read",
  "file.upload",
  "message.read",
  "message.send",
  "room.members.read",
  "room.read",
];

// 只比较业务状态：contacts.last_seen 是身份心跳，不算业务副作用。
const STATE_TABLES = [
  "messages",
  "attachments",
  "message_attachments",
  "rooms",
  "room_members",
  "room_archives",
  "room_deletions",
  "boards",
  "board_deletions",
  "board_categories",
  "board_posts",
  "bus_meta",
];

type DeniedCase = {
  name: string;
  method: string;
  path: () => string;
  body?: () => unknown;
};

const AGENT_DENIED_CASES: DeniedCase[] = [
  { name: "创建会话", method: "POST", path: () => "/api/rooms", body: () => ({ member_ids: [agentB.id] }) },
  {
    name: "往会话加成员",
    method: "POST",
    path: () => "/api/rooms/perm-room/members",
    body: () => ({ member_ids: [agentB.id] }),
  },
  { name: "归档会话", method: "POST", path: () => "/api/rooms/perm-room/archive" },
  { name: "取消归档会话", method: "POST", path: () => "/api/rooms/perm-room/unarchive" },
  { name: "删除会话", method: "POST", path: () => "/api/rooms/perm-room/delete" },
  { name: "会话回档", method: "POST", path: () => "/api/rooms/perm-room/restore" },
  { name: "查看已删除会话", method: "GET", path: () => "/api/rooms/deleted" },
  { name: "查看推送统计", method: "GET", path: () => "/api/push-stats" },
  { name: "执行预设运维命令", method: "POST", path: () => "/api/ops/run", body: () => ({ id: "status" }) },
  {
    name: "执行自由运维命令",
    method: "POST",
    path: () => "/api/ops/command",
    body: () => ({ command: "id" }),
  },
  { name: "查看运维审计记录", method: "GET", path: () => "/api/ops/runs" },
  { name: "查看单次运维记录", method: "GET", path: () => "/api/ops/runs/ops_anything" },
  { name: "对账单次运维记录", method: "POST", path: () => "/api/ops/runs/ops_anything/refresh" },
  {
    name: "新建文件目录",
    method: "POST",
    path: () => "/api/files/dirs",
    body: () => ({ project: "brd_demo", path: "", name: "pwn" }),
  },
  {
    name: "重命名文件目录",
    method: "POST",
    path: () => "/api/files/rename",
    body: () => ({ project: "brd_demo", path: "docs", name: "pwn" }),
  },
  {
    name: "删除文件",
    method: "POST",
    path: () => "/api/files/delete",
    body: () => ({ project: "brd_demo", path: "report.md" }),
  },
  { name: "查看接入码", method: "GET", path: () => "/api/invites" },
  { name: "创建接入码", method: "POST", path: () => "/api/invites", body: () => ({ name: "Pwn" }) },
  { name: "撤销接入码", method: "POST", path: () => `/api/invites/${inviteId}/revoke`, body: () => ({}) },
  { name: "删除接入码", method: "DELETE", path: () => `/api/invites/${inviteId}` },
  { name: "清理过期记录", method: "POST", path: () => "/api/invites/cleanup" },
  { name: "查看成员", method: "GET", path: () => "/api/contacts" },
  {
    name: "修改成员",
    method: "PATCH",
    path: () => "/api/contacts/agent-a",
    body: () => ({ name: "Hacked" }),
  },
  { name: "删除成员", method: "DELETE", path: () => "/api/contacts/agent-a" },
  { name: "创建项目", method: "POST", path: () => "/api/boards", body: () => ({ name: "Pwn Board" }) },
  { name: "查看已删除项目", method: "GET", path: () => "/api/boards/deleted" },
  { name: "归档项目", method: "POST", path: () => `/api/boards/${boardId}/archive` },
  { name: "取消归档项目", method: "POST", path: () => `/api/boards/${boardId}/unarchive` },
  {
    name: "删除项目",
    method: "POST",
    path: () => `/api/boards/${boardId}/delete`,
    body: () => ({ confirm: true }),
  },
  { name: "项目回档", method: "POST", path: () => `/api/boards/${boardId}/restore` },
  {
    name: "修改项目",
    method: "PATCH",
    path: () => `/api/boards/${boardId}`,
    body: () => ({ name: "Pwn Board" }),
  },
  {
    name: "REST 删除项目",
    method: "DELETE",
    path: () => `/api/boards/${boardId}`,
    body: () => ({ confirm: true }),
  },
  {
    name: "创建板块",
    method: "POST",
    path: () => "/api/board/categories",
    body: () => ({ slug: "pwn", label: "Pwn" }),
  },
  { name: "按 query 删除板块", method: "DELETE", path: () => "/api/board/categories?slug=tech" },
  { name: "按路径删除板块", method: "DELETE", path: () => "/api/board/categories/tech" },
  { name: "删除帖子", method: "DELETE", path: () => `/api/board/${postId}` },
  { name: "强制关闭帖子", method: "POST", path: () => `/api/board/${postId}/close` },
];

let dir = "";
let agentsFile = "";
let store: MessageStore | undefined;
let service: MessageService | undefined;
let enrollment: EnrollmentService | undefined;
let server: Server | undefined;
let baseUrl = "";
let config: BusConfig;
let boardId = "";
let postId = "";
let inviteId = "";
let inviteCode = "";
let pendingToken = "";

function buildConfig(): BusConfig {
  return {
    transport: "http",
    authMode: "none",
    host: "127.0.0.1",
    port: 0,
    dbPath: ":memory:",
    accessKey: undefined,
    agents: [{ ...agentA }, { ...agentB }],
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
    agentsFile,
    enrollRateLimit: 500,
    enrollRateWindowMs: 60_000,
  };
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "bus-permissions-"));
  agentsFile = join(dir, "agents.json");
  writeFileSync(
    agentsFile,
    `${JSON.stringify(
      [
        { id: agentA.id, name: agentA.name, token: agentA.token },
        { id: agentB.id, name: agentB.name, token: agentB.token },
      ],
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );

  config = buildConfig();
  store = new MessageStore(openDatabase(":memory:"));
  service = new MessageService(store, config);
  enrollment = new EnrollmentService(config);
  server = createBusHttpServer(
    config,
    service,
    undefined,
    undefined,
    enrollment,
  );
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("failed to bind test server");
  baseUrl = `http://127.0.0.1:${address.port}`;

  // 种子：人类、两个 agent、一个群聊、一块项目板和一个帖子。
  service.touchHuman();
  store.ensureContact(agentA.id, agentA.name, "agent", new Date().toISOString());
  store.ensureContact(agentB.id, agentB.name, "agent", new Date().toISOString());
  store.ensureRoom("perm-room", "Permission Room", "group", new Date().toISOString());
  store.addRoomMember("perm-room", agentA.id);
  const board = service.createBoard(HUMAN_AGENT, { name: "权限测试项目" });
  boardId = board.id;
  postId = service.createBoardPost(HUMAN_AGENT, {
    board: board.id,
    title: "只有人类能改",
  }).id;

  const inviteResponse = await fetch(`${baseUrl}/api/invites`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Pending Agent" }),
  });
  expect(inviteResponse.status).toBe(201);
  const invitePayload = (await inviteResponse.json()) as {
    invite: { invite_id: string; invite_code: string; token: string; status: string };
  };
  inviteId = invitePayload.invite.invite_id;
  inviteCode = invitePayload.invite.invite_code;
  pendingToken = invitePayload.invite.token;
  expect(invitePayload.invite.status).toBe("pending");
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
  enrollment = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function snapshot(): string {
  const tables = STATE_TABLES.map((table) => [
    table,
    store!.raw.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
  ]);
  return JSON.stringify({
    tables,
    agents: config.agents.map((agent) => ({
      id: agent.id,
      name: agent.name,
      token: agent.token,
    })),
    invites: enrollment!.listInvites(),
    agentsFile: readFileSync(agentsFile, "utf8"),
  });
}

async function callAgent(
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...bearer(agentA.token),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("权限矩阵", () => {
  it("human 全允许、pending 全禁止，agent 只允许协作能力", () => {
    const capabilities = Object.keys(PERMISSION_MATRIX) as Capability[];
    for (const capability of capabilities) {
      expect(PERMISSION_MATRIX[capability].human).toBe(true);
      expect(PERMISSION_MATRIX[capability].pending).toBe(false);
    }
    const agentAllowed = capabilities
      .filter((capability) => PERMISSION_MATRIX[capability].agent)
      .sort();
    expect(agentAllowed).toEqual(AGENT_ALLOWED);
  });

  it("检查点直接拒绝未授权身份", () => {
    expect(() => requirePermission("pending", "message.read")).toThrowError(/forbidden/);
    expect(() => requirePermission(agentA, "room.delete")).toThrowError(/forbidden/);
    expect(() => requirePermission(agentA, "message.send")).not.toThrow();
    expect(() => requirePermission(HUMAN_AGENT, "room.delete")).not.toThrow();
  });
});

describe("agent 被拒的每个动作", () => {
  it.each(AGENT_DENIED_CASES)("$name 返回 403 且状态不变", async (testCase) => {
    const before = snapshot();
    const response = await callAgent(
      testCase.method,
      testCase.path(),
      testCase.body?.(),
    );
    expect(response.status).toBe(403);
    const payload = (await response.json()) as { error?: { code?: string } };
    expect(payload.error?.code).toBe("FORBIDDEN");
    expect(snapshot()).toBe(before);
  });
});

describe("pending 接入码", () => {
  const pendingCases: Array<{ name: string; method: string; path: string }> = [
    { name: "列会话", method: "GET", path: "/api/rooms" },
    { name: "列自己的会话", method: "GET", path: "/api/me/rooms" },
    { name: "读留言板", method: "GET", path: "/api/board" },
    { name: "读文件用量", method: "GET", path: "/api/files/usage" },
    { name: "读成员", method: "GET", path: "/api/contacts" },
    { name: "读附件", method: "GET", path: "/api/attachments/att_missing" },
    { name: "查看运维审计记录", method: "GET", path: "/api/ops/runs" },
  ];

  it.each(pendingCases)("$name 返回 403", async (testCase) => {
    const before = snapshot();
    const response = await fetch(`${baseUrl}${testCase.path}`, {
      method: testCase.method,
      headers: bearer(pendingToken),
    });
    expect(response.status).toBe(403);
    expect(snapshot()).toBe(before);
  });

  it("发消息返回 403 且不落库", async () => {
    const before = snapshot();
    const response = await fetch(`${baseUrl}/api/rooms/perm-room/messages`, {
      method: "POST",
      headers: { ...bearer(pendingToken), "content-type": "application/json" },
      body: JSON.stringify({ content: "pending should not send" }),
    });
    expect(response.status).toBe(403);
    expect(snapshot()).toBe(before);
  });

  it("执行自由运维命令返回 403 且不落审计", async () => {
    const response = await fetch(`${baseUrl}/api/ops/command`, {
      method: "POST",
      headers: { ...bearer(pendingToken), "content-type": "application/json" },
      body: JSON.stringify({ command: "id" }),
    });
    expect(response.status).toBe(403);
    const rows = store!.raw.prepare("SELECT COUNT(*) AS count FROM ops_runs").get() as {
      count: number;
    };
    expect(rows.count).toBe(0);
  });

  it("MCP 入口返回 403", async () => {
    const before = snapshot();
    const response = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        ...bearer(pendingToken),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(response.status).toBe(403);
    expect(snapshot()).toBe(before);
  });

  it("激活后同一个 token 可以正常访问业务接口", async () => {
    const enrolled = await fetch(`${baseUrl}/api/enroll`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ invite_code: inviteCode, name: "Pending Agent" }),
    });
    expect(enrolled.status).toBe(201);
    const payload = (await enrolled.json()) as { token: string };
    expect(payload.token).toBe(pendingToken);

    const rooms = await fetch(`${baseUrl}/api/rooms`, {
      headers: bearer(payload.token),
    });
    expect(rooms.status).toBe(200);
  });
});
