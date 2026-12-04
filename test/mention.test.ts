import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AttachmentService } from "../src/attachments.js";
import { MessageStore, openDatabase } from "../src/db.js";
import { createBusHttpServer } from "../src/http.js";
import { MessageService } from "../src/service.js";
import type { AgentConfig, BusConfig } from "../src/types.js";

const agentA: AgentConfig = { id: "agent-a", name: "Hermes 运维", token: "token-agent-a-000001" };
const agentB: AgentConfig = { id: "agent-b", name: "Codex 审核", token: "token-agent-b-000002" };
const extraMembers: AgentConfig[] = [
  "Nova 文档",
  "Atlas 测试",
  "Orion 部署",
  "Luna 设计",
  "Titan 数据",
  "Echo 监控",
  "Vega 研究",
  "Pico 笔记",
  "Rune 契约",
  "Milo 运营",
].map((name, index) => ({ id: `agent-extra-${index}`, name, token: `token-extra-${index}` }));
const GROUP_MEMBERS = [agentA, agentB, ...extraMembers];
const GROUP_ROOM = "mention-group";
const SINGLE_ROOM = "single-room";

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

type CdpMessage = {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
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
  private listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();

  constructor(url: string) {
    this.socket = new WebSocket(url);
    this.socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as CdpMessage;
      if (typeof message.id === "number") {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message || "CDP error"));
        else pending.resolve(message.result ?? {});
        return;
      }
      if (!message.method) return;
      for (const listener of this.listeners.get(message.method) ?? []) {
        listener(message.params ?? {});
      }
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

  waitFor(method: string, timeoutMs = 15000): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const listeners = this.listeners.get(method) ?? new Set();
      this.listeners.set(method, listeners);
      const timer = setTimeout(() => {
        listeners.delete(listener);
        reject(new Error(`timed out waiting for ${method}`));
      }, timeoutMs);
      const listener = (params: Record<string, unknown>) => {
        clearTimeout(timer);
        listeners.delete(listener);
        resolve(params);
      };
      listeners.add(listener);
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
  const profile = mkdtempSync(join(tmpdir(), "bus-chrome-"));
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

async function navigate(client: CdpClient, url: string, title: string): Promise<void> {
  const loaded = client.waitFor("Page.loadEventFired");
  await client.send("Page.navigate", { url });
  await loaded;
  await waitForCondition(
    client,
    `document.querySelector('#roomTitle')?.textContent === ${JSON.stringify(title)}`,
  );
}

async function resetInput(client: CdpClient): Promise<void> {
  await evaluate(
    client,
    `(() => {
      const input = document.querySelector('#input');
      input.value = '';
      input.focus();
      input.setSelectionRange(0, 0);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`,
  );
}

async function typeText(client: CdpClient, text: string): Promise<void> {
  await client.send("Input.insertText", { text });
}

async function pressKey(
  client: CdpClient,
  key: string,
  code: string,
  windowsVirtualKeyCode: number,
): Promise<void> {
  await client.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key,
    code,
    windowsVirtualKeyCode,
    nativeVirtualKeyCode: windowsVirtualKeyCode,
  });
  await client.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key,
    code,
    windowsVirtualKeyCode,
    nativeVirtualKeyCode: windowsVirtualKeyCode,
  });
}

let dir = "";
let store: MessageStore | undefined;
let server: Server | undefined;
let baseUrl = "";
let chrome: ChromeSession | undefined;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "bus-mention-"));
  const database = openDatabase(join(dir, "bus.db"));
  store = new MessageStore(database);
  const config: BusConfig = {
    ...baseConfig,
    attachmentDir: join(dir, "attachments"),
  };
  const attachments = new AttachmentService(store, config);
  const service = new MessageService(store, config, attachments);
  server = createBusHttpServer(config, service, undefined, attachments);
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("failed to bind test server");
  baseUrl = `http://127.0.0.1:${address.port}`;

  const now = new Date().toISOString();
  for (const agent of GROUP_MEMBERS) {
    store.ensureContact(agent.id, agent.name, "agent", now);
  }
  store.ensureRoom(GROUP_ROOM, "测试群", "group", now);
  for (const agent of GROUP_MEMBERS) store.addRoomMember(GROUP_ROOM, agent.id);
  store.ensureRoom(SINGLE_ROOM, agentA.name, "single", now);
  store.addRoomMember(SINGLE_ROOM, agentA.id);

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

