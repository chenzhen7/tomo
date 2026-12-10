/**
 * 语音标记的 Prompt 指令：只在本轮确实出语音时注入，放在尾部而不是 system，
 * 避免语音开关切换时打断 system 缓存。
 *
 * 多气泡每句单独合成，没写标记的句子会真的变中性；单气泡整轮一次合成，
 * 只说明可以写，不要求每句都写。
 *
 * drama-3 的方括号是自由文本的「导演指令」（见 docs.fish.audio Drama 3），
 * 还支持 <whisper>…</whisper> 这类只作用于几个词的成对标签，所以单独一套示范。
 */

import { isDramaTtsModel } from "../../../src/shared/tts"

export type VoiceStyleMode = "multi" | "single"

/** 本轮语音的标记风格：气泡模式 + 冻结的模型 ID */
export interface VoiceStyleInput {
  mode: VoiceStyleMode
  model: string
}

export function voiceStyleInstruction(input: VoiceStyleInput): string {
  return isDramaTtsModel(input.model)
    ? dramaInstruction(input.mode)
    : genericInstruction(input.mode)
}

function genericInstruction(mode: VoiceStyleMode): string {
  if (mode === "multi") {
    return `【语音标记】
这一轮的回复会被逐句念出来，每句会单独合成配音。可以在每句话中写一到两个语气提示，告诉配音这里该怎么念。
- 用方括号括起简短的英文描述，例如 [sad]、[gentle]、[whispers]、[sighs]，放在句子中。平常说话、交代事情的段不加。
- 没写标记的句子会按正常语气朗读；拿不准要不要加时就不加。
`
  }
  return `【语音标记】
这一轮的回复会被念出来。可以在原文中写一到两个语气提示，告诉配音这里该怎么念。
- 用方括号括起简短的英文描述，例如 [sad]、[gentle]、[whispers]、[sighs]，放在句子中。平常说话、交代事情的段不加。
- 每个自然段最多两个语气提示；拿不准要不要加时就不加。

`
}

function dramaInstruction(mode: VoiceStyleMode): string {
  if (mode === "multi") {
    return `【语音标记】
这一轮的回复会被逐句念出来，每句会单独合成配音。可以在每句话开头用方括号写一到两个表演提示，像给配音演员讲戏一样，用简短英文说明语气、情绪、节奏或说话对象。
- 例如 [voice trembling, forcing a smile]、[gentle, reassuring]、[sighing tiredly]；需要停顿或气声时，直接写在发生的位置，例如 [small laugh]、[shaky breath]。
- 只想改变几个词的念法时，用成对的标签把这几个词括起来：<whisper>小声</whisper>、<emphasis>加重</emphasis>、<soft>轻柔</soft>、<fast>快</fast>、<slow>慢</slow>、<stress>重读</stress>、<forceful>有力</forceful>。标签要在同一句里关上，不要跨句。
- 示例：
  [shyly, glancing away] 那、那个……谢谢。明天是十点集合对吧。
  这样啊……[trying to hide her disappointment] 去不了了啊。
  [small laugh] 这个<whisper>要对大家保密哦？</whisper>
- 没写提示的句子会按正常语气朗读；拿不准要不要加时就不加。

`
  }
  return `【语音标记】
这一轮的回复会被念出来。可以在原文中用方括号写一到两个表演提示，像给配音演员讲戏一样，用简短英文说明语气、情绪、节奏或说话对象。
- 例如 [voice trembling, forcing a smile]、[gentle, reassuring]、[sighing tiredly]；需要停顿或气声时，直接写在发生的位置，例如 [small laugh]、[shaky breath]。
- 只想改变几个词的念法时，用成对的标签把这几个词括起来：<whisper>小声</whisper>、<emphasis>加重</emphasis>、<soft>轻柔</soft>、<fast>快</fast>、<slow>慢</slow>、<stress>重读</stress>、<forceful>有力</forceful>。标签要在同一句里关上，不要跨句。
- 示例：
  [shyly, glancing away] 那、那个……谢谢。明天是十点集合对吧。
  这样啊……[trying to hide her disappointment] 去不了了啊。
  [small laugh] 这个<whisper>要对大家保密哦？</whisper>
- 每个自然段最多两三处提示；拿不准要不要加时就不加。`
}
