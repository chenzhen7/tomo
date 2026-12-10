import * as React from "react"

import { Folder01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import { PetNotice, PetStatePlayer } from "@/components/pet-state-player"
import { Button } from "@/components/ui/button"
import { backend, toastError } from "@/lib/backend"
import { usePetSheet } from "@/lib/use-pet-sheet"
import { PET_SHEET_COLUMNS, type PetState } from "@/shared/pet"
import type { CharacterInfo } from "@/lib/types"

/**
 * 规格里的「来源」是**格式的定义**，不是查出来的：tomo 的身体段按定义就是 PetDex 标准包
 * ——`pet.json` + `spritesheet.(webp|png)` 两个文件，名字与位置都由 PetDex 钉死
 * （`CharacterBodyService` 也只认这两个）。所以它对每只宠物都一样，说的不是"它从哪来"，
 * 而是"这个身体段是标准格式，别的 PetDex 消费端也读得懂"。
 */
const BODY_SOURCE = "PetDex 标准包"

/**
 * 角色详情页的「宠物形象」栏（默认栏）。
 *
 * 左宠物、右信息的那套（大预览 / 九态格子 / 四态各自的诚实）住在 `PetStatePlayer` 里，
 * 这里的职责只是**喂给它这一栏独有的三样东西**：
 * 「更换宠物」入口、图集规格表、以及无身体时那句必须说破的话。
 *
 * 图集规格（图集尺寸 / 网格 / 单帧 / 来源）只报**画得出来的事实**，全部从解码结果现算
 * ——几何的唯一裁判是渲染进程，而这些数字正是它判决时用的那几个。不用表格：这里没有需要
 * 对齐的行列，画上线框只是把四组「标签 → 值」装成一张数据表的样子。
 *
 * 「更换宠物」只在详情页有入口（决策 26），点开的是 `AddPetDialog`——两条来源并排：
 * 本机已安装的 PetDex 宠物，或包文件（角色包 .zip / PetDex zip）。两者都只覆盖身体段，
 * 音频绑定与激活状态一概不动。
 */
export function PetPanel({
  character,
  onPickBody,
}: {
  character: CharacterInfo
  /** 交给页面去做：它持有视图，换完要把新的 petSheetUrl / hasBody 写回去 */
  onPickBody: () => void
}) {
  const [previewState, setPreviewState] = React.useState<PetState>("idle")
  const sheetUrl = character.petSheetUrl
  // 规格与预览吃的是同一份 sheet：数字和画面对不上（卡上写着 1536×1872、画的却是别的）是不可能的
  const { sheet, error } = usePetSheet(sheetUrl)

  const hasBody = character.hasBody

  // 解出来才有得报，坏图时整块不出现（几何算不出来正是坏图的定义）
  const spec = sheet
    ? [
        {
          label: "图集尺寸",
          value: `${sheet.width} × ${sheet.height}`,
        },
        { label: "网格", value: `${PET_SHEET_COLUMNS} 列 × ${sheet.geo.rows} 行` },
        { label: "单帧", value: `${sheet.geo.frameW} × ${sheet.geo.frameH}` },
        { label: "来源", value: BODY_SOURCE },
      ]
    : null

  return (
    <PetStatePlayer
      sheetUrl={sheetUrl}
      name={character.name}
      state={previewState}
      onChange={setPreviewState}
      emptyAction={
        /* 按钮与指引是一组（gap-1.5）：后者是「不知道去哪找」的补充，
           不是第三个并列的选项。放在空框里而不是右侧信息块里——动作贴着它作用的对象 */
        <span className="flex flex-col items-center gap-1.5">
          <Button size="sm" onClick={onPickBody}>
            <HugeiconsIcon icon={Folder01Icon} className="size-4" />
            添加宠物
          </Button>
          <button
            type="button"
            className="cursor-pointer text-xs text-primary underline-offset-4 hover:underline"
            onClick={() => backend().openPetdexGallery().catch(toastError("打开 PetDex"))}
          >
            或去 PetDex 找一只 →
          </button>
        </span>
      }
      notice={
        /* 用户配了语音、点了「使用中」，却看不见宠物，不说破就是"坏了"（决策 22 的延伸）。
           解不开那一态由组件自己报原因，这里只答"为什么没有" */
        <PetNotice>
          没有宠物，<b className="font-medium text-foreground">桌面上不会出现这只角色</b>
          （语音仍然照常播）。
        </PetNotice>
      }
    >
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">宠物形象</h2>
        {/* 没有身体时入口在左边的框里，这里不再重复一个 */}
        {hasBody ? (
          <Button size="sm" onClick={onPickBody}>
            <HugeiconsIcon icon={Folder01Icon} className="size-4" />
            {error !== null ? "换一只" : "更换宠物"}
          </Button>
        ) : null}
      </div>

      {spec ? (
        <dl className="grid grid-cols-2 gap-x-8 gap-y-3">
          {spec.map((cell) => (
            <div key={cell.label} className="min-w-0">
              <dt className="text-xs text-muted-foreground">{cell.label}</dt>
              <dd className="truncate text-sm font-medium tabular-nums">{cell.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </PetStatePlayer>
  )
}
