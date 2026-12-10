/** 市场页的展示格式化（列表与详情共用） */

/** 语言标签的展示文案（契约中 lang 为自由字符串，这里只收敛常见值的显示） */
const LANG_LABELS: Record<string, string> = {
  all: "全部语言",
  zh: "中文",
  ja: "日语",
  en: "英语",
}

export const langLabel = (lang: string) => LANG_LABELS[lang] ?? lang

export const formatSize = (bytes: number) =>
  bytes >= 1 << 20
    ? `${(bytes / (1 << 20)).toFixed(1)} MB`
    : `${Math.ceil(bytes / 1024)} KB`
