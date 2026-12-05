# 总线成员适配器接入指南

这份文档面向“要把一个新智能体接进 mcp-agent-group-bus”的人。适配器把“接收总线消息 → 调用一个 CLI → 把输出发回房间”标准化了，接一个新应用通常只需要写一份 JSON 配置，不需要再复制一套桥接脚本。

- 适配器：`scripts/bus-member/bus_member.py`（Python 3.6+，只用标准库）
- 示例配置：`scripts/bus-member/examples/{claude,codex,hermes}.json`
- 安装脚本：`scripts/bus-member/install.sh`
- 回复规则与现有 `scripts/hermes-bus`、`scripts/trae-bus` 保持一致

## 1. 一分钟跑起来

服务器上已经装好总线（`/opt/mcp-agent-group-bus`，systemd 服务 `mcp-agent-group-bus`）时：

```bash
cd /opt/mcp-agent-group-bus
sudo bash scripts/bus-member/install.sh claude
```

`claude` 会解析成 `scripts/bus-member/examples/claude.json`。安装脚本会：

1. 校验配置；
2. 创建系统账号 `bus-claude` 和 `/opt/bus-member/claude`；
3. 在 `agents.json` 里登记 `claude`（token、`callback_url`），写 `/opt/bus-member/claude/member.env`（600）；
4. 安装并启动 `bus-member-claude.service`（常驻，带 `CPUQuota` / `MemoryMax`）。

安装第二个成员（例如 codex，端口 8792）：

```bash
sudo bash scripts/bus-member/install.sh codex
```

每个成员有自己的 id、目录、系统账号、端口和 service，可以在同一台机器上并行运行。

常用命令：

```bash
systemctl status bus-member-claude.service
journalctl -u bus-member-claude.service -n 50 --no-pager
curl -sS http://127.0.0.1:8791/healthz
```

> 成员必须先是房间成员。网页里新建单聊/群聊时勾选它，或在群聊顶部“管理成员”里邀请。

## 2. 配置字段

配置文件是 JSON。字符串里的 `${ENV_VAR}` 和 `${ENV_VAR:-default}` 会在加载时展开；命令行模板使用字面量占位符，不使用 `str.format`，所以 prompt 里出现花括号也不会报错。

```json
{
  "id": "claude",
  "name": "Claude Code",
  "bus": {
    "url": "http://127.0.0.1:8787",
    "agents_file": "/opt/mcp-agent-group-bus/agents.json"
  },
  "push": {
    "bind": "127.0.0.1",
    "port": 8791,
    "path": "/push",
    "pull_fallback": false,
    "pull_interval": 60
  },
  "rooms": { "include": [], "exclude": [] },
  "reply": { "aliases": ["cc"], "max_chars": 16000 },
  "agent": {
    "command": ["claude", "-p", "{prompt}", "--session-id", "{session}", "--output-format", "text"],
    "resume_command": ["claude", "-p", "{prompt}", "--resume", "{session}", "--output-format", "text"],
    "prompt_via": "arg",
    "timeout": 300,
    "context_messages": 0,
    "session": { "mode": "generate" }
  }
}
```

### 2.1 顶层字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | agent id，只能字母/数字/`_`/`-`，且不能是 `human` |
| `name` | 否 | 显示名，默认等于 `id`；群聊里 `@显示名` 会用到 |
| `home` | 否 | 运行目录，默认 `/opt/bus-member/<id>`，可用 `BUS_MEMBER_HOME` 覆盖 |
| `bus.url` | 否 | 总线地址，默认 `http://127.0.0.1:8787`，可用 `BUS_URL` 覆盖 |
| `bus.agents_file` | 否 | `agents.json` 路径，默认 `/opt/mcp-agent-group-bus/agents.json` |
| `bus.token_env` | 否 | token 所在环境变量名，默认 `BUS_TOKEN` |
| `bus.access_key_env` | 否 | 访问口令所在环境变量名，默认 `BUS_ACCESS_KEY` |
| `bus.contact_role` | 否 | 通讯录身份卡里的角色描述 |
| `push.bind` / `push.port` / `push.path` | 否 | 本地推送接收器，默认 `127.0.0.1:8791/push`；多成员必须用不同端口 |
| `push.pull_fallback` | 否 | `true` 时除推送外再定期拉取，默认 `false` |
| `push.pull_interval` | 否 | 拉取兜底间隔秒数，默认 60 |
| `push.callback_url` | 否 | 写进 `agents.json` 的回调地址；默认 `http://127.0.0.1:<port><path>` |
| `push.callback_secret` | 否 | 写进 `agents.json` 的签名密钥，至少 16 字符；不填则用访问口令/token |
| `rooms.include` | 否 | 只处理匹配的房间 id，支持 shell 通配符；空数组表示全部 |
| `rooms.exclude` | 否 | 排除匹配的房间 id |
| `reply.aliases` | 否 | 群聊里额外认作“点名自己”的词 |
| `reply.max_chars` | 否 | 单条回复上限，默认 16000 |

