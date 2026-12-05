import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MessageStore, openDatabase } from "../src/db.js";
import { FileService } from "../src/files.js";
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
let files: FileService;

function buildConfig(root: string, overrides: Partial<BusConfig["fileStorage"]> = {}): BusConfig {
  return {
    transport: "http",
    authMode: "none",
    host: "127.0.0.1",
    port: 0,
    dbPath: join(root, "bus.db"),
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
    attachmentDir: join(root, "attachments"),
    attachmentMaxBytes: 10 * 1024 * 1024,
    attachmentRetentionDays: 30,
    attachmentKeepOriginal: false,
    fileStorage: {
      rootDir: join(root, "files"),
      maxBytes: 10 * 1024 * 1024,
      totalMaxBytes: 2 * 1024 * 1024 * 1024,
      imageMaxBytes: 2048,
      imageMaxDimension: 64,
      ...overrides,
    },
  };
}

async function startServer(overrides: Partial<BusConfig["fileStorage"]> = {}): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), "bus-files-"));
  config = buildConfig(dir, overrides);
  store = new MessageStore(openDatabase(config.dbPath));
  files = new FileService(config.fileStorage);
  const service = new MessageService(store, config);
  server = createBusHttpServer(config, service, undefined, undefined, undefined, files);
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("failed to bind test server");
  baseUrl = `http://127.0.0.1:${address.port}`;
}

async function stopServer(): Promise<void> {
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server.closeAllConnections();
    server = undefined;
  }
  store?.close();
  store = undefined;
  rmSync(dir, { recursive: true, force: true });
}

async function upload(
  project: string,
  path: string,
  filename: string,
  data: Buffer | string,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${baseUrl}/api/files/upload`, {
    method: "POST",
    headers: {
      "x-project": encodeURIComponent(project),
      "x-path": encodeURIComponent(path),
      "x-filename": encodeURIComponent(filename),
      "content-type": "application/octet-stream",
      ...headers,
    },
    body: typeof data === "string" ? Buffer.from(data, "utf8") : data,
  });
}

async function postJson(path: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(`${baseUrl}${path}`, {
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

describe("server file board", () => {
  it("lists, previews, edits and downloads a file with uploader metadata", async () => {
    const made = await postJson("/api/files/dirs", { project: "brd_demo", path: "", name: "docs" });
    expect(made.status).toBe(201);

    const uploaded = await upload("brd_demo", "docs", "hello.md", "hi\n", headersA);
    expect(uploaded.status).toBe(201);
    const uploadedPayload = (await uploaded.json()) as {
      file: { name: string; size: number; uploader: string };
      usage: { used_bytes: number };
    };
    expect(uploadedPayload.file.name).toBe("hello.md");
    expect(uploadedPayload.file.uploader).toBe("Agent A");
    expect(uploadedPayload.file.size).toBe(3);
    expect(uploadedPayload.usage.used_bytes).toBe(3);

    const listed = await fetch(`${baseUrl}/api/files?project=brd_demo&path=docs`, { headers: headersB });
    expect(listed.status).toBe(200);
    const listedPayload = (await listed.json()) as {
      entries: Array<{
        name: string;
        size: number;
        uploader: string;
        uploaded_at: string;
        modified_at: string;
      }>;
    };
    expect(listedPayload.entries[0]).toMatchObject({ name: "hello.md", size: 3, uploader: "Agent A" });
    expect(listedPayload.entries[0].uploaded_at).toBeTruthy();
    expect(listedPayload.entries[0].modified_at).toBeTruthy();

    const preview = await fetch(
      `${baseUrl}/api/files/preview?project=brd_demo&path=${encodeURIComponent("docs/hello.md")}`,
      { headers: headersB },
    );
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({ content: "hi\n", file: { name: "hello.md" } });

    const saved = await fetch(`${baseUrl}/api/files/content`, {
      method: "PUT",
      headers: { "content-type": "application/json", ...headersB },
      body: JSON.stringify({ project: "brd_demo", path: "docs/hello.md", content: "hello again\n" }),
    });
    expect(saved.status).toBe(200);

    const download = await fetch(
      `${baseUrl}/api/files/download?project=brd_demo&path=${encodeURIComponent("docs/hello.md")}`,
      { headers: headersB },
    );
    expect(download.status).toBe(200);
    expect(download.headers.get("content-disposition")).toContain("attachment");
    expect(await download.text()).toBe("hello again\n");
  });

  it("serves images and PDFs inline but only offers office files as downloads", async () => {
    const png = await sharp({
      create: { width: 8, height: 8, channels: 3, background: "#ffffff" },
    })
      .png()
      .toBuffer();
    expect((await upload("brd_preview", "", "tiny.png", png)).status).toBe(201);
    const image = await fetch(
      `${baseUrl}/api/files/preview?project=brd_preview&path=tiny.png`,
    );
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toContain("image/png");
    expect(image.headers.get("content-disposition")).toContain("inline");

    expect((await upload("brd_preview", "", "a.pdf", "%PDF-1.4\n")).status).toBe(201);
    const pdf = await fetch(`${baseUrl}/api/files/preview?project=brd_preview&path=a.pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toContain("application/pdf");

    expect((await upload("brd_preview", "", "a.docx", "not really docx")).status).toBe(201);
    const office = await fetch(`${baseUrl}/api/files/preview?project=brd_preview&path=a.docx`);
    expect(office.status).toBe(415);
  });
});

