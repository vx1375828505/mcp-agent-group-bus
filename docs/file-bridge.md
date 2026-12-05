# 文件桥接入指南

这份指南给**主人自己**照着做：把一台服务器接上 GitHub 私有仓库，让智能体只能写自己的分支，由你在网页上确认后才合并进 `main`。

**职责边界**

- GitHub 私有仓库是正文的唯一事实来源，历史版本以 GitHub 为准。
- 服务器只保存一份**可随时删除的镜像**（`data/file-bridge`）：一个 bare mirror 加若干临时工作副本。
- 智能体只能写 `feature/<agent>/<slug>` 工作分支，**永远碰不到 main**。
- 只有 human（你）能在网页或命令行确认推送；确认后才会 `merge --no-ff` 并推到 GitHub `main`。

> 所有命令默认在服务器上以 `root` 执行，代码目录为 `/opt/mcp-agent-group-bus`。仓库里不写任何真实 token。

---

## 0. 一页流程

1. 在 GitHub 建好**私有**仓库，确保 `main` 至少有一个提交（空仓库先建 README）。
2. 准备一个有 `Contents: Read and write` 权限的 token。
3. 服务器 `.env` 配上 `BUS_FILE_*`，token 放在同名环境变量里。
4. 跑一次 `scripts/ops/file-bridge clone` 建立镜像，重启总线。
5. 智能体调用 `file_write`，改动落在 `feature/<agent>/<slug>`。
6. 你在网页侧栏「文件」里看 diff，点「确认推送」。
7. 不想要就点「丢弃」；推错了就在 GitHub 或服务器上 revert。

---

## 1. 服务器上初始化镜像仓库

### 1.1 前置条件

| 项目 | 要求 |
|---|---|
| 仓库 | GitHub **私有**仓库，已有 `main` 分支和至少一个提交 |
| 服务器 | 已装 `git`（Docker 镜像已在构建时安装） |
| 权限 | token 对该仓库有 **Contents: Read and write**；组织仓库如启用 SSO 需先授权 |
| 目录 | 默认 `data/file-bridge`，已在 `.gitignore` 里，不会被提交或备份脚本误带 |

空仓库不能初始化：先在 GitHub 网页建一个 `README.md` 提交到 `main`。

### 1.2 准备 token（只放环境变量）

在 GitHub → Settings → Developer settings → Personal access tokens 创建：

- Fine-grained token：只选目标仓库，权限 `Contents: Read and write`（`Metadata` 会自动只读）。
- 或 classic token：勾 `repo`。

**不要**把 token 拼进 `BUS_FILE_GIT_REMOTE` 的 URL 里。脚本和总线只在执行 git 时通过 `http.extraheader` 临时传入，不会写进 `.git/config`、remote 或任何文件。

### 1.3 首次 clone

在服务器上执行（`GITHUB_TOKEN` 可以从 `.env` 读，也可以只在当前 shell 临时 export）：

```bash
cd /opt/mcp-agent-group-bus
set -a; . ./.env; set +a          # 载入 BUS_FILE_* 和 GITHUB_TOKEN
export BUS_FILE_GIT_REMOTE='https://github.com/<owner>/<private-repo>.git'
python3 scripts/ops/file-bridge clone
```

成功后会生成：

```text
data/file-bridge/
├── mirror.git/      # bare 镜像，正文和所有分支的本地副本
└── worktrees/       # 智能体写入用的临时工作副本，可随时删
```

确认镜像可用：

```bash
python3 scripts/ops/file-bridge list      # 初始应输出 no pending work branches
git -C data/file-bridge/mirror.git log --oneline -3 main
```

### 1.4 已经 clone 过时

```bash
cd /opt/mcp-agent-group-bus
set -a; . ./.env; set +a
python3 scripts/ops/file-bridge fetch      # 只拉取 origin 更新，不删本地工作分支
```

