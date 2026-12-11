import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { groupChangelogChanges, type ChangelogChange } from "@/shared/changelog"

const groupColor = {
  new: "bg-stat-green",
  improve: "bg-stat-accent",
  fix: "bg-stat-warm",
  other: "bg-muted-foreground",
}

export function ChangelogEntries({ changes }: { changes: ChangelogChange[] }) {
  return (
    <div className="flex flex-col gap-2.5">
      {groupChangelogChanges(changes).map(({ kind, label, changes }) => (
        <div key={kind}>
          <div className="mb-1 flex items-center gap-1.5 text-xs font-medium tracking-[0.02em] text-muted-foreground">
            <span
              aria-hidden="true"
              className={cn("size-1.5 shrink-0 rounded-full", groupColor[kind])}
            />
            {label}
          </div>
          <ul className="flex list-none flex-col gap-[5px] pl-3.5" role="list">
            {changes.map((change, index) => (
              <li
                key={index}
                className="relative pl-3 text-sm leading-normal text-pretty wrap-anywhere"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "absolute top-2 left-0 size-1 rounded-full opacity-60",
                    groupColor[kind]
                  )}
                />
                {change.text}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}

export function ChangelogSkeleton() {
  return (
    <div role="status" className="flex flex-col gap-2.5">
      <span className="sr-only">正在加载更新内容</span>
      <div className="h-3 w-2/5 animate-pulse rounded-full bg-muted motion-reduce:animate-none" />
      <div className="h-3 w-4/5 animate-pulse rounded-full bg-muted motion-reduce:animate-none" />
      <div className="h-3 w-3/5 animate-pulse rounded-full bg-muted motion-reduce:animate-none" />
    </div>
  )
}

export function ChangelogNotice({
  message,
  reload,
}: {
  message: string
  reload: () => void
}) {
  return (
    <div className="flex min-w-0 items-start gap-2">
      <p
        role="status"
        className="min-w-0 py-1 text-sm wrap-anywhere text-muted-foreground"
      >
        {message}
      </p>
      <Button
        variant="ghost"
        size="sm"
        className="text-[13px] text-muted-foreground"
        onClick={reload}
      >
        重试
      </Button>
    </div>
  )
}
