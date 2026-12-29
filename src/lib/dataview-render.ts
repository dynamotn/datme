import { site, type Lang } from "../site.config"
import { getVault, vaultMemo, type Note } from "./vault"
import { formatDate, t } from "./i18n"
import { escapeAttr } from "./html"
import {
  parseQuery,
  runQuery,
  extractTasks,
  evaluateInline,
  inlineFields,
  durationText,
  DataviewError,
  Unsupported,
  type Duration,
  type Engine,
  type Link,
  type Page,
  type Value,
} from "./dataview"
import { filterLanguage } from "./vault"
import { withoutLocked } from "./locked"
import { withoutComments } from "./obsidian"
import { withoutPrivateLinks } from "./privacy"
import { renderGraph } from "./contribution-graph"
import { parseTasksQuery, runTasksQuery, groupOf, TasksQueryError, type TaskItem } from "./tasks-query"
import { parseSearch, search, highlight, SearchQueryError, type Searchable } from "./search-query"
import { listed } from "./vault"
import { months, monthName, weekdayNames } from "./journal"
import { dayKey } from "./calendar"

/** The Dataview engine of each language, for the current version of the vault. */
const engines = vaultMemo<Engine>()
/** Every page of an engine by key, unlisted ones too: a note links and queries itself as any note. */
const everyPage = new WeakMap<Engine, Map<string, Page>>()

/**
 * The published, unprotected notes of a language, as Dataview pages. Queries list only the
 * listed ones, as every other list of the site does; links still reach an unlisted note.
 */
export function engineFor(lang: Lang): Engine {
  return engines.get(lang, () => {
    const vault = getVault()
    const notes = vault.notes[lang].filter((n) => !n.protected)
    const back = vault.backlinks[lang]
    const all: Page[] = notes.map((n: Note) => ({
      key: n.key,
      title: n.title,
      url: n.url,
      dir: n.dir,
      stem: n.source.stem,
      tags: n.tags,
      explicitTags: n.tags,
      created: n.created,
      updated: n.updated,
      // Frontmatter wins over a field of the same name written in the text.
      fields: publicFields({ ...inlineFields(withoutComments(withoutLocked(filterLanguage(n.source.raw, n.contentLang)))), ...n.source.fm }, n),
      outlinks: [...new Set(n.links.map((l) => l.key))],
      inlinks: (back.get(n.key) ?? []).filter((b) => !b.note.protected && !b.note.unlisted).map((b) => b.note.key),
      tasks: extractTasks(n.md),
    }))
    const byKey = new Map(all.map((p) => [p.key, p]))
    const unlisted = new Set(notes.filter((n) => n.unlisted).map((n) => n.key))
    const engine: Engine = {
      pages: all.filter((p) => !unlisted.has(p.key)),
      resolve: (target) => {
        const s = vault.resolveNote(target, "")
        return s ? byKey.get(s.key) : undefined
      },
    }
    everyPage.set(engine, byKey)
    return engine
  })
}

/**
 * The fields queries read, with links to private notes as `privateLinks` shows them: every table, list, pill
 * and map writes values its own way, so a name to be kept off the site never reaches them.
 */
function publicFields<T>(value: T, note: Note): T {
  if (site.privateLinks === "text") return value
  const words = (target: string, alias: string | undefined) => getVault().privateLink(target, note.source.dir, alias, note.lang)
  const open = (v: unknown): unknown => {
    if (typeof v === "string") return withoutPrivateLinks(v, words)
    if (Array.isArray(v)) return v.map(open).filter((x, i) => x !== "" || v[i] === "")
    if (v && typeof v === "object" && !(v instanceof Date)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [open(k), open(x)]))
    return v
  }
  return open(value) as T
}

/** The page of the note a query runs in, `this`, which may be unlisted. */
export const currentPage = (engine: Engine, key: string | undefined): Page | undefined =>
  key == null ? undefined : (everyPage.get(engine)?.get(key) ?? engine.pages.find((p) => p.key === key))

export function html(v: Value, lang: Lang): string {
  if (v == null) return '<span class="dv-null">–</span>'
  if (v instanceof Date) return formatDate(v, lang)
  if (Array.isArray(v)) return v.map((x) => html(x, lang)).join(", ")
  if (typeof v === "object") {
    if ((v as Duration).kind === "duration") return escapeAttr(durationText(v as Duration))
    if ((v as { kind?: string }).kind === "link") {
      const l = v as { key?: string; title: string; url?: string }
      if (l.url) return `<a href="${escapeAttr(l.url)}" class="internal" data-key="${escapeAttr(l.key ?? "")}">${escapeAttr(l.title)}</a>`
      // A field naming a private note follows privateLinks, as links in the text do.
      const shown = getVault().privateLink(l.title, "", undefined, lang) ?? l.title
      return shown ? `<span class="broken-link">${escapeAttr(shown)}</span>` : ""
    }
    return Object.entries(v)
      .map(([k, x]) => `${escapeAttr(k)}: ${html(x, lang)}`)
      .join("; ")
  }
  if (typeof v === "boolean") return v ? "✓" : "✗"
  return escapeAttr(String(v))
}

