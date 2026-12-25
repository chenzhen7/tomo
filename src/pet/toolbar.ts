import {
  BubbleChatIcon,
  PowerIcon,
  ViewOffIcon,
  VolumeHighIcon,
  VolumeOffIcon,
} from "@hugeicons/core-free-icons"

import type { PetToolbarAction, PetToolbarSettings } from "@/shared/pet"

import "./toolbar.css"

const HIDE_DELAY_MS = 420

function iconElement(icon: typeof BubbleChatIcon): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg"
  const svg = document.createElementNS(ns, "svg")
  svg.setAttribute("viewBox", "0 0 24 24")
  svg.setAttribute("fill", "none")
  svg.setAttribute("aria-hidden", "true")
  for (const [tag, attributes] of icon) {
    const element = document.createElementNS(ns, tag)
    for (const [key, value] of Object.entries(attributes)) {
      if (key === "key") continue
      element.setAttribute(
        key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`),
        String(value)
      )
    }
    svg.append(element)
  }
  return svg
}

function contains(rect: DOMRect, x: number, y: number): boolean {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
}

export function createPetToolbar(deps: {
  getBodyRect: () => DOMRect
  onVisibilityChange: () => void
  onError: (message: string) => void
}) {
  const element = document.createElement("div")
  element.id = "pet-toolbar"
  element.setAttribute("role", "toolbar")
  element.setAttribute("aria-label", "桌宠快捷操作")
  element.setAttribute("aria-hidden", "true")
  document.body.append(element)

  let settings: PetToolbarSettings | null = null
  let visible = false
  let over = false
  let busy = false
  let hideTimer: ReturnType<typeof setTimeout> | null = null

  function cancelHide() {
    if (hideTimer !== null) clearTimeout(hideTimer)
    hideTimer = null
  }

  function setVisible(next: boolean) {
    if (visible === next) return
    visible = next
    element.classList.toggle("visible", next)
    element.setAttribute("aria-hidden", String(!next))
    deps.onVisibilityChange()
  }

  function scheduleHide() {
    if (hideTimer !== null) return
    hideTimer = setTimeout(() => {
      hideTimer = null
      if (!over) setVisible(false)
    }, HIDE_DELAY_MS)
  }

  function makeButton(
    label: string,
    icon: typeof BubbleChatIcon,
    action: PetToolbarAction
  ) {
    const button = document.createElement("button")
    button.type = "button"
    button.dataset.action = action
    button.dataset.label = label
    button.setAttribute("aria-label", label)
    button.append(iconElement(icon))
    button.addEventListener("click", () => {
      const bridge = window.tomoPet
      if (!bridge || busy) return
      busy = true
      buttons.forEach((item) => {
        item.disabled = true
      })
      void bridge
        .toolbarAction(action)
        .then(updateSettings)
        .catch((error: unknown) => {
          const message = `桌宠操作失败：${error instanceof Error ? error.message : String(error)}`
          console.error("[pet] 悬停操作失败：", error)
          deps.onError(message)
        })
        .finally(() => {
          busy = false
          buttons.forEach((item) => {
            item.disabled = false
          })
        })
    })
    element.append(button)
    return button
  }

  const chat = makeButton("打开聊天", BubbleChatIcon, "chat")
  chat.classList.add("primary")
  const divider = document.createElement("span")
  divider.className = "toolbar-divider"
  divider.setAttribute("aria-hidden", "true")
  element.append(divider)
  const hidePet = makeButton("隐藏桌宠", ViewOffIcon, "hide-pet")
  const sound = makeButton("关闭声音", VolumeHighIcon, "toggle-sound")
  const closePet = makeButton("关闭宠物", PowerIcon, "close-pet")
  const buttons = [chat, hidePet, sound, closePet]

  function updateSettings(next: PetToolbarSettings) {
    if (
      settings &&
      settings.position === next.position &&
      settings.muted === next.muted
    ) {
      return
    }
    const prev = settings
    settings = next
    if (!prev || prev.position !== next.position) {
      element.dataset.position = next.position
      element.setAttribute(
        "aria-orientation",
        next.position === "bottom" ? "horizontal" : "vertical"
      )
      element.style.setProperty("--pet-toolbar-height", `${element.offsetHeight}px`)
    }
    if (!prev || prev.muted !== next.muted) {
      const label = next.muted ? "开启声音" : "关闭声音"
      sound.dataset.label = label
      sound.setAttribute("aria-label", label)
      sound.setAttribute("aria-pressed", String(next.muted))
      sound.replaceChildren(
        iconElement(next.muted ? VolumeOffIcon : VolumeHighIcon)
      )
    }
    deps.onVisibilityChange()
  }

  function hitTest(x: number, y: number): boolean {
    if (!visible || !settings) return false
    const rect = element.getBoundingClientRect()
    const body = deps.getBodyRect()
    if (contains(rect, x, y)) return true
    // 只让栏与本体之间的窄通道接收点击，其他透明像素仍然穿透。
    if (settings.position === "bottom") {
      return (
        x >= rect.left &&
        x <= rect.right &&
        y >= body.bottom &&
        y <= rect.top
      )
    }
    if (y < rect.top || y > rect.bottom) return false
    return settings.position === "left"
      ? x >= rect.right && x <= body.left
      : x >= body.right && x <= rect.left
  }

  return {
    updateSettings,
    hitTest,
    updatePointer(overPet: boolean, x: number, y: number): boolean {
      const overToolbar = hitTest(x, y)
      over = overPet || overToolbar
      if (over && settings) {
        cancelHide()
        setVisible(true)
      } else scheduleHide()
      return overToolbar
    },
    leave() {
      over = false
      scheduleHide()
    },
    hide() {
      cancelHide()
      over = false
      setVisible(false)
    },
  }
}