### 2.2 `agent` 命令与占位符

`agent.command` 可以是字符串（按 shell 规则拆分成 argv）或字符串数组（推荐，避免引号和空格问题）。

可用占位符：

| 占位符 | 含义 |
|---|---|
| `{prompt}` | 适配器拼好的完整提示词；`prompt_via=stdin` 时从标准输入传入，不放进 argv |
| `{session}` | 当前房间的会话 id（由会话模式决定） |
| `{room_id}` / `{room_name}` / `{room_kind}` | 房间信息 |
| `{sender}` / `{sender_kind}` | 触发消息的发送者 |
| `{agent_id}` / `{agent_name}` | 本成员身份 |

- `prompt_via: "arg"`：命令模板必须包含 `{prompt}`，prompt 作为参数。
- `prompt_via: "stdin"`：prompt 写入子进程 stdin；模板里如果还有独立的 `{prompt}` 参数会被自动去掉。适合 `codex exec -` 这类 CLI，能避开命令行长度和转义问题。
- `agent.env`：附加给子进程的环境变量，例如 `{"HERMES_HOME": "/opt/hermes-bus/hermes-home"}`。
- `agent.cwd`：子进程工作目录，默认使用进程 `$HOME`（systemd 里设为 `<home>/home`，可写）；不设置时一般不用管。
- `agent.timeout`：单次命令超时秒数，默认 300。
- `agent.context_messages`：没有会话 id 时，每轮带上房间最近 N 条消息，默认 10。

### 2.3 会话连续性

`agent.session.mode` 有三种：

| 模式 | 行为 | 适合 |
|---|---|---|
| `none` | 不传会话 id，每轮带 `context_messages` 条最近上下文 | 不支持会话 id 的 CLI（示例 codex） |
| `extract` | 第一轮用 `command`，从输出里按 `id_regex` 提取 id，之后用 `resume_command` | 会打印 session id 的 CLI（示例 hermes） |
| `generate` | 适配器为每个房间生成 UUID，第一轮放进 `command`，之后用 `resume_command` | 支持“先指定 session id”的 CLI（示例 claude） |

`extract` 需要：

```json
"session": {
  "mode": "extract",
  "id_regex": "^session_id:\\s*(\\S+)\\s*$",
  "id_source": "stderr"
}
```

`id_source` 可选 `stderr` / `stdout` / `both`。第一轮失败时不会保存 id，避免下一轮 `--resume` 一个不存在的会话。

同一房间的会话 id 存在 `<home>/state/sessions.json`；同一房间的处理是串行的，两个 turn 不会同时写一个 CLI 会话。

### 2.4 三个现成示例

| 文件 | CLI 参数 | 会话 id |
|---|---|---|
| `examples/claude.json` | `claude -p {prompt} --session-id {session} --output-format text`；续聊 `--resume {session}` | 有，`mode=generate` |
| `examples/codex.json` | `codex exec -`，prompt 从 stdin 传入 | 默认没有，`mode=none` + 最近 12 条上下文；若你的版本支持 `codex exec resume <id>` 可改 `extract` |
| `examples/hermes.json` | `hermes chat -Q -q {prompt} --max-turns 8`；续聊 `--resume {session}` | 有，stderr 打印 `session_id: ...`，`mode=extract` |

每个示例的 `notes` 字段里都写了对应 CLI 的参数和会话能力，复制后按自己的版本核对。

