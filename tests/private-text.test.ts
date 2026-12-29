import { beforeAll, describe, expect, test } from "bun:test"
import { splitLocked } from "../src/lib/locked"
import { aroundComments, blankCode, preprocess, withoutComments } from "../src/lib/obsidian"
import { probeVault } from "./vault-probe"

const ctx = { lang: "en-US", dir: "", resolveNote: () => undefined, resolveAsset: () => undefined }
const note = (body: string, extra = "publish: true") => `---\n${extra}\n---\n${body}\n`

describe("comments stay off the page whatever is written around them", () => {
  const hidden = {
    "between two prices": "He is paid. %%SECRET he earns $90k%% The rest costs 20$ a month.",
    "after a price": "I pay $20 %%SECRET%% and 5x$ more",
    "holding a price, after one": "I pay $20 %%SECRET costs 5$ more%% now",
    "holding a backtick": "Tick. %%SECRET don`t say this%% and then a ` tick.",
    "in HTML, between prices": "Html <!-- SECRET he earns $90k --> The rest costs 20$ a month.",
    "after inline code of three backticks": "```npm test``` runs.\n\n%%SECRET%%\n\n```js\nx\n```",
    "between two lines of math": "$$x$$\n%%SECRET%%\n$$y$$",
    "after an empty code block": "```\n```\n%%SECRET%%\n```js\nx\n```",
    "after a code block closed by a longer fence": "```\na\n````\n%%SECRET%%\n```\nb\n```",
    "holding a fence never closed": "%%\n```\nSECRET\n%%\n\n```js\ncode\n```",
    "after a fence that is indented code": "    ```\n    code\n\n%%SECRET%%\n\n```js\nx\n```",
    "after a stray backtick above a code block": "Don`t do this:\n```js\nlet a = `x`\n```\n\nThen %%SECRET%%\n\n```js\ny\n```",
    "between two amounts in $$": "$$100k offer. %%SECRET%% vs $$200k",
    "between two list items with a stray backtick": "- it`s one %%SECRET%%\n- don`t",
    "after an escaped backtick": "a \\` b %%SECRET%% c ` d",
    "over several lines, after a price": "I pay $20 %%SECRET costs 5x$ more\nstuff%% now",
    "under a heading with a stray backtick": "# It`s\n%%SECRET%%\ndon`t",
    "in a table": "| a ` | %%SECRET%% |\n| --- | --- |\n| b ` | c |",
    "after a code block opened on a list marker": "1. ```js\n   a\n\n   b\n   ```\n\n%%SECRET%%\n\n```js\nx\n```",
    "after one holding a stray backtick": "%%\na `\n%%\n`c` then %%\nSECRET `\n%%\nend",
    "after a fence never closed, above a line starting like one": "```\na\n\n%%SECRET%%\n\n```npm t``` runs",
    "holding a diagram with comments and arrows": "%%\nold plan\n```mermaid\n%% note\nA-->B\n```\nSECRET\n%%\n\nend",
    "in HTML, holding a diagram": "<!--\nold\n```mermaid\nA-->B\n```\nSECRET\n-->\n\nend",
    "holding its own mark in backticks": "%%\nthe `%%` mark SECRET\n%%\n\nend",
    "in HTML, holding its own mark in backticks": "<!-- a `-->` b SECRET -->\n\nend",
    "holding a fence never closed, before a plain one": "%%\n```\nSECRET\n%%\n\n```\ncode\n```",
    "after a stray <!--": "Type <!-- to open.\n\n```mermaid\nA-->B\n```\n\nafter %%SECRET%%\n\n```mermaid\nA-->B\n```",
    "after a price a month, over several lines": "I pay $20/month %%SECRET costs 5x$ more\nstuff%% now",
    "after a shell variable": "$HOME %%SECRET pay 5x$ more\nstuff%%",
    "on lines of its own in a paragraph": "it`s\n%%\nSECRET\n%%\ndon`t",
    "in a tab, between two with stray backticks": "```tabs\n--- One\nit`s\n--- Two\n%%SECRET%%\n--- Three\ndon`t\n```",
    "in a tabs block": "```tabs\n--- One\nit`s\n%%SECRET%%\n--- Two\ndon`t\n```",
  }
  for (const [where, md] of Object.entries(hidden)) {
    test(where, () => {
      expect(preprocess(md, ctx).md).not.toContain("SECRET")
      expect(withoutComments(md)).not.toContain("SECRET")
    })
  }

  test("a comment mark in code or math is still text", () => {
    for (const md of ["`a %%x%% b`", "$a %% b$", "```\n%%x%%\n```", "$$\na %% b\n$$", "    %%x%%"]) {
      expect(withoutComments(md)).toBe(md)
      expect(preprocess(md, ctx).md).toBe(md)
    }
  })

  test("a mark that opens nothing leaves the note as it is", () => {
    for (const md of ["Up 100%% this year.\n\n```mermaid\n%% note\nA-->B\n```\n\nafter", "$$\n%% first\na\n%% second\nb\n$$"]) {
      expect(withoutComments(md)).toBe(md)
      expect(preprocess(md, ctx).md).toBe(md)
    }
  })

  test("an edit around comments sees the code but not the comments", () => {
    const edited = aroundComments("a `a` %%a%% <!-- a -->", (md) => md.replaceAll("a", "b"))
    expect(edited).toBe("b `b` %%a%% <!-- a -->")
  })

  test("blanking keeps every character where it was", () => {
    const md = "```tabs\n--- One\n`x` %%y%% z\n```\nend"
    expect(blankCode(md)).toBe(`       \n--- One\n${" ".repeat(10)}z\n   \nend`)
  })
})

