import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MessageStore, openDatabase } from "../src/db.js";
import { createBusHttpServer } from "../src/http.js";
import { MessageService } from "../src/service.js";
import type { AgentConfig, BusConfig } from "../src/types.js";

const agentA: AgentConfig = { id: "agent-a", name: "Agent A", token: "token-agent-a-000001" };

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "/opt/google/chrome/chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/local/bin/chromium",
  "/usr/local/bin/google-chrome",
].filter((value): value is string => Boolean(value));
const chromePath = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));

const baseConfig: BusConfig = {
  transport: "http",
  authMode: "none",
  host: "127.0.0.1",
  port: 0,
  dbPath: ":memory:",
  accessKey: undefined,
  agents: [agentA],
  defaultAgent: agentA,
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

type CdpMessage = {
  id?: number;
  result?: Record<string, unknown>;
  error?: { message?: string };
};

class CdpClient {
  private socket: WebSocket;
  private nextId = 0;
  private pending = new Map<
    number,
    { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }
  >();

  constructor(url: string) {
    this.socket = new WebSocket(url);
    this.socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as CdpMessage;
      if (typeof message.id !== "number") return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message || "CDP error"));
      else pending.resolve(message.result ?? {});
    });
  }

  open(): Promise<void> {
    if (this.socket.readyState === WebSocket.OPEN) return Promise.resolve();
    return new Promise((resolve, reject) => {
      this.socket.addEventListener("open", () => resolve(), { once: true });
      this.socket.addEventListener("error", () => reject(new Error("CDP socket error")), {
        once: true,
      });
    });
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    this.socket.close();
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForPath(path: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(path)) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${path}`);
    await sleep(100);
  }
}

type ChromeSession = {
  process: ChildProcess;
  client: CdpClient;
  profile: string;
};

async function stopChrome(session: ChromeSession): Promise<void> {
  session.client.close();
  const child = session.process;
  if (child.pid) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }
  if (child.exitCode === null && child.signalCode === null) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 2000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      rmSync(session.profile, { recursive: true, force: true });
      return;
    } catch {
      await sleep(100);
    }
  }
}

async function launchChrome(): Promise<ChromeSession> {
  if (!chromePath) throw new Error("chrome not found");
  const profile = mkdtempSync(join(tmpdir(), "bus-archive-chrome-"));
  const child = spawn(
    chromePath,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--remote-debugging-port=0",
      "--remote-allow-origins=*",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: "ignore", detached: true },
  );
  const portFile = join(profile, "DevToolsActivePort");
  await waitForPath(portFile);
  const port = readFileSync(portFile, "utf8").split("\n")[0]?.trim();
  if (!port) throw new Error("chrome did not expose a debugging port");

  const deadline = Date.now() + 15000;
  let target: { type: string; webSocketDebuggerUrl: string } | undefined;
  while (!target) {
    if (Date.now() > deadline) throw new Error("timed out waiting for chrome target");
    try {
      const list = (await fetch(`http://127.0.0.1:${port}/json/list`).then((response) =>
        response.json(),
      )) as Array<{ type: string; webSocketDebuggerUrl: string }>;
      target = list.find((item) => item.type === "page");
    } catch {
      await sleep(100);
    }
  }

  const client = new CdpClient(target.webSocketDebuggerUrl);
  await client.open();
  return { process: child, client, profile };
}

async function evaluate<T>(client: CdpClient, expression: string): Promise<T> {
  const result = (await client.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  })) as { result?: { value?: T }; exceptionDetails?: { text?: string } };
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text || "runtime evaluation failed");
  }
  return result.result?.value as T;
}

async function waitForCondition(
  client: CdpClient,
  expression: string,
  timeoutMs = 10000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await evaluate<boolean>(client, `Boolean(${expression})`)) return;
    await sleep(60);
  }
  throw new Error(`condition not met: ${expression}`);
}

async function pressKey(client: CdpClient, key: string, code: string, keyCode: number): Promise<void> {
  await client.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key,
    code,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
  });
  await client.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key,
    code,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
  });
}

let dir = "";
let store: MessageStore | undefined;
let server: Server | undefined;
let baseUrl = "";
let chrome: ChromeSession | undefined;

