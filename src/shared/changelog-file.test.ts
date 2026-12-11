/// <reference types="node" />

import { readFileSync } from "node:fs"
import path from "node:path"
import { expect, it } from "vitest"

import { parseAuthoredChangelog } from "./changelog"

it("仓库的 changelog.json 符合发版格式", () => {
  const json: unknown = JSON.parse(
    readFileSync(path.resolve("changelog.json"), "utf8")
  )
  expect(() => parseAuthoredChangelog(json)).not.toThrow()
})
