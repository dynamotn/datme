import { unified, type Plugin } from "unified"
import remarkParse from "remark-parse"
import remarkGfm from "remark-gfm"
import remarkMath from "remark-math"
import remarkRehype from "remark-rehype"
import rehypeRaw from "rehype-raw"
import rehypeKatex from "rehype-katex"
import rehypeSlug from "rehype-slug"
import rehypeAutolinkHeadings, { type Options as AutolinkOptions } from "rehype-autolink-headings"
import { remarkAdmonitions } from "./admonition"
import { rehypeHighlight } from "./highlight"
import { rehypeTaskLabels } from "./task-labels"
import { transformerMetaHighlight, transformerNotationDiff, transformerNotationFocus, transformerNotationHighlight } from "@shikijs/transformers"
import type { ShikiTransformer } from "shiki"
import rehypeStringify from "rehype-stringify"
import { visit, SKIP } from "unist-util-visit"
import { toString as hastToString } from "hast-util-to-string"
import { fromHtml } from "hast-util-from-html"
import type { Root as MdRoot, Blockquote, ListItem, Paragraph, PhrasingContent, Code, InlineCode, Text } from "mdast"
import type { Root as HastRoot, Element, ElementContent, Text as HastText } from "hast"
import type { Lang } from "../site.config"
import { getVault, vaultMemo, type Note } from "./vault"
import { anchorOf } from "./obsidian"
import { escapeAttr, escapeAttrKeepGt } from "./html"
import { t } from "./i18n"
import { renderDataview, renderDataviewJs, renderInlineQuery, renderContributionGraph, renderTasksBlock, renderSearchBlock } from "./dataview-render"
import { renderBaseView, renderBaseBlock } from "./base-render"
import { renderChart } from "./charts"
import { linkTerms, glossarySignature } from "./glossary"
import { readDeadLinks, deadLinksStamp, archiveUrl } from "./dead-links"
import { linkPreview, previewCard } from "./link-preview"
import { loadUserPlugins, type UserPlugins } from "./user-plugins"
import { site } from "../site.config"
import { cacheStats, readCache, writeCache } from "./render-cache"
import { MARP_MISSING, renderSlides } from "./slides"
import { renderLeafletBlock } from "./leaflet-block"
import { remarkDiagrams, READS_FILES } from "./diagrams"
import { encrypt } from "./encrypt"
import { lockedPlaceholder } from "./locked"
import { remarkSpoilers, warned } from "./spoilers"
import { inlineAssets } from "./inline-assets"
import { imageSize, stamp, variantPath, variantWidths, placeholder, SIZES } from "./images"
import { withBase } from "./base"
import { dependencies } from "./render-deps"

export interface Heading {
  depth: number
  id: string
  text: string
}

export interface Rendered {
  html: string
  /** Text of a leading H1, hoisted out of the body to become the page title. */
  h1?: string
  headings: Heading[]
  text: string
  words: number
  description: string
}

const CALLOUT_ALIASES: Record<string, string> = {
  summary: "abstract",
  tldr: "abstract",
  hint: "tip",
  important: "tip",
  check: "success",
  done: "success",
  help: "question",
  faq: "question",
  caution: "warning",
  attention: "warning",
  fail: "failure",
  missing: "failure",
  error: "danger",
  cite: "quote",
}

/** Obsidian callouts: > [!type]± Title, foldable ones become <details>. */
const remarkCallouts: Plugin<[], MdRoot> = () => (tree) => {
  visit(tree, "blockquote", (node: Blockquote) => {
    const first = node.children[0]
    if (first?.type !== "paragraph") return
    const head = first.children[0]
    if (head?.type !== "text") return
    const m = head.value.match(/^\[!([\w-]+)\]([+-]?)[^\S\n]*/)
    if (!m) return
    const raw = m[1].toLowerCase()
    const kind = CALLOUT_ALIASES[raw] ?? raw
    // A spoiler stays folded until the reader opens it, without scripts.
    const fold = m[2] || (kind === "spoiler" ? "-" : "")
    const color = (node.data as { calloutColor?: string } | undefined)?.calloutColor
    head.value = head.value.slice(m[0].length)

    // The callout title is everything on the first line of the first paragraph.
    const title: PhrasingContent[] = []
    const rest: PhrasingContent[] = []
    let inTitle = true
    for (const child of first.children) {
      if (!inTitle) {
        rest.push(child)
        continue
      }
      if (child.type === "text" && child.value.includes("\n")) {
        const i = child.value.indexOf("\n")
        if (i > 0) title.push({ type: "text", value: child.value.slice(0, i) })
        const after = child.value.slice(i + 1)
        if (after) rest.push({ type: "text", value: after })
        inTitle = false
      } else if (child.type === "break") {
        inTitle = false
      } else title.push(child)
    }
    const hasTitle = title.some((c) => c.type !== "text" || c.value.trim())
    const titleText = raw.charAt(0).toUpperCase() + raw.slice(1)

    const titleNode: Paragraph = {
      type: "paragraph",
      children: hasTitle ? title : [{ type: "text", value: titleText }],
      data: { hName: fold ? "summary" : "div", hProperties: { className: ["callout-title"] } },
    }
    const body = [...(rest.length ? [{ ...first, children: rest }] : []), ...node.children.slice(1)]
    node.children = [
      titleNode,
      {
        type: "blockquote",
        children: body,
        data: { hName: "div", hProperties: { className: ["callout-content"] } },
      } as Blockquote,
    ]
    node.data = {
      hName: fold ? "details" : "div",
      hProperties: {
        className: ["callout"],
        dataCallout: kind,
        ...(color ? { style: `--c: ${color}` } : {}),
        ...(fold === "+" ? { open: true } : {}),
      },
    }
  })
}

