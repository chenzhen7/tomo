import path from "path"

import { defineConfig } from "vitest/config"

import { defineValues } from "./scripts/build-env.mjs"

// 单元测试配置，独立于 vite.config.ts（构建配置保持干净）
// 无 DOM 需求：node 环境；测试约定：就近放置 *.test.ts，显式导入 vitest API
export default defineConfig({
  // 与 vite.config.ts 共用同一份构建期常量，测试里导入 urls.ts 不会因未定义而崩
  define: defineValues,
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  test: {
    environment: "node",
    include: ["**/*.test.ts"],
    exclude: ["**/node_modules/**", "dist", "release"],
  },
})
