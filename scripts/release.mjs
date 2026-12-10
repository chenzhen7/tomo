#!/usr/bin/env node
/**
 * scripts/release.mjs — 打一个发布提交与 tag，推送到远端。
 *
 * 只做本地可控的几步：校验分支与干净工作区 → 按最近 tag 计算版本 → bump + commit + tag → push。
 * 构建与创建 GitHub Release 由 CI 完成（.github/workflows/release.yml，推 tag 触发）。
 *
 * 版本以「最近一个 tag」为基准递增（tag 才是发布真相源）：
 *   最近 tag v3.4.0 → patch → 3.4.1 → 提交 chore: release v3.4.1 + 打 tag v3.4.1
 *
 * 用法：
 *   npm run release                  # patch（v3.4.0 → v3.4.1）
 *   npm run release -- minor         # minor（v3.4.0 → v3.5.0）
 *   npm run release -- major         # major（v3.4.0 → v4.0.0）
 *   npm run release -- 3.4.1         # 指定精确版本
 *   npm run release -- --skip-test   # 跳过单元测试
 *   npm run release -- --no-push     # 只提交与打 tag，不推远端
 */
import { execSync } from "node:child_process"
import { readFileSync } from "node:fs"
import path from "node:path"

import { REPO_ROOT } from "./load-env.mjs"

const REMOTE = "origin"
const BRANCH = "main"

const args = process.argv.slice(2)
const has = (flag) => args.includes(flag)
const noPush = has("--no-push")
const skipTest = has("--skip-test")
const bump = args.find((a) => !a.startsWith("--")) ?? "patch"

/** 继承 stdio 运行并返回（用于展示进度的命令） */
function run(cmd, opts = {}) {
  return execSync(cmd, { stdio: "inherit", ...opts })
}

/** 捕获输出的运行（用于读状态） */
function out(cmd) {
  return execSync(cmd, { encoding: "utf8" }).trim()
}

function fail(msg, hint) {
  console.error(`\n❌ ${msg}`)
  if (hint) console.error(hint)
  process.exit(1)
}

function pkgVersion() {
  return JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")).version
}

function semverInc(v, type) {
  const p = v.split(".").map(Number)
  if (p.length !== 3 || p.some((n) => Number.isNaN(n))) throw new Error(`非法版本号: ${v}`)
  const [maj, min, pat] = p
  if (type === "major") return `${maj + 1}.0.0`
  if (type === "minor") return `${maj}.${min + 1}.0`
  if (type === "patch") return `${maj}.${min}.${pat + 1}`
  throw new Error(`未知 bump 类型: ${type}`)
}

// 0. 必须在项目根目录（下面所有命令都按相对路径跑）
if (path.resolve(process.cwd()) !== REPO_ROOT) {
  fail(`请从项目根目录运行（当前: ${process.cwd()}）`)
}

// 1. 分支与工作区校验（干净工作区才能保证「一次发版 = 一个提交」）
const branch = out("git rev-parse --abbrev-ref HEAD")
if (branch !== BRANCH) fail(`必须在 ${BRANCH} 分支发版（当前: ${branch}）`)

const dirty = out("git status --porcelain")
if (dirty) {
  console.error("工作区有未提交改动，请先提交或暂存：\n")
  console.error(dirty.split("\n").map((l) => "  " + l).join("\n"))
  fail("发版前要求干净工作区")
}

// 2. 定版本号
let base
try {
  base = out("git describe --tags --abbrev=0").replace(/^v/, "")
} catch {
  base = pkgVersion()
  console.warn(`⚠️  未找到任何 tag，以 package.json 当前版本 ${base} 为基准`)
}

let next
try {
  if (/^\d+\.\d+\.\d+$/.test(bump)) {
    next = bump
  } else if (["patch", "minor", "major"].includes(bump)) {
    next = semverInc(base, bump)
  } else {
    throw new Error(`未知版本类型: ${bump}`)
  }
} catch (err) {
  fail(`${err.message}（支持 patch|minor|major 或精确版本如 3.4.1）`)
}

if (out(`git tag --list v${next}`)) fail(`tag v${next} 已存在，请检查是否已发布过`)

// 3. 单测放在 bump 之前：挂了就什么都不留
if (skipTest) {
  console.log("⏭ 跳过单元测试（--skip-test）")
} else {
  console.log("🧪 npm test …")
  try {
    run("npm test")
  } catch {
    fail("单元测试未通过，已中止（版本号未改动）")
  }
}

// 4. bump + commit + tag。目标版本已等于 package.json 时（首次公开版本）只补 tag
const tag = `v${next}`
if (next === pkgVersion()) {
  console.log(`\n📦 版本已是 ${next}，只创建 tag ${tag}\n`)
  run(`git tag -a ${tag} -m "${tag}"`)
} else {
  console.log(`\n📦 发布：${base} → ${next}（tag: ${tag}）\n`)
  try {
    run(`npm version ${next} -m "chore: release ${tag}"`)
  } catch {
    fail(`npm version ${next} 失败`, "\n如需手工收拾：git checkout -- package.json package-lock.json")
  }
}

// 5. 推送：tag 推上去才触发 CI 发版
if (noPush) {
  console.log(`\n⏸ 已按 --no-push 停在推送前。手工推送：\n  git push ${REMOTE} ${BRANCH}\n  git push ${REMOTE} ${tag}`)
} else {
  console.log(`⏫ 推送 ${BRANCH} 与 ${tag} …`)
  try {
    run(`git push ${REMOTE} ${BRANCH}`)
    run(`git push ${REMOTE} ${tag}`)
  } catch {
    fail(
      "推送失败（提交与 tag 已在本地）",
      `\n网络恢复后手工推：\n  git push ${REMOTE} ${BRANCH}\n  git push ${REMOTE} ${tag}`,
    )
  }
}

console.log(
  `\n🎉 已推送 ${tag}。CI 将构建安装包并创建 GitHub Release。\n` +
    `  进度：仓库的 Actions 页面（工作流 .github/workflows/release.yml）`,
)