const BR = /<\/?br\s*\/?>\s*$/i

/**
 * Turn single newlines into line breaks, as Obsidian does unless "strict line
 * breaks" is on. A line already ending in <br> or </br> gets no second break.
 */
// Options are an object: unified reads a bare `true`/`false` as "use with defaults" / "skip".
const remarkHardBreaks: Plugin<[{ enabled: boolean }], MdRoot> =
  ({ enabled }) =>
  (tree) => {
    if (!enabled) return
    visit(tree, "text", (node: Text, index, parent) => {
      if (!parent || index == null || !node.value.includes("\n")) return
      const parts = node.value.split("\n")
      const out: PhrasingContent[] = []
      parts.forEach((part, i) => {
        if (i > 0) {
          const prev = out.length ? out[out.length - 1] : (parent.children[index - 1] as PhrasingContent | undefined)
          const brAlready = prev?.type === "html" && BR.test(prev.value)
          if (!brAlready) out.push({ type: "break" })
        }
        if (part) out.push({ type: "text", value: part })
      })
      ;(parent.children as PhrasingContent[]).splice(index, 1, ...out)
      return index + out.length
    })
  }

/**
 * Tasks of any status, as Obsidian reads them: `- [?] …` or `- [/] …` is a
 * checked task like `- [x]`, its status kept in `data-task` for themes to style.
 */
const remarkTaskStatuses: Plugin<[], MdRoot> = () => (tree) => {
  visit(tree, "listItem", (item: ListItem) => {
    if (item.checked != null) return
    const head = item.children[0]
    const text = head?.type === "paragraph" ? head.children[0] : undefined
    const m = text?.type === "text" && text.value.match(/^\[([^\s\]\\])\](?:[^\S\n]+|$)/)
    if (!m || !text) return
    text.value = text.value.slice(m[0].length)
    item.checked = true
    item.data = { ...item.data, hProperties: { ...item.data?.hProperties, dataTask: m[1] } }
  })
}

type InlineMath = Extract<PhrasingContent, { type: "inlineMath" }>

/** `$$x$$` within a line is display math, as Obsidian shows it, not inline math. */
const remarkInlineDisplayMath: Plugin<[], MdRoot> = () => (tree, file) => {
  const src = String(file.value)
  visit(tree, "inlineMath", (node: InlineMath) => {
    const at = node.position?.start.offset
    if (at == null || !src.startsWith("$$", at)) return
    node.data = { ...node.data, hProperties: { ...node.data?.hProperties, className: ["language-math", "math-display"] } }
  })
}

/**
 * A block id on a line of its own names the block before it, a list, quote or
 * table, the way Obsidian links and embeds it: the id moves onto that block.
 */
const rehypeBlockIds: Plugin<[], HastRoot> = () => (tree) => {
  visit(tree, "element", (node: Element, index, parent) => {
    if (node.tagName !== "p" || !parent || index == null) return
    const kids = node.children.filter((c) => c.type !== "text" || c.value.trim())
    const span = kids[0]
    if (kids.length !== 1 || span.type !== "element" || !(span.properties.className as string[] | undefined)?.includes("block-id")) return
    const prev = parent.children.slice(0, index).findLast((c): c is Element => c.type === "element")
    if (!prev || prev.properties.id) return
    prev.properties.id = span.properties.id
    parent.children.splice(index, 1)
    return index
  })
}

/** ```dataview queries run over the published notes; DataviewJS only gets a notice. */
const remarkDataview: Plugin<[{ lang: Lang; key: string }], MdRoot> =
  ({ lang, key }) =>
  (tree) => {
    visit(tree, "code", (node: Code, index, parent) => {
      if (!parent || index == null) return
      if (node.lang === "dataview" || node.lang === "tasks") {
        const out = node.lang === "tasks" ? renderTasksBlock(node.value, lang) : renderDataview(node.value, lang, key)
        if (typeof out === "string") parent.children[index] = { type: "html", value: out }
        else {
          // TASK results are markdown, parsed in place so each task renders like the rest of the note.
          const root = unified().use(remarkParse).use(remarkGfm).parse(out.markdown)
          parent.children.splice(index, 1, ...(root.children as typeof parent.children))
          return index + root.children.length
        }
      } else if (node.lang === "dataviewjs") parent.children[index] = { type: "html", value: renderDataviewJs(lang) }
      else if (node.lang === "query") parent.children[index] = { type: "html", value: renderSearchBlock(node.value, lang) }
      else if (node.lang === "chart") parent.children[index] = { type: "html", value: renderChart(node.value) }
      else if (node.lang === "leaflet") parent.children[index] = { type: "html", value: renderLeafletBlock(node.value, lang) }
      else if (node.lang === "contributionGraph") parent.children[index] = { type: "html", value: renderContributionGraph(node.value, lang, key) }
      else if (node.lang === "base") parent.children[index] = { type: "html", value: renderBaseBlock(node.value, lang, key) }
    })
    // `= this.field` is an inline query; `$= …` (DataviewJS) stays code.
    visit(tree, "inlineCode", (node: InlineCode, index, parent) => {
      if (!parent || index == null || !/^=\s/.test(node.value)) return
      parent.children[index] = { type: "html", value: renderInlineQuery(node.value.slice(1).trim(), lang, key) }
    })
  }

