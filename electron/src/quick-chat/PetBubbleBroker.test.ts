import { describe, expect, it } from "vitest"

import { PetBubbleBroker } from "./PetBubbleBroker"

function setup() {
  const pushes: Array<[string | null, boolean, string]> = []
  const broker = new PetBubbleBroker((text, sticky, tone) =>
    pushes.push([text, sticky, tone])
  )
  return { broker, pushes }
}

describe("PetBubbleBroker", () => {
  it("事件的粘性气泡可被自己的 clear 收掉", () => {
    const { broker, pushes } = setup()
    broker.show("event", "完成", true, "normal")
    broker.clear("event")
    expect(pushes).toEqual([
      ["完成", true, "normal"],
      [null, false, "normal"],
    ])
  })

  it("快速聊天抢占事件气泡后，事件的 show / clear 全部让路", () => {
    const { broker, pushes } = setup()
    broker.show("event", "完成", true, "normal")
    broker.show("quick", "快速回复", true, "normal")
    broker.show("event", "又完成", true, "normal")
    broker.clear("event")
    expect(pushes).toEqual([
      ["完成", true, "normal"],
      ["快速回复", true, "normal"],
    ])
  })

  it("快速聊天结束后事件气泡恢复可用", () => {
    const { broker, pushes } = setup()
    broker.show("quick", "快速回复", true, "normal")
    broker.clear("quick")
    broker.show("event", "完成", true, "normal")
    expect(pushes.map((p) => p[0])).toEqual(["快速回复", null, "完成"])
  })

  it("非粘性事件气泡展示后即释放归属，不会拦住快速聊天", () => {
    const { broker, pushes } = setup()
    broker.show("event", "事件名", false, "normal")
    broker.clear("event") // 已释放，忽略
    broker.show("quick", "快速回复", true, "normal")
    expect(pushes.map((p) => p[0])).toEqual(["事件名", "快速回复"])
  })

  it("forceClear 无视归属直接收掉", () => {
    const { broker, pushes } = setup()
    broker.show("quick", "快速回复", true, "normal")
    broker.forceClear()
    broker.clear("quick") // 已经清过，不再重复下发
    expect(pushes.map((p) => p[0])).toEqual(["快速回复", null])
  })
})
