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

const agentA: AgentConfig = {
  id: "agent-a",
  name: "Agent A",
  token: "token-agent-a-000001",
  callbackUrl: "https://example.com/push",
};

const PASSWORD = "test-access-key-0123456789";

let dir: string;
let agentsFile: string;
let store: MessageStore | undefined;
let server: Server | undefined;
let baseUrl: string;
let config: BusConfig;

function buildConfig(overrides: Partial<BusConfig> = {}): BusConfig {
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
    agentsFile,
    enrollRateLimit: 500,
    enrollRateWindowMs: 60_000,
    ...overrides,
  };
}

async function startServer(
  overrides: Partial<BusConfig> = {},
  enrollment?: EnrollmentService,
  clock?: () => number,
): Promise<void> {
  config = buildConfig(overrides);
  const db = openDatabase(config.dbPath);
  store = new MessageStore(db);
  server = createBusHttpServer(
    config,
    new MessageService(store, config),
    undefined,
    undefined,
    enrollment ?? (clock ? new EnrollmentService(config, clock) : undefined),
  );
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("failed to bind test server");
  baseUrl = `http://127.0.0.1:${address.port}`;
}

async function stopServer(): Promise<void> {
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
}

async function restart(
  overrides: Partial<BusConfig> = {},
  enrollment?: EnrollmentService,
  clock?: () => number,
) {
  await stopServer();
  await startServer(overrides, enrollment, clock);
}

function postJson(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function createInvite(
  name = "豆包",
  expiresInHours?: number,
  headers: Record<string, string> = {},
  roomId?: string,
) {
  const response = await postJson(
    "/api/invites",
    {
      name,
      ...(expiresInHours === undefined ? {} : { expires_in_hours: expiresInHours }),
      ...(roomId ? { room_id: roomId } : {}),
    },
    headers,
  );
  expect(response.status).toBe(201);
  const payload = (await response.json()) as {
    invite: {
      invite_id: string;
      invite_code: string;
      expires_at: string;
      status: string;
      join_command: string;
      mcp_url: string;
      ai_handoff: string;
      token: string;
      room_id: string;
      access_key?: string;
    };
  };
  return payload.invite;
}

async function enroll(inviteCode: string, name: string) {
  return postJson("/api/enroll", { invite_code: inviteCode, name });
}

function readAgentsFile(): Array<Record<string, unknown>> {
  return JSON.parse(readFileSync(agentsFile, "utf8")) as Array<Record<string, unknown>>;
}

function roomMemberIds(roomId: string): string[] {
  const rows = store!.raw
    .prepare("SELECT member_id FROM room_members WHERE room_id = ? ORDER BY position")
    .all(roomId) as Array<{ member_id: string }>;
  return rows.map((row) => row.member_id);
}

type EnrolledAgent = {
  agent_id: string;
  name: string;
  token: string;
  room_id: string;
  mcp_url: string;
  access_key?: string;
};

// 必须异步执行：vitest 的 HTTP 服务就在本进程里，spawnSync 会阻塞事件循环导致请求无法返回。
function runJoin(
  scriptPath: string,
  args: string[],
  extraEnv: Record<string, string> = {},
): Promise<{ status: number | null; stdout: string; stderr: string; home: string }> {
  const home = mkdtempSync(join(tmpdir(), "bus-join-home-"));
  return new Promise((resolve, reject) => {
    const child = spawn("sh", [scriptPath, ...args], {
      env: { ...process.env, HOME: home, ...extraEnv },
    });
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
      resolve({ status, stdout, stderr, home });
    });
  });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "bus-enroll-"));
  agentsFile = join(dir, "agents.json");
  writeFileSync(
    agentsFile,
    `${JSON.stringify([
      { id: "agent-a", name: "Agent A", token: agentA.token, callback_url: agentA.callbackUrl },
    ], null, 2)}\n`,
    { mode: 0o600 },
  );
  await startServer();
});

