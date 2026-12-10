/**
 * load-env.mjs — 本地配置读取（构建/发版脚本共用）。
 *
 * 优先级：真实环境变量 > repo 根 .env > .env.defaults（不覆盖已存在的环境变量）：
 *   - .env.defaults：无隐私的模板，入库
 *   - .env：敏感凭据 / 本机值（存储凭据、构建地址等），不入库（见 .gitignore）
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

export function loadEnv(repoRoot) {
  /** @type {Record<string, string>} */
  const values = {}
  for (const file of [".env.defaults", ".env"]) {
    const envPath = path.join(repoRoot, file)
    if (!fs.existsSync(envPath)) continue
    for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
      if (m) values[m[1]] = m[2].trim()
    }
  }
  for (const [k, v] of Object.entries(values)) {
    if (process.env[k] === undefined) process.env[k] = v
  }
}

/** repo 根（本文件在 scripts/ 下），不依赖 cwd——脚本从任意目录调用都能找到 .env */
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