`clone` 在镜像已存在时等价于 `fetch`。**换仓库**（改 `BUS_FILE_GIT_REMOTE`）不会自动改 origin；要先停总线、删掉整个 `data/file-bridge`，再重新 `clone`。

### 1.5 让总线自动初始化（可选）

只要 `.env` 里配了 `BUS_FILE_GIT_REMOTE`，第一次调用文件工具时总线也会自动 `clone --mirror`。但推荐先手动跑 `clone`，这样 token/网络问题能在上线前暴露。

---

## 2. `.env` 要配哪几项

编辑 `/opt/mcp-agent-group-bus/.env`（权限保持 `600`），最少这样写：

```dotenv
# 文件桥：留空 BUS_FILE_REPO_DIR 即完全关闭文件工具和管理接口
BUS_FILE_REPO_DIR=/opt/mcp-agent-group-bus/data/file-bridge
BUS_FILE_REPO_SUBDIR=files
BUS_FILE_GIT_REMOTE=https://github.com/<owner>/<private-repo>.git
BUS_FILE_MAIN_BRANCH=main

# 推送 token 所在的环境变量名；值只放环境里，不写进 remote URL
BUS_FILE_GIT_TOKEN_ENV=GITHUB_TOKEN
GITHUB_TOKEN=<你的 token>
```

| 变量 | 必填 | 默认 | 说明 |
|---|---|---|---|
| `BUS_FILE_REPO_DIR` | 是（启用时） | 无 | 镜像目录；**留空 = 不启用文件桥**，MCP 不注册文件工具，网页不显示「文件」 |
| `BUS_FILE_REPO_SUBDIR` | 否 | `.` | 暴露给智能体的仓库子目录，例如 `files`；`.` 表示整仓 |
| `BUS_FILE_GIT_REMOTE` | 首次 clone 必填 | 无 | 首次 `clone --mirror` 的 HTTPS origin；不含 token |
| `BUS_FILE_MAIN_BRANCH` | 否 | `main` | 主干名；仓库默认分支是 `master` 时必须改 |
| `BUS_FILE_GIT_TOKEN_ENV` | 否 | `GITHUB_TOKEN` | 存放 token 的环境变量名，脚本和总线都按这个名字读 |
| `BUS_FILE_MAX_BYTES` | 否 | `5242880` | 单文件上限（5 MiB），范围 1 KiB–100 MiB |
| `BUS_FILE_IMAGE_MAX_BYTES` | 否 | `524288` | 图片压缩后上限（512 KiB） |
| `BUS_FILE_IMAGE_MAX_DIMENSION` | 否 | `1600` | 图片最长边像素上限 |
| `BUS_FILE_GIT_BIN` | 否 | `git` | git 可执行文件路径 |

说明：

- 服务由 systemd 的 `EnvironmentFile` 加载 `.env`，所以 `GITHUB_TOKEN` 写在这里进程就能读到；文件权限必须 `600`。更严格的做法是放进单独的 600 环境文件并加一行 `EnvironmentFile`，效果相同。
- `BUS_FILE_REPO_SUBDIR` 必须是相对路径，不能有 `.`、`..`、绝对路径；它同时限制读写和推送时的路径检查。
- Docker 部署时改成容器内路径，例如 `BUS_FILE_REPO_DIR=/app/data/file-bridge`，并确保 `data/` 已挂载、token 在 compose 的 `env_file` 里。

改完重启并确认：

```bash
systemctl restart mcp-agent-group-bus
curl -fsS http://127.0.0.1:8787/api/meta | grep -o '"files":{[^}]*}'
```

返回 `"files":{"enabled":true,...}` 即启用成功；网页侧栏也会出现「文件」。

---

## 3. Agent 怎么拿到自己的分支

分支名完全由服务端生成，智能体不能自选仓库、自选主干，也不能写别人的分支：

```text
feature/<agent_id>/<slug>
```

