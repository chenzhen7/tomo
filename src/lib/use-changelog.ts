import { useEffect, useState } from "react"

import { backend, toastError } from "@/lib/backend"
import { errorText } from "@/lib/errors"
import type { ChangelogRelease } from "@/shared/changelog"

type ChangelogResult =
  | { status: "ready"; releases: ChangelogRelease[] }
  | { status: "error"; message: string }
  | { status: "unsupported" }

type ChangelogState = ChangelogResult | { status: "loading" }

export function useChangelog() {
  const [nonce, setNonce] = useState(0)
  const [result, setResult] = useState<{
    nonce: number
    state: ChangelogResult
  } | null>(null)

  useEffect(() => {
    let cancelled = false

    async function load() {
      try {
        const releases = await backend().getChangelog()
        if (cancelled) return
        setResult({
          nonce,
          state:
            releases === null
              ? { status: "unsupported" }
              : { status: "ready", releases },
        })
      } catch (err) {
        if (cancelled) return
        if (nonce > 0) {
          toastError("更新内容加载")(err)
        } else {
          console.error("[tomo] 更新内容加载失败", err)
        }
        setResult({
          nonce,
          state: { status: "error", message: errorText(err) },
        })
      }
    }

    void load()
    return () => {
      cancelled = true
    }
  }, [nonce])

  const state: ChangelogState =
    result?.nonce === nonce ? result.state : { status: "loading" }
  return { state, reload: () => setNonce((previous) => previous + 1) }
}
