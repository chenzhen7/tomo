import * as React from "react"

import { ArrowRight01Icon, Folder01Icon, RefreshIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import { PetPreview } from "@/components/pet-preview"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { backend, toastError } from "@/lib/backend"
import { PETDEX_SOURCE_LABEL, type PetdexSource } from "@/lib/types"
import type { InstalledPetView } from "@/lib/types"

/** 用户选了什么：本机已装的一只，或者"从文件挑"（后者由主进程弹文件对话框） */
export type PetPick =
  | { kind: "installed"; source: PetdexSource; slug: string }
  | { kind: "file" }

/** 弹窗行高仅 40×40 CSS px：按单帧 96px × 8 列限宽解码，避免并发全分辨率解码全部已装宠物 */
const INSTALLED_PET_DECODE_WIDTH = 768

function InstalledPetRow({
  pet,
  busy,
  onSelect,
}: {
  pet: InstalledPetView
  busy: boolean
  onSelect: () => void
}) {
  const ref = React.useRef<HTMLLIElement>(null)
  const [nearView, setNearView] = React.useState(false)

  React.useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNearView(true)
          observer.disconnect()
        }
      },
      { rootMargin: "120px" },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  return (
    <li ref={ref}>
      <button
        type="button"
        disabled={busy}
        onClick={onSelect}
        className="flex w-full cursor-pointer items-center gap-3 rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
      >
        {nearView ? (
          <PetPreview
            sheetUrl={pet.sheetUrl}
            name={pet.name}
            animate
            decodeWidth={INSTALLED_PET_DECODE_WIDTH}
            className="size-10"
          />
        ) : (
          <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground select-none">
            {pet.name.slice(0, 1)}
          </div>
        )}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium">{pet.name}</span>
          <span className="truncate text-xs text-muted-foreground">{pet.slug}</span>
        </span>
        {/* 两个根里的同名宠物会各占一行、并排出现——标签是它们唯一的区别 */}
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
          {PETDEX_SOURCE_LABEL[pet.source]}
        </span>
      </button>
    </li>
  )
}

/**
 * 「添加宠物 / 更换宠物」弹窗。
 *
 * 两条来源并排摆着（这是决策 34 恢复弹窗的理由——两条路取出的**是**不同的东西，
 * 不像当初撤掉它时那样"取出的字节完全相同"）：上面是本机已安装的 PetDex 宠物，
 * 下面是包文件。底部一行指路 PetDex 网站。
 *
 * **列表只负责列，不负责判合格**（决策 36）：读不出 pet.json 的目录照样在列表里，
 * 名字退回目录名；缩略图解不开就退成首字占位。真正的报错发生在用户点它的那一刻，
 * 由主进程原样抛回来——扫描阶段预判等于把校验规则复制一份到这里，两份迟早分叉。
 */
