# syntax=docker/dockerfile:1.7

FROM node:22-bookworm-slim AS build
WORKDIR /app

# 国内构建用 npmmirror；better-sqlite3 优先用预编译包，缺失时用这里的工具链编译
ENV npm_config_registry=https://registry.npmmirror.com
# 构建阶段的 Debian 软件包默认走官方源；国内构建可传 --build-arg APT_MIRROR=<镜像站>
ARG APT_MIRROR=deb.debian.org
RUN if [ -f /etc/apt/sources.list.d/debian.sources ]; then \
        sed -i "s|deb.debian.org|${APT_MIRROR}|g" /etc/apt/sources.list.d/debian.sources; \
    fi \
    && apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json .npmrc ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime
WORKDIR /app

# 文件桥需要 git；token 只在运行时通过环境变量传入，不写进镜像
RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY web ./web
COPY AGENTS.md ./AGENTS.md

# 以非 root 运行；data 目录需要可写
RUN mkdir -p /app/data && chown -R node:node /app
USER node

EXPOSE 8787
VOLUME ["/app/data"]

# 支持 http/https（设置了 BUS_TLS_CERT 时走 https）；自签证书跳过校验仅用于本机探活
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
    CMD node -e "const tls=!!process.env.BUS_TLS_CERT;import(tls?'node:https':'node:http').then(m=>{const p=process.env.BUS_PORT||8787;m.get({host:'127.0.0.1',port:p,path:'/healthz',rejectUnauthorized:false},r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))})"

CMD ["node", "dist/cli.js", "--transport", "http"]