describe("locked parts stay locked", () => {
  const lock = "<!--lock:pw-->\nSECRET\n<!--lock:*-->"
  for (const [where, before] of Object.entries({
    "after inline code of three backticks": "```npm test``` runs.",
    "after a fence that is indented code": "a\n\n    ```\n    x",
    "after a code block never closed": "```\nopen",
    "after a code block in a list": "- a\n\n    ```js\n    x\n    ```",
  })) {
    test(where, () => {
      const { md, parts } = splitLocked(`${before}\n\n${lock}`)
      expect(md).not.toContain("SECRET")
      expect(parts).toEqual([{ password: "pw", md: "SECRET" }])
    })
  }

  test("in a tabs block, which the page shows, and after a comment holding a fence", () => {
    expect(splitLocked("```tabs\n--- A\n" + lock + "\n--- B\nx\n```").parts).toHaveLength(1)
    expect(splitLocked("%%\n```\n%%\n\n" + lock + "\n\n```js\nx\n```").parts).toHaveLength(1)
  })

  test("a mark inside a code block is an example", () => {
    expect(splitLocked("```html\n" + lock + "\n```").parts).toEqual([])
  })
})

const PROBE = `import { getVault } from "$src/lib/vault"
import { publicText } from "$src/lib/history"
import { publishedSources } from "$src/lib/doctor"
import { renderNote } from "$src/lib/markdown"
import { noteMarkdown } from "$src/lib/llms"
import { noteProperties } from "$src/lib/properties"
const v = getVault()
const lang = Object.keys(v.notes)[0]
const pages = {}
for (const n of v.notes[lang]) pages[n.key] = { html: (await renderNote(n)).html, md: noteMarkdown(n), props: JSON.stringify(noteProperties(n)) }
console.log(JSON.stringify({
  pages,
  assets: [...v.assets].sort(),
  canvas: Object.values(v.docs.get("Board.canvas")?.texts[lang] ?? {}),
  problems: v.problems.map((p) => p.file + ": " + p.message),
  sources: publishedSources().map((s) => s.rel).sort(),
  old: publicText("---\\ntitle: A: b\\npublish: false\\n---\\nSECRET", lang) ?? null,
}))`

describe("notes whose properties cannot be read", () => {
  let all: any
  let explicit: any
  beforeAll(() => {
    const files = {
      "Home.md": note("hi"),
      "Typo.md": "---\ntitle: Therapy: session 3\npublish: false\n---\nSECRET\n",
      "No.md": note("SECRET", "publish: no"),
      "Tight.md": note("SECRET", "publish:false"),
      "Unsure.md": note("SECRET", "publish: nope"),
      "Yes.md": note("open", "publish: yes"),
      "Drafted.md": note("SECRET", "publish: true\ndraft: yes"),
      "Later.md": note("SECRET", "publish: true\npublish_date: 31/12/2027"),
      "Camel.md": note("SECRET", "publish: true\npublishDate: someday"),
      "Kept.md": note("open", "publish: true\ndraft: no\npublish_date: 2024-01-01"),
    }
    all = probeVault({ ...files, "datme.yaml": "publish: all\n" }, PROBE).result
    explicit = probeVault(files, PROBE).result
  }, 60_000)

  test("are not published, under publish: all either", () => {
    expect(Object.keys(all.pages).sort()).toEqual(["Home", "Kept", "Yes"])
    expect(Object.keys(explicit.pages).sort()).toEqual(["Home", "Kept"])
    expect(all.sources).toEqual(["Home.md", "Kept.md", "Yes.md"])
  })

  test("are reported, each with the property to correct", () => {
    const of = (file: string) => all.problems.filter((p: string) => p.startsWith(file)).join()
    expect(of("Typo.md")).toContain("not valid YAML, so the note is not published")
    expect(of("Unsure.md")).toContain("publish: nope is not true or false")
    expect(of("Later.md")).toContain("publish_date: 31/12/2027 is not a date such as")
    expect(of("Camel.md")).toContain("publishDate: someday is not a date")
    expect(of("No.md")).toBe("")
  })

  test("nor is an old version of a note in its history", () => {
    expect(all.old).toBeNull()
  })
})