export function AddPetDialog({
  open,
  onOpenChange,
  onPick,
  busy,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 用户做了选择。弹窗自己先关（文件对话框要在它后面弹，两层对话框叠着很怪） */
  onPick: (pick: PetPick) => void
  /** 正在写入身体段：期间锁住列表，避免连点两只 */
  busy: boolean
}) {
  const [pets, setPets] = React.useState<InstalledPetView[] | null>(null)
  /** 「刷新」按钮转不转。开窗那一次不转：列表位置上已经写着「正在扫描…」了 */
  const [refreshing, setRefreshing] = React.useState(false)
  const [scanError, setScanError] = React.useState<string | null>(null)
  /** 每 +1 触发一次重扫（开窗时靠 open 变化触发，按钮靠它） */
  const [scanSeq, setScanSeq] = React.useState(0)

  /**
   * 每次打开都重扫：用户是**在 tomo 之外**跑 `npx petdex install <slug>` 的，
   * 不重扫就看不见刚装的那只。刷新按钮走同一条路。
   *
   * setState 一律发生在 promise 回调里（不在 effect 体内同步调）——后者会引发级联渲染，
   * 也是 react-hooks 明令禁止的写法。重开时**不清空旧列表**：让上一次的结果留在屏幕上
   * 比闪一下空白好，反正扫完就替换。
   */
  React.useEffect(() => {
    if (!open) return
    let cancelled = false
    backend()
      .listInstalledPets()
      .then((list) => {
        if (cancelled) return
        setPets(list)
        setScanError(null)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        console.error("[add-pet] 扫描已安装宠物失败:", err)
        setScanError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!cancelled) setRefreshing(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, scanSeq])

  const pick = (p: PetPick) => {
    onOpenChange(false)
    onPick(p)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>添加宠物</DialogTitle>
          <DialogDescription>
            兼容 Codex、PetDex , 自动扫描本机已安装的宠物包。
          </DialogDescription>
        </DialogHeader>

        {/* ---- 已安装的宠物 ---- */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs font-medium text-muted-foreground">本机已安装</span>
            <Button
              variant="ghost"
              size="sm"
              disabled={refreshing}
              onClick={() => {
                setRefreshing(true)
                setScanSeq((n) => n + 1)
              }}
              title="装完新宠物后点这里——扫描只认磁盘，不认时间"
            >
              <HugeiconsIcon
                icon={RefreshIcon}
                className={refreshing ? "size-4 animate-spin" : "size-4"}
              />
              刷新
            </Button>
          </div>

          {scanError !== null ? (
            <p className="rounded-xl border border-destructive/40 px-3 py-2.5 text-xs leading-relaxed text-destructive">
              扫描失败：{scanError}
            </p>
          ) : pets === null ? (
            <p className="px-1 py-3 text-xs text-muted-foreground">正在扫描…</p>
          ) : pets.length === 0 ? (
            <PetdexGuide />
          ) : (
            <>
              <ul className="-mx-1 flex max-h-64 flex-col gap-0.5 overflow-y-auto p-1">
                {pets.map((p) => (
                  <InstalledPetRow
                    key={`${p.source}/${p.slug}`}
                    pet={p}
                    busy={busy}
                    onSelect={() => pick({ kind: "installed", source: p.source, slug: p.slug })}
                  />
                ))}
              </ul>
              <PetdexHint />
            </>
          )}
        </div>

        {/* ---- 包文件 ---- */}
        <div className="flex flex-col gap-2 border-t border-border pt-4">
          <Button  disabled={busy} onClick={() => pick({ kind: "file" })}>
            <HugeiconsIcon icon={Folder01Icon} className="size-4" />
            从文件选择（宠物包 .zip）
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/**
 * 一只都没扫到时的**主文案**：这是新用户最可能撞上的状态（没装过 PetDex CLI，
 * 也没在 Codex 里生成过宠物），所以它必须把完整路径写清楚，而不是只留一个链接。
 */
function PetdexGuide() {
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-dashed border-border px-3 py-3 text-xs leading-relaxed text-muted-foreground">
      <span className="font-medium text-foreground">本机还没有已安装的宠物</span>
        <span>
          去 PetDex 画廊挑一只 ——{" "}
          <button
            type="button"
            className="cursor-pointer text-primary underline-offset-4 hover:underline"
            onClick={() => backend().openPetdexGallery().catch(toastError("打开 PetDex"))}
          >
            打开 petdex.dev
          </button>
        </span>
        
    </div>
  )
}

/** 扫到了宠物时的一行指路：不重复完整步骤，只说明「还有别处可去」 */
function PetdexHint() {
  return (
    <p className="px-1 text-xs text-muted-foreground">
      没找到想要的？{" "}
      <button
        type="button"
        className="inline-flex cursor-pointer items-center gap-0.5 text-primary underline-offset-4 hover:underline"
        onClick={() => backend().openPetdexGallery().catch(toastError("打开 PetDex"))}
      >
        去 PetDex 画廊挑一只
        <HugeiconsIcon icon={ArrowRight01Icon} className="size-3" />
      </button>
      <span className="ml-1">（装好后点「刷新」）</span>
    </p>
  )
}
