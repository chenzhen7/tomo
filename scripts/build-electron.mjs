/**
 * 打包 Electron 主进程与 preload：
 *   electron/src/main.ts           → electron/main.cjs
 *   electron/src/preload.ts        → electron/preload.cjs
 *   electron/src/player-preload.ts → electron/player-preload.cjs
 *   electron/src/pet-preload.ts    → electron/pet-preload.cjs
 *   electron/src/chat-preload.ts   → electron/chat-preload.cjs
 *   electron/src/quick-chat-preload.ts → electron/quick-chat-preload.cjs
 * 用法：node scripts/build-electron.mjs [--watch]
 */
import { build, context } from "esbuild"

import { defineValues } from "./build-env.mjs"

const watch = process.argv.includes("--watch")

/** electron、better-sqlite3 与 electron-updater 为运行时外部依赖，不打进 bundle */
const options = {
  entryPoints: [
    "electron/src/main.ts",
    "electron/src/preload.ts",
    "electron/src/player-preload.ts",
    "electron/src/pet-preload.ts",
    "electron/src/chat-preload.ts",
    "electron/src/quick-chat-preload.ts",
  ],
  outdir: "electron",
  outExtension: { ".js": ".cjs" },
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  minify: !watch,
  external: ["electron", "better-sqlite3", "electron-updater"],
  // 市场地址 / 更新源（与渲染进程同一份，见 scripts/build-env.mjs）
  define: defineValues,
  logLevel: "info",
}

if (watch) {
  const ctx = await context(options)
  await ctx.watch()
  console.log("[build-electron] watching…")
} else {
  await build(options)
}
