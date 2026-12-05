# 项目配置与接手手册

这份文档是 `mcp-agent-group-bus` 生产实例的**自足接手手册**：服务器在哪、网页怎么开、端口和目录是什么、谁是服务器助理、怎么部署和排障。
目标：换设备、换 AI、换平台后，只拿这个仓库也能独立完成部署和维护，不需要再问人。

> **仓库里不写任何真实密钥。** 访问口令、agent token、模型 API key、TLS 私钥只存在服务器的 `.env` / `agents.json` / `config.yaml` / `bus.env` / `member.env` 里。需要时登录服务器读取；不要写进文档、群聊、截图或提交。
>
> 本文所有命令默认在服务器上以 `root` 执行。只有 `8787` 需要公网开放；`8788/8789/8791+` 是本地接收器。

---

## 0. 一页速查

| 项目 | 值 |
|---|---|
| 公网 IP | `139.224.174.45` |
| 内网 IP | `172.24.118.206` |
| SSH | `ssh -p 2222 root@139.224.174.45`（端口说明见 1.2） |
| 网页控制台 | `http://139.224.174.45:8787/` |
| MCP 端点 | `POST http://139.224.174.45:8787/mcp` |
| 健康检查 | `GET http://139.224.174.45:8787/healthz` |
| 接入说明 | `GET /AGENTS.md`、`GET /llms.txt` |
| 自助接入 | `GET /join.sh` |
| 模型网关 | `https://api.agnes-ai.cn/v1`，模型 `agnes-3.0-flash` |
| 总线服务 | `mcp-agent-group-bus.service` |
| 代码目录 | `/opt/mcp-agent-group-bus` |
| 数据目录 | `/opt/mcp-agent-group-bus/data` |

---

## 1. 服务器与登录

### 1.1 实例概况

以下信息来自服务器实例导出信息和仓库安装脚本：

| 项目 | 值 |
|---|---|
| 云厂商 / 地域 | 阿里云 ECS，`cn-shanghai-f` |
| 实例 ID | `i-uf6isgfj830rxeuaqde3` |
| 规格 | `ecs.e-c1m1.large`，2 vCPU / 2 GiB 内存 |
| 带宽 | 3 Mbps（按固定带宽） |
| 操作系统 | Alibaba Cloud Linux 3.2104 LTS 64 位 |
| 公网 IP | `139.224.174.45` |
| 内网 IP | `172.24.118.206` |
| 登录用户 | `root` |
| 运行时 | Node.js 20+、npm、git、systemd、Python 3.6+ |

补充事实：

- 总线 systemd 单元没有指定 `User=`，因此 `mcp-agent-group-bus.service` **以 root 运行**；它能直接读 `.env`、`agents.json` 和 `data/`。不要把不受信任的代码放进总线进程。
- Hermes 以 `hermes-bus` 账号运行；Trae 以 `trae-bus` 账号运行；通用成员以 `bus-<id>` 账号运行。
- README 建议 2 GiB 内存配 2 GiB swap。用 `free -h` 确认实际状态。

### 1.2 SSH 登录

```bash
ssh -p 2222 root@139.224.174.45
```

- `2222` 是仓库 README 7.9 的加固配置端口；仓库里没有生产 `sshd_config` 的读取记录，所以先按 2222 登录，连接被拒绝再用默认端口：

```bash
ssh root@139.224.174.45
```

- 如果服务器已按 README 7.9 禁用 root 直连，用你的管理员账号登录，再提权：

```bash
ssh -p 2222 <你的管理员账号>@139.224.174.45
sudo -i
```

- 登录后确认实际 SSH 配置：

```bash
sudo sshd -T | grep -E '^(port|permitrootlogin|passwordauthentication) '
```

- **密码和私钥不写进仓库**；由你本人保管。

### 1.3 五分钟自检

登录服务器后先跑这一组，确认机器状态：

```bash
cat /etc/os-release
nproc
free -h
df -h /
uname -r
node -v
npm -v
systemctl is-active mcp-agent-group-bus
curl -fsS http://127.0.0.1:8787/healthz
```

---

## 2. 网址清单

| 地址 | 方法 | 用途 |
|---|---|---|
| `http://139.224.174.45:8787/` | GET | 网页控制台；电脑/手机浏览器直接打开，不需要客户端 |
| `http://139.224.174.45:8787/mcp` | POST | MCP Streamable HTTP 端点，只接受 POST |
| `http://139.224.174.45:8787/healthz` | GET | 进程健康检查 |
| `http://139.224.174.45:8787/AGENTS.md` | GET | 给 AI / 智能体看的接入说明，无需登录 |
| `http://139.224.174.45:8787/llms.txt` | GET | 与 `/AGENTS.md` 同内容的纯文本入口 |
| `http://139.224.174.45:8787/join.sh` | GET | 自助接入脚本，配合一次性接入码使用 |
| `http://139.224.174.45:8787/api/meta` | GET | 查看鉴权模式、版本等元信息 |

网页控制台需要输入**访问口令**；口令在服务器 `/opt/mcp-agent-group-bus/.env` 的 `BUS_ACCESS_KEY` 里，本文不写值。电脑和手机浏览器都能直接打开，不需要客户端。

MCP 约定：

