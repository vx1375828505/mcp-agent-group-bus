import { BusError } from "./errors.js";
import { HUMAN_ID } from "./types.js";
import type { AgentConfig } from "./types.js";

/**
 * 身份只有三种：
 * - human：主人，最高优先级；
 * - agent：已激活的接入成员；
 * - pending：尚未激活的接入码（未使用 / 已过期 / 已撤销且没有对应成员）。
 *
 * 权限写死在这张矩阵里，代码中的每个 HTTP 接口和 MCP 工具都从这里取检查点，
 * 不依赖调用方传入的角色字段。
 */
export type IdentityKind = "human" | "agent" | "pending";

export type PermissionActor = AgentConfig | IdentityKind;

export type Capability =
  // 消息
  | "message.read"
  | "message.send"
  // 会话
  | "room.read"
  | "room.members.read"
  | "room.members.manage"
  | "room.create"
  | "room.archive"
  | "room.delete"
  | "room.restore"
  | "room.deleted.list"
  // 文件桥
  | "file.read"
  | "file.write"
  | "file.push"
  // 留言板 / 项目
  | "board.read"
  | "board.post"
  | "board.claim"
  | "board.release"
  | "board.done"
  | "board.close"
  | "board.delete"
  | "project.create"
  | "project.manage"
  | "project.delete"
  | "project.restore"
  // 接入码
  | "invite.list"
  | "invite.create"
  | "invite.revoke"
  | "invite.delete"
  | "invite.cleanup"
  // 成员
  | "member.read"
  | "member.update"
  | "member.delete"
  // 服务器助理
  | "ops.stats"
  | "ops.run"
  | "ops.read";

export type PermissionRow = Record<IdentityKind, boolean>;

/**
 * 能力 × 身份。human 一律允许；pending 一律禁止；agent 只允许日常协作能力。
 * 这里的布尔值就是文档 docs/permissions.md 里的表格，改权限必须同时改两边。
 */
export const PERMISSION_MATRIX: Record<Capability, PermissionRow> = {
  "message.read": { human: true, agent: true, pending: false },
  "message.send": { human: true, agent: true, pending: false },

  "room.read": { human: true, agent: true, pending: false },
  "room.members.read": { human: true, agent: true, pending: false },
  "room.members.manage": { human: true, agent: false, pending: false },
  "room.create": { human: true, agent: false, pending: false },
  "room.archive": { human: true, agent: false, pending: false },
  "room.delete": { human: true, agent: false, pending: false },
  "room.restore": { human: true, agent: false, pending: false },
  "room.deleted.list": { human: true, agent: false, pending: false },

  // file.read/file.write 也包含 MCP 文件工具；HTTP 的差异查看与推主干属于 file.push。
  "file.read": { human: true, agent: true, pending: false },
  "file.write": { human: true, agent: true, pending: false },
  "file.push": { human: true, agent: false, pending: false },

  "board.read": { human: true, agent: true, pending: false },
  "board.post": { human: true, agent: true, pending: false },
  "board.claim": { human: true, agent: true, pending: false },
  "board.release": { human: true, agent: true, pending: false },
  "board.done": { human: true, agent: true, pending: false },
  "board.close": { human: true, agent: false, pending: false },
  "board.delete": { human: true, agent: false, pending: false },
  "project.create": { human: true, agent: false, pending: false },
  "project.manage": { human: true, agent: false, pending: false },
  "project.delete": { human: true, agent: false, pending: false },
  "project.restore": { human: true, agent: false, pending: false },

  "invite.list": { human: true, agent: false, pending: false },
  "invite.create": { human: true, agent: false, pending: false },
  "invite.revoke": { human: true, agent: false, pending: false },
  "invite.delete": { human: true, agent: false, pending: false },
  "invite.cleanup": { human: true, agent: false, pending: false },

  "member.read": { human: true, agent: false, pending: false },
  "member.update": { human: true, agent: false, pending: false },
  "member.delete": { human: true, agent: false, pending: false },

  "ops.stats": { human: true, agent: false, pending: false },
  "ops.run": { human: true, agent: false, pending: false },
  "ops.read": { human: true, agent: false, pending: false },
};

export function actorKind(actor: PermissionActor): IdentityKind {
  if (actor === "human" || actor === "agent" || actor === "pending") return actor;
  return actor.id === HUMAN_ID ? "human" : "agent";
}

export function allows(capability: Capability, kind: IdentityKind): boolean {
  return PERMISSION_MATRIX[capability][kind];
}

/**
 * 统一检查点：未授权一律 403，且必须在任何读写副作用之前调用。
 */
export function requirePermission(actor: PermissionActor, capability: Capability): void {
  const kind = actorKind(actor);
  if (!allows(capability, kind)) {
    throw new BusError("FORBIDDEN", "forbidden", 403);
  }
}

export function requireHumanIdentity(actor: PermissionActor): void {
  if (actorKind(actor) !== "human") {
    throw new BusError("FORBIDDEN", "forbidden", 403);
  }
}