/**
 * A ```dataview block, rendered in the context of `current`: HTML, or for
 * TASK queries markdown, so the text of each task renders like the note it
 * comes from.
 */
/** A ```contributionGraph block, over the published notes of a language. */
export function renderContributionGraph(source: string, lang: Lang, currentKey: string): string {
  const engine = engineFor(lang)
  return renderGraph(source, lang, { ...engine, current: currentPage(engine, currentKey) })
}

/** An inline query, `= expression`, as the HTML of its value; an error shows as Dataview shows it. */
export function renderInlineQuery(source: string, lang: Lang, currentKey: string): string {
  try {
    const engine = engineFor(lang)
    const value = evaluateInline(source, { ...engine, current: currentPage(engine, currentKey) })
    return `<span class="dataview dv-inline">${value == null ? "-" : html(value, lang)}</span>`
  } catch (e) {
    if (e instanceof DataviewError || e instanceof Unsupported) {
      return `<code class="dataview dv-error" title="Dataview: ${escapeAttr(e.message)}">= ${escapeAttr(source)}</code>`
    }
    throw e
  }
}

/**
 * What `datme check` says of a query: an error when it cannot run (the page would show
 * the error instead of a result), a warning when datme does not support it yet.
 */
export function queryProblem(source: string, lang: Lang, currentKey: string, inline = false): { level: "error" | "warning"; message: string } | undefined {
  try {
    const engine = engineFor(lang)
    const env = { ...engine, current: currentPage(engine, currentKey) }
    if (inline) evaluateInline(source, env)
    else if (source.trim()) runQuery(parseQuery(source), env)
    return undefined
  } catch (e) {
    if (e instanceof Unsupported) return { level: "warning", message: `not supported yet: ${e.message}` }
    if (e instanceof DataviewError) return { level: "error", message: e.message }
    throw e
  }
}

export function renderDataview(source: string, lang: Lang, currentKey: string): string | { markdown: string } {
  const s = t(lang)
  // An empty block shows nothing in Obsidian either.
  if (!source.trim()) return ""
  try {
    const engine = engineFor(lang)
    const res = runQuery(parseQuery(source), { ...engine, current: currentPage(engine, currentKey) })
    if (res.type === "task") {
      if (!res.groups?.length) return `<p class="dataview dv-empty">${escapeAttr(s.dvEmpty)}</p>`
      // Blank lines around the HTML let the task lists in between parse as markdown.
      const parts = res.groups.map(
        (g) => `<p class="dv-task-group">${html(g.key, lang)}</p>\n\n${g.tasks.map((t) => `- [${t.checked ? "x" : " "}] ${t.text}`).join("\n")}`,
      )
      return { markdown: `<div class="dataview dv-tasks">\n\n${parts.join("\n\n")}\n\n</div>` }
    }
    const days = res.type === "calendar" ? res.rows.flatMap(([page, date]) => (date instanceof Date ? [{ date: dayKey(date), note: page as Link }] : [])) : []
    if (!res.rows.length || (res.type === "calendar" && !days.length)) return `<p class="dataview dv-empty">${escapeAttr(s.dvEmpty)}</p>`
    if (res.type === "calendar") return calendarHtml(days, lang)
    if (res.nested) {
      const items = res.rows
        .map(([key, members]) => `<li>${html(key, lang)}<ul>${(members as Value[]).map((m) => `<li>${html(m, lang)}</li>`).join("")}</ul></li>`)
        .join("")
      return `<ul class="dataview dv-list dv-groups">${items}</ul>`
    }
    if (res.type === "list") {
      const items = res.rows.map((r) => `<li>${r.map((v) => html(v, lang)).join(": ")}</li>`).join("")
      return `<ul class="dataview dv-list">${items}</ul>`
    }
    const head = res.headers.map((h) => `<th>${escapeAttr(h === "File" ? s.dvFile : h)}</th>`).join("")
    const body = res.rows.map((r) => `<tr>${r.map((v) => `<td>${html(v, lang)}</td>`).join("")}</tr>`).join("")
    return `<table class="dataview dv-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`
  } catch (e) {
    if (e instanceof Unsupported) return `<p class="dataview dv-note">⚙️ ${escapeAttr(s.dvUnsupported)} (${escapeAttr(e.message)})</p>`
    if (e instanceof DataviewError) return `<p class="dataview dv-error">Dataview: ${escapeAttr(e.message)}</p>`
    throw e
  }
}

