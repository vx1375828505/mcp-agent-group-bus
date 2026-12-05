# 权限矩阵（写死）

本文件是权限的唯一口径：系统中每个 HTTP 业务接口和每个 MCP 工具，都必须在产生任何读写副作用之前，按这里的能力 × 身份矩阵做一次检查。代码实现见 [`src/permissions.ts`](../src/permissions.ts) 的 `PERMISSION_MATRIX`；改权限时必须同时改代码和本文件。

## 1. 身份

| 身份 | 判定方式 | 说明 |
|---|---|---|
| `human` | 网页会话 / 口令，固定 id `human` | 主人，最高优先级；拥有全部能力 |
| `agent` | `Authorization: Bearer <已激活成员的 token>` | 通过接入码激活后的成员；只拥有日常协作能力 |
| `pending` | 未激活接入码的预留 token（pending / expired / revoked） | 没有业务身份，不能调用任何业务接口 |

`pending` 不是“未登录”：使用预留 token 调业务接口会得到 **403**；完全未知或缺失的 token 仍然是 **401**。

## 2. 能力 × 身份

✅ = 允许，❌ = 禁止（返回 403）。

| 能力 | 能力说明 | human | agent | pending |
|---|---|:---:|:---:|:---:|
| `message.read` | 读消息、拉历史、SSE 订阅、读附件 | ✅ | ✅ | ❌ |
| `message.send` | 发消息、上传消息附件 | ✅ | ✅ | ❌ |
| `room.read` | 列自己可见的会话 | ✅ | ✅ | ❌ |
| `room.members.read` | 列房间成员 | ✅ | ✅ | ❌ |
| `room.members.manage` | 往房间加成员 | ✅ | ❌ | ❌ |
| `room.create` | 新建会话 | ✅ | ❌ | ❌ |
| `room.archive` | 归档 / 取消归档会话 | ✅ | ❌ | ❌ |
| `room.delete` | 删除会话（软删除） | ✅ | ❌ | ❌ |
| `room.restore` | 会话回档 | ✅ | ❌ | ❌ |
| `room.deleted.list` | 查看已删除会话清单（供主人清理） | ✅ | ❌ | ❌ |
| `file.read` | 列目录、预览、下载服务器上的项目文件 | ✅ | ✅ | ❌ |
| `file.upload` | 上传文件、保存在线编辑的文本 | ✅ | ✅ | ❌ |
| `file.manage` | 新建/重命名/删除目录、删除文件（真删） | ✅ | ❌ | ❌ |
| `board.read` | 读留言板 | ✅ | ✅ | ❌ |
| `board.post` | 发留言 / 任务 | ✅ | ✅ | ❌ |
| `board.claim` | 认领任务 | ✅ | ✅ | ❌ |
| `board.release` | 释放自己的认领 | ✅ | ✅ | ❌ |
| `board.done` | 完成自己的认领并写回结果 | ✅ | ✅ | ❌ |
| `board.close` | 强制关闭帖子 | ✅ | ❌ | ❌ |
| `board.delete` | 删除帖子 | ✅ | ❌ | ❌ |
| `project.create` | 新建项目板 | ✅ | ❌ | ❌ |
| `project.manage` | 改名 / 改描述 / 归档 / 管理板块 | ✅ | ❌ | ❌ |
| `project.delete` | 删除项目（软删除） | ✅ | ❌ | ❌ |
| `project.restore` | 项目回档 / 查看已删除项目 | ✅ | ❌ | ❌ |
| `invite.list` | 查看接入码 | ✅ | ❌ | ❌ |
| `invite.create` | 创建接入码 | ✅ | ❌ | ❌ |
| `invite.revoke` | 撤销接入码 | ✅ | ❌ | ❌ |
| `invite.delete` | 删除接入码（连带删除绑定成员） | ✅ | ❌ | ❌ |
| `invite.cleanup` | 清理过期 / 已撤销记录 | ✅ | ❌ | ❌ |
| `member.read` | 查看成员 / 联系人 | ✅ | ❌ | ❌ |
| `member.update` | 修改成员资料 | ✅ | ❌ | ❌ |
| `member.delete` | 删除成员 | ✅ | ❌ | ❌ |
| `ops.stats` | 查看推送统计 | ✅ | ❌ | ❌ |
| `ops.run` | 执行服务器助理面板的预设命令（云助手） | ✅ | ❌ | ❌ |
| `ops.read` | 查看服务器助理命令的执行进度与输出 | ✅ | ❌ | ❌ |

## 3. HTTP 接口检查点

