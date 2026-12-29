/**
 * What a note of this vault may say in its frontmatter, for tools that complete or check it, such as the
 * Obsidian plugin: `datme schema`. The records are typed by the lists datme itself reads, so a style or a
 * layout added without a line here does not compile.
 */
import { site, type Style, type StyleName } from "../site.config"
import { CHROMES, type Chrome } from "./look"
import { isCollection } from "./note-layouts"
import { LAYOUTS, type Layout } from "./vault-types"

const STYLE_INFO: Record<Style, string> = {
  notebook: "Index cards on dotted paper; the default",
  classic: "A quiet serif blog",
  garden: "Notes as plants in a bed, sized by how grown they are",
  resume: "A single page, a CV",
  darkroom: "A gallery of pictures; opens dark",
  terminal: "A monospace TTY in green phosphor; opens dark",
  blueprint: "Grid paper, mono lettering and drawing sheets; opens dark",
  wiki: "A dense reference page with an infobox of the note's properties",
  broadsheet: "A newspaper: the home a front page, each top folder a section",
  herbarium: "Each note a pressed specimen sheet with its label card",
  manuscript: "A book page for long reading, notes in its margin",
  lacquer: "Black lacquer, vermilion and gold leaf; opens dark",
  zine: "A self-printed zine on grainy photocopy paper",
  atlas: "An old atlas on parchment; each top folder a region",
  catalog: "A library card catalogue: each note a typed card",
  eink: "An e-reader's page: greys only, nothing moving, large type",
  paddy: "The garden as terraced rice fields",
}

const LAYOUT_INFO: Record<Layout, string> = {
  cv: "A résumé: the title is your name",
  gallery: "Embedded pictures become a gallery",
  timeline: "Each ## heading a moment on a line down the page",
  links: "A page of links, as in a link-in-bio",
  uses: "What you work with",
  now: "What you are doing now",
  faq: "Each ## heading a question that opens on its answer",
  quotes: "Quotes become a wall of cards",
  paper: "An academic paper, with authors and abstract",
  decision: "An architecture decision record",
  changelog: "Each ## heading a version",
  dialogue: "An interview, podcast notes or a play",
  highlights: "Reading notes as Readwise or Kindle export them",
  glossary: "Definitions A–Z",
  trip: "A travel journal: each ## heading a day or a stop",
  syllabus: "A course: each ## heading a lesson",
  poem: "Verse, centred, its lines kept",
  letter: "A letter on a sheet of paper",
  compare: "Options side by side: each ## heading an option",
  checklist: "Every task of the note a box readers can tick",
  "recipe-card": "One recipe as an A6 index card",
  hub: "A map of content drawn round the note",
  lore: "A character, place or faction of a world you build",
  projects: "A card for each project",
  books: "A shelf of covers",
  movies: "A shelf of posters",
  talks: "A row for each talk",
  recipes: "A card for each recipe",
  places: "A map of places over their cards",
  shelf: "A shelf of anything else",
  daily: "A journal with a calendar of the year",
  bookmarks: "A reading list of clipped pages",
  people: "A grid of faces",
  snippets: "Code snippets or things learned",
  episodes: "A podcast or a newsletter",
  courses: "Courses taken, taking or to take",
  wishlist: "Things you would like to get",
  quotebook: "Every quote of the listed notes",
  questions: "Open questions",
  digest: "A weekly digest of the garden",
}

const CHROME_INFO: Record<Chrome, string> = {
  full: "The whole frame: header, sidebar and footer",
  minimal: "Only the page, under a thin bar",
}

type PropertyType = "boolean" | "text" | "number" | "date" | "list"

