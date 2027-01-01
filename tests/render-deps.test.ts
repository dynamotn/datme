import { describe, expect, setSystemTime, test } from "bun:test"
import { getVault, type Note } from "../src/lib/vault"
import { dependencies, vaultSignature } from "../src/lib/render-deps"
import { dayKey } from "../src/lib/calendar"
import { formatCacheStats } from "../src/lib/render-cache"

const vault = getVault()
const lang = "vi-VN"
const note = (key: string) => vault.byKey[lang].get(key)!
/** A published note given other markdown, as if it had been written so. */
const as = (md: string, key = "03_Atomic/Zettelkasten"): Note => ({ ...note(key), md })
const fence = (lang: string, body: string) => "```" + lang + "\n" + body + "\n```"

describe("dependencies of a rendered note", () => {
  test("a note reading nothing else has none", () => {
    expect(dependencies(as("Just text and a [[link]]."))).toEqual([])
  })

  test("an embed depends on the embedded note, followed into what it embeds", () => {
    const parts = dependencies(note("06_Reference/Niklas Luhmann"))!
    expect(parts.some((p) => p.startsWith("embed:03_Atomic/Zettelkasten:"))).toBe(true)
  })

  test("an embed is keyed by the embedded note's warning and slides, which are not in its markdown", () => {
    const key = "07_Project/Warned"
    const warned = note(key)
    const embedder = as(`<span class="transclude-ph" data-key="${key}" data-fragment=""></span>`)
    const keyed = (over: Partial<Note>) => {
      vault.byKey[lang].set(key, { ...warned, ...over })
      try {
        return dependencies(embedder)
      } finally {
        vault.byKey[lang].set(key, warned)
      }
    }
    expect(keyed({ warning: "other" })).not.toEqual(keyed({}))
    expect(keyed({ warning: undefined })).not.toEqual(keyed({}))
    expect(keyed({ slides: {} })).not.toEqual(keyed({}))
    expect(keyed({ protected: true, warning: "other" })).not.toEqual(keyed({ protected: true }))
  })

  test("an embed cycle ends", () => {
    const self = as('<span class="transclude-ph" data-key="03_Atomic/Zettelkasten" data-fragment=""></span>')
    expect(dependencies(self)).toEqual([expect.stringMatching(/^embed:03_Atomic\/Zettelkasten:.*:false:$/)])
  })

  test("a note embedding one with locked parts is not cached, so a changed part or password reaches it", () => {
    expect(note("07_Project/Blog post").lockedParts.length).toBeGreaterThan(0)
    expect(dependencies(as('<span class="transclude-ph" data-key="07_Project/Blog post" data-fragment=""></span>'))).toBeUndefined()
  })

  test("a Dataview query FROM a folder depends on that folder's pages, not the whole vault", () => {
    const reference = dependencies(as(fence("dataview", 'LIST FROM "06_Reference"')))!
    const atomic = dependencies(as(fence("dataview", 'LIST FROM "03_Atomic"')))!
    const all = `vault:${vaultSignature(lang)}`
    expect(reference).not.toContain(all)
    expect(reference.find((p) => p.startsWith("query:"))).not.toBe(atomic.find((p) => p.startsWith("query:")))
    expect(dependencies(as(fence("dataview", "LIST")))).toContain(`query:${vaultSignature(lang)}`)
    expect(dependencies(as(fence("dataview", "LIST FROM [[Niklas Luhmann]]")))).toContain(`query:${vaultSignature(lang)}`)
  })

  test("a query in a callout, a quote or a list item depends on what it reads too", () => {
    const query = fence("dataview", 'TASK FROM "06_Reference"')
    const quoted = `> [!todo] Tasks\n${query.replace(/^/gm, "> ")}`
    const listed = `- ${query.replace(/\n/g, "\n  ")}`
    const numbered = `> 1. ${query.replace(/\n/g, "\n>    ")}`
    for (const md of [quoted, listed, numbered]) expect(dependencies(as(md))).toContain(`vault:${vaultSignature(lang)}`)
  })

  test("other queries and bases depend on every page", () => {
    for (const md of [fence("tasks", "not done"), fence("query", "slip box"), '<span class="base-ph" data-rel="x.base" data-view=""></span>']) {
      expect(dependencies(as(md))).toContain(`vault:${vaultSignature(lang)}`)
    }
  })

  test("an inline query reads the note itself unless it names another", () => {
    const own = dependencies(as("Score: `= this.rating * 2`"))!
    expect(own.map((p) => p.split(":")[0])).toEqual(["self", "names"])
    expect(dependencies(as("`= this.file.name`"))).toEqual(own)
    for (const src of ["this.author.born", "author.file.name", 'author["born"]', 'link("X").born']) {
      expect(dependencies(as(`\`= ${src}\``))).toContain(`vault:${vaultSignature(lang)}`)
    }
    expect(dependencies(as("`= [[Niklas Luhmann]].file.name`"))).toContain(`vault:${vaultSignature(lang)}`)
  })

  test("a query reading the date is keyed by the day; one reading the time is never cached", () => {
    const day = `day:${dayKey(new Date())}`
    expect(dependencies(as(fence("tasks", "due before today")))).toContain(day)
    expect(dependencies(as("`= date(now)`"))).toBeUndefined()
    expect(dependencies(as(fence("contributionGraph", "title: Work")))).toContain(day)
  })

  test("the day is the local one, which queries count from", () => {
    const zone = process.env.TZ
    setSystemTime(new Date("2026-05-05T20:00:00Z"))
    try {
      process.env.TZ = "Asia/Ho_Chi_Minh"
      expect(dependencies(as(fence("tasks", "due today")))).toContain("day:2026-05-06")
      process.env.TZ = "America/Los_Angeles"
      expect(dependencies(as(fence("tasks", "due today")))).toContain("day:2026-05-05")
    } finally {
      setSystemTime()
      process.env.TZ = zone ?? ""
      if (zone === undefined) delete process.env.TZ
    }
  })

  test("a .base file reading the clock is keyed by it, as one written in the note", () => {
    const shown = as('<span class="base-ph" data-rel="clock.base" data-view=""></span>')
    const keyed = (src: string) => {
      vault.docs.set("clock.base", { ...[...vault.docs.values()][0], rel: "clock.base", src })
      try {
        return dependencies(shown)
      } finally {
        vault.docs.delete("clock.base")
      }
    }
    expect(keyed("filters: due < today()")).toContain(`day:${dayKey(new Date())}`)
    expect(keyed("filters: due < now()")).toBeUndefined()
    expect(keyed("views: [{ type: notion-feed }]")).toBeUndefined()
  })

  /** The keys of a note before and after another note changes, each read as by a build of its own. */
  let builds = 1e6
  const afterChange = (md: string, over: Partial<Note>) => {
    const key = "06_Reference/Niklas Luhmann"
    const old = note(key)
    const at = vault.notes[lang].indexOf(old)
    const before = dependencies(as(md))
    const version = vault.version
    vault.version = version + ++builds
    vault.notes[lang][at] = { ...old, ...over }
    try {
      return [before, dependencies(as(md))]
    } finally {
      vault.version = version
      vault.notes[lang][at] = old
    }
  }

  test("a search depends on the text of the notes, which other queries do not read", () => {
    const changed = { md: "Something else entirely." }
    const [before, after] = afterChange(fence("query", "slip box"), changed)
    expect(after).not.toEqual(before)
    const [dv, same] = afterChange(fence("dataview", 'LIST FROM "03_Atomic"'), changed)
    expect(same).toEqual(dv)
  })

  test("a query with a narrow FROM follows a link out of it, and shows the new name of a note it links", () => {
    expect(dependencies(as(fence("dataview", 'TABLE author.born FROM "03_Atomic"')))).toContain(`query:${vaultSignature(lang)}`)
    expect(dependencies(as(fence("dataview", 'TABLE rating, file.name, this.file.name FROM "03_Atomic"')))).not.toContain(`query:${vaultSignature(lang)}`)
    const [before, after] = afterChange(fence("dataview", 'TABLE author FROM "03_Atomic"'), { title: "Renamed" })
    expect(after).not.toEqual(before)
  })
})

describe("cache stats", () => {
  test("one line with the share of notes from the cache", () => {
    expect(formatCacheStats({ reused: 6, reusedWithDeps: 2, rendered: 1, uncached: 1 })).toBe(
      "Notes: 8 reused (2 with embeds or queries), 1 rendered, 1 never cached; 80% from the cache",
    )
  })
})