/** Fenced blocks of a language the vault's plugins render; they go first, so they can replace datme's own. */
const remarkUserCodeBlocks: Plugin<[{ user: UserPlugins; lang: Lang; key: string }], MdRoot> =
  ({ user, lang, key }) =>
  async (tree) => {
    if (!user.codeBlocks.size) return
    const jobs: Promise<void>[] = []
    visit(tree, "code", (node: Code, index, parent) => {
      const render = node.lang && user.codeBlocks.get(node.lang.toLowerCase())
      if (!render || !parent || index == null) return
      jobs.push(
        (async () => {
          let value: string
          try {
            value = String(await render(node.value, { lang, key, meta: node.meta ?? "" }))
          } catch (e) {
            value = `<p class="dataview dv-error">${escapeAttr(node.lang!)}: ${escapeAttr((e as Error).message)}</p>`
          }
          parent.children[parent.children.indexOf(node)] = { type: "html", value }
        })(),
      )
    })
    await Promise.all(jobs)
  }

/** ```mermaid blocks are rendered in the browser; other blocks keep their meta string. */
const remarkMermaid: Plugin<[], MdRoot> = () => (tree) => {
  visit(tree, "code", (node: Code, index, parent) => {
    // rehype-raw drops node data, so the meta (title, {1-3}) travels as an attribute Shiki reads.
    if (node.meta) node.data = { ...node.data, hProperties: { ...node.data?.hProperties, metastring: node.meta } }
    if (node.lang !== "mermaid" || !parent || index == null) return
    parent.children[index] = {
      type: "html",
      value: `<pre class="mermaid">${escapeAttr(node.value)}</pre>`,
    }
  })
}

/** The code of each fenced or indented block, as `<pre><code>`. */
function codeText(tree: HastRoot, change: (code: Element, text: HastText) => void): void {
  visit(tree, "element", (node) => {
    const code = node.tagName === "pre" ? node.children[0] : undefined
    const text = code?.type === "element" && code.tagName === "code" ? code.children[0] : undefined
    if (text?.type === "text") change(code as Element, text)
  })
}

/**
 * hast-util-raw 9.1.1 and later take the first newline of a code block for the one HTML ignores after `<pre>`,
 * so a block that starts with blank lines loses one. They go through rehype-raw as an attribute instead.
 */
const rehypeKeepBlankLines: Plugin<[], HastRoot> = () => (tree) =>
  codeText(tree, (code, text) => {
    const blank = text.value.match(/^\n+(?=[^\n])/)?.[0].length
    if (!blank) return
    code.properties.dataBlankLines = blank
    text.value = text.value.slice(blank)
  })

const rehypeRestoreBlankLines: Plugin<[], HastRoot> = () => (tree) =>
  codeText(tree, (code, text) => {
    text.value = "\n".repeat(Number(code.properties.dataBlankLines ?? 0)) + text.value
    delete code.properties.dataBlankLines
  })

interface DecorateOpts {
  out: Partial<Rendered>
  lang: Lang
}

let dead: { stamp: string; urls: Set<string> } | undefined
/** Dead links of the last `datme check --external`, read once per check. */
function deadLinks(): Set<string> {
  const stamp = deadLinksStamp()
  if (dead?.stamp !== stamp) dead = { stamp, urls: readDeadLinks() }
  return dead.urls
}

// A drawing's labels make a poor description of the note around it.
// A spoiler stays out of excerpts and search, as it stays out of sight.
const SKIP_CLASSES = ["heading-anchor", "katex-mathml", "block-id", "drawing", "spoiler"]

/**
 * Text a reader would see, for search and descriptions: leaves out code blocks
 * (mostly Dataview queries), heading anchors and KaTeX's hidden MathML.
 */
function readable(node: HastRoot | ElementContent): string {
  const parts: string[] = []
  const walk = (n: HastRoot | ElementContent) => {
    if (n.type === "text") parts.push(n.value)
    else if (n.type === "element") {
      if (n.tagName === "pre" || n.tagName === "script" || n.tagName === "style") return
      const cls = (n.properties.className as string[] | undefined) ?? []
      if (cls.some((c) => SKIP_CLASSES.includes(c)) || n.properties.dataCallout === "spoiler") return
      n.children.forEach(walk)
      // Block elements end a word even without whitespace between them.
      if (/^(p|li|h[1-6]|div|td|th|blockquote)$/.test(n.tagName)) parts.push(" ")
    } else if (n.type === "root") n.children.forEach((c) => walk(c as ElementContent))
  }
  walk(node)
  return parts.join("").replace(/\s+/g, " ").trim()
}

