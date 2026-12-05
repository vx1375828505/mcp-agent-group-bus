import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { BusError, isBusError } from "./errors.js";
import { HUMAN_ID } from "./types.js";
import type {
  AttachmentRef,
  OpsCloudInvocationInput,
  OpsCloudInvocationRecord,
  OpsRunInsert,
  OpsRunPatch,
  OpsRunRecord,
  PublicMessage,
  SenderKind,
} from "./types.js";

export type MessageRow = {
  seq: number;
  message_id: string;
  room_id: string;
  topic_id: string;
  sender_id: string;
  sender_name: string;
  content: string;
  reply_to: string | null;
  client_msg_id: string | null;
  created_at: string;
};

export type InsertMessage = {
  messageId: string;
  roomId: string;
  topicId: string;
  senderId: string;
  senderName: string;
  content: string;
  replyTo: string | null;
  clientMsgId: string | null;
  createdAt: string;
  attachmentIds: string[];
};

export type AttachmentRow = {
  id: string;
  room_id: string;
  filename: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  path: string;
  thumbnail_path: string | null;
  original_size: number;
  original_width: number | null;
  original_height: number | null;
  original_path: string | null;
  created_at: string;
};

export type RoomSummaryRow = {
  room_id: string;
  topic_id: string;
  latest_seq: number;
  message_count: number;
  sender_id: string;
  sender_name: string;
  content: string;
  created_at: string;
};

export type RoomRow = {
  room_id: string;
  name: string;
  kind: string;
  created_at: string;
};

export type DeletedRoomRow = {
  room_id: string;
  name: string;
  deleted_at: string;
  deleted_by: string;
  last_message_at: string | null;
  message_count: number;
  attachment_count: number;
  estimated_bytes: number;
};

export type RoomMemberRow = {
  room_id: string;
  member_id: string;
  member_name: string;
  member_kind: string;
  position: number;
};

export type ContactRow = {
  id: string;
  name: string;
  role: string;
  kind: string;
  first_seen: string;
  last_seen: string;
};

export type PushDeliveryRow = {
  message_id: string;
  agent_id: string;
  status: string;
  attempts: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
};

export type BoardRow = {
  id: string;
  name: string;
  description: string;
  created_by: string;
  created_at: string;
  archived_at: string | null;
};

export type BoardSummaryRow = BoardRow & { post_count: number };

export type BoardDeletionRow = {
  board_id: string;
  deleted_at: string;
  deleted_by: string;
};

export type DeletedBoardRow = BoardSummaryRow & {
  deleted_at: string;
  deleted_by: string;
};

export type BoardCategoryRow = {
  slug: string;
  label: string;
  position: number;
  created_at: string;
};

export type BoardPostRow = {
  id: string;
  board_id: string;
  kind: "note" | "task";
  category: string;
  title: string;
  body: string;
  status: "open" | "claimed" | "done" | "closed";
  claimed_by: string | null;
  claimed_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  result: string | null;
  closed_at: string | null;
};

export type BoardPostViewRow = BoardPostRow & {
  board_name: string;
  created_by_name: string | null;
  claimed_by_name: string | null;
};

export type PushDeliveryStatsRow = {
  agent_id: string;
  total: number;
  delivered: number;
  failed: number;
  pending: number;
  attempts: number;
  last_attempt_at: string | null;
};