describe("upload limits and media checks", () => {
  it("accepts documents, spreadsheets, archives, scripts, text and images", async () => {
    const samples: Array<[string, Buffer | string]> = [
      ["report.docx", Buffer.from("PK\x03\x04docx")],
      ["table.xlsx", Buffer.from("PK\x03\x04xlsx")],
      ["manual.pdf", Buffer.from("%PDF-1.4\n")],
      ["bundle.zip", Buffer.from("PK\x03\x04zip")],
      ["deploy.sh", Buffer.from("#!/bin/sh\necho ok\n")],
      ["notes.txt", Buffer.from("hello\n")],
    ];
    for (const [name, data] of samples) {
      const response = await upload("brd_types", "", name, data);
      expect(response.status, name).toBe(201);
    }

    const png = await sharp({
      create: { width: 8, height: 8, channels: 3, background: "#ffffff" },
    })
      .png()
      .toBuffer();
    expect((await upload("brd_types", "", "tiny.png", png)).status).toBe(201);
  });

  it("rejects files above 10MB with a readable message", async () => {
    const response = await upload("brd_limits", "", "big.bin", Buffer.alloc(10 * 1024 * 1024 + 1));
    expect(response.status).toBe(413);
    const payload = (await response.json()) as { error: { code: string; message: string } };
    expect(payload.error.code).toBe("FILE_TOO_LARGE");
    expect(payload.error.message).toContain("超过 10M 上限");
    expect(payload.error.message).toContain("请先压缩或换种方式传");
  });

  it("rejects videos by extension and by header", async () => {
    const byExtension = await upload("brd_limits", "", "clip.mp4", "not a video");
    expect(byExtension.status).toBe(415);

    const mp4Header = Buffer.from([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
    ]);
    const byHeader = await upload("brd_limits", "", "disguised.txt", mp4Header);
    expect(byHeader.status).toBe(415);
  });

  it("still enforces the image dimension and size rules", async () => {
    const large = await sharp({
      create: { width: 200, height: 200, channels: 3, background: "#ffffff" },
    })
      .png()
      .toBuffer();
    const response = await upload("brd_limits", "", "photo.png", large);
    expect(response.status).toBe(413);
    const payload = (await response.json()) as { error: { message: string } };
    expect(payload.error.message).toMatch(/compress/);
  });
});

