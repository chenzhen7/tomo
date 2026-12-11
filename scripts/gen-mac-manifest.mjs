/**
 * 生成 macOS 更新清单（release/mac-latest.json）。
 *
 * macOS 无法用 Squirrel.Mac 自更新（ad-hoc 签名），客户端只读版本号与两个下载页地址，
 * 用户选择官网或 GitHub 后在浏览器下载、手动安装。
 * CI 在 macOS 打包后调用；发布时随 dmg 一起上传到更新源。
 */
import fs from "node:fs"
import path from "node:path"

import { MARKET_BASE_URL } from "./build-env.mjs"
import { REPO_ROOT } from "./load-env.mjs"

if (!process.env.UPDATE_BASE_URL?.trim()) {
  throw new Error("UPDATE_BASE_URL 未配置，无法生成 macOS 更新清单")
}

const pkg = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")
)
const { version } = pkg
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  throw new Error(`package.json version 非法：${version}`)
}

const repo = pkg.repository?.url
if (typeof repo !== "string" || !repo) {
  throw new Error("package.json 缺少 repository.url，无法生成 GitHub 下载地址")
}
// repository.url 形如 git+https://github.com/<owner>/<repo>.git
const repoUrl = repo.replace(/^git\+/, "").replace(/\.git$/, "")
if (!/^https?:\/\//.test(repoUrl)) {
  throw new Error(`repository.url 不是 http(s) 地址：${repo}`)
}
if (!/^https?:\/\//.test(MARKET_BASE_URL)) {
  throw new Error(`MARKET_BASE_URL 不是 http(s) 地址：${MARKET_BASE_URL}`)
}

const manifest = {
  version,
  downloadUrl: {
    website: MARKET_BASE_URL,
    github: `${repoUrl}/releases/tag/v${version}`,
  },
}
fs.writeFileSync(
  path.join(REPO_ROOT, "release", "mac-latest.json"),
  `${JSON.stringify(manifest, null, 2)}\n`
)
console.log("[mac-manifest] 已生成 release/mac-latest.json：", manifest)
