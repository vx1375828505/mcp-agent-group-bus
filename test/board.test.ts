import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MessageStore, openDatabase } from "../src/db.js";
import { BusError } from "../src/errors.js";
import { createBusHttpServer } from "../src/http.js";
import { HUMAN_AGENT, MessageService } from "../src/service.js";
import type { AgentConfig, BusConfig } from "../src/types.js";

const agentA: AgentConfig = { id: "agent-a", name: "Agent A", token: "token-agent-a-000001" };
const agentB: AgentConfig = { id: "agent-b", name: "Agent B", token: "token-agent-b-000002" };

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

function captureError(fn: () => unknown): BusError {
  try {
    fn();
  } catch (error) {
    return error as BusError;
  }
  throw new Error("expected the call to fail");
}

describe("board service", () => {
  let dir: string;
  let store: MessageStore;
  let service: MessageService;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "bus-board-"));
    store = new MessageStore(openDatabase(join(dir, "bus.db")));
    service = new MessageService(store, { ...baseConfig, dbPath: join(dir, "bus.db") });
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("auto-creates the default project board and preset categories", () => {
    const boards = service.listBoards();
    expect(boards).toHaveLength(1);
    expect(boards[0]).toMatchObject({ name: "默认项目" });
    expect(service.listBoardCategories().map((category) => category.slug)).toEqual([
      "tech",
      "ops",
      "story",
      "misc",
    ]);
  });

  it("keeps migrations idempotent when the same database is reopened", () => {
    const path = join(dir, "reopen.db");
    const first = openDatabase(path);
    first.close();
    const second = openDatabase(path);
    const boards = second.prepare("SELECT COUNT(*) AS count FROM boards").get() as {
      count: number;
    };
    const categories = second.prepare("SELECT COUNT(*) AS count FROM board_categories").get() as {
      count: number;
    };
    expect(boards.count).toBe(1);
    expect(categories.count).toBe(4);
    second.close();
  });

  it("posts and filters by category and status", () => {
    const task = service.createBoardPost(agentA, {
      board: "默认项目",
      kind: "task",
      category: "tech",
      title: "修复登录",
      body: "复现步骤",
    });
    expect(task).toMatchObject({ status: "open", board_id: "brd_default", kind: "task" });
    service.createBoardPost(agentA, {
      kind: "note",
      category: "ops",
      title: "今晚维护",
      body: "22:00",
    });

    expect(service.listBoardPosts(agentA, {}).posts).toHaveLength(2);
    expect(
      service.listBoardPosts(agentA, { category: "tech" }).posts.map((post) => post.title),
    ).toEqual(["修复登录"]);
    expect(service.listBoardPosts(agentA, { status: "open" }).posts).toHaveLength(2);
    expect(service.listBoardPosts(agentA, { status: "done" }).posts).toHaveLength(0);
  });

  it("lets exactly one of two concurrent claims win", async () => {
    const post = service.createBoardPost(agentA, {
      kind: "task",
      category: "tech",
      title: "并发认领",
      body: "",
    });
    const other = new MessageService(store, { ...baseConfig, dbPath: join(dir, "bus.db") });
    const attempts = await Promise.allSettled([
      Promise.resolve().then(() => service.claimBoardPost(agentA, post.id)),
      Promise.resolve().then(() => other.claimBoardPost(agentB, post.id)),
    ]);
    const fulfilled = attempts.filter((result) => result.status === "fulfilled");
    const rejected = attempts.filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({ code: "CONFLICT" });
    expect(store.getBoardPost(post.id)?.claimed_by).toBe(
      (fulfilled[0] as PromiseFulfilledResult<{ claimed_by: string }>).value.claimed_by,
    );
  });

  it("releases back to open so another member can claim", () => {
    const post = service.createBoardPost(agentA, {
      kind: "task",
      category: "tech",
      title: "可释放",
      body: "",
    });
    service.claimBoardPost(agentA, post.id);
    const released = service.releaseBoardPost(agentA, post.id);
    expect(released.status).toBe("open");
    expect(released.claimed_by).toBeNull();

    const claimed = service.claimBoardPost(agentB, post.id);
    expect(claimed.claimed_by).toBe("agent-b");
  });

  it("forbids non-claimants from completing and rejects agent deletes", () => {
    const post = service.createBoardPost(agentA, {
      kind: "task",
      category: "tech",
      title: "权限",
      body: "",
    });
    service.claimBoardPost(agentA, post.id);

    const forbidden = captureError(() =>
      service.completeBoardPost(agentB, post.id, "抢功劳"),
    );
    expect(forbidden.code).toBe("FORBIDDEN");
    expect(forbidden.httpStatus).toBe(403);

    const deleteDenied = captureError(() => service.deleteBoardPost(agentB, post.id));
    expect(deleteDenied.code).toBe("FORBIDDEN");

    const done = service.completeBoardPost(agentA, post.id, "已完成");
    expect(done.status).toBe("done");
    expect(done.result).toBe("已完成");
  });

  it("lets human force-close any post but not complete someone else's task", () => {
    const post = service.createBoardPost(agentA, {
      kind: "task",
      category: "tech",
      title: "强制关闭",
      body: "",
    });
    service.claimBoardPost(agentA, post.id);
    expect(captureError(() => service.completeBoardPost(HUMAN_AGENT, post.id, "越权")).code).toBe(
      "FORBIDDEN",
    );

    const closed = service.closeBoardPost(HUMAN_AGENT, post.id);
    expect(closed.status).toBe("closed");
    expect(closed.closed_at).toBeTruthy();

    const deleted = service.deleteBoardPost(HUMAN_AGENT, post.id);
    expect(deleted.deleted).toBe(true);
    expect(store.getBoardPost(post.id)).toBeUndefined();
  });

  it("manages categories with human-only writes", () => {
    const created = service.createBoardCategory(HUMAN_AGENT, { slug: "idea", label: "想法" });
    expect(created).toMatchObject({ slug: "idea", label: "想法" });
    expect(captureError(() => service.createBoardCategory(agentA, { slug: "x", label: "X" })).code).toBe(
      "FORBIDDEN",
    );
    expect(captureError(() => service.deleteBoardCategory(agentA, "idea")).code).toBe("FORBIDDEN");

    expect(captureError(() => service.createBoardPost(agentA, {
      category: "missing",
      title: "未知板块",
      body: "",
    })).code).toBe("INVALID_ARGUMENT");

    service.deleteBoardCategory(HUMAN_AGENT, "idea");
    expect(service.listBoardCategories().some((category) => category.slug === "idea")).toBe(false);
  });

  it("isolates posts per project board", () => {
    const boardB = service.createBoard(HUMAN_AGENT, { name: "项目 B", description: "另一个项目" });
    service.createBoardPost(agentA, { title: "默认板帖子", body: "" });
    service.createBoardPost(agentA, { board: boardB.id, title: "B 板帖子", body: "" });

    const defaultPosts = service.listBoardPosts(agentA, {}).posts;
    const boardBPosts = service.listBoardPosts(agentA, { board: "项目 B" }).posts;
    expect(defaultPosts.map((post) => post.title)).toEqual(["默认板帖子"]);
    expect(boardBPosts.map((post) => post.title)).toEqual(["B 板帖子"]);
    expect(boardBPosts[0].board_id).toBe(boardB.id);

    expect(
      captureError(() => service.claimBoardPost(agentA, defaultPosts[0].id, boardB.id)).code,
    ).toBe("NOT_FOUND");
  });

  it("only lets humans create or delete boards, and deletion frees the name", () => {
    expect(captureError(() => service.createBoard(agentA, { name: "越权板" })).code).toBe(
      "FORBIDDEN",
    );
    const board = service.createBoard(HUMAN_AGENT, { name: "临时项目" });
    service.createBoardPost(agentA, { board: board.id, title: "删除前", body: "" });
    expect(captureError(() => service.deleteBoard(agentA, board.id)).code).toBe("FORBIDDEN");

    const deleted = service.deleteBoard(HUMAN_AGENT, board.id);
    expect(deleted).toMatchObject({ id: board.id, name: "临时项目", deleted: true });
    expect(service.listBoards().some((item) => item.id === board.id)).toBe(false);
    expect(store.getBoard(board.id)).toBeUndefined();
    expect(store.countBoardPosts(board.id)).toBe(0);

    // 删除后名字立即释放，同名可以重新创建。
    const reused = service.createBoard(HUMAN_AGENT, { name: "临时项目" });
    expect(reused.id).not.toBe(board.id);
    // 仍然活跃的同名板继续返回 409。
    expect(
      captureError(() => service.createBoard(HUMAN_AGENT, { name: "临时项目" })).code,
    ).toBe("CONFLICT");
  });

  it("purges legacy soft-deleted boards on startup and releases their names", () => {
    const path = join(dir, "legacy.db");
    const first = openDatabase(path);
    const now = new Date().toISOString();
    first
      .prepare(
        `INSERT INTO boards (id, name, description, created_by, created_at, archived_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run("brd_novel", "小说", "", HUMAN_AGENT.id, now, null);
    first
      .prepare(
        `INSERT INTO boards (id, name, description, created_by, created_at, archived_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run("brd_old", "旧归档", "", HUMAN_AGENT.id, now, now);
    // 模拟旧版本的软删除标记表。
    first.exec(
      `CREATE TABLE board_deletions (
         board_id   TEXT PRIMARY KEY,
         deleted_at TEXT NOT NULL,
         deleted_by TEXT NOT NULL
       )`,
    );
    first.prepare("INSERT INTO board_deletions (board_id, deleted_at, deleted_by) VALUES (?, ?, ?)")
      .run("brd_novel", now, HUMAN_AGENT.id);
    first.close();

    const second = openDatabase(path);
    expect(
      second.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'board_deletions'").get(),
    ).toBeUndefined();
    expect(second.prepare("SELECT id FROM boards WHERE id = 'brd_novel'").get()).toBeUndefined();
    expect(
      second.prepare("SELECT archived_at FROM boards WHERE id = 'brd_old'").get(),
    ).toMatchObject({ archived_at: null });

    const reopened = new MessageService(new MessageStore(second), {
      ...baseConfig,
      dbPath: path,
    });
    const novel = reopened.createBoard(HUMAN_AGENT, { name: "小说" });
    expect(novel.name).toBe("小说");
    reopened.close();
    second.close();
  });

  it("renames a board and rejects duplicate names", () => {
    const board = service.createBoard(HUMAN_AGENT, { name: "旧名字" });
    const renamed = service.updateBoard(HUMAN_AGENT, board.id, { name: "新名字" });
    expect(renamed.name).toBe("新名字");
    expect(
      captureError(() => service.createBoard(HUMAN_AGENT, { name: "新名字" })).code,
    ).toBe("CONFLICT");
  });
});

