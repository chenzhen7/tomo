import * as React from "react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"

/** 角色命名对话框：新建/重命名共用。onSubmit 返回 Promise，失败由调用方 toast */
export function CharacterNameDialog({
  open,
  onOpenChange,
  title,
  initialName = "",
  onSubmit,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  initialName?: string
  onSubmit: (name: string) => Promise<void>
}) {
  const [name, setName] = React.useState(initialName)
  const [pending, setPending] = React.useState(false)

  // 每次打开重置为当前值（render 期间调整 state，避免 effect 内同步 setState）
  const [prevOpen, setPrevOpen] = React.useState(open)
  if (open !== prevOpen) {
    setPrevOpen(open)
    if (open) setName(initialName)
  }

  const submit = async () => {
    const trimmed = name.trim()
    if (!trimmed || pending) return
    setPending(true)
    try {
      await onSubmit(trimmed)
      onOpenChange(false)
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="角色名，如：芙宁娜"
            autoFocus
          />
          <DialogFooter className="mt-4">
            <Button type="submit" disabled={!name.trim() || pending}>
              确定
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