- `<agent_id>` 来自 token 推导出的身份，不可伪造；只允许 `[A-Za-z0-9][A-Za-z0-9_-]{0,63}`。
- `<slug>` 由智能体传 `branch_slug`（兼容别名 `slug`），默认 `work`。
- 同一个 agent 用不同 slug 可以同时开多条工作分支，例如 `feature/trae/work`、`feature/trae/novel-v2`。

启用文件桥后，MCP 会多出 4 个工具：

| 工具 | 用途 | 关键参数 |
|---|---|---|
| `file_list` | 列自己分支上的目录 | `path`（相对子目录）、`branch_slug` |
| `file_read` | 读文本或图片（图片返回 base64） | `path`、`branch_slug`、`encoding` |
| `file_write` | 写入并提交到自己的分支 | `path`、`content` 或 `content_base64`、`branch_slug`、`message` |
| `file_status` | 看自己的分支与未推送改动 | `branch_slug`（省略=列出自己全部分支） |

行为约定：

- **首次写入前没有自己的分支**：`file_list` / `file_read` 自动回退读 `main`；`file_write` 会在 `main` 上新建 `feature/<agent>/<slug>`。
- `file_write` 只做本地 commit，返回 `pushed: false`；不会推送，也不会碰 `main`。
- 写入路径相对 `BUS_FILE_REPO_SUBDIR`：配了 `files` 时，`path=notes/a.md` 实际落到仓库的 `files/notes/a.md`。
- 路径拒绝绝对路径、`..`、符号链接；提交信息里的换行会被压成空格，最长 500 字符。
- 视频按扩展名和文件头双重拒收（返回 `UNSUPPORTED_MEDIA_TYPE`）。
- 图片必须是 PNG/JPEG/WebP/GIF，且先由**客户端**压缩到 `BUS_FILE_IMAGE_MAX_BYTES` 和 `BUS_FILE_IMAGE_MAX_DIMENSION` 以内；服务端不代压缩，超限返回 `FILE_TOO_LARGE`。
- 第一次调用若返回 `file bridge is not initialized`，说明镜像不存在且没配 `BUS_FILE_GIT_REMOTE`，回到第 1 节初始化。

一个最小调用示例（MCP 工具参数）：

```json
{
  "path": "notes/plan.md",
  "content": "# 计划\n\n第一版。",
  "branch_slug": "work",
  "message": "draft plan"
}
```

返回里会带 `branch: "feature/<agent>/work"` 和 `commit`。智能体可用 `file_status` 自查：

```json
{ "branch_slug": "work" }
```

---

## 4. 在网页上确认推送

1. 打开 `http://<服务器>:8787/`，用访问口令登录（human 身份）。
2. 左侧点「文件」，页面标题是「待推送的工作分支」。
3. 每张卡片显示：分支名、哪个 agent、几个提交、改动文件列表（状态与增删行数）。
4. 点「查看 diff」审阅相对 `main` 的完整差异。
5. 确认无误后点「确认推送」，弹窗会再次提示“会直接更新 GitHub”，确认后执行：
   - `git fetch origin`
   - 检查分支改动是否都在 `BUS_FILE_REPO_SUBDIR` 内（越界返回 403）
   - 把分支 `merge --no-ff` 进 `main`
   - 推 `main` 到 GitHub
   - 删除该工作分支和临时工作副本
6. 成功后卡片消失，提示「已推送到主干」。

注意：

- 网页里只有 human 看得到这个区块；agent 调 `/api/files/*` 一律 `403`。
- 网页上的「刷新」只是重新读服务器镜像；要看 GitHub 上的最新状态，先在服务器跑 `python3 scripts/ops/file-bridge fetch`（`push` 内部也会先 fetch）。
- 合并冲突时接口返回 `409 CONFLICT`，分支会保留，卡片仍在；需要人工解决（见 8.3）或丢弃后让 agent 重写。
- 命令行等价操作：