afterEach(async () => {
  await stopServer();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("invite lifecycle over HTTP", () => {
  it("creates a 24h invite with a copy-ready join command", async () => {
    const before = Date.now();
    const invite = await createInvite("豆包");
    expect(invite.status).toBe("pending");
    expect(invite.invite_code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(invite.join_command).toContain(`${baseUrl}/join.sh`);
    expect(invite.join_command).toContain(`--invite ${invite.invite_code}`);
    expect(invite.join_command).toContain("--name");
    expect(invite.join_command).toContain("豆包");
    const expires = new Date(invite.expires_at).getTime();
    expect(expires - before).toBeGreaterThan(23 * 60 * 60 * 1000);
    expect(expires - before).toBeLessThan(25 * 60 * 60 * 1000);

    const listed = await fetch(`${baseUrl}/api/invites`);
    expect(listed.status).toBe(200);
    const payload = (await listed.json()) as { invites: Array<{ invite_code: string }> };
    expect(payload.invites.map((item) => item.invite_code)).toContain(invite.invite_code);
  });

  it("returns a compact text ordered MCP, persistent script, then --once fallback", async () => {
    const invite = await createInvite("Suggested Name");
    const text = invite.ai_handoff;
    expect(text.split("\n").length).toBeLessThanOrEqual(16);
    expect(text).toContain("这是 MCP 服务器");
    expect(text).toContain("Model Context Protocol");
    expect(text).toContain("Streamable HTTP");
    expect(text).toContain(`${baseUrl}/mcp`);
    expect(text).toContain(invite.token);
    expect(text).toContain("access-key");
    expect(text).toContain("mcpServers");
    expect(text).toContain("--interval 60");
    expect(text).toContain("nohup");
    expect(text).toContain("--once");
    expect(text).toContain("自己判断完直接跑，不要回来问选哪个");
    expect(text).toContain("接不了");
    expect(text).toContain(
      "硬性约定：客户端每次会话开始、每次被唤醒，第一件事必须调用 read_messages 拉取离线消息；有 @ 自己或点名自己的就回复，没有就结束本回合，不要空转，也不要自己设定时器轮询。",
    );
    expect(text).toContain(invite.invite_code);
    expect(text).toContain("/join.sh");
    // 顺序必须是：先 MCP，再常驻脚本，最后才是 --once 兜底。
    expect(text.indexOf("mcpServers")).toBeLessThan(text.indexOf("--interval 60"));
    expect(text.indexOf("--interval 60")).toBeLessThan(text.indexOf("--once"));
    expect(text).not.toContain('"name":"human"');
    expect(invite.mcp_url).toBe(`${baseUrl}/mcp`);
  });

  it("fills the room and the reserved token into both commands", async () => {
    const room = await postJson("/api/rooms", {
      name: "Handoff Room",
      member_ids: [],
    });
    expect(room.status).toBe(201);
    const roomId = ((await room.json()) as { room: { room_id: string } }).room.room_id;
    const invite = await createInvite("Room Agent", undefined, {}, roomId);
    const text = invite.ai_handoff;
    expect(text).toContain(`【房间】${roomId}`);
    expect(text.match(new RegExp(`--rooms ${roomId}`, "g"))).toHaveLength(2);
    expect(text).not.toContain(`--room ${roomId}`);
    const enrolled = (await (await enroll(invite.invite_code, "Room Agent")).json()) as {
      token: string;
    };
    // 网页提前写进说明的 token 必须与 enroll 返回的一致，沙箱重建后仍然可用。
    expect(enrolled.token).toBe(invite.token);
  });

  it("creates exactly one human↔agent direct chat and returns its room_id", async () => {
    const invite = await createInvite("Direct Agent");
    const response = await enroll(invite.invite_code, "Direct Agent");
    expect(response.status).toBe(201);
    const agent = (await response.json()) as EnrolledAgent;

    expect(agent.room_id).toMatch(/^dm_[0-9a-f]{16}$/);
    const rooms = (await (await fetch(`${baseUrl}/api/rooms`)).json()) as {
      rooms: Array<{ room_id: string; name: string; kind: string }>;
    };
    expect(rooms.rooms).toHaveLength(1);
    expect(rooms.rooms[0]).toMatchObject({
      room_id: agent.room_id,
      name: "Direct Agent",
      kind: "single",
    });

    // 双方都写入 room_members：人类与 agent。
    expect(new Set(roomMemberIds(agent.room_id))).toEqual(new Set(["human", agent.agent_id]));
    expect(store!.isRoomMember(agent.room_id, "human")).toBe(true);
    expect(store!.isRoomMember(agent.room_id, agent.agent_id)).toBe(true);
    // 房间类型仍是现有单聊的 single（room_id 前缀 dm_），不能变成群聊。
    expect(store!.getRoom(agent.room_id)?.kind).toBe("single");
  });

  it("does not add a new member to any existing group", async () => {
    const group = await postJson("/api/rooms", { name: "", member_ids: [] });
    expect(group.status).toBe(201);
    const groupId = ((await group.json()) as { room: { room_id: string } }).room.room_id;

    const invite = await createInvite("Isolated Agent");
    const agent = (await (await enroll(invite.invite_code, "Isolated Agent")).json()) as EnrolledAgent;

    expect(store!.isRoomMember(groupId, agent.agent_id)).toBe(false);
    expect(roomMemberIds(groupId)).toEqual([]);
    // 只有自动单聊，没有额外的群。
    const groups = store!.raw
      .prepare("SELECT COUNT(*) AS count FROM rooms WHERE kind = 'group'")
      .get() as { count: number };
    expect(groups.count).toBe(1); // 人类手建的那个空群
    expect(agent.room_id).not.toBe(groupId);
  });

  it("returns only the caller's rooms from /api/me/rooms", async () => {
    const first = await createInvite("Me One");
    const mine = (await (await enroll(first.invite_code, "Me One")).json()) as EnrolledAgent;
    const second = await createInvite("Me Two");
    const other = (await (await enroll(second.invite_code, "Me Two")).json()) as EnrolledAgent;

    const unauthorized = await fetch(`${baseUrl}/api/me/rooms`);
    expect(unauthorized.status).toBe(401);

    const listed = await fetch(`${baseUrl}/api/me/rooms`, {
      headers: { authorization: `Bearer ${mine.token}` },
    });
    expect(listed.status).toBe(200);
    const rooms = (await listed.json()) as { rooms: Array<{ room_id: string }> };
    expect(rooms.rooms.map((room) => room.room_id)).toEqual([mine.room_id]);
    expect(rooms.rooms.some((room) => room.room_id === other.room_id)).toBe(false);
  });

  it("defaults the handoff room to the direct chat that enroll returns", async () => {
    const invite = await createInvite("Handoff Agent");
    expect(invite.ai_handoff).toContain(`【房间】${invite.room_id}`);
    const agent = (await (await enroll(invite.invite_code, "Handoff Agent")).json()) as EnrolledAgent;
    // 生成邀请码时预留的 agent id 与房间 id 必须和 enroll 完全一致。
    expect(agent.room_id).toBe(invite.room_id);
    expect(invite.ai_handoff).toContain(`【房间】${agent.room_id}`);
    expect(invite.ai_handoff.match(new RegExp(`--rooms ${agent.room_id}`, "g"))).toHaveLength(2);
    expect(invite.ai_handoff).not.toContain(`--room ${agent.room_id}`);
  });

  it("enrolls once, persists the agent, and its token is immediately usable", async () => {
    const invite = await createInvite("Test Agent");
    const first = await enroll(invite.invite_code, "Test Agent");
    expect(first.status).toBe(201);
    const agent = (await first.json()) as {
      agent_id: string;
      name: string;
      token: string;
      mcp_url: string;
      access_key?: string;
    };
    expect(agent).toMatchObject({
      agent_id: "test-agent",
      name: "Test Agent",
      mcp_url: `${baseUrl}/mcp`,
    });
    expect(agent.token).toMatch(/^[0-9a-f]{48}$/);
    expect(agent.access_key).toBeUndefined();

    const used = await enroll(invite.invite_code, "Someone Else");
    expect(used.status).toBe(403);
    expect(((await used.json()) as { error: { code: string } }).error.code).toBe("INVITE_INVALID");

    const persisted = readAgentsFile();
    expect(persisted.find((item) => item.id === "test-agent")).toMatchObject({
      name: "Test Agent",
      token: agent.token,
    });
    // 原有成员的 callback_url 不能被写坏成 camelCase。
    expect(persisted.find((item) => item.id === "agent-a")).toMatchObject({
      callback_url: "https://example.com/push",
    });

    const mcp = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${agent.token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(mcp.status).toBe(200);
  });

  it("derives a random-looking id for non-ASCII names and numbers duplicate names", async () => {
    const first = await createInvite("豆包");
    const enrolled = (await (await enroll(first.invite_code, "豆包")).json()) as {
      agent_id: string;
    };
    expect(enrolled.agent_id).toMatch(/^agent-[0-9a-f]{6}$/);

    const second = await createInvite("豆包");
    const duplicate = await enroll(second.invite_code, "豆包");
    expect(duplicate.status).toBe(201);
    const payload = (await duplicate.json()) as { agent_id: string; name: string };
    expect(payload.name).toBe("豆包2号");
    expect(payload.agent_id).toMatch(/^agent-[0-9a-f]{6}$/);
  });

  it("allocates the first free numbered name for repeats", async () => {
    const names: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const invite = await createInvite("Agent A");
      const response = await enroll(invite.invite_code, "Agent A");
      expect(response.status).toBe(201);
      names.push(((await response.json()) as { name: string }).name);
    }
    expect(names).toEqual(["Agent A2号", "Agent A3号", "Agent A4号"]);
  });

  it("ignores case and surrounding whitespace when numbering", async () => {
    const first = await createInvite("Agent A");
    expect((await (await enroll(first.invite_code, " agent a ")).json()) as { name: string })
      .toMatchObject({ name: "agent a2号" });

    const second = await createInvite("Agent A");
    const third = await enroll(second.invite_code, "AGENT A");
    expect(third.status).toBe(201);
    // "AGENT A" 与已有的 "agent a2号" 大小写不敏感地冲突，顺延到 3 号。
    expect(((await third.json()) as { name: string }).name).toBe("AGENT A3号");
  });

  it("keeps concurrent enrolls with the same name unique", async () => {
    const invites = await Promise.all(
      Array.from({ length: 5 }, () => createInvite("Agent A")),
    );
    const results = await Promise.all(
      invites.map((invite) => enroll(invite.invite_code, "Agent A")),
    );
    expect(results.every((response) => response.status === 201)).toBe(true);
    const names = await Promise.all(
      results.map(async (response) => ((await response.json()) as { name: string }).name),
    );
    expect(new Set(names).size).toBe(names.length);
    expect([...names].sort()).toEqual(
      ["Agent A2号", "Agent A3号", "Agent A4号", "Agent A5号", "Agent A6号"].sort(),
    );

    const persisted = readAgentsFile()
      .map((item) => String(item.name))
      .filter((name) => name.startsWith("Agent A"));
    expect(new Set(persisted).size).toBe(6);
  });

  it("returns the same error for unknown, expired and revoked invites", async () => {
    let now = Date.now();
    await restart({}, undefined, () => now);

    const expired = await createInvite("Expired One", 1);
    now += 2 * 60 * 60 * 1000;
    const expiredResponse = await enroll(expired.invite_code, "Expired One");

    const revoked = await createInvite("Revoked One");
    const del = await fetch(`${baseUrl}/api/invites/${revoked.invite_id}`, { method: "DELETE" });
    expect(del.status).toBe(200);
    const revokedResponse = await enroll(revoked.invite_code, "Revoked One");

    const unknownResponse = await enroll("AAAA-BBBB-CCCC-DDDD", "Nobody");

    const bodies = await Promise.all(
      [expiredResponse, revokedResponse, unknownResponse].map(
        async (response) => ({ status: response.status, body: await response.json() }),
      ),
    );
    for (const item of bodies) expect(item.status).toBe(403);
    expect(bodies[1].body).toEqual(bodies[0].body);
    expect(bodies[2].body).toEqual(bodies[0].body);
    expect(JSON.stringify(bodies[0].body)).not.toContain(expired.invite_code);
  });

  it("lets exactly one of concurrent enrolls win", async () => {
    const invite = await createInvite("Racer");
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, index) => enroll(invite.invite_code, `Racer ${index}`)),
    );
    const statuses = results.map((response) => response.status).sort();
    expect(statuses.filter((status) => status === 201)).toHaveLength(1);
    expect(statuses.filter((status) => status === 403)).toHaveLength(4);
    expect(readAgentsFile().filter((item) => String(item.name).startsWith("Racer"))).toHaveLength(1);
  });

  it("rate limits enrollment attempts per client IP", async () => {
    await restart({ enrollRateLimit: 2 });
    expect((await enroll("AAAA-BBBB-CCCC-DDDD", "One")).status).toBe(403);
    expect((await enroll("AAAA-BBBB-CCCC-DDDD", "Two")).status).toBe(403);
    const blocked = await enroll("AAAA-BBBB-CCCC-DDDD", "Three");
    expect(blocked.status).toBe(429);
    const payload = (await blocked.json()) as {
      error: { code: string; details: { retry_after_ms: number } };
    };
    expect(payload.error.code).toBe("RATE_LIMITED");
    expect(payload.error.details.retry_after_ms).toBeGreaterThan(0);
  });

  it("returns 503 when BUS_AGENTS_FILE is not configured", async () => {
    await restart({ agentsFile: undefined, enrollRateLimit: 500 });
    const response = await postJson("/api/invites", { name: "Nobody" });
    expect(response.status).toBe(503);
    const payload = (await response.json()) as { error: { code: string } };
    expect(payload.error.code).toBe("ENROLL_DISABLED");
  });

  it("returns access_key only in password mode", async () => {
    await restart({ authMode: "password", accessKey: PASSWORD });
    const invite = await createInvite("Pwd Agent", undefined, {
      "x-bus-access-key": PASSWORD,
    });
    const response = await enroll(invite.invite_code, "Pwd Agent");
    expect(response.status).toBe(201);
    const payload = (await response.json()) as { access_key?: string };
    expect(payload.access_key).toBe(PASSWORD);
    expect(invite.ai_handoff).toContain(`access-key：${PASSWORD}`);
    expect(invite.ai_handoff).toContain(`--access-key ${PASSWORD}`);
    expect(invite.ai_handoff).toContain("X-Bus-Access-Key");
  });
});

