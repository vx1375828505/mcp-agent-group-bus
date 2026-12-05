import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MessageStore, openDatabase } from "../src/db.js";
import { FileBridge } from "../src/files.js";
import { createBusHttpServer } from "../src/http.js";
import { MessageService } from "../src/service.js";
import type { AgentConfig, BusConfig } from "../src/types.js";

const agentA: AgentConfig = { id: "agent-a", name: "Agent A", token: "token-agent-a-000001" };
const agentB: AgentConfig = { id: "agent-b", name: "Agent B", token: "token-agent-b-000002" };

const headersA = { authorization: `Bearer ${agentA.token}` };
const headersB = { authorization: `Bearer ${agentB.token}` };

let dir: string;
let store: MessageStore | undefined;
let server: Server | undefined;
let baseUrl: string;
let config: BusConfig;

function git(cwd: string, args: string[]) {
  return spawnSync("git", args, { cwd, encoding: "utf8" });
}

function gitOut(cwd: string, args: string[]): string {
  const result = git(cwd, args);
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || `git ${args.join(" ")} failed`);
  }
  return result.stdout;
}

function seedOrigin(root: string): string {
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  expect(git(root, ["init", "--bare", "--initial-branch=main", "origin.git"]).status).toBe(0);
  expect(git(root, ["init", "--initial-branch=main", "seed"]).status).toBe(0);
  mkdirSync(join(seed, "notes"), { recursive: true });
  writeFileSync(join(seed, "notes", "existing.md"), "baseline\n");
  expect(git(seed, ["add", "."]).status).toBe(0);
  expect(
    git(seed, [
      "-c",
      "user.name=seed",
      "-c",
      "user.email=seed@test.local",
      "commit",
      "-m",
      "seed",
    ]).status,
  ).toBe(0);
  expect(git(seed, ["remote", "add", "origin", origin]).status).toBe(0);
  expect(git(seed, ["push", "-u", "origin", "main"]).status).toBe(0);
  return origin;
}

async function startServer(): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), "bus-files-"));
  const origin = seedOrigin(dir);
  const db = openDatabase(join(dir, "bus.db"));
  store = new MessageStore(db);
  config = {
    transport: "http",
    authMode: "none",
    host: "127.0.0.1",
    port: 0,
    dbPath: join(dir, "bus.db"),
    accessKey: undefined,
    agents: [agentA, agentB],
    defaultAgent: agentA,
    defaultTopic: "general",
    burstLimit: 100,
    burstCooldownMs: 10_000,
    maxRounds: 1000,
    maxBodyBytes: 1024 * 1024,
    pushEnabled: false,
    pushTimeoutMs: 500,
    pushMaxAttempts: 1,
    pushBaseDelayMs: 20,
    pushMaxDelayMs: 50,
    attachmentDir: join(dir, "attachments"),
    attachmentMaxBytes: 10 * 1024 * 1024,
    attachmentRetentionDays: 30,
    attachmentKeepOriginal: false,
    fileBridge: {
      repoDir: join(dir, "bridge"),
      subdir: "notes",
      remoteUrl: origin,
      mainBranch: "main",
      maxBytes: 4096,
      imageMaxBytes: 2048,
      imageMaxDimension: 64,
      tokenEnv: "GITHUB_TOKEN",
      gitBin: "git",
    },
  };
  const service = new MessageService(store, config);
  const files = new FileBridge(config.fileBridge!);
  server = createBusHttpServer(config, service, undefined, undefined, undefined, files);
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("failed to bind test server");
  baseUrl = `http://127.0.0.1:${address.port}`;
}

async function stopServer(): Promise<void> {
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  }
  store?.close();
  store = undefined;
  rmSync(dir, { recursive: true, force: true });
}

type ToolResult = {
  ok: boolean;
  error?: { code: string; message: string; details?: unknown };
  [key: string]: unknown;
};

