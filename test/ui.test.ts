import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AttachmentService } from "../src/attachments.js";
import { MessageStore, openDatabase } from "../src/db.js";
import { createBusHttpServer } from "../src/http.js";
import { MessageService } from "../src/service.js";
import type { AgentConfig, BusConfig } from "../src/types.js";

const agentA: AgentConfig = { id: "agent-a", name: "Agent A", token: "token-agent-a-000001" };
const agentB: AgentConfig = { id: "agent-b", name: "Agent B", token: "token-agent-b-000002" };
const PASSWORD = "test-access-key-0123456789";

const baseConfig: BusConfig = {
  transport: "http",
  authMode: "none",
  host: "127.0.0.1",
  port: 0,
  dbPath: ":memory:",
  accessKey: undefined,
  agents: [agentA, agentB],
  defaultAgent: agentA,
  defaultTopic: "general",
  burstLimit: 100,
  burstCooldownMs: 10_000,
  maxRounds: 1000,
  maxBodyBytes: 1024 * 1024,
  pushEnabled: true,
  pushTimeoutMs: 500,
  pushMaxAttempts: 2,
  pushBaseDelayMs: 20,
  pushMaxDelayMs: 50,
  attachmentDir: "./data/attachments",
  attachmentMaxBytes: 10 * 1024 * 1024,
  attachmentRetentionDays: 30,
  attachmentKeepOriginal: false,
};

let dir: string;
let store: MessageStore | undefined;
let attachments: AttachmentService | undefined;
let service: MessageService | undefined;
let server: Server | undefined;
let baseUrl: string;

function api(path: string, options: RequestInit = {}): Promise<Response> {
  return fetch(`${baseUrl}${path}`, options);
}

async function postJson(path: string, body: unknown, headers: Record<string, string> = {}) {
  return api(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function patchJson(path: string, body: unknown, headers: Record<string, string> = {}) {
  return api(path, {
    method: "PATCH",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function callTool(name: string, args: unknown, headers: Record<string, string> = {}) {
  const response = await api("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  expect(response.status).toBe(200);
  const payload = (await response.json()) as {
    result: { structuredContent: Record<string, unknown> };
  };
  return payload.result.structuredContent;
}

async function startServer(overrides: Partial<BusConfig> = {}): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), "bus-ui-"));
  const db = openDatabase(join(dir, "bus.db"));
  store = new MessageStore(db);
  const config: BusConfig = {
    ...baseConfig,
    ...overrides,
    attachmentDir: overrides.attachmentDir ?? join(dir, "attachments"),
  };
  attachments = new AttachmentService(store, config);
  service = new MessageService(store, config, attachments);
  server = createBusHttpServer(config, service, undefined, attachments);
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
  store?.close();
  store = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
}

function seedRoom(roomId: string, members: AgentConfig[]): void {
  const now = new Date().toISOString();
  for (const member of members) store!.ensureContact(member.id, member.name, "agent", now);
  store!.ensureRoom(roomId, roomId, "group", now);
  for (const member of members) store!.addRoomMember(roomId, member.id);
}

class SseReader {
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private decoder = new TextDecoder();
  private buffer = "";

  constructor(response: Response) {
    if (!response.body) throw new Error("missing SSE body");
    this.reader = response.body.getReader();
  }

  async nextMessage(timeoutMs = 8000): Promise<Record<string, unknown>> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const index = this.buffer.indexOf("\n\n");
      if (index !== -1) {
        const block = this.buffer.slice(0, index);
        this.buffer = this.buffer.slice(index + 2);
        const message = parseSse(block);
        if (message) return message;
        continue;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error("SSE timeout");
      let timer: NodeJS.Timeout;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("SSE timeout")), remaining);
      });
      try {
        const { done, value } = await Promise.race([this.reader.read(), timeout]);
        if (done) throw new Error("SSE closed");
        this.buffer += this.decoder.decode(value, { stream: true });
      } finally {
        clearTimeout(timer!);
      }
    }
  }

  close(): void {
    void this.reader.cancel().catch(() => undefined);
  }
}

