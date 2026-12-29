import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { currentPage, engineFor } from "../src/lib/dataview-render"
import { withoutPrivateMarkdownLinks, withoutPrivateWikilinks } from "../src/lib/privacy"
import { getVault } from "../src/lib/vault"
import { loadConfig, site } from "../src/site.config"

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "datme-private-text-")))
fs.writeFileSync(path.join(tmp, "datme.yaml"), "privateLinks: placeholder\nlanguages: [en-US]\n")
fs.writeFileSync(path.join(tmp, "Secret.md"), "private\n")
fs.writeFileSync(
  path.join(tmp, "Open.md"),
  '---\npublish: true\nwith: ["[[Secret]]", me]\nmore: { who: "met [[Secret|S]]", when: 2024-05-01, times: 2 }\n---\nHello.\n',
)
fs.writeFileSync(path.join(tmp, "Later.md"), "---\npublish: true\npublish_date: 31/12/2027\n---\nSoon.\n")
fs.writeFileSync(path.join(tmp, "Unsure.md"), "---\npublish: true\ndraft: perhaps\n---\nSoon.\n")

const saved = { ...site }
const g = globalThis as { __vaultVersion?: number }
function use(config: object) {
  for (const k of Object.keys(site)) delete (site as Record<string, unknown>)[k]
  Object.assign(site, config)
  g.__vaultVersion = (g.__vaultVersion ?? 0) + 1
}
use(loadConfig(tmp, {}))
afterAll(() => {
  use(saved)
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe("private names in what queries read", () => {
  test("fields show them as privateLinks says, in lists and maps too", () => {
    const { fields } = currentPage(engineFor("en-US"), "Open")!
    expect(JSON.stringify(fields)).not.toContain("Secret")
    expect((fields.with as string[])[1]).toBe("me")
    expect((fields.more as { times: number }).times).toBe(2)
  })

  test("a value that cannot be read is reported at its property", () => {
    const { problems, notes } = getVault()
    expect(notes["en-US"].map((n) => n.key)).toEqual(["Open"])
    expect(
      problems
        .filter((p) => p.message.includes("so the note is not published"))
        .map((p) => [p.file, p.message.split(":")[0], p.line])
        .sort(),
    ).toEqual([
      ["Later.md", "publish_date", 3],
      ["Unsure.md", "draft", 3],
    ])
  })
})

describe("links to private notes in a text", () => {
  const words = (target: string, alias?: string) => (/^Secret Person(\.md)?$/.test(target) ? (alias ?? "someone") : undefined)

  test("wikilinks", () => {
    expect(withoutPrivateWikilinks("[[Secret Person]] [[Secret Person#x|him]] [[#Part]] [[100%]] [[Open\\|o]]", words)).toBe(
      "someone him [[#Part]] [[100%]] [[Open\\|o]]",
    )
  })

  test("markdown links, inline and by reference", () => {
    expect(withoutPrivateMarkdownLinks('[a](<Secret Person.md>) [b](Secret%20Person.md "t") [c](Open.md)', words)).toBe("a b [c](Open.md)")
    expect(withoutPrivateMarkdownLinks("[a][r] [r][] [r] [b][o]\n\n[r]: <Secret Person.md>\n[o]: Open.md\n", words)).toBe("a r r [b][o]\n\n\n[o]: Open.md\n")
  })
})
