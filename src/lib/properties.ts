import { site } from "../site.config"
import { getVault, type Layout, type Note } from "./vault"
import { withoutPrivateLinks } from "./privacy"
import { GLOBAL as MARP_DIRECTIVES } from "./slides"

export type PropValue = { kind: "text"; text: string; href?: string } | { kind: "list"; items: PropValue[] } | { kind: "map"; entries: [string, PropValue][] }

/** Keys shown elsewhere on the page or meaningful only inside Obsidian. */
export const HIDDEN_PROPERTIES = [
  "title",
  "lang",
  "permalink",
  "tags",
  "tag",
  "alias",
  "publish",
  "draft",
  "unlisted",
  "password",
  "description",
  "cw",
  "contentwarning",
  "created",
  "updated",
  "modified",
  "lastmod",
  "date",
  "banner",
  "banner_x",
  "banner_y",
  "cover",
  "layout",
  "cssclasses",
  "cssclass",
  "series",
  "kanban-plugin",
  "publish_date",
  "publishDate",
  "series_order",
  "trail",
  "outdated",
  "seriesOrder",
  "uid",
  "id",
  "template",
  "enableToc",
  "AutoNoteMover",
  "sticker",
  "excalidraw-plugin",
  "icon",
  "iconColor",
  "history",
]

const WIKILINK = /^\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]$/

/**
 * A frontmatter value made displayable; undefined when it is empty. `hidden`
 * gives the words of a link to a private note, undefined for any other target.
 */
export function toProp(
  v: unknown,
  resolve: (target: string) => Note | undefined,
  hidden: (target: string, alias: string | undefined) => string | undefined = () => undefined,
): PropValue | undefined {
  if (v == null || v === "") return undefined
  if (Array.isArray(v)) {
    const items = v.map((x) => toProp(x, resolve, hidden)).filter((x): x is PropValue => x !== undefined)
    return items.length ? { kind: "list", items } : undefined
  }
  if (typeof v === "object") {
    const entries = Object.entries(v as Record<string, unknown>)
      .map(([k, x]) => [k, toProp(x, resolve, hidden)] as const)
      .filter((e): e is [string, PropValue] => e[1] !== undefined)
    return entries.length ? { kind: "map", entries } : undefined
  }
  const text = String(v).trim()
  if (!text) return undefined
  const link = text.match(WIKILINK)
  if (link) {
    const note = resolve(link[1])
    const shown = note ? undefined : hidden(link[1], link[2])
    if (shown !== undefined) return shown ? { kind: "text", text: shown } : undefined
    return { kind: "text", text: link[2] ?? note?.title ?? link[1], href: note?.url }
  }
  if (/^(https?:\/\/|mailto:)/.test(text)) return { kind: "text", text: text.replace(/^mailto:/, ""), href: text }
  const open = withoutPrivateLinks(text, hidden).trim()
  return open ? { kind: "text", text: open } : undefined
}

/** Properties the head or body of a layout already shows. */
const LAYOUT_SHOWN: Partial<Record<Layout, string[]>> = {
  cv: ["role", "headline", "email", "phone", "location", "links"],
  paper: [
    "authors",
    "author",
    "affiliation",
    "affiliations",
    "doi",
    "arxiv",
    "journal",
    "venue",
    "booktitle",
    "conference",
    "volume",
    "issue",
    "number",
    "pages",
    "publisher",
  ],
  decision: ["status", "deciders", "supersedes", "superseded-by", "superseded_by", "supersededBy"],
  highlights: ["author", "authors", "source", "url"],
  dialogue: ["speakers"],
  trip: ["route"],
  poem: ["bilingual", "numbered"],
  letter: ["place", "date", "signature"],
  compare: ["pick"],
  "recipe-card": ["time", "total_time", "duration", "servings", "serves", "yield"],
  lore: ["relations"],
}

/** The properties block of a note: aliases first, then every other key not hidden (and listed, with properties.show). */
export function noteProperties(note: Note): [string, PropValue][] {
  if (note.protected) return []
  const vault = getVault()
  // A deck's directives style its slides; they say nothing to a reader.
  const directives = note.slides ? ["marp", ...MARP_DIRECTIVES] : []
  // A stage property is already shown as the stage chip.
  const stage = note.stage === note.source.fm.stage ? ["stage"] : []
  // What a layout already shows: where a collection's notes come from, the head of a résumé, a paper or a decision.
  const layout = note.layout ? (LAYOUT_SHOWN[note.layout] ?? ["from", "group", "statuses", "fields", "limit"]) : []
  const hidden = new Set([...HIDDEN_PROPERTIES, ...directives, ...stage, ...layout, ...site.properties.hide].map((k) => k.toLowerCase()))
  // An allow-list, when the author keeps one: a key added to a note later is not published by surprise.
  const shown = site.properties.show && new Set(site.properties.show.map((k) => k.toLowerCase()))
  const resolve = (target: string) => {
    const s = vault.resolveNote(target, note.dir)
    return s && vault.byKey[note.lang].get(s.key)
  }
  const out: [string, PropValue][] = []
  for (const [key, value] of Object.entries(note.source.fm)) {
    if (hidden.has(key.toLowerCase()) || (shown && !shown.has(key.toLowerCase()))) continue
    const prop = toProp(value, resolve, (target, alias) => vault.privateLink(target, note.dir, alias, note.lang))
    if (prop) out.push([key === "aliases" ? "aliases" : key, prop])
  }
  return out.sort(([a], [b]) => (a === "aliases" ? -1 : b === "aliases" ? 1 : 0))
}
