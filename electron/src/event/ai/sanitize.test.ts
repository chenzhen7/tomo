import { describe, expect, it } from "vitest"

import {
  renderEventMessage,
  sanitizeRaw,
  SANITIZE_ARRAY_MAX,
  SANITIZE_DEPTH_MAX,
  SANITIZE_FIELD_MAX,
  SANITIZE_TOTAL_MAX,
} from "./sanitize"

/** 清洗后再解析回来，断言键/值比直接比对字符串稳 */
function clean(raw: unknown): Record<string, unknown> {
  return JSON.parse(sanitizeRaw(raw)) as Record<string, unknown>
}

describe("sanitizeRaw：六家 payload 的大字段", () => {
  it("Claude Write：tool_input.content 被丢弃，路径保留", () => {
    const out = clean({
      hook_event_name: "PermissionRequest",
      tool_name: "Write",
      tool_input: {
        file_path: "/repo/src/App.tsx",
        content: "export function App() { return null }",
      },
      permission_suggestions: [{ type: "allow" }],
    })

    expect(out.hook_event_name).toBeUndefined()
    expect(out.permission_suggestions).toBeUndefined()
    expect(out.tool_input).toEqual({ file_path: "/repo/src/App.tsx" })
  })

  it("Claude Edit：old_string/new_string 被丢弃", () => {
    const out = clean({
      tool_name: "Edit",
      tool_input: {
        file_path: "a.ts",
        old_string: "before",
        new_string: "after",
      },
    })

    expect(out.tool_input).toEqual({ file_path: "a.ts" })
  })

  it("Codex apply_patch：patch 被丢弃", () => {
    const out = clean({
      tool_name: "apply_patch",
      tool_input: {
        command: "apply_patch <<'PATCH'",
        patch: "*** Begin Patch\n*** End Patch",
      },
    })

    expect(out.tool_input).toEqual({ command: "apply_patch <<'PATCH'" })
  })

  it("Cursor attachments：嵌套 content 被丢弃", () => {
    const out = clean({
      attachments: [{ path: "a.ts", content: "文件正文" }],
    })

    expect(out.attachments).toEqual([{ path: "a.ts" }])
  })

  it("Copilot toolInput.diff：diff 被丢弃", () => {
    const out = clean({
      toolInput: { filePath: "a.ts", diff: "@@ -1 +1 @@" },
    })

    expect(out.toolInput).toEqual({ filePath: "a.ts" })
  })

  it("Kimi display.content 与 ContentPart[]：正文与图片丢弃、text 保留", () => {
    const out = clean({
      prompt: [
        { type: "text", text: "请修一下" },
        { type: "image", image_url: "https://x/y.png" },
      ],
      display: { content: "整段文件正文", before: "旧", after: "新", detail: {} },
    })

    // 只删黑名单键，不递归修剪空对象：图片段留下 type，媒体地址已经没了
    expect(out.prompt).toEqual([
      { type: "text", text: "请修一下" },
      { type: "image" },
    ])
    expect(out.display).toEqual({})
  })

  it("opencode metadata.diff / files[].patch：补丁丢弃", () => {
    const out = clean({
      metadata: { diff: "-a\n+b", title: "编辑文件" },
      files: [{ path: "a.ts", patch: "@@ -1 +1 @@" }],
    })

    expect(out.metadata).toEqual({ title: "编辑文件" })
    expect(out.files).toEqual([{ path: "a.ts" }])
  })

  it("键名大小写不敏感", () => {
    const out = clean({
      Content: "正文",
      DIFF: "补丁",
      Tool_Response: "输出",
      ok: 1,
    })

    expect(out).toEqual({ ok: 1 })
  })
})

describe("sanitizeRaw：兜底上限", () => {
  it("单个字段超过 200 字被截断（路径也一样）", () => {
    const long = "字".repeat(400)
    const out = clean({ file_path: long, note: long })

    expect(String(out.file_path)).toHaveLength(SANITIZE_FIELD_MAX)
    expect(String(out.note)).toHaveLength(SANITIZE_FIELD_MAX)
  })

  it("数组最多 10 项", () => {
    const out = clean({ files: Array.from({ length: 20 }, (_, i) => i) })

    expect(out.files).toEqual(Array.from({ length: SANITIZE_ARRAY_MAX }, (_, i) => i))
  })

  it("递归深度超过 6 的整棵子树被丢弃", () => {
    const out = clean({
      a: { b: { c: { d: { e: { f: { g: "太深了" } } } } } },
    })

    // 根对象是深度 0；`f` 位于深度 6，它的子节点已超限
    expect(out).toEqual({ a: { b: { c: { d: { e: { f: {} } } } } } })
    expect(SANITIZE_DEPTH_MAX).toBe(6)
  })

  it("清洗后总长超过 2000 字时从尾部截断并标注", () => {
    const raw = Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [`k${i}`, "x".repeat(SANITIZE_FIELD_MAX)]),
    )
    const text = sanitizeRaw(raw)

    expect([...text]).toHaveLength(SANITIZE_TOTAL_MAX)
    expect(text.endsWith("…（已截断）")).toBe(true)
  })

  it("非对象 raw 也能序列化", () => {
    expect(sanitizeRaw("纯文本")).toBe('"纯文本"')
    expect(sanitizeRaw(undefined)).toBe("null")
    expect(sanitizeRaw({ a: undefined, b: () => 1 })).toBe("{}")
  })
})

describe("renderEventMessage", () => {
  it("事件/项目/时间 + 清洗后的 raw，不注入 Agent 名字", () => {
    const message = renderEventMessage(
      {
        agent: "claude-code",
        event: "permission-request",
        cwd: "C:\\projects\\tomo",
        raw: { tool_name: "Bash", tool_input: { command: "npm test", content: "大块" } },
      },
      new Date("2026-11-09T14:32:05"),
    )

    expect(message).toBe(
      [
        "【事件】permission-request（请求权限）",
        "【项目】tomo",
        "【时间】2026-11-09 14:32:05",
        "",
        '{"tool_name":"Bash","tool_input":{"command":"npm test"}}',
      ].join("\n"),
    )
  })

  it("cwd 为空时项目写「未知」；信封 at 优先于 now", () => {
    const message = renderEventMessage(
      {
        agent: "codex",
        event: "turn-complete",
        cwd: null,
        at: "2026-01-02T03:04:05",
        raw: {},
      },
      new Date("2026-11-09T14:32:05"),
    )

    expect(message).toContain("【项目】未知")
    expect(message).toContain("【时间】2026-01-02 03:04:05")
  })
})
