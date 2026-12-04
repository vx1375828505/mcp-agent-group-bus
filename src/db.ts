import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { BusError, isBusError } from "./errors.js";
import { HUMAN_ID } from "./types.js";
import type { AttachmentRef, PublicMessage, SenderKind } from "./types.js";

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
`;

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

  countConsecutiveMessages(roomId: string, topicId: string, senderId: string): number {
    const lastOther = this.db
      .prepare(
        `SELECT COALESCE(MAX(seq), 0) AS seq
         FROM messages
         WHERE room_id = ? AND topic_id = ? AND sender_id != ?`,
      )
      .get(roomId, topicId, senderId) as { seq: number };
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM messages
         WHERE room_id = ? AND topic_id = ? AND sender_id = ? AND seq > ?`,
      )
      .get(roomId, topicId, senderId, lastOther.seq) as { count: number };
    return row.count;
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