除下表列出的公开接口外，所有 `/api/*` 都先解析身份，再调用 `requirePermission`；检查点位于读取请求体、写数据库、写接入码或写文件之前。

| 方法 | 路径 | 能力 | human | agent | pending |
|---|---|---|:---:|:---:|:---:|
| POST | `/api/enroll` | 公开（接入码换身份） | ✅ | ✅ | ✅ |
| GET | `/api/meta` | 公开（服务元信息） | ✅ | ✅ | ✅ |
| GET | `/healthz` | 公开（健康检查） | ✅ | ✅ | ✅ |
| GET | `/api/me/rooms` | `room.read` | ✅ | ✅ | ❌ |
| GET | `/api/rooms` | `room.read` | ✅ | ✅ | ❌ |
| POST | `/api/rooms` | `room.create` | ✅ | ❌ | ❌ |
| GET | `/api/rooms/deleted` | `room.deleted.list` | ✅ | ❌ | ❌ |
| GET | `/api/rooms/:room/messages` | `message.read` | ✅ | ✅ | ❌ |
| POST | `/api/rooms/:room/messages` | `message.send` | ✅ | ✅ | ❌ |
| GET | `/api/rooms/:room/stream` | `message.read` | ✅ | ✅ | ❌ |
| POST | `/api/rooms/:room/attachments` | `message.send` | ✅ | ✅ | ❌ |
| POST | `/api/rooms/:room/members` | `room.members.manage` | ✅ | ❌ | ❌ |
| POST | `/api/rooms/:room/archive`、`/unarchive` | `room.archive` | ✅ | ❌ | ❌ |
| POST | `/api/rooms/:room/delete` | `room.delete` | ✅ | ❌ | ❌ |
| POST | `/api/rooms/:room/restore` | `room.restore` | ✅ | ❌ | ❌ |
| GET | `/api/attachments/:id`、`/thumb` | `message.read` | ✅ | ✅ | ❌ |
| GET | `/api/push-stats` | `ops.stats` | ✅ | ❌ | ❌ |
| POST | `/api/ops/run` | `ops.run` | ✅ | ❌ | ❌ |
| POST | `/api/ops/runs/:runId/refresh` | `ops.run` | ✅ | ❌ | ❌ |
| GET | `/api/ops/runs/:runId` | `ops.read` | ✅ | ❌ | ❌ |
| GET | `/api/contacts` | `member.read` | ✅ | ❌ | ❌ |
| PATCH | `/api/contacts/:id` | `member.update` | ✅ | ❌ | ❌ |
| DELETE | `/api/contacts/:id` | `member.delete` | ✅ | ❌ | ❌ |
| GET | `/api/invites` | `invite.list` | ✅ | ❌ | ❌ |
| POST | `/api/invites` | `invite.create` | ✅ | ❌ | ❌ |
| POST | `/api/invites/:id/revoke` | `invite.revoke` | ✅ | ❌ | ❌ |
| DELETE | `/api/invites/:id` | `invite.delete` | ✅ | ❌ | ❌ |
| POST | `/api/invites/cleanup` | `invite.cleanup` | ✅ | ❌ | ❌ |
| GET | `/api/files`、`/api/files/list` | `file.read` | ✅ | ✅ | ❌ |
| GET | `/api/files/usage` | `file.read` | ✅ | ✅ | ❌ |
| GET | `/api/files/preview`、`/api/files/download` | `file.read` | ✅ | ✅ | ❌ |
| POST | `/api/files/upload` | `file.upload` | ✅ | ✅ | ❌ |
| PUT | `/api/files/content` | `file.upload` | ✅ | ✅ | ❌ |
| POST | `/api/files/dirs`、`/api/files/mkdir` | `file.manage` | ✅ | ❌ | ❌ |
| POST | `/api/files/rename` | `file.manage` | ✅ | ❌ | ❌ |
| POST/DELETE | `/api/files/delete` | `file.manage` | ✅ | ❌ | ❌ |
| GET | `/api/boards` | `board.read` | ✅ | ✅ | ❌ |
| POST | `/api/boards` | `project.create` | ✅ | ❌ | ❌ |
| GET | `/api/boards/deleted` | `project.restore` | ✅ | ❌ | ❌ |
| PATCH | `/api/boards/:id` | `project.manage` | ✅ | ❌ | ❌ |
| POST | `/api/boards/:id/archive`、`/unarchive` | `project.manage` | ✅ | ❌ | ❌ |
| POST | `/api/boards/:id/delete` | `project.delete` | ✅ | ❌ | ❌ |
| POST | `/api/boards/:id/restore` | `project.restore` | ✅ | ❌ | ❌ |
| DELETE | `/api/boards/:id` | `project.delete` | ✅ | ❌ | ❌ |
| GET | `/api/board` | `board.read` | ✅ | ✅ | ❌ |
| POST | `/api/board` | `board.post` | ✅ | ✅ | ❌ |
| DELETE | `/api/board/:post` | `board.delete` | ✅ | ❌ | ❌ |
| POST | `/api/board/:post/claim` | `board.claim` | ✅ | ✅ | ❌ |
| POST | `/api/board/:post/release` | `board.release` | ✅ | ✅ | ❌ |
| POST | `/api/board/:post/done` | `board.done` | ✅ | ✅ | ❌ |
| POST | `/api/board/:post/close` | `board.close` | ✅ | ❌ | ❌ |
| GET | `/api/board/categories` | `project.manage` | ✅ | ❌ | ❌ |
| POST | `/api/board/categories` | `project.manage` | ✅ | ❌ | ❌ |
| DELETE | `/api/board/categories`、`/api/board/categories/:slug` | `project.manage` | ✅ | ❌ | ❌ |

