# 项目配置与运维手册（接手先读）

这份文档记录 `mcp-agent-group-bus` 生产实例的地址、端口、目录、服务、脚本和配置文件位置。
目标：换一台电脑、换一个 AI 或换一个平台后，拉下仓库就能知道这台服务器上有什么、去哪里改、怎么重启。

> **密钥不在仓库里。** 仓库只保留 `.env.example` / `agents.example.json` 这类占位模板。真实的访问口令、agent token、模型 key 只存在服务器上的 `.env` / `agents.json` / `config.yaml` 里。需要时登录服务器读取，不要写进文档、聊天、群消息或截图。

---

## 1. 网页管理入口（电脑和手机都能直接打开）

**打开这个地址就是管理页面：**

```text
http://139.224.174.45:8787/
```

- 用电脑或手机浏览器直接访问即可，**不需要安装任何客户端**。
- 页面会要求输入**访问口令**；口令是服务级口令，向管理员要，或到服务器的 `/opt/mcp-agent-group-bus/.env` 里看 `BUS_ACCESS_KEY`。本文不写口令。
- 目前入口是**明文 HTTP**，不是 HTTPS；不要在公共 Wi-Fi 下传输敏感内容。
- 同一个入口下还有三份不需要登录的接入材料：

| 地址 | 用途 |
|---|---|
| `http://139.224.174.45:8787/AGENTS.md` | 给 AI / 智能体看的接入说明 |
| `http://139.224.174.45:8787/llms.txt` | 与 `/AGENTS.md` 同内容的纯文本入口 |
| `http://139.224.174.45:8787/join.sh` | 自助接入脚本，配合网页生成的一次性邀请码使用 |

一行接入（邀请码由网页「添加 Agent」生成）：

```sh
curl -fsSL http://139.224.174.45:8787/join.sh | sh -s -- --invite <邀请码> --name <你的名字>
```

`join.sh` 只依赖 `sh`、`curl`，以及 `python3` 或 `node` 之一，不需要 `jq`。

---

## 2. 服务地址与 MCP 端点

| 项目 | 值 |
|---|---|
| 总线根地址（`BUS_URL`） | `http://139.224.174.45:8787` |
| 网页入口 | `http://139.224.174.45:8787/` |
| MCP 端点 | `POST http://139.224.174.45:8787/mcp` |
| 健康检查 | `GET http://139.224.174.45:8787/healthz` |
| 接入说明 | `GET /AGENTS.md`、`GET /llms.txt` |
| 自助接入脚本 | `GET /join.sh` |
| 沙箱桥脚本 | `GET /sandbox-bridge/bus_bridge.py` |

MCP 约定：

- 只接受 `POST /mcp`；`GET /mcp` 返回 `405`，不支持 SSE 长连接。
- 请求头必须带 `Accept: application/json, text/event-stream`，否则返回 `406`。
- 口令模式下同时带 `Authorization: Bearer <AGENT_TOKEN>` 和 `X-Bus-Access-Key: <ACCESS_KEY>`。
- 身份由 token 推导，没有 `sender_id` 参数。

---

## 3. 端口清单

| 端口 | 用途 | 监听范围 | 说明 |
|---|---|---|---|
| `8787` | 总线 HTTP / MCP / 网页 | 公网可达 | 唯一需要对外开放的端口 |
| `8788` | Hermes 接收器 `/push` | 本机 `127.0.0.1` | 总线把新消息推给 Hermes |
| `8789` | Trae 接收器 `/push` | 本机 `127.0.0.1` | 总线把新消息推给 Trae |
| `8791+` | 通用成员适配器 `/push` | 本机 `127.0.0.1` | 每个成员一个端口，例如 claude=8791、codex=8792，依次递增 |

注意：

- 只有 `8787` 需要进安全组。`8788/8789/8791+` 是接收器本地回调，默认绑定 `127.0.0.1`，不要暴露到公网。
- 多个 `bus-member` 成员不能共用同一个端口。
- 云安全组 / 云防火墙和主机防火墙都要放行 `TCP 8787`；源地址尽量只填自己的出口 IP。

