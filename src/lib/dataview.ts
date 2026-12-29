/**
 * A subset of the Dataview Query Language, run at build time over the
 * published notes only, so a query can never reveal a private note.
 *
 *   LIST [expr] | TABLE [WITHOUT ID] expr [AS "Name"], ... | TASK | CALENDAR expr
 *   FROM #tag | "folder" | [[note]] combined with AND, OR, -, ! and ( )
 *   WHERE expr · FLATTEN expr [AS name] · GROUP BY expr [AS name]
 *   SORT expr [ASC|DESC], ... · LIMIT n
 */

import { isDateOnly } from "./calendar"

export interface Link {
  kind: "link"
  key?: string
  title: string
  url?: string
}

/** A length of time: calendar months apart, since they vary in length, and the rest in milliseconds. */
export interface Duration {
  kind: "duration"
  months: number
  ms: number
}

export type Value = string | number | boolean | null | Date | Link | Duration | Value[] | { [k: string]: Value }

/** A `- [ ] task` line of a note. */
export interface Task {
  /** The line as written after the checkbox, links already turned into HTML. */
  text: string
  /** The character between the brackets: " ", "x", or a custom status such as "/". */
  status: string
  /** 1-based line in the note's published markdown. */
  line: number
  tags: string[]
  /** Dates of the Tasks plugin (📅 due…) and inline [key:: value] fields. */
  fields: Record<string, string>
  /** Text of the heading the task sits under, if any. */
  heading?: string
}

/** Dates written with the emoji of the Obsidian Tasks plugin. */
const TASK_DATES: Record<string, string> = { "📅": "due", "⏳": "scheduled", "🛫": "start", "✅": "completion", "➕": "created" }