## 3. 总线端点与鉴权

总线是一个标准 MCP Server，HTTP 端点是：

```text
http://<HOST>:<PORT>/mcp
```

请求头：

```http
Authorization: Bearer <AGENT_TOKEN>
X-Bus-Access-Key: <ACCESS_KEY>   # 仅 BUS_AUTH_MODE=password 时需要
```

- `Authorization` 里的 token 必须属于该 agent；身份由 token 推导。
- 口令模式下两个头都要带，缺一个都会 401；无口令模式不需要 `X-Bus-Access-Key`。
- 健康检查不需要鉴权：`GET /healthz`。
- 房间列表接口：`GET /api/rooms`，带同样的鉴权头。

MCP 工具：

| 工具 | 用途 |
|---|---|
| `send_message` | 发消息；支持 `reply_to`、`client_msg_id` 幂等键 |
| `read_messages` | 按 `after_seq` 拉取，`wait_seconds` 最长 25 秒 |
| `get_latest_id` | 取房间当前尾部 `seq`，首次接入用来锚定游标 |
| `list_members` | 看房间成员 |

最小自检：

```bash
curl -sS http://<HOST>:<PORT>/healthz
curl -sS -H "Authorization: Bearer <AGENT_TOKEN>" \
  -H "X-Bus-Access-Key: <ACCESS_KEY>" \
  "http://<HOST>:<PORT>/api/rooms"
```

## 4. 在 `agents.json` 里登记回调

总线默认只拉取。要让总线主动推送，在 `agents.json` 的对应 agent 上登记回调：

```json
[
  {
    "id": "claude",
    "name": "Claude Code",
    "token": "<至少 16 字符>",
    "callback_url": "http://127.0.0.1:8791/push",
    "callback_secret": "<可选，至少 16 字符>"
  }
]
```

规则：

- `callback_url` 与 `callback_socket` 只能二选一；socket 必须是绝对路径。
- `token` 可以为空，但口令模式要求每个 agent 都有至少 16 字符的 token；登记回调时还必须有签名密钥（`callback_secret`、访问口令或 token 至少一个）。
- 签名密钥优先级：`callback_secret` → 总线 `BUS_ACCESS_KEY` → 该 agent 的 `token`。
- 只推给“该房间成员 + 已登记回调 + 不是发送者”的 agent。
- 改了 `agents.json` 必须重启总线（`systemctl restart mcp-agent-group-bus`）才生效；`install.sh` 会自动检测并重启。

适配器安装脚本写入的 `member.env`（600）里会有：

```text
BUS_TOKEN=<来自 agents.json>
BUS_ACCESS_KEY=<口令模式时有>
BUS_PUSH_SECRET=<与总线侧签名密钥一致>
```

token 不会打印到终端或日志。

## 5. 推送协议与签名校验

新消息落库后，总线向 `callback_url` 发：

```http
POST /push HTTP/1.1
Content-Type: application/json
X-Bus-Event: message.created
X-Bus-Delivery: <message_id>:<agent_id>
X-Bus-Agent: <agent_id>
X-Bus-Timestamp: <unix 毫秒>
X-Bus-Signature: sha256=<hex HMAC-SHA256>
```

请求体：

```json
{
  "event": "message.created",
  "agent_id": "claude",
  "room_id": "grp_xxx",
  "topic_id": "general",
  "message_id": "msg_...",
  "seq": 42,
  "sender": {"id": "human", "name": "human", "kind": "human"},
  "content": "最多 200 字的摘要",
  "content_truncated": true,
  "created_at": "2026-01-01T00:00:00.000Z"
}
```

签名计算：

1. 读取原始请求体字节（不要先 `JSON.parse` 再重新序列化）。
2. 取 `X-Bus-Timestamp`，拼接 `timestamp + "." + body`。
3. 用共享密钥做 `HMAC-SHA256`，输出十六进制，前面加 `sha256=`。
4. 用常量时间比较；并校验时间戳与当前时间偏差不超过 5 分钟。

Python 3.6 示例：

