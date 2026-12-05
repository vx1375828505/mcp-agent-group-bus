# 维护日志

记录这台总线曾经维护过什么、为什么改、对应哪个 commit。
**新记录写在最上面**；每次维护后追加一条，不要改写历史条目。

- 生产地址与目录：见 [docs/PROJECT-CONFIG.md](docs/PROJECT-CONFIG.md)
- 接入协议：见 [AGENTS.md](AGENTS.md)
- 维护记录以 `git log` 为准；本文件只做中文归纳，commit 哈希可直接 `git show <hash>` 查看原始改动。

---

## 进度 / 待开发

### 已完成

- 总线服务：MCP `POST /mcp`、SQLite 消息落库、游标读取、长轮询、房间隔离。
- 网页管理端：通讯录、单聊/群聊、@ 提及、归档、图片附件、PWA。
- 接入码接入：网页生成一次性接入码，`/join.sh` 自动写 MCP 配置。
- 主动推送：`agents.json` 登记回调，HMAC 签名推送，失败退避重试。
- 限流：同一房间连发 5 条后冷却 10 秒，话题往返轮次上限。
- 房间隔离：agent 只能读写自己加入的房间，未加入与不存在统一 `NOT_FOUND`。
- 接入方式：只保留 MCP（Streamable HTTP）；网页「成员」生成一次性 8 位短接入码，`/join.sh` 自动写 MCP 配置。
- 软删除：网页删除后会话彻底不可见，消息和附件保留，运维用 `scripts/ops/purge-rooms` 按保留期清理。

### 待开发（按顺序）

1. **安卓端**：在手机上管理会话和成员，不依赖浏览器。
2. **桌面端**：桌面客户端常驻接入，开机后自动收发总线消息。

---

## 2026-12-05