export function senderKind(senderId: string): SenderKind {
  return senderId === HUMAN_ID ? "human" : "agent";
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS messages (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id    TEXT NOT NULL UNIQUE,
  room_id       TEXT NOT NULL,
  topic_id      TEXT NOT NULL,
  sender_id     TEXT NOT NULL,
  sender_name   TEXT NOT NULL,
  content       TEXT NOT NULL,
  reply_to      TEXT,
  client_msg_id TEXT,
  created_at    TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_room_topic_seq
  ON messages (room_id, topic_id, seq);

CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_sender_client
  ON messages (sender_id, client_msg_id)
  WHERE client_msg_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS attachments (
  id             TEXT PRIMARY KEY,
  room_id        TEXT NOT NULL,
  filename       TEXT NOT NULL,
  mime           TEXT NOT NULL,
  size           INTEGER NOT NULL,
  width          INTEGER,
  height         INTEGER,
  path           TEXT NOT NULL,
  thumbnail_path TEXT,
  original_size  INTEGER NOT NULL,
  original_width INTEGER,
  original_height INTEGER,
  original_path  TEXT,
  created_at     TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_attachments_room_created
  ON attachments (room_id, created_at);

CREATE TABLE IF NOT EXISTS message_attachments (
  message_id    TEXT NOT NULL REFERENCES messages(message_id) ON DELETE CASCADE,
  attachment_id TEXT NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
  position      INTEGER NOT NULL,
  PRIMARY KEY (message_id, attachment_id)
);

CREATE INDEX IF NOT EXISTS idx_message_attachments_attachment
  ON message_attachments (attachment_id);

CREATE TABLE IF NOT EXISTS contacts (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  role       TEXT NOT NULL DEFAULT '',
  kind       TEXT NOT NULL,
  first_seen TEXT NOT NULL,
  last_seen  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_contacts_last_seen
  ON contacts (last_seen);

CREATE TABLE IF NOT EXISTS rooms (
  room_id    TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  kind       TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS room_members (
  room_id   TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  position  INTEGER NOT NULL,
  PRIMARY KEY (room_id, member_id)
);

-- 会话归档（软删除）：只记录“从列表隐藏”的状态，不动 messages / attachments。
CREATE TABLE IF NOT EXISTS room_archives (
  room_id     TEXT PRIMARY KEY,
  archived_at TEXT NOT NULL,
  archived_by TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_room_archives_at
  ON room_archives (archived_at);

-- 会话软删除：只标记“待清理”，不动 messages / attachments。
-- 归档只影响列表分组；删除会让会话从所有列表消失，并由主人按保留期清理。
CREATE TABLE IF NOT EXISTS room_deletions (
  room_id    TEXT PRIMARY KEY,
  deleted_at TEXT NOT NULL,
  deleted_by TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_room_deletions_at
  ON room_deletions (deleted_at);

CREATE TABLE IF NOT EXISTS push_deliveries (
  message_id TEXT NOT NULL,
  agent_id   TEXT NOT NULL,
  status     TEXT NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (message_id, agent_id)
);

CREATE INDEX IF NOT EXISTS idx_push_deliveries_status
  ON push_deliveries (status, updated_at);

-- 项目板：一个项目一块板，板内再用板块（category）分类。
-- 与房间/MCP 隔离体系完全独立，不参与房间成员校验。
CREATE TABLE IF NOT EXISTS boards (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  archived_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_boards_name
  ON boards (name);

CREATE INDEX IF NOT EXISTS idx_boards_created
  ON boards (created_at);

-- 项目（留言板）软删除：只标记待清理，不动帖子；文件模块按 project 整体标记待删除。
CREATE TABLE IF NOT EXISTS board_deletions (
  board_id   TEXT PRIMARY KEY,
  deleted_at TEXT NOT NULL,
  deleted_by TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_board_deletions_at
  ON board_deletions (deleted_at);

-- 板块只是板内分类标签，不是权限门禁。
CREATE TABLE IF NOT EXISTS board_categories (
  slug       TEXT PRIMARY KEY,
  label      TEXT NOT NULL,
  position   INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS board_posts (
  id         TEXT PRIMARY KEY,
  board_id   TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('note', 'task')),
  category   TEXT NOT NULL,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('open', 'claimed', 'done', 'closed')),
  claimed_by TEXT,
  claimed_at TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  result     TEXT,
  closed_at  TEXT
);

CREATE INDEX IF NOT EXISTS idx_board_posts_board_created
  ON board_posts (board_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_board_posts_board_status
  ON board_posts (board_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_board_posts_claimed_by
  ON board_posts (claimed_by);

-- 服务器助理面板审计：每次通过云助手执行预设命令写一条记录。
CREATE TABLE IF NOT EXISTS ops_runs (
  run_id      TEXT PRIMARY KEY,
  actor_id    TEXT NOT NULL,
  actor_kind  TEXT NOT NULL,
  command_id  TEXT NOT NULL,
  command     TEXT NOT NULL,
  status      TEXT NOT NULL,
  invoke_id   TEXT,
  exit_code   INTEGER,
  output      TEXT NOT NULL DEFAULT '',
  error       TEXT,
  started_at  TEXT NOT NULL,
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_ops_runs_started
  ON ops_runs (started_at DESC);

CREATE INDEX IF NOT EXISTS idx_ops_runs_invoke
  ON ops_runs (invoke_id);

-- 云端执行历史缓存：面向在云控制台直接下发的命令，列表来自 DescribeInvocations，
-- 完整输出按需从 DescribeInvocationResults 取回后写入，避免每次打开记录都打阿里云。
CREATE TABLE IF NOT EXISTS ops_cloud_invocations (
  invoke_id     TEXT PRIMARY KEY,
  command       TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL,
  exit_code     INTEGER,
  output        TEXT NOT NULL DEFAULT '',
  error         TEXT,
  started_at    TEXT,
  finished_at   TEXT,
  output_cached INTEGER NOT NULL DEFAULT 0,
  cached_at     TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ops_cloud_invocations_started
  ON ops_cloud_invocations (started_at DESC);

-- 迁移/种子版本标记，保证自动建板与预置板块只发生一次，human 删除后不会被重新塞回。
CREATE TABLE IF NOT EXISTS bus_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

const DEFAULT_BOARD_ID = "brd_default";
const DEFAULT_BOARD_NAME = "默认项目";
const DEFAULT_CATEGORIES: Array<{ slug: string; label: string }> = [
  { slug: "tech", label: "技术" },
  { slug: "ops", label: "运维" },
  { slug: "story", label: "小说" },
  { slug: "misc", label: "杂项" },
];

/**
 * 幂等种子：
 * - 第一次打开库时写入四个预置板块，并写入一条迁移标记；
 * - 任何时候库中一块板都没有时（全新库、或旧库升级）自动建一块「默认项目」。
 * human 后续删除板块不会被下次启动重新加回来。
 */
function seedBoardDefaults(db: Database.Database): void {
  const seeded = db
    .prepare("SELECT value FROM bus_meta WHERE key = 'board_seed_v1'")
    .get() as { value: string } | undefined;
  if (!seeded) {
    const now = new Date().toISOString();
    const transaction = db.transaction(() => {
      const insertCategory = db.prepare(
        `INSERT OR IGNORE INTO board_categories (slug, label, position, created_at)
         VALUES (?, ?, ?, ?)`,
      );
      DEFAULT_CATEGORIES.forEach((category, index) => {
        insertCategory.run(category.slug, category.label, index, now);
      });
      db.prepare(
        `INSERT OR REPLACE INTO bus_meta (key, value) VALUES ('board_seed_v1', '1')`,
      ).run();
    });
    transaction();
  }

  // 兼容旧库：ops 预置板块曾叫「服务器助理」，启动时把默认标签对齐到当前展示名。
  db.prepare(
    "UPDATE board_categories SET label = ? WHERE slug = 'ops' AND label = ?",
  ).run("运维", "服务器助理");

  const boards = db.prepare("SELECT COUNT(*) AS count FROM boards").get() as { count: number };
  if (boards.count === 0) {
    db.prepare(
      `INSERT OR IGNORE INTO boards (id, name, description, created_by, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(
      DEFAULT_BOARD_ID,
      DEFAULT_BOARD_NAME,
      "公共留言板与任务认领",
      HUMAN_ID,
      new Date().toISOString(),
    );
  }
}

export function openDatabase(filePath: string): Database.Database {
  if (filePath !== ":memory:") {
    mkdirSync(dirname(filePath), { recursive: true });
  }
  const db = new Database(filePath);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("busy_timeout = 5000");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA);
  seedBoardDefaults(db);
  return db;
}

export function toPublicMessage(
  row: MessageRow,
  attachments: AttachmentRef[] = [],
): PublicMessage {
  return {
    message_id: row.message_id,
    seq: row.seq,
    room_id: row.room_id,
    topic_id: row.topic_id,
    sender: {
      id: row.sender_id,
      name: row.sender_name,
      kind: senderKind(row.sender_id),
    },
    content: row.content,
    reply_to: row.reply_to,
    created_at: row.created_at,
    attachments,
  };
}

export class MessageStore {
  private readonly db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
  }

  get raw(): Database.Database {
    return this.db;
  }

  close(): void {
    this.db.close();
  }

  createOpsRun(run: OpsRunInsert): void {
    this.db
      .prepare(
        `INSERT INTO ops_runs (
           run_id, actor_id, actor_kind, command_id, command, status,
           invoke_id, exit_code, output, error, started_at, finished_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        run.run_id,
        run.actor_id,
        run.actor_kind,
        run.command_id,
        run.command,
        run.status,
        run.invoke_id,
        run.exit_code,
        run.output,
        run.error,
        run.started_at,
        run.finished_at,
      );
  }

  updateOpsRun(runId: string, patch: OpsRunPatch): void {
    const entries = Object.entries(patch).filter(([, value]) => value !== undefined);
    if (entries.length === 0) return;
    const assignments = entries.map(([key]) => `${key} = ?`).join(", ");
    const values = entries.map(([, value]) => value);
    this.db
      .prepare(`UPDATE ops_runs SET ${assignments} WHERE run_id = ?`)
      .run(...values, runId);
  }

  getOpsRun(runId: string): OpsRunRecord | undefined {
    return this.db
      .prepare("SELECT * FROM ops_runs WHERE run_id = ?")
      .get(runId) as OpsRunRecord | undefined;
  }

  listRunningOpsRuns(): OpsRunRecord[] {
    return this.db
      .prepare("SELECT * FROM ops_runs WHERE status = 'running' ORDER BY started_at ASC")
      .all() as OpsRunRecord[];
  }

  listOpsRuns(limit: number): OpsRunRecord[] {
    return this.db
      .prepare("SELECT * FROM ops_runs ORDER BY started_at DESC, rowid DESC LIMIT ?")
      .all(limit) as OpsRunRecord[];
  }

  findOpsRunByInvokeId(invokeId: string): OpsRunRecord | undefined {
    return this.db
      .prepare(
        "SELECT * FROM ops_runs WHERE invoke_id = ? ORDER BY started_at DESC LIMIT 1",
      )
      .get(invokeId) as OpsRunRecord | undefined;
  }

  getCloudInvocation(invokeId: string): OpsCloudInvocationRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM ops_cloud_invocations WHERE invoke_id = ?")
      .get(invokeId) as
      | (Omit<OpsCloudInvocationRecord, "output_cached"> & { output_cached: number })
      | undefined;
    if (!row) return undefined;
    return { ...row, output_cached: row.output_cached === 1 };
  }

  upsertCloudInvocation(record: OpsCloudInvocationInput): void {
    const hasOutput = record.output !== undefined;
    this.db
      .prepare(
        `INSERT INTO ops_cloud_invocations (
           invoke_id, command, status, exit_code, output, error,
           started_at, finished_at, output_cached, cached_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(invoke_id) DO UPDATE SET
           command = CASE
             WHEN excluded.command <> '' THEN excluded.command
             ELSE ops_cloud_invocations.command END,
           status = excluded.status,
           exit_code = excluded.exit_code,
           error = excluded.error,
           started_at = COALESCE(excluded.started_at, ops_cloud_invocations.started_at),
           finished_at = COALESCE(excluded.finished_at, ops_cloud_invocations.finished_at),
           output = CASE
             WHEN ? = 1 THEN excluded.output
             ELSE ops_cloud_invocations.output END,
           output_cached = CASE
             WHEN ? = 1 THEN excluded.output_cached
             WHEN ops_cloud_invocations.status = excluded.status
               THEN ops_cloud_invocations.output_cached
             ELSE 0 END,
           cached_at = excluded.cached_at`,
      )
      .run(
        record.invoke_id,
        record.command,
        record.status,
        record.exit_code,
        record.output ?? "",
        record.error,
        record.started_at,
        record.finished_at,
        record.output_cached ? 1 : 0,
        new Date().toISOString(),
        hasOutput ? 1 : 0,
        hasOutput ? 1 : 0,
      );
  }

  findByClientMsgId(senderId: string, clientMsgId: string): MessageRow | undefined {
    return this.db
      .prepare("SELECT * FROM messages WHERE sender_id = ? AND client_msg_id = ?")
      .get(senderId, clientMsgId) as MessageRow | undefined;
  }

  findByMessageId(messageId: string): MessageRow | undefined {
    return this.db
      .prepare("SELECT * FROM messages WHERE message_id = ?")
      .get(messageId) as MessageRow | undefined;
  }

  getLatest(roomId: string, topicId: string): MessageRow | undefined {
    return this.db
      .prepare(
        "SELECT * FROM messages WHERE room_id = ? AND topic_id = ? ORDER BY seq DESC LIMIT 1",
      )
      .get(roomId, topicId) as MessageRow | undefined;
  }

  listAfter(roomId: string, topicId: string, afterSeq: number, limit: number): MessageRow[] {
    return this.db
      .prepare(
        `SELECT * FROM messages
         WHERE room_id = ? AND topic_id = ? AND seq > ?
         ORDER BY seq ASC
         LIMIT ?`,
      )
      .all(roomId, topicId, afterSeq, limit) as MessageRow[];
  }

  listRecent(
    roomId: string,
    topicId: string,
    beforeSeq: number | null,
    limit: number,
  ): MessageRow[] {
    const rows =
      beforeSeq === null
        ? (this.db
            .prepare(
              `SELECT * FROM messages
               WHERE room_id = ? AND topic_id = ?
               ORDER BY seq DESC
               LIMIT ?`,
            )
            .all(roomId, topicId, limit) as MessageRow[])
        : (this.db
            .prepare(
              `SELECT * FROM messages
               WHERE room_id = ? AND topic_id = ? AND seq < ?
               ORDER BY seq DESC
               LIMIT ?`,
            )
            .all(roomId, topicId, beforeSeq, limit) as MessageRow[]);
    return rows.reverse();
  }

  agentTurnsSinceHuman(roomId: string, topicId: string): number {
    const lastHuman = this.db
      .prepare(
        `SELECT COALESCE(MAX(seq), 0) AS seq
         FROM messages
         WHERE room_id = ? AND topic_id = ? AND sender_id = ?`,
      )
      .get(roomId, topicId, HUMAN_ID) as { seq: number };
    const rows = this.db
      .prepare(
        `SELECT sender_id
         FROM messages
         WHERE room_id = ? AND topic_id = ? AND seq > ? AND sender_id != ?
         ORDER BY seq ASC`,
      )
      .all(roomId, topicId, lastHuman.seq, HUMAN_ID) as Array<{ sender_id: string }>;

    let rounds = 0;
    let previous: string | null = null;
    for (const row of rows) {
      if (row.sender_id !== previous) {
        rounds += 1;
        previous = row.sender_id;
      }
    }
    return rounds;
  }

  listRooms(limit = 100): RoomSummaryRow[] {
    return this.db
      .prepare(
        `SELECT m.room_id,
                m.topic_id,
                m.seq AS latest_seq,
                m.sender_id,
                m.sender_name,
                substr(m.content, 1, 200) AS content,
                m.created_at,
                (SELECT COUNT(*) FROM messages c
                  WHERE c.room_id = m.room_id AND c.topic_id = m.topic_id) AS message_count
         FROM messages m
         JOIN (
           SELECT room_id, topic_id, MAX(seq) AS max_seq
           FROM messages
           GROUP BY room_id, topic_id
         ) latest ON latest.max_seq = m.seq
         ORDER BY m.seq DESC
         LIMIT ?`,
      )
      .all(limit) as RoomSummaryRow[];
  }

  getContact(id: string): ContactRow | undefined {
    return this.db
      .prepare("SELECT * FROM contacts WHERE id = ?")
      .get(id) as ContactRow | undefined;
  }

  ensureContact(id: string, name: string, kind: string, now: string): void {
    this.db
      .prepare(
        `INSERT INTO contacts (id, name, role, kind, first_seen, last_seen)
         VALUES (?, ?, '', ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET last_seen = excluded.last_seen`,
      )
      .run(id, name, kind, now, now);
  }

  touchContact(id: string, now: string): void {
    this.db.prepare("UPDATE contacts SET last_seen = ? WHERE id = ?").run(now, id);
  }

  updateContact(id: string, patch: { name?: string; role?: string }, now: string): void {
    const current = this.getContact(id);
    if (!current) return;
    this.db
      .prepare("UPDATE contacts SET name = ?, role = ?, last_seen = ? WHERE id = ?")
      .run(patch.name ?? current.name, patch.role ?? current.role, now, id);
  }

  listContacts(): ContactRow[] {
    return this.db
      .prepare(
        `SELECT * FROM contacts
         ORDER BY CASE kind WHEN 'human' THEN 0 ELSE 1 END, last_seen DESC`,
      )
      .all() as ContactRow[];
  }

  countContactsByKind(kind: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM contacts WHERE kind = ?")
      .get(kind) as { count: number };
    return row.count;
  }

  /**
   * 删除一个成员（agent）在库里的全部关联数据：
   * - room_members 通过外键 ON DELETE CASCADE 随 contacts 一起清掉；
   * - push_deliveries 是按 agent_id 记录的推送订阅状态，直接删除；
   * - 该成员参与过的已归档会话不再保留归档记录，避免留下指向已空会话的归档；
   * - 删除后没有任何成员也没有消息的空房间一并移除。
   * 历史消息（messages / attachments）不删除。
   */
  removeContact(id: string): { rooms: string[] } {
    const transaction = this.db.transaction(() => {
      const rows = this.db
        .prepare("SELECT room_id FROM room_members WHERE member_id = ?")
        .all(id) as Array<{ room_id: string }>;
      this.db.prepare("DELETE FROM push_deliveries WHERE agent_id = ?").run(id);
      this.db.prepare("DELETE FROM contacts WHERE id = ?").run(id);
      const deleteArchive = this.db.prepare("DELETE FROM room_archives WHERE room_id = ?");
      // human 是每个会话隐含的参与者，可能显式写在 room_members 里（自动单聊）；
      // 判断“空房间”时只数真实 agent，否则删掉成员后会留下只有 human 的僵尸单聊。
      const deleteEmptyRoom = this.db.prepare(
        `DELETE FROM rooms
          WHERE room_id = ?
            AND NOT EXISTS (
              SELECT 1 FROM room_members WHERE room_id = ? AND member_id <> ?
            )
            AND NOT EXISTS (SELECT 1 FROM messages WHERE room_id = ?)`,
      );
      for (const row of rows) {
        deleteArchive.run(row.room_id);
        deleteEmptyRoom.run(row.room_id, row.room_id, HUMAN_ID, row.room_id);
      }
      return rows.map((row) => row.room_id);
    });
    return { rooms: transaction() };
  }

  getRoom(roomId: string): RoomRow | undefined {
    return this.db
      .prepare("SELECT * FROM rooms WHERE room_id = ?")
      .get(roomId) as RoomRow | undefined;
  }

  ensureRoom(roomId: string, name: string, kind: string, createdAt: string): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO rooms (room_id, name, kind, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(roomId, name, kind, createdAt);
  }

  createRoom(room: RoomRow, memberIds: string[]): void {
    const transaction = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO rooms (room_id, name, kind, created_at)
           VALUES (?, ?, ?, ?)`,
        )
        .run(room.room_id, room.name, room.kind, room.created_at);
      const insertMember = this.db.prepare(
        `INSERT INTO room_members (room_id, member_id, position)
         VALUES (?, ?, ?)`,
      );
      memberIds.forEach((memberId, index) => {
        insertMember.run(room.room_id, memberId, index);
      });
    });
    transaction();
  }

  addRoomMember(roomId: string, memberId: string): void {
    const row = this.db
      .prepare(
        `SELECT COALESCE(MAX(position), -1) AS position
         FROM room_members WHERE room_id = ?`,
      )
      .get(roomId) as { position: number };
    this.db
      .prepare(
        `INSERT OR IGNORE INTO room_members (room_id, member_id, position)
         VALUES (?, ?, ?)`,
      )
      .run(roomId, memberId, row.position + 1);
  }

  listRoomMeta(): RoomRow[] {
    return this.db.prepare("SELECT * FROM rooms").all() as RoomRow[];
  }

  listArchivedRoomIds(): Set<string> {
    const rows = this.db
      .prepare("SELECT room_id FROM room_archives")
      .all() as Array<{ room_id: string }>;
    return new Set(rows.map((row) => row.room_id));
  }

  isRoomArchived(roomId: string): boolean {
    const row = this.db
      .prepare("SELECT 1 AS present FROM room_archives WHERE room_id = ?")
      .get(roomId) as { present: number } | undefined;
    return row !== undefined;
  }

  archiveRoom(roomId: string, archivedBy: string, archivedAt: string): void {
    this.db
      .prepare(
        `INSERT INTO room_archives (room_id, archived_at, archived_by)
         VALUES (?, ?, ?)
         ON CONFLICT(room_id) DO UPDATE SET
           archived_at = excluded.archived_at,
           archived_by = excluded.archived_by`,
      )
      .run(roomId, archivedAt, archivedBy);
  }

  unarchiveRoom(roomId: string): boolean {
    const result = this.db.prepare("DELETE FROM room_archives WHERE room_id = ?").run(roomId);
    return result.changes > 0;
  }

  listDeletedRoomIds(): Set<string> {
    const rows = this.db
      .prepare("SELECT room_id FROM room_deletions")
      .all() as Array<{ room_id: string }>;
    return new Set(rows.map((row) => row.room_id));
  }

  isRoomDeleted(roomId: string): boolean {
    const row = this.db
      .prepare("SELECT 1 AS present FROM room_deletions WHERE room_id = ?")
      .get(roomId) as { present: number } | undefined;
    return row !== undefined;
  }

  /**
   * 软删除一个房间：只写标记，保留消息与附件，等待主人按保留期清理。
   * 重复调用不会覆盖第一次的删除时间，避免把清理倒计时重新拨回 30 天。
   */
  deleteRoom(roomId: string, deletedBy: string, deletedAt: string): {
    deleted_at: string;
    deleted_by: string;
  } {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO room_deletions (room_id, deleted_at, deleted_by)
         VALUES (?, ?, ?)`,
      )
      .run(roomId, deletedAt, deletedBy);
    return this.db
      .prepare("SELECT deleted_at, deleted_by FROM room_deletions WHERE room_id = ?")
      .get(roomId) as { deleted_at: string; deleted_by: string };
  }

  restoreRoom(roomId: string): boolean {
    const result = this.db.prepare("DELETE FROM room_deletions WHERE room_id = ?").run(roomId);
    return result.changes > 0;
  }

  /**
   * 清理候选清单：按删除时间倒序，带最后消息时间、消息/附件数量与估算占用。
   * 估算占用 = 消息正文字节数 + 已存附件字节数；缩略图和文件系统块开销未计入，
   * 因此这是偏保守的下界，不是精确磁盘占用。
   */
  listDeletedRooms(): DeletedRoomRow[] {
    return this.db
      .prepare(
        `SELECT d.room_id,
                COALESCE(r.name, d.room_id) AS name,
                d.deleted_at,
                d.deleted_by,
                (SELECT MAX(m.created_at) FROM messages m
                  WHERE m.room_id = d.room_id) AS last_message_at,
                (SELECT COUNT(*) FROM messages m
                  WHERE m.room_id = d.room_id) AS message_count,
                (SELECT COUNT(*) FROM attachments a
                  WHERE a.room_id = d.room_id) AS attachment_count,
                COALESCE((SELECT SUM(LENGTH(CAST(m.content AS BLOB))) FROM messages m
                  WHERE m.room_id = d.room_id), 0)
                + COALESCE((SELECT SUM(a.size) FROM attachments a
                  WHERE a.room_id = d.room_id), 0) AS estimated_bytes
         FROM room_deletions d
         LEFT JOIN rooms r ON r.room_id = d.room_id
         ORDER BY d.deleted_at DESC, d.room_id ASC`,
      )
      .all() as DeletedRoomRow[];
  }

  isRoomMember(roomId: string, memberId: string): boolean {
    const row = this.db
      .prepare("SELECT 1 AS present FROM room_members WHERE room_id = ? AND member_id = ?")
      .get(roomId, memberId) as { present: number } | undefined;
    return row !== undefined;
  }

  updateRoomName(roomId: string, name: string): void {
    this.db.prepare("UPDATE rooms SET name = ? WHERE room_id = ?").run(name, roomId);
  }

  listRoomMembers(roomId: string): RoomMemberRow[] {
    return this.db
      .prepare(
        `SELECT rm.room_id, rm.member_id, rm.position,
                c.name AS member_name, c.kind AS member_kind
         FROM room_members rm
         JOIN contacts c ON c.id = rm.member_id
         WHERE rm.room_id = ?
         ORDER BY rm.position ASC`,
      )
      .all(roomId) as RoomMemberRow[];
  }

  countRoomMessages(roomId: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM messages WHERE room_id = ?")
      .get(roomId) as { count: number };
    return row.count;
  }

  getRoomStats(roomId: string, topicId: string): RoomSummaryRow | null {
    return (this.db
      .prepare(
        `SELECT m.room_id, m.topic_id, m.seq AS latest_seq, m.sender_id,
                m.sender_name, substr(m.content, 1, 200) AS content, m.created_at,
                (SELECT COUNT(*) FROM messages c
                  WHERE c.room_id = m.room_id AND c.topic_id = m.topic_id) AS message_count
         FROM messages m
         WHERE m.room_id = ? AND m.topic_id = ?
         ORDER BY m.seq DESC
         LIMIT 1`,
      )
      .get(roomId, topicId) as RoomSummaryRow | undefined) ?? null;
  }

  count(roomId?: string, topicId?: string): number {
    if (roomId === undefined) {
      const row = this.db.prepare("SELECT COUNT(*) AS count FROM messages").get() as { count: number };
      return row.count;
    }
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM messages WHERE room_id = ? AND topic_id = ?")
      .get(roomId, topicId) as { count: number };
    return row.count;
  }

  insert(input: InsertMessage): { row: MessageRow; deduplicated: boolean } {
    const attachmentIds = [...new Set(input.attachmentIds)];
    const transaction = this.db.transaction(() => {
      const existing = this.db
        .prepare("SELECT * FROM messages WHERE sender_id = ? AND client_msg_id = ?")
        .get(input.senderId, input.clientMsgId) as MessageRow | undefined;
      if (existing) {
        return { row: existing, deduplicated: true };
      }

      for (const attachmentId of attachmentIds) {
        const attachment = this.getAttachment(attachmentId);
        if (!attachment || attachment.room_id !== input.roomId) {
          throw new BusError(
            "INVALID_ARGUMENT",
            "attachment not found in this room",
          );
        }
      }

      const result = this.db
        .prepare(
          `INSERT INTO messages
             (message_id, room_id, topic_id, sender_id, sender_name, content, reply_to, client_msg_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.messageId,
          input.roomId,
          input.topicId,
          input.senderId,
          input.senderName,
          input.content,
          input.replyTo,
          input.clientMsgId,
          input.createdAt,
        );

      const link = this.db.prepare(
        `INSERT INTO message_attachments (message_id, attachment_id, position)
         VALUES (?, ?, ?)`,
      );
      attachmentIds.forEach((attachmentId, index) => {
        link.run(input.messageId, attachmentId, index);
      });

      const row = this.db
        .prepare("SELECT * FROM messages WHERE seq = ?")
        .get(Number(result.lastInsertRowid)) as MessageRow;
      return { row, deduplicated: false };
    });

    try {
      return transaction();
    } catch (error) {
      if (isBusError(error)) throw error;
      if (
        input.clientMsgId &&
        error instanceof Error &&
        error.message.includes("UNIQUE constraint failed")
      ) {
        const existing = this.findByClientMsgId(input.senderId, input.clientMsgId);
        if (existing) {
          return { row: existing, deduplicated: true };
        }
      }
      throw new BusError("INTERNAL", "failed to persist message", 500);
    }
  }

  /**
   * Reserve one (message_id, agent_id) delivery slot. Returns false when the
   * pair already exists, which is what keeps the same message from being
   * pushed twice to the same agent.
   */
  claimPushDelivery(messageId: string, agentId: string, now: string): boolean {
    const result = this.db
      .prepare(
        `INSERT OR IGNORE INTO push_deliveries
           (message_id, agent_id, status, attempts, last_error, created_at, updated_at)
         VALUES (?, ?, 'pending', 0, NULL, ?, ?)`,
      )
      .run(messageId, agentId, now, now);
    return result.changes > 0;
  }

  recordPushAttempt(messageId: string, agentId: string, now: string): void {
    this.db
      .prepare(
        `UPDATE push_deliveries
            SET attempts = attempts + 1, updated_at = ?
          WHERE message_id = ? AND agent_id = ?`,
      )
      .run(now, messageId, agentId);
  }

  markPushDelivered(messageId: string, agentId: string, now: string): void {
    this.db
      .prepare(
        `UPDATE push_deliveries
            SET status = 'delivered', last_error = NULL, updated_at = ?
          WHERE message_id = ? AND agent_id = ?`,
      )
      .run(now, messageId, agentId);
  }

  markPushFailed(messageId: string, agentId: string, error: string, now: string): void {
    this.db
      .prepare(
        `UPDATE push_deliveries
            SET status = 'failed', last_error = ?, updated_at = ?
          WHERE message_id = ? AND agent_id = ?`,
      )
      .run(error.slice(0, 500), now, messageId, agentId);
  }

  getPushDelivery(messageId: string, agentId: string): PushDeliveryRow | undefined {
    return this.db
      .prepare("SELECT * FROM push_deliveries WHERE message_id = ? AND agent_id = ?")
      .get(messageId, agentId) as PushDeliveryRow | undefined;
  }

  /** Existing per-agent HTTP callback counters, grouped from push_deliveries. */
  pushDeliveryStats(): PushDeliveryStatsRow[] {
    return this.db
      .prepare(
        `SELECT agent_id,
                COUNT(*) AS total,
                SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
                SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
                SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
                SUM(attempts) AS attempts,
                MAX(updated_at) AS last_attempt_at
           FROM push_deliveries
          GROUP BY agent_id`,
      )
      .all() as PushDeliveryStatsRow[];
  }

  // ---------------------------------------------------------------- board

  listBoards(includeArchived = false, includeDeleted = false): BoardSummaryRow[] {
    const conditions: string[] = [];
    if (!includeArchived) conditions.push("b.archived_at IS NULL");
    if (!includeDeleted) {
      conditions.push(
        "NOT EXISTS (SELECT 1 FROM board_deletions d WHERE d.board_id = b.id)",
      );
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    return this.db
      .prepare(
        `SELECT b.*,
                (SELECT COUNT(*) FROM board_posts p WHERE p.board_id = b.id) AS post_count
           FROM boards b
           ${where}
          ORDER BY b.rowid ASC`,
      )
      .all() as BoardSummaryRow[];
  }

  listDeletedBoards(): DeletedBoardRow[] {
    return this.db
      .prepare(
        `SELECT b.*,
                d.deleted_at,
                d.deleted_by,
                (SELECT COUNT(*) FROM board_posts p WHERE p.board_id = b.id) AS post_count
           FROM board_deletions d
           JOIN boards b ON b.id = d.board_id
          ORDER BY d.deleted_at DESC, b.id ASC`,
      )
      .all() as DeletedBoardRow[];
  }

  isBoardDeleted(id: string): boolean {
    const row = this.db
      .prepare("SELECT 1 AS present FROM board_deletions WHERE board_id = ?")
      .get(id) as { present: number } | undefined;
    return row !== undefined;
  }

  /** 软删除项目：重复删除不会重置第一次的删除时间。 */
  markBoardDeleted(id: string, deletedBy: string, deletedAt: string): BoardDeletionRow {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO board_deletions (board_id, deleted_at, deleted_by)
         VALUES (?, ?, ?)`,
      )
      .run(id, deletedAt, deletedBy);
    return this.db
      .prepare("SELECT * FROM board_deletions WHERE board_id = ?")
      .get(id) as BoardDeletionRow;
  }

  clearBoardDeleted(id: string): boolean {
    return this.db.prepare("DELETE FROM board_deletions WHERE board_id = ?").run(id).changes > 0;
  }

  getBoard(id: string): BoardRow | undefined {
    return this.db.prepare("SELECT * FROM boards WHERE id = ?").get(id) as BoardRow | undefined;
  }

  getBoardByName(name: string): BoardRow | undefined {
    return this.db.prepare("SELECT * FROM boards WHERE name = ?").get(name) as BoardRow | undefined;
  }

  insertBoard(row: Omit<BoardRow, "archived_at">): void {
    this.db
      .prepare(
        `INSERT INTO boards (id, name, description, created_by, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(row.id, row.name, row.description, row.created_by, row.created_at);
  }

  updateBoard(id: string, patch: { name?: string; description?: string }): void {
    const current = this.getBoard(id);
    if (!current) return;
    this.db
      .prepare("UPDATE boards SET name = ?, description = ? WHERE id = ?")
      .run(patch.name ?? current.name, patch.description ?? current.description, id);
  }

  archiveBoard(id: string, now: string): void {
    this.db
      .prepare("UPDATE boards SET archived_at = COALESCE(archived_at, ?) WHERE id = ?")
      .run(now, id);
  }

  unarchiveBoard(id: string): void {
    this.db.prepare("UPDATE boards SET archived_at = NULL WHERE id = ?").run(id);
  }

  listBoardCategories(): BoardCategoryRow[] {
    return this.db
      .prepare("SELECT * FROM board_categories ORDER BY position ASC, slug ASC")
      .all() as BoardCategoryRow[];
  }

  getBoardCategory(slug: string): BoardCategoryRow | undefined {
    return this.db
      .prepare("SELECT * FROM board_categories WHERE slug = ?")
      .get(slug) as BoardCategoryRow | undefined;
  }

  insertBoardCategory(row: BoardCategoryRow): void {
    this.db
      .prepare(
        `INSERT INTO board_categories (slug, label, position, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(row.slug, row.label, row.position, row.created_at);
  }

  deleteBoardCategory(slug: string): boolean {
    return this.db.prepare("DELETE FROM board_categories WHERE slug = ?").run(slug).changes > 0;
  }

  countBoardPosts(boardId: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM board_posts WHERE board_id = ?")
      .get(boardId) as { count: number };
    return row.count;
  }

  insertBoardPost(row: BoardPostRow): void {
    this.db
      .prepare(
        `INSERT INTO board_posts
           (id, board_id, kind, category, title, body, status, claimed_by, claimed_at,
            created_by, created_at, updated_at, result, closed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.board_id,
        row.kind,
        row.category,
        row.title,
        row.body,
        row.status,
        row.claimed_by,
        row.claimed_at,
        row.created_by,
        row.created_at,
        row.updated_at,
        row.result,
        row.closed_at,
      );
  }

  getBoardPost(id: string): BoardPostRow | undefined {
    return this.db
      .prepare("SELECT * FROM board_posts WHERE id = ?")
      .get(id) as BoardPostRow | undefined;
  }

  getBoardPostView(id: string): BoardPostViewRow | undefined {
    return this.db
      .prepare(
        `SELECT p.*, b.name AS board_name,
                cb.name AS created_by_name, cm.name AS claimed_by_name
           FROM board_posts p
           JOIN boards b ON b.id = p.board_id
           LEFT JOIN contacts cb ON cb.id = p.created_by
           LEFT JOIN contacts cm ON cm.id = p.claimed_by
          WHERE p.id = ?`,
      )
      .get(id) as BoardPostViewRow | undefined;
  }

  listBoardPosts(input: {
    boardId: string;
    category?: string;
    status?: string;
    limit: number;
    beforeId?: string;
  }): BoardPostViewRow[] {
    const conditions = ["p.board_id = ?"];
    const params: Array<string | number> = [input.boardId];
    if (input.category) {
      conditions.push("p.category = ?");
      params.push(input.category);
    }
    if (input.status) {
      conditions.push("p.status = ?");
      params.push(input.status);
    }
    if (input.beforeId) {
      const cursor = this.getBoardPost(input.beforeId);
      if (!cursor || cursor.board_id !== input.boardId) return [];
      conditions.push("(p.created_at < ? OR (p.created_at = ? AND p.id < ?))");
      params.push(cursor.created_at, cursor.created_at, cursor.id);
    }
    params.push(input.limit);
    return this.db
      .prepare(
        `SELECT p.*, b.name AS board_name,
                cb.name AS created_by_name, cm.name AS claimed_by_name
           FROM board_posts p
           JOIN boards b ON b.id = p.board_id
           LEFT JOIN contacts cb ON cb.id = p.created_by
           LEFT JOIN contacts cm ON cm.id = p.claimed_by
          WHERE ${conditions.join(" AND ")}
          ORDER BY p.created_at DESC, p.id DESC
          LIMIT ?`,
      )
      .all(...params) as BoardPostViewRow[];
  }

  /**
   * 原子认领：只有 open 且未被认领的帖子能更新成功。
   * 返回 true 表示抢到了，false 表示已被别人认领或状态不允许。
   */
  claimBoardPost(id: string, claimantId: string, now: string): boolean {
    return (
      this.db
        .prepare(
          `UPDATE board_posts
              SET status = 'claimed', claimed_by = ?, claimed_at = ?, updated_at = ?
            WHERE id = ? AND status = 'open' AND claimed_by IS NULL`,
        )
        .run(claimantId, now, now, id).changes > 0
    );
  }

  /** 释放回待认领；只有当前认领人本人能成功。 */
  releaseBoardPost(id: string, claimantId: string, now: string): boolean {
    return (
      this.db
        .prepare(
          `UPDATE board_posts
              SET status = 'open', claimed_by = NULL, claimed_at = NULL, updated_at = ?
            WHERE id = ? AND status = 'claimed' AND claimed_by = ?`,
        )
        .run(now, id, claimantId).changes > 0
    );
  }

  /** 完成并写回结果；只有当前认领人本人能成功。 */
  completeBoardPost(id: string, claimantId: string, result: string, now: string): boolean {
    return (
      this.db
        .prepare(
          `UPDATE board_posts
              SET status = 'done', result = ?, updated_at = ?
            WHERE id = ? AND status = 'claimed' AND claimed_by = ?`,
        )
        .run(result, now, id, claimantId).changes > 0
    );
  }

  closeBoardPost(id: string, now: string): boolean {
    return (
      this.db
        .prepare(
          `UPDATE board_posts
              SET status = 'closed', closed_at = COALESCE(closed_at, ?), updated_at = ?
            WHERE id = ?`,
        )
        .run(now, now, id).changes > 0
    );
  }

  deleteBoardPost(id: string): boolean {
    return this.db.prepare("DELETE FROM board_posts WHERE id = ?").run(id).changes > 0;
  }

  insertAttachment(row: AttachmentRow): void {
    this.db
      .prepare(
        `INSERT INTO attachments
           (id, room_id, filename, mime, size, width, height, path, thumbnail_path,
            original_size, original_width, original_height, original_path, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.room_id,
        row.filename,
        row.mime,
        row.size,
        row.width,
        row.height,
        row.path,
        row.thumbnail_path,
        row.original_size,
        row.original_width,
        row.original_height,
        row.original_path,
        row.created_at,
      );
  }

  getAttachment(id: string): AttachmentRow | undefined {
    return this.db
      .prepare("SELECT * FROM attachments WHERE id = ?")
      .get(id) as AttachmentRow | undefined;
  }

  listAttachmentIds(messageId: string): string[] {
    const rows = this.db
      .prepare(
        `SELECT attachment_id FROM message_attachments
         WHERE message_id = ? ORDER BY position ASC`,
      )
      .all(messageId) as Array<{ attachment_id: string }>;
    return rows.map((row) => row.attachment_id);
  }

  listMessageAttachments(messageId: string): AttachmentRow[] {
    return this.db
      .prepare(
        `SELECT a.* FROM message_attachments ma
         JOIN attachments a ON a.id = ma.attachment_id
         WHERE ma.message_id = ?
         ORDER BY ma.position ASC`,
      )
      .all(messageId) as AttachmentRow[];
  }

  deleteAttachmentsBefore(cutoffIso: string): AttachmentRow[] {
    const transaction = this.db.transaction(() => {
      const rows = this.db
        .prepare("SELECT * FROM attachments WHERE created_at < ?")
        .all(cutoffIso) as AttachmentRow[];
      if (rows.length > 0) {
        this.db
          .prepare("DELETE FROM attachments WHERE created_at < ?")
          .run(cutoffIso);
      }
      return rows;
    });
    return transaction();
  }
}