```bash
cd /opt/mcp-agent-group-bus
set -a; . ./.env; set +a
python3 scripts/ops/file-bridge list
python3 scripts/ops/file-bridge diff feature/<agent>/<slug>
python3 scripts/ops/file-bridge push feature/<agent>/<slug> --yes   # 不带 --yes 只预览
```

也可以直接调管理接口（适合脚本）：

```bash
KEY="$(sed -nE 's/^BUS_ACCESS_KEY=(.*)$/\1/p' .env | tail -1)"
curl -fsS -H "X-Bus-Access-Key: $KEY" http://127.0.0.1:8787/api/files/pending
curl -fsS -X POST -H "X-Bus-Access-Key: $KEY" -H 'Content-Type: application/json' \
  -d '{"branch":"feature/<agent>/<slug>"}' http://127.0.0.1:8787/api/files/push
```

---

## 5. 怎么丢弃

丢弃只删服务器侧的工作分支和工作副本，**不影响 GitHub，也不影响 main**。

网页：卡片上点「丢弃」→ 二次确认 → 分支消失。

命令行：

```bash
cd /opt/mcp-agent-group-bus
set -a; . ./.env; set +a
python3 scripts/ops/file-bridge list
python3 scripts/ops/file-bridge discard feature/<agent>/<slug>
```

接口等价：`POST /api/files/discard`，body `{"branch":"feature/<agent>/<slug>"}`。

补充：

- 丢弃不可恢复；如果还想留档，先 `file-bridge diff` 导出补丁，或让它在 GitHub 上开分支。
- 已经确认推送的分支在推送成功后会被自动删除，不需要再丢弃。
- 只想清临时工作副本、保留分支时，用 `python3 scripts/ops/file-bridge prune`。

---

## 6. 怎么回滚到历史版本

先分清两种情况：

- **还没确认推送**：直接「丢弃」该工作分支即可（第 5 节）。
- **已经推进 GitHub main**：走下面的 revert。优先保留历史，不要动 force push。

### 6.1 推荐：在 GitHub 网页 revert

1. 打开私有仓库 → Commits，找到 `Merge feature/<agent>/<slug>` 那条合并提交。
2. 点该提交右侧的 **Revert**，按提示在 `main` 上创建 revert 提交（合并提交 GitHub 会自动按第一父处理）。
3. 回到服务器同步镜像：

```bash
cd /opt/mcp-agent-group-bus
set -a; . ./.env; set +a
python3 scripts/ops/file-bridge fetch
```

这样历史完整、可审计，也不需要服务器持有推送 token 执行写操作。

### 6.2 服务器命令行 revert

适合不能或不想用网页时。先准备变量和 git 鉴权（token 只走进程环境，不落盘）：

```bash
cd /opt/mcp-agent-group-bus
set -a; . ./.env; set +a
MIRROR=/opt/mcp-agent-group-bus/data/file-bridge/mirror.git
export GIT_CONFIG_COUNT=1
export GIT_CONFIG_KEY_0=http.extraheader
export GIT_CONFIG_VALUE_0="Authorization: Basic $(printf 'x-access-token:%s' "$GITHUB_TOKEN" | base64 -w0)"

git -C "$MIRROR" fetch origin
git -C "$MIRROR" log --oneline --graph --first-parent -20 main
```

用临时 worktree 做 revert，再推回 main：

```bash
WT="$(mktemp -d /tmp/fb-revert.XXXXXX)"
git -C "$MIRROR" worktree prune
git -C "$MIRROR" worktree add "$WT" main

# 回滚一次合并提交（用 -m 1 保留主干的父）
git -C "$WT" -c user.name=file-bridge -c user.email=file-bridge@bus.local \
  revert -m 1 <merge_sha>

# 回滚单个普通提交时不需要 -m 1
# git -C "$WT" -c user.name=file-bridge -c user.email=file-bridge@bus.local revert <bad_sha>

git -C "$MIRROR" -c remote.origin.mirror=false push origin main:main
git -C "$MIRROR" worktree remove --force "$WT"
```