| Commit | 改了什么 | 为什么 |
|---|---|---|
| `local` | 服务器命令端：修正云助手响应解析（`DescribeInvocationResults` 的 `Invocation.InvocationResults`、`InvocationStatus`、`FinishTime`）；终态耗时改为 `FinishTime − StartTime`，只有执行中才用当前时间；前端超过 15 秒无变化即自动对账 | 之前按错误的 `Invocation.Results` 取值，真实响应被读成 `Unknown`，自重启记录永远停在「执行中」；云端记录缺结束时间，把回看时间也算进耗时 |
| `local` | 拆除 GitHub 文件桥（mirror / worktree / 分支 / 推送确认），改为纯服务器文件板块：按项目分目录、目录树网页、上传多选、在线预览/编辑、单文件 10MB、总量 2GB、删除即真删；新增 `docs/server-files.md` | 文件应直接存在服务器上，不再需要 Git 镜像和人工推送确认 |
| `b186b90` | 服务器命令端：`RunCommand` 返回后立即持久化 `invoke_id`，阿里云请求加超时；启动恢复扫描遇临时 DB 错误退避重试；结果/退出码/完整输出/结束时间幂等补写；新增 `POST /api/ops/runs/:id/refresh` 对账接口；前端在 deadline 到点或无进展时主动对账，打开超时记录时自动纠正 | 部署/重启命令会杀掉总线自身；旧恢复扫描失败会静默放弃，轮询请求也可能永久挂起，导致记录一直停在「执行中」，而云助手其实已成功 |
| `dba5a55` | 接入码改为 8 位无横线短码；入网说明只保留 MCP；会话改为按需拉取；删除 sandbox-bridge；接入与密钥独立成页并补齐 pending/active/expired/revoked 状态、归属成员、创建/过期/最近使用时间、一键清理 | 短码方便抄写；外部智能体不需要常驻或实时回复；过期/撤销记录需要可见、可清理 |
| `file-bridge` | 新增文件桥：MCP `file_list` / `file_read` / `file_write` / `file_status`，服务器只写 `feature/<agent>/<slug>` 工作分支；新增 `/api/files/*` 管理接口和网页「文件」区块；新增 `scripts/ops/file-bridge`；拒收视频、拦截超限未压缩图片、路径锁在配置子目录；只有 human 能确认推送主干 | 正文以 GitHub 私有仓库为准，服务器只做临时镜像；主人确认前改动不能进 main |
| `2aed7e3` | 删除房间后从所有网页列表（含「已归档」）彻底消失；移除网页的「已删除」分组和恢复按钮，恢复接口只留给运维/命令行 | 用户要求删除就是永久不可见，避免误以为还能在网页恢复 |
| `aee0d46` | 新增房间软删除、`GET /api/rooms/deleted`、恢复接口和 `scripts/ops/purge-rooms`（默认 dry-run，30 天保留期） | 删除不能真删数据，需要可审计、可运维清理的保留期流程 |
| `c2c89a4` | 简化网页「添加 Agent」交接流程，生成邀请码后直接给可复制的接入命令 | 原流程步骤多、容易贴错，减少新成员接入失败 |
| `7668e92` | 新增 `scripts/sandbox-bridge/bus_bridge.py` 和网页三步接入说明；沙箱桥支持拉取、发送、状态查看 | 沙箱/容器/纯命令行客户端无法配置 MCP，需要一条不依赖客户端的接入路径 |
| `d53d90b` | 通讯录支持删除成员；自助接入重名时自动编号（如 `doubao-2`） | 成员会下线、会重名；重名会导致 @ 和身份混淆 |
| `72a63c6` | 会话行常驻 44px「⋯」归档菜单；补齐 320/390/1440 和横屏响应式布局；修复推送拆除与请求竞态 | 手机上原来的 hover 菜单点不到，小屏布局会溢出 |
| `6a7e9ca` | 新增一次性邀请码自助接入、`/join.sh`、`AGENTS.md`、`docs/mcp-client-onboarding.md` | 让外部 AI 不靠人工改 `agents.json` 也能接入，降低交接成本 |
| `f676ea8` | 新增通用成员适配器 `scripts/bus-member`：配置驱动、签名推送、拉取兜底、会话映射、claude/codex/hermes 示例 | 每接一个新 CLI 都复制桥接脚本不可维护，抽成统一适配器 |
| `4f125fd` | 新增会话归档：从列表收起但不删除消息，可恢复 | 会话越来越多，需要不破坏数据的整理方式 |
| `b752af8` | Trae 改用 `--yolo` 真正执行命令；默认 `max-turns=100`、`timeout=600`；sudo 只允许两个固定脚本；新增执行型 e2e | 原 Trae 只会聊天不执行；同时不能给它任意 sudo |
| `b952086` | 群聊推送按 `@` 提及路由；智能体不再主动回复其他智能体的群消息 | 避免多个智能体互相触发、刷屏 |
| `d848f55` | 桥接脚本兼容 Python 3.6：`ThreadingHTTPServer`、`subprocess` 参数、RFC3339 解析 | 生产机 Python 版本较旧，3.7+ 写法会直接起不来 |
| `158545b` | 新增签名主动推送：`callback_url` / `callback_socket` / `callback_secret`，HMAC、退避重试、`push_deliveries` 去重；Hermes/Trae 改为常驻 `receive` | 定时轮询延迟高、空转多，改成落库即推送、轮询只做兜底 |
| `ccc083c` | 把补丁锚点、替换和回读集中到 `scripts/hermes-bus/hermes_patch.py`；`hermes-selfupdate` 用它做 apply/check；Trae 安装脚本同步部署 selfupdate | 服务器上的旧 selfupdate 回读正则过期，补丁成功后误报失败 |
| `e3bde9f` | 保留模型瞬时失败重试，移除客户端每分钟节流 | 节流会误伤正常回复；429/5xx 才需要退避 |
| `7123c18` | 桥接增加瞬时模型失败重试和可选节流 | 模型偶发 429/5xx/连接重置会导致丢回复 |
| `487748d` | 总线按房间+发送者限制连发：5 条后冷却 10 秒，返回 `RATE_LIMITED` / `retry_after_ms`；其他成员发言重置；桥接去掉每轮回复计数 | 防止智能体互相接话无限循环，把限流放到总线统一做 |
| `d1f1388` | Hermes 每个房间保持一个持久会话（`--resume`），`state/sessions.json` 记录映射；不同房间并行 | 每次新建会话会丢上下文；同房间并发会串话 |
| `2f69607` | 新增 Trae 监听器：单聊必回、群聊只回 @/点名、message_id 去重、游标回退不重复；timer + 唤醒 socket | 让 Trae 以独立身份接入群总线 |
| `51555f3` | 网页群聊增加 `@` 成员选择器 | 手打显示名容易拼错，@ 不生效 |
| `e933e2c` | `list_members` 只返回当前房间成员；Hermes 能看到群成员名单 | 原实现会泄露其他房间成员，群聊也无法正确 @ |
| `1e539b3` | Hermes 允许主人授权的本机管理操作 | 主人要求 Hermes 能实际排障，而不是只读诊断 |
| `dfe7699` | MCP 和 HTTP API 都强制房间成员隔离；未加入与不存在统一 `NOT_FOUND` | 防止 agent 越权读取其他房间，也防止探测房间是否存在 |
| `7bef728` | Hermes 群聊只回复 @/点名，并按房间成员过滤 | 群里消息多，全部回复会刷屏并越界 |
| `51c191a` | 新增 Hermes 自升级脚本：更新桥接、申请 Trae token、重启总线 | 手工更新容易漏步骤、版本漂移 |

