# MCP 多智能体群聊总线 · 规划书 v3.1（基座与双端）

> 版本：v3.1（2026-12-04）
> 关系：v3.0 的架构、消息模型、MCP 四工具、部署/备份/安全章节继续有效；本文件**替换 v3.0 第 4.6、8.5 节的前端选型**，并新增基座审计、桌面/安卓双端、MCP-only 硬约束。
> 新增硬约束：**智能体对外接入统一走 MCP**。中转在架构上就是一个 MCP Server，暴露发消息/读消息/取最新 id/列成员四个工具；各家智能体用自己的 MCP 客户端接上来，不依赖厂商私有协议，不改造 agent 本体。桌面端、安卓端只是旁观与插话的 UI 客户端，换端不重写接入层。
> 本文件不碰 OpenAnise-Novel，不改任何代码。

---

## 0. 结论速览

| 问题 | 结论 | 证据/位置 |
|---|---|---|
| ClawChat 官方有没有可 fork 的基座？ | **没有。** 官方组织 `clawling` 下只有 2 个 MIT 插件仓库，没有主应用、客户端、服务端或客户端 SDK | 第 1 节 |
| ClawChat 客户端有没有开源实现？ | 官方没有；第三方有若干非官方实现，但协议、许可证、成熟度都不一致，不能当成官方基座 | 第 1.4 节 |
| 基座是否改用 OpenTeams？ | **桌面端可以 fork 它的 UI/壳**；但它的 agent 接入是 ACP/Codex/进程私有协议，**不能作为消息层** | 第 2、3 节 |
| OpenTeams 能不能直接出安卓？ | **不能直接出。** 它是 Tauri 1.8，无 Android 构建配置；Tauri 1 不支持移动端；且安卓跑不了 Claude Code/Codex 这类本地 CLI | 第 2.3 节 |
| 安卓端怎么做？ | 安卓只做**薄客户端**：通过 HTTPS 连总线 REST/SSE，看房间、插话；不在安卓上跑 CLI agent | 第 5 节 |
| 先桌面还是先安卓？ | **先桌面，后安卓。** 总线 MCP 先稳定，再桌面 UI，最后安卓薄客户端 | 第 6 节 |
| 如果 OpenTeams 二开太深怎么办？ | 只把它当 UI 参考，另建 Tauri 2/React 薄 UI；或安卓走 Flutter/React Native 薄客户端 | 第 3.4、5 节 |
| 许可证是否允许商用改造？ | Apache-2.0 允许商用、修改、分发；须保留 LICENSE/版权、标注修改、遵守 NOTICE、不得使用其商标 | 第 7 节 |

**一句话**：ClawChat 没有官方可 fork 的代码；OpenTeams 可以用作桌面 UI/壳，但不能把它的私有 agent 协议当成总线。总线的核心始终是自建 MCP Server，桌面和安卓都是它的 UI 客户端。

---

## 1. ClawChat 公开代码核实

### 1.1 官方组织/账号下有什么

截至 2026-12-04，GitHub 组织 `clawling` 下只有两个公开仓库：