async function postHumanMessage(roomId: string, content: string): Promise<void> {
  const response = await fetch(`${baseUrl}/api/rooms/${roomId}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content }),
  });
  expect(response.status).toBe(201);
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "bus-archive-ui-"));
  const database = openDatabase(join(dir, "bus.db"));
  store = new MessageStore(database);
  const config: BusConfig = { ...baseConfig, attachmentDir: join(dir, "attachments") };
  const service = new MessageService(store, config);
  server = createBusHttpServer(config, service);
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("failed to bind test server");
  baseUrl = `http://127.0.0.1:${address.port}`;

  const now = new Date().toISOString();
  store.ensureContact(agentA.id, agentA.name, "agent", now);
  store.ensureRoom("project", "项目讨论", "group", now);
  store.addRoomMember("project", agentA.id);
  store.ensureRoom("random", "闲聊", "group", now);

  await postHumanMessage("project", "保留我");
  await postHumanMessage("random", "随便聊聊");

  chrome = await launchChrome();
  const client = chrome.client;
  await client.send("Page.enable");
  await client.send("Runtime.enable");
  await client.send("Emulation.setDeviceMetricsOverride", {
    width: 320,
    height: 640,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await client.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
}, 30000);

afterAll(async () => {
  if (chrome) await stopChrome(chrome);
  chrome = undefined;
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
});

describe.skipIf(!chromePath)("room archive UI at 320px", () => {
  it(
    "opens the ⋯ menu, confirms archiving, and restores from the archived list",
    async () => {
      const client = chrome!.client;
      await client.send("Page.navigate", { url: `${baseUrl}/?room=project` });
      await waitForCondition(
        client,
        `document.querySelector('#roomTitle')?.textContent === '项目讨论'`,
      );
      await waitForCondition(
        client,
        `document.querySelectorAll('.room-item[data-room-id]').length === 2`,
      );

      const layout = await evaluate<{ scrollWidth: number; innerWidth: number }>(
        client,
        `({ scrollWidth: document.documentElement.scrollWidth, innerWidth })`,
      );
      expect(layout.innerWidth).toBe(320);
      expect(layout.scrollWidth).toBeLessThanOrEqual(321);

      await evaluate(client, `document.querySelector('#openSidebar').click()`);
      await waitForCondition(
        client,
        `document.querySelector('#sidebar').getBoundingClientRect().left >= 0`,
      );

      const openedMenu = await evaluate<{ text: string; left: number; right: number; top: number; bottom: number }>(
        client,
        `(() => {
          const row = document.querySelector('.room-item[data-room-id="project"]');
          row.dispatchEvent(new MouseEvent('contextmenu', {
            bubbles: true, cancelable: true, clientX: 40, clientY: 60,
          }));
          const menu = document.querySelector('#roomMenu');
          const rect = menu.getBoundingClientRect();
          return {
            text: menu.textContent,
            left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
          };
        })()`,
      );
      expect(openedMenu.text).toContain("删除会话");
      expect(openedMenu.left).toBeGreaterThanOrEqual(0);
      expect(openedMenu.right).toBeLessThanOrEqual(320.5);
      expect(openedMenu.top).toBeGreaterThanOrEqual(0);
      expect(openedMenu.bottom).toBeLessThanOrEqual(640.5);

      await pressKey(client, "Escape", "Escape", 27);
      await waitForCondition(client, `document.querySelector('#roomMenu').hidden`);

      await evaluate(
        client,
        `document.querySelector('.room-item[data-room-id="project"] .room-more').click()`,
      );
      await waitForCondition(client, `!document.querySelector('#roomMenu').hidden`);
      await evaluate(client, `document.querySelector('#roomMenuArchive').click()`);
      await waitForCondition(client, `!document.querySelector('#archiveDialog').hidden`);

      const copy = await evaluate<string>(
        client,
        `document.querySelector('#archiveDesc').textContent`,
      );
      expect(copy).toContain("仅从列表移除，记录保留，可在已归档里恢复");

      const dialog = await evaluate<{ left: number; right: number }>(
        client,
        `(() => {
          const rect = document.querySelector('#archiveDialog .dialog').getBoundingClientRect();
          return { left: rect.left, right: rect.right };
        })()`,
      );
      expect(dialog.left).toBeGreaterThanOrEqual(0);
      expect(dialog.right).toBeLessThanOrEqual(320.5);

      await evaluate(client, `document.querySelector('#archiveConfirm').click()`);
      await waitForCondition(
        client,
        `document.querySelector('#archiveDialog').hidden && !document.querySelector('.room-item[data-room-id="project"]')`,
      );

      const defaultRooms = (await fetch(`${baseUrl}/api/rooms`).then((response) =>
        response.json(),
      )) as { rooms: Array<{ room_id: string }> };
      expect(defaultRooms.rooms.map((room) => room.room_id)).not.toContain("project");
      const archivedRooms = (await fetch(`${baseUrl}/api/rooms?archived=1`).then((response) =>
        response.json(),
      )) as { rooms: Array<{ room_id: string }> };
      expect(archivedRooms.rooms.map((room) => room.room_id)).toContain("project");

      await evaluate(client, `document.querySelector('#archivedBtn').click()`);
      await waitForCondition(
        client,
        `!document.querySelector('#archivedDialog').hidden && Boolean(document.querySelector('.archived-item[data-room-id="project"]'))`,
      );
      expect(
        await evaluate<string>(
          client,
          `document.querySelector('.archived-item[data-room-id="project"] .archived-restore').textContent`,
        ),
      ).toBe("恢复");

      await evaluate(
        client,
        `document.querySelector('.archived-item[data-room-id="project"] .archived-restore').click()`,
      );
      await waitForCondition(
        client,
        `Boolean(document.querySelector('#archivedList .archived-empty')) && Boolean(document.querySelector('.room-item[data-room-id="project"]'))`,
      );

      const restoredRooms = (await fetch(`${baseUrl}/api/rooms`).then((response) =>
        response.json(),
      )) as { rooms: Array<{ room_id: string }> };
      expect(restoredRooms.rooms.map((room) => room.room_id)).toContain("project");

      await evaluate(client, `document.querySelector('#archivedClose').click()`);
      await waitForCondition(client, `document.querySelector('#archivedDialog').hidden`);

      await evaluate(
        client,
        `(() => {
          const row = document.querySelector('.room-item[data-room-id="project"]');
          row.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, button: 0, clientX: 40, clientY: 60, pointerType: 'touch',
          }));
          return true;
        })()`,
      );
      await sleep(700);
      await waitForCondition(client, `!document.querySelector('#roomMenu').hidden`);
      expect(await evaluate<string>(client, `document.querySelector('#roomMenu').textContent`)).toContain(
        "删除会话",
      );
      await evaluate(
        client,
        `document.querySelector('.room-item[data-room-id="project"]').dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }))`,
      );
      await pressKey(client, "Escape", "Escape", 27);
      await waitForCondition(client, `document.querySelector('#roomMenu').hidden`);
    },
    40000,
  );
});
