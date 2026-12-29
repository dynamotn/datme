import type { Image } from "mdast"
import { unified } from "unified"
import remarkGfm from "remark-gfm"
import remarkParse from "remark-parse"
import { SKIP, visit } from "unist-util-visit"

/**
 * How a link to a note that is not published shows on the site:
 * text: its words, as written; placeholder: a neutral marker instead;
 * hide: nothing when the words are only the note's name, an alias kept.
 */
export type PrivateLinks = "text" | "placeholder" | "hide"

/** The name of the note a link target points at: no folder, heading or extension. */
const nameOf = (target: string) => target.split("#")[0].split("/").pop()!.replace(/\.md$/i, "").trim()

/** Whether the words shown for a private link are its note's own name, which tells readers it exists. */
export function showsName(target: string, shown: string): boolean {
  return shown.trim().toLowerCase() === nameOf(target).toLowerCase()
}

/** The words a link to a private note leaves on the page; "" leaves nothing. */
export function privateLinkText(mode: PrivateLinks, target: string, alias: string | undefined, placeholder: string): string {
  if (mode === "placeholder") return placeholder
  if (mode === "hide") return alias && !showsName(target, alias) ? alias : ""
  return alias ?? nameOf(target)
}

/** The words the page shows for a link to a private note, or undefined when the target is not one. */
type PrivateWords = (target: string, alias: string | undefined) => string | undefined

const file = (target: string) => {
  const path = target.split("#")[0].trim()
  try {
    return decodeURI(path)
  } catch {
    return path
  }
}

/** A text with its `[[links]]` to private notes as the words shown for them. */
export function withoutPrivateWikilinks(text: string, words: PrivateWords): string {
  return text.replace(/!?\[\[([^[\]\n]+?)\]\]/g, (link, inner: string) => {
    const raw = inner.replace(/\\\|/g, "|")
    const pipe = raw.indexOf("|")
    const target = file(pipe >= 0 ? raw.slice(0, pipe) : raw)
    // [[#heading]] points into the note itself.
    return (target ? words(target, pipe >= 0 ? raw.slice(pipe + 1).trim() : undefined) : undefined) ?? link
  })
}

/** The same for markdown links and images, found by the parser: inline, with a title, or with their target defined apart. */
export function withoutPrivateMarkdownLinks(md: string, words: PrivateWords): string {
  // Only a target inside the vault can be private; most notes hold none, and are not parsed.
  if (!/\](?:\(|:)\s*<?(?!https?:|mailto:|[#/\s])/.test(md)) return md
  const tree = unified().use(remarkParse).use(remarkGfm).parse(md)
  const hidden = new Map<string, string>()
  visit(tree, "definition", (d) => {
    if (words(file(d.url), undefined) !== undefined) hidden.set(d.identifier, file(d.url))
  })
  const edits: [from: number, to: number, text: string][] = []
  visit(tree, (node) => {
    const [from, to] = [node.position?.start.offset ?? 0, node.position?.end.offset ?? 0]
    if (node.type === "definition" && hidden.has(node.identifier)) edits.push([from, to, ""])
    const target =
      node.type === "link" || node.type === "image"
        ? file(node.url)
        : node.type === "linkReference" || node.type === "imageReference"
          ? hidden.get(node.identifier)
          : undefined
    if (!target) return
    const text =
      "children" in node
        ? md.slice(node.children[0]?.position?.start.offset ?? to, node.children.at(-1)?.position?.end.offset ?? to)
        : ((node as Image).alt ?? "")
    const shown = words(target, text)
    if (shown === undefined) return
    edits.push([from, to, shown])
    return SKIP
  })
  for (const [from, to, text] of edits.sort((a, b) => b[0] - a[0])) md = md.slice(0, from) + text + md.slice(to)
  return md
}

/** The same for a frontmatter value, which may hold either kind. */
export const withoutPrivateLinks = (text: string, words: PrivateWords) => withoutPrivateMarkdownLinks(withoutPrivateWikilinks(text, words), words)

/** An outside host the built site loads something from, and why. */
export interface Host {
  host: string
  why: string
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host
  } catch {
    return undefined
  }
}

/**
 * The outside hosts a site loads from: those its configuration turns on, and
 * those notes embed (`src="https://…"` in their rendered markdown).
 */
export function outsideHosts(
  config: {
    theme: { fonts: Record<string, string | undefined> }
    analytics?: { provider: string; host?: string; id?: string }
    comments?: { provider: string; host?: string }
    webmentions?: unknown
    subscribe?: { provider: string; action?: string }
    map: { tiles: string; darkTiles?: string }
    linkPreviews: boolean
    search?: { meaning: boolean }
  },
  monoFont: string,
  embedded: Iterable<string>,
  hasMap: boolean,
): Host[] {
  const hosts = new Map<string, string>()
  const add = (url: string | undefined, why: string) => {
    const host = url && hostOf(url.replace(/\{[a-z]\}/g, "a"))
    if (host && !hosts.has(host)) hosts.set(host, why)
  }
  add(monoFont, "monospace font of every page")
  if (Object.values(config.theme.fonts).some(Boolean)) {
    add("https://fonts.googleapis.com", "fonts named in theme.fonts")
    add("https://fonts.gstatic.com", "fonts named in theme.fonts")
  }
  const a = config.analytics
  if (a?.provider === "google") add("https://www.googletagmanager.com", "analytics")
  else if (a?.provider === "plausible") add(`https://${a.host ?? "plausible.io"}`, "analytics")
  else if (a?.provider === "umami") add(a.host, "analytics")
  else if (a?.provider === "goatcounter") add(`https://${a.id}.goatcounter.com`, "analytics")
  const c = config.comments
  if (c?.provider === "giscus") add("https://giscus.app", "comments")
  else if (c?.provider === "commento") add(c.host, "comments")
  if (config.webmentions) add("https://webmention.io", "webmentions")
  const sub = config.subscribe
  if (sub?.provider === "buttondown") add("https://buttondown.com", "subscribe form")
  else if (sub?.provider === "form") add(sub.action, "subscribe form")
  if (hasMap) {
    add(config.map.tiles, "map tiles")
    add(config.map.darkTiles, "map tiles")
  }
  if (config.search?.meaning) {
    add("https://cdn.jsdelivr.net", "search by meaning, once a reader turns it on")
    add("https://huggingface.co", "search by meaning, once a reader turns it on")
  }
  for (const url of embedded) add(url, "embedded in a note")
  const out = [...hosts].map(([host, why]) => ({ host, why })).sort((x, y) => x.host.localeCompare(y.host))
  // Their hosts are only known once the cards are fetched.
  if (config.linkPreviews) out.push({ host: "(the linked sites)", why: "images of link preview cards" })
  return out
}