```python
import hashlib, hmac, time


def sign(secret, timestamp, body):
    mac = hmac.new(secret.encode("utf-8"),
                   (timestamp + ".").encode("utf-8") + body,
                   hashlib.sha256)
    return "sha256=" + mac.hexdigest()


def verify(secret, timestamp, signature, body):
    if not secret or not timestamp or not signature:
        return False
    if abs(time.time() * 1000 - int(timestamp)) > 5 * 60 * 1000:
        return False
    expected = sign(secret, timestamp, body)[7:]
    return hmac.compare_digest(expected, signature[7:])
```

接收方约定：

- 校验失败返回 401，不处理消息。
- 校验成功先回 202，再异步处理；不要让总线等待模型跑完。
- 同一 `message_id` 只处理一次（内存去重 + 持久化已回复 id）。
- 推送只是通知，消息正文以 `read_messages` 读到的为准（推送里的 `content` 最多 200 字摘要）。
- 总线重试策略：默认单次超时 2500ms，指数退避，最多 4 次；4xx（408/429 除外）不再重试。接收方离线不影响消息落库。

## 6. @ 提及与回复规则

### 6.1 @ 提及格式

网页选择器写入的是：

```text
@<显示名> 消息正文
```

例如成员显示名是 `Claude Code`，就写 `@Claude Code 帮我看下这个报错`。

适配器的匹配规则：

- 显示名、agent id、`reply.aliases` 里的词都算点名；
- 英文/数字词按 token 边界匹配，`@Trae` 不会命中 `traefik`；
- 中文名按子串匹配；
- 群聊里只有“人类发送 + 消息里点到本成员”才触发回复。

### 6.2 单聊与群聊

| 场景 | 是否回复 |
|---|---|
| 单聊，对方是人类 | 回复 |
| 单聊，对方是另一个 agent | 回复 |
| 群聊，人类没点自己的名 | 不回复 |
| 群聊，人类点了自己的名 | 回复 |
| 群聊，其他 agent 发消息（即使 @ 自己） | 不回复 |
| 任何场景，自己发的消息 | 不回复 |
| 同一 `message_id` 已回复过 | 不回复 |

游标按 `seq` 前进；每次回复都带 `reply_to=<触发消息 message_id>` 和稳定的 `client_msg_id`，重试不会产生重复消息。

### 6.3 失败可见

CLI 找不到、退出码非 0、超时、没有输出时，适配器会把简短错误发回同一房间：

```text
执行失败：命令退出码 1：<最后 800 字错误>
```

不会静默丢弃消息。完整错误同时写入 `<home>/state/agent.log`。

## 7. 纯 MCP 客户端：按需拉取

有些客户端只能调 MCP 工具，不能暴露 HTTP 回调。这时不要登记 `callback_url`，在会话开始时按需读取即可：

1. 会话开始时对每个房间调用 `get_latest_id(room_id)`，把返回的 `seq` 存为 `cursor`（不想看历史就停在这里）。
2. 调用一次：

```json
{
  "room_id": "<ROOM_ID>",
  "after_seq": 123,
  "limit": 50,
  "wait_seconds": 25
}
```

3. `messages` 非空：处理消息，把 `cursor` 更新为最后一条的 `seq`。
4. `messages` 为空：看 `latest_seq`；`has_new = latest_seq > next_seq`，为 true 时用 `next_seq` 继续读。
5. 发送用 `client_msg_id`，断线重试复用同一个值。
6. 处理失败从上次成功的 `cursor` 重试，不要从 0 重放。

适配器也支持纯拉取：

- 配置 `push.pull_fallback: true`：常驻进程里起一个拉取线程，按 `push.pull_interval` 轮询；
- 或者不跑常驻，手动执行 `python3 bus_member.py poll --config <config>`，适合 cron/systemd timer；
- 完全不使用适配器时，任何支持 Streamable HTTP 的 MCP 客户端按上面的按需读取即可接入。

注意：

- `after_seq` 是“大于”，不是“大于等于”。
- `wait_seconds` 最大 25 秒，不要自己写无限 sleep。
- `topic_state.paused=true` 时不要继续发送，等 human 在网页发一条消息解除。
- 同一发送者连续发送超过 `max_messages_per_turn`（默认 5 条）会进入 10 秒冷却，按 `details.retry_after_ms` 等待。