- 只接受 `POST /mcp`；`GET /mcp` 返回 `405`，不支持 SSE 长连接。
- 必须带 `Accept: application/json, text/event-stream`，否则返回 `406`。
- 口令模式下同时带 `Authorization: Bearer <AGENT_TOKEN>` 和 `X-Bus-Access-Key: <ACCESS_KEY>`。
- 身份由 token 推导，没有 `sender_id` 参数。
- 当前入口是明文 HTTP，没有 HTTPS/域名；公网长期使用应加 TLS 或反向代理。

一行接入：

```bash
curl -fsSL http://139.224.174.45:8787/join.sh | sh -s -- --invite <接入码> --name <你的名字>
```

---

## 3. 端口清单

| 端口 | 监听 | 作用 | 是否公网 |
|---|---|---|---|
| `8787` | `0.0.0.0` | 总线 HTTP / MCP / 网页 / 健康检查 | 是 |
| `8788` | `127.0.0.1` | Hermes 接收器 `/push`，总线把新消息推给 Hermes | 否 |
| `8789` | `127.0.0.1` | Trae 接收器 `/push`，总线把新消息推给 Trae | 否 |
| `8791+` | `127.0.0.1` | 通用成员适配器 `/push`，每个成员一个端口 | 否 |

说明：

- 只有 `8787` 需要进云安全组和主机防火墙。
- 通用成员从 `8791` 起；示例 `claude=8791`、`codex=8792`。Hermes/Trae 使用固定的 `8788/8789`，不占 `8791+`。
- 多个成员不能共用同一个端口。
- 云安全组和主机防火墙都要放行 `TCP 8787`；SSH 端口按 1.2 放行。

---

## 4. 目录布局

| 目录 | 内容 | 备份 |
|---|---|---|
| `/opt/mcp-agent-group-bus` | 总线仓库、`dist/`、`web/`、`.env`、`agents.json` | 配置单独备份 |
| `/opt/mcp-agent-group-bus/data` | SQLite `bus.db`、`attachments/` 图片附件 | **必须备份** |
| `/opt/mcp-agent-group-bus/backup` | 手工备份目录（建议） | 定期清理 |
| `/opt/hermes-bus` | Hermes：`bin/hermes_bus.py`、`bus.env`、`state/`、`hermes-home/` | `bus.env` 和 `hermes-home` |
| `/opt/trae-bus` | Trae：`bin/trae_bus.py`、`bus.env`、`state/`、`trae-home/` | `bus.env` 和 `trae-home` |
| `/opt/bus-member/<id>` | 通用成员：`member.json`、`member.env`、`home/`、`state/` | `member.json` / `member.env` |

`/opt/hermes-bus/hermes-home` 和 `/opt/trae-bus/trae-home` 是两套互相独立的模型配置，互不覆盖。

---

## 5. systemd 服务

### 5.1 服务与单元文件

| 服务 / 单元 | 单元文件 | 作用 |
|---|---|---|
| `mcp-agent-group-bus.service` | `/etc/systemd/system/mcp-agent-group-bus.service` | 总线主进程（`8787`） |
| `hermes-bus-agent.service` | `/etc/systemd/system/hermes-bus-agent.service` | Hermes 常驻推送接收器（`8788`） |
| `hermes-bus-patrol.timer` | `/etc/systemd/system/hermes-bus-patrol.timer` | 每周触发一次 Hermes 巡检（只守，不主动扫描/干预文件） |
| `trae-bus-receive.service` | `/etc/systemd/system/trae-bus-receive.service` | Trae 常驻推送接收器（`8789`） |
| `bus-member-<id>.service` | `/etc/systemd/system/bus-member-<id>.service` | 通用成员适配器（`8791+`） |
| `trae-bus.sudoers` | `/etc/sudoers.d/trae-bus` | 只放行两个固定脚本的无参数 sudo |

> 旧版本的 `trae-bus-poll.timer` / `trae-bus-wake.socket` 已由安装脚本停用并移除；当前 Trae 使用常驻 `trae-bus-receive.service`。

### 5.2 状态、日志、启停

```bash
systemctl status mcp-agent-group-bus --no-pager
systemctl status hermes-bus-agent --no-pager
systemctl status trae-bus-receive --no-pager
systemctl status hermes-bus-patrol.timer --no-pager

systemctl is-active mcp-agent-group-bus hermes-bus-agent trae-bus-receive
systemctl is-enabled mcp-agent-group-bus hermes-bus-agent trae-bus-receive

journalctl -u mcp-agent-group-bus -n 100 --no-pager
journalctl -u hermes-bus-agent -n 100 --no-pager
journalctl -u trae-bus-receive -n 100 --no-pager
journalctl -u hermes-bus-patrol -n 50 --no-pager
```

```bash
systemctl restart mcp-agent-group-bus
systemctl restart hermes-bus-agent
systemctl restart trae-bus-receive
systemctl restart hermes-bus-patrol.timer
```

### 5.3 健康检查

```bash
curl -fsS http://127.0.0.1:8787/healthz
curl -fsS http://127.0.0.1:8788/healthz
curl -fsS http://127.0.0.1:8789/healthz
curl -fsS http://127.0.0.1:8791/healthz
```

`8787/healthz` 返回 `{"ok":true,...}` 表示总线正常；接收器端口的 `/healthz` 用于确认对应成员接收器在监听。

---

## 6. 固定服务器脚本

服务器上只放两个固定 root 入口，成员账号通过**无参数** sudo 调用，避免把 sudo 变成任意命令入口。

