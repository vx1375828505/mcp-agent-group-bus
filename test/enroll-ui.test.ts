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
const INVITE_PATTERN = /^[A-HJ-NP-Z2-9]{8}$/;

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

type ChromeSession = { process: ChildProcess; client: CdpClient; profile: string };

async function launchChrome(): Promise<ChromeSession> {
  if (!chromePath) throw new Error("chrome not found");
  const profile = mkdtempSync(join(tmpdir(), "bus-enroll-chrome-"));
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

let dir = "";
let store: MessageStore | undefined;
let server: Server | undefined;
let baseUrl = "";
let chrome: ChromeSession | undefined;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "bus-enroll-ui-"));
  const database = openDatabase(join(dir, "bus.db"));
  store = new MessageStore(database);
  const config: BusConfig = {
    ...baseConfig,
    attachmentDir: join(dir, "attachments"),
    agentsFile: join(dir, "agents.json"),
  };
  const service = new MessageService(store, config);
  server = createBusHttpServer(config, service);
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("failed to bind test server");
  baseUrl = `http://127.0.0.1:${address.port}`;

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

async function openContacts(): Promise<CdpClient> {
  const client = chrome!.client;
  await client.send("Page.navigate", { url: `${baseUrl}/` });
  await waitForCondition(
    client,
    `Boolean(document.querySelector('#navInvites')) && document.querySelector('#roomList').children.length > 0`,
  );
  await evaluate(client, `document.querySelector('#navInvites').click()`);
  await waitForCondition(
    client,
    `document.querySelector('#invitesView') && !document.querySelector('#invitesView').hidden`,
  );
  return client;
}

async function submitInvite(name: string): Promise<void> {
  const client = chrome!.client;
  await evaluate(
    client,
    `(() => {
      const input = document.querySelector('#enrollName');
      input.value = ${JSON.stringify(name)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#enrollTtl').value = '24';
      document.querySelector('#enrollForm').requestSubmit();
    })()`,
  );
}

type InviteUiSnapshot = {
  code: string;
  meta: string;
  copyCode: string;
  copyAi: string;
  resultHidden: boolean;
  errorHidden: boolean;
  errorText: string;
  resultCards: number;
  rows: number;
  rowText: string;
  result: { top: number; bottom: number; left: number; right: number; width: number; height: number };
  list: { top: number; bottom: number };
  input: { top: number; bottom: number; width: number };
  select: { top: number; bottom: number; left: number; right: number };
  button: { top: number; bottom: number; left: number; right: number };
  dialog: { top: number; bottom: number };
};

function snapshotExpression(): string {
  return `(() => {
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
    };
    const dialogEl = document.querySelector('#invitesView');
    return {
      code: document.querySelector('#enrollCode').textContent,
      meta: document.querySelector('#enrollMeta').textContent,
      copyCode: document.querySelector('#copyInviteCode').textContent,
      copyAi: document.querySelector('#copyAiPrompt').textContent,
      resultHidden: document.querySelector('#enrollResult').hidden,
      errorHidden: document.querySelector('#enrollError').hidden,
      errorText: document.querySelector('#enrollError').textContent,
      resultCards: document.querySelectorAll('#enrollResult').length,
      rows: document.querySelectorAll('#inviteList .invite-row').length,
      rowText: document.querySelector('#inviteList').innerText,
      result: rect(document.querySelector('#enrollResult')),
      list: rect(document.querySelector('#inviteList')),
      input: rect(document.querySelector('#enrollName')),
      select: rect(document.querySelector('#enrollTtl')),
      button: rect(document.querySelector('#enrollCreate')),
      dialog: rect(dialogEl),
    };
  })()`;
}

