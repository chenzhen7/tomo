import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import { ThemeProvider } from "@/components/theme-provider"
import { WindowFrame } from "@/components/window/window-frame"

import "./index.css"
import App from "./App.tsx"

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider defaultTheme="dark">
      <WindowFrame>
        <App />
      </WindowFrame>
    </ThemeProvider>
  </StrictMode>
)