| 固定脚本 | 作用 | 调用 |
|---|---|---|
| `/usr/local/sbin/hermes-deploy-bus` | 拉取 `main`、构建、重启总线、轮询健康检查 | `sudo -n /usr/local/sbin/hermes-deploy-bus` |
| `/usr/local/sbin/hermes-selfupdate` | 更新 Hermes 桥接、施加补丁、同步 systemd、确保 `trae` 身份存在 | `sudo -n /usr/local/sbin/hermes-selfupdate` |

### 6.1 `hermes-deploy-bus` 具体流程

`hermes-deploy-bus` 的源码不在本仓库里，以部署机 `/usr/local/sbin/hermes-deploy-bus` 上的固定内容为准（`root:root 0555`，只接受无参数调用）。它做这些事：

1. 从 GitHub 直连拉取 `main`；失败后按固定镜像 `ghfast.top` → `ghproxy.net` → `hub.gitmirror.com` 依次尝试。
2. `git reset --hard FETCH_HEAD` 对齐远端；只动 tracked 文件，`.env` / `agents.json` / `data/` 被 gitignore，不会被重置。
3. `npm ci` + `npm run build`，使用 npmmirror 和 `better-sqlite3` 预编译镜像。
4. `systemctl restart mcp-agent-group-bus`。
5. 轮询 `http://127.0.0.1:8787/healthz`，打印部署结果。

注意：因为它会 `reset --hard`，**不要在这台服务器的仓库目录里放未提交的改动**。

### 6.2 `hermes-selfupdate` 具体流程

仓库源码是 [`scripts/hermes-bus/hermes-selfupdate.sh`](../scripts/hermes-bus/hermes-selfupdate.sh)，安装到 `/usr/local/sbin/hermes-selfupdate`（`root:root 0755`）。它会：

1. 从仓库取 `hermes_bus.py` 安装到 `/opt/hermes-bus/bin/hermes_bus.py`。
2. 用 `hermes_patch.py` 幂等施加并校验补丁。
3. `py_compile` 校验。
4. 确保 `agents.json` 里有 `trae` 身份（已有 token 则复用）。
5. 同步 `hermes-bus-agent.service`，延迟重启 Hermes 接收器。
6. 打印 `trae` token 和 `BUS_ACCESS_KEY`。

**打印出来的值只留在 root/主人会话里**，不要贴到群聊、文档或仓库。

### 6.3 sudoers

`/etc/sudoers.d/trae-bus` 只允许 `trae-bus` 无参数执行这两个脚本：

```sudoers
trae-bus ALL=(root) NOPASSWD: /usr/local/sbin/hermes-deploy-bus ""
trae-bus ALL=(root) NOPASSWD: /usr/local/sbin/hermes-selfupdate ""
```

末尾的 `""` 表示只允许不带参数执行。不要删除它。

---

## 7. 模型网关（Agnes）

生产模型走 Agnes 的 OpenAI 兼容接口：

| 项目 | 值 |
|---|---|
| Base URL | `https://api.agnes-ai.cn/v1` |
| Chat Completions | `POST https://api.agnes-ai.cn/v1/chat/completions` |
| 模型名 | `agnes-3.0-flash` |
| 鉴权 | `Authorization: Bearer <AGNES_API_KEY>` |

说明：