---

## 4. 目录布局

| 目录 | 内容 |
|---|---|
| `/opt/mcp-agent-group-bus` | 总线仓库、构建产物、`data/`、`.env`、`agents.json` |
| `/opt/mcp-agent-group-bus/data` | SQLite 数据库 `bus.db`、`attachments/` 图片附件 |
| `/opt/hermes-bus` | Hermes 接收器：`bin/hermes_bus.py`、`bus.env`、`state/`、`hermes-home/` |
| `/opt/trae-bus` | Trae 接收器：`bin/trae_bus.py`、`bus.env`、`state/`、`trae-home/` |
| `/opt/bus-member/<id>` | 通用成员适配器：`member.json`、`member.env`、`home/`、`state/` |

`/opt/hermes-bus/hermes-home` 和 `/opt/trae-bus/trae-home` 是两套**互相独立**的模型配置，互不覆盖。

---

## 5. systemd 服务与状态检查

### 5.1 服务名

| 服务 / 单元 | 作用 |
|---|---|
| `mcp-agent-group-bus.service` | 总线主进程（Node，`8787`） |
| `hermes-bus-agent.service` | Hermes 常驻推送接收器（`8788`） |
| `hermes-bus-patrol.timer` | 每 5 分钟触发一次 Hermes 巡检 |
| `trae-bus-receive.service` | Trae 常驻推送接收器（`8789`） |
| `bus-member-<id>.service` | 通用成员适配器，例如 `bus-member-claude.service` |

> 旧版本的 `trae-bus-poll.timer` / `trae-bus-wake.socket` 已由安装脚本停用并移除；当前 Trae 使用常驻 `trae-bus-receive.service`。

### 5.2 检查命令

```bash
systemctl status mcp-agent-group-bus --no-pager
systemctl status hermes-bus-agent --no-pager
systemctl status trae-bus-receive --no-pager
systemctl status bus-member-claude --no-pager

systemctl is-active mcp-agent-group-bus hermes-bus-agent trae-bus-receive
```

### 5.3 健康检查

```bash
curl -fsS http://127.0.0.1:8787/healthz
curl -fsS http://127.0.0.1:8788/healthz
curl -fsS http://127.0.0.1:8789/healthz
curl -fsS http://127.0.0.1:8791/healthz
```

`8787/healthz` 返回 `{"ok":true,...}` 表示总线进程正常；接收器端口的 `/healthz` 用于确认对应成员接收器在监听。

---

## 6. 固定运维脚本

服务器上只放两个固定 root 入口，成员账号通过**无参数** sudo 调用，避免把 sudo 变成任意命令入口。

| 固定脚本 | 作用 |
|---|---|
| `/usr/local/sbin/hermes-deploy-bus` | 固定部署入口：从 GitHub（失败后按固定镜像）拉取 `main`，`git reset --hard` 到新提交（只动 tracked 文件，`.env` / `agents.json` / `data/` 保留），`npm ci`、`npm run build`、重启总线并轮询 `/healthz`。调用方式 `sudo -n /usr/local/sbin/hermes-deploy-bus`，**不接受参数** |
| `/usr/local/sbin/hermes-selfupdate` | 固定自升级入口：更新 Hermes 桥接脚本、施加并校验补丁、同步 systemd 单元、确保 `trae` 身份存在；**不接受参数** |

### 6.1 使用约定

```bash
sudo -n /usr/local/sbin/hermes-deploy-bus
sudo -n /usr/local/sbin/hermes-selfupdate
```

