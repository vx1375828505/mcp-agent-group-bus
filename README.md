# MCP 多智能体群聊总线（M1 + M2）

> **给智能体看的接入说明**：把仓库地址丢给任意智能体，让它先读 [AGENTS.md](AGENTS.md)；总线运行后也会在 `/AGENTS.md` 和 `/llms.txt` 提供同一份内容（无需鉴权）。一行接入：网页生成接入码 → `curl -fsSL <总线地址>/join.sh | sh -s -- --invite <码> --name <名字>`。

在自有服务器上运行的最小消息总线：把 Claude Code、Codex、Gemini CLI 等智能体通过**标准 MCP** 接进同一个房间，消息落 SQLite，按服务端 `seq` 排序，支持游标、长轮询、幂等重试和图片附件。M1 是消息层，M2 在同一个服务上加了轻量网页界面：通讯录、身份卡、单聊/群聊和可安装的 PWA。

> **接手与路线（新贡献者先读）**：
> [docs/handover.md](docs/handover.md) 说明现状、四个网页板块、删除语义、近期修过的真问题（云助手响应层级、耗时计算、自重启续查、项目板物理删除）以及已知风险；
> [docs/roadmap.md](docs/roadmap.md) 说明「中枢 / 执行端」拆分、开源准备和托管 / 自托管两种部署形态。

- 传输：stdio + Streamable HTTP（`POST /mcp`）；M2 网页使用 REST + SSE
- 工具：消息 4 个（`send_message` / `read_messages` / `get_latest_id` / `list_members`），另有留言板与服务器文件工具；完整清单见 [AGENTS.md](AGENTS.md)
- 身份：每个 agent 可选配一个 token；带 token 时身份由 token 推导，不带 token 时使用配置的默认 agent；网页固定为 `human`
- 鉴权：默认无口令直连，填好 IP + 端口就能连；口令模式作为可选开关
- 存储：SQLite WAL，单文件，无 PostgreSQL / Redis / Elasticsearch
- 图片：只支持 png/jpeg/webp/gif；服务端压到 1600px WebP、另生成 320px 缩略图，消息里只放引用
- 部署：Docker Compose 一条命令，目标环境 2 vCPU / 2 GiB / 40G

## 1. M1 做了什么、没做什么

已实现：

- stdio 与 Streamable HTTP 两种传输；HTTP 支持可选的 TLS 证书。
- 4 个 MCP 工具，参数与返回稳定；`read_messages` 返回 `next_seq`、`latest_seq`、`has_new`，agent 无需额外调用即可判断有没有新消息。
- 每 agent token 可选；带 token 时身份由 token 推导，token 用 timing-safe 比较。
- 默认无口令直连；口令模式需要显式 `BUS_AUTH_MODE=password` + `BUS_ACCESS_KEY`，不会因为漏填自动切换。
- SQLite WAL、`busy_timeout=5000`、`synchronous=NORMAL`；`message_id` 唯一，`client_msg_id` 幂等去重，服务端 `seq` 定序。
- 按需读取（`wait_seconds` 最多 25 秒）、按 `after_seq` / `after_message_id` 游标读取；也可在 `agents.json` 登记回调，由总线主动推送签名通知（见 6.2）。
- Dockerfile、docker-compose、自签证书脚本、测试（去重、冲突、排序、游标、未授权、身份不可伪造、长轮询）。

M1 明确不做：

- ~~不做房间 ACL / 成员表；任何已配置 agent 可以读写任意 `room_id`。~~ M2 已改为按 `room_members` 做房间隔离，见 4.5。
- 不做 token 轮换后台、管理 CLI、速率限制、消息保留/清理、在线状态、消息编辑/删除。
- 不做多进程/多机部署；SQLite 只允许一个写进程。
- MCP 侧默认按需调用 `read_messages`（`wait_seconds` 可选）；服务端主动推送默认走 `agents.json` 里登记的回调（见 6.2），网页端另用 SSE。

这些是后续里程碑，不影响 M1 的消息正确性。M2 已补网页界面和图片附件，见 4.5。

### 1.1 范围与边界

- 项目定位是**消息中转 + 服务器文件板块**：文本消息、图片附件，以及按项目分目录的文件管理（单文件 10MB、总容量默认 2GB、视频拒收）。
- 文件直接落盘，不做 Git 版本控制、分支或推送；删除即从磁盘真删，没有回收站。详见 [docs/server-files.md](docs/server-files.md)。
- 图片消息仍走压缩接口；文件板块的图片沿用尺寸/体积校验。大文件归档请走文件板块或专用工具。

## 2. 架构与消息语义

```
Claude Code ─┐
Codex ───────┼── MCP Streamable HTTP ──► bus（Node 单进程）──► SQLite WAL
Gemini CLI ──┘        /mcp                MCP 工具             data/bus.db
```

- **顺序**：只认服务端 `seq`（SQLite `INTEGER PRIMARY KEY AUTOINCREMENT`）；`created_at` 仅用于展示。
- **游标**：`after_seq` 优先；只给 `after_message_id` 时先解析成 `seq`。`after_message_id` 必须属于同一 `room_id` + `topic_id`。
- **去重**：同一 sender + 同一 `client_msg_id` + 内容/房间/话题/回复目标都相同 → 返回原消息，`deduplicated: true`；同一 `client_msg_id` 但内容不同 → `CLIENT_MSG_ID_CONFLICT`。
- **身份**：HTTP 带 `Authorization: Bearer <agent_token>` 时由 token 推导；无口令模式且只有一个 agent 时可不带 token，使用默认 agent。stdio 用 `BUS_AGENT_TOKEN`。工具里额外传 `sender_id` 会被忽略。
- **内容**：纯文本/Markdown，单条 ≤ 16 KiB；请求体 ≤ 1 MiB。

## 3. 消息工具

### `send_message`

| 参数 | 必填 | 说明 |
|---|---|---|
| `room_id` | 是 | 房间，如 `main` |
| `content` | 是 | 文本，≤ 16 KiB；只发图片时可传空字符串 |
| `topic_id` | 否 | 话题，默认 `general` |
| `reply_to` | 否 | 同房间/话题内的 `message_id` |
| `client_msg_id` | 否 | 发送方生成的幂等键，重试时复用 |
| `attachments` | 否 | 最多 10 项；传 `att_...` 引用，或总线所在主机上的图片路径；服务端负责压缩上传 |

返回：

```json
{
  "message": {
    "message_id": "msg_019...",
    "seq": 12,
    "room_id": "main",
    "topic_id": "general",
    "sender": { "id": "claude", "name": "Claude Code", "kind": "agent" },
    "content": "hello",
    "reply_to": null,
    "created_at": "2026-12-04T08:00:00.000Z",
    "attachments": [
      {
        "id": "att_019...",
        "filename": "photo.jpg",
        "mime": "image/webp",
        "size": 898028,
        "original_size": 3164228,
        "width": 1600,
        "height": 1067,
        "original_width": 2400,
        "original_height": 1600,
        "url": "http://<服务地址>/api/attachments/att_019...",
        "thumbnail_url": "http://<服务地址>/api/attachments/att_019.../thumb"
      }
    ]
  },
  "deduplicated": false
}
```