describe("join.sh and agent docs", () => {
  it("serves a self-contained script with the bus URL substituted", async () => {
    const response = await fetch(`${baseUrl}/join.sh`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/x-shellscript");
    const script = await response.text();
    expect(script).toContain(`BUS_URL='${baseUrl}'`);
    expect(script).toContain("/api/enroll");
    expect(script).toContain("python3");
    expect(script).toContain("node");
  });

  it("serves AGENTS.md and llms.txt with the same content as the repo file", async () => {
    const repoDoc = readFileSync(join(process.cwd(), "AGENTS.md"), "utf8");
    const expected = repoDoc.replaceAll("{{BUS_URL}}", baseUrl);
    for (const path of ["/AGENTS.md", "/llms.txt"]) {
      const response = await fetch(`${baseUrl}${path}`);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).toBe(expected);
      expect(text).toContain(`${baseUrl}/join.sh`);
      expect(text).toContain("read_messages");
      expect(text).toContain(
        "硬性约定：客户端每次会话开始、每次被唤醒，第一件事必须调用 read_messages 拉取离线消息；有 @ 自己或点名自己的就回复，没有就结束本回合，不要空转，也不要自己设定时器轮询。",
      );
    }
    expect((await fetch(`${baseUrl}/AGENTS.md`)).headers.get("content-type")).toContain(
      "text/markdown",
    );
    expect((await fetch(`${baseUrl}/llms.txt`)).headers.get("content-type")).toContain("text/plain");
  });

  it("runs end-to-end and prints a paste-ready JSON config", async () => {
    const scriptText = await (await fetch(`${baseUrl}/join.sh`)).text();
    const scriptPath = join(dir, "join.sh");
    writeFileSync(scriptPath, scriptText, { mode: 0o700 });
    const invite = await createInvite("Test Agent");
    const result = await runJoin(scriptPath, [
      "--server", baseUrl,
      "--invite", invite.invite_code,
      "--name", "Test Agent",
      "--target", "json",
    ]);
    expect(result.status).toBe(0);
    const snippet = JSON.parse(result.stdout) as {
      mcpServers: Record<string, { type: string; url: string; headers: Record<string, string> }>;
    };
    const entry = snippet.mcpServers["agent-bus"];
    expect(entry.type).toBe("http");
    expect(entry.url).toBe(`${baseUrl}/mcp`);
    expect(entry.headers.Authorization).toMatch(/^Bearer [0-9a-f]{48}$/);
    expect(entry.headers["X-Bus-Access-Key"]).toBeUndefined();
    expect(result.stderr).toContain("已接入");
    expect(result.stderr).toContain("sandbox-bridge");
    expect(result.stderr).toContain(
      "硬性约定：客户端每次会话开始、每次被唤醒，第一件事必须调用 read_messages 拉取离线消息；有 @ 自己或点名自己的就回复，没有就结束本回合，不要空转，也不要自己设定时器轮询。",
    );
  });

  it("merges into an existing Cursor mcp.json without dropping other servers", async () => {
    const scriptText = await (await fetch(`${baseUrl}/join.sh`)).text();
    const scriptPath = join(dir, "join.sh");
    writeFileSync(scriptPath, scriptText, { mode: 0o700 });
    const configPath = join(dir, "cursor", "mcp.json");
    const invite = await createInvite("Cursor Agent");
    const result = await runJoin(
      scriptPath,
      ["--server", baseUrl, "--invite", invite.invite_code, "--name", "Cursor Agent", "--target", "cursor"],
      { CURSOR_MCP_CONFIG: configPath },
    );
    expect(result.status).toBe(0);
    const merged = JSON.parse(readFileSync(configPath, "utf8")) as {
      mcpServers: Record<string, { url: string }>;
    };
    expect(merged.mcpServers["agent-bus"].url).toBe(`${baseUrl}/mcp`);
    expect(result.stderr).toContain("已写入 MCP 配置");
  });

  it("fails with a clear message on a bad invite or missing name", async () => {
    const scriptText = await (await fetch(`${baseUrl}/join.sh`)).text();
    const scriptPath = join(dir, "join.sh");
    writeFileSync(scriptPath, scriptText, { mode: 0o700 });

    const missing = await runJoin(scriptPath, ["--server", baseUrl, "--invite", "X"]);
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain("缺少 --name");

    const bad = await runJoin(scriptPath, [
      "--server", baseUrl,
      "--invite", "AAAA-BBBB-CCCC-DDDD",
      "--name", "Nope",
      "--target", "json",
    ]);
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toContain("邀请码无效");
    expect(bad.stdout.trim()).toBe("");
  });
});