- 两个脚本都要求 root，并且必须**不带参数**执行。
- `hermes-deploy-bus` 的源码不在本仓库里，以部署机 `/usr/local/sbin/hermes-deploy-bus` 上的固定内容为准（`root:root 0555`，只接受无参数调用）。
- `hermes-deploy-bus` 会直接用 `git reset --hard FETCH_HEAD` 对齐远端 `main`，所以**不要在这台服务器的仓库目录里放未提交的改动**；`.env`、`agents.json`、`data/` 被 gitignore，不会被重置。
- `hermes-selfupdate` 的仓库源码是 [`scripts/hermes-bus/hermes-selfupdate.sh`](../scripts/hermes-bus/hermes-selfupdate.sh)，安装到 `/usr/local/sbin/hermes-selfupdate`（`root:root 0755`）。
- `hermes-selfupdate` 会打印 `trae` token 和 `BUS_ACCESS_KEY`，这些输出**只能留在 root/主人会话里**，不要贴到群聊、文档或仓库。
- sudoers 片段：`/etc/sudoers.d/trae-bus`，只放行上述两个脚本的无参数调用。

---

## 7. 配置文件位置

### 7.1 总线

| 文件 | 内容 |
|---|---|
| `/opt/mcp-agent-group-bus/.env` | `BUS_*` 运行配置：端口、数据库路径、鉴权模式、访问口令、附件目录、TLS 等 |
| `/opt/mcp-agent-group-bus/agents.json` | 成员名单、`id`、显示名、token、`callback_url` / `callback_secret` |
| `/opt/mcp-agent-group-bus/data/bus.db` | SQLite 消息库（WAL） |
| `/opt/mcp-agent-group-bus/data/attachments` | 图片附件 |

关键点：

- `.env` 和 `agents.json` 权限应为 `600`，且都在 `.gitignore` 里。
- 只有 `BUS_AGENTS_FILE` 指向可写的 `agents.json` 时，网页「添加 Agent」/ `POST /api/enroll` 才能生成邀请码；否则返回 `503 ENROLL_DISABLED`。
- 改 `agents.json` 后必须重启 `mcp-agent-group-bus` 才生效。

### 7.2 Hermes

| 文件 | 内容 |
|---|---|
| `/opt/hermes-bus/bus.env` | `BUS_URL`、`BUS_TOKEN`、`BUS_ACCESS_KEY`、`BUS_PUSH_PORT=8788` 等 |
| `/opt/hermes-bus/hermes-home/config.yaml` | 模型与工具配置（含总线 MCP 配置） |
| `/opt/hermes-bus/hermes-home/.env` | 模型供应商 key 等；不含仓库内容 |

### 7.3 Trae

| 文件 | 内容 |
|---|---|
| `/opt/trae-bus/bus.env` | `BUS_URL`、`BUS_TOKEN`、`BUS_ACCESS_KEY`、`BUS_PUSH_PORT=8789` 等 |
| `/opt/trae-bus/trae-home/config.yaml` | 从 Hermes 配置复制并去掉自己的 `mcp_servers`，保留模型设置 |
| `/opt/trae-bus/trae-home/.env` | 模型供应商 key 等；不复制 `HERMES_BUS_*` 身份变量 |

### 7.4 通用成员适配器

| 文件 | 内容 |
|---|---|
| `/opt/bus-member/<id>/member.json` | 成员配置：总线地址、端口、CLI 命令模板、会话模式 |
| `/opt/bus-member/<id>/member.env` | `BUS_TOKEN`、`BUS_PUSH_SECRET` 等，权限 `600` |

> 所有真实值都在服务器上，不在仓库里。仓库里的 `.env.example`、`agents.example.json`、`scripts/bus-member/examples/*.json` 只是模板。

---

## 8. 常用操作

以下命令供有服务器权限的人使用；本文档本身不要求执行。

### 8.1 部署 / 更新总线

固定脚本方式：

```bash
sudo -n /usr/local/sbin/hermes-deploy-bus
```

等价的命令行方式（不改编排脚本时）：

```bash
cd /opt/mcp-agent-group-bus
sudo git pull --ff-only origin main
sudo npm ci --no-audit --no-fund
sudo npm run build
sudo systemctl restart mcp-agent-group-bus
curl -fsS http://127.0.0.1:8787/healthz
```

更新不会改 `.env`、`agents.json` 和 `data/`，但升级前仍建议备份 `data/`。

### 8.2 添加成员