describe("private names and files", () => {
  let site: any
  beforeAll(() => {
    site = probeVault(
      {
        "datme.yaml": "privateLinks: hide\nbibliography: refs.bib\n",
        "refs.bib": "@book{shown, title={Shown}, author={Able}, year={2001}}\n@book{hush, title={Hushed}, author={Baker}, year={2002}}\n",
        "Secret Person.md": "private",
        "Friend.md": note("hello"),
        "Fields.md": note(
          'met:: <!-- pay:: SECRETPAY -->\n\n```base\nviews:\n  - type: table\n    name: T\n    order: [file.name, note.rel, note.who, note.many]\n```\n\n```dataview\nTABLE rel, met, pay, words FROM ""\n```',
          'publish: true\nrel: "[[Secret Person]]"\nwho: "[[Friend]]"\nmany: ["[[Secret Person]]", "[[Friend]]"]\nwords: lunch with [[Secret Person]] today\nseen: "[him](Secret%20Person.md) there"\nmap: { a: "[[Secret Person]]" }',
        ),
        "Links.md": note(
          '[a](<Secret Person.md>) [b](Secret%20Person.md "title") [c][r] [r] ![d](Secret%20Person.md)\n[[#Part]] [Friend](Friend.md "t") [e][f]\n\n[r]: <Secret Person.md>\n[f]: Friend.md\n\n## Part\n\n[see [1] ok](Secret%20Person.md) [two\nlines](Secret%20Person.md) [bare](<Secret Person>)\n\n> [q][s]\n>\n> [s]: Secret%20Person.md',
        ),
        "Cites.md": note("See [@shown]. %%check [@hush] later%%"),
        "Broken.md": note("![[old/scan.png]] ![[old/Plan.excalidraw]] ![[../x/pic.png]] ![[pic.png]]"),
        "medical/scan.png": "png",
        "medical/Plan.excalidraw.svg": "<svg/>",
        "x/pic.png": "png",
        "Deck.md": note("# A", 'publish: true\nmarp: true\npassword: pw\nbackgroundImage: url("bg.png")'),
        "bg.png": "png",
        "Boards.md": note("[[Board.canvas]]"),
        "Board.canvas": JSON.stringify({
          nodes: [{ id: "a", type: "text", text: "open\n\n<!--lock:pw-->\nSECRET\n<!--lock:*-->", x: 0, y: 0, width: 1, height: 1 }],
          edges: [],
        }),
      },
      PROBE,
    ).result
  }, 60_000)

  test("a table of Bases or Dataview links a public note and hides a private one", () => {
    const { html, props } = site.pages.Fields
    expect(html).not.toContain("Secret Person")
    expect(html).not.toContain("[[")
    expect(html).not.toContain("SECRETPAY")
    expect(html).toContain('data-key="Friend"')
    expect(html).toContain("lunch with")
    expect(props).not.toContain("Secret Person")
    expect(props).toContain("lunch with")
  })

  test("a markdown link hides one however it is written, on the page and in its copy", () => {
    const { html, md } = site.pages.Links
    for (const text of [html, md]) expect(decodeURI(text)).not.toContain("Secret Person")
    expect(md).toContain("[[#Part]]")
    expect(md).toContain('[Friend](Friend.md "t")')
    expect(md).toContain("[f]: Friend.md")
  })

  test("a source cited only in a comment is not listed", () => {
    expect(site.pages.Cites.html).toContain("Shown")
    expect(site.pages.Cites.html).not.toContain("Hushed")
  })

  test("a link naming a folder never publishes a file of another, and a protected deck keeps its background", () => {
    expect(site.assets).toEqual(["x/pic.png"])
    expect(site.problems.join()).toContain('missing file "old/scan.png"')
  })

  test("a locked part of a canvas card is left out, and reported", () => {
    expect(site.canvas.join()).toContain("open")
    expect(site.canvas.join()).not.toContain("SECRET")
    expect(site.problems.join()).toContain("canvases cannot be locked")
  })
})
