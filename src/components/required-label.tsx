import type { ReactNode } from "react"

import { Label } from "@/components/ui/label"

/** 必填项标签：Label 是 flex+gap，星号必须与文字包在同一个子节点里才不会撑开间距 */
export function RequiredLabel({
  htmlFor,
  children,
}: {
  htmlFor: string
  children: ReactNode
}) {
  return (
    <Label htmlFor={htmlFor}>
      <span>
        {children}
        <span aria-hidden="true" className="ml-0.5 text-destructive">
          *
        </span>
      </span>
    </Label>
  )
}
