/**
 * Where a note's comments are, `%%…%%` and `<!-- … -->`. What they hold must
 * never reach the site, so what is code comes from the markdown parser, not
 * from a guess: a stray backtick or a price beside a comment shows nothing of it.
 */
import type { Code } from "mdast"
import { unified } from "unified"
import remarkGfm from "remark-gfm"
import remarkParse from "remark-parse"
import { visit } from "unist-util-visit"

type Span = [from: number, to: number]

interface CodeSpans {
  /** Fenced code blocks; a ```tabs block is markdown the page shows, so only its fence lines and the code in it. */
  fenced: Span[]
  /** Every kind of code, fenced blocks included, in order. */
  all: Span[]
  /** What the parser takes for code and a reader would not: a fence never closed, inline code running into a comment. Read as text, so nothing there loses its protection. */
  broken: Span[]
}

const parser = unified().use(remarkParse).use(remarkGfm)

function codeSpans(md: string): CodeSpans {
  const fenced: Span[] = []
  const other: Span[] = []
  const broken: Span[] = []
  visit(parser.parse(md), (node) => {
    if (node.type !== "code" && node.type !== "inlineCode") return
    const [from, to] = [node.position!.start.offset!, node.position!.end.offset!]
    const block = md.slice(from, to)
    if (node.type === "inlineCode") {
      // A comment opening a line ends the paragraph, so inline code never runs into it.
      return void (/\n[ \t>]*%%/.test(block) ? broken : other).push([from, to])
    }
    // A block indented by four spaces starts at those spaces, a fenced one at its fence.
    const marker = block.match(/^(?:`{3,}|~{3,})/)?.[0]
    if (!marker) return void other.push([from, to])
    const close = block.lastIndexOf("\n") + 1
    const last = block
      .slice(close)
      .replace(/^[\s>]+/, "")
      .trimEnd()
    if (!close || !last.startsWith(marker) || last.replaceAll(marker[0], "")) return void broken.push([from, to])
    if ((node as Code).lang?.toLowerCase() !== "tabs") return void fenced.push([from, to])
    const body = block.indexOf("\n") + 1
    // Each tab is text of its own: the line naming it is blank to the parser, so no code runs from one into the next.
    const inner = codeSpans(block.slice(body, close).replace(/^(?:---|tab:).*$/gim, (line) => " ".repeat(line.length)))
    const shift = ([a, b]: Span): Span => [from + body + a, from + body + b]
    fenced.push([from, from + body], ...inner.fenced.map(shift), [from + close, to])
    other.push(...inner.all.map(shift))
  })
  return { fenced, all: [...fenced, ...other].sort((a, b) => a[0] - b[0]), broken }
}

/** What opens a comment, or math: display math with each `$$` on a line of its own, and inline math, which never holds an HTML comment. */
const COMMENT_OR_MATH =
  /(%%|<!--(?:-?>)?)|^[ \t]*\$\$[ \t]*\n[\s\S]*?^[ \t]*\$\$[ \t]*$|(?<inline>(?<![\\$])\$(?=[^\s$])(?:\\.|(?!<!--)[^$\\\n])*?[^\s\\$]\$(?![\d$]))/gm

/**
 * Where the comment opened at `from` ends, or -1 when nothing ends it. A mark
 * inside a code block it holds, or quoted alone in backticks, is not its end:
 * a section commented out may hold a diagram, whose arrows and comments use them.
 */
function commentEnd(text: string, from: number, open: string): number {
  if (open.endsWith(">")) return from + open.length
  const close = open === "%%" ? "%%" : "-->"
  const first = text.indexOf(close, from + open.length)
  if (first < 0) return -1
  let fence = ""
  for (let at = from + open.length, line = ""; at <= text.length; at += line.length + 1) {
    const end = text.indexOf("\n", at)
    line = text.slice(at, end < 0 ? undefined : end)
    const [, marker, info] = line.match(/^[\s>]*(`{3,}(?=[^`]*$)|~{3,})(.*)$/) ?? []
    if (fence) {
      if (!marker?.startsWith(fence)) continue
      // Another block opens before this one closed: its fence is a slip, so the first mark counts.
      if (info.trim()) return first + close.length
      fence = ""
    } else if (marker) fence = marker
    else {
      for (let i = line.indexOf(close); i >= 0; i = line.indexOf(close, i + close.length)) {
        if (line[i - 1] !== "`" || line[i + close.length] !== "`") return at + i + close.length
      }
    }
  }
  return fence ? first + close.length : -1
}

function scan(md: string): { comments: Span[]; code: CodeSpans } {
  const comments: Span[] = []
  let text = md
  let code = codeSpans(text)
  const inCode = (at: number) => code.all.find(([a, b]) => a <= at && at < b)
  /** A lone `%%` in inline math is text, unless it opens a comment that ends after it: "$20 %%paid 5$ less%%". */
  const holdsComment = (from: number, to: number) => {
    const marks = text.slice(from, to).split("%%").length - 1
    if (marks !== 1) return marks > 1
    return [...text.slice(to).matchAll(/%%/g)].filter((m) => !inCode(to + m.index)).length % 2 === 1
  }
  const next = new RegExp(COMMENT_OR_MATH)
  for (let m = next.exec(text); m; m = next.exec(text)) {
    const from = m.index
    const inside = inCode(from)
    if (inside) next.lastIndex = inside[1]
    else if (m[1] === undefined) {
      const to = from + m[0].length
      // Code binds tighter than a dollar before it.
      if (code.all.some(([a]) => from < a && a < to) || (m.groups!.inline && holdsComment(from, to))) next.lastIndex = from + 1
    } else {
      const to = commentEnd(text, from, m[1])
      if (to < 0) continue
      next.lastIndex = to
      comments.push([from, to])
      // A backtick or a fence it holds pairs with nothing after it: when one did, the rest is read again without it.
      if ([...code.all, ...code.broken].some(([a, b]) => from < a && a < to && b > to)) {
        text = text.slice(0, from) + text.slice(from, to).replace(/[^\n]/g, "x") + text.slice(to)
        code = codeSpans(text)
      }
    }
  }
  return { comments, code }
}

/** Markdown with each comment replaced; a comment mark inside code or math is text. */
export function replaceComments(md: string, comment: (text: string) => string): string {
  if (!/%%|<!--/.test(md)) return md
  let out = ""
  let at = 0
  for (const [from, to] of scan(md).comments) {
    out += md.slice(at, from) + comment(md.slice(from, to))
    at = to
  }
  return out + md.slice(at)
}

/** The lines (from 0) inside a fenced code block. */
export function fencedLines(md: string): Set<number> {
  const lineOf = (offset: number) => md.slice(0, offset).split("\n").length - 1
  const inside = new Set<number>()
  for (const [from, to] of scan(md).code.fenced) for (let line = lineOf(from); line <= lineOf(to - 1); line++) inside.add(line)
  return inside
}
