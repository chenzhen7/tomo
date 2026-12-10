import path from "path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

import { defineValues } from "./scripts/build-env.mjs"

// https://vite.dev/config/
export default defineConfig({
  // 市场地址 / 更新源由构建变量决定（见 scripts/build-env.mjs）
  define: defineValues,
  plugins: [react(), tailwindcss()],
  // 相对路径：打包版用 loadFile(file://) 加载页面，绝对 base('/') 会让 /assets/* 解析到磁盘根目录导致 ERR_FILE_NOT_FOUND
  base: "./",
  // 不用默认 5173，避免与本机其他 Vite 项目撞车；tomo 电话键盘谐音 8666
  // strictPort：占用了就直接报错，不要悄悄换端口（主进程按固定 URL 加载）
  server: { port: 8666, strictPort: true },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  build: {
    rollupOptions: {
      input: {
        index: path.resolve(import.meta.dirname, "index.html"),
        chat: path.resolve(import.meta.dirname, "chat.html"),
        player: path.resolve(import.meta.dirname, "player.html"),
        pet: path.resolve(import.meta.dirname, "pet.html"),
        "quick-chat": path.resolve(import.meta.dirname, "quick-chat.html"),
      },
    },
  },
})
