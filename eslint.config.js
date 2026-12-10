import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  // promo/ 是独立 npm 包（Remotion），有自己的依赖与 tsconfig
  globalIgnores(['dist', 'promo', 'electron/main.cjs', 'electron/preload.cjs', 'electron/player-preload.cjs']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
    },
    rules: {
      // shadcn/base-ui 组件常与变体常量同文件导出，属既定模式
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },
])
