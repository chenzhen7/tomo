/**
 * 构建期配置的唯一事实源：市场地址与更新源。
 *
 * vite.config.ts（渲染进程）、vitest.config.ts（测试）与 scripts/build-electron.mjs（主进程）
 * 共用同一份解析逻辑，避免三个入口各写一遍 define 后漂移。
 *
 * 真实环境变量优先（CI 用这个）；本机可从 repo 根 `.env` 读取（不入库，模板见 `.env.defaults`）。
 */
import { loadEnv, REPO_ROOT } from "./load-env.mjs"

loadEnv(REPO_ROOT)

const marketBaseUrl = process.env.MARKET_BASE_URL?.trim()
const updateBaseUrl = process.env.UPDATE_BASE_URL?.trim()

/** 市场/落地页站点地址。默认官方；fork 用 MARKET_BASE_URL 覆盖。 */
export const MARKET_BASE_URL = marketBaseUrl || "https://tomo.vocallabs.cn"

/** 更新源（electron-updater generic 前缀）。默认空 = 此构建不检查更新。 */
export const UPDATE_BASE_URL = updateBaseUrl || ""

/** 交给 Vite / esbuild 的 define 表。 */
export const defineValues = {
  __MARKET_BASE_URL__: JSON.stringify(MARKET_BASE_URL),
  __UPDATE_BASE_URL__: JSON.stringify(UPDATE_BASE_URL),
}