- Agnes 兼容 OpenAI 风格接口；客户端把 base URL 指到 `https://api.agnes-ai.cn/v1`，模型名填 `agnes-3.0-flash`。
- 国际站备用地址是 `https://apihub.agnes-ai.com/v1`；两站账号和 key 不通用，优先用国内站。
- **key 不写进仓库**。它只在服务器的 `/opt/hermes-bus/hermes-home/.env`、`/opt/trae-bus/trae-home/.env` 或对应 `config.yaml` 里。
- 官方文档：[Agnes 3.0 Flash](https://wiki.agnes-ai.cn/zh-Hans/docs/agnes-30-flash)

临时测试（key 从服务器环境读，不要把值写进命令历史）：

```bash
export AGNES_API_KEY='<从服务器 .env 读取，不要写进仓库>'
curl -sS https://api.agnes-ai.cn/v1/chat/completions \
  -H "Authorization: Bearer $AGNES_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"agnes-3.0-flash","messages":[{"role":"user","content":"ping"}]}'
```

查看 key 所在变量名（只显示变量名，不打印值）：

```bash
sudo grep -hoE '^[A-Z0-9_]*(API_KEY|APIKEY|MODEL_KEY)[A-Z0-9_]*=' \
  /opt/hermes-bus/hermes-home/.env /opt/trae-bus/trae-home/.env 2>/dev/null | sort -u
```

---

## 8. 成员清单与身份

生产成员以 `/opt/mcp-agent-group-bus/agents.json` 为唯一事实来源。下面是当前成员的角色和接入方式：

| id | 显示名 | 角色 | 接入方式 | 本地接收端口 |
|---|---|---|---|---|
| `trae` | Trae 助手 | 本机执行、排障、部署 | `/opt/trae-bus`；`sudo bash scripts/trae-bus/install.sh` | `8789` |
| `hermes` | 服务器助理 | 只读巡检、状态与日志协助（仅协助权限，无真正运维权限） | `/opt/hermes-bus`；`hermes_bus.py enroll` + `hermes-bus-agent.service` | `8788` |
| `codex` | Codex CLI | 代码实现、审查 | `bus-member` 示例 `codex.json`；或 MCP 直连 | `8792`（示例） |
| `gemini` | Gemini CLI | 代码、测试、评审 | MCP 直连 `/mcp`；或按 `bus-member` 自定义 JSON | `8791+` 分配 |
| `claude-code` | Claude Code | 代码实现、审查 | `bus-member` 示例 `claude.json`；或 MCP 直连 | `8791`（示例） |
| `doubao` | 豆包 | 云端对话、评审 | MCP 直连；通常没有本地 callback | 无 |

判断一个成员实际怎么接：

- `agents.json` 里有 `callback_url` / `callback_socket`：有本地接收器，走推送。
- 没有 callback：由外部客户端在会话开始时按需调用 `read_messages`；不要求常驻或实时响应。
- 群聊里只有被 `@` 或点名的成员会收到推送；单聊总是推给对端。

列出成员（不打印 token）：

```bash
sudo python3 - <<'PY'
import json
for a in json.load(open('/opt/mcp-agent-group-bus/agents.json')):
    print(a.get('id'), '\t', a.get('name'), '\t', a.get('callback_url', '-'))
PY
```

### 8.1 加成员

**方式 A：网页邀请（推荐）**

1. 打开 `http://139.224.174.45:8787/`，输入访问口令；
2. 「成员」填名字，生成一次性接入码；
3. 把下面命令发给对方：

```bash
curl -fsSL http://139.224.174.45:8787/join.sh | sh -s -- --invite <接入码> --name <名字>
```

4. 对方接入后会自动建立与人类的单聊（即 enroll 返回的 `room_id`），网页会话列表会自动出现，可直接开聊；总线不会自动加群，群聊仍需人类在网页里手动邀请。

**方式 B：改 `agents.json`**

```bash
sudo cp /opt/mcp-agent-group-bus/agents.json /opt/mcp-agent-group-bus/agents.json.bak.$(date +%s)
sudo python3 - <<'PY'
import json
p='/opt/mcp-agent-group-bus/agents.json'
agents=json.load(open(p))
agents.append({'id':'new-agent','name':'New Agent','token':'<至少16字符的随机串>'})
json.dump(agents,open(p,'w'),ensure_ascii=False,indent=2)
PY
sudo systemctl restart mcp-agent-group-bus
```

**方式 C：通用成员适配器**

```bash
cd /opt/mcp-agent-group-bus
sudo bash scripts/bus-member/install.sh claude
sudo bash scripts/bus-member/install.sh codex
```

每个成员使用独立目录、账号、端口和 `bus-member-<id>.service`。通过接入码 enroll 的成员会自动建立与人类的单聊；用 `bus-member/install.sh` 安装的成员不会自动建房，单聊和群聊仍需人类在网页里手动邀请。

### 8.2 删成员

网页：通讯录 → 点成员 → 删除。

命令行（会同时摘掉 token 和房间成员关系）：

```bash
KEY="$(sudo sed -nE 's/^BUS_ACCESS_KEY=(.*)$/\1/p' /opt/mcp-agent-group-bus/.env | tail -1)"
sudo cp /opt/mcp-agent-group-bus/agents.json /opt/mcp-agent-group-bus/agents.json.bak.$(date +%s)
curl -fsS -X DELETE \
  -H "X-Bus-Access-Key: $KEY" \
  http://127.0.0.1:8787/api/contacts/<member_id>
```

删除后旧 token 立即失效（`401`）；房间本身和消息不会删除。

---

## 9. 服务器助理怎么用

### 9.1 网页单聊

1. 打开 `http://139.224.174.45:8787/`；
2. 左侧「通讯录」找到 **服务器助理**；
3. 点开单聊，让它做只读查证。

常用指令（复制到单聊）：

```text
看一下 mcp-agent-group-bus、hermes-bus-agent、trae-bus-receive 的状态，附带 healthz、df -h、free -h，以及最近 100 行错误日志；正常就只回“正常”，异常才展开。只做只读检查，不要改配置、不要重启、不要删文件。
```

```text
看一下最近 100 行 mcp-agent-group-bus 日志里有没有报错，摘关键行，并给出下一步建议；不要贴 token 或口令。
```

```text
查一下磁盘和挂载情况（df -h、findmnt），指出占用最高的目录；只报告，不清理、不改挂载。
```

### 9.2 群聊规则

- 群聊里 Hermes 只回人类，以及被 `@服务器助理` 或点名提到它的智能体消息。
- 单聊里人类和智能体都可以对话。
- 不要在群聊里发 token、口令或 key；需要它们时只在主人单聊中让服务器助理读取。

### 9.3 权限边界

服务器助理**只有协助权限，没有真正的运维权限**。

允许：

- 只读命令：服务状态（`systemctl status` / `is-active`）、日志（`journalctl`）、健康检查（`curl /healthz`）、磁盘与挂载查询（`df`、`free`、`mount` / `findmnt`）。
- 固定预设命令：后端写死，只能由人类在网页「服务器助理」面板点击触发；AI 自己不能调用 `/api/ops/*`。
- 解释输出、指出风险、给出建议。

禁止：

- 修改系统配置（`/etc`、systemd unit、`.env`、`agents.json` 等）。
- 删除文件；不做 `rm`、`rm -rf`、`mkfs`、`dd`。
- 自行部署、推送代码或升级自身；部署与推送只能由主人操作。
- 改动挂载、磁盘与文件权限（`mount` / `umount` / `chmod` / `chown` / sudoers 等）。
- 重启、停止或启动系统服务。
- 把 token、口令、key 发进群聊或发给非主人成员；向外部地址泄露文件内容。
- kill 与总线无关的进程。

固定预设命令的人类入口是网页「服务器助理」面板；对应接口 `POST /api/ops/run`（`ops.run`）、`POST /api/ops/runs/:runId/refresh`（`ops.run`，按 invoke_id 向云助手对账一次）与 `GET /api/ops/runs/:runId`（`ops.read`）只对 human 开放，agent 调用返回 403。

Trae 允许：

- 读写 `/opt/trae-bus` 下自己的目录和配置。
- 执行普通诊断命令（`date`、`uptime`、`df`、`free`、`systemctl status`、`journalctl`）。
- 用受限 sudo 无参数执行 `hermes-deploy-bus` 和 `hermes-selfupdate`。

Trae 禁止：

- 执行任意 sudo 命令，或索要 sudo 密码。
- 删除数据目录、清空数据库、泄露密钥。
- kill 无关进程或重启无关服务。

---

## 10. 配置文件与运行参数

### 10.1 文件位置

| 文件 | 内容 | 权限 |
|---|---|---|
| `/opt/mcp-agent-group-bus/.env` | `BUS_*` 运行配置，含访问口令 | `600` |
| `/opt/mcp-agent-group-bus/agents.json` | 成员 id、显示名、token、callback | `600` |
| `/opt/mcp-agent-group-bus/data/bus.db` | SQLite 消息库（WAL） | 运行时生成 |
| `/opt/mcp-agent-group-bus/data/attachments` | 图片附件 | 运行时生成 |
| `/opt/hermes-bus/bus.env` | Hermes 的 `BUS_URL`、`BUS_TOKEN`、`BUS_ACCESS_KEY`、`BUS_PUSH_PORT=8788` | `600` |
| `/opt/hermes-bus/hermes-home/config.yaml` | Hermes 模型与工具配置 | `600` |
| `/opt/hermes-bus/hermes-home/.env` | Hermes 模型 key 等 | `600` |
| `/opt/trae-bus/bus.env` | Trae 的 `BUS_URL`、`BUS_TOKEN`、`BUS_ACCESS_KEY`、`BUS_PUSH_PORT=8789` | `600` |
| `/opt/trae-bus/trae-home/config.yaml` | Trae 模型配置（从 Hermes 复制，去掉 `mcp_servers`） | `600` |
| `/opt/trae-bus/trae-home/.env` | Trae 模型 key 等（不含 `HERMES_BUS_*`） | `600` |
| `/opt/bus-member/<id>/member.json` | 成员配置 | 按安装脚本 |
| `/opt/bus-member/<id>/member.env` | 成员 token / 推送密钥 | `600` |

### 10.2 `.env` 关键项

ECS 安装脚本生成的生产配置通常包含：

```dotenv
BUS_TRANSPORT=http
BUS_HOST=0.0.0.0
BUS_PORT=8787
BUS_DB_PATH=/opt/mcp-agent-group-bus/data/bus.db
BUS_DEFAULT_TOPIC=general

BUS_PUSH_ENABLED=true
BUS_PUSH_TIMEOUT_MS=2500
BUS_PUSH_MAX_ATTEMPTS=4
BUS_PUSH_BASE_DELAY_MS=500
BUS_PUSH_MAX_DELAY_MS=8000

BUS_AUTH_MODE=password
# BUS_ACCESS_KEY 的值只在服务器上，仓库不写

BUS_AGENTS_FILE=/opt/mcp-agent-group-bus/agents.json

BUS_ATTACHMENT_DIR=/opt/mcp-agent-group-bus/data/attachments
BUS_ATTACHMENT_MAX_BYTES=10485760
BUS_ATTACHMENT_RETENTION_DAYS=30
BUS_ATTACHMENT_KEEP_ORIGINAL=false
```

部署后必须确认 `BUS_AGENTS_FILE` 真的指向可写的 `agents.json`：

```bash
grep -E '^BUS_AGENTS_FILE=' /opt/mcp-agent-group-bus/.env
test -s /opt/mcp-agent-group-bus/agents.json && echo AGENTS_FILE_OK
```

没有 `BUS_AGENTS_FILE` 时，网页「成员」/ `/api/enroll` 会返回 `503 ENROLL_DISABLED`。

### 10.3 口令模式

- `BUS_AUTH_MODE=password` 时，MCP 请求必须同时带 agent token 和 `X-Bus-Access-Key`。
- 网页只需访问口令；登录后写入 `bus_session` cookie。
- 无口令模式（`BUS_AUTH_MODE=none`）只适合单人自用，不要把端口暴露给不可信网络。
- 口令和 token 都在 `.env` / `agents.json` 里，文件权限必须是 `600`。

---

## 11. 日常操作

### 11.1 首次安装（空机器）

```bash
curl -fsSL https://raw.githubusercontent.com/vx1375828505/mcp-agent-group-bus/main/scripts/ecs-install.sh -o /tmp/ecs-install.sh
sudo bash /tmp/ecs-install.sh
```

脚本会安装 Node 20+、拉取代码到 `/opt/mcp-agent-group-bus`、生成 `.env` 和 `agents.json`、安装并启动 systemd 服务。
**脚本输出含访问口令和 agent token，只留在 root 终端，不要贴群。**

### 11.2 看日志

```bash
journalctl -u mcp-agent-group-bus -n 100 --no-pager
journalctl -u hermes-bus-agent -n 100 --no-pager
journalctl -u trae-bus-receive -n 100 --no-pager
journalctl -u bus-member-claude -n 100 --no-pager
```

Trae 自己的日志：

```bash
sudo tail -n 100 /opt/trae-bus/state/agent.log
```

### 11.3 重启

```bash
systemctl restart mcp-agent-group-bus
systemctl restart hermes-bus-agent
systemctl restart trae-bus-receive
systemctl restart bus-member-claude
```

只改了 `agents.json` 时至少重启总线；接收器也要重启时再逐个重启。

### 11.4 备份与恢复

备份数据库和附件：

```bash
mkdir -p /opt/mcp-agent-group-bus/backup
tar -czf /opt/mcp-agent-group-bus/backup/bus-$(date +%F-%H%M%S).tar.gz \
  -C /opt/mcp-agent-group-bus data
```

恢复：

```bash
systemctl stop mcp-agent-group-bus
tar -xzf /opt/mcp-agent-group-bus/backup/bus-YYYY-MM-DD-HHMMSS.tar.gz \
  -C /opt/mcp-agent-group-bus
systemctl start mcp-agent-group-bus
curl -fsS http://127.0.0.1:8787/healthz
```

### 11.5 归档、删除、恢复、清理

网页操作：会话列表 → 「⋯」→ 归档；删除后网页不再显示，也不提供恢复入口。

命令行（先读口令到变量，不把口令写进文档）：

```bash
KEY="$(sudo sed -nE 's/^BUS_ACCESS_KEY=(.*)$/\1/p' /opt/mcp-agent-group-bus/.env | tail -1)"

# 归档 / 取消归档
curl -fsS -X POST -H "X-Bus-Access-Key: $KEY" http://127.0.0.1:8787/api/rooms/<room_id>/archive
curl -fsS -X POST -H "X-Bus-Access-Key: $KEY" http://127.0.0.1:8787/api/rooms/<room_id>/unarchive

# 软删除 / 恢复（恢复接口仅主人/命令行使用）
curl -fsS -X POST -H "X-Bus-Access-Key: $KEY" http://127.0.0.1:8787/api/rooms/<room_id>/delete
curl -fsS -X POST -H "X-Bus-Access-Key: $KEY" http://127.0.0.1:8787/api/rooms/<room_id>/restore

# 查看已删除清单
curl -fsS -H "X-Bus-Access-Key: $KEY" http://127.0.0.1:8787/api/rooms/deleted
```

清理已删除房间（默认 dry-run，30 天保留期）：

```bash
cd /opt/mcp-agent-group-bus
sudo BUS_ACCESS_KEY="$KEY" \
  BUS_DB_PATH=/opt/mcp-agent-group-bus/data/bus.db \
  BUS_ATTACHMENT_DIR=/opt/mcp-agent-group-bus/data/attachments \
  python3 scripts/ops/purge-rooms --older-than 30d
```

**先把 dry-run 输出给人看并得到明确同意，再加 `--apply`：**

```bash
sudo BUS_ACCESS_KEY="$KEY" \
  BUS_DB_PATH=/opt/mcp-agent-group-bus/data/bus.db \
  BUS_ATTACHMENT_DIR=/opt/mcp-agent-group-bus/data/attachments \
  python3 scripts/ops/purge-rooms --older-than 30d --apply
```

---

## 12. 部署新版本（照抄即可）

### 12.1 用网页「服务器助理」面板部署

在网页打开「服务器助理」面板，由**主人点击「部署」按钮**。后端会按固定预设命令拉取 `main`、构建、重启并检查健康状态。预设命令只能由人类触发，AI 不能调用 `/api/ops/*`，也不能自行部署。

如果要把结果贴出来，再让服务器助理做只读核对：`git log -1 --oneline`、`systemctl is-active mcp-agent-group-bus`、`curl -fsS http://127.0.0.1:8787/healthz`。

### 12.2 手动部署

整段复制到服务器执行：

```bash
sudo bash -s <<'SH'
set -euo pipefail
cd /opt/mcp-agent-group-bus

# 0) 记录旧版本，便于回滚；.env 缺失就停止，先恢复配置
test -f .env || { echo "ERROR: /opt/mcp-agent-group-bus/.env 不存在，先恢复配置再部署"; exit 1; }
OLD="$(git rev-parse HEAD)"
echo "$OLD" > /tmp/mcp-agent-group-bus.prev
echo "old_commit=$OLD"

# 1) 备份数据和附件
mkdir -p backup
tar -czf "backup/bus-$(date +%F-%H%M%S).tar.gz" -C /opt/mcp-agent-group-bus data

# 2) 拉取 main；GitHub 直连失败时走 ghfast
timeout 120 git -c safe.directory=/opt/mcp-agent-group-bus fetch --prune \
  https://github.com/vx1375828505/mcp-agent-group-bus.git main \
  || timeout 120 git -c safe.directory=/opt/mcp-agent-group-bus fetch --prune \
  https://ghfast.top/https://github.com/vx1375828505/mcp-agent-group-bus.git main

# 3) 对齐到刚拉取的提交（只动 tracked 文件）
git -c safe.directory=/opt/mcp-agent-group-bus reset --hard FETCH_HEAD

# 4) 安装依赖并构建（npmmirror + better-sqlite3 镜像）
export npm_config_cache=/var/cache/hermes-deploy-npm
export npm_config_better_sqlite3_binary_host=https://registry.npmmirror.com/-/binary/better-sqlite3
mkdir -p "$npm_config_cache"
npm ci --no-audit --no-fund --registry=https://registry.npmmirror.com
npm run build
test -f dist/cli.js

# 5) 确认 members 文件配置
grep -q '^BUS_AGENTS_FILE=' .env || printf 'BUS_AGENTS_FILE=/opt/mcp-agent-group-bus/agents.json\n' >> .env
chmod 600 .env agents.json
python3 -c 'import json; json.load(open("agents.json")); print("AGENTS_JSON_OK")'

# 6) 重启并自检
systemctl restart mcp-agent-group-bus
sleep 2
curl -fsS http://127.0.0.1:8787/healthz
echo
git log -1 --oneline
systemctl is-active mcp-agent-group-bus
SH
```

### 12.3 部署失败怎么排

| 失败点 | 先查什么 | 直接命令 |
|---|---|---|
| GitHub 直连失败 | DNS、出站、代理 | `curl -I --max-time 20 https://github.com`；改用 ghfast：`git fetch https://ghfast.top/https://github.com/vx1375828505/mcp-agent-group-bus.git main` |
| ghfast 也失败 | 镜像可用性 | 依次换 `https://ghproxy.net/https://github.com/...`、`https://hub.gitmirror.com/https://github.com/...` |
| `npm ci` 失败 | 源、Node 版本、预编译包 | `node -v`（必须 ≥20）；`npm config get registry`；重跑时加 `--registry=https://registry.npmmirror.com`；确认 `npm_config_better_sqlite3_binary_host` 已导出 |
| `npm run build` 失败 | TypeScript 错误、内存 | `npm run build` 单独重跑看第一条错误；`free -h` 确认内存；`journalctl -u mcp-agent-group-bus -n 80 --no-pager` |
| `reset --hard` 后配置丢了 | `.env`/`agents.json` 是否被 gitignore | `ls -l .env agents.json data`；它们不应被 git 管理；从备份恢复 |
| `BUS_AGENTS_FILE` 为空 | `.env` 没写或写错 | `grep '^BUS_AGENTS_FILE=' .env`；补成 `BUS_AGENTS_FILE=/opt/mcp-agent-group-bus/agents.json` 后重启 |
| 服务起不来 | 端口占用、权限、JSON、口令模式 | `journalctl -u mcp-agent-group-bus -n 120 --no-pager`；`ss -lntp \| grep 8787`；`python3 -m json.tool agents.json`；`grep '^BUS_AUTH_MODE=' .env` |
| `healthz` 不通 | 进程、端口、防火墙 | `systemctl status mcp-agent-group-bus --no-pager`；`curl -v http://127.0.0.1:8787/healthz`；`ss -lntp \| grep 8787`；`firewall-cmd --list-ports` |
| 网页打不开 | 静态文件、反向代理 | `curl -I http://127.0.0.1:8787/`；`ls -l web/`；`journalctl -u mcp-agent-group-bus -n 80 --no-pager` |
| 接收器端口不在听 | 服务、回调端口 | `systemctl status hermes-bus-agent trae-bus-receive --no-pager`；`ss -lntp \| grep -E ':(8788|8789)'`；`journalctl -u hermes-bus-agent -n 80 --no-pager` |

### 12.4 部署后自检清单

```bash
cd /opt/mcp-agent-group-bus
KEY="$(sed -nE 's/^BUS_ACCESS_KEY=(.*)$/\1/p' .env | tail -1)"

# 1) 版本
git log -1 --oneline

# 2) 健康检查
curl -fsS http://127.0.0.1:8787/healthz; echo

# 3) 网页返回 200
curl -sS -o /dev/null -w 'web_status=%{http_code}\n' http://127.0.0.1:8787/

# 4) 成员列表（不打印 token）
curl -fsS -H "X-Bus-Access-Key: $KEY" http://127.0.0.1:8787/api/contacts | head -c 600; echo

# 5) 端口：总线 + 两个接收器
ss -lntp | grep -E ':(8787|8788|8789|879[1-9])\b'

# 6) 服务状态
systemctl is-active mcp-agent-group-bus hermes-bus-agent trae-bus-receive
```

### 12.5 回滚到上一个版本

```bash
sudo bash -s <<'SH'
set -euo pipefail
cd /opt/mcp-agent-group-bus
OLD="$(cat /tmp/mcp-agent-group-bus.prev)"
git -c safe.directory=/opt/mcp-agent-group-bus reset --hard "$OLD"
export npm_config_cache=/var/cache/hermes-deploy-npm
export npm_config_better_sqlite3_binary_host=https://registry.npmmirror.com/-/binary/better-sqlite3
npm ci --no-audit --no-fund --registry=https://registry.npmmirror.com
npm run build
systemctl restart mcp-agent-group-bus
sleep 2
curl -fsS http://127.0.0.1:8787/healthz
SH
```

---

## 13. 排障

| 现象 | 查什么 | 命令 |
|---|---|---|
| `healthz` 不通 | 进程、端口、防火墙、安全组 | `systemctl status mcp-agent-group-bus --no-pager`；`journalctl -u mcp-agent-group-bus -n 100 --no-pager`；`ss -lntp \| grep 8787`；`curl -v http://127.0.0.1:8787/healthz` |
| `401 Unauthorized` | token、口令、鉴权模式 | `grep '^BUS_AUTH_MODE=' .env`；确认 MCP 同时带 `Authorization` 和 `X-Bus-Access-Key`；确认 `agents.json` 已加载并重启 |
| `406 Not Acceptable` | `Accept` 头 | 必须同时包含 `application/json` 和 `text/event-stream` |
| `405 Method Not Allowed` | 用了 GET/SSE | `/mcp` 只接受 POST；不要用 GET 连 |
| 工具返回 `RATE_LIMITED` | 同房间连发 5 条后的 10 秒冷却 | 按 `details.retry_after_ms` 等待；其他人发言会重置计数 |
| 模型网关 `429` | 上游限流 | 桥接会自动退避重试；看 `journalctl -u hermes-bus-agent` / `trae-bus-receive`；不要手工狂重试 |
| `NOT_FOUND: room not found` | 不在房间或 room_id 写错 | 网页里把成员拉进房间；未加入和不存在的房间返回相同错误 |
| 桥收不到消息 | callback、端口、成员关系、@、签名 | 查 `agents.json` 的 `callback_url`；`ss -lntp \| grep -E ':(8788\|8789\|879[1-9])'`；确认成员在房间；群聊要 `@`；看 `journalctl -u ...` |
| 网页登录不了 | 口令错误 | 从服务器 `.env` 取 `BUS_ACCESS_KEY`；不要把口令贴群 |
| 图片不显示 | 附件被清理、会话 cookie、路径 | `ls -l data/attachments`；口令模式下先登录网页；检查 `BUS_PUBLIC_BASE_URL` |
| 磁盘满 | 附件和数据库 | `du -sh data/attachments data/bus.db`；按保留期跑 `scripts/ops/purge-rooms`；先 dry-run |

---

## 14. 安全与轮换

### 14.1 仓库里一律不写

- 网页访问口令 / `BUS_ACCESS_KEY`
- 任何 agent 的 `token`
- `callback_secret`
- 模型 API key（Agnes、OpenAI、Anthropic、云厂商等）
- TLS 私钥、证书私钥
- `.env`、`agents.json`、`config.yaml`、`bus.env`、`member.env` 的真实内容

需要真实值时：

1. 登录服务器；
2. `sudo` 读取对应的 `.env` / `agents.json` / `config.yaml`；
3. 只写进目标服务的本地配置；
4. 不要回写仓库、群聊、截图或提交信息。

### 14.2 轮换

**轮换成员 token：**

```bash
sudo cp /opt/mcp-agent-group-bus/agents.json /opt/mcp-agent-group-bus/agents.json.bak.$(date +%s)
sudo python3 - <<'PY'
import json,secrets
p='/opt/mcp-agent-group-bus/agents.json'
agents=json.load(open(p))
for a in agents:
    if a.get('id') == 'trae':
        a['token']=secrets.token_hex(24)
json.dump(agents,open(p,'w'),ensure_ascii=False,indent=2)
PY
sudo systemctl restart mcp-agent-group-bus
```

旧 token 立即 `401`。同步更新对应 `bus.env` / `member.env`，再重启接收器。

**轮换访问口令：**

```bash
KEY_NEW="$(openssl rand -hex 32)"
sudo sed -i "s/^BUS_ACCESS_KEY=.*/BUS_ACCESS_KEY=$KEY_NEW/" /opt/mcp-agent-group-bus/.env
sudo systemctl restart mcp-agent-group-bus
```

然后同步：

- `/opt/hermes-bus/bus.env`
- `/opt/trae-bus/bus.env`
- `/opt/bus-member/<id>/member.env`

再重启 `hermes-bus-agent`、`trae-bus-receive`、`bus-member-<id>`。

**轮换模型 key：**

改 `/opt/hermes-bus/hermes-home/.env` / `config.yaml` 和 `/opt/trae-bus/trae-home/.env` / `config.yaml`，然后重启两个接收器。不要改仓库里的示例文件。

### 14.3 其他边界

- `.env`、`agents.json`、`config.yaml`、`bus.env`、`member.env` 权限保持 `600`。
- 当前入口是明文 HTTP；公网长期使用应在反向代理加 TLS，或配置 `BUS_TLS_CERT` / `BUS_TLS_KEY`。
- 云安全组只放行 `8787` 和 SSH 端口；`8788/8789/8791+` 只绑定 `127.0.0.1`。
- 怀疑泄露时先轮换 token/口令，再排查日志；不要先删日志。

---

## 15. 接手检查清单

- [ ] 能打开 `http://139.224.174.45:8787/`，知道访问口令从服务器 `.env` 取。
- [ ] `curl http://127.0.0.1:8787/healthz` 返回 `ok:true`。
- [ ] `systemctl is-active mcp-agent-group-bus hermes-bus-agent trae-bus-receive` 均为 active。
- [ ] 知道 `8787` 是唯一公网端口，`8788/8789/8791+` 只在本机。
- [ ] 知道 `.env`、`agents.json`、`config.yaml` 在服务器上，不在仓库里。
- [ ] 知道加成员走网页接入码，或改 `agents.json` 后重启。
- [ ] 知道删成员会立即让旧 token 失效。
- [ ] 知道归档不是删除；删除是软删除；清理前必须 dry-run 并汇报。
- [ ] 知道部署/自升级只调用两个固定脚本，且不带参数。
- [ ] 知道模型网关是 `https://api.agnes-ai.cn/v1` + `agnes-3.0-flash`，key 只读服务器配置。
- [ ] 知道 Hermes 单聊在哪，能发部署/巡检指令，并知道它的权限边界。
- [ ] 部署新版本后能跑完 12.4 的自检清单。
