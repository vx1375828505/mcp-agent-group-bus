import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    testTimeout: 15000,
    hookTimeout: 15000,
    // 每个测试文件都会起 HTTP 服务 + SQLite；默认按 CPU 核数并发时，
    // 受限环境（CI/容器）里容易 EAGAIN。固定 4 个 worker 更稳。
    maxWorkers: 4,
  },
});