describe.skipIf(!chromePath)("mention picker in a headless browser", () => {
  it(
    "opens above the composer at 320px, filters, selects, and stays closed in single chats",
    async () => {
      const client = chrome!.client;
      await navigate(client, `${baseUrl}/?room=${GROUP_ROOM}`, "测试群");
      await waitForCondition(
        client,
        `document.querySelector('#mentionBtn') && !document.querySelector('#mentionBtn').hidden`,
      );

      await resetInput(client);
      await typeText(client, "@");
      await waitForCondition(
        client,
        `document.querySelector('#mentionMenu') && !document.querySelector('#mentionMenu').hidden`,
      );

      const opened = await evaluate<{
        names: string[];
        menu: { top: number; left: number; right: number; bottom: number };
        input: { top: number; left: number; right: number };
        scrollHeight: number;
        clientHeight: number;
        width: number;
      }>(
        client,
        `(() => {
          const menu = document.querySelector('#mentionMenu');
          const input = document.querySelector('#input');
          const menuRect = menu.getBoundingClientRect();
          const inputRect = input.getBoundingClientRect();
          return {
            names: [...menu.querySelectorAll('.mention-item .mention-name')].map((item) => item.textContent),
            menu: { top: menuRect.top, left: menuRect.left, right: menuRect.right, bottom: menuRect.bottom },
            input: { top: inputRect.top, left: inputRect.left, right: inputRect.right },
            scrollHeight: menu.scrollHeight,
            clientHeight: menu.clientHeight,
            width: innerWidth,
          };
        })()`,
      );
      expect(opened.width).toBe(320);
      expect(opened.names).toHaveLength(GROUP_MEMBERS.length);
      expect(opened.names).toEqual(
        expect.arrayContaining(["Codex 审核", "Hermes 运维"]),
      );
      expect(opened.menu.bottom).toBeLessThanOrEqual(opened.input.top + 1);
      expect(opened.menu.left).toBeGreaterThanOrEqual(0);
      expect(opened.menu.right).toBeLessThanOrEqual(320.5);
      expect(opened.menu.top).toBeGreaterThanOrEqual(0);
      expect(opened.scrollHeight).toBeGreaterThan(opened.clientHeight);
      const scrolled = await evaluate<number>(
        client,
        `(() => {
          const menu = document.querySelector('#mentionMenu');
          menu.scrollTop = menu.scrollHeight;
          return menu.scrollTop;
        })()`,
      );
      expect(scrolled).toBeGreaterThan(0);

      await typeText(client, "her");
      await waitForCondition(
        client,
        `document.querySelectorAll('#mentionMenu .mention-item').length === 1`,
      );
      const filtered = await evaluate<string>(
        client,
        `document.querySelector('#mentionMenu .mention-name').textContent`,
      );
      expect(filtered).toBe("Hermes 运维");

      await pressKey(client, "Enter", "Enter", 13);
      await waitForCondition(
        client,
        `document.querySelector('#mentionMenu').hidden`,
      );
      const selected = await evaluate<{ value: string; marks: string[] }>(
        client,
        `(() => ({
          value: document.querySelector('#input').value,
          marks: [...document.querySelectorAll('#inputHighlight mark')].map((mark) => mark.textContent),
        }))()`,
      );
      expect(selected.value).toBe("@Hermes 运维 ");
      expect(selected.marks).toEqual(["@Hermes 运维"]);
      expect(selected.value).not.toContain("<@");

      await typeText(client, "处理一下");
      await pressKey(client, "Enter", "Enter", 13);
      await waitForCondition(client, `document.querySelector('#input').value === ''`);
      const history = (await fetch(`${baseUrl}/api/rooms/${GROUP_ROOM}/messages`).then(
        (response) => response.json(),
      )) as { messages: Array<{ content: string }> };
      const latest = history.messages[history.messages.length - 1];
      expect(latest.content).toBe("@Hermes 运维 处理一下");
      expect(latest.content).not.toContain("<@");

      await resetInput(client);
      await typeText(client, "@");
      await waitForCondition(
        client,
        `document.querySelectorAll('#mentionMenu .mention-item').length === ${GROUP_MEMBERS.length}`,
      );
      await pressKey(client, "ArrowDown", "ArrowDown", 40);
      const activeName = await evaluate<string>(
        client,
        `document.querySelector('#mentionMenu .mention-item.active .mention-name').textContent`,
      );
      await pressKey(client, "Enter", "Enter", 13);
      await waitForCondition(client, `document.querySelector('#mentionMenu').hidden`);
      expect(await evaluate<string>(client, `document.querySelector('#input').value`)).toBe(
        `@${activeName} `,
      );

      await resetInput(client);
      await typeText(client, "@");
      await waitForCondition(
        client,
        `document.querySelectorAll('#mentionMenu .mention-item').length === ${GROUP_MEMBERS.length}`,
      );
      const hermesIndex = await evaluate<number>(
        client,
        `[...document.querySelectorAll('#mentionMenu .mention-name')].findIndex((item) => item.textContent === 'Hermes 运维')`,
      );
      expect(hermesIndex).toBeGreaterThanOrEqual(0);
      await evaluate(
        client,
        `document.querySelectorAll('#mentionMenu .mention-item')[${hermesIndex}].click()`,
      );
      await waitForCondition(client, `document.querySelector('#mentionMenu').hidden`);
      expect(await evaluate<string>(client, `document.querySelector('#input').value`)).toBe(
        "@Hermes 运维 ",
      );

      await resetInput(client);
      await evaluate(client, `document.querySelector('#mentionBtn').click()`);
      await waitForCondition(
        client,
        `document.querySelector('#mentionMenu') && !document.querySelector('#mentionMenu').hidden`,
      );
      expect(await evaluate<string>(client, `document.querySelector('#input').value`)).toBe("@");
      await pressKey(client, "Escape", "Escape", 27);
      await waitForCondition(client, `document.querySelector('#mentionMenu').hidden`);

      await navigate(client, `${baseUrl}/?room=${SINGLE_ROOM}`, "Hermes 运维");
      await waitForCondition(
        client,
        `document.querySelector('#mentionBtn') && document.querySelector('#mentionBtn').hidden`,
      );
      await resetInput(client);
      await typeText(client, "@");
      await sleep(250);
      const single = await evaluate<{ hidden: boolean; value: string }>(
        client,
        `(() => ({
          hidden: document.querySelector('#mentionMenu').hidden,
          value: document.querySelector('#input').value,
        }))()`,
      );
      expect(single.hidden).toBe(true);
      expect(single.value).toBe("@");
    },
    30000,
  );
});
