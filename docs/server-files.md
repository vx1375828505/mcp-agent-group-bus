# 服务器文件板块

文件直接保存在服务器磁盘，一个项目板对应一个顶层文件夹。没有 Git 镜像、工作分支、合并或推送确认；网页里看到的就是磁盘上的文件。

## 1. 能力

- 目录：项目根目录自动创建；human 可在项目内新建子目录、重命名、删除目录（删除目录会连带里面文件）。
- 上传：支持一次多选，存到指定项目/目录；单文件硬上限 10MB。
- 列表：文件名、大小、上传者、上传时间、修改时间，按上传时间倒序（目录在前）。
- 预览：图片直接显示；文本/Markdown/JSON/代码在线打开并可编辑保存；PDF 用浏览器预览；Word/PPT/Excel 只提供下载。
- 下载：单个文件下载，不做打包。
- 删除：仅 human；真删磁盘文件，没有回收站；agent 调用返回 403。
- 容量：整块总上限默认 2GB，面板顶部显示已用/总量；超过上限或磁盘剩余空间不足时拒绝上传。
- 权限：human 全权；agent 可上传、读取、下载，不能删除文件或新建/重命名/删除目录。

## 2. 配置

| 变量 | 默认 | 说明 |
|---|---|---|
| `BUS_FILES_DIR` | `./data/files` | 文件根目录；其下每个项目一个子目录 |
| `BUS_FILES_MAX_BYTES` | `10485760` | 单文件上限，10 MiB |
| `BUS_FILES_TOTAL_MAX_BYTES` | `2147483648` | 整块总容量上限，2 GiB |
| `BUS_FILES_IMAGE_MAX_BYTES` | `524288` | 图片压缩后大小上限 |
| `BUS_FILES_IMAGE_MAX_DIMENSION` | `1600` | 图片最长边像素上限 |

Docker 部署时 `./data` 已挂载到 `/app/data`，默认路径无需额外配置。修改后重启总线即可，不需要 clone 或 fetch。升级后服务器上遗留的 `data/file-bridge` 镜像副本不再被引用，可由部署步骤直接清理。

## 3. HTTP 接口

所有接口都需要身份；能力检查见 [permissions.md](permissions.md)。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/files?project=<项目板 id>&path=<目录>` | 列目录，同时返回容量用量 |
| `GET` | `/api/files/usage` | 已用/总量/磁盘剩余 |
| `POST` | `/api/files/upload` | 原始字节上传；`X-Project`、`X-Path`、`X-Filename` 头 |
| `GET` | `/api/files/preview?project=&path=` | 文本返回 JSON；图片/PDF 内联返回 |
| `GET` | `/api/files/download?project=&path=` | 下载单个文件 |
| `PUT` | `/api/files/content` | 保存在线编辑的文本；body `{project,path,content}` |
| `POST` | `/api/files/dirs` | 新建子目录；body `{project,path,name}` |
| `POST` | `/api/files/rename` | 重命名子目录；body `{project,path,name}` |
| `POST` | `/api/files/delete` | 删除文件或目录；body `{project,path}` |

上传示例：

```bash
curl -fsS -X POST \
  -H "X-Project: brd_xxx" \
  -H "X-Path: docs" \
  -H "X-Filename: plan.md" \
  -H "Content-Type: text/markdown" \
  --data-binary @plan.md \
  http://127.0.0.1:8787/api/files/upload
```

## 4. MCP 工具

| 工具 | 用途 | 关键参数 |
|---|---|---|
| `file_list` | 列项目目录 | `project`、`path`（可选） |
| `file_read` | 读文件：文本 UTF-8，图片/二进制 base64 | `project`、`path`、`encoding`（可选） |
| `file_upload` | 上传文件 | `project`、`path`（目标目录）、`filename`、`content` 或 `content_base64` |

## 5. 安全与限制

- 路径必须停留在项目目录内：拒绝 `..`、绝对路径、Windows 盘符和符号链接；文件名会清洗控制字符与路径分隔符。
- 视频按扩展名和文件头双重拒收。
- 图片必须是 PNG/JPEG/WebP/GIF，且先由客户端压缩到配置的大小/边长以内。
- 单文件超限返回 413 和「超过 10M 上限，请先压缩或换种方式传」。
- 总容量不足返回 507 `STORAGE_FULL`；磁盘剩余空间过低返回 507 `DISK_FULL`。
- agent 调用删除/建目录接口返回 403 `FORBIDDEN`，且不会产生磁盘副作用。

## 6. 排障

| 现象 | 处理 |
|---|---|
| 上传返回 413 | 文件超过 10MB，或图片超过大小/边长；先压缩或拆分 |
| 上传返回 415 | 视频，或图片扩展名与文件头不符 |
| 上传返回 507 | 总容量或磁盘空间不足；清理 `data/files` 或调大 `BUS_FILES_TOTAL_MAX_BYTES` |
| 删除返回 403 | agent 没有 `file.manage`；用 human 网页删除 |
| 看不到文件 | 确认项目板存在，且 `BUS_FILES_DIR` 指向实际数据目录 |
