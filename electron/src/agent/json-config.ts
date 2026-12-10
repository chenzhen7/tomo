import fs from "node:fs"
import path from "node:path"

/**
 * 读取顶层为对象的 JSON。文件不存在视为空对象；损坏或顶层类型不符抛错——
 * 与 JsonHooksAdapter 同一语义，绝不擅自覆盖用户配置。
 */
export function readJsonObject(filePath: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"))
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    throw new Error("配置顶层不是对象")
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {}
    throw new Error(
      `无法解析 ${filePath}：${e instanceof Error ? e.message : String(e)}`,
      { cause: e },
    )
  }
}

export function writeJsonObject(filePath: string, data: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2))
}