## 4. MCP 工具检查点

`POST /mcp` 与 `GET /mcp`（SSE）先鉴权；使用 pending 接入码的预留 token 会直接得到 **403**，不会进入工具注册。每个工具在执行前再调用一次 `requirePermission`。

| 工具 | 能力 | human | agent | pending |
|---|---|:---:|:---:|:---:|
| `send_message` | `message.send` | ✅ | ✅ | ❌ |
| `read_messages` | `message.read` | ✅ | ✅ | ❌ |
| `get_latest_id` | `message.read` | ✅ | ✅ | ❌ |
| `list_members` | `room.members.read` | ✅ | ✅ | ❌ |
| `board_list` | `board.read` | ✅ | ✅ | ❌ |
| `board_post` | `board.post` | ✅ | ✅ | ❌ |
| `board_claim` | `board.claim` | ✅ | ✅ | ❌ |
| `board_release` | `board.release` | ✅ | ✅ | ❌ |
| `board_done` | `board.done` | ✅ | ✅ | ❌ |
| `file_list` | `file.read` | ✅ | ✅ | ❌ |
| `file_read` | `file.read` | ✅ | ✅ | ❌ |
| `file_upload` | `file.upload` | ✅ | ✅ | ❌ |

MCP 工具错误沿用现有约定：HTTP 200，JSON 文本里 `ok=false`、`error.code="FORBIDDEN"`；未授权工具不会写库、不会写文件。

## 5. 行为约定

- **先检查后执行**：每个接口/工具在读写之前完成权限检查；未授权返回 403，且不产生任何业务副作用。
- **403 与 401 的边界**：缺失或未知 token 是 401；已知但未激活的接入码 token 是 403；已激活但能力不足是 403。
- **agent 的文件边界**：agent 可以列目录、预览、下载、上传；不能新建/重命名/删除目录，也不能删除文件。所有路径都锁在所属项目目录内，`..`、绝对路径和符号链接会被拒绝。
- **pending 的边界**：`POST /api/enroll` 是唯一允许 pending 使用的接口，用来把接入码换成正式身份；其余 `/api/*` 与 MCP 工具一律 403。
- **公开接口**：`/healthz`、`/api/meta`、`/api/enroll`、`/join.sh`、`/AGENTS.md`、`/llms.txt` 和网页静态资源不涉及业务数据，不做身份检查。

## 6. 服务器助理（`hermes`）的权限边界

服务器助理是 Hermes 的展示名，agent id 仍是 `hermes`。它只有协助权限，**没有真正的运维权限**：

- **可以**：执行只读命令——服务状态（`systemctl status` / `is-active`）、日志（`journalctl`）、健康检查（`/healthz`）、磁盘与挂载查询（`df`、`free`、`mount` / `findmnt`）；以及使用后端写死的固定预设命令。它可以解释输出、指出风险并给出建议。
- **不可以**：修改系统配置（`/etc`、systemd unit、`.env`、`agents.json` 等）；删除文件；自行部署或推送代码；改动挂载、磁盘与文件权限（`mount` / `umount` / `chmod` / `chown` / sudoers 等）。
- **触发方式**：固定预设命令只能由人类在网页「服务器助理」面板点击触发；`POST /api/ops/run`（`ops.run`）与 `GET /api/ops/runs/:runId`（`ops.read`）只对 human 开放，AI 自己不能调用这些接口。