/** The properties any note can have, as the Frontmatter table of docs/writing.md lists them; a layout reads more of its own. */
const PROPERTIES: Record<string, [type: PropertyType, description: string]> = {
  publish: ["boolean", "Whether datme publishes the note"],
  title: ["text", "Page title, or one value per language"],
  permalink: ["text", "A custom URL, or one per language; the old URL redirects"],
  aliases: ["list", "Other names, used to resolve links; each becomes a redirect"],
  tags: ["list", "Tags; those under the type prefix become chips"],
  created: ["date", "When the note was planted; else from git, then the file"],
  updated: ["date", "When the note was last tended; else from git, then the file"],
  banner: ["text", "An image across the top"],
  banner_x: ["number", "Horizontal focus of the banner, 0 to 1"],
  banner_y: ["number", "Vertical focus of the banner, 0 to 1"],
  description: ["text", "The excerpt for cards, feeds and search engines"],
  cw: ["text", "A content warning shown before the note"],
  contentWarning: ["text", "A content warning shown before the note"],
  layout: ["text", "A page made for what the note holds"],
  style: ["text", "The look of this page"],
  chrome: ["text", "The frame around the page"],
  cover: ["text", "The picture that stands for the note in a collection"],
  cssclasses: ["list", "Classes added to the note, as in Obsidian"],
  draft: ["boolean", "Keeps the note private while it is true"],
  publish_date: ["date", "Keeps the note private until that day"],
  unlisted: ["boolean", "Published, but left out of every list and of search"],
  password: ["text", "Publishes the note encrypted; @group reads the password from the environment"],
  stage: ["text", "The note's stage, instead of its folder's"],
  lang: ["text", "The language the note is written in"],
  lineBreaks: ["boolean", "Keeps single line breaks"],
  outdated: ["boolean", "false never says the note may be out of date"],
  history: ["boolean", "false leaves the note without a history page"],
  series: ["text", "The series the note is a part of"],
  series_order: ["number", "The note's place in its series"],
  start: ["date", "When it began, for the timeline"],
  end: ["date", "When it ended, for the timeline"],
  location: ["list", "Latitude and longitude, for the map"],
}

export interface Choice {
  value: string
  description: string
}

export interface VaultSchema {
  /** Grows when the shape of the output changes. */
  format: 1
  /** The datme that answered. */
  version: string
  /** Built-in styles, then those of the vault's theme pack, each with the built-in style it is based on. */
  styles: (Choice & { base?: string })[]
  /** Page layouts; a collection lists other notes. */
  layouts: (Choice & { collection: boolean })[]
  chromes: Choice[]
  /** Stages of datme.yaml, described by their label in the first language. */
  stages: Choice[]
  /** Languages of the site, the default one first. */
  languages: string[]
  /** Frontmatter properties; `values` lists every value one takes, when they are known. */
  properties: { name: string; type: PropertyType; description: string; values?: string[] }[]
}

/** Everything a note of this vault may choose from. */
export function vaultSchema(version: string): VaultSchema {
  const packStyle = (name: StyleName) => site.pack?.styles[name]
  const values: Record<string, string[]> = {
    style: site.styles,
    // `none` keeps the usual page, and `datme check` from suggesting a layout.
    layout: [...LAYOUTS, "none"],
    chrome: [...CHROMES],
    stage: Object.keys(site.stages),
    lang: site.langs,
  }
  return {
    format: 1,
    version,
    styles: site.styles.map((value) => {
      const own = packStyle(value)
      return own ? { value, description: `From the theme pack, on ${own.base}`, base: own.base } : { value, description: STYLE_INFO[value as Style] }
    }),
    layouts: LAYOUTS.map((value) => ({ value, description: LAYOUT_INFO[value], collection: isCollection(value) })),
    chromes: CHROMES.map((value) => ({ value, description: CHROME_INFO[value] })),
    stages: Object.entries(site.stages).map(([value, s]) => ({ value, description: s.label[site.defaultLang] })),
    languages: site.langs,
    properties: Object.entries(PROPERTIES).map(([name, [type, description]]) => ({
      name,
      type,
      description,
      ...(values[name] && { values: values[name] }),
    })),
  }
}
