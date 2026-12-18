import { PetAvatar } from "@/components/pet-avatar"
import type { PetBodyDescriptor } from "@/shared/pet"

/**
 * 顶栏左侧的角色头像：圆形图集首帧 + 主题色光环。
 * 顶栏原来只有两行文字，加一个头像让「在跟谁说话」一眼可辨。
 *
 * 走侧边栏同源的 96px 缩略图：若在这里另解整张图集（本机 4608×5616 约 100MB），
 * 点进角色的那一下就要等这次解码，而侧边栏早就画出来了。
 */
export function CharacterAvatar({
  sheetUrl,
  petBody,
  name,
}: {
  sheetUrl: string | null
  petBody?: PetBodyDescriptor | null
  name: string
}) {
  return (
    <div className="relative size-10 shrink-0 overflow-hidden rounded-full bg-card ring-2 ring-primary/50 ring-offset-2 ring-offset-background">
      <PetAvatar url={sheetUrl} petBody={petBody} name={name} />
    </div>
  )
}
