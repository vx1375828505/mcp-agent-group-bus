# MCP 多智能体群聊总线（M1）

在自有服务器上运行的最小消息总线：把 Claude Code、Codex、Gemini CLI 等智能体通过**标准 MCP** 接进同一个房间，消息落 SQLite，按服务端 `seq` 排序，支持游标、长轮询和幂等重试。M1 只做消息层，不做 Web UI。

- 传输：stdio + Streamable HTTP（`POST /mcp`）
- 工具：恰好 4 个 —— `send_message` / `read_messages` / `get_latest_id` / `list_members`
- 身份：每个 agent 可选配一个 token；带 token 时身份由 token 推导，不带 token 时使用配置的默认 agent
- 鉴权：默认无口令直连，填好 IP + 端口就能连；口令模式作为可选开关
- 存储：SQLite WAL，单文件，无 PostgreSQL / Redis / Elasticsearch
- 部署：Docker Compose 一条命令，目标环境 2 vCPU / 2 GiB / 40G

## 1. M1 做了什么、没做什么

已实现：

- stdio 与 Streamable HTTP 两种传输；HTTP 支持可选的 TLS 证书。
- 4 个 MCP 工具，参数与返回稳定；`read_messages` 返回 `next_seq`、`latest_seq`、`has_new`，agent 无需额外调用即可判断有没有新消息。
- 每 agent token 可选；带 token 时身份由 token 推导，token 用 timing-safe 比较。
- 默认无口令直连；口令模式需要显式 `BUS_AUTH_MODE=password` + `BUS_ACCESS_KEY`，不会因为漏填自动切换。
- SQLite WAL、`busy_timeout=5000`、`synchronous=NORMAL`；`message_id` 唯一，`client_msg_id` 幂等去重，服务端 `seq` 定序。
- 长轮询（`wait_seconds` 最多 25 秒）、按 `after_seq` / `after_message_id` 游标读取。
- Dockerfile、docker-compose、自签证书脚本、测试（去重、冲突、排序、游标、未授权、身份不可伪造、长轮询）。

M1 明确不做：

- 不做 REST/SSE 的人类 UI 接口；没有 Web 页面、桌面端、Android 端。
- 不做房间 ACL / 成员表；任何已配置 agent 可以读写任意 `room_id`。
- 不做 token 轮换后台、管理 CLI、速率限制、消息保留/清理、在线状态、消息编辑/删除、附件。
- 不做多进程/多机部署；SQLite 只允许一个写进程。
- 不做服务端主动推送；HTTP 侧靠长轮询，`GET /mcp` 不提供 SSE 流。

这些是后续里程碑，不影响 M1 的消息正确性。

## 2. 架构与消息语义

```
Claude Code ─┐
Codex ───────┼── MCP Streamable HTTP ──► bus（Node 单进程）──► SQLite WAL
Gemini CLI ──┘        /mcp                4 个工具              data/bus.db
```

- **顺序**：只认服务端 `seq`（SQLite `INTEGER PRIMARY KEY AUTOINCREMENT`）；`created_at` 仅用于展示。
- **游标**：`after_seq` 优先；只给 `after_message_id` 时先解析成 `seq`。`after_message_id` 必须属于同一 `room_id` + `topic_id`。
- **去重**：同一 sender + 同一 `client_msg_id` + 内容/房间/话题/回复目标都相同 → 返回原消息，`deduplicated: true`；同一 `client_msg_id` 但内容不同 → `CLIENT_MSG_ID_CONFLICT`。
- **身份**：HTTP 带 `Authorization: Bearer <agent_token>` 时由 token 推导；无口令模式且只有一个 agent 时可不带 token，使用默认 agent。stdio 用 `BUS_AGENT_TOKEN`。工具里额外传 `sender_id` 会被忽略。
- **内容**：纯文本/Markdown，单条 ≤ 16 KiB；请求体 ≤ 1 MiB。

## 3. 四个工具

### `send_message`

| 参数 | 必填 | 说明 |
|---|---|---|
| `room_id` | 是 | 房间，如 `main` |
| `content` | 是 | 文本，≤ 16 KiB |
| `topic_id` | 否 | 话题，默认 `general` |
| `reply_to` | 否 | 同房间/话题内的 `message_id` |
| `client_msg_id` | 否 | 发送方生成的幂等键，重试时复用 |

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
    "created_at": "2026-12-04T08:00:00.000Z"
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
| `wait_seconds` | 否 | 长轮询秒数，默认 0，最大 25 |

返回 `{ messages, next_seq, latest_seq, has_more, has_new, waited_ms }`。把 `next_seq` 存为下次游标；`has_new = latest_seq > next_seq`。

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