/** Tasks of a note's markdown, outside code blocks. */
export function extractTasks(md: string): Task[] {
  const tasks: Task[] = []
  let fence: string | undefined
  let heading: string | undefined
  md.split("\n").forEach((line, i) => {
    const f = line.match(/^\s*(`{3,}|~{3,})/)
    if (f && (!fence || f[1].startsWith(fence))) {
      fence = fence ? undefined : f[1]
      return
    }
    if (fence) return
    const h = line.match(/^#{1,6}\s+(.*?)\s*#*$/)
    if (h) heading = h[1].replace(/<[^>]+>/g, "")
    const m = line.match(/^\s*(?:[-*+]|\d+[.)])\s+\[(.)\]\s+(.*)$/)
    if (!m) return
    const text = m[2].trim()
    const fields: Record<string, string> = {}
    for (const [emoji, name] of Object.entries(TASK_DATES)) {
      const d = text.match(new RegExp(`${emoji}\\uFE0F?\\s*(\\d{4}-\\d{2}-\\d{2})`, "u"))
      if (d) fields[name] = d[1]
    }
    for (const f of text.matchAll(/[[(]([\p{L}\p{N}_ -]+)::\s*([^\])]*)[\])]/gu)) fields[f[1].trim()] = f[2].trim()
    const tags = [...text.matchAll(/(?:^|[\s>])#([\p{L}_][\p{L}\p{N}_/-]*)/gu)].map((t) => "#" + t[1])
    tasks.push({ text, status: m[1], line: i + 1, tags, fields, ...(heading ? { heading } : {}) })
  })
  return tasks
}

/** What the engine needs to know about a published note. */
export interface Page {
  key: string
  title: string
  url: string
  dir: string
  stem: string
  tags: string[]
  explicitTags: string[]
  created?: Date
  updated?: Date
  fields: Record<string, unknown>
  outlinks: string[]
  inlinks: string[]
  tasks?: Task[]
}

export class DataviewError extends Error {
  constructor(message?: string) {
    super(message)
  }
}
export class Unsupported extends Error {
  constructor(message?: string) {
    super(message)
  }
}

// ---------- tokens ----------

type Tok =
  | { t: "str"; v: string }
  | { t: "num"; v: number }
  | { t: "id"; v: string }
  | { t: "tag"; v: string }
  | { t: "link"; v: string }
  | { t: "op"; v: string }

const KEYWORDS = new Set(["FROM", "WHERE", "SORT", "LIMIT", "FLATTEN", "GROUP", "AS", "AND", "OR", "ASC", "DESC", "WITHOUT", "ID", "BY"])

function tokenize(src: string): Tok[] {
  const out: Tok[] = []
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (/\s/.test(c)) {
      i++
      continue
    }
    if (c === '"' || c === "'") {
      let j = i + 1
      let v = ""
      while (j < src.length && src[j] !== c) {
        // Only the quote and the backslash are escaped: `"\\s+"` stays a pattern, as in Dataview.
        if (src[j] === "\\" && (src[j + 1] === c || src[j + 1] === "\\")) j++
        v += src[j++]
      }
      if (j >= src.length) throw new DataviewError("unterminated string")
      out.push({ t: "str", v })
      i = j + 1
      continue
    }
    if (src.startsWith("[[", i)) {
      const j = src.indexOf("]]", i)
      if (j < 0) throw new DataviewError("unterminated link")
      out.push({ t: "link", v: src.slice(i + 2, j) })
      i = j + 2
      continue
    }
    const tag = src.slice(i).match(/^#[\p{L}\p{N}_/-]+/u)
    if (tag) {
      out.push({ t: "tag", v: tag[0].slice(1) })
      i += tag[0].length
      continue
    }
    // date(2024-01-05) is a date literal in Dataview, not 2024 minus 1 minus 5.
    const iso = out.at(-1)?.v === "(" && String(out.at(-2)?.v).toLowerCase() === "date" ? src.slice(i).match(ISO) : null
    if (iso) {
      out.push({ t: "str", v: iso[0] })
      i += iso[0].length
      continue
    }
    // dur(1 day) is a duration literal: its text up to the parenthesis.
    const span = out.at(-1)?.v === "(" && String(out.at(-2)?.v).toLowerCase() === "dur" ? src.slice(i).match(/^\d[^)"']*/) : null
    if (span) {
      out.push({ t: "str", v: span[0].trim() })
      i += span[0].length
      continue
    }
    const num = src.slice(i).match(/^\d+(\.\d+)?/)
    if (num) {
      out.push({ t: "num", v: Number(num[0]) })
      i += num[0].length
      continue
    }
    const id = src.slice(i).match(/^[\p{L}_][\p{L}\p{N}_-]*/u)
    if (id) {
      out.push({ t: "id", v: id[0] })
      i += id[0].length
      continue
    }
    const op = src.slice(i).match(/^(!=|<=|>=|=>|=|<|>|\+|-|\*|\/|\(|\)|,|!|\.|\[|\]|&|\|)/)
    if (op) {
      out.push({ t: "op", v: op[0] })
      i += op[0].length
      continue
    }
    throw new DataviewError(`unexpected "${c}"`)
  }
  return out
}

// ---------- syntax ----------

type Expr =
  | { k: "lit"; v: Value }
  | { k: "var"; name: string }
  | { k: "member"; obj: Expr; name: string }
  | { k: "index"; obj: Expr; idx: Expr }
  | { k: "call"; fn: string; args: Expr[] }
  | { k: "not"; e: Expr }
  | { k: "neg"; e: Expr }
  | { k: "bin"; op: string; a: Expr; b: Expr }
  | { k: "link"; target: string }
  | { k: "lambda"; params: string[]; body: Expr }

type Source =
  | { k: "tag"; tag: string }
  | { k: "folder"; path: string }
  | { k: "link"; target: string }
  | { k: "not"; s: Source }
  | { k: "and" | "or"; a: Source; b: Source }

type Step =
  | { k: "where"; e: Expr }
  | { k: "flatten"; e: Expr; as: string }
  | { k: "group"; e: Expr; as: string }
  | { k: "sort"; keys: { e: Expr; desc: boolean }[] }
  | { k: "limit"; n: number }

export interface Query {
  type: "list" | "table" | "task" | "calendar"
  withoutId: boolean
  columns: { e: Expr; name: string }[]
  from?: Source
  steps: Step[]
}

class Parser {
  i = 0
  constructor(private toks: Tok[]) {}
  peek(o = 0) {
    return this.toks[this.i + o]
  }
  isKw(word: string, o = 0) {
    const t = this.peek(o)
    return t?.t === "id" && t.v.toUpperCase() === word
  }
  isOp(op: string) {
    const t = this.peek()
    return t?.t === "op" && t.v === op
  }
  eatKw(word: string) {
    if (!this.isKw(word)) return false
    this.i++
    return true
  }
  eatOp(op: string) {
    if (!this.isOp(op)) return false
    this.i++
    return true
  }
  expectOp(op: string) {
    if (!this.eatOp(op)) throw new DataviewError(`expected "${op}"`)
  }
  atClause() {
    return ["FROM", "WHERE", "SORT", "LIMIT", "FLATTEN", "GROUP"].some((w) => this.isKw(w))
  }

  query(): Query {
    const head = this.peek()
    if (head?.t !== "id") throw new DataviewError("a query starts with LIST, TABLE, TASK or CALENDAR")
    const type = head.v.toUpperCase()
    this.i++
    if (!["LIST", "TABLE", "TASK", "CALENDAR"].includes(type)) throw new Unsupported(`${type} queries`)
    const q: Query = { type: type.toLowerCase() as Query["type"], withoutId: false, columns: [], steps: [] }
    if (this.isKw("WITHOUT") && this.isKw("ID", 1)) {
      this.i += 2
      q.withoutId = true
    }
    if (q.type !== "task" && this.peek() && !this.atClause()) {
      do {
        const e = this.expr()
        let name = describe(e)
        if (this.eatKw("AS")) {
          const t = this.peek()
          if (!t || (t.t !== "str" && t.t !== "id")) throw new DataviewError("expected a column name after AS")
          name = String(t.v)
          this.i++
        }
        q.columns.push({ e, name })
      } while (q.type === "table" && this.eatOp(","))
    }
    if (q.type === "calendar" && !q.columns.length) throw new DataviewError("CALENDAR needs a date field, as in CALENDAR file.ctime")
    while (this.peek()) {
      if (this.eatKw("FROM")) q.from = this.sourceOr()
      else if (this.eatKw("WHERE")) q.steps.push({ k: "where", e: this.expr() })
      else if (this.eatKw("FLATTEN")) {
        const e = this.expr()
        const as = this.eatKw("AS") ? String(this.next("id").v) : describe(e)
        q.steps.push({ k: "flatten", e, as })
      } else if (this.eatKw("SORT")) {
        const keys: { e: Expr; desc: boolean }[] = []
        do {
          const e = this.expr()
          const desc = this.eatKw("DESC") || (this.eatKw("DESCENDING") ? true : (this.eatKw("ASC") || this.eatKw("ASCENDING"), false))
          keys.push({ e, desc })
        } while (this.eatOp(","))
        q.steps.push({ k: "sort", keys })
      } else if (this.eatKw("LIMIT")) q.steps.push({ k: "limit", n: Number(this.next("num").v) })
      else if (this.isKw("GROUP") && this.isKw("BY", 1)) {
        this.i += 2
        const e = this.expr()
        const as = this.eatKw("AS") ? String(this.next("id").v) : describe(e)
        q.steps.push({ k: "group", e, as })
      } else throw new DataviewError(`unexpected "${String(this.peek()!.v)}"`)
    }
    return q
  }

  /** The parameters of a lambda, `(x, y) =>`, read past when the tokens after "(" are one. */
  lambdaParams(): string[] | undefined {
    const params: string[] = []
    let j = this.i
    while (this.toks[j]?.t === "id") {
      params.push(String(this.toks[j++].v))
      if (this.toks[j]?.t !== "op" || this.toks[j].v !== ",") break
      j++
    }
    const [close, arrow] = [this.toks[j], this.toks[j + 1]]
    if (close?.t !== "op" || close.v !== ")" || arrow?.t !== "op" || arrow.v !== "=>") return undefined
    this.i = j + 2
    return params
  }

  next(t: Tok["t"]) {
    const tok = this.peek()
    if (tok?.t !== t) throw new DataviewError(`expected ${t}`)
    this.i++
    return tok
  }

  sourceOr(): Source {
    let a = this.sourceAnd()
    while (this.eatKw("OR")) a = { k: "or", a, b: this.sourceAnd() }
    return a
  }
  sourceAnd(): Source {
    let a = this.sourceUnary()
    while (this.eatKw("AND")) a = { k: "and", a, b: this.sourceUnary() }
    return a
  }
  sourceUnary(): Source {
    if (this.eatOp("-") || this.eatOp("!")) return { k: "not", s: this.sourceUnary() }
    if (this.eatOp("(")) {
      const s = this.sourceOr()
      this.expectOp(")")
      return s
    }
    const t = this.peek()
    this.i++
    if (t?.t === "tag") return { k: "tag", tag: t.v }
    if (t?.t === "str") return { k: "folder", path: t.v }
    if (t?.t === "link") return { k: "link", target: t.v }
    throw new DataviewError('FROM expects #tags, "folders" or [[links]]')
  }

  expr(): Expr {
    return this.or()
  }
  or(): Expr {
    let a = this.and()
    while (this.eatKw("OR") || this.eatOp("|")) a = { k: "bin", op: "or", a, b: this.and() }
    return a
  }
  and(): Expr {
    let a = this.not()
    while (this.eatKw("AND") || this.eatOp("&")) a = { k: "bin", op: "and", a, b: this.not() }
    return a
  }
  not(): Expr {
    if (this.eatOp("!")) return { k: "not", e: this.not() }
    return this.compare()
  }
  compare(): Expr {
    let a = this.add()
    for (;;) {
      const t = this.peek()
      if (t?.t === "op" && ["=", "!=", "<", ">", "<=", ">="].includes(t.v)) {
        this.i++
        a = { k: "bin", op: t.v, a, b: this.add() }
      } else return a
    }
  }
  add(): Expr {
    let a = this.mul()
    for (;;) {
      if (this.isOp("+") || this.isOp("-")) {
        const op = String(this.peek()!.v)
        this.i++
        a = { k: "bin", op, a, b: this.mul() }
      } else return a
    }
  }
  mul(): Expr {
    let a = this.unary()
    for (;;) {
      if (this.isOp("*") || this.isOp("/")) {
        const op = String(this.peek()!.v)
        this.i++
        a = { k: "bin", op, a, b: this.unary() }
      } else return a
    }
  }
  unary(): Expr {
    if (this.eatOp("-")) return { k: "neg", e: this.unary() }
    return this.postfix()
  }
  postfix(): Expr {
    let e = this.primary()
    for (;;) {
      if (this.eatOp(".")) {
        const t = this.next("id")
        e = { k: "member", obj: e, name: String(t.v) }
      } else if (this.eatOp("[")) {
        const idx = this.expr()
        this.expectOp("]")
        e = { k: "index", obj: e, idx }
      } else return e
    }
  }
  primary(): Expr {
    const t = this.peek()
    if (!t) throw new DataviewError("unexpected end of query")
    this.i++
    if (t.t === "str") return { k: "lit", v: t.v }
    if (t.t === "num") return { k: "lit", v: t.v }
    if (t.t === "link") return { k: "link", target: t.v }
    if (t.t === "tag") return { k: "lit", v: "#" + t.v }
    if (t.t === "op" && t.v === "(") {
      const params = this.lambdaParams()
      if (params) return { k: "lambda", params, body: this.expr() }
      const e = this.expr()
      this.expectOp(")")
      return e
    }
    if (t.t === "id") {
      const word = t.v.toLowerCase()
      if (word === "true" || word === "false") return { k: "lit", v: word === "true" }
      if (word === "null" || word === "nil") return { k: "lit", v: null }
      if (this.eatOp("(")) {
        const args: Expr[] = []
        if (!this.isOp(")")) {
          do args.push(this.expr())
          while (this.eatOp(","))
        }
        this.expectOp(")")
        return { k: "call", fn: word, args }
      }
      if (KEYWORDS.has(t.v.toUpperCase())) throw new DataviewError(`unexpected ${t.v}`)
      return { k: "var", name: t.v }
    }
    throw new DataviewError(`unexpected "${String(t.v)}"`)
  }
}

function describe(e: Expr): string {
  if (e.k === "var") return e.name
  if (e.k === "member") return `${describe(e.obj)}.${e.name}`
  if (e.k === "call") return `${e.fn}(…)`
  return "value"
}

export function parseQuery(src: string): Query {
  const p = new Parser(tokenize(src))
  return p.query()
}

// ---------- evaluation ----------

type Row = Record<string, Value>

export interface Engine {
  pages: Page[]
  current?: Page
  resolve(target: string): Page | undefined
}

const ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?/

/** Moments date() understands by name; all but `now` are the start of a day. */
const DATE_WORDS = ["today", "tomorrow", "yesterday", "now"]

function linkTo(page: Page): Link {
  return { kind: "link", key: page.key, title: page.title, url: page.url }
}

/** A frontmatter value as queries read it: dates and `[[links]]` typed, in lists and maps too. */
export function toValue(v: unknown, engine: Engine): Value {
  if (v == null) return null
  if (Array.isArray(v)) return v.map((x) => toValue(x, engine))
  if (v instanceof Date) return v
  if (typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toValue(x, engine)]))
  if (typeof v === "string") {
    if (ISO.test(v) && !Number.isNaN(Date.parse(v))) return new Date(v)
    const link = v.match(/^\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]$/)
    if (link) {
      const page = engine.resolve(link[1])
      return page ? { ...linkTo(page), title: link[2] ?? page.title } : { kind: "link", title: link[2] ?? link[1] }
    }
    return v
  }
  return v as Value
}

const indexes = new WeakMap<Page[], Map<string, Page>>()

/** The page of a key, through an index built once per page list. */
export function pageOf(engine: Engine, key: string): Page | undefined {
  let index = indexes.get(engine.pages)
  if (!index) indexes.set(engine.pages, (index = new Map(engine.pages.map((p) => [p.key, p]))))
  return index.get(key)
}

/** A value derived from a page, computed once per page list, so a query over N pages stays linear. */
export function memo<T>(cache: WeakMap<Page[], WeakMap<Page, T>>, page: Page, engine: Engine, make: () => T): T {
  let byPage = cache.get(engine.pages)
  if (!byPage) cache.set(engine.pages, (byPage = new WeakMap()))
  let v = byPage.get(page)
  if (v === undefined) byPage.set(page, (v = make()))
  return v
}

const rows = new WeakMap<Page[], WeakMap<Page, Row>>()

function rowOf(page: Page, engine: Engine): Row {
  return memo(rows, page, engine, () => buildRow(page, engine))
}

function buildRow(page: Page, engine: Engine): Row {
  const fields: Row = {}
  for (const [k, v] of Object.entries(page.fields)) {
    fields[k] = toValue(v, engine)
    fields[k.toLowerCase()] ??= fields[k]
  }
  const byKey = (keys: string[]) =>
    keys
      .map((k) => pageOf(engine, k))
      .filter((p): p is Page => !!p)
      .map(linkTo)
  fields.file = {
    name: page.stem,
    path: page.key + ".md",
    folder: page.dir,
    link: linkTo(page),
    tags: page.tags.flatMap((t) => t.split("/").map((_, i, a) => "#" + a.slice(0, i + 1).join("/"))),
    etags: page.explicitTags.map((t) => "#" + t),
    ctime: page.created ?? null,
    cday: page.created ? stripTime(page.created) : null,
    mtime: page.updated ?? null,
    mday: page.updated ? stripTime(page.updated) : null,
    outlinks: byKey(page.outlinks),
    inlinks: byKey(page.inlinks),
  }
  return fields
}

function isLink(v: Value): v is Link {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Date) && (v as Link).kind === "link"
}

const isDur = (v: Value): v is Duration => typeof v === "object" && v !== null && (v as Duration).kind === "duration"
const DAY = 86_400_000

/** Units dur() reads, with their length in months and milliseconds. */
const UNITS: [string[], number, number][] = [
  [["y", "yr", "yrs", "year", "years"], 12, 0],
  [["mo", "mos", "month", "months"], 1, 0],
  [["w", "wk", "wks", "week", "weeks"], 0, 7 * DAY],
  [["d", "day", "days"], 0, DAY],
  [["h", "hr", "hrs", "hour", "hours"], 0, 3_600_000],
  [["m", "min", "mins", "minute", "minutes"], 0, 60_000],
  [["s", "sec", "secs", "second", "seconds"], 0, 1000],
]

/** A duration written as "3 days", "1 hour, 30 minutes" or "2wk"; null when it is not one. */
function parseDur(src: string): Duration | null {
  if (!/^\s*(\d+(\.\d+)?\s*[a-z]+\s*,?\s*)+$/i.test(src)) return null
  const d: Duration = { kind: "duration", months: 0, ms: 0 }
  for (const [, n, unit] of src.toLowerCase().matchAll(/(\d+(?:\.\d+)?)\s*([a-z]+)/g)) {
    const u = UNITS.find(([names]) => names.includes(unit))
    if (!u) return null
    d.months += Number(n) * u[1]
    d.ms += Number(n) * u[2]
  }
  return d
}

/** A duration as Dataview shows it: "1 year, 2 days, 3 hours". */
export function durationText(d: Duration): string {
  const parts: string[] = []
  const add = (n: number, unit: string) => n && parts.push(`${n} ${unit}${Math.abs(n) === 1 ? "" : "s"}`)
  add(Math.trunc(d.months / 12), "year")
  add(d.months % 12, "month")
  let ms = d.ms
  for (const [unit, size] of [
    ["day", DAY],
    ["hour", 3_600_000],
    ["minute", 60_000],
    ["second", 1000],
  ] as const) {
    add(Math.trunc(ms / size), unit)
    ms %= size
  }
  return parts.join(", ") || "0 seconds"
}

/** A date moved by a duration, months first, as Luxon does. */
function shift(d: Date, by: Duration, sign: number): Date {
  const out = new Date(d)
  const day = out.getUTCDate()
  out.setUTCDate(1)
  out.setUTCMonth(out.getUTCMonth() + sign * by.months)
  // Jan 31 plus a month is the last day of February, not March 2 or 3.
  out.setUTCDate(Math.min(day, new Date(Date.UTC(out.getUTCFullYear(), out.getUTCMonth() + 1, 0)).getUTCDate()))
  return new Date(out.getTime() + sign * by.ms)
}

/** A date whose UTC fields are its calendar fields: as written for a date-only value, else local. */
const wall = (d: Date) => (isDateOnly(d) ? d : new Date(d.getTime() - d.getTimezoneOffset() * 60_000))

/** The day of a date, as a date-only value. */
function stripTime(d: Date): Date {
  const x = wall(d)
  return new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()))
}

/** A date in a Luxon format, such as "yyyy-MM-dd" or "EEEE d MMMM", with 'quoted' text kept. */
function dateformat(d: Date, format: string): string {
  const x = wall(d)
  const name = (o: Intl.DateTimeFormatOptions) => x.toLocaleDateString("en-US", { ...o, timeZone: "UTC" })
  const two = (n: number) => String(n).padStart(2, "0")
  const h = x.getUTCHours()
  const tokens: Record<string, () => string | number> = {
    yyyy: () => x.getUTCFullYear(),
    yy: () => two(x.getUTCFullYear() % 100),
    MMMM: () => name({ month: "long" }),
    MMM: () => name({ month: "short" }),
    MM: () => two(x.getUTCMonth() + 1),
    M: () => x.getUTCMonth() + 1,
    dd: () => two(x.getUTCDate()),
    d: () => x.getUTCDate(),
    EEEE: () => name({ weekday: "long" }),
    EEE: () => name({ weekday: "short" }),
    HH: () => two(h),
    H: () => h,
    hh: () => two(((h + 11) % 12) + 1),
    h: () => ((h + 11) % 12) + 1,
    mm: () => two(x.getUTCMinutes()),
    m: () => x.getUTCMinutes(),
    ss: () => two(x.getUTCSeconds()),
    s: () => x.getUTCSeconds(),
    a: () => (h < 12 ? "AM" : "PM"),
  }
  return format.replace(/'([^']*)'|yyyy|yy|MMMM|MMM|MM|M|dd|d|EEEE|EEE|HH|H|hh|h|mm|m|ss|s|a/g, (t, quoted?: string) => quoted ?? String(tokens[t]()))
}

/** + and - over numbers, dates and durations; + joins anything else as text. */
function arithmetic(op: "+" | "-", a: Value, b: Value): Value {
  const sign = op === "+" ? 1 : -1
  if (typeof a === "number" && typeof b === "number") return a + sign * b
  if (a instanceof Date && isDur(b)) return shift(a, b, sign)
  if (isDur(a) && isDur(b)) return { kind: "duration", months: a.months + sign * b.months, ms: a.ms + sign * b.ms }
  if (op === "-") return a instanceof Date && b instanceof Date ? { kind: "duration", months: 0, ms: a.getTime() - b.getTime() } : null
  return isDur(a) && b instanceof Date ? shift(b, a, 1) : text(a) + text(b)
}

function pattern(src: string): RegExp {
  try {
    return new RegExp(src)
  } catch {
    throw new DataviewError(`invalid pattern "${src}"`)
  }
}

function scalar(v: Value): string | number | boolean | null {
  if (v instanceof Date) return v.getTime()
  // Months count as 30 days, enough to order durations.
  if (isDur(v)) return v.months * 30 * DAY + v.ms
  if (isLink(v)) return v.key ?? v.title
  if (Array.isArray(v) || (typeof v === "object" && v !== null)) return JSON.stringify(v)
  return v
}

function equals(a: Value, b: Value): boolean {
  if (a == null || b == null) return a == null && b == null
  return scalar(a) === scalar(b)
}

export function compare(a: Value, b: Value): number {
  if (a == null && b == null) return 0
  if (a == null) return 1
  if (b == null) return -1
  if (isLink(a) && isLink(b)) return a.title.localeCompare(b.title)
  const x = scalar(a)
  const y = scalar(b)
  if (typeof x === "number" && typeof y === "number") return x - y
  return String(x).localeCompare(String(y), undefined, { numeric: true })
}

/** The order of SORT, sort() and groups, as Dataview's: a missing value is the lowest, so first going up. */
function order(a: Value, b: Value): number {
  if (a == null || b == null) return (a == null ? 0 : 1) - (b == null ? 0 : 1)
  return compare(a, b)
}

const truthy = (v: Value) => !(v == null || v === false || v === "" || v === 0 || (Array.isArray(v) && v.length === 0))

function text(v: Value): string {
  if (v == null) return ""
  if (isLink(v)) return v.title
  if (v instanceof Date) return v.toISOString()
  if (isDur(v)) return durationText(v)
  if (Array.isArray(v)) return v.map(text).join(", ")
  return String(v)
}

function evaluate(e: Expr, row: Row, engine: Engine): Value {
  switch (e.k) {
    case "lit":
      return e.v
    case "var": {
      if (e.name === "this") return engine.current ? (rowOf(engine.current, engine) as Value) : null
      return row[e.name] ?? row[e.name.toLowerCase()] ?? null
    }
    case "link": {
      const page = engine.resolve(e.target.split("|")[0].split("#")[0])
      return page ? linkTo(page) : { kind: "link", title: e.target }
    }
    case "member": {
      const obj = evaluate(e.obj, row, engine)
      if (isLink(obj)) {
        const page = obj.key ? pageOf(engine, obj.key) : undefined
        // link.file is the linked page's file object, or null when it is not published.
        if (e.name === "file") return page ? (rowOf(page, engine).file as Value) : null
        return page ? (rowOf(page, engine)[e.name] ?? null) : null
      }
      if (Array.isArray(obj)) return obj.map((x) => evaluate({ k: "member", obj: { k: "lit", v: x }, name: e.name }, row, engine))
      if (obj && typeof obj === "object" && !(obj instanceof Date)) {
        const rec = obj as Record<string, Value>
        return rec[e.name] ?? rec[e.name.toLowerCase()] ?? null
      }
      return null
    }
    case "index": {
      const obj = evaluate(e.obj, row, engine)
      const idx = evaluate(e.idx, row, engine)
      if (Array.isArray(obj) && typeof idx === "number") return obj[idx] ?? null
      if (obj && typeof obj === "object" && typeof idx === "string") return (obj as Record<string, Value>)[idx] ?? null
      return null
    }
    case "not":
      return !truthy(evaluate(e.e, row, engine))
    case "neg": {
      const v = evaluate(e.e, row, engine)
      return typeof v === "number" ? -v : null
    }
    case "bin": {
      if (e.op === "and") return truthy(evaluate(e.a, row, engine)) && truthy(evaluate(e.b, row, engine))
      if (e.op === "or") return truthy(evaluate(e.a, row, engine)) || truthy(evaluate(e.b, row, engine))
      const a = evaluate(e.a, row, engine)
      const b = evaluate(e.b, row, engine)
      switch (e.op) {
        case "=":
          return equals(a, b)
        case "!=":
          return !equals(a, b)
        case "<":
          return a != null && b != null && compare(a, b) < 0
        case ">":
          return a != null && b != null && compare(a, b) > 0
        case "<=":
          return a != null && b != null && compare(a, b) <= 0
        case ">=":
          return a != null && b != null && compare(a, b) >= 0
        case "+":
        case "-":
          return arithmetic(e.op, a, b)
        case "*":
          return typeof a === "number" && typeof b === "number" ? a * b : null
        default: // "/", the last operator the parser makes
          return typeof a === "number" && typeof b === "number" && b !== 0 ? a / b : null
      }
    }
    case "call": {
      // date(today) names a moment, not a field: Dataview writes it without quotes.
      const [first] = e.args
      if (e.fn === "date" && first?.k === "var" && DATE_WORDS.includes(first.name.toLowerCase())) {
        return call("date", [first.name.toLowerCase()], engine)
      }
      // A lambda argument, (x) => x > 1, is a function of its parameters over the current row.
      const fns = e.args.map((a) =>
        a.k === "lambda"
          ? (...xs: Value[]) => evaluate(a.body, { ...row, ...Object.fromEntries(a.params.map((p, i) => [p, xs[i] ?? null])) }, engine)
          : undefined,
      )
      return call(
        e.fn,
        e.args.map((a) => (a.k === "lambda" ? null : evaluate(a, row, engine))),
        engine,
        fns,
      )
    }
    case "lambda":
      throw new DataviewError("a lambda, (x) => …, is only an argument of filter, map, any or all")
  }
}

/** Functions of one value that a list maps over and null passes through, as in Dataview. */
const BROADCAST = new Set(["dur", "dateformat", "striptime", "localtime", "replace", "padleft", "padright", "substring", "truncate"])

/** Dataview functions datme does not run yet: a warning in `datme check`, not an error. */
const LATER = new Set(
  "array object embed elink trunc floor ceil product reduce average minby maxby containsword firstvalue none slice regextest regexreplace ldefault hash display durationformat currencyformat".split(
    " ",
  ),
)

type Fn = (...xs: Value[]) => Value

function call(fn: string, args: Value[], engine: Engine, fns: (Fn | undefined)[] = []): Value {
  const [a, b, c] = args
  const f = fns[1]
  const str = (v: Value) => (v == null ? "" : text(v))
  if (BROADCAST.has(fn)) {
    if (Array.isArray(a)) return a.map((x) => call(fn, [x, ...args.slice(1)], engine))
    if (a == null) return null
  }
  switch (fn) {
    case "contains":
      // Each element of a list is searched as contains would, so text in a list matches in part; econtains matches whole elements.
      return Array.isArray(a) ? a.some((x) => call("contains", [x, b], engine) === true) : call("econtains", [a, b], engine)
    case "econtains":
      if (Array.isArray(a)) return a.some((x) => equals(x, b))
      if (typeof a === "string") return a.includes(str(b))
      if (isLink(a) && isLink(b)) return equals(a, b)
      if (a && typeof a === "object" && !(a instanceof Date)) return str(b) in (a as object)
      return false
    case "icontains":
      if (Array.isArray(a)) return a.some((x) => call("icontains", [x, b], engine) === true)
      return str(a).toLowerCase().includes(str(b).toLowerCase())
    case "startswith":
      return str(a).startsWith(str(b))
    case "endswith":
      return str(a).endsWith(str(b))
    case "length":
      return Array.isArray(a) ? a.length : a && typeof a === "object" && !(a instanceof Date) && !isLink(a) ? Object.keys(a).length : str(a).length
    case "lower":
      return str(a).toLowerCase()
    case "upper":
      return str(a).toUpperCase()
    case "default":
      return a ?? b ?? null
    case "choice":
      return truthy(a) ? b : (c ?? null)
    case "join":
      return Array.isArray(a) ? a.map(str).join(b == null ? ", " : str(b)) : str(a)
    case "list":
      return args
    case "number": {
      const n = Number.parseFloat(str(a))
      return Number.isNaN(n) ? null : n
    }
    case "string":
      return str(a)
    case "round":
      return typeof a === "number" ? Number(a.toFixed(typeof b === "number" ? Math.min(100, Math.max(0, Math.trunc(b) || 0)) : 0)) : null
    case "min":
      return (Array.isArray(a) ? a : args).reduce<Value>((m, x) => (m == null || compare(x, m) < 0 ? x : m), null)
    case "max":
      return (Array.isArray(a) ? a : args).reduce<Value>((m, x) => (m == null || compare(x, m) > 0 ? x : m), null)
    case "sum":
      return (Array.isArray(a) ? a : args).reduce<number>((s, x) => s + (typeof x === "number" ? x : 0), 0)
    case "regexmatch":
      try {
        return new RegExp(`^(?:${str(a)})$`).test(str(b))
      } catch {
        return false
      }
    case "date": {
      const word = str(a).toLowerCase()
      if (word === "now") return new Date()
      if (DATE_WORDS.includes(word)) {
        // UTC midnight of the local day, as date-only fields read: `due = date(today)` must match.
        const d = new Date()
        return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate() + (word === "tomorrow" ? 1 : word === "yesterday" ? -1 : 0)))
      }
      return a instanceof Date ? a : Number.isNaN(Date.parse(str(a))) ? null : new Date(str(a))
    }
    case "link": {
      const page = engine.resolve(str(a))
      return page ? linkTo(page) : { kind: "link", title: str(a) }
    }
    case "meta":
      // Obsidian's link metadata (display text, embed) does not exist after publishing.
      return isLink(a) ? { display: null, embed: false, path: a.key ? a.key + ".md" : null } : null
    case "typeof":
      return a == null ? "null" : Array.isArray(a) ? "array" : a instanceof Date ? "date" : isLink(a) ? "link" : isDur(a) ? "duration" : typeof a
    case "dur":
      return isDur(a) ? a : parseDur(str(a))
    case "dateformat":
      return a instanceof Date ? dateformat(a, str(b)) : null
    case "striptime":
      return a instanceof Date ? stripTime(a) : null
    case "localtime":
      // shortcut: dates are already read in the build machine's zone; a stored zone would need converting here.
      return a instanceof Date ? a : null
    case "replace":
      return str(a).replaceAll(str(b), str(c))
    case "split":
      return a == null ? null : str(a).split(pattern(str(b)), typeof c === "number" ? c : undefined)
    case "padleft":
      return str(a).padStart(Number(b), c == null ? " " : str(c))
    case "padright":
      return str(a).padEnd(Number(b), c == null ? " " : str(c))
    case "substring":
      return str(a).substring(Number(b), c == null ? undefined : Number(c))
    case "truncate": {
      const s = str(a)
      const end = c == null ? "..." : str(c)
      return s.length <= Number(b) ? s : s.slice(0, Math.max(0, Number(b) - end.length)) + end
    }
    case "extract":
      return a && typeof a === "object" && !Array.isArray(a) && !(a instanceof Date)
        ? Object.fromEntries(args.slice(1).map((k) => [str(k), (a as Record<string, Value>)[str(k)] ?? null]))
        : null
    case "filter":
      return Array.isArray(a) && f ? a.filter((x) => truthy(f(x))) : null
    case "map":
      return Array.isArray(a) && f ? a.map((x) => f(x)) : null
    case "any":
    case "all": {
      // any(list, (x) => …), any(list) or any(a, b, c).
      const xs = Array.isArray(a) && f ? a.map((x) => f(x)) : Array.isArray(a) && args.length === 1 ? a : args
      return fn === "any" ? xs.some(truthy) : xs.every(truthy)
    }
    case "flat":
      return Array.isArray(a) ? ((a as unknown[]).flat(typeof b === "number" ? b : 1) as Value[]) : a
    case "sort":
      return Array.isArray(a) ? [...a].sort(order) : a
    case "reverse":
      return Array.isArray(a) ? [...a].reverse() : a
    case "unique":
      return Array.isArray(a) ? a.filter((x, i) => a.findIndex((y) => equals(x, y)) === i) : a
    case "nonnull":
      return Array.isArray(a) ? a.filter((x) => x != null) : a
  }
  if (LATER.has(fn)) throw new Unsupported(`${fn}()`)
  throw new DataviewError(`unknown function ${fn}()`)
}

/**
 * The pages a query reads, when its FROM names only tags and folders; undefined
 * when it reads every page, or when a link source makes its scope depend on links.
 */
export function scopeOf(q: Query, engine: Engine): Page[] | undefined {
  const plain = (s: Source): boolean =>
    s.k === "tag" || s.k === "folder" ? true : s.k === "not" ? plain(s.s) : s.k === "link" ? false : plain(s.a) && plain(s.b)
  return q.from && plain(q.from) ? engine.pages.filter((p) => inSource(p, q.from!, engine)) : undefined
}

function inSource(page: Page, s: Source, engine: Engine): boolean {
  switch (s.k) {
    case "tag": {
      // Tags match whatever their case, as in Obsidian.
      const tag = s.tag.toLowerCase()
      return page.tags.some((t) => t.toLowerCase() === tag || t.toLowerCase().startsWith(tag + "/"))
    }
    case "folder": {
      const f = s.path.replace(/^\/+|\/+$/g, "")
      return page.dir === f || page.dir.startsWith(f + "/") || page.key === f.replace(/\.md$/, "")
    }
    case "link": {
      const target = engine.resolve(s.target.split("|")[0])
      return !!target && page.outlinks.includes(target.key)
    }
    case "not":
      return !inSource(page, s.s, engine)
    case "and":
      return inSource(page, s.a, engine) && inSource(page, s.b, engine)
    case "or":
      return inSource(page, s.a, engine) || inSource(page, s.b, engine)
  }
}

export interface TaskGroup {
  /** The note of the tasks, or the GROUP BY key. */
  key: Value
  tasks: { text: string; checked: boolean }[]
}

export interface Result {
  /** A CALENDAR result has the rows of a LIST: [page, date]. */
  type: "list" | "table" | "task" | "calendar"
  headers: string[]
  rows: Value[][]
  /** LIST … GROUP BY without a column: each row is [key, members], shown nested. */
  nested?: boolean
  /** TASK results, by note or by GROUP BY key. */
  groups?: TaskGroup[]
}

/** A task as a row: its own fields over those of its note, as in Dataview. */
function taskRow(page: Page, task: Task, engine: Engine): Row {
  const fields: Row = {}
  for (const [k, v] of Object.entries(task.fields)) fields[k] = toValue(v, engine)
  return {
    ...rowOf(page, engine),
    ...fields,
    text: task.text,
    status: task.status,
    completed: task.status === "x" || task.status === "X",
    checked: task.status !== " ",
    line: task.line,
    path: page.key + ".md",
    link: linkTo(page),
    tags: task.tags,
  }
}

/**
 * An inline query, `= this.rating` or `= [[Dune]].author`: one expression,
 * where bare fields are those of the current page, as in Dataview.
 */
export function evaluateInline(src: string, engine: Engine): Value {
  const p = new Parser(tokenize(src))
  const e = p.expr()
  const rest = p.peek()
  if (rest) throw new DataviewError(`unexpected "${rest.v}"`)
  return evaluate(e, engine.current ? rowOf(engine.current, engine) : {}, engine)
}

/** Inline fields of a note's text: `key:: value` lines, and `[key:: value]` or `(key:: value)` within lines. */
export function inlineFields(md: string): Record<string, string | number | boolean> {
  const fields: Record<string, string | number | boolean> = {}
  // As Dataview reads them: numbers and booleans are typed, the rest stays text.
  const typed = (v: string) => (/^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v === "true" ? true : v === "false" ? false : v)
  const text = md.replace(/^(\s*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\s*\2[^\S\n]*$/gm, "").replace(/%%[\s\S]*?%%/g, "")
  for (const line of text.split("\n")) {
    const whole = line.match(/^\s*(?:[-*+]\s+)?\**([\p{L}\p{N}_ -]+?)\**::\s*(.*)$/u)
    if (whole && !/^\s*\[/.test(line)) {
      fields[whole[1].trim()] ??= typed(whole[2].trim())
      continue
    }
    for (const f of line.matchAll(/[[(]([\p{L}\p{N}_ -]+)::\s*([^\])]*)[\])]/gu)) fields[f[1].trim()] ??= typed(f[2].trim())
  }
  return fields
}

export function runQuery(q: Query, engine: Engine): Result {
  const pages = q.from ? engine.pages.filter((p) => inSource(p, q.from!, engine)) : engine.pages
  let rows: Row[] = q.type === "task" ? pages.flatMap((p) => (p.tasks ?? []).map((t) => taskRow(p, t, engine))) : pages.map((p) => rowOf(p, engine))
  let group: string | undefined
  for (const step of q.steps) {
    if (step.k === "where") rows = rows.filter((r) => truthy(evaluate(step.e, r, engine)))
    else if (step.k === "group") {
      // Each group becomes one row: its key, and the rows it gathers under `rows`.
      const groups = new Map<string, { key: Value; rows: Row[] }>()
      for (const r of rows) {
        const key = evaluate(step.e, r, engine)
        const id = JSON.stringify(scalar(key))
        const g = groups.get(id) ?? { key, rows: [] }
        g.rows.push(r)
        groups.set(id, g)
      }
      rows = [...groups.values()].sort((a, b) => order(a.key, b.key)).map((g) => ({ key: g.key, [step.as]: g.key, rows: g.rows as Value }))
      group = step.as
    } else if (step.k === "flatten") {
      rows = rows.flatMap((r) => {
        const v = evaluate(step.e, r, engine)
        return (Array.isArray(v) ? v : [v]).map((x) => ({ ...r, [step.as]: x }))
      })
    } else if (step.k === "sort") {
      const keyed = rows.map((r) => ({ r, keys: step.keys.map((k) => evaluate(k.e, r, engine)) }))
      keyed.sort((x, y) => {
        for (let i = 0; i < step.keys.length; i++) {
          const d = order(x.keys[i], y.keys[i])
          if (d) return step.keys[i].desc ? -d : d
        }
        return 0
      })
      rows = keyed.map((k) => k.r)
    } else rows = rows.slice(0, step.n)
  }
  const file = (r: Row) => (r.file as Record<string, Value> | undefined)?.link ?? null
  // The rows of a group. FLATTEN rows leaves one row, and a second GROUP BY gathers groups: take their rows.
  const members = (g: Row): Row[] =>
    [g.rows].flat().flatMap((m) => (m && typeof m === "object" && !("file" in m) && "rows" in m ? members(m as Row) : [m as Row]))
  if (q.type === "task") {
    const view = (r: Row) => ({ text: String(r.text), checked: r.checked === true })
    if (group) return { type: "task", headers: [], rows: [], groups: rows.map((g) => ({ key: g.key, tasks: members(g).map(view) })) }
    // Without GROUP BY, tasks are listed under their note, as Dataview does.
    const byNote = new Map<string, TaskGroup>()
    for (const r of rows) {
      const link = r.link as Link
      const g = byNote.get(link.key!) ?? { key: link, tasks: [] }
      g.tasks.push(view(r))
      byNote.set(link.key!, g)
    }
    return { type: "task", headers: [], rows: [], groups: [...byNote.values()] }
  }
  if (group) {
    const col = q.columns[0]
    if (q.type === "list") {
      return col
        ? { type: "list", headers: [], rows: rows.map((r) => [r.key, evaluate(col.e, r, engine)]) }
        : { type: "list", headers: [], nested: true, rows: rows.map((r) => [r.key, members(r).map(file)]) }
    }
    return {
      type: "table",
      headers: [...(q.withoutId ? [] : [group]), ...q.columns.map((c) => c.name)],
      rows: rows.map((r) => [...(q.withoutId ? [] : [r.key]), ...q.columns.map((c) => evaluate(c.e, r, engine))]),
    }
  }
  if (q.type === "list" || q.type === "calendar") {
    const col = q.columns[0]
    return {
      type: q.type,
      headers: [],
      rows: rows.map((r) => (col ? (q.withoutId ? [evaluate(col.e, r, engine)] : [file(r), evaluate(col.e, r, engine)]) : [file(r)])),
    }
  }
  return {
    type: "table",
    headers: [...(q.withoutId ? [] : ["File"]), ...q.columns.map((c) => c.name)],
    rows: rows.map((r) => [...(q.withoutId ? [] : [file(r)]), ...q.columns.map((c) => evaluate(c.e, r, engine))]),
  }
}