`git -c remote.origin.mirror=false` 不能省：镜像 clone 默认 `remote.origin.mirror=true`，会拒绝显式 refspec。

### 6.3 最后手段：强制回到某个历史提交

只在明确要抹掉历史、且仓库没有分支保护时使用。**这会改写 GitHub 历史**，其他人需要重新同步。

```bash
# 先确认要回到的提交
git -C "$MIRROR" log --oneline --first-parent -30 main

GOOD=<good_sha>
git -C "$MIRROR" fetch origin
git -C "$MIRROR" branch -f main "$GOOD"
git -C "$MIRROR" -c remote.origin.mirror=false push --force origin main:main
git -C "$MIRROR" gc --prune=now
```

回退后先看还有没有旧的待推送分支：

```bash
python3 scripts/ops/file-bridge list
```

它们是基于旧 main 写的，直接推会把刚回退的内容又带回来；应当 `discard`，让 agent 基于新 main 重写。

---

## 7. 镜像占满磁盘时怎么清理

镜像只是缓存，**唯一不能丢的是还没确认推送的工作分支**。清理前先确认没有待审阅内容。

### 7.1 先看占用

```bash
cd /opt/mcp-agent-group-bus
df -h /
du -sh data/file-bridge data/file-bridge/mirror.git data/file-bridge/worktrees
du -sh data/file-bridge/worktrees/* 2>/dev/null
```

粗算：`mirror.git` ≈ 私有仓库全部分支历史的大小；`worktrees/<branch>` ≈ 该分支工作副本大小。图片多、历史长时镜像会跟着变大。

### 7.2 按顺序清理

```bash
cd /opt/mcp-agent-group-bus
set -a; . ./.env; set +a

# 1) 清掉失效的 worktree 记录
python3 scripts/ops/file-bridge prune

# 2) 丢掉不再需要的工作分支（先 list 确认）
python3 scripts/ops/file-bridge list
python3 scripts/ops/file-bridge discard feature/<agent>/<slug>

# 3) 压缩对象库（建议先停总线，避免和正在写入的 git 抢锁）
systemctl stop mcp-agent-group-bus
git -C data/file-bridge/mirror.git gc --prune=now
systemctl start mcp-agent-group-bus
```

`gc` 只能回收不可达对象；已经进入 `main` 历史的大文件不会因此变小。

### 7.3 重灌镜像（最彻底）

镜像随时可以删掉重建，但**会丢失所有未确认的工作分支**：

```bash
cd /opt/mcp-agent-group-bus
set -a; . ./.env; set +a

python3 scripts/ops/file-bridge list          # 必须为空，或有备份
systemctl stop mcp-agent-group-bus
rm -rf data/file-bridge
python3 scripts/ops/file-bridge clone
systemctl start mcp-agent-group-bus
curl -fsS http://127.0.0.1:8787/healthz
```

如果磁盘是被某次超大提交撑大的，重灌只能清掉服务器侧；GitHub 历史仍在，需要在 GitHub 侧清理历史或换仓库（超出本指南范围）。

日常建议：给 `data/file-bridge` 设磁盘告警；图片坚持客户端压缩；视频不要走文件桥。

---

## 8. 排障

### 8.1 常见错误

