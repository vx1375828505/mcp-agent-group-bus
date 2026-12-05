import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { log } from "./logger.js";
import type { BusConfig } from "./types.js";

export type SessionRecordMeta = {
  session_id: string;
  room_id: string;
  kind: string;
  name: string;
  created_at: string;
  updated_at: string;
};

export type SessionMessageRecord = {
  message_id: string;
  seq: number;
  room_id: string;
  topic_id: string;
  sender_id: string;
  sender_name: string;
  content: string;
  reply_to: string | null;
  created_at: string;
};

export type SessionPendingDelete = {
  room_id: string;
  pending_delete: true;
  deleted_at: string;
  deleted_by: string;
};

/**
 * 每个会话一个 id、一个文件夹，文件夹里保存这个会话自己的聊天记录。
 *
 * - `messages.jsonl`：追加式聊天记录，一条消息一行 JSON；
 * - `session.json`：会话元信息（kind/name/创建时间）；
 * - `.pending-delete.json`：人工删除会话后写入的“待清理”标记。
 *
 * 文件夹只是聊天记录的生命周期副本，消息正文仍以 SQLite 为准，读取逻辑不变。
 * 删除只写标记，不物理删除；由运维脚本按保留期统一清理。
 */
export class SessionRecords {
  private readonly root: string | undefined;

  constructor(config: BusConfig) {
    if (config.dbPath === ":memory:") {
      this.root = undefined;
      return;
    }
    const root =
      config.sessionDir ?? join(dirname(resolve(config.dbPath)), "sessions");
    this.root = resolve(root);
    try {
      mkdirSync(this.root, { recursive: true });
    } catch (error) {
      // 记录目录不可写不应阻断聊天；错误只记日志。
      log("warn", "session_dir_unavailable", {
        path: this.root,
        message: error instanceof Error ? error.message : "unknown error",
      });
      this.root = undefined;
    }
  }

  get enabled(): boolean {
    return this.root !== undefined;
  }

  folder(roomId: string): string | undefined {
    return this.root ? join(this.root, roomId) : undefined;
  }

  private safeWrite(action: string, roomId: string, fn: () => void): void {
    if (!this.root) return;
    try {
      fn();
    } catch (error) {
      log("warn", "session_record_failed", {
        action,
        room_id: roomId,
        message: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  /** 确保会话文件夹和元信息存在；重复调用不会覆盖已有创建时间。 */
  ensure(
    roomId: string,
    meta: { kind: string; name: string },
    now = new Date().toISOString(),
  ): void {
    this.safeWrite("ensure", roomId, () => {
      const dir = this.folder(roomId)!;
      mkdirSync(dir, { recursive: true });
      const file = join(dir, "session.json");
      if (!existsSync(file)) {
        const record: SessionRecordMeta = {
          session_id: roomId,
          room_id: roomId,
          kind: meta.kind,
          name: meta.name,
          created_at: now,
          updated_at: now,
        };
        writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
        return;
      }
      try {
        const current = JSON.parse(readFileSync(file, "utf8")) as SessionRecordMeta;
        if (current.name !== meta.name) {
          current.name = meta.name;
          current.updated_at = now;
          writeFileSync(file, `${JSON.stringify(current, null, 2)}\n`);
        }
      } catch {
        // 元信息损坏时保持原文件不动，聊天记录追加仍可继续。
      }
    });
  }

  /** 追加一条聊天记录到该会话自己的文件。 */
  append(row: SessionMessageRecord): void {
    this.safeWrite("append", row.room_id, () => {
      const dir = this.folder(row.room_id)!;
      mkdirSync(dir, { recursive: true });
      const record: SessionMessageRecord = {
        message_id: row.message_id,
        seq: row.seq,
        room_id: row.room_id,
        topic_id: row.topic_id,
        sender_id: row.sender_id,
        sender_name: row.sender_name,
        content: row.content,
        reply_to: row.reply_to,
        created_at: row.created_at,
      };
      appendFileSync(join(dir, "messages.jsonl"), `${JSON.stringify(record)}\n`);
    });
  }

  /** 软删除：只给会话文件夹写待清理标记，不删除聊天记录。 */
  markPendingDelete(roomId: string, deletedBy: string, deletedAt: string): void {
    this.safeWrite("mark_pending_delete", roomId, () => {
      const dir = this.folder(roomId)!;
      mkdirSync(dir, { recursive: true });
      const marker: SessionPendingDelete = {
        room_id: roomId,
        pending_delete: true,
        deleted_at: deletedAt,
        deleted_by: deletedBy,
      };
      writeFileSync(
        join(dir, ".pending-delete.json"),
        `${JSON.stringify(marker, null, 2)}\n`,
      );
    });
  }

  /** 回档：只移除待清理标记，聊天记录原样保留。 */
  restore(roomId: string): void {
    this.safeWrite("restore", roomId, () => {
      const dir = this.folder(roomId)!;
      const marker = join(dir, ".pending-delete.json");
      if (existsSync(marker)) rmSync(marker, { force: true });
    });
  }

  isPendingDelete(roomId: string): boolean {
    const dir = this.folder(roomId);
    return Boolean(dir && existsSync(join(dir, ".pending-delete.json")));
  }

  /** 运维统一清理：物理删除整个会话文件夹。 */
  purge(roomId: string): void {
    const dir = this.folder(roomId);
    if (!dir) return;
    rmSync(dir, { recursive: true, force: true });
  }
}