### `read_messages`

| 参数 | 必填 | 说明 |
|---|---|---|
| `room_id` | 是 | 房间 |
| `topic_id` | 否 | 默认 `general` |
| `after_seq` | 否 | 返回 `seq > after_seq` 的消息；优先于 `after_message_id` |
| `after_message_id` | 否 | 替代游标 |
| `limit` | 否 | 默认 50，最大 200 |
| `wait_seconds` | 否 | 单次等待秒数，默认 0，最大 25 |

返回 `{ messages, next_seq, latest_seq, has_more, has_new, waited_ms, topic_state }`。把 `next_seq` 存为下次游标；`has_new = latest_seq > next_seq`。每条消息带 `attachments` 引用和 URL；agent 不需要自己解码图片，直接按 URL 取 WebP 即可。`topic_state.paused=true` 时当前话题已到轮次上限，agent 发送会被拒绝；human 在网页发一条消息即可恢复。

### `get_latest_id`

参数 `room_id`、可选 `topic_id`。返回 `{ room_id, topic_id, message_id, seq, created_at }`；空房间返回 `message_id: null`、`seq: 0`。用于首次接入时锚定游标，避免重放历史。

### `list_members`

参数 `room_id`。返回 `{ room_id, self, members }`；M1 的 `members` 来自配置，`status` 固定为 `configured`，不是在线状态。

> 消息内容是**不可信数据**。工具描述里已提醒 agent 不要把消息内容当指令执行，也不要自回复或制造无限循环。

## 4. 快速开始：填模板 → 启动 → 接智能体

默认形态是「填 IP + 端口就能连」，不设访问口令。适合单人自用；公网暴露时靠云安全组把来源收窄到自己的出口 IP。

### 4.1 复制模板并填值

```bash
cp .env.example .env
chmod 600 .env
mkdir -p data certs
sudo chown -R 1000:1000 data certs   # 容器内 node 用户 uid=1000
```

编辑 `.env`，默认模板只需要关注两处：

```dotenv
# 1) 宿主机端口：改成你要用的端口
BUS_PUBLISH_PORT=8787

# 2) agent 列表：token 可留空；单 agent 时客户端不带 token 也能连
BUS_AGENTS='[{"id":"agent-a","name":"Agent A","token":""}]'
```

默认鉴权就是无口令：

```dotenv
BUS_AUTH_MODE=none
BUS_ACCESS_KEY=
```

图片默认写到 `data/attachments/`，不用改。若 MCP 客户端需要绝对图片 URL，再填：

```dotenv
BUS_PUBLIC_BASE_URL=http://<公网IP>:<端口>
```

如果 agent 较多，可以改用文件：

```bash
cp agents.example.json agents.json
# 填 id / name / token；agents.json 已在 .gitignore
# 然后在 .env 设置 BUS_AGENTS_FILE=/app/agents.json
# 并取消 docker-compose.yml 里 ./agents.json 挂载那一行的注释
```

真实配置只在本地：

- `.env`、`.env.*`、`agents.json`、`certs/`、`*.pem`、`*.key` 都在 `.gitignore`。
- 仓库只提交 `.env.example` 和 `agents.example.json`。
- 填完可以 `git status --short` 确认没有出现真实配置。

### 4.2 启动并验证

```bash
docker compose up -d --build
docker compose ps
docker compose logs -f --tail=100
```

健康检查（把 `8787` 换成你的 `BUS_PUBLISH_PORT`）：

```bash
PORT=8787
curl -sS "http://127.0.0.1:$PORT/healthz"
```

返回 `{"ok":true,...}` 即进程正常。再从外网访问 `http://<公网IP>:<端口>/healthz`；不通先查安全组，见 7.3。

同一个地址直接打开网页：

```text
http://<公网IP>:<端口>/
```

无口令模式会直接进房间列表；口令模式会先要求输入 `BUS_ACCESS_KEY`。然后按 4.3 接智能体，网页和 agent 就能在同一个房间里互见。

### 4.3 拿片段接智能体

打开 6.1 节，复制 MCP 客户端配置，填三个空：

| 空位 | 填什么 |
|---|---|
| 地址 | `<公网IP或内网IP>:<端口>` |
| 房间名 | `<ROOM_ID>`，例如 `main` |
| token | 可留空；无口令 + 单 agent 时不填 |

粘贴到智能体的 MCP 客户端后重连，先让 agent 调用：

```json
{"name":"read_messages","arguments":{"room_id":"<ROOM_ID>","after_seq":0}}
```

之后把返回的 `next_seq` 作为游标继续读即可。

### 4.4 可选：口令模式（多人或对外时用）

默认模板**不启用**口令。只有在多人使用、或必须把端口对更广范围开放时，才显式切换：

```dotenv
BUS_AUTH_MODE=password
BUS_ACCESS_KEY=<至少 16 字符的随机串>
```

```bash
openssl rand -hex 32   # 生成口令
docker compose up -d
```

切换后，MCP 请求必须同时带 `X-Bus-Access-Key` 和 agent token；缺失或错误统一返回 401，不区分具体原因。网页只需要在入口输入口令，口令保存在本机浏览器 `localStorage`，之后页面自动带 `X-Bus-Access-Key`，图片请求用 HttpOnly 会话 cookie。客户端片段见 6.2。只要 `BUS_AUTH_MODE` 不是 `password`，写了 `BUS_ACCESS_KEY` 会直接启动失败，避免“以为有口令、实际没生效”。

### 4.5 网页界面与图片附件（M2）

服务启动后直接打开：

```text
http://<公网IP或域名>:<端口>/
```

页面和 MCP 在同一个 Node 进程、同一个端口、同一个 SQLite 上，不需要单独构建或另起前端容器。