/** A CALENDAR result as the month grids of the /calendar page, newest first: each day links to its pages. */
function calendarHtml(days: { date: string; note: Link }[], lang: Lang): string {
  const head = `<thead><tr>${weekdayNames(lang)
    .map((d) => `<th scope="col">${escapeAttr(d)}</th>`)
    .join("")}</tr></thead>`
  // The first page of a day shows the day; each other page a dot named after it.
  const link = (n: Link, day?: number) =>
    `<a class="internal" href="${escapeAttr(n.url ?? "")}" data-key="${escapeAttr(n.key ?? "")}" title="${escapeAttr(n.title)}"${day ? `>${day}` : ` aria-label="${escapeAttr(n.title)}">•`}</a>`
  const cell = (c: { day: number; notes: Link[] } | null) =>
    !c ? "<td></td>" : c.notes.length ? `<td class="has-note">${c.notes.map((n, i) => link(n, i ? undefined : c.day)).join("")}</td>` : `<td>${c.day}</td>`
  const grids = months(days).map(
    (m) =>
      `<section class="calendar-month"><table><caption>${escapeAttr(monthName(lang, m.year, m.month))}</caption>${head}<tbody>${m.weeks
        .map((w) => `<tr>${w.map(cell).join("")}</tr>`)
        .join("")}</tbody></table></section>`,
  )
  return `<div class="dataview dv-calendar calendar-months">${grids.join("")}</div>`
}

/**
 * A ```tasks block of the Obsidian Tasks plugin, over the published notes: a
 * task list in markdown, each task followed by a link to its note.
 */
export function renderTasksBlock(source: string, lang: Lang): string | { markdown: string } {
  const s = t(lang)
  try {
    const engine = engineFor(lang)
    const items: (TaskItem & { page: Page })[] = engine.pages.flatMap((page) => (page.tasks ?? []).map((task) => ({ task, path: page.key + ".md", page })))
    const query = parseTasksQuery(source)
    const found = runTasksQuery(query, items) as (TaskItem & { page: Page })[]
    if (!found.length) return `<p class="dataview dv-empty">${escapeAttr(s.dvEmpty)}</p>`
    const line = (i: (typeof found)[number]) =>
      `- [${i.task.status === " " ? " " : "x"}] ${i.task.text} <a class="task-note internal" href="${escapeAttr(i.page.url)}">${escapeAttr(i.page.title)}</a>`
    const groups = new Map<string, typeof found>()
    for (const i of found) {
      const key = query.group ? groupOf(i, query.group) : ""
      groups.set(key, [...(groups.get(key) ?? []), i])
    }
    // Blank lines around the HTML let the task lists in between parse as markdown.
    const parts = [...groups].map(([key, list]) => `${query.group ? `<p class="dv-task-group">${escapeAttr(key)}</p>\n\n` : ""}${list.map(line).join("\n")}`)
    return { markdown: `<div class="dataview dv-tasks tasks-query">\n\n${parts.join("\n\n")}\n\n</div>` }
  } catch (e) {
    if (e instanceof TasksQueryError) return `<p class="dataview dv-error">Tasks: ${escapeAttr(e.message)}</p>`
    throw e
  }
}

/** A ```query block: Obsidian's search over the published notes, with the line that matched. */
export function renderSearchBlock(source: string, lang: Lang): string {
  const s = t(lang)
  try {
    const query = parseSearch(source)
    if (!query) return ""
    const notes = listed(lang).filter((n) => !n.protected)
    const docs: (Searchable & { url: string; key: string })[] = notes.map((n) => ({
      title: n.title,
      path: n.key + ".md",
      tags: n.tags,
      // Links are already HTML here; their text is what a reader sees.
      // Drawings drawn inline are pictures, not text to search.
      text: n.md.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, ""),
      url: n.url,
      key: n.key,
    }))
    const hits = search(query, docs)
    if (!hits.length) return `<p class="dataview dv-empty">${escapeAttr(s.dvEmpty)}</p>`
    const items = hits.map((h) => {
      const d = h.doc as (typeof docs)[number]
      const snippet = h.snippet ? `<p class="query-snippet">${highlight(h.snippet.slice(0, 240), h.words)}</p>` : ""
      return `<li><a class="internal" href="${escapeAttr(d.url)}" data-key="${escapeAttr(d.key)}">${escapeAttr(d.title)}</a>${snippet}</li>`
    })
    return `<ul class="dataview query-results">${items.join("")}</ul>`
  } catch (e) {
    if (e instanceof SearchQueryError) return `<p class="dataview dv-error">Query: ${escapeAttr(e.message)}</p>`
    throw e
  }
}

/** DataviewJS runs arbitrary code in Obsidian; the published page only says so. */
export function renderDataviewJs(lang: Lang): string {
  return `<p class="dataview dv-note">⚙️ ${escapeAttr(t(lang).dvUnsupported)} (DataviewJS)</p>`
}
