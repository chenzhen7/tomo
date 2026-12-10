import { createPortal } from "react-dom"
import { Toaster } from "sonner"

/**
 * 弹层（Dialog / Select / Menu…）都 portal 到 document.body，而 `.window-frame` 是
 * `position: fixed`，本身形成层叠上下文：Toaster 留在窗口树里时 z-index 再大也压不住
 * body 上的弹层，错误提示会被弹窗盖住。因此同样 portal 到 body，与弹层同级。
 */
export function AppToaster() {
  return createPortal(
    <Toaster
      richColors
      position="bottom-right"
      offset={{
        right: 12,
        bottom: 12,
      }}
    />,
    document.body
  )
}
