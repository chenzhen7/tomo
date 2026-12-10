/** 常用 emoji：点击插入输入框，不触发生成 */
const EMOJIS = [
  "😀",
  "😄",
  "😁",
  "😆",
  "😅",
  "😂",
  "🥹",
  "😊",
  "😇",
  "🙂",
  "😉",
  "😌",
  "😍",
  "🥰",
  "😘",
  "😋",
  "😝",
  "😜",
  "🤪",
  "🤨",
  "🧐",
  "🤓",
  "😎",
  "🥳",
  "😏",
  "😒",
  "😞",
  "😔",
  "😟",
  "😕",
  "🙁",
  "😣",
  "😖",
  "😫",
  "😩",
  "🥺",
  "😢",
  "😭",
  "😤",
  "😠",
  "😡",
  "🤯",
  "😳",
  "🥵",
  "😱",
  "😨",
  "😰",
  "😥",
  "😓",
  "🤗",
  "🤔",
  "🤭",
  "🤫",
  "🤥",
  "😶",
  "😐",
  "😑",
  "😬",
  "🙄",
  "😯",
  "😴",
  "🤤",
  "😪",
  "😵",
  "🤐",
  "🥴",
  "🤢",
  "🤮",
  "🤧",
  "😷",
  "🤒",
  "🤕",
  "👍",
  "👎",
  "👏",
  "🙌",
  "🤝",
  "🙏",
  "💪",
  "👀",
  "💡",
  "🎉",
  "✨",
  "❤️",
  "💔",
  "🔥",
  "🌙",
  "☀️",
]

export function EmojiPicker({
  onPick,
}: {
  onPick: (emoji: string) => void
}) {
  return (
    <div className="h-96 w-[28rem] overflow-y-auto p-2">
      <div className="grid grid-cols-12 gap-1">
        {EMOJIS.map((emoji) => (
          <button
            key={emoji}
            type="button"
            onClick={() => onPick(emoji)}
            className="rounded-lg p-1 text-xl transition-colors hover:bg-muted"
          >
            {emoji}
          </button>
        ))}
      </div>
    </div>
  )
}
