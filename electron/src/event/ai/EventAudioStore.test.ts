import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { EventAudioStore } from "./EventAudioStore"

let roots: string[] = []

function setup(newId = () => "fixed-id") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tomo-event-audio-"))
  roots.push(root)
  return { root, store: new EventAudioStore(root, newId) }
}

afterEach(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true })
  roots = []
})

describe("EventAudioStore", () => {
  it("原子写入并返回相对路径；URL 与文件内容对得上", async () => {
    const { root, store } = setup()
    const bytes = new Uint8Array([0x49, 0x44, 0x33])
    const written = await store.write(5, bytes)

    expect(written.file).toBe("5/fixed-id.mp3")
    expect(store.url(written.file)).toBe("tomo-res://event-audio/5/fixed-id.mp3")
    expect(store.exists(written.file)).toBe(true)
    expect(
      fs.readFileSync(path.join(root, "5", "fixed-id.mp3")),
    ).toEqual(Buffer.from(bytes))
    expect(fs.existsSync(path.join(root, "5", "fixed-id.mp3.tmp"))).toBe(false)
  })

  it("removeFile 只删指定文件；removeCharacter 清掉整个角色目录", async () => {
    const { root, store } = setup(() => "fixed-id")
    const a = await store.write(5, new Uint8Array([1]))
    const b = await store.write(6, new Uint8Array([2]))

    store.removeFile(a.file)
    expect(store.exists(a.file)).toBe(false)
    expect(store.exists(b.file)).toBe(true)

    store.removeCharacter(6)
    expect(store.exists(b.file)).toBe(false)
    expect(fs.existsSync(path.join(root, "6"))).toBe(false)
  })

  it("非法角色 id 拒绝写入与清理", async () => {
    const { store } = setup()
    await expect(store.write(0, new Uint8Array([1]))).rejects.toThrow(
      "非法的事件音频角色 id",
    )
    await expect(store.write(1.5, new Uint8Array([1]))).rejects.toThrow(
      "非法的事件音频角色 id",
    )
    expect(() => store.removeCharacter(-1)).not.toThrow()
  })

  it("生成的 id 若产生不安全文件名则拒绝写入", async () => {
    const { store } = setup(() => "../evil")
    await expect(store.write(5, new Uint8Array([1]))).rejects.toThrow(
      "非法的事件音频文件名",
    )
  })

  it("越界形状一律视为不存在（exists / removeFile 不越出根）", () => {
    const { store } = setup()
    expect(store.exists("5/../../secret.mp3")).toBe(false)
    expect(() => store.removeFile("5/../../secret.mp3")).not.toThrow()
  })
})