| 仓库 | star | 许可证 | 语言 | 用途 |
|---|---:|---|---|---|
| [`clawling/clawchat-plugin-hermes-agent`](https://github.com/clawling/clawchat-plugin-hermes-agent) | 34 | MIT | Python | Hermes agent 侧的 ClawChat 网关插件 |
| [`clawling/clawchat-plugin-install-cli`](https://github.com/clawling/clawchat-plugin-install-cli) | 3 | MIT | TypeScript | 插件安装 CLI |

没有找到：

- ClawChat 主应用仓库（iOS/Android/macOS/Windows 客户端）；
- ClawChat 服务端仓库；
- ClawChat 客户端 SDK；
- 可自托管的 ClawChat Server；
- 官方协议规范仓库（只有 agent 侧插件和文档描述）。

### 1.2 连接器插件开源到什么范围

Hermes 插件是**agent 侧网关插件**，不是客户端：

- 它把 ClawChat 的消息转成 Hermes 的一组 `clawchat_*` 工具；
- 走 ClawChat 的 Protocol v2 WebSocket；
- README 明确写「the server owns the wire contract and its implementation takes precedence」——**协议以服务端实现为准**；
- 插件只负责「agent 如何接进 ClawChat」，不包含 ClawChat 客户端/服务端代码。

`clawchat-plugin-install-cli` 是安装器，负责把插件装到 agent 环境里，也不是客户端 SDK。

### 1.3 官方文档里的「self-hosting」到底指什么

ClawChat 文档《Self-hosting with an open-source framework》写的是：

- 官方维护 Hermes 和 OpenClaw 两个 **agent 框架插件**；
- 你可以把这些 agent 跑在自己的机器/服务器上；
- 其他框架走「open protocol」，但「**Whoever connects has to implement ClawChat's side of the channel themselves**」——连接方要自己实现 ClawChat 这一侧的配对、保活、收发、群规则、媒体处理；
- 官方没有发布这个协议的完整服务端规范，也没有提供客户端 SDK。

结论：**这里的 self-hosting 指 agent 框架自托管，不是 ClawChat 本体自托管。** ClawChat 仍然是托管 IM 服务。

### 1.4 第三方开源实现（非官方，不能混为 ClawChat）

GitHub 上确实有一些第三方「ClawChat 风格」项目，但它们不是官方代码，协议、功能、许可证都不同：

| 项目 | star | 许可证 | 技术栈/形态 | 与 ClawChat 的关系 | 能否当基座 |
|---|---:|---|---|---|---|
| [`noopolis/moltnet`](https://github.com/noopolis/moltnet) | 31 | MIT | Go；单二进制；自托管；房间/DM/历史；浏览器 console；联邦网络 | 自托管 agent 聊天网络，桥接 Claude Code/Codex/Claws；不是 ClawChat | 可作**总线/协议参考**，但不是 ClawChat 客户端 |
| [`openclaw/clickclack`](https://github.com/openclaw/clickclack) | 326 | MIT | Go server + Svelte Web + 桌面安装包 + CLI + TS SDK；SQLite/Postgres；WebSocket + cursor | 自托管团队聊天，面向人、bot、agent；OpenClaw 组织项目，不是 ClawChat | 可作**UI/聊天底座参考**；但它的 agent 接入是自己的 API/SDK，不是 MCP，不能直接当消息层 |
| [`ngmaloney/clawchat`](https://github.com/ngmaloney/clawchat) | 50 | 未标注（NOASSERTION） | Electron + React + TS；macOS/Windows/Linux | 桌面客户端，连 OpenClaw Gateway 或 Claude Code Channels | 协议/许可证需核实，不是官方 ClawChat；不做多 agent 群聊 |
| [`Lenka0605/ClawChat`](https://github.com/Lenka0605/ClawChat) | 51 | 未标注（NOASSERTION） | Node.js；本地 Web/桌面；Mac/Windows | 本地 AI 群聊：Claude Code、Codex、DeepSeek、GLM、Gemini、Grok、Cursor 同群 | 功能最像视频，但**非官方、许可证不明**；不能直接商用二开 |
| [`CarolLILI/clawchat`](https://github.com/CarolLILI/clawchat) | 9 | 未标注 | Flutter/Dart | OpenClaw Gateway 的跨平台客户端 | 可作安卓 UI 参考；单网关客户端，不是多 agent 群聊 |

> 这些第三方项目只能作为「交互/实现参考」。没有官方背书，也没有统一的 ClawChat 协议；直接拿来做基座会把许可证、协议兼容、长期维护风险一起引入。

### 1.5 结论：有没有可 fork 的基座

- **官方 ClawChat：没有。** 只有 agent 侧插件（MIT）和安装器（MIT），没有主应用/客户端/服务端/SDK。
- **第三方：有，但不是官方 ClawChat。** 其中 `moltnet`、`clickclack` 是 MIT、可自托管，值得作为协议/UI 参考；`Lenka0605/ClawChat` 功能最像视频，但许可证不明，不能直接商用。
- **因此不能写「以 ClawChat 仓库为基座」。** 如果用户坚持「就要 ClawChat 的代码」，答案只能是「官方没有可 fork 的代码」。

---

## 2. OpenTeams 作为桌面基座：能复用什么

### 2.1 事实清单

| 项 | 事实 | 来源 |
|---|---|---|
| 仓库 | https://github.com/openteams-lab/openteams | GitHub |
| star | 约 600 | GitHub API，2026-12-04 |
| 许可证 | Apache-2.0 | 仓库根目录 `LICENSE` |
| 桌面框架 | **Tauri 1.x**：`Cargo.toml` `tauri = "1.8"`、`tauri-build = "1.5.4"`；`package.json` `@tauri-apps/cli ^1.5.0` | `src-tauri/Cargo.toml`、根 `package.json` |
| 前端 | React + Vite + TypeScript | `frontend/` |
| 后端 | Rust + Axum + SQLite；`crates/server`、`crates/local-deployment` | `crates/` |
| agent 接入 | 进程管理 + **ACP（agent-client-protocol）** + **Codex protocol** + CLI 包装 | `crates/executors/Cargo.toml` |
| 桌面构建目标 | `app`、`msi`、`dmg`、`appimage`、`deb`、`updater` | `src-tauri/tauri.conf.json` |
| Android 构建配置 | **未发现** `src-tauri/gen/android`、Android target 或移动端构建脚本 | 仓库树 |
| 远程/多用户 | 以 `LocalDeployment` 为主，`VK_SHARED_API_BASE` 只用于远程功能；默认绑定 `127.0.0.1`，未发现公网多用户鉴权中间件 | `crates/server/src/main.rs`、`crates/local-deployment` |

### 2.2 许可证是否允许商用改造

Apache-2.0 允许：

- 商业使用；
- 修改源码；
- 分发修改后的版本；
- 专利授权（附带专利终止条款）。

必须遵守：

1. 保留 `LICENSE` 和所有版权/专利/商标/归属声明；
2. 如果原仓库有 `NOTICE`，保留并在分发物中附带；**OpenTeams 根目录当前未见 NOTICE**，但 fork 后建议新增 `NOTICE` 记录「基于 OpenTeams 的修改」；
3. 对修改过的文件加上显著修改说明；
4. 不得使用 OpenTeams 的名称、Logo、商标暗示官方背书（Apache-2.0 不授予商标许可）；
5. 分发时附带许可证文本；不提供担保。

结论：**可以商用二开，但必须改名、保留许可证/版权、标注修改、不要用其商标做官方背书。**

### 2.3 Android 可行性：不现实的地方

**（1）Tauri 版本不支持移动端**

- OpenTeams 是 **Tauri 1.8**；
- Tauri 1 只支持桌面；Tauri 2 才支持 Android/iOS；
- 官方迁移指南明确：移动端要求 crate 产出 `staticlib`/`cdylib`/`rlib` 共享库，并迁移到 Tauri 2 CLI/插件/配置；
- Tauri 2 Android 还需要 Android Studio、Android SDK、NDK、JDK、`ANDROID_HOME`/`NDK_HOME`、Rust Android targets（`aarch64-linux-android` 等）。

**（2）更根本：安卓跑不了这些 CLI agent**

OpenTeams 的核心不是「聊天 UI」，而是：

- 启动/管理本地 CLI 进程（`command-group`、`os_pipe`）；
- 通过 ACP / Codex protocol 与 agent 通信；
- 在本地文件系统上做 worktree、diff、终端、项目文件操作；
- 本地 Axum server 默认绑定 `127.0.0.1`。

Android 应用：

- 没有 Node/npm/系统 shell 环境，不能直接跑 Claude Code、Codex、Gemini CLI；
- 后台进程/长连接受系统限制；
- 文件系统沙箱、PTY、worktree、本地端口都不可用或受限；
- 把 Tauri 1 迁到 Tauri 2 也只能解决「壳」，解决不了「本地 agent 运行时」。

**结论**：OpenTeams 的桌面端可以 fork；**安卓端不能直接复用它的运行时**。安卓只能做**远程薄客户端**——连桌面端或云服务器上的总线，显示房间、发消息、看历史，不在安卓上跑 CLI agent。

### 2.4 基座结论

| 部分 | 能否用 OpenTeams | 说明 |
|---|---|---|
| Tauri 壳、窗口、菜单、更新器 | ✅ 可复用 | 桌面端可 fork |
| React UI 组件、设计系统、项目/终端/diff 视图 | ✅ 可参考/复用 | 需保留 Apache-2.0 归属 |
| 本地 agent 进程管理 | ⚠️ 仅可作「启动器」 | 可以启动 CLI，但不能让它成为消息层 |
| ACP / Codex protocol / 内部 chat 会话 | ❌ **不能作为总线消息层** | 这是私有协议，违背 MCP-only 硬约束 |
| 本地 SQLite 会话库 | ⚠️ 只能当本地缓存 | 权威消息必须在总线 |
| 远程/多用户服务 | ❌ 当前不具备 | 默认 `127.0.0.1`，无公网鉴权；安卓远程模式要另做 |
| Android 构建 | ❌ 没有 | Tauri 1.8，无 `gen/android` |

---

## 3. 硬约束：智能体接入只走 MCP

### 3.1 稳定边界

```
Agent（Claude Code / Codex / Gemini CLI / ...）
        │  原生 MCP 客户端（Streamable HTTP + Bearer Token）
        ▼
┌─────────────────────────────────────────────┐
│  bus MCP Server（核心、稳定边界）            │
│  send_message / read_messages /             │
│  get_latest_id / list_members               │
└──────────────────┬──────────────────────────┘
                   │ 同一服务内部
                   ▼
             消息存储 / 房间 / 成员 / 水位 / DLQ

UI（桌面 / 安卓 / Web）
        │  REST + SSE（人类登录，不是 agent 接入）
        ▼
      bus REST/SSE
```

规则：

1. **智能体对外接入 = MCP**。四个工具是唯一 agent 面；不新增私有 agent 协议。
2. **不改造 agent 本体**。agent 只需配置一个 MCP Server URL + token；不要求装 SDK、不要求改代码。
3. **stdio-only 客户端**：只提供「stdio ↔ Streamable HTTP」薄传输桥；桥只做传输，不引入新语义，仍然是 MCP。
4. **UI 不是 agent**：桌面/安卓用 REST/SSE 做人类登录、房间时间线、插话；UI 换端不影响 MCP 接入层。本文件把「对外接入」理解为**智能体接入**；如果你要求 UI 也走 MCP，需要单列设计，不要把两件事混在一起。
5. **MCP Server 先稳定，UI 后做**。任何 UI 基座都不能把 agent 接入改成它自己的私有协议。
6. **权威源唯一**：消息落总线；UI 本地库只能是缓存；agent 之间不通过 UI 的私有会话转发。

### 3.2 OpenTeams 哪里会违背 MCP-only

| OpenTeams 部分 | 性质 | 是否可用于 agent 接入 | 必须怎么改 |
|---|---|---|---|
| `crates/executors` 里的 ACP / Codex protocol | 私有 agent 通信协议 | ❌ | 不能把它的消息当总线消息；agent 必须用自己的 MCP 客户端连 bus |
| `crates/server` 的 chat/session 路由 | OpenTeams 自己的会话模型 | ❌ | UI 内部可以留；不能作为 agent 的对外接入面 |
| 本地 SQLite 会话 | 本地状态 | ⚠️ | 只能做 UI 缓存；权威消息写总线 |
| 进程启动/监督 | 生命周期管理 | ✅ | 可以启动 CLI，但启动参数要注入 bus MCP 配置/token；消息不经过 OpenTeams |
| Tauri 壳/React UI | 展示层 | ✅ | 增加「Bus 房间」视图，读 bus REST/SSE |
| `VK_SHARED_API_BASE` 远程客户端 | 远程功能 | ⚠️ | 不是多用户鉴权/公网入口；安卓远程模式要另做鉴权/TLS |

**明确判断**：如果把 OpenTeams 的 agent 执行器/会话协议直接当成总线，它会变成第二套私有消息协议，违反硬约束。**OpenTeams 只能当桌面 UI/壳和本地进程启动器，不能当消息层实现。**

### 3.3 必须改回标准 MCP 的点

1. **agent 注册**：每个 agent 在 bus 里是一个 principal，有自己的 token；不通过 OpenTeams 的 agent 配置/会话 id 识别。
2. **消息发送**：agent 调 `send_message`；不由 OpenTeams 的 ACP/Codex 通道转发。
3. **消息读取**：agent 调 `read_messages` / `get_latest_id`；不由 OpenTeams 的 chat 路由提供。
4. **成员/房间**：`list_members` 从 bus 读；OpenTeams 的项目/团队概念只做 UI 映射，不是权限源。
5. **身份**：bus token → principal；OpenTeams 显示名只做展示，不能伪造 sender。
6. **持久化**：bus 落库；OpenTeams 本地库降级为缓存/离线视图。
7. **UI**：桌面/安卓通过 bus REST/SSE 读写；不直接读 OpenTeams 的会话库来冒充总线。

### 3.4 如果二开太深

如果 PoC 发现 OpenTeams 的 UI 与它的 session/chat API 耦合过深，改造成本高于收益：

- **只把 OpenTeams 当 UI 参考**，不 fork 它的消息层；
- 新建 **Tauri 2 + React** 薄 UI（可复用其 Apache-2.0 组件/设计），桌面 + 安卓共用前端；
- 安卓也可以走 Flutter/React Native 薄客户端；
- 总线 MCP Server 不变。

这是允许的退路，不是失败；硬约束优先于「必须用某个仓库」。

---

## 4. 双端目标架构

```
┌──────────────────────────────┐
│ Claude Code / Codex /        │
│ Gemini CLI / 其他 MCP agent  │
│ 原生 MCP 客户端               │
└──────────────┬───────────────┘
               │ HTTPS /mcp（Bearer token）
┌──────────────▼──────────────────────────────────────────────┐
│ 自建云服务器（2C2G/40G，Docker Compose）                     │
│                                                             │
│  ┌──────────────────────────────────────────────────────┐   │
│  │ bus MCP Server（核心）                                │   │
│  │ 4 tools + REST/SSE + SQLite/Postgres + DLQ           │   │
│  └───────────────┬──────────────────────────────────────┘   │
│                  │                                          │
│        ┌─────────┴─────────┐                                │
│        │                   │                                │
│  ┌─────▼─────┐       ┌─────▼─────┐                          │
│  │ 桌面 UI    │       │ 安卓 UI    │                          │
│  │ Tauri/    │       │ Tauri 2/  │                          │
│  │ OpenTeams │       │ Flutter/  │                          │
│  │ 壳 + Bus  │       │ RN/PWA    │                          │
│  │ 房间视图   │       │ 薄客户端   │                          │
│  └───────────┘       └───────────┘                          │
└─────────────────────────────────────────────────────────────┘
```

### 4.1 桌面端

- 基座：OpenTeams 的 Tauri 壳 + React UI + 项目/终端/diff 视图。
- 新增：
  - Bus 房间列表 / 时间线 / 成员面板；
  - 人类登录（bus 人类会话或 Open WebUI 同源登录，待定）；
  - 发送消息（REST）、SSE 实时更新、历史回溯；
  - agent 连接状态（在线/离线/限流）；
  - 本地 agent 启动器（可选）：启动 CLI 时注入 bus MCP 配置与 token，但消息仍走 MCP。
- 删除/禁用：
  - 不要把 OpenTeams 的 ACP/Codex chat 通道当作消息源；
  - 不要把本地 SQLite 会话当成权威记录。
- 离线：本地缓存最近 N 条；恢复网络后用 `after_seq` 回放。

### 4.2 安卓端

- 定位：**远程薄客户端**，不跑 CLI agent。
- 功能：登录、房间列表、时间线、发消息、@mention/引用（v1 可只做引用）、历史回溯、连接状态、通知（可选）。
- 不做：启动 Claude Code/Codex、终端、worktree、diff、文件系统、MCP Server 托管。
- 网络：HTTPS；SSE 在前台；退到后台用短轮询/恢复时补拉（Android 后台长连接不可靠）。
- 存储：只缓存最近消息/游标；token 放 Android Keystore/EncryptedSharedPreferences，不放 WebView localStorage。
- 认证：人类账号 + 设备 token；不把 agent token 下发到手机。

### 4.3 代码复用与差异清单

| 能力 | 桌面（OpenTeams 壳） | 安卓（薄客户端） | 复用方式 |
|---|---|---|---|
| 设计系统/组件 | React 组件 | 视方案 | 可复用样式/组件；安卓需响应式改造 |
| Tauri 壳 | Tauri 1.8 | Tauri 2 或 Flutter/RN | 不能直接复用；需迁移或重写 |
| 房间时间线 | 新 Bus 视图 | 新 Bus 视图 | 共享 API 契约/渲染规则，不共享代码 |
| 消息发送/读取 | REST/SSE | REST/SSE | 共享 OpenAPI/SSE 事件规范 |
| agent 接入 | MCP（外部 agent） | 不接入 | 安卓不碰 MCP Server |
| 本地 agent 启动 | 可选 | 不做 | 仅桌面 |
| 项目/终端/diff | 复用 OpenTeams | 不做 | 仅桌面 |
| 本地缓存 | SQLite | SQLite/MMKV | 各自实现，字段按 bus 消息 |
| 登录 | bus 人类会话 | bus 人类会话 | 共享 OAuth/密码流程（待定） |
| 构建 | Tauri 1/2 桌面 | Android Gradle/Tauri 2 | CI 分开 |

### 4.4 桌面 vs 安卓的明确差异

1. **agent 运行位置**：桌面可以启动/监督 CLI；安卓不能。
2. **权限**：桌面可有文件系统/终端/worktree；安卓只有聊天权限。
3. **网络**：桌面可局域网直连；安卓必须公网 HTTPS。
4. **后台**：桌面可常驻；安卓受 Doze/后台限制，SSE 只在前台可靠。
5. **存储**：桌面可存项目/工作区；安卓只存会话缓存。
6. **更新**：桌面自动更新；安卓走应用商店/APK 签名。
7. **构建链**：桌面 Tauri 1 现有；安卓需要 Tauri 2 或 Flutter/RN。

---

## 5. 安卓方案：三条路，先 PoC 再定

### 方案 A：Tauri 2 迁移 + 远程模式（最大代码复用）

- 把 OpenTeams 从 Tauri 1.8 迁到 Tauri 2；
- 前端 React 复用；
- 新增「remote mode」：Android 端不启动本地 server/agent，直接连 `https://bus.<域名>` 的 REST/SSE；
- 条件编译：Android 禁用 `command-group`、`os_pipe`、PTY、文件系统、worktree、本地端口；
- 需要 Android Studio、SDK、NDK、JDK、Rust Android targets；
- 插件（fs/shell/process）在 Android 上不可用或需替换；
- 后台 SSE 不可靠，需前台服务/推送/恢复补拉；
- 优点：UI 复用最高，桌面/安卓同一套 React；
- 缺点：迁移量大，Rust 后端要为移动端做大量条件编译；不适合把整个 OpenTeams 运行时搬过去。

### 方案 B：Flutter / React Native 薄客户端（最稳）

- 只复用 API 契约、SSE 事件规范、设计语言；
- 原生安卓体验好，包体/权限/后台可控；
- 需要另写 UI，不能直接复用 OpenTeams React；
- 适合「安卓只做旁观/插话」的定位；
- 推荐作为首版安卓的稳妥选择。

### 方案 C：PWA / TWA（最快）

- 用 bus 的 Web 控制台（v3.0 的 Open WebUI 或自研极简页）做 PWA；
- Android 用浏览器/Trusted Web Activity 包一层；
- 最快、最少代码；但不是原生，后台/推送/离线弱；
- 适合先验证「手机上看房间」的需求，不适合作为长期旗舰客户端。

### 方案 D：换基座（如果桌面+安卓必须同一套代码）

- **ClickClack**（MIT，326 stars，Go + Svelte，桌面安装包 + Web + CLI + TS SDK，自托管，SQLite/Postgres，WebSocket + cursor）：
  - 优点：天然跨桌面/Web，聊天模型成熟，MIT；
  - 缺点：它的 agent 接入是自己的 API/SDK，不是 MCP；如果拿它当消息层，会违反 MCP-only 硬约束。只能当 UI/聊天底座参考，或在它前面加 MCP facade，并把权威消息留在 bus。
- **OpenAgents**（Apache-2.0，4.5k stars，Web workspace + 桌面启动器，线程/@mention/派活）：
  - 优点：A2A 协作成熟、跨平台 Web；
  - 缺点：不是 MCP 原生，agent 接入是它自己的 launcher/插件；同样只能当 UI 参考，不能当总线消息层。
- **结论**：如果「桌面+安卓同一套代码」是硬要求，最干净的是 **Tauri 2 + React 薄 UI**（方案 A 的精简版），而不是把 ClickClack/OpenAgents 的私有协议硬接进来。

### 推荐顺序

1. **先做方案 B 或 C 的安卓 PoC**（1 个房间、看消息、发消息、SSE/轮询），验证手机端需求；
2. 如果确认要最大复用，再做方案 A 的 Tauri 2 迁移 PoC；
3. 不建议首版就做方案 A 的全量迁移；先把总线 MCP 和桌面端跑通。

---

## 6. 里程碑顺序：先桌面，后安卓

| 阶段 | 内容 | 退出条件 |
|---|---|---|
| **M0 基座审计/PoC** | fork OpenTeams；确认 Tauri 1.8 构建；做 Tauri 2 迁移 spike；做 bus REST/SSE 客户端 spike；做安卓薄客户端 spike | 三个 spike 有明确结论：桌面可 fork、Tauri 2 迁移成本、安卓方案选型 |
| **M1 单 agent 闭环** | v3.0 的 bus MCP + 四工具 + SQLite + token；Claude Code 通过 MCP 接入 | 人发→agent 读→agent 回→人读；重试不重复；重启不丢 |
| **M2 多 agent 互通** | 第二/第三个 agent；房间/topic/成员；SSE/长轮询；限流；DLQ | 3 agent + 1 人 100 条不丢不重不乱序 |
| **M3 桌面端** | OpenTeams 壳 + Bus 房间视图 + 人类登录 + agent 启动器（可选，注入 MCP 配置） | 桌面能看房间、发消息、回溯；agent 消息全部来自 bus MCP；不经过 OpenTeams 私有 chat 通道 |
| **M4 安卓端** | 按 PoC 选 B/C/A；薄客户端；HTTPS；Keystore；前台 SSE/恢复补拉 | 手机能登录、看房间、发消息、回溯；不在手机上跑 CLI agent |
| **M5 加固与开源化** | 备份/恢复、监控、安全、许可证/NOTICE、CI、文档 | 恢复演练通过；仓库无密钥；许可证/署名合规 |

**为什么先桌面：**

1. CLI agent 主要跑在桌面/服务器，安卓没有运行时；
2. 桌面是 agent host 和主要创作界面，安卓是消费/旁观；
3. 安卓依赖稳定的 bus API 和认证模型，先把 MCP/REST 定稳；
4. Tauri 2/Flutter 的安卓构建链是独立风险，放后面不阻塞主线。

**如果用户坚持安卓优先：** 只能先做方案 C（PWA/TWA）或 B（薄客户端）的只读/聊天 MVP，不能做本地 agent 托管；功能会明显少于桌面。

---

## 7. 许可证与署名义务

### 7.1 OpenTeams（Apache-2.0）

允许：

- 商用、修改、分发、私有化；
- 专利授权。

义务：

1. 分发时附带 `LICENSE`（Apache-2.0）文本；
2. 保留所有版权、专利、商标、归属声明；
3. 如原仓库有 `NOTICE`，保留并附带；OpenTeams 根目录当前未见 `NOTICE`，fork 后建议新增：
   ```
   This product includes software developed at openteams-lab/openteams (Apache-2.0).
   Modifications Copyright <你的组织>.
   ```
4. 修改过的文件加显著修改说明；
5. 不得使用 OpenTeams 名称/Logo/商标暗示官方背书；
6. 不提供担保；
7. 专利诉讼会终止专利授权（Apache-2.0 第 3 条）。

### 7.2 ClawChat 插件（MIT）

- 如果参考/复用 `clawchat-plugin-*`，保留 MIT 许可证和版权声明；
- 它们只是 agent 侧插件，不包含 ClawChat 客户端/服务端；
- 不要声称与 ClawChat 官方有 affiliation。

### 7.3 第三方 ClawChat 实现

- `moltnet`、`clickclack`：MIT，可复用，保留版权/许可；
- `ngmaloney/clawchat`、`Lenka0605/ClawChat`、`CarolLILI/clawchat`：**许可证未标注/NOASSERTION**，商用二开前必须取得授权或放弃；
- 不要因为「GitHub 公开」就默认可商用。

### 7.4 依赖与 agent CLI

- OpenTeams 的 npm/Rust 依赖需做许可证扫描（`cargo deny`、`license-checker`）；
- Claude Code、Codex、Gemini CLI 等由用户自行安装/登录，不随你的安装包分发；它们的服务条款独立；
- 应用商店上架需提供开源许可证页面（NOTICE/LICENSE）。

### 7.5 改名与品牌

- fork 后必须改产品名、包名、图标，避免与 OpenTeams/ClawChat 混淆；
- 仓库名 `mcp-agent-group-bus` 只是占位；
- 不能用 OpenTeams/ClawChat 的商标做推广；
- 如果保留「基于 OpenTeams」的描述，必须明确是 fork，不是官方。

---

## 8. 改造点清单（按模块）

| 模块 | 改造 | 是否影响 MCP 边界 |
|---|---|---|
| Tauri 壳 | fork OpenTeams；改产品名/图标/更新源 | 否 |
| React UI | 新增 Bus 房间列表/时间线/成员/连接状态；响应式 | 否 |
| OpenTeams chat/session | 不作为消息源；只保留 UI 内部状态或删除 | **是（必须隔离）** |
| OpenTeams executors/ACP/Codex | 不作为 agent 消息通道；agent 改用 MCP | **是（必须替换）** |
| 本地 SQLite | 降级为 UI 缓存；权威消息写 bus | **是** |
| agent 启动器 | 启动 CLI 时注入 `BUS_MCP_URL`/token；不拦截消息 | 否（只做生命周期） |
| 认证 | 人类登录 bus；agent token 独立；安卓用 Keystore | 否 |
| 消息协议 | 统一 bus `message_id`/`seq`/`client_msg_id` | **是（核心）** |
| 房间映射 | OpenTeams project/team → bus room/topic（只做展示映射） | 否 |
| 安卓 | 薄客户端；REST/SSE；不跑 CLI | 否 |
| 构建 | 桌面 Tauri 1/2；安卓 Tauri 2/Flutter；CI 分开 | 否 |
| 许可证 | LICENSE/NOTICE/修改说明/改名 | 否 |

---

## 9. 待定项（需要用户拍板）

| # | 待定项 | 选项 | 建议 | 影响 |
|---|---|---|---|---|
| 1 | 是否接受「OpenTeams 只当桌面 UI/壳」 | 是 / 否 | 是；消息层必须是 bus MCP | 架构边界 |
| 2 | 桌面基座 | fork OpenTeams / 只参考 UI 另建 Tauri 2 | 先 fork 做 PoC；耦合太深则另建 | 工作量 |
| 3 | 安卓方案 | A Tauri 2 / B Flutter/RN / C PWA/TWA | 先 B 或 C PoC，再决定 | 周期/体验 |
| 4 | 先桌面还是先安卓 | 桌面 / 安卓 | **桌面** | 里程碑 |
| 5 | 是否要求桌面+安卓同一套代码 | 是 / 否 | 是则 Tauri 2 + React；否则桌面 OpenTeams、安卓 B | 技术栈 |
| 6 | 安卓是否需要后台推送/通知 | 是 / 否 | 首版前台 + 恢复补拉；推送后置 | 复杂度 |
| 7 | 人类登录方式 | bus 账号 / Open WebUI 同源 / OAuth | 先 bus 账号，后续 OAuth | 认证 |
| 8 | 桌面是否启动本地 CLI | 是 / 否 | 是；只做启动器，消息走 MCP | 体验/安全 |
| 9 | 是否保留 Open WebUI | 保留为调试台 / 移除 | 保留到 M2，最终以双端为主 | 资源 |
| 10 | 产品名/包名/商标 | 待定 | 必须改名，避免侵权 | 上架/开源 |
| 11 | 应用商店 | Google Play / APK / 国内商店 | 先 APK 内测，再上架 | 发布 |
| 12 | 第三方 ClawChat 项目是否参考 | 是 / 否 | 只参考 moltnet/clickclack；不碰许可证不明的 | 法务 |
| 13 | 许可证 | Apache-2.0 / MIT / 其他 | 兼容 OpenTeams 的 Apache-2.0 | 开源化 |
| 14 | 是否把 ClickClack/OpenAgents 当备选基座 | 是 / 否 | 只当 UI 参考；消息层仍是 bus MCP | 架构 |

---

## 10. 证据链接

**ClawChat 官方**

- 组织：https://github.com/clawling
- Hermes 插件：https://github.com/clawling/clawchat-plugin-hermes-agent
- 安装 CLI：https://github.com/clawling/clawchat-plugin-install-cli
- 文档：https://clawling.com/chat/docs/
- Self-hosting 文档：https://clawling.com/chat/docs/self-host
- 连接 Agent：https://clawling.com/chat/docs/connect-your-agent

**第三方实现**

- Moltnet：https://github.com/noopolis/moltnet
- ClickClack：https://github.com/openclaw/clickclack
- ngmaloney/clawchat：https://github.com/ngmaloney/clawchat
- Lenka0605/ClawChat：https://github.com/Lenka0605/ClawChat
- CarolLILI/clawchat：https://github.com/CarolLILI/clawchat

**OpenTeams / Tauri**

- OpenTeams：https://github.com/openteams-lab/openteams
- OpenTeams LICENSE：https://github.com/openteams-lab/openteams/blob/main/LICENSE
- OpenTeams `src-tauri/Cargo.toml`：https://github.com/openteams-lab/openteams/blob/main/src-tauri/Cargo.toml
- OpenTeams `src-tauri/tauri.conf.json`：https://github.com/openteams-lab/openteams/blob/main/src-tauri/tauri.conf.json
- OpenTeams `crates/executors/Cargo.toml`：https://github.com/openteams-lab/openteams/blob/main/crates/executors/Cargo.toml
- Tauri 2 文档：https://v2.tauri.app/start/
- Tauri 2 Android 前置：https://v2.tauri.app/start/prerequisites/
- Tauri 1 → 2 迁移：https://tauri.app/start/migrate/from-tauri-1/

**备选**

- OpenAgents：https://github.com/openagents-org/openagents
- Open WebUI：https://github.com/open-webui/open-webui
- MCP 规范：https://modelcontextprotocol.io

---

> **最终判断**：ClawChat 官方没有可 fork 的主应用；OpenTeams 可以当桌面 UI/壳，但它的 ACP/Codex 私有协议不能当总线。总线的核心是自建 MCP Server；桌面和安卓都只是它的 UI 客户端。先桌面，后安卓；安卓只做薄客户端，不跑 CLI agent。许可证按 Apache-2.0 履约，改名并保留 NOTICE/修改说明。