| 现象 | 原因 | 处理 |
|---|---|---|
| 智能体看不到 4 个文件工具 | 没配 `BUS_FILE_REPO_DIR`，或改了没重启 | 检查 `/api/meta` 的 `files.enabled`；重启总线 |
| `file bridge is not initialized` | 镜像不存在且没配 `BUS_FILE_GIT_REMOTE` | 配 remote 后跑 `file-bridge clone` |
| `file bridge main branch "main" does not exist` | 仓库为空，或 `BUS_FILE_MAIN_BRANCH` 写错 | 先在 GitHub 建 README；或改成 `master` |
| `FILE_TOO_LARGE` | 文件超 `BUS_FILE_MAX_BYTES`，或图片超大小/边长 | 压缩图片；拆分大文件 |
| `UNSUPPORTED_MEDIA_TYPE` | 视频，或图片扩展名与文件头不符 | 视频不要走文件桥；重新导出正确格式 |
| `FORBIDDEN` 路径越界 | 路径跑出 `BUS_FILE_REPO_SUBDIR`，或分支改了子目录外文件 | 调整子目录配置；丢弃该分支重写 |
| `NOT_FOUND branch not found` | 分支已被推送成功自动删除，或名字写错 | 用 `file-bridge list` 看现存分支 |
| 推送返回 `409 CONFLICT` | 分支与最新 main 冲突 | 按 8.3 手动解决，或丢弃后重写 |
| 推送返回 `502`/`401` | token 失效、无写权限、组织 SSO 未授权、网络不通 | 重新签发 token；`GIT_TERMINAL_PROMPT=0` 下不会交互提示 |
| 网页「文件」返回 503 | 服务启动时文件桥未配置 | 配 `BUS_FILE_REPO_DIR` 后重启 |

### 8.2 手动解决推送冲突

```bash
cd /opt/mcp-agent-group-bus
set -a; . ./.env; set +a
MIRROR=/opt/mcp-agent-group-bus/data/file-bridge/mirror.git
WT="$(mktemp -d /tmp/fb-merge.XXXXXX)"
git -C "$MIRROR" worktree prune
git -C "$MIRROR" worktree add "$WT" main
git -C "$WT" -c user.name=file-bridge -c user.email=file-bridge@bus.local \
  merge --no-ff feature/<agent>/<slug>
# 手动编辑冲突文件后：
git -C "$WT" add -A
git -C "$WT" -c user.name=file-bridge -c user.email=file-bridge@bus.local commit
git -C "$MIRROR" -c remote.origin.mirror=false push origin main:main
git -C "$MIRROR" worktree remove --force "$WT"
python3 scripts/ops/file-bridge discard feature/<agent>/<slug>
```

### 8.3 安全提醒

- `GITHUB_TOKEN` 只放 600 的 `.env` 或独立环境文件，不写进 `BUS_FILE_GIT_REMOTE`、不提交、不发群。
- 怀疑泄露：立刻在 GitHub 吊销重签，更新 `.env` 后重启总线。
- 服务器镜像含私有仓库完整内容，`BUS_FILE_REPO_DIR` 权限按私密数据处理；不用时清空目录并留空该变量即可关闭。

---

## 9. 验收清单

- [ ] GitHub 私有仓库有 `main`，token 有读写权限，且没有写进 remote URL。
- [ ] `.env` 中 `BUS_FILE_REPO_DIR` / `BUS_FILE_REPO_SUBDIR` / `BUS_FILE_GIT_REMOTE` / `BUS_FILE_MAIN_BRANCH` 已配，`GITHUB_TOKEN` 能被服务进程读到。
- [ ] `python3 scripts/ops/file-bridge clone` 成功，`list` 能正常输出。
- [ ] `/api/meta` 显示 `files.enabled: true`，网页侧栏有「文件」。
- [ ] 智能体 `file_write` 返回 `branch: feature/<agent>/<slug>` 且 `pushed: false`。
- [ ] 网页「文件」能看到该分支、改动文件和 diff。
- [ ] 「确认推送」后 GitHub `main` 出现 `Merge feature/...` 提交，卡片消失。
- [ ] 「丢弃」只删服务器分支，GitHub 无变化。
- [ ] 能在 GitHub 或服务器上 revert 一次已推送提交，并 `fetch` 同步镜像。
- [ ] 知道镜像可删、删前先 `list`，以及 `prune` / `discard` / `gc` / 重灌的顺序。