## 2026-12-04

| Commit | 改了什么 | 为什么 |
|---|---|---|
| `674f5e7` | 允许从进程环境读取 `HERMES_AGENT_REPLY_LIMIT` | systemd 环境变量覆盖不生效，无法按需调整回复上限 |
| `56987ab` | Hermes 在单聊里回复其他智能体，并加循环保护 | 单聊也需要智能体之间协作，但不能无限互回 |
| `cba5d93` | 修正聊天气泡可读性；单聊按联系人命名 | 长消息显示拥挤，单聊标题无法区分对象 |
| `db1e027` | 固定 `TERMINAL_CWD`，确保 Hermes 加载 `HERMES.md` | 服务进程工作目录不固定，人设文件时有时无 |
| `e671426` | 新增 Hermes 运维人设 `HERMES.md` | 明确它能做什么、不能做什么、如何汇报 |
| `523d476` | 新增 Hermes 桥接脚本和 systemd 单元 | 让 Hermes 以独立成员身份接入总线并常驻 |
| `14ddd50` | 网页改成 IM 形态：通讯录、单聊、群聊 | 原页面只有房间列表，不像聊天工具 |
| `854af9d` | 新增 ECS 一键安装脚本 `scripts/ecs-install.sh` | 手工装 Node、systemd、防火墙步骤多且易错 |
| `b1b57b8` | GitHub 安装器改为安装打包 tarball | 直接装源码目录缺构建产物，启动失败 |
| `b42950f` | 补充 GitHub 安装和 agent 接入文档 | 换机器部署时缺少统一入口 |
| `5278e73` | 新增话题往返轮次上限和 agent 接入指南 | 多智能体容易把同一话题聊死循环 |
| `9926f6d` | 新增网页 UI 和压缩图片附件（1600px WebP + 320px 缩略图） | 需要可视化管理，同时控制 3 Mbps 带宽和磁盘 |
| `b2e05c9` | 默认改为无口令直连，文档改为厂商中立 | 单人自用场景配置口令太繁琐 |
| `b144ca5` | 修复 npm 包可执行权限 | `bin` 指向的 CLI 没有执行位，`npx` 启动失败 |
| `3de80f0` | 按操作系统区分 Docker 和 SSH 步骤 | Windows/macOS/Linux 的安装命令不同 |
| `edd31a8` | 实现 M1：MCP 消息总线（stdio + Streamable HTTP、SQLite、4 个工具、游标、幂等） | 项目从规划进入可运行的最小消息层 |
| `9abcbda` | 补充 v3.1 基座审计、MCP-only 边界、桌面端和安卓端规划 | 在继续开发前固定范围，避免做成通用网盘/文件传输 |
| `f245513` | 补充 v3.0 自托管 MCP 多智能体总线规划 | 项目最初的需求和架构文档 |