async function callTool(
  headers: Record<string, string>,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const response = await fetch(`${baseUrl}/mcp`, {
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
    result: { isError?: boolean; structuredContent?: Record<string, unknown>; content?: Array<{ text: string }> };
  };
  if (payload.result.isError) {
    return JSON.parse(payload.result.content?.[0]?.text ?? "{}") as ToolResult;
  }
  return { ok: true, ...(payload.result.structuredContent ?? {}) } as ToolResult;
}

async function api(path: string, options: RequestInit = {}): Promise<Response> {
  return fetch(`${baseUrl}${path}`, options);
}

async function postJson(path: string, body: unknown, headers: Record<string, string> = {}) {
  return api(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

beforeEach(async () => {
  await startServer();
});

afterEach(async () => {
  await stopServer();
});

describe("file bridge MCP tools", () => {
  it("writes, lists and reads on the agent's own branch without touching main", async () => {
    const written = await callTool(headersA, "file_write", {
      path: "docs/hello.md",
      content: "hi\n",
      branch_slug: "work",
    });
    expect(written.ok).toBe(true);
    expect(written.branch).toBe("feature/agent-a/work");
    expect(written.pushed).toBe(false);

    const originHead = git(dir, ["-C", join(dir, "origin.git"), "show", "main:notes/docs/hello.md"]);
    expect(originHead.status).not.toBe(0);

    const listed = await callTool(headersA, "file_list", { path: "docs" });
    expect(listed.ok).toBe(true);
    const entries = listed.entries as Array<{ name: string; type: string }>;
    expect(entries.some((entry) => entry.name === "hello.md" && entry.type === "file")).toBe(true);

    const read = await callTool(headersA, "file_read", { path: "docs/hello.md" });
    expect(read.ok).toBe(true);
    expect(read.content).toBe("hi\n");
  });

  it("rejects traversal, absolute paths, videos, oversized files and uncompressed images", async () => {
    const traversal = await callTool(headersA, "file_write", {
      path: "../escape.md",
      content: "x",
    });
    expect(traversal.ok).toBe(false);
    expect(traversal.error?.code).toBe("INVALID_ARGUMENT");

    const absolute = await callTool(headersA, "file_write", {
      path: "/etc/passwd",
      content: "x",
    });
    expect(absolute.ok).toBe(false);

    const videoExt = await callTool(headersA, "file_write", {
      path: "movie.mp4",
      content: "not really a video",
    });
    expect(videoExt.ok).toBe(false);
    expect(videoExt.error?.code).toBe("UNSUPPORTED_MEDIA_TYPE");

    const mp4Header = Buffer.from([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
    ]);
    const videoHeader = await callTool(headersA, "file_write", {
      path: "disguised.txt",
      content_base64: mp4Header.toString("base64"),
    });
    expect(videoHeader.ok).toBe(false);
    expect(videoHeader.error?.code).toBe("UNSUPPORTED_MEDIA_TYPE");

    const tooLarge = await callTool(headersA, "file_write", {
      path: "big.txt",
      content: "x".repeat(5000),
    });
    expect(tooLarge.ok).toBe(false);
    expect(tooLarge.error?.code).toBe("FILE_TOO_LARGE");

    const largeImage = await sharp({
      create: { width: 200, height: 200, channels: 3, background: "#ffffff" },
    })
      .png()
      .toBuffer();
    const image = await callTool(headersA, "file_write", {
      path: "photo.png",
      content_base64: largeImage.toString("base64"),
    });
    expect(image.ok).toBe(false);
    expect(image.error?.code).toBe("FILE_TOO_LARGE");
    expect(image.error?.message).toMatch(/compress/);

    const smallImage = await sharp({
      create: { width: 32, height: 32, channels: 3, background: "#ffffff" },
    })
      .png()
      .toBuffer();
    const accepted = await callTool(headersA, "file_write", {
      path: "photo.png",
      content_base64: smallImage.toString("base64"),
    });
    expect(accepted.ok).toBe(true);
  });

  it("isolates agents and only lets the human confirm a push", async () => {
    const written = await callTool(headersA, "file_write", {
      path: "report.md",
      content: "agent a report\n",
    });
    expect(written.ok).toBe(true);
    const branch = String(written.branch);

    const otherStatus = await callTool(headersB, "file_status", {});
    expect(otherStatus.ok).toBe(true);
    expect(otherStatus.branches).toEqual([]);
    const otherRead = await callTool(headersB, "file_read", { path: "report.md" });
    expect(otherRead.ok).toBe(false);
    expect(otherRead.error?.code).toBe("NOT_FOUND");

    const agentPending = await api("/api/files/pending", { headers: headersA });
    expect(agentPending.status).toBe(403);
    const agentPush = await postJson("/api/files/push", { branch }, headersA);
    expect(agentPush.status).toBe(403);

    const pending = await api("/api/files/pending");
    expect(pending.status).toBe(200);
    const pendingPayload = (await pending.json()) as {
      branches: Array<{ branch: string; commits: number }>;
    };
    expect(pendingPayload.branches.some((item) => item.branch === branch)).toBe(true);

    const diff = await api(`/api/files/diff?branch=${encodeURIComponent(branch)}`);
    expect(diff.status).toBe(200);
    const diffPayload = (await diff.json()) as { diff: string };
    expect(diffPayload.diff).toContain("+agent a report");

    const pushed = await postJson("/api/files/push", { branch });
    expect(pushed.status).toBe(200);
    const pushedPayload = (await pushed.json()) as { pushed: boolean; commit: string };
    expect(pushedPayload.pushed).toBe(true);
    expect(pushedPayload.commit).toBeTruthy();

    const originFile = gitOut(dir, [
      "-C",
      join(dir, "origin.git"),
      "show",
      "main:notes/report.md",
    ]);
    expect(originFile).toBe("agent a report\n");

    const after = await api("/api/files/pending");
    const afterPayload = (await after.json()) as { branches: unknown[] };
    expect(afterPayload.branches).toHaveLength(0);
  });

  it("discards a work branch without changing main", async () => {
    const written = await callTool(headersA, "file_write", {
      path: "draft.md",
      content: "draft\n",
      branch_slug: "draft",
    });
    const branch = String(written.branch);
    expect(branch).toBe("feature/agent-a/draft");

    const before = gitOut(dir, ["-C", join(dir, "origin.git"), "rev-parse", "main"]);
    const discarded = await postJson("/api/files/discard", { branch });
    expect(discarded.status).toBe(200);
    const payload = (await discarded.json()) as { discarded: boolean };
    expect(payload.discarded).toBe(true);

    const after = gitOut(dir, ["-C", join(dir, "origin.git"), "rev-parse", "main"]);
    expect(after).toBe(before);
    const pending = await api("/api/files/pending");
    const pendingPayload = (await pending.json()) as { branches: unknown[] };
    expect(pendingPayload.branches).toHaveLength(0);
  });
});

describe("file bridge push failures", () => {
  it("returns the raw git error when origin is unreachable", async () => {
    const bridge = new FileBridge(config.fileBridge!);
    const write = await bridge.write(agentA, {
      path: "failure.md",
      content: "x",
      branch_slug: "fail",
    });
    const origin = join(dir, "origin.git");
    const moved = join(dir, "origin-moved.git");
    const { renameSync } = await import("node:fs");
    renameSync(origin, moved);
    expect(() => bridge.push(write.branch)).toThrowError(
      /repository|does not appear|Could not read/i,
    );
  });
});