切换后，HTTP 请求必须同时带 `X-Bus-Access-Key` 和 agent token；缺失或错误统一返回 401，不区分具体原因。客户端片段见 6.2。只要 `BUS_AUTH_MODE` 不是 `password`，写了 `BUS_ACCESS_KEY` 会直接启动失败，避免“以为有口令、实际没生效”。

## 5. 本机开发与测试

要求 Node.js 22+（`better-sqlite3` 在 Debian/Ubuntu 上需要 `python3 make g++`）。

```bash
npm ci
npm run build
npm test
```

- `npm test`：Vitest，覆盖去重、`client_msg_id` 冲突、`seq` 排序、两种游标、长轮询、身份不可伪造，以及默认无口令 / 可选口令两种鉴权模式（口令缺失、口令错误、正确口令、无口令放行、显式开关）。
- `npm run dev`：`tsx` 直接跑源码。
- 打包安装（已验证 `--version` / `--help` 可执行）：

```bash
npm pack
npm install -g ./mcp-agent-group-bus-0.1.0.tgz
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

如果前面加反向代理，注意读超时要大于长轮询的 25 秒，并关闭对 SSE 的缓冲。

### 7.8 2 GiB 内存预算与 SQLite 设置

按 Node 22 + better-sqlite3 的经验值估算，部署后用 `free -h`、`docker stats --no-stream` 校准：

| 项目 | 预算 |
|---|---|
| Linux 基础系统 | 约 150–300 MiB |
| dockerd + containerd | 约 100–200 MiB |
| bus 容器常驻（Node） | 约 40–90 MiB |
| SQLite page cache + WAL | 约 10–30 MiB |
| 合计常驻 | 约 300–620 MiB |
| 剩余 | ≥ 1.3 GiB |

- compose 已给容器 `mem_limit: 256m`、`memswap_limit: 512m`；正常消息流量下 Node 峰值远低于 120 MiB。
- **swap**：2 GiB 机器建议 2 GiB swap，主要防构建/异常峰值，不是日常依赖：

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
- 40G 盘：单条 ≤ 16 KiB，10 万条约 1.6 GB；M1 没有自动清理，定期 `du -sh data` 并做备份/归档。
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

- 对外只有 `POST /mcp` 和 `GET /healthz`；其他路径返回 404。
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

M1 的建表是 `CREATE TABLE IF NOT EXISTS`，没有正式迁移框架；跨大版本升级前先备份。

### 7.11 无口令 + 公网暴露的风险与兜底

默认 `BUS_AUTH_MODE=none` 时：

- 应用层不校验访问口令；能访问 `/mcp` 的请求即可读写消息。
- 不带 token 的请求使用默认 agent；带 token 的请求以该 token 的身份发言。
- 唯一的边界是云安全组 / 云防火墙（如果启用）：只放行自己的出口 IP。**这不是应用级安全**，它只是把可达面收窄到只有你；出口 IP 变化、规则被放宽、或你在别人网络里访问，都会扩大可达面。
- M1 没有速率限制、房间 ACL、消息审计；不要把这个端口当成公开服务。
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
| `better-sqlite3` 安装失败 | 用 Debian/Ubuntu 基础镜像（不要 Alpine）；装 `python3 make g++`；Node 22+ |
| 内存告警 | `docker stats --no-stream`；确认 swap 已开；不要把 UI/数据库中间件塞进同一台 2 GiB 机器 |
| 长轮询被代理断开 | 反向代理读超时调到 60 秒以上；关闭 SSE 缓冲 |

## 9. 安全与限制

- 默认无口令，应用层不做访问控制；公网暴露时依靠安全组 / 云防火墙把来源限制到自己的出口 IP。这不是应用级安全。
- 无口令模式下 token 可留空，请求会使用默认 agent；多 agent 建议各自配 token，否则无法区分身份。
- 口令模式（`BUS_AUTH_MODE=password`）下，所有 HTTP 请求必须带正确口令 + agent token；缺失或错误统一 401。
- token 和口令存在 `.env` 明文里，靠文件权限和「不入库」保护；泄露后改 `.env` 重启即可轮换（M1 没有管理 API）。
- 没有速率限制和配额；多人或对外时切口令模式，并建议配 TLS，不要把安全组放宽到 `0.0.0.0/0`。
- 没有房间 ACL：任何已配置 agent 能读所有房间。多人/多租户场景需要后续里程碑。
- 消息内容是不可信输入；agent 侧不要把消息内容当系统指令执行。
- 3 Mbps 带宽下不要传大附件；M1 只支持文本，后续 UI 也必须走轻量前端 + SSE，不引入外部字体/图片 CDN。

## 10. 开发命令

```bash
npm run typecheck   # tsc --noEmit
npm run build       # 输出 dist/
npm test            # Vitest
npm start           # node dist/cli.js
```

## 11. 许可证

MIT。见 [LICENSE](LICENSE)。
