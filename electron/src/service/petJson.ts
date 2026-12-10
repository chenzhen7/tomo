/**
 * PetDex `pet.json` 的最小解析（格式依据：docs/contracts/PetDex宠物包格式.md）。
 *
 * 单独成文件是因为它有**两个消费者**：`CharacterArchiveService`（从包导入身体段）
 * 与 `PetdexLibraryService`（列本机已安装的宠物）。**解析只能有一份**——两份实现
 * 会在"什么算一个有名字的宠物"上悄悄分叉，表现为列表里显示的名字与导入后的角色名不同。
 */

/** 解析 pet.json 字节；非法 JSON 明确拒绝（不猜、不兜底） */
export function parseBodyJson(raw: Uint8Array): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(raw))
  } catch (e) {
    throw new Error(`pet.json 解析失败：${e instanceof Error ? e.message : e}`, {
      cause: e,
    })
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("pet.json 不是一个对象")
  }
  return parsed as Record<string, unknown>
}

/**
 * 从 pet.json 里取角色名。PetDex 官方未定义 pet.json schema，野外字段名不统一
 * （官方文档用 name/slug，Codex 的 loader 用 displayName/id），故按序兜住第一个非空字符串。
 */
export function pickPetName(petJson: Record<string, unknown>): string | null {
  for (const key of ["name", "displayName", "slug"]) {
    const v = petJson[key]
    if (typeof v === "string" && v.trim()) return v.trim()
  }
  return null
}
