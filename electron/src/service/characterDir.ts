import path from "node:path"

/**
 * 角色私有目录：userData/characters/<id>（内嵌音频与头像的根目录）。
 * 全项目唯一的内嵌定位符解析入口，禁止在别处手拼 charactersRoot + String(id)。
 */
export function characterDir(charactersRoot: string, id: number): string {
  return path.join(charactersRoot, String(id))
}