/** Links, images, tables and headings, plus hoisting of the leading H1. */
const rehypeDecorate: Plugin<[DecorateOpts], HastRoot> =
  ({ out, lang }) =>
  (tree) => {
    const firstEl = tree.children.find((c) => c.type === "element") as Element | undefined
    if (firstEl?.tagName === "h1") {
      out.h1 = hastToString(firstEl).replace(/#$/, "").trim()
      tree.children.splice(tree.children.indexOf(firstEl), 1)
    }
    // GFM turns a URL or an address in a drawing's text into a link the drawing never had: back to text.
    visit(tree, "element", (drawing: Element) => {
      if (!(drawing.properties.className as string[] | undefined)?.includes("drawing")) return
      visit(drawing, "element", (node: Element, index, parent) => {
        if (node.tagName !== "a" || (node.properties.className as string[] | undefined)?.includes("drawing-link") || !parent || index == null) return
        parent.children.splice(index, 1, ...node.children)
        return index
      })
      return SKIP
    })
    const headings: Heading[] = []
    visit(tree, "element", (node: Element, index, parent) => {
      const tag = node.tagName
      if (/^h[2-4]$/.test(tag) && node.properties.id) {
        headings.push({
          depth: Number(tag[1]),
          id: String(node.properties.id),
          text: hastToString(node).replace(/#$/, "").trim(),
        })
      }
      if (tag === "a") {
        const href = String(node.properties.href ?? "")
        if (/^https?:\/\//.test(href)) {
          node.properties.target = "_blank"
          node.properties.rel = ["noopener", "noreferrer"]
          node.properties.className = [...((node.properties.className as string[]) ?? []), "external"]
          // A link found dead goes to the archived copy; the original stays in the title.
          if (site.archiveDeadLinks && deadLinks().has(href)) {
            node.properties.href = archiveUrl(href)
            node.properties.title = `${t(lang).archivedLink}: ${href}`
            ;(node.properties.className as string[]).push("archived")
          }
        }
      }
      if (tag === "img") node.properties.loading = "lazy"
      // A chart's data table is hidden, so it needs no scrolling frame.
      const chartData = (node.properties.className as string[] | undefined)?.includes("chart-data")
      if (tag === "table" && !chartData && parent && index != null) {
        parent.children[index] = {
          type: "element",
          tagName: "div",
          properties: { className: ["table-wrap"] },
          children: [node],
        }
        return SKIP
      }
    })
    out.headings = headings
    const text = readable(tree)
    out.text = text
    out.words = text ? text.split(" ").length : 0
    // First paragraph in reading order, including ones inside callouts (often a definition).
    let firstP: Element | undefined
    visit(tree, "element", (node: Element) => {
      if (firstP) return SKIP
      if (node.tagName === "pre") return SKIP
      if (node.tagName === "p" && hastToString(node).trim()) firstP = node
    })
    const desc = firstP ? readable(firstP) : text
    out.description = desc.length > 180 ? desc.slice(0, 177).trimEnd() + "…" : desc
  }

/** ```ts title="app.ts" wraps the block in a figure captioned with the file name. */
const rehypeCodeTitle: Plugin<[], HastRoot> = () => (tree) => {
  visit(tree, "element", (node: Element, index, parent) => {
    if (node.tagName !== "pre" || !parent || index == null) return
    const code = node.children.find((c): c is Element => c.type === "element" && c.tagName === "code")
    const meta = String(code?.properties.metastring ?? "")
    const title = meta.match(/(?:title|file(?:name)?)=(?:"([^"]+)"|'([^']+)'|(\S+))/)
    if (!title) return
    parent.children[index] = {
      type: "element",
      tagName: "figure",
      properties: { className: ["code-figure"] },
      children: [{ type: "element", tagName: "figcaption", properties: {}, children: [{ type: "text", value: title[1] ?? title[2] ?? title[3] }] }, node],
    }
    return SKIP
  })
}

/**
 * A paragraph holding nothing but a pasted URL becomes a card with the page's
 * title, description and image, read from it at build time.
 */
const rehypeLinkCards: Plugin<[], HastRoot> = () => async (tree) => {
  if (!site.linkPreviews) return
  const jobs: Promise<void>[] = []
  visit(tree, "element", (node: Element, index, parent) => {
    if (node.tagName !== "p" || !parent || index == null) return
    const kids = node.children.filter((c) => c.type !== "text" || c.value.trim())
    const a = kids[0]
    if (kids.length !== 1 || a.type !== "element" || a.tagName !== "a") return
    const href = String(a.properties.href ?? "")
    // Only a bare URL, as pasted: a link with its own words stays a link.
    if (!/^https?:\/\//.test(href) || hastToString(a).trim() !== href) return
    jobs.push(
      linkPreview(href).then((p) => {
        if (p) parent.children[parent.children.indexOf(node)] = previewCard(href, p)
      }),
    )
  })
  await Promise.all(jobs)
}

/** First mentions of glossary terms link to the note defining them. */
const rehypeGlossary: Plugin<[{ lang: Lang; key: string }], HastRoot> =
  ({ lang, key }) =>
  (tree) =>
    linkTerms(tree, lang, key)

const isElement = (n: ElementContent | undefined): n is Element => n?.type === "element"

/**
 * A copy of each footnote right after its reference, shown in the margin when
 * there is room for it. Only notes whose footnotes are plain paragraphs get
 * them: a list or a code block does not fit in a margin.
 */
const rehypeSidenotes: Plugin<[], HastRoot> = () => (tree) => {
  const notes = new Map<string, ElementContent[]>()
  let plain = true
  visit(tree, "element", (node: Element) => {
    const id = String(node.properties.id ?? "")
    if (node.tagName !== "li" || !id.startsWith("user-content-fn-")) return
    const blocks = node.children.filter(isElement)
    if (blocks.some((b) => b.tagName !== "p")) plain = false
    const parts: ElementContent[] = []
    blocks.forEach((p, i) => {
      if (i) parts.push({ type: "element", tagName: "br", properties: {}, children: [] })
      // Copies: trimming the sidenote must leave the footnote itself as it is.
      parts.push(...structuredClone(p.children.filter((c) => !(isElement(c) && "dataFootnoteBackref" in c.properties))))
    })
    const last = parts.at(-1)
    if (last?.type === "text") last.value = last.value.trimEnd()
    notes.set(id, parts)
    return SKIP
  })
  if (!plain || !notes.size) return
  visit(tree, "element", (node: Element, index, parent) => {
    if (node.tagName !== "sup" || !parent || index == null) return
    const ref = node.children.find((c): c is Element => isElement(c) && "dataFootnoteRef" in c.properties)
    const content = ref && notes.get(String(ref.properties.href).slice(1))
    if (!ref || !content) return
    parent.children.splice(index + 1, 0, {
      type: "element",
      tagName: "span",
      properties: { className: ["sidenote"], role: "note" },
      children: [
        { type: "element", tagName: "span", properties: { className: ["sidenote-number"] }, children: [{ type: "text", value: hastToString(ref) }] },
        { type: "text", value: " " },
        ...structuredClone(content),
      ],
    })
    return index + 2
  })
}

/** Section of a rendered note under a heading or a block id. */
function extractFragment(root: HastRoot, fragment: string): ElementContent[] {
  if (!fragment) return root.children as ElementContent[]
  const id = anchorOf(fragment).slice(1)
  const kids = root.children.filter((c): c is Element => c.type === "element")
  if (fragment.startsWith("^")) {
    let found: Element | undefined
    for (const k of kids) {
      visit(k, "element", (el: Element) => {
        if (el.properties.id === id) found = k
      })
      if (found) break
    }
    return found ? [found] : []
  }
  const start = kids.findIndex((k) => /^h[1-6]$/.test(k.tagName) && k.properties.id === id)
  if (start < 0) return []
  const level = Number(kids[start].tagName[1])
  const out: ElementContent[] = [kids[start]]
  for (const k of kids.slice(start + 1)) {
    if (/^h[1-6]$/.test(k.tagName) && Number(k.tagName[1]) <= level) break
    out.push(k)
  }
  return out
}

const hasClass = (c: ElementContent, names: string[]) =>
  c.type === "element" && ((c.properties.className as string[] | undefined) ?? []).some((n) => names.includes(n))

/** Elements of these classes leave their paragraph, splitting it around them, so no block lands inside a <p>. */
function liftOut(tree: HastRoot, classes: string[]) {
  const blank = (c: ElementContent) => (c.type === "text" && !c.value.trim()) || (c.type === "element" && c.tagName === "br")
  visit(tree, "element", (node: Element, index, parent) => {
    if (node.tagName !== "p" || !parent || index == null || !node.children.some((c) => hasClass(c, classes))) return
    const out: ElementContent[] = []
    let run: ElementContent[] = []
    const flush = () => {
      if (run.some((c) => !blank(c))) out.push({ ...node, properties: { ...node.properties }, children: run })
      run = []
    }
    for (const c of node.children) {
      if (hasClass(c, classes)) {
        flush()
        out.push(c)
      } else run.push(c)
    }
    flush()
    parent.children.splice(index, 1, ...out)
    return index + out.length
  })
}

/** A PDF or a player with its transcript, held in a placeholder by the converter, opens out in place. */
const rehypeBlockEmbeds: Plugin<[], HastRoot> = () => (tree) => {
  liftOut(tree, ["block-embed"])
  visit(tree, "element", (node: Element, index, parent) => {
    if (!hasClass(node, ["block-embed"]) || !parent || index == null) return
    const kids = fromHtml(String(node.properties.dataHtml ?? ""), { fragment: true }).children as ElementContent[]
    parent.children.splice(index, 1, ...kids)
    return index + kids.length
  })
}

/**
 * Ids inside an embed get a prefix of their own, and the links to them with
 * it, so the page never holds an id twice: a heading or block embedded twice,
 * or one of the page itself. A link to the rest of the source goes there.
 */
function scopeIds(nodes: ElementContent[], prefix: string, sourceUrl: string) {
  const ids = new Set<string>()
  const root: HastRoot = { type: "root", children: nodes }
  // An SVG's ids are referenced by url(#…) inside it, and stay as they are.
  visit(root, "element", (el: Element) => {
    if (el.tagName === "svg") return SKIP
    if (el.properties.id != null) {
      ids.add(String(el.properties.id))
      el.properties.id = prefix + String(el.properties.id)
    }
  })
  visit(root, "element", (el: Element) => {
    if (el.tagName === "svg") return SKIP
    const described = el.properties.ariaDescribedBy
    if (Array.isArray(described)) el.properties.ariaDescribedBy = described.map((d) => (ids.has(String(d)) ? prefix + d : d))
    const href = el.properties.href
    if (typeof href !== "string" || !href.startsWith("#") || href === "#") return
    let id = href.slice(1)
    try {
      id = decodeURIComponent(id)
    } catch {
      // keep the raw fragment
    }
    el.properties.href = ids.has(id) ? `#${prefix}${id}` : sourceUrl + href
  })
}

/** Replace ![[note]] placeholders with the rendered target note. */
const rehypeTransclude: Plugin<[{ lang: Lang; stack: string[] }], HastRoot> =
  ({ lang, stack }) =>
  async (tree) => {
    liftOut(tree, ["transclude-ph", "base-ph"])
    // ![[x.base#View]] renders that view of the base in place.
    visit(tree, "element", (node: Element, index, parent) => {
      if (!(node.properties.className as string[] | undefined)?.includes("base-ph") || !parent || index == null) return
      const doc = getVault().docs.get(String(node.properties.dataRel))
      const view = String(node.properties.dataView ?? "") || undefined
      parent.children[index] = {
        type: "element",
        tagName: "div",
        properties: { className: ["base-embed"] },
        children: doc ? (fromHtml(renderBaseView(doc, view, lang, stack[stack.length - 1]), { fragment: true }).children as ElementContent[]) : [],
      }
      return SKIP
    })
    const jobs: Promise<void>[] = []
    let embeds = 0
    visit(tree, "element", (node: Element, index, parent) => {
      const cls = node.properties.className as string[] | undefined
      if (!cls?.includes("transclude-ph") || !parent || index == null) return
      const key = String(node.properties.dataKey)
      const fragment = String(node.properties.dataFragment ?? "")
      const target = getVault().byKey[lang].get(key)
      const prefix = `embed-${++embeds}-`
      jobs.push(
        (async () => {
          let children: ElementContent[] = []
          if (target && !stack.includes(key) && stack.length < 4) {
            // A note with a content warning is cut from its own text, then put behind the same notice; a protected one stays sealed.
            const r = await (target.warning && !target.protected ? renderFull(target, [...stack, key]) : renderNote(target, [...stack, key]))
            children = extractFragment(fromHtml(r.html, { fragment: true }), fragment)
            if (target.warning) {
              const gate = fromHtml(warned("", target.warning, target.url, target.lang), { fragment: true })
              visit(gate, "element", (el: Element) => {
                if ((el.properties.className as string[] | undefined)?.includes("cw-body")) el.children = children
              })
              children = gate.children as ElementContent[]
            }
            scopeIds(children, prefix, target.url)
          }
          const href = target ? target.url + anchorOf(fragment) : "#"
          const embed: Element = {
            type: "element",
            tagName: "div",
            properties: { className: ["transclude"], dataUrl: href },
            children: [
              {
                type: "element",
                tagName: "a",
                properties: { className: ["transclude-src", "internal"], href, dataKey: key },
                children: [{ type: "text", value: `${target?.protected ? "🔒 " : ""}${t(lang).transcludeFrom} ${target?.title ?? key}` }],
              },
              ...children,
            ],
          }
          parent.children[index] = embed
        })(),
      )
    })
    await Promise.all(jobs)
  }

/** Vault path of an /assets/ URL. */
function assetOf(src: string): string | undefined {
  const prefix = withBase("/assets/")
  if (!src.startsWith(prefix)) return undefined
  try {
    return src.slice(prefix.length).split("/").map(decodeURIComponent).join("/")
  } catch {
    return undefined
  }
}

/**
 * Images of the vault get their size, so the page does not jump while they
 * load, and a srcset of resized WebP copies for small screens.
 */
const rehypeImages: Plugin<[], HastRoot> = () => async (tree) => {
  const imgs: Element[] = []
  visit(tree, "element", (node: Element) => {
    // Images of an embedded note were sized when that note rendered.
    if (node.tagName === "img" && !node.properties.decoding && assetOf(String(node.properties.src ?? ""))) imgs.push(node)
  })
  await Promise.all(
    imgs.map(async (img) => {
      const rel = assetOf(String(img.properties.src))!
      const size = await imageSize(rel)
      if (!size) return
      const w = Number(img.properties.width) || undefined
      const h = Number(img.properties.height) || undefined
      // An Obsidian size like ![[x.png|300]] sets the width only; keep the ratio.
      img.properties.width = w ?? size.width
      img.properties.height = h ?? Math.round(((w ?? size.width) * size.height) / size.width)
      img.properties.decoding = "async"
      const blur = await placeholder(rel)
      if (blur) {
        img.properties.style = `background:url(${blur}) center/cover no-repeat`
        img.properties.className = [...((img.properties.className as string[]) ?? []), "lqip"]
      }
      const widths = variantWidths(size.width)
      if (!widths.length) return
      img.properties.srcset = [...widths.map((v) => `${variantPath(rel, v)} ${v}w`), `${img.properties.src} ${size.width}w`].join(", ")
      img.properties.sizes = w ? `(max-width: ${w}px) 100vw, ${w}px` : SIZES
    }),
  )
}

/** Blocks of more than one line get a gutter of line numbers, drawn by CSS so copying skips them. */
const transformerLineNumbers = (): ShikiTransformer => ({
  name: "datme:line-numbers",
  pre(node) {
    const count = this.lines.length
    if (count < 2) return
    this.addClassToHast(node, "line-numbers")
    node.properties.style = `${node.properties.style ?? ""};--ln-digits:${String(count).length}`
  },
})

const autolink: AutolinkOptions = {
  behavior: "append",
  properties: { className: ["heading-anchor"], ariaHidden: "true", tabIndex: -1 },
  content: { type: "text", value: "#" },
}

/** Rendered notes of the current version of the vault. */
const cache = vaultMemo<Promise<Rendered>>()

/** How many renderings are kept in memory, for the dev server to stay bounded. */
export const renderedNotes = () => cache.size

let userPlugins: { version: number; plugins: Promise<UserPlugins> } | undefined
/** The vault's own plugins, loaded again whenever the vault changes in `datme dev`. */
function plugins(): Promise<UserPlugins> {
  const version = getVault().version
  if (userPlugins?.version !== version) userPlugins = { version, plugins: loadUserPlugins(site.vault) }
  return userPlugins.plugins
}

function processorFor(lang: Lang, stack: string[], out: Partial<Rendered>, hardBreaks = false, user: UserPlugins) {
  return unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkAdmonitions)
    .use(remarkTaskStatuses)
    .use(remarkHardBreaks, { enabled: hardBreaks })
    .use(remarkSpoilers, { lang })
    .use(remarkMath)
    .use(remarkInlineDisplayMath)
    .use(remarkCallouts)
    .use(remarkUserCodeBlocks, { user, lang, key: stack[stack.length - 1] })
    .use(remarkDataview, { lang, key: stack[stack.length - 1] })
    .use(remarkDiagrams)
    .use(remarkMermaid)
    .use(user.remark)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeKeepBlankLines)
    .use(rehypeRaw)
    .use(rehypeRestoreBlankLines)
    .use(rehypeBlockEmbeds)
    .use(rehypeBlockIds)
    .use(rehypeKatex)
    .use(rehypeSlug)
    .use(rehypeAutolinkHeadings, autolink)
    .use(rehypeDecorate, { out, lang })
    .use(rehypeCodeTitle)
    .use(rehypeGlossary, { lang, key: stack[stack.length - 1] })
    .use(rehypeLinkCards)
    .use(rehypeSidenotes)
    .use(rehypeHighlight, {
      themes: site.theme.code,
      defaultColor: false,
      fallbackLanguage: "text",
      defaultLanguage: "text",
      addLanguageClass: true,
      // ```ts {2,4-5} marks lines; // [!code highlight|++|--|focus] comments mark them inline.
      transformers: [
        transformerMetaHighlight(),
        transformerNotationHighlight(),
        transformerNotationDiff(),
        transformerNotationFocus(),
        transformerLineNumbers(),
      ],
    })
    .use(user.rehype)
    .use(rehypeTransclude, { lang, stack })
    .use(rehypeImages)
    .use(rehypeTaskLabels)
    .use(rehypeStringify, { allowDangerousHtml: true })
}

/**
 * What a note's HTML depends on beyond its own markdown, so it can be reused
 * across builds: the notes it embeds and the pages its queries read. Undefined
 * when it cannot be cached: a protected note, whose content must not reach the
 * disk unencrypted, and notes reading files or the time, which change unseen.
 */
function cacheDeps(note: Note): string[] | undefined {
  if (note.protected || typstReadsFiles(note.md)) return undefined
  return dependencies(note)
}

/** Whether a ```typst block of the note reads files of the vault, which can change without the note. */
function typstReadsFiles(md: string): boolean {
  return [...md.matchAll(/^(?:[ \t>]|[-*+][ \t]|\d+[.)][ \t])*(`{3,}|~{3,})\s*typst\b[^\n]*\n([\s\S]*?)^[ \t>]*\1/gim)].some((m) => READS_FILES.test(m[2]))
}

type Parts = Omit<Rendered, "description"> & { description?: string }

function renderFull(note: Note, stack: string[]): Promise<Rendered> {
  const variant = stack.length > 1 ? "embed" : "page"
  // An embed is shared only along the same chain of embeds: two chains in a cycle would wait on each other forever.
  const id = `${note.lang}:${variant === "page" ? note.key : stack.join("\0")}:${variant}`
  return cache.get(id, async () => {
    const user = await plugins()
    // Image sizes end up in the HTML, so a replaced image must invalidate it too.
    const deps = cacheDeps(note)
    const diskKey = deps
      ? [
          note.lang,
          // An embed cuts the notes already above it, so its HTML holds only along the same chain.
          variant === "page" ? variant : stack.join("\0"),
          String(note.hardBreaks),
          note.md,
          glossarySignature(note.lang),
          deadLinksStamp(),
          user.signature,
          ...(note.slides ? [JSON.stringify(note.slides), ...getVault().slideThemes] : []),
          ...note.assets.map((a) => `${a}@${stamp(a)}`),
          ...deps,
        ]
      : undefined
    const cached = diskKey && readCache("notes", import.meta.url, diskKey)
    let parts: Parts
    const stats = cacheStats()
    if (cached) stats[deps?.length ? "reusedWithDeps" : "reused"]++
    else stats[diskKey ? "rendered" : "uncached"]++
    if (cached) {
      parts = JSON.parse(cached.toString("utf8"))
      // The placeholders baked into the cached HTML stay in use, so the build must not prune them.
      await Promise.all(note.assets.map((a) => placeholder(a)))
    } else {
      const out: Partial<Rendered> = {}
      const file = await processorFor(note.lang, stack, out, note.hardBreaks, user).process(note.md)
      // A deck is drawn by Marp; the garden's rendering only gives its text, for search and cards.
      const deck =
        note.slides &&
        (await renderSlides(note.md, note.slides, getVault().slideThemes, {
          present: t(note.lang).present,
          slides: t(note.lang).slides,
        }))
      parts = {
        html: deck ? deck.html : (note.slides ? MARP_MISSING : "") + String(file),
        // Slides have no page anchors to list, and their first heading is a slide, not the title.
        h1: deck ? undefined : out.h1,
        headings: deck ? [] : (out.headings ?? []),
        text: out.text ?? "",
        words: out.words ?? 0,
        description: out.description,
      }
      // A notice that a package is missing must go once it is installed.
      if (diskKey && !parts.html.includes("diagram-missing")) writeCache("notes", import.meta.url, diskKey, JSON.stringify(parts))
    }
    // Locked parts are encrypted after the cache, so their text never reaches the disk.
    const html = note.lockedParts.length ? await sealParts(parts.html, note, user) : parts.html
    // The frontmatter description is not part of the markdown, so it is applied after the cache.
    return { ...parts, html, description: note.description ?? parts.description ?? "" }
  })
}

/** Files that only encrypted content uses, put inside it as data URIs. */
function sealedFiles(html: string): string {
  const published = getVault().assets
  return inlineAssets(html, site.vault, (rel) => published.has(rel)).html
}

/** Put each locked part in place of its placeholder, encrypted with its password behind a small unlock form. */
async function sealParts(html: string, note: Note, user: UserPlugins): Promise<string> {
  const s = t(note.lang)
  for (const [i, part] of note.lockedParts.entries()) {
    if (!part.password) {
      html = html.replace(lockedPlaceholder(i), "")
      continue
    }
    const rendered = String(await processorFor(note.lang, [note.key], {}, note.hardBreaks, user).process(part.md))
    const inner = sealedFiles(rendered)
    const payload = await encrypt(inner, part.password, site.encryption.iterations)
    const form =
      `<div class="locked-part" data-lock="${i}">` +
      `<form class="locked" data-payload="${payload}" data-iterations="${site.encryption.iterations}">` +
      `<p>🔒 ${escapeAttrKeepGt(s.lockedPart)}</p>` +
      `<label><span class="sr-only">${escapeAttrKeepGt(s.password)}</span>` +
      `<input type="password" placeholder="${escapeAttrKeepGt(s.password)}" autocomplete="current-password" required></label>` +
      `<button type="submit">${escapeAttrKeepGt(s.unlock)}</button>` +
      `<p class="locked-error" hidden>${escapeAttrKeepGt(s.wrongPassword)}</p></form>` +
      `<div class="locked-content" hidden></div></div>`
    html = html.replace(lockedPlaceholder(i), () => form)
  }
  return html
}

const SEALED: Rendered = { html: "", headings: [], text: "", words: 0, description: "" }

/**
 * Render a note for public use: cards, feeds, search, embeds and the page itself.
 * A protected note renders as empty here, so its content cannot leak anywhere;
 * only renderSecret hands it out, to be encrypted.
 */
export function renderNote(note: Note, stack: string[] = [note.key]): Promise<Rendered> {
  if (note.protected) return Promise.resolve(SEALED)
  const full = renderFull(note, stack)
  // A content warning stands in for the text everywhere but the page, where it opens onto it.
  const { warning } = note
  return warning ? full.then((r) => ({ ...r, html: warned(r.html, warning, note.url, note.lang), text: warning, description: warning })) : full
}

/** The translation a poem is shown beside, rendered like the poem; undefined without one. */
export async function renderTranslation(note: Note): Promise<string | undefined> {
  if (!note.translation || note.protected) return undefined
  return String(await processorFor(note.lang, [note.key], {}, note.hardBreaks, await plugins()).process(note.translation.md))
}

/** HTML the vault's plugins add to the `<head>` of every page. */
export async function userHead(): Promise<string> {
  return (await plugins()).head
}

/** Render already preprocessed markdown that is not a note, such as a canvas card. */
export async function renderMarkdown(md: string, lang: Lang, key: string): Promise<string> {
  return String(await processorFor(lang, [key], {}, false, await plugins()).process(md))
}

/**
 * Fill in the notes embedded in HTML rendered outside any note, such as the
 * feed view on a base's own page.
 */
export async function expandEmbeds(html: string, lang: Lang): Promise<string> {
  if (!html.includes("transclude-ph")) return html
  const processor = unified().use(rehypeTransclude, { lang, stack: [] }).use(rehypeImages).use(rehypeStringify, { allowDangerousHtml: true })
  return processor.stringify(await processor.run(fromHtml(html, { fragment: true })))
}

/** The full rendering of a protected note, only for encrypting its page; its own files are inside. */
export async function renderSecret(note: Note): Promise<Rendered> {
  const r = await renderFull(note, [note.key])
  return { ...r, html: sealedFiles(r.html) }
}