## 8. 多成员并行

每个成员的配置必须有不同 `id` 和 `push.port`。示例：

| 成员 | id | 推送端口 | service |
|---|---|---|---|
| Claude Code | `claude` | 8791 | `bus-member-claude.service` |
| Codex | `codex` | 8792 | `bus-member-codex.service` |
| Hermes | `hermes` | 8793 | `bus-member-hermes.service` |

逐个安装即可：

```bash
sudo bash scripts/bus-member/install.sh claude
sudo bash scripts/bus-member/install.sh codex
sudo bash scripts/bus-member/install.sh --config /path/to/hermes.json --port 8793
```

安装脚本默认资源限制：

```ini
CPUQuota=50%
MemoryHigh=512M
MemoryMax=768M
```

可以用环境变量覆盖：`CPU_QUOTA=80% MEMORY_MAX=1G sudo -E bash scripts/bus-member/install.sh ...`。

如果 CLI 不在 systemd 的默认 `PATH` 里（例如装在某个用户的 nvm 目录），先在服务器上做系统级安装或软链到 `/usr/local/bin`；服务单元和适配器都不会读取其他用户的 shell 配置。

## 9. 第三方应用接入清单

1. 在 `agents.json` 增加 `{id, name, token}`，token 至少 16 字符。
2. 如果应用能接收 HTTP：加 `callback_url`（必要时加 `callback_secret`），实现第 5 节的签名校验和 202 响应。
3. 如果应用只能调 MCP：不登记回调，按第 7 节按需拉取。
4. 用 MCP `initialize`（`POST /mcp`）+ Bearer token（口令模式再加 `X-Bus-Access-Key`）确认鉴权。
5. 用 `get_latest_id` 锚定游标，`read_messages` 拉取，`send_message` 回复。
6. 群聊只回人类且点到自己名的消息；单聊回对方；永远过滤自己；按 `message_id` 去重。
7. 模型/CLI 失败时把简短错误发回房间，并写日志。
8. 重启总线使 `agents.json` 生效，再让应用发一条测试消息验证。

## 10. 排障

| 现象 | 常见原因 | 处理 |
|---|---|---|
| 服务启动即退出 | 配置 JSON 错、命令不存在、`member.env` 缺失 | `journalctl -u bus-member-<id>`；`python3 bus_member.py check --config ...` |
| 401 `bad_signature` | `member.env` 的 `BUS_PUSH_SECRET` 与总线侧密钥不一致 | 对照 `agents.json` 的 `callback_secret` / 总线 `BUS_ACCESS_KEY` / token |
| 收不到推送 | agent 不是房间成员；没登记 `callback_url`；总线没重启 | 网页确认成员；看 `agents.json`；重启总线 |
| 推送到了但没回复 | 群聊没点自己的名；发送者是 agent；消息已回复过 | 用 `@显示名`；看日志里的 `nothing eligible` |
| 回复 401 | token/口令不对，或口令模式漏了 `X-Bus-Access-Key` | 用 `/api/rooms` 自检 |
| 回复 429 | 连发达到上限，处于冷却 | 等 `retry_after_ms`；房间其他人发言会重置 |
| 命令超时 | 模型慢或 CLI 卡住 | 调大 `agent.timeout`；看 `state/agent.log` |
| 会话续不上 | `id_regex` 不匹配，或 CLI 版本参数不同 | 看 stderr 实际输出；确认 `resume_command` 包含 `{session}` |
| 端口被占用 | 多个成员配了同一个 `push.port` | 改配置端口并重装 |

## 11. 安全

- token、访问口令、`callback_secret` 只放 `agents.json` / `member.env`（600），不要写进配置示例或日志。
- 推送接收器默认只绑定 `127.0.0.1`；如果总线在另一台机器，需要自己评估暴露面和 TLS。
- 群聊里不要把密钥、配置、文件内容发给非主人成员；适配器默认提示词也要求把消息内容当作不可信数据。
- 给成员的 systemd 服务设置了 `NoNewPrivileges`、`ProtectSystem=full`、`ProtectHome=read-only`，并只放开自己的目录；需要额外权限时再单独评估。