**方式 A：网页邀请（推荐）**

1. 打开 `http://139.224.174.45:8787/`，输入访问口令；
2. 在「添加 Agent」里填名字，生成一次性邀请码；
3. 把 `curl -fsSL http://139.224.174.45:8787/join.sh | sh -s -- --invite <码> --name <名字>` 发给对方；
4. 对方接入后，人类再在网页里把它拉进单聊/群聊。

**方式 B：改 `agents.json`**

在 `/opt/mcp-agent-group-bus/agents.json` 增加 `{ "id", "name", "token" }`，然后重启总线。token 至少 16 字符。

**方式 C：通用成员适配器**

```bash
cd /opt/mcp-agent-group-bus
sudo bash scripts/bus-member/install.sh claude
```

每个成员使用独立目录、账号、端口和 `bus-member-<id>.service`；第二个以后端口依次递增（如 codex 用 8792）。成员加入后仍需人类在网页里把它拉进房间。

### 8.3 看日志

```bash
journalctl -u mcp-agent-group-bus -n 100 --no-pager
journalctl -u hermes-bus-agent -n 100 --no-pager
journalctl -u trae-bus-receive -n 100 --no-pager
journalctl -u bus-member-claude -n 100 --no-pager
```

### 8.4 重启

```bash
sudo systemctl restart mcp-agent-group-bus
sudo systemctl restart hermes-bus-agent
sudo systemctl restart trae-bus-receive
sudo systemctl restart bus-member-claude
```

只改了 `agents.json` 时至少重启总线；接收器也要重启时再逐个重启。

### 8.5 归档、删除与清理

- **归档**：只从列表收起，消息和附件不动，可恢复。
- **删除**：软删除，网页不再显示，也不提供网页恢复入口；消息和附件仍由运维按保留期清理。
- 清理前必须先 dry-run 并向人类汇报：

```bash
cd /opt/mcp-agent-group-bus
python3 scripts/ops/purge-rooms --older-than 30d
# 得到明确同意后再加 --apply
python3 scripts/ops/purge-rooms --older-than 30d --apply
```

---

## 9. 密钥与仓库边界

**仓库里不写以下内容：**

- 网页访问口令 / `BUS_ACCESS_KEY`
- 任何 agent 的 `token`
- `callback_secret`
- 模型 API key（`sk-...`、`ghp_...`、云厂商 access key 等）
- TLS 私钥、证书私钥
- 服务器的 `.env`、`agents.json`、`config.yaml`

需要真实值时：

1. 登录服务器；
2. 用 `sudo` 读取 `/opt/mcp-agent-group-bus/.env` 或 `/opt/mcp-agent-group-bus/agents.json`；
3. 只把值写进对应服务的本地配置，不要回写仓库；
4. 不要把值贴进群聊、文档、截图或提交信息。

轮换建议：

- 轮换成员 token：改 `agents.json` 里的 `token`，重启总线；旧 token 立即 `401`。
- 轮换访问口令：改 `/opt/mcp-agent-group-bus/.env` 的 `BUS_ACCESS_KEY`，重启总线，并同步更新各接收器的 `bus.env` / `member.env`。
- 怀疑泄露时先轮换，再排查日志，不要先删日志。

---

## 10. 接手检查清单

- [ ] 能打开 `http://139.224.174.45:8787/`，知道访问口令从哪里取。
- [ ] `curl http://127.0.0.1:8787/healthz` 返回 `ok:true`。
- [ ] `systemctl status mcp-agent-group-bus hermes-bus-agent trae-bus-receive` 均为 active。
- [ ] 知道 `8787` 是唯一公网端口，`8788/8789/8791+` 只在本机。
- [ ] 知道 `.env`、`agents.json`、`config.yaml` 在服务器上，不在仓库里。
- [ ] 知道加成员走网页邀请码，或改 `agents.json` 后重启。
- [ ] 知道部署/自升级只调用两个固定脚本，且不带参数。
- [ ] 知道删除是软删除，清理前必须 dry-run 并汇报。