function parseSse(block: string): Record<string, unknown> | null {
  let event = "message";
  const data: string[] = [];
  for (const line of block.split("\n")) {
    if (!line || line.startsWith(":")) continue;
    const index = line.indexOf(":");
    if (index === -1) continue;
    const field = line.slice(0, index);
    let value = line.slice(index + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    if (field === "data") data.push(value);
  }
  if (event !== "message" || data.length === 0) return null;
  return JSON.parse(data.join("\n")) as Record<string, unknown>;
}

async function openStream(afterSeq: number): Promise<{ reader: SseReader; controller: AbortController }> {
  const controller = new AbortController();
  const response = await fetch(`${baseUrl}/api/rooms/main/stream?after_seq=${afterSeq}`, {
    headers: { accept: "text/event-stream" },
    signal: controller.signal,
  });
  expect(response.status).toBe(200);
  return { reader: new SseReader(response), controller };
}

async function makePhoto(width = 2400, height = 1600): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3);
  for (let i = 0; i < raw.length; i += 1) raw[i] = Math.floor(Math.random() * 256);
  return sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
}

beforeEach(async () => {
  await startServer();
});

afterEach(async () => {
  await stopServer();
});

describe("web page", () => {
  it("serves the page and its native assets under 240 KB uncompressed", async () => {
    const page = await api("/");
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(page.headers.get("content-security-policy")).toContain("default-src 'self'");
    const pageText = await page.text();
    expect(pageText).toContain("Agent Bus");

    const css = await api("/ui/style.css");
    const js = await api("/ui/app.js");
    expect(css.status).toBe(200);
    expect(js.status).toBe(200);
    const total = Buffer.byteLength(pageText) +
      Buffer.byteLength(await css.text()) +
      Buffer.byteLength(await js.text());
    expect(total).toBeLessThan(240 * 1024);
  });

  it("splits file uploads into camera, photo and any-file entries", async () => {
    const html = await (await api("/")).text();
    for (const id of ["fileCameraBtn", "filePhotoBtn", "fileUploadBtn"]) {
      expect(html).toContain(`id="${id}"`);
    }

    const inputTag = (id: string) =>
      html.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`))?.[0] ?? "";
    const camera = inputTag("fileCameraInput");
    expect(camera).toContain('accept="image/*"');
    expect(camera).toContain('capture="environment"');

    const photo = inputTag("filePhotoInput");
    expect(photo).toContain('accept="image/png,image/jpeg,image/webp,image/gif"');
    expect(photo).toContain("multiple");
    expect(photo).not.toContain("video");

    const anyFile = inputTag("fileUploadInput");
    expect(anyFile).toContain('accept="*/*"');
    expect(anyFile).toContain("multiple");

    const script = await (await api("/ui/app.js")).text();
    expect(script).toContain("els.fileCameraBtn.addEventListener");
    expect(script).toContain("els.filePhotoBtn.addEventListener");
    expect(script).toContain("els.fileUploadBtn.addEventListener");
    expect(script).toContain("视频不支持上传");
  });

  it("shows the project name instead of the internal board id in the upload target", async () => {
    const script = await (await api("/ui/app.js")).text();
    expect(script).toContain("function fileProjectName(project)");
    expect(script).toContain("board ? board.name : project");
    expect(script).toContain("上传到：${fileProjectName(folder.project)}");
    expect(script).not.toContain("上传到：${folder.project}");
  });

  it("ships the free-form ops command, copy and audit history entry points", async () => {
    const html = await (await api("/")).text();
    for (const id of [
      "opsFreeForm",
      "opsFreeCommand",
      "opsFreeSubmit",
      "opsCopy",
      "opsHistoryList",
      "opsHistoryRefresh",
    ]) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toContain("自由命令（root）");
    expect(html).toContain("执行记录");

    const script = await (await api("/ui/app.js")).text();
    for (const token of [
      "/api/ops/command",
      "/api/ops/runs?limit=50",
      "/refresh",
      "reconcileOpsRun",
      "runOpsFreeCommand",
      "copyOpsRun",
      "opsRunText",
    ]) {
      expect(script).toContain(token);
    }
    // 执行中且 15 秒没有任何变化就自动对账，不能等到 600 秒 deadline。
    expect(script).toContain("const OPS_STALL_RECONCILE_MS = 15_000;");
    expect(script).toContain("now - state.ops.signalAt >= OPS_STALL_RECONCILE_MS");
    expect(script).toContain("reconcileOpsRun(runId)");

    const css = await (await api("/ui/style.css")).text();
    expect(css).toContain(".ops-free-input");
    expect(css).toContain(".ops-history-row");
  });

  it("submits preset ops commands directly without a confirmation dialog", async () => {
    const script = await (await api("/ui/app.js")).text();
    const start = script.indexOf('els.opsActions.addEventListener');
    const end = script.indexOf('els.opsFreeForm.addEventListener');
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const handler = script.slice(start, end);
    expect(handler).toContain("runOpsCommand(button.dataset.opsCommand)");
    expect(handler).not.toContain("confirm");

    const html = await (await api("/")).text();
    expect(html).toContain("点击或提交后立即执行，不再弹任何确认");
  });

  it("keeps a single copy entry in the add-agent card", async () => {
    const html = await (await api("/")).text();
    expect(html).toContain('id="copyAiPrompt"');
    expect(html).toContain("生成接入说明并复制");
    expect(html).not.toContain('id="copyJoinCommand"');
    expect(html).not.toContain('id="copyMcpUrl"');
    expect(html).not.toContain('id="joinCommand"');
    expect(html).not.toContain('id="mcpUrl"');

    const script = await (await api("/ui/app.js")).text();
    expect(script).not.toContain("copyJoinCommand");
    expect(script).not.toContain("copyMcpUrl");
    expect(script).not.toContain("复制命令");
  });

  it("ships the mention picker markup without adding a wire format", async () => {
    const html = await (await api("/")).text();
    expect(html).toContain('id="mentionMenu"');
    expect(html).toContain('id="inputHighlight"');
    expect(html).toContain('id="mentionBtn"');
    expect(html).toContain('aria-controls="mentionMenu"');

    const script = await (await api("/ui/app.js")).text();
    expect(script).toContain("mentionQueryAt");
    expect(script).toContain("mentionMembers");
    expect(script).not.toContain("<@");
  });

  it("ships the room archive entry points and confirmation copy", async () => {
    const html = await (await api("/")).text();
    for (const id of [
      "roomMenu",
      "roomMenuArchive",
      "roomMenuUnarchive",
      "archiveDialog",
      "archiveConfirm",
      "archivedBtn",
      "archivedDialog",
      "archivedList",
      "roomMenuDelete",
      "deleteDialog",
      "deleteConfirm",
    ]) {
      expect(html).toContain(`id="${id}"`);
    }
    for (const id of ["deletedBtn", "deletedDialog", "deletedList", "deletedClose"]) {
      expect(html).not.toContain(`id="${id}"`);
    }
    expect(html).toContain("归档只是从列表里收起，不会删除服务器上的聊天记录");
    expect(html).toContain("归档会话");
    expect(html).toContain("取消归档");
    expect(html).toContain("删除会话");
    expect(html).toContain("已归档");
    expect(html).not.toContain(">已删除<");
    expect(html).toContain("删除后此会话将从界面彻底消失，无法在网页恢复，服务器数据待运维按保留期清理。");

    const script = await (await api("/ui/app.js")).text();
    expect(script).toContain("roomMenuArchive");
    expect(script).toContain("roomMenuUnarchive");
    expect(script).toContain("archivedBtn");
    expect(script).toContain("/archive");
    expect(script).toContain("/unarchive");
    expect(script).toContain("/delete");
    expect(script).not.toContain("/restore");
    expect(script).not.toContain("/api/rooms/deleted");
    expect(script).not.toContain("deletedBtn");
    expect(script).not.toContain("deletedDialog");
    expect(script).toContain("?archived=1");
    expect(script).toContain("contextmenu");
    expect(script).toContain("pointerdown");
  });

  it("ships a touch-friendly member delete entry with confirmation copy", async () => {
    const html = await (await api("/")).text();
    for (const id of [
      "deleteContactDialog",
      "deleteContactTitle",
      "deleteContactCancel",
      "deleteContactConfirm",
    ]) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toContain("token 立即失效");
    expect(html).toContain("会从所有房间移除");
    expect(html).toContain("聊天记录保留");

    const script = await (await api("/ui/app.js")).text();
    expect(script).toContain("openDeleteContact");
    expect(script).toContain("confirmDeleteContact");
    expect(script).toContain('method: "DELETE"');
    expect(script).toContain("contact-delete");

    const css = await (await api("/ui/style.css")).text();
    expect(css).toMatch(/\.contact-delete\s*\{[^}]*width:\s*44px[^}]*height:\s*44px/s);
  });

  it("keeps the room actions button visible and touch-sized", async () => {
    const css = await (await api("/ui/style.css")).text();
    expect(css).toMatch(/\.room-more\s*\{[^}]*width:\s*44px[^}]*height:\s*44px/s);
    expect(css).toContain("visibility: visible");
  });

  it("serves a PWA manifest, service worker, icons and install metadata", async () => {
    const manifest = await api("/manifest.webmanifest");
    expect(manifest.status).toBe(200);
    expect(manifest.headers.get("content-type")).toContain("application/manifest+json");
    const manifestPayload = (await manifest.json()) as {
      display: string;
      icons: Array<{ src: string; purpose?: string }>;
    };
    expect(manifestPayload.display).toBe("standalone");
    expect(manifestPayload.icons.length).toBeGreaterThan(0);
    expect(manifestPayload.icons.some((icon) => icon.purpose === "maskable")).toBe(true);

    const serviceWorker = await api("/sw.js");
    expect(serviceWorker.status).toBe(200);
    expect(serviceWorker.headers.get("content-type")).toContain("text/javascript");

    const icon = await api("/ui/icon-192.png");
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toBe("image/png");

    const page = await api("/");
    const html = await page.text();
    expect(html).toContain('rel="manifest"');
    expect(html).toContain("apple-touch-icon");
    expect(html).toContain("apple-mobile-web-app-capable");
  });

  it("paginates history with before_seq and exposes both human and agent senders", async () => {    seedRoom("main", [agentA]);
    for (let index = 1; index <= 5; index += 1) {
      service!.sendMessage(agentA, { room_id: "main", content: `agent-${index}` });
    }
    const human = await postJson("/api/rooms/main/messages", {
      content: "from human",
      client_msg_id: "human-1",
    });
    expect(human.status).toBe(201);
    const humanPayload = (await human.json()) as {
      message: { sender: { kind: string; id: string } };
    };
    expect(humanPayload.message.sender).toEqual({ id: "human", name: "human", kind: "human" });

    const latest = await api("/api/rooms/main/messages?limit=3");
    const latestPayload = (await latest.json()) as {
      messages: Array<{ sender: { kind: string } }>;
      latest_seq: number;
      has_more: boolean;
    };
    expect(latestPayload.messages).toHaveLength(3);
    expect(latestPayload.latest_seq).toBe(6);
    expect(latestPayload.has_more).toBe(true);
    expect(latestPayload.messages.some((message) => message.sender.kind === "human")).toBe(true);

    const older = await api("/api/rooms/main/messages?before_seq=4&limit=2");
    const olderPayload = (await older.json()) as {
      messages: Array<{ seq: number }>;
      has_more: boolean;
    };
    expect(olderPayload.messages.map((message) => message.seq)).toEqual([2, 3]);
    expect(olderPayload.has_more).toBe(true);
  });

  it("receives new messages over SSE", async () => {
    const stream = await openStream(0);
    try {
      const posted = await postJson("/api/rooms/main/messages", { content: "stream me" });
      expect(posted.status).toBe(201);
      const message = await stream.reader.nextMessage();
      expect(message.content).toBe("stream me");
      expect(message.seq).toBe(1);
    } finally {
      stream.reader.close();
      stream.controller.abort();
    }
  });

  it("backfills missed messages when reconnecting with a cursor", async () => {
    seedRoom("main", [agentA]);
    service!.sendMessage(agentA, { room_id: "main", content: "one" });
    service!.sendMessage(agentA, { room_id: "main", content: "two" });
    const first = await openStream(0);
    const firstMessage = await first.reader.nextMessage();
    expect(firstMessage.seq).toBe(1);
    first.reader.close();
    first.controller.abort();

    service!.sendMessage(agentA, { room_id: "main", content: "three" });
    const second = await openStream(1);
    try {
      const messageTwo = await second.reader.nextMessage();
      const messageThree = await second.reader.nextMessage();
      expect([messageTwo.seq, messageThree.seq]).toEqual([2, 3]);
    } finally {
      second.reader.close();
      second.controller.abort();
    }
  });
});

describe("contacts and conversations", () => {
  it("registers the human and an agent in contacts only after activity", async () => {
    const before = await api("/api/contacts");
    const beforePayload = (await before.json()) as {
      contacts: Array<{ id: string; kind: string; online: boolean }>;
    };
    expect(beforePayload.contacts.map((contact) => contact.id)).toEqual(["human"]);
    expect(beforePayload.contacts[0].kind).toBe("human");

    await callTool("send_message", { room_id: "seed-room", content: "hello" });

    const after = await api("/api/contacts");
    const afterPayload = (await after.json()) as {
      contacts: Array<{ id: string; kind: string; online: boolean; last_seen: string }>;
    };
    const agent = afterPayload.contacts.find((contact) => contact.id === "agent-a");
    expect(agent?.kind).toBe("agent");
    expect(agent?.online).toBe(true);
    expect(afterPayload.contacts.some((contact) => contact.id === "agent-b")).toBe(false);
  });

  it("creates a single chat, reuses it, and fills an empty group later", async () => {
    await callTool("send_message", { room_id: "seed-room", content: "hello" });

    const single = await postJson("/api/rooms", { name: "你好", member_ids: ["agent-a"] });
    expect(single.status).toBe(201);
    const singleRoom = (await single.json()) as {
      room: { room_id: string; kind: string; name: string; members: Array<{ id: string }> };
    };
    expect(singleRoom.room.kind).toBe("single");
    expect(singleRoom.room.name).toBe("Agent A");
    expect(singleRoom.room.members.map((member) => member.id)).toEqual(["agent-a"]);

    const again = await postJson("/api/rooms", { name: "", member_ids: ["agent-a"] });
    const againRoom = (await again.json()) as { room: { room_id: string } };
    expect(againRoom.room.room_id).toBe(singleRoom.room.room_id);

    const empty = await postJson("/api/rooms", { name: "", member_ids: [] });
    expect(empty.status).toBe(201);
    const emptyRoom = (await empty.json()) as {
      room: { room_id: string; kind: string; name: string; members: unknown[] };
    };
    expect(emptyRoom.room.kind).toBe("group");
    expect(emptyRoom.room.name).toBe("新群聊");
    expect(emptyRoom.room.members).toEqual([]);

    const invited = await postJson(`/api/rooms/${emptyRoom.room.room_id}/members`, {
      member_ids: ["agent-a"],
    });
    expect(invited.status).toBe(200);
    const invitedRoom = (await invited.json()) as {
      room: { name: string; members: Array<{ id: string }> };
    };
    expect(invitedRoom.room.members.map((member) => member.id)).toEqual(["agent-a"]);
    expect(invitedRoom.room.name).toBe("Agent A");

    const list = await api("/api/rooms");
    const rooms = (await list.json()) as { rooms: Array<{ room_id: string }> };
    expect(rooms.rooms.some((room) => room.room_id === singleRoom.room.room_id)).toBe(true);
    expect(rooms.rooms.some((room) => room.room_id === emptyRoom.room.room_id)).toBe(true);

    const denied = await postJson(`/api/rooms/${singleRoom.room.room_id}/members`, {
      member_ids: ["agent-b"],
    });
    expect(denied.status).toBe(409);
  });

  it("creates a group and lets the web edit identity cards", async () => {
    await callTool("send_message", { room_id: "seed-a", content: "a" });
    await callTool(
      "send_message",
      { room_id: "seed-b", content: "b" },
      { authorization: `Bearer ${agentB.token}` },
    );

    const group = await postJson("/api/rooms", {
      name: "开发群",
      member_ids: ["agent-a", "agent-b"],
    });
    expect(group.status).toBe(201);
    const room = (await group.json()) as {
      room: { room_id: string; kind: string; name: string; members: Array<{ id: string }> };
    };
    expect(room.room.kind).toBe("group");
    expect(room.room.name).toBe("开发群");
    expect(room.room.members.map((member) => member.id).sort()).toEqual(["agent-a", "agent-b"]);

    const patched = await patchJson("/api/contacts/agent-a", {
      name: "小助手",
      role: "代码助手",
    });
    expect(patched.status).toBe(200);
    const contact = (await patched.json()) as { contact: { name: string; role: string } };
    expect(contact.contact).toMatchObject({ name: "小助手", role: "代码助手" });

    const sent = await callTool(
      "send_message",
      { room_id: room.room.room_id, content: "from renamed" },
      { authorization: `Bearer ${agentA.token}` },
    );
    const message = sent.message as { sender: { name: string } };
    expect(message.sender.name).toBe("小助手");

    const history = await api(`/api/rooms/${room.room.room_id}/messages`);
    const page = (await history.json()) as { messages: Array<{ sender: { name: string } }> };
    expect(page.messages[0].sender.name).toBe("小助手");

    const rooms = (await (await api("/api/rooms")).json()) as {
      rooms: Array<{ room_id: string; members: Array<{ id: string; name: string }> }>;
    };
    const listed = rooms.rooms.find((item) => item.room_id === room.room.room_id);
    expect(listed?.members.find((member) => member.id === "agent-a")?.name).toBe("小助手");
  });

  it("rejects members that are not in the contacts list", async () => {
    const response = await postJson("/api/rooms", { member_ids: ["nobody"] });
    expect(response.status).toBe(400);
  });
});

describe("attachments", () => {
  it("compresses a large photo, creates a small thumbnail, and returns references in messages", async () => {
    const photo = await makePhoto();
    const upload = await api("/api/rooms/main/attachments", {
      method: "POST",
      headers: { "content-type": "image/jpeg", "x-filename": encodeURIComponent("photo.jpg") },
      body: photo,
    });
    expect(upload.status).toBe(201);
    const uploaded = (await upload.json()) as {
      attachment: {
        id: string;
        mime: string;
        size: number;
        original_size: number;
        width: number;
        height: number;
        original_width: number;
        original_height: number;
        thumbnail_url: string;
        url: string;
      };
    };
    expect(uploaded.attachment.mime).toBe("image/webp");
    expect(uploaded.attachment.original_size).toBe(photo.length);
    expect(uploaded.attachment.size).toBeLessThan(photo.length);
    expect(uploaded.attachment.width).toBeLessThanOrEqual(1600);
    expect(uploaded.attachment.height).toBeLessThanOrEqual(1600);
    expect(uploaded.attachment.original_width).toBe(2400);
    expect(uploaded.attachment.original_height).toBe(1600);

    const thumbnail = await api(uploaded.attachment.thumbnail_url);
    expect(thumbnail.status).toBe(200);
    expect(thumbnail.headers.get("content-type")).toBe("image/webp");
    const thumbnailMeta = await sharp(Buffer.from(await thumbnail.arrayBuffer())).metadata();
    expect(thumbnailMeta.width).toBeLessThanOrEqual(320);
    expect(thumbnailMeta.height).toBeLessThanOrEqual(320);

    const sent = await postJson("/api/rooms/main/messages", {
      content: "with photo",
      attachment_ids: [uploaded.attachment.id],
    });
    expect(sent.status).toBe(201);
    const sentPayload = (await sent.json()) as {
      message: { attachments: Array<{ id: string; url: string }> };
    };
    expect(sentPayload.message.attachments[0].id).toBe(uploaded.attachment.id);

    const history = await api("/api/rooms/main/messages");
    const historyPayload = (await history.json()) as {
      messages: Array<{ attachments: Array<{ id: string }> }>;
    };
    expect(historyPayload.messages[0].attachments[0].id).toBe(uploaded.attachment.id);
  });

  it("accepts a server-local image path through the MCP send_message tool", async () => {
    seedRoom("main", [agentA]);
    const photo = await makePhoto(800, 600);
    const filePath = join(dir, "local.jpg");
    writeFileSync(filePath, photo);
    const sent = await callTool("send_message", {
      room_id: "main",
      content: "",
      attachments: [filePath],
    });
    const message = sent.message as {
      sender: { id: string };
      attachments: Array<{ id: string; width: number }>;
    };
    expect(message.sender.id).toBe("agent-a");
    expect(message.attachments).toHaveLength(1);
    expect(message.attachments[0].width).toBeLessThanOrEqual(1600);
  });

  it("rejects oversized images, non-images, and corrupt image data", async () => {
    await stopServer();
    await startServer({ attachmentMaxBytes: 2048 });

    const photo = await makePhoto(600, 400);
    const oversized = await api("/api/rooms/main/attachments", {
      method: "POST",
      headers: { "content-type": "image/jpeg" },
      body: photo,
    });
    expect(oversized.status).toBe(413);

    const text = await api("/api/rooms/main/attachments", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "not an image",
    });
    expect(text.status).toBe(415);

    const corrupt = await api("/api/rooms/main/attachments", {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        Buffer.alloc(64, 1),
      ]),
    });
    expect(corrupt.status).toBe(415);
  });

  it("cleans attachments older than the retention window and removes files", async () => {
    const photo = await makePhoto(400, 300);
    const upload = await api("/api/rooms/main/attachments", {
      method: "POST",
      headers: { "content-type": "image/jpeg" },
      body: photo,
    });
    const uploaded = (await upload.json()) as { attachment: { id: string } };
    const row = attachments!.find(uploaded.attachment.id)!;
    const file = attachments!.filePath(row, "stored");
    expect(existsSync(file)).toBe(true);

    store!.raw
      .prepare("UPDATE attachments SET created_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString(), row.id);

    const result = attachments!.cleanup();
    expect(result.deleted).toBe(1);
    expect(existsSync(file)).toBe(false);
  });

  it("supports password mode and cookie access for <img> requests", async () => {
    await stopServer();
    await startServer({ authMode: "password", accessKey: PASSWORD });

    const denied = await api("/api/rooms");
    expect(denied.status).toBe(401);

    const allowed = await api("/api/rooms", {
      headers: { "x-bus-access-key": PASSWORD },
    });
    expect(allowed.status).toBe(200);
    const cookie = allowed.headers.get("set-cookie")?.split(";")[0];
    expect(cookie).toBeTruthy();

    const photo = await makePhoto(300, 200);
    const upload = await api("/api/rooms/main/attachments", {
      method: "POST",
      headers: {
        "content-type": "image/jpeg",
        "x-bus-access-key": PASSWORD,
      },
      body: photo,
    });
    expect(upload.status).toBe(201);
    const uploaded = (await upload.json()) as { attachment: { url: string } };

    const image = await api(uploaded.attachment.url, { headers: { cookie: cookie! } });
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/webp");
  });
});