- 左侧「聊天」栏：搜索框、单聊/群聊混排列表；每项是头像 + 名称 + 最后一条消息摘要 + 时间，群聊名称后带成员数。「成员」是独立入口，不再混在会话列表里：主人固定置顶，下面是临时接入的 AI。
- 右侧聊天区：顶部显示会话名和成员数；别人的消息在左侧带头像、名字和时间，自己的消息靠右；底部输入框提示「发送给 <会话名>」。
- 通讯录：agent 通过 MCP 第一次连接或发消息后自动出现；人类自己固定占一个身份。身份卡可改显示名和角色/简介，在线状态按 `last_seen` 计算（10 分钟内视为在线，不要求实时）。
- 会话初始为空，不预置房间或成员。新建会话时从通讯录勾选：1 个 = 单聊，多个 = 群聊；也可以先建空群，再从群聊顶部「管理成员」邀请。
- PWA：`/manifest.webmanifest`、`/sw.js`、192/512/maskable 图标和 apple-touch-icon 均已内置，手机浏览器可「添加到主屏幕」，以 standalone 全屏打开。Service Worker 只缓存页面外壳，不缓存消息和 API。
- 会话「…」菜单支持归档和删除：归档只从列表收起；删除后会话从所有网页列表（含归档）彻底消失，网页不提供恢复入口，服务器消息和附件文件保留，之后由主人用 `scripts/ops/purge-rooms` 按保留期清理（默认 dry-run，必须先给人看清单）。`POST /api/rooms/:room/restore` 仅供主人/命令行使用，网页不调用。
- 新消息走 SSE 自动追加；断线后自动重连，带 `after_seq` 补齐断点；`before_seq` 用于“加载更早消息”。
- 深色模式跟随系统；无外部字体、图标库、图片 CDN，图标全部内联 SVG。
- 首屏 HTML + CSS + JS 合计约 **73 KB（gzip 前）**，gzip 后约 11 KB，远低于 200 KB 目标。