describe.skipIf(!chromePath)("add-agent invite result UI at 320px", () => {
  it(
    "renders one current result card with code, expiry and copy entries above history",
    async () => {
      const client = await openContacts();

      await submitInvite("豆包");
      await waitForCondition(client, `!document.querySelector('#enrollResult').hidden`);
      const first = await evaluate<InviteUiSnapshot>(client, snapshotExpression());

      expect(first.code).toMatch(INVITE_PATTERN);
      expect(first.meta).toContain("有效期至");
      expect(first.meta).toContain("一次性");
      expect(first.copyCode).toBe("复制接入码");
      expect(first.copyAi).toBe("生成接入说明并复制");
      expect(first.errorHidden).toBe(true);
      expect(first.resultCards).toBe(1);
      expect(first.result.width).toBeGreaterThan(150);
      expect(first.result.height).toBeGreaterThan(80);
      expect(first.result.top).toBeGreaterThanOrEqual(first.dialog.top - 1);
      // 结果卡必须在历史列表上方，不能被历史记录遮挡。
      expect(first.result.bottom).toBeLessThanOrEqual(first.list.top + 1);
      expect(first.rows).toBeGreaterThanOrEqual(1);
      expect(first.rowText).toContain(first.code);

      // 手机宽度下输入框独占一行，按钮和下拉不与输入框重叠。
      expect(first.input.width).toBeGreaterThan(150);
      expect(first.input.bottom).toBeLessThanOrEqual(first.select.top + 1);
      expect(first.input.bottom).toBeLessThanOrEqual(first.button.top + 1);
      expect(first.select.right).toBeLessThanOrEqual(first.button.left + 1);

      const firstCode = first.code;
      await submitInvite("豆包");
      await waitForCondition(
        client,
        `document.querySelector('#enrollCode').textContent !== ${JSON.stringify(firstCode)}`,
      );
      const second = await evaluate<InviteUiSnapshot>(client, snapshotExpression());

      expect(second.code).toMatch(INVITE_PATTERN);
      expect(second.code).not.toBe(firstCode);
      expect(second.resultHidden).toBe(false);
      expect(second.resultCards).toBe(1);
      expect(second.rows).toBeGreaterThanOrEqual(2);
      expect(second.rowText).toContain(firstCode);
      expect(second.rowText).toContain(second.code);
      expect(second.result.bottom).toBeLessThanOrEqual(second.list.top + 1);
    },
    40000,
  );

  it(
    "renames the page to members and pins the human owner without actions",
    async () => {
      const client = await openContacts();
      await waitForCondition(
        client,
        `Boolean(document.querySelector('#contactList .member-owner-badge'))`,
      );
      const snapshot = await evaluate<{
        navText: string;
        title: string;
        meta: string;
        ownerText: string;
        ownerActions: number;
        ownerFirst: boolean;
      }>(
        client,
        `(() => {
          const nav = document.querySelector('#navInvites');
          const owner = document.querySelector('#contactList .member-owner');
          const firstRow = document.querySelector('#inviteList .invite-row');
          return {
            navText: nav ? nav.innerText : '',
            title: document.querySelector('#roomTitle').textContent,
            meta: document.querySelector('#roomMeta').textContent,
            ownerText: owner ? owner.innerText : '',
            ownerActions: document.querySelectorAll('#contactList button').length,
            ownerFirst: Boolean(owner && (!firstRow || (owner.compareDocumentPosition(firstRow) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0)),
          };
        })()`,
      );

      expect(snapshot.navText).toContain("成员");
      expect(snapshot.title).toBe("成员");
      expect(snapshot.meta).toContain("主人");
      expect(snapshot.ownerText).toContain("主人 · 最高权限");
      expect(snapshot.ownerActions).toBe(0);
      expect(snapshot.ownerFirst).toBe(true);
    },
    40000,
  );

  it(
    "shows an explicit error and clears the stale result when generation fails",
    async () => {
      const client = await openContacts();

      await submitInvite("豆包");
      await waitForCondition(client, `!document.querySelector('#enrollResult').hidden`);

      await evaluate(
        client,
        `(() => {
          window.__originalFetch = window.fetch;
          window.fetch = (url, options) => {
            if (String(url).includes('/api/invites') && options && options.method === 'POST') {
              return Promise.resolve(new Response(
                JSON.stringify({ error: { code: 'INVITE_UNAVAILABLE', message: '接入码服务暂不可用' } }),
                { status: 500, headers: { 'Content-Type': 'application/json' } },
              ));
            }
            return window.__originalFetch(url, options);
          };
        })()`,
      );

      try {
        await submitInvite("豆包");
        await waitForCondition(client, `!document.querySelector('#enrollError').hidden`);
        const failed = await evaluate<InviteUiSnapshot>(client, snapshotExpression());

        expect(failed.errorText).toContain("接入码服务暂不可用");
        expect(failed.resultHidden).toBe(true);
        expect(failed.code).toBe("");
        expect(failed.meta).toBe("");
      } finally {
        await evaluate(client, `window.fetch = window.__originalFetch`);
      }
    },
    40000,
  );
});
