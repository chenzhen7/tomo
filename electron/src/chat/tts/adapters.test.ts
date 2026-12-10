import { describe, expect, it } from "vitest"

import { ElevenLabsTts } from "./ElevenLabsTts"
import { FishAudioTts } from "./FishAudioTts"

interface Call {
  url: string
  init?: RequestInit
}

function stubFetch(response: Response, calls: Call[] = []): typeof fetch {
  return (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    calls.push({ url: String(input), init })
    return response
  }) as typeof fetch
}

const MP3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00])

describe("Fish Audio", () => {
  it("合成：模型走 header，body 用 reference_id", async () => {
    const calls: Call[] = []
    const adapter = new FishAudioTts(stubFetch(new Response(MP3), calls))
    const result = await adapter.synthesize({
      text: "[sad]你好",
      voiceId: "voice-1",
      model: "s3-pro-free",
      baseURL: "https://api.fish.audio/",
      apiKey: "fish-key",
    })
    expect(Array.from(result.bytes)).toEqual(Array.from(MP3))
    expect(calls[0].url).toBe("https://api.fish.audio/v1/tts")
    const headers = calls[0].init?.headers as Record<string, string>
    expect(headers.model).toBe("s3-pro-free")
    expect(headers.Authorization).toBe("Bearer fish-key")
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      text: "[sad]你好",
      reference_id: "voice-1",
      format: "mp3",
    })
  })

  it("音色列表映射 _id/title，封面相对路径拼 CDN、完整 URL 原样保留", async () => {
    const adapter = new FishAudioTts(
      stubFetch(
        new Response(
          JSON.stringify({
            items: [
              {
                _id: "v1",
                title: "音色一",
                languages: ["zh"],
                tags: ["女声"],
                cover_image: "coverimage/abc",
              },
              {
                _id: "v2",
                title: "音色二",
                cover_image: "https://cdn.example.com/v2.jpg",
              },
              { _id: "v3", title: "音色三", cover_image: "" },
            ],
          }),
          { status: 200 },
        ),
      ),
    )
    await expect(
      adapter.listVoices({
        model: "m",
        baseURL: "https://api.fish.audio",
        apiKey: "k",
      }),
    ).resolves.toEqual({
      page: 1,
      hasMore: false,
      voices: [
        {
          voiceId: "v1",
          label: "音色一",
          note: "zh · 女声",
          coverUrl: "https://public-platform.r2.fish.audio/coverimage/abc",
        },
        {
          voiceId: "v2",
          label: "音色二",
          coverUrl: "https://cdn.example.com/v2.jpg",
        },
        { voiceId: "v3", label: "音色三" },
      ],
    })
  })

  it("默认按热度排序、不按语言过滤，并把关键词交给服务端 title 查询", async () => {
    const calls: Call[] = []
    const adapter = new FishAudioTts(
      stubFetch(
        new Response(JSON.stringify({ items: [] }), { status: 200 }),
        calls,
      ),
    )
    await adapter.listVoices({
      model: "m",
      baseURL: "https://api.fish.audio",
      apiKey: "k",
      query: "女声",
    })
    const url = new URL(calls[0].url)
    expect(url.searchParams.get("title")).toBe("女声")
    expect(url.searchParams.get("page_size")).toBe("50")
    expect(url.searchParams.get("page_number")).toBe("1")
    expect(url.searchParams.get("self")).toBe("false")
    expect(url.searchParams.get("sort_by")).toBe("task_count")
    expect(url.searchParams.has("language")).toBe(false)
  })

  it("按 has_more 分页，请求页码透传给服务端", async () => {
    const calls: Call[] = []
    const adapter = new FishAudioTts(
      stubFetch(
        new Response(
          JSON.stringify({
            items: [{ _id: "v51", title: "下一页音色" }],
            has_more: true,
          }),
          { status: 200 },
        ),
        calls,
      ),
    )
    const result = await adapter.listVoices({
      model: "m",
      baseURL: "https://api.fish.audio",
      apiKey: "k",
      page: 2,
    })
    expect(new URL(calls[0].url).searchParams.get("page_number")).toBe("2")
    expect(result).toMatchObject({ page: 2, hasMore: true })
    expect(result.voices).toHaveLength(1)
  })
})

describe("ElevenLabs", () => {
  it("合成：v4 走 Text to Dialogue，单个 input 带 voice_id 与内联标记", async () => {
    const calls: Call[] = []
    const adapter = new ElevenLabsTts(stubFetch(new Response(MP3), calls))
    await adapter.synthesize({
      text: "[sad]你好",
      voiceId: "voice/1",
      model: "eleven_v4",
      baseURL: "https://api.elevenlabs.io",
      apiKey: "el-key",
    })
    expect(calls[0].url).toBe(
      "https://api.elevenlabs.io/v1/text-to-dialogue?output_format=mp3_44100_128",
    )
    const headers = calls[0].init?.headers as Record<string, string>
    expect(headers["xi-api-key"]).toBe("el-key")
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      model_id: "eleven_v4",
      inputs: [{ text: "[sad]你好", voice_id: "voice/1" }],
    })
  })

  it("音色列表映射 voice_id/name", async () => {
    const adapter = new ElevenLabsTts(
      stubFetch(
        new Response(
          JSON.stringify({
            voices: [{ voice_id: "v1", name: "Rachel", category: "premade" }],
          }),
          { status: 200 },
        ),
      ),
    )
    await expect(
      adapter.listVoices({
        model: "m",
        baseURL: "https://api.elevenlabs.io",
        apiKey: "k",
      }),
    ).resolves.toEqual({
      page: 1,
      hasMore: false,
      voices: [{ voiceId: "v1", label: "Rachel", note: "premade" }],
    })
  })
})