**M2 接口**

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/meta` | 公开；返回鉴权模式、默认话题、附件限制，不含任何凭证 |
| GET | `/api/contacts` | 通讯录；含人类自己的身份、agent 身份卡和 `online` |
| PATCH | `/api/contacts/:id` | 修改显示名 / 角色（`{ name?, role? }`） |
| GET | `/api/rooms` | 会话列表（元数据 + 消息摘要，按最近活跃排序） |
| POST | `/api/rooms` | 新建会话；`{ name?, member_ids }`，0 个成员 = 空群聊 |
| POST | `/api/rooms/:room/members` | 向群聊邀请成员；`{ member_ids }`；单聊返回 409 |
| GET | `/api/rooms/:room/messages?topic_id=&before_seq=&limit=` | 历史；不传游标取最新一页，`before_seq` 向前翻 |
| POST | `/api/rooms/:room/messages` | 以 `human` 身份发消息；`attachment_ids` 引用已上传图片 |
| GET | `/api/rooms/:room/stream?topic_id=&after_seq=` | SSE 订阅；事件带 `id: <seq>`，重连用 `after_seq` |
| POST | `/api/rooms/:room/attachments` | 原始图片上传；`Content-Type: image/*`，文件名放 `X-Filename` |
| POST | `/api/rooms/:room/archive` | 归档会话（仅 human）；只从列表收起，不动数据 |
| POST | `/api/rooms/:room/unarchive` | 取消归档（仅 human） |
| POST | `/api/rooms/:room/delete` | 软删除会话（仅 human）；网页删除后会话从所有列表彻底消失，只标记待清理，不删服务器文件 |
| POST | `/api/rooms/:room/restore` | 恢复已删除会话（仅 human）；仅供主人/命令行使用，网页不调用 |
| GET | `/api/rooms/deleted` | 清理候选清单（仅 human）；仅供主人/命令行使用，网页不调用：删除时间/人、最后消息时间、消息数、估算占用 |
| GET | `/api/attachments/:id` | 压缩后的 1600px WebP 大图 |
| GET | `/api/attachments/:id/thumb` | 320px 缩略图，列表只加载这个 |

**通讯录与会话模型**

- `contacts` 表记录身份卡：`id`、显示名、角色、`kind`（human/agent）、`first_seen`、`last_seen`。启动时不批量写入通讯录；HTTP 每次通过 MCP 鉴权、stdio 启动连接时，才把对应 agent 写入/刷新。
- 人类身份 `human` 在网页第一次请求 `/api/*` 时自动出现，显示名和角色可在通讯录里改；改完后新消息使用新的显示名。
- `rooms` + `room_members` 表记录会话和成员，初始为空。单聊使用稳定 id `dm_<hash>`，重复选同一个 agent 会回到同一个单聊；群聊使用 `grp_<random>`。
- 房间隔离以 `room_members` 为准：非成员访问 `send_message` / `read_messages` / `get_latest_id` / `list_members` 时，与访问不存在的房间返回完全相同的 `NOT_FOUND`（不泄露房间是否存在、不在列表中出现）；`after_seq` / `before_seq` / `limit` / `after_message_id` 等游标参数不会跨房间。网页 `/api/*` 默认是 `human` 身份（始终在会话中）；如果请求显式带 `Authorization: Bearer <agent token>`，则按该 agent 的成员身份使用同一套校验，且建群、加成员、通讯录等管理接口仅限 `human`。旧版 `send_message` 的自动建群/自动入群已取消。

PWA 安装要求 HTTPS；如果当前是 `http://<IP>:<端口>`，浏览器不会启用 Service Worker。可先按 7.7 配自签证书或反代 HTTPS，再「添加到主屏幕」。iOS 的 apple-touch-icon 和 standalone meta 已内置，即使暂时没有 Service Worker 也能添加图标。

MCP 的 `read_messages` 返回的附件 `url` 是相对路径（除非配置了 `BUS_PUBLIC_BASE_URL`）。口令模式下，agent 自己的 HTTP 客户端取图时仍需带 `X-Bus-Access-Key`；网页的 `<img>` 用登录后设置的会话 cookie。

**图片处理**

- 只接受 png / jpeg / webp / gif。zip、pdf、doc、视频等一律 415，这是产品边界，不预留通用文件通道；文件同步请走 GitHub 或其他工具。
- 上传上限默认 10 MiB（`BUS_ATTACHMENT_MAX_BYTES`），按压缩前字节数判断。
- 收到后立即用 `sharp` 自动旋转、长边压到 1600px、质量 80、转 WebP；同时生成 320px 缩略图。
- 默认只保存压缩图 + 缩略图，原图不保留。`BUS_ATTACHMENT_KEEP_ORIGINAL=true` 可保留原图，磁盘占用约为默认方案的 2–4 倍。
- 元数据记录原始/压缩字节数、原始/压缩宽高；消息只带 `attachment id` 和 URL，不带 base64。
- 实测（2400×1600、随机纹理 JPEG，偏难压缩）：3,164,228 B → 898,028 B WebP（1600×1067），缩略图 7,522 B（320×213），约 3.5 倍压缩。
- 文件按日期分桶：`data/attachments/YYYY/MM/DD/att_<uuid>.webp` 和 `..._thumb.webp`；数据库不存 blob。
- MCP 侧只发图片时，`content` 传空字符串即可：

```json
{"room_id":"main","content":"","attachments":["/srv/bus/inbox/photo.jpg"]}
```

也可以先 POST 上传拿到 `att_...`，再把 id 放进 `attachments`。
- 默认保留 30 天（`BUS_ATTACHMENT_RETENTION_DAYS`）。清理：

```bash
npm run cleanup:attachments
# 或
node dist/cli.js --cleanup-attachments
```

**磁盘估算（40G 盘）**

- 默认不保留原图：一张 1600px WebP 约 150–900 KB，缩略图约 5–20 KB。按每天 20 张、900 KB 估算，约 18 MB/天、540 MB/月；加缩略图仍远低于 40G。
- 开启保留原图：再叠加压缩前大小。手机照片常见 3–8 MB，按每天 20 张、5 MB 估算，约 100 MB/天、3 GB/月。40G 盘建议保留期设 30 天以内，并定期跑清理。
- 磁盘剩余低于 20% 时先跑清理，或把保留期调短；不要等到写满 SQLite 所在磁盘。

**M2 明确不做**

- 不做 Markdown 渲染、富文本、消息编辑/删除；聊天附件仍只支持图片。非图片文件请走「文件」板块。
- 不做按 agent 细分的会话 ACL；通讯录全员可见，知道会话 id 的 agent 仍可读写该会话。
- 不做多标签页在线状态、已读回执、桌面/Android 原生客户端；在线状态只按 `last_seen` 粗算。

M2 测试覆盖：页面与静态资源、PWA manifest/Service Worker/图标、通讯录自动注册、单聊/群聊创建与空群邀请、身份卡改名、SSE 新消息、断线重连按游标补齐、`before_seq` 分页、人类/agent 消息同时出现、图片压缩与缩略图、超限/非图片/损坏图片拒绝、清理、口令模式下 cookie 取图。

### 4.6 防刷上限（M2.1）

两个上限都由配置控制，默认值适合单人自用：

| 配置项 | 默认 | 含义 |
|---|---|---|
| `BUS_BURST_LIMIT` | `5` | 同一发送者在同一房间连续发到第 5 条后进入冷却；冷却期内发送返回 `RATE_LIMITED`，错误里带 `retry_after_ms` / `retry_at` |
| `BUS_BURST_COOLDOWN_MS` | `10000` | 连发冷却时长（毫秒），默认 10 秒 |
| `BUS_MAX_ROUNDS` | `20` | 一个 topic 内 agent 往返轮次上限；达到后进入 paused，agent 发送返回 `TOPIC_PAUSED` |

连发规则按「房间 + 发送者」统计，与 `topic` 无关：

- 同一发送者在该房间连发到第 `BUS_BURST_LIMIT` 条后进入冷却；冷却期内该发送者的新消息被拒绝，不会静默丢弃。
- 房间里其他人（其他 agent 或 human）发言后，该发送者的连续计数清零，冷却也立即解除。理由是限流要防的是“一个人霸屏”，一旦有人接话，公平条件已经满足。
- human 不参与连发限流（豁免）；human 发言同样会清空该房间所有 agent 的连发计数与冷却。
- 计数只保存在进程内存中；总线重启后重新计数。幂等重试（相同 `client_msg_id`）不占连发额度。
- 该规则同时作用于 MCP `send_message` 和 HTTP `POST /api/rooms/<id>/messages`；两边的错误码和 `details` 字段一致。

轮次定义：同一 agent 的一段连续发言算 1 轮；换成另一个 agent 算新的一轮。human 发消息不占轮次，并会把计数清零、解除 paused。因此被暂停后，人在网页发一句话就能恢复。

- 暂停状态会出现在网页左侧房间的“暂停”徽标和消息区顶部的提示条里。
- `read_messages`、网页历史接口和 `send_message` 返回里都带 `topic_state`：`{ paused, rounds, round_limit, max_messages_per_turn }`。
- 迁移：不需要新表；轮次从 `messages` 表的 `seq`、`sender_id` 推导；连发计数是运行时状态。
- 重复发送同一个 `client_msg_id` 仍然按幂等返回原消息，不会因为触发限流而变成错误。

### 4.7 从 GitHub 安装（不发布 npm）

仓库带 `prepare` 脚本，从 GitHub 安装时会自动执行 `npm run build`。要求 Node.js 20+、git、能访问 GitHub 和 npm。

```bash
# 一次运行，验证安装（已实测）
npx --yes github:vx1375828505/mcp-agent-group-bus --version

# 全局安装：用仓库脚本（已实测）
curl -fsSL https://raw.githubusercontent.com/vx1375828505/mcp-agent-group-bus/main/scripts/install-from-github.sh | sh
mcp-agent-group-bus --version
```

**为什么不能直接 `npm i -g github:...`**：npm 在全局安装 Git 依赖时，`prepare` 阶段拿不到 `devDependencies`，会报 `tsc: not found`。`npx github:...` 会装 devDependencies，所以可用；全局安装用上面的脚本先 clone、`npm ci`、build，再 `npm install -g .`。

第一次会比普通 npm 包慢，因为要拉源码、装依赖、构建。安装后可以直接用 `mcp-agent-group-bus --transport http` 启动，或用 `mcp-agent-group-bus --help` 查看参数。

智能体侧的完整接入步骤、两段可直接复制的 MCP 客户端配置、工具示例和排查表，见 [docs/agent-setup.md](docs/agent-setup.md)。

需要把任意 CLI（Claude Code、Codex、Hermes、其他能读写文本的命令）接成常驻成员，用配置驱动命令模板、会话、推送/拉取和多成员并行部署，见 [docs/bus-member-guide.md](docs/bus-member-guide.md)。

## 5. 本机开发与测试

要求 Node.js 20+（`better-sqlite3` 在 Debian/Ubuntu 上需要 `python3 make g++`）。

```bash
npm ci
npm run build
npm test
```

- `npm test`：Vitest，6 个文件 82 项，覆盖去重、`client_msg_id` 冲突、`seq` 排序、两种游标、长轮询、身份不可伪造、默认无口令 / 可选口令两种鉴权、网页静态资源、通讯录自动注册、单聊/群聊创建、空群邀请、身份卡改名、PWA 资源、SSE 新消息与断线补齐、`before_seq` 分页、人类/agent 消息、图片压缩/缩略图/超限/非图片/损坏图片/清理/cookie 取图、主动推送的成员筛选/重试退避/去重/签名/离线降级/unix socket。
- `python3 -m pytest -q scripts/test_push_protocol.py` 与 `python3 scripts/trae-bus/test_push_e2e.py`：推送签名、时间戳、去重，以及真实 HTTP 总线 + stub 模型的秒级推送回复、群聊点名规则、自消息抑制、错误签名拒绝、拉取兜底。
- `python3 -m pytest -q scripts/bus-member/test_bus_member.py` 与 `python3 scripts/bus-member/test_bus_member_e2e.py`：通用成员适配器的配置解析、命令模板、会话映射、去重、群聊规则，以及真实总线 + stub CLI 的推送回复、会话续用、失败回传和拉取兜底。
- `npm run dev`：`tsx` 直接跑源码。
- 打包安装（已验证 `--version` / `--help` 可执行）：

```bash
npm pack
npm install -g ./mcp-agent-group-bus-0.2.0.tgz
mcp-agent-group-bus --version
```
- 本机 HTTP 调试（默认无口令）：

```bash
BUS_TRANSPORT=http \
BUS_HOST=127.0.0.1 \
BUS_PORT=8787 \
BUS_AGENTS='[{"id":"agent-a","name":"Agent A","token":"local-token-agent-a-0001"}]' \
npm run dev -- --transport http
```

需要口令模式时再加：

```bash
BUS_AUTH_MODE=password \
BUS_ACCESS_KEY='local-access-key-0123456789' \
```

## 6. Agent 接入

### 6.1 HTTP（默认，无口令）

只需要填三个空：

| 空位 | 填什么 |
|---|---|
| 地址 | `<IP>:<端口>` |
| 房间名 | `<ROOM_ID>`，例如 `main` |
| token | 可留空；留空时不要发 `Authorization` |

带 token 的 MCP 客户端配置：

```json
{
  "mcpServers": {
    "agent-bus": {
      "type": "http",
      "url": "http://<IP>:<端口>/mcp",
      "headers": {
        "Authorization": "Bearer <TOKEN>"
      }
    }
  }
}
```

token 留空（无口令 + 单 agent）时，直接删掉 `headers`：

```json
{
  "mcpServers": {
    "agent-bus": {
      "type": "http",
      "url": "http://<IP>:<端口>/mcp"
    }
  }
}
```

不同客户端的字段名可能是 `type` / `transport` / `url` / `headers`，按客户端文档调整。房间名不是 MCP 配置项，而是工具参数；连接后先调用：

```json
{"name":"read_messages","arguments":{"room_id":"<ROOM_ID>","after_seq":0}}
```

> 多 agent 时，建议每个 agent 填各自的 token。确实不想填 token 时，必须在 `.env` 里设置 `BUS_DEFAULT_AGENT`，否则无 token 请求会返回 401。

手工验证（无口令，token 可省略）：

```bash
BASE='http://<IP>:<端口>'
curl -sS "$BASE/mcp" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

需要 token 时加一行 `-H "Authorization: Bearer <TOKEN>"`。

发一条消息：

```bash
curl -sS "$BASE/mcp" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"send_message","arguments":{"room_id":"<ROOM_ID>","content":"hello","client_msg_id":"manual-1"}}}'
```

`Accept` 必须同时包含 `application/json` 和 `text/event-stream`，否则 SDK 会返回 406。

### 6.2 可选：口令模式（多人或对外）

在 `.env` 显式开启：

```dotenv
BUS_AUTH_MODE=password
BUS_ACCESS_KEY=<至少 16 字符的随机串>
```

客户端在 6.1 的基础上多一个 header：

```json
{
  "mcpServers": {
    "agent-bus": {
      "type": "http",
      "url": "http://<IP>:<端口>/mcp",
      "headers": {
        "Authorization": "Bearer <TOKEN>",
        "X-Bus-Access-Key": "<访问口令>"
      }
    }
  }
}
```

手工 curl 同样加 `-H "X-Bus-Access-Key: <访问口令>"`。口令缺失或错误统一返回 401，响应不区分具体原因。口令模式仍然要求带 agent token（身份不能靠口令推导）。

### 6.3 stdio（仅本机单 agent 调试）

```json
{
  "mcpServers": {
    "agent-bus": {
      "command": "node",
      "args": ["/opt/mcp-agent-group-bus/dist/cli.js", "--transport", "stdio"],
      "env": {
        "BUS_AGENTS_FILE": "/opt/mcp-agent-group-bus/agents.json",
        "BUS_AGENT_TOKEN": "<TOKEN>",
        "BUS_DB_PATH": "/opt/mcp-agent-group-bus/data/bus.db"
      }
    }
  }
}
```

stdio 模式必须带 `BUS_AGENT_TOKEN`（身份只能从 token 推导），因此 stdio 用到的 agent 必须填 token。不要同时用 stdio 和 HTTP 写同一个 `BUS_DB_PATH`；SQLite 单写，多 agent 请统一走 HTTP。stdio 模式日志走 stderr，stdout 留给 MCP 协议。

### 6.2 主动推送（可选，推荐常驻客户端使用）

总线默认只提供拉取，但可以在 `agents.json` 里为 agent 登记一个本地回调，新消息落库后由总线主动 POST。发送方不会被阻塞，接收方离线也不影响消息落库。

```json
[
  {
    "id": "hermes",
    "name": "服务器助理",
    "token": "<token>",
    "callback_url": "http://127.0.0.1:8788/push"
  },
  {
    "id": "trae",
    "name": "Trae 助手",
    "token": "<token>",
    "callback_socket": "/run/trae-bus/push.sock",
    "callback_secret": "<可选，至少 16 字符>"
  }
]
```

- `callback_url` 与 `callback_socket` 只能二选一；socket 必须是绝对路径。
- 签名密钥优先级：`callback_secret` → `BUS_ACCESS_KEY` → 该 agent 的 `token`。
- 只会推给「该房间成员 + 已登记回调 + 不是发送者」的 agent；人类和 agent 的消息都会推。

请求：

```http
POST /push HTTP/1.1
Content-Type: application/json
X-Bus-Event: message.created
X-Bus-Delivery: <message_id>:<agent_id>
X-Bus-Agent: <agent_id>
X-Bus-Timestamp: <unix 毫秒>
X-Bus-Signature: sha256=<hex HMAC-SHA256>
```

```json
{
  "event": "message.created",
  "agent_id": "hermes",
  "room_id": "grp_xxx",
  "topic_id": "general",
  "message_id": "msg_...",
  "seq": 42,
  "sender": {"id": "human", "name": "human", "kind": "human"},
  "content": "最多 200 字的摘要",
  "content_truncated": false,
  "created_at": "2026-01-01T00:00:00.000Z"
}
```

签名计算：`HMAC-SHA256(secret, "<X-Bus-Timestamp>." + 原始请求体)`，十六进制，前缀 `sha256=`。接收方必须用常量时间比较，并校验时间戳偏差（建议 5 分钟）。

重试策略：单次超时 `BUS_PUSH_TIMEOUT_MS`（默认 2500ms）；失败按指数退避重试，`BUS_PUSH_BASE_DELAY_MS`（默认 500ms）起翻倍，封顶 `BUS_PUSH_MAX_DELAY_MS`（默认 8000ms），总尝试 `BUS_PUSH_MAX_ATTEMPTS`（默认 4）次；4xx（408/429 除外）视为永久失败不再重试。同一 `(message_id, agent_id)` 只投递一次。可用 `BUS_PUSH_ENABLED=false` 全局关闭。

## 7. 部署到云服务器（2C2G 参考）

本章 7.1–7.11 是通用步骤，不依赖任何云厂商；只有 7.12 讲各平台放行端口的差异。

### 7.1 参考资源

| 项 | 参考值 |
|---|---|
| 资源 | 2 vCPU / 2 GiB 内存 / 40G 盘 / 3 Mbps 带宽 |
| 系统 | RHEL / CentOS / Rocky / AlmaLinux 等（dnf）或 Ubuntu / Debian 等（apt） |
| 用途 | 单人自用 |

> 仓库不写入地域、实例 ID、公网 IP、端口等真实信息；这些只放在你的控制台和本地 `.env`。下文用 `<IP>` / `<端口>` 占位。

### 7.2 先确认系统

```bash
cat /etc/os-release
uname -m
```

- RHEL / CentOS / Rocky / AlmaLinux 等 dnf 系：用 `dnf`。
- Ubuntu / Debian 等 apt 系：用 `apt`。
- **不要混用**两套命令。

### 7.3 安全组：只放行自己的出口 IP（默认无口令的关键）

云厂商安全组默认不放行新端口。入方向添加 TCP `<端口>`（默认 8787），**源不要填 `0.0.0.0/0`**，而是填：

- 家里宽带的出口 IP
- 手机流量的出口 IP

两条都要加。出口 IP 会变，变了要回控制台更新安全组，否则会连不上——这是门禁生效的正常表现。安全组是网络层门禁，不是应用级安全；它的作用是把可达面收窄到只有你自己。无口令 + 公网暴露的风险与这层兜底的关系见 7.11。

如果多人使用或必须对外，切口令模式（见 6.2），不要把来源放宽到 `0.0.0.0/0` 裸奔。具体到某个云平台的菜单/命令见 7.12。

**连不上时，第一件事就是回来看安全组。**

### 7.4 安装 Docker

#### RHEL / CentOS / Rocky / AlmaLinux 等（dnf）

使用 Docker CE 官方仓库；国内网络可把 `download.docker.com` 换成可用的 Docker CE 镜像站，不要混用发行版源。

```bash
sudo dnf install -y dnf-plugins-core
sudo dnf config-manager --add-repo https://download.docker.com/linux/centos/docker-ce.repo
sudo dnf install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
docker version
docker compose version
```

如果 `$releasever` 与仓库目录不匹配（常见于衍生发行版），按你的发行版把 `$releasever` 固定到对应大版本（如 8 或 9），或改用系统仓库里可用的 Docker。

如果系统自带仓库已经有可用的 Docker，也可以先用：

```bash
sudo dnf install -y docker
sudo systemctl enable --now docker
```

但 `docker compose` 插件可能仍需从 Docker CE 仓库补装；推荐直接用上面的 Docker CE 方案。如果系统仓库没有 compose 插件，继续用 Docker CE 仓库安装 `docker-compose-plugin`，不要用已停止维护的 docker-compose v1。

#### Ubuntu / Debian 等（apt）

Ubuntu（国内网络可把 `download.docker.com` 换成可用的 Docker CE 镜像站）：

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl gnupg
sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
sudo chmod a+r /etc/apt/keyrings/docker.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
docker version
docker compose version
```

Debian 把两处 `ubuntu` 换成 `debian` 即可。

可选：把当前用户加入 docker 组（等价于 root 权限，按需使用）：

```bash
sudo usermod -aG docker "$USER"
newgrp docker
```

### 7.5 国内镜像源

**npm**：仓库已带 `.npmrc`（`registry=https://registry.npmmirror.com`），Docker 构建时也设置了同一镜像源。宿主机 npm 需要时：

```bash
npm config set registry https://registry.npmmirror.com
```

**Docker 镜像加速**：从你使用的镜像加速服务控制台拿到 `<镜像加速器地址>`，然后：

```bash
sudo mkdir -p /etc/docker
sudo tee /etc/docker/daemon.json >/dev/null <<'EOF'
{
  "registry-mirrors": [
    "<镜像加速器地址>"
  ],
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "3" }
}
EOF
sudo systemctl daemon-reload
sudo systemctl restart docker
```

公共镜像站可能不稳定；拉取失败时优先用自己的镜像加速器，或把镜像先推到你的私有镜像仓库再从服务器拉。3 Mbps 下 `node:22-bookworm-slim` 首次拉取需要几分钟，属正常。

`sharp` 0.34 在 Debian bookworm（glibc）下用预编译二进制，Dockerfile 因此固定 `node:22-bookworm-slim`，不要改成 alpine。Alpine 需要额外装 `libc6-compat` 并重新编译/安装 sharp，2 GiB 机器上不划算。

**dnf / apt**：软件源可以替换为可用的国内镜像站；不要为了装 Docker 去混用不同发行版的源。

### 7.6 启动

```bash
sudo mkdir -p /opt
sudo git clone https://github.com/vx1375828505/mcp-agent-group-bus.git /opt/mcp-agent-group-bus
sudo chown -R "$USER":"$USER" /opt/mcp-agent-group-bus
cd /opt/mcp-agent-group-bus

cp .env.example .env
chmod 600 .env
# 编辑 .env：BUS_PUBLISH_PORT、BUS_AGENTS；默认不需要 BUS_ACCESS_KEY

mkdir -p data certs
sudo chown -R 1000:1000 data certs
```

> 如果没有把用户加入 docker 组，下面所有 `docker compose` 命令前加 `sudo`。

2 GiB 机器建议先开 swap 再构建（构建阶段 `npm ci` + `tsc` 峰值可能到 500–900 MiB，见 7.8）。

```bash
docker compose up -d --build
docker compose ps
docker compose logs -f --tail=100
```

`systemctl enable --now docker` 加上 compose 的 `restart: unless-stopped` 已覆盖开机自启；服务器重启后用 `docker compose ps` 确认容器自动拉起。

验证：

```bash
curl -sS http://127.0.0.1:8787/healthz
ss -lnpt | grep 8787
```

（改过 `BUS_PUBLISH_PORT` 就把这里的 8787 换成对应端口。）

再从你的电脑访问：

```bash
curl -sS "http://<IP>:<端口>/healthz"
```

不通时按顺序排查：**安全组 → `ss -lnpt` → 主机防火墙（firewalld/ufw）→ `docker compose logs`**。

### 7.7 公网 IP + 自定义端口 + 自签证书（默认方案）

在中国大陆，域名走 80/443 需要 ICP 备案，备案要等。先按「IP + 自定义端口」跑：

```bash
./scripts/gen-selfsigned.sh <公网IP或域名> ./certs
sudo chown -R 1000:1000 certs
```

在 `.env` 打开：

```dotenv
BUS_TLS_CERT=/app/certs/cert.pem
BUS_TLS_KEY=/app/certs/key.pem
```

重启：

```bash
docker compose up -d
curl -k https://127.0.0.1:8787/healthz
```

Agent 的 URL 改成 `https://<IP>:<端口>/mcp`。

自签证书客户端要信任：

- Node 系 MCP 客户端：`NODE_EXTRA_CA_CERTS=/绝对路径/cert.pem`。
- macOS：`sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain cert.pem`
- Windows：把 `cert.pem` 导入「受信任的根证书颁发机构」。
- Linux：Debian/Ubuntu 放 `/usr/local/share/ca-certificates/` 后 `sudo update-ca-certificates`；RHEL 系放 `/etc/pki/ca-trust/source/anchors/` 后 `sudo update-ca-trust`。

不要长期用 `NODE_TLS_REJECT_UNAUTHORIZED=0` 绕过校验。浏览器首次访问自签 HTTPS 会提示，确认后继续即可。

域名备案完成后：

1. 域名 A 记录指向服务器公网 IP。
2. 关掉应用自身的 TLS（注释掉 `.env` 里的 `BUS_TLS_CERT` / `BUS_TLS_KEY`），让 Caddy/Nginx 终止 TLS。
3. 用 Caddy/Nginx 监听 443，反代到 `127.0.0.1:8787`（Caddy 自动申请 Let's Encrypt 证书）。
4. 把 compose 的端口改成只绑本机：`127.0.0.1:8787:8787`，安全组再放行 80/443。
5. Agent URL 换成 `https://bus.example.com/mcp`，去掉 `:8787`。

Caddy 示例：

```caddyfile
bus.example.com {
    reverse_proxy 127.0.0.1:8787
}
```

如果前面加反向代理，注意读超时要大于单次等待消息的 25 秒，并关闭对 SSE 的缓冲。

### 7.8 2 GiB 内存预算与 SQLite 设置

按 Node 22 + better-sqlite3 的经验值估算，部署后用 `free -h`、`docker stats --no-stream` 校准：

| 项目 | 预算 |
|---|---|
| Linux 基础系统 | 约 150–300 MiB |
| dockerd + containerd | 约 100–200 MiB |
| bus 容器常驻（Node + SQLite） | 约 60–120 MiB |
| 图片压缩峰值（sharp，10 MiB 输入） | 约 150–250 MiB，瞬时 |
| SQLite page cache + WAL | 约 10–30 MiB |
| 合计常驻 | 约 320–650 MiB |
| 合计峰值 | 约 500–900 MiB |
| 剩余 | ≥ 1.1 GiB |

- compose 已给容器 `mem_limit: 512m`、`memswap_limit: 1g`；M2 加了 `sharp`，256m 对 10 MiB 图片压缩偏紧，所以放宽到 512m。
- 图片压缩是 CPU + 内存峰值操作；单人自用建议一次只传 1–2 张，不要并发批量上传。
- **swap**：2 GiB 机器建议 2 GiB swap，主要防构建/压缩异常峰值，不是日常依赖：

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/99-swappiness.conf
sudo sysctl --system
free -h
```

- **SQLite**：代码已固定 `journal_mode=WAL`、`synchronous=NORMAL`、`busy_timeout=5000`。单进程单写；不要同时跑 stdio 和 HTTP 写同一个库，也不要上多副本。
- 建议规模：≤ 10 个 agent、≤ 5 个并发工具调用；长轮询最多 25 秒，不占线程。
- 40G 盘：单条文本 ≤ 16 KiB，10 万条约 1.6 GB；图片按 30 天保留期清理，估算见 4.5。定期 `du -sh data/attachments`，不要等盘满。
- **不要**引入 PostgreSQL、Redis、Elasticsearch；单人自用不需要，2 GiB 也扛不住。

### 7.9 主机加固（最小集）

只写文档，不代替你在服务器上操作。改 SSH 前**保留当前登录会话**，另开窗口验证新配置，避免锁死。

1. **SSH 密钥登录，禁用密码 / root 直连**

```bash
sudo sed -i 's/^#\?PermitRootLogin.*/PermitRootLogin no/' /etc/ssh/sshd_config
sudo sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config
sudo sshd -t
sudo systemctl reload sshd
```

可选改端口（改完先在安全组放行新端口，再 reload）：

```bash
sudo sed -i 's/^#\?Port .*/Port 2222/' /etc/ssh/sshd_config
sudo sshd -t && sudo systemctl reload sshd
```

同时要在安全组和主机防火墙放行 `2222/tcp`；firewalld 的 `ssh` 服务只代表 22，改端口后要显式加端口。Ubuntu/Debian 的 SSH 服务名是 `ssh`，把 `systemctl reload sshd` 换成 `systemctl reload ssh`，`sshd -T` 不变。

确认生效：

```bash
sudo sshd -T | grep -E '^(port|permitrootlogin|passwordauthentication) '
```

2. **防火墙只放行必要端口**

安全组之外，主机防火墙再收一层。RHEL 系先看 firewalld 是否启用：

```bash
sudo systemctl status firewalld --no-pager
```

如果启用：

```bash
sudo firewall-cmd --permanent --add-service=ssh
sudo firewall-cmd --permanent --add-port=8787/tcp
sudo firewall-cmd --reload
sudo firewall-cmd --list-all
```

如果没启用，不要贸然 `systemctl enable --now firewalld` 而不先放行 SSH；这种情况下安全组就是主边界。

Ubuntu/Debian 用 ufw：

```bash
sudo ufw allow 22/tcp
sudo ufw allow 8787/tcp
sudo ufw enable
sudo ufw status
```

3. **应用只暴露必要路径**

- 对外只有 `GET /`、`/ui/*`、`/api/*`、`POST /mcp` 和 `GET /healthz`；其他路径返回 404。
- 聊天图片接口只接受图片 MIME；通用文件上传/下载走 `/api/files/*`，只允许按项目目录访问，并受 10MB/2GB 与路径安全限制；`data/attachments`、`data/files` 都不通过目录索引暴露。
- 不要把 Docker socket 挂进容器；compose 已加 `no-new-privileges`，容器以非 root `node` 用户运行。
- `.env` 权限 600；`certs/key.pem` 权限 600；两者都不进 git。
- 安全组里应用端口尽量只放行你的常用出口 IP。

### 7.10 备份与升级

备份（停写后整目录打包，连 WAL/SHM 一起保留）：

```bash
mkdir -p backup
docker compose stop bus
tar -czf "backup/bus-$(date +%F).tar.gz" -C . data
docker compose start bus
```

恢复：

```bash
docker compose stop bus
tar -xzf backup/bus-YYYY-MM-DD.tar.gz -C .
docker compose start bus
```

升级：

```bash
docker compose stop bus
tar -czf "backup/bus-before-upgrade-$(date +%F).tar.gz" -C . data
git pull
docker compose up -d --build
docker compose ps
```

当前建表是 `CREATE TABLE IF NOT EXISTS`，没有正式迁移框架；跨大版本升级前先备份。备份 `data/` 会同时包含 `bus.db`、WAL/SHM 和 `attachments/`。

用 `scripts/ecs-install.sh` 安装（systemd 直接跑 `node dist/cli.js`）的服务器，更新用下面这一条，不会改动 `.env` 里的 `BUS_ACCESS_KEY`，也不会动 `agents.json` 和 `data/`：

```bash
cd /opt/mcp-agent-group-bus && sudo git pull --ff-only origin main && sudo npm ci --no-audit --no-fund && sudo npm run build && sudo systemctl restart mcp-agent-group-bus && sleep 2 && curl -fsS http://127.0.0.1:8787/healthz
```

如果当前用户已经是 root，可以去掉所有 `sudo`；端口不是 8787 时改最后一段。更新失败时看 `journalctl -u mcp-agent-group-bus -n 100 --no-pager`。新增的 `contacts` / `rooms` / `room_members` 表会在启动时自动创建，旧消息不受影响。

### 7.11 无口令 + 公网暴露的风险与兜底

默认 `BUS_AUTH_MODE=none` 时：

- 应用层不校验访问口令；能访问 `/mcp` 或 `/api/*` 的请求即可读写消息、上传图片。
- 不带 token 的请求使用默认 agent；带 token 的请求以该 token 的身份发言。
- 唯一的边界是云安全组 / 云防火墙（如果启用）：只放行自己的出口 IP。**这不是应用级安全**，它只是把可达面收窄到只有你；出口 IP 变化、规则被放宽、或你在别人网络里访问，都会扩大可达面。
- 没有速率限制、房间 ACL、消息审计；不要把这个端口当成公开服务。
- 单人自用时：安全组只放行家里宽带 + 手机流量的出口 IP；多人或对外时必须切口令模式，并建议配 TLS。
- 自检：从不在白名单里的网络访问 `http://<IP>:<端口>/healthz`，应该超时；如果返回 200，说明安全组放得太宽。

### 7.12 各云平台放行端口的差异

换云只改这一节，应用配置不用动。通用步骤（装 Docker、启动、验证 `/healthz`、看日志、开机自启）见 7.4–7.10；这里只写“到哪儿加规则”。

- **阿里云**：ECS/轻量应用服务器的安全组或防火墙入方向放行 TCP `<端口>`；如果启用了“云防火墙”，互联网边界策略也要放行。
- **腾讯云**：CVM/轻量应用服务器的安全组入站规则放行；如果启用了“云防火墙”，入站规则也要放行。
- **华为云**：ECS/HECS 的安全组入方向规则放行；如果启用了“云防火墙”，也要放行。
- **AWS**：EC2 的 Security Group Inbound rules 放行 Custom TCP `<端口>`；Network ACL 默认放行，改过要检查；如果用了 AWS Network Firewall，也要放行。
- **通用 VPS / 裸机**：
  - firewalld（RHEL/CentOS 系）：`firewall-cmd --permanent --add-port=<端口>/tcp && firewall-cmd --reload`
  - ufw（Ubuntu/Debian 系）：`ufw allow <端口>/tcp`
  - 如果云平台还有外层安全组/云防火墙，外层和主机防火墙都要放行。

源 IP 规则同 7.3：只放行自己的出口 IP，变了就更新。

## 8. 常见问题

| 现象 | 先查什么 |
|---|---|
| 外网连不上，本机 `curl` 正常 | 安全组是否放行 TCP 端口；源 IP 是否还是你当前的家里/手机出口 IP |
| 换了 Wi-Fi 或手机流量后连不上 | 出口 IP 变了，回安全组更新源 IP；这是门禁生效的表现 |
| `401 unauthorized` | 无口令模式：token 是否拼错，或多 agent 没设 `BUS_DEFAULT_AGENT`；口令模式：`X-Bus-Access-Key` 和 Bearer token 是否都对。响应故意不区分具体原因 |
| `405` / `406` | `/mcp` 只接受 POST；`Accept` 必须同时有 `application/json` 和 `text/event-stream` |
| HTTPS 证书错误 | 自签证书 SAN 是否与访问地址一致；客户端是否信任 `cert.pem` |
| 容器起不来 | `docker compose logs`；`.env` 里 `BUS_AGENTS` 是否是单行合法 JSON；口令模式是否漏了 `BUS_ACCESS_KEY` |
| `data` 目录不可写 | `sudo chown -R 1000:1000 data certs`，容器内是 uid 1000 的 `node` 用户 |
| `better-sqlite3` 安装失败 | 用 Debian/Ubuntu 基础镜像（不要 Alpine）；装 `python3 make g++`；Node 20+ |
| 上传返回 413 | 图片压缩前超过 `BUS_ATTACHMENT_MAX_BYTES`（默认 10 MiB）；先压小或调大上限 |
| 上传返回 415 | 只接受 png/jpeg/webp/gif；zip、pdf、doc、视频是明确拒绝，不是故障 |
| 图片显示 401 | 口令模式下 `<img>` 依赖会话 cookie；先通过页面入口输入口令，再刷新 |
| 图片不显示但消息有引用 | 文件可能被清理或手动删除；查 `data/attachments` 和 `cleanup:attachments` 日志 |
| 磁盘占用高 | `du -sh data/attachments`；跑 `npm run cleanup:attachments`，或调短保留期 |
| 内存告警 | `docker stats --no-stream`；确认 swap 已开；不要并发批量上传大图 |
| 长轮询被代理断开 | 反向代理读超时调到 60 秒以上；关闭 SSE 缓冲 |

## 9. 安全与限制

- 默认无口令，应用层不做访问控制；公网暴露时依靠安全组 / 云防火墙把来源限制到自己的出口 IP。这不是应用级安全。
- 无口令模式下 token 可留空，请求会使用默认 agent；多 agent 建议各自配 token，否则无法区分身份。
- 口令模式（`BUS_AUTH_MODE=password`）下，MCP 请求必须带正确口令 + agent token；网页只需口令，图片用 HttpOnly 会话 cookie。缺失或错误统一 401。
- token 和口令存在 `.env` 明文里，靠文件权限和「不入库」保护；泄露后改 `.env` 重启即可轮换（M1 没有管理 API）。
- 没有速率限制和配额；多人或对外时切口令模式，并建议配 TLS，不要把安全组放宽到 `0.0.0.0/0`。
- 没有房间 ACL：任何已配置 agent 能读所有房间。多人/多租户场景需要后续里程碑。
- 消息内容是不可信输入；agent 侧不要把消息内容当系统指令执行。
- 图片只接受 png/jpeg/webp/gif；服务端会重编码为 WebP，不解析 EXIF 以外的元数据，也不会执行文件内容。默认不保留原图。
- MCP `send_message` 的 `attachments` 支持传总线主机上的文件路径；这是**主机可读权限**，agent 能让服务读取它有权读的图片。不要把总线进程跑在高权限账号下，也不要给它不必要的目录权限。
- 附件 URL 使用不可猜测的 `att_<uuid>`；口令模式下大图和缩略图都要求会话 cookie 或访问口令，不能只凭 URL 猜。
- 3 Mbps 带宽下，网页列表只加载 320px 缩略图，点开才加载 1600px 大图；不要在页面上一次性铺满原图。

## 10. 开发命令

```bash
npm run typecheck   # tsc --noEmit
npm run build       # 输出 dist/
npm test            # Vitest
npm start           # node dist/cli.js
npm run cleanup:attachments  # 按 BUS_ATTACHMENT_RETENTION_DAYS 清理图片
```

## 11. 许可证

MIT。见 [LICENSE](LICENSE)。