describe("path safety", () => {
  it("rejects traversal, absolute paths and symlink escapes", async () => {
    for (const path of ["../escape", "a/../../escape", "/etc", "C:/windows"]) {
      const response = await upload("brd_safe", path, "x.txt", "x");
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        "INVALID_ARGUMENT",
      );
    }

    const outside = join(dir, "outside");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "secret.txt"), "secret");
    files.ensureProject("brd_safe");
    symlinkSync(outside, join(dir, "files", "brd_safe", "link"), "dir");

    const viaSymlink = await upload("brd_safe", "link", "x.txt", "x");
    expect(viaSymlink.status).toBe(403);
    const readSymlink = await fetch(
      `${baseUrl}/api/files/preview?project=brd_safe&path=link/secret.txt`,
    );
    expect(readSymlink.status).toBe(403);
    expect(existsSync(join(outside, "x.txt"))).toBe(false);
  });

  it("sanitizes dangerous file names", async () => {
    const response = await upload("brd_safe", "", "../../evil<script>.txt", "x");
    expect(response.status).toBe(201);
    const payload = (await response.json()) as { file: { name: string; path: string } };
    expect(payload.file.path).toBe("evil_script_.txt");
    expect(existsSync(join(dir, "files", "brd_safe", "evil_script_.txt"))).toBe(true);
  });
});

describe("permissions and real deletion", () => {
  it("lets agents upload and read but returns 403 when they try to delete", async () => {
    expect((await upload("brd_perm", "", "keep.txt", "keep", headersA)).status).toBe(201);
    const denied = await postJson(
      "/api/files/delete",
      { project: "brd_perm", path: "keep.txt" },
      headersA,
    );
    expect(denied.status).toBe(403);
    expect(((await denied.json()) as { error: { code: string } }).error.code).toBe("FORBIDDEN");
    expect(existsSync(join(dir, "files", "brd_perm", "keep.txt"))).toBe(true);
  });

  it("really removes files and directories from disk", async () => {
    await postJson("/api/files/dirs", { project: "brd_del", path: "", name: "docs" });
    expect((await upload("brd_del", "docs", "a.txt", "a")).status).toBe(201);
    expect((await upload("brd_del", "docs", "b.txt", "b")).status).toBe(201);

    const deletedFile = await postJson("/api/files/delete", {
      project: "brd_del",
      path: "docs/a.txt",
    });
    expect(deletedFile.status).toBe(200);
    expect(existsSync(join(dir, "files", "brd_del", "docs", "a.txt"))).toBe(false);
    expect(existsSync(join(dir, "files", "brd_del", "docs", "b.txt"))).toBe(true);

    const deletedDir = await postJson("/api/files/delete", { project: "brd_del", path: "docs" });
    expect(deletedDir.status).toBe(200);
    expect(existsSync(join(dir, "files", "brd_del", "docs"))).toBe(false);
  });

  it("renames a directory and keeps nested files reachable", async () => {
    await postJson("/api/files/dirs", { project: "brd_rename", path: "", name: "old" });
    expect((await upload("brd_rename", "old", "a.txt", "a")).status).toBe(201);

    const renamed = await postJson("/api/files/rename", {
      project: "brd_rename",
      path: "old",
      name: "new",
    });
    expect(renamed.status).toBe(200);
    expect(existsSync(join(dir, "files", "brd_rename", "new", "a.txt"))).toBe(true);
    const listed = await fetch(`${baseUrl}/api/files?project=brd_rename&path=new`);
    const payload = (await listed.json()) as { entries: Array<{ name: string }> };
    expect(payload.entries[0].name).toBe("a.txt");
  });
});

describe("capacity", () => {
  it("rejects new uploads once the total limit is reached", async () => {
    await stopServer();
    await startServer({ totalMaxBytes: 1024 });

    expect((await upload("brd_cap", "", "a.bin", Buffer.alloc(700))).status).toBe(201);
    const rejected = await upload("brd_cap", "", "b.bin", Buffer.alloc(700));
    expect(rejected.status).toBe(507);
    const payload = (await rejected.json()) as { error: { code: string; message: string } };
    expect(payload.error.code).toBe("STORAGE_FULL");
    expect(payload.error.message).toContain("服务器文件空间不足");
    expect(existsSync(join(dir, "files", "brd_cap", "b.bin"))).toBe(false);
  });
});