describe("board HTTP and MCP", () => {
  let dir: string;
  let store: MessageStore;
  let service: MessageService;
  let server: Server;
  let baseUrl: string;

  async function startServer(): Promise<void> {
    dir = mkdtempSync(join(tmpdir(), "bus-board-http-"));
    store = new MessageStore(openDatabase(join(dir, "bus.db")));
    service = new MessageService(store, { ...baseConfig, dbPath: join(dir, "bus.db") });
    server = createBusHttpServer(
      { ...baseConfig, dbPath: join(dir, "bus.db") },
      service,
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("failed to bind");
    baseUrl = `http://127.0.0.1:${address.port}`;
  }

  async function stopServer(): Promise<void> {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }

  function token(agent: AgentConfig): Record<string, string> {
    return { authorization: `Bearer ${agent.token}` };
  }

  async function callTool(
    headers: Record<string, string>,
    name: string,
    args: unknown,
  ): Promise<Record<string, unknown>> {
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
      result: {
        isError?: boolean;
        structuredContent?: Record<string, unknown>;
        content: Array<{ text: string }>;
      };
    };
    return {
      ...(payload.result.structuredContent ?? {}),
      isError: payload.result.isError,
      content: payload.result.content,
    } as Record<string, unknown> & {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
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

  it("supports board_list, board_post, board_claim, board_release and board_done over MCP", async () => {
    const created = await callTool(token(agentA), "board_post", {
      board: "默认项目",
      kind: "task",
      category: "tech",
      title: "MCP 任务",
      body: "用工具完成",
    });
    const post = created.post as { id: string; board_id: string };
    expect(post.board_id).toBe("brd_default");

    const listed = await callTool(token(agentB), "board_list", {
      board: "brd_default",
      category: "tech",
      status: "open",
    });
    expect((listed.posts as Array<{ id: string }>).map((item) => item.id)).toEqual([post.id]);

    const claimed = await callTool(token(agentA), "board_claim", {
      board: "默认项目",
      post_id: post.id,
    });
    expect((claimed.post as { claimed_by: string }).claimed_by).toBe("agent-a");

    const conflict = await callTool(token(agentB), "board_claim", {
      post_id: post.id,
    });
    expect(conflict.isError).toBe(true);
    expect(JSON.parse(conflict.content[0].text).error.code).toBe("CONFLICT");

    const forbidden = await callTool(token(agentB), "board_done", {
      post_id: post.id,
      result: "越权",
    });
    expect(forbidden.isError).toBe(true);
    expect(JSON.parse(forbidden.content[0].text).error.code).toBe("FORBIDDEN");

    const released = await callTool(token(agentA), "board_release", { post_id: post.id });
    expect((released.post as { status: string }).status).toBe("open");
    const reclaimed = await callTool(token(agentB), "board_claim", {
      post_id: post.id,
      board: "默认项目",
    });
    expect((reclaimed.post as { claimed_by: string }).claimed_by).toBe("agent-b");

    const done = await callTool(token(agentB), "board_done", {
      post_id: post.id,
      result: "B 已完成",
    });
    expect((done.post as { status: string; result: string })).toMatchObject({
      status: "done",
      result: "B 已完成",
    });
  });

  it("exposes REST board CRUD with human-only board and delete operations", async () => {
    const posted = await postJson("/api/board", {
      board: "默认项目",
      kind: "task",
      category: "tech",
      title: "REST 任务",
      body: "正文",
    }, token(agentA));
    expect(posted.status).toBe(201);
    const postedBody = (await posted.json()) as { post: { id: string } };

    const listed = await fetch(`${baseUrl}/api/board?category=tech&status=open`);
    expect(listed.status).toBe(200);
    const listedBody = (await listed.json()) as {
      board: { id: string };
      posts: Array<{ id: string; created_by_name: string }>;
    };
    expect(listedBody.board.id).toBe("brd_default");
    expect(listedBody.posts.map((item) => item.id)).toEqual([postedBody.post.id]);
    expect(listedBody.posts[0].created_by_name).toBe("Agent A");

    const agentBoard = await postJson("/api/boards", { name: "越权板" }, token(agentA));
    expect(agentBoard.status).toBe(403);

    const agentDelete = await fetch(`${baseUrl}/api/board/${postedBody.post.id}`, {
      method: "DELETE",
      headers: token(agentA),
    });
    expect(agentDelete.status).toBe(403);

    const humanClose = await postJson(`/api/board/${postedBody.post.id}/close`, {});
    expect(humanClose.status).toBe(200);
    expect(((await humanClose.json()) as { post: { status: string } }).post.status).toBe("closed");

    const humanDelete = await fetch(`${baseUrl}/api/board/${postedBody.post.id}`, {
      method: "DELETE",
    });
    expect(humanDelete.status).toBe(200);
    expect(await store.getBoardPost(postedBody.post.id)).toBeUndefined();
  });

  it("manages categories over REST and forbids agent writes", async () => {
    const created = await postJson("/api/board/categories", { slug: "idea", label: "想法" });
    expect(created.status).toBe(201);

    const denied = await postJson("/api/board/categories", { slug: "x", label: "X" }, token(agentA));
    expect(denied.status).toBe(403);

    const list = await fetch(`${baseUrl}/api/board/categories`);
    const listBody = (await list.json()) as { categories: Array<{ slug: string }> };
    expect(listBody.categories.some((category) => category.slug === "idea")).toBe(true);

    const removed = await fetch(`${baseUrl}/api/board/categories/idea`, { method: "DELETE" });
    expect(removed.status).toBe(200);
  });

  it("creates, renames and physically deletes project boards through human REST", async () => {
    const created = await postJson("/api/boards", { name: "项目 B", description: "第二块板" });
    expect(created.status).toBe(201);
    const board = ((await created.json()) as { board: { id: string } }).board;

    const renamed = await fetch(`${baseUrl}/api/boards/${board.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "项目 B2" }),
    });
    expect(renamed.status).toBe(200);

    const noConfirm = await postJson(`/api/boards/${board.id}/delete`, {});
    expect(noConfirm.status).toBe(400);

    const deleted = await postJson(`/api/boards/${board.id}/delete`, { confirm: true });
    expect(deleted.status).toBe(200);
    const active = (await (await fetch(`${baseUrl}/api/boards`)).json()) as {
      boards: Array<{ id: string }>;
    };
    expect(active.boards.some((item) => item.id === board.id)).toBe(false);
    expect(store.getBoard(board.id)).toBeUndefined();

    // 物理删除后名字释放，可以重新创建；活跃同名仍返回 409。
    const recreated = await postJson("/api/boards", { name: "项目 B2" });
    expect(recreated.status).toBe(201);
    const duplicate = await postJson("/api/boards", { name: "项目 B2" });
    expect(duplicate.status).toBe(409);
  });
});
