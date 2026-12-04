import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { BusError } from "./errors.js";
import type { PublicMessage } from "./types.js";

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
};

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

export function toPublicMessage(row: MessageRow): PublicMessage {
  return {
    message_id: row.message_id,
    seq: row.seq,
    room_id: row.room_id,
    topic_id: row.topic_id,
    sender: {
      id: row.sender_id,
      name: row.sender_name,
      kind: "agent",
    },
    content: row.content,
    reply_to: row.reply_to,
    created_at: row.created_at,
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
    const transaction = this.db.transaction(() => {
      const existing = this.db
        .prepare("SELECT * FROM messages WHERE sender_id = ? AND client_msg_id = ?")
        .get(input.senderId, input.clientMsgId) as MessageRow | undefined;
      if (existing) {
        return { row: existing, deduplicated: true };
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

      const row = this.db
        .prepare("SELECT * FROM messages WHERE seq = ?")
        .get(Number(result.lastInsertRowid)) as MessageRow;
      return { row, deduplicated: false };
    });

    try {
      return transaction();
    } catch (error) {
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
}
