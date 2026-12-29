import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { parseArgs as parseNodeArgs } from "node:util"
import { execFileSync } from "node:child_process"
import { TARGETS, NEXT_STEPS, PREVIEW_STEPS, deployFiles, projectName, type Target } from "./lib/deploy.ts"
import { CONFIG_FILES, SCHEMA_URL } from "./lib/config-files.ts"
import { parseYaml } from "./lib/yaml.ts"
import { DEAD_LINKS_FILE } from "./lib/dead-links.ts"
import { PACKAGE_ROOT } from "./lib/package-root.ts"
import type { SiteConfig } from "./lib/config-resolve.ts"
import { NEIGHBOURS_FILE } from "./lib/neighbours.ts"
import { SOURCES, applyMigration, describePlan, planMigration, type Source } from "./lib/migrate.ts"

export { PACKAGE_ROOT }
/**
 * Everything Astro writes while it runs goes here, in the temporary directory:
 * the package may be read-only (a Nix store, a root-owned prefix). Made on
 * first use, private to the user and named by the process, so builds running
 * at once never share it. Its real path, as Vite sees the files under it.
 */
let work: string | undefined
function workDir(): string {
  if (!work) {
    const made = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `datme-build-${process.pid}-`)))
    // Only while it is still ours: once dropped, the name may already belong to someone else.
    process.once("exit", () => {
      if (work === made) dropWork()
    })
    // A signal skips "exit". Always exit after cleaning up: other listeners (rolldown's signal-exit) wait for us to, and Vite never handles SIGINT.
    for (const [signal, code] of [
      ["SIGINT", 130],
      ["SIGTERM", 143],
    ] as const) {
      process.once(signal, () => {
        dropWork()
        process.exit(code)
      })
    }
    work = made
  }
  return work
}

/** Remove the work folder now; the next use makes a new one. */
export function dropWork(): void {
  if (work) fs.rmSync(work, { recursive: true, force: true })
  work = undefined
}
/** Whether a process is still running; one we may not signal is, all the same. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM"
  }
}

/**
 * Remove the work folders of builds that died before cleaning up, so they do
 * not pile up. Only old, real folders of this user: the temporary directory is
 * shared, and a link or another user's folder is none of ours to delete.
 */
export function sweepStaging(dir = os.tmpdir()): void {
  let entries: string[]
  try {
    entries = fs.readdirSync(dir)
  } catch {
    return
  }
  for (const name of entries) {
    const pid = Number(name.match(/^datme-build-(\d+)-/)?.[1])
    if (!pid || alive(pid)) continue
    try {
      const stat = fs.lstatSync(path.join(dir, name))
      // A day of grace: the process may live in another PID namespace that shares this directory.
      const old = Date.now() - stat.mtimeMs > 24 * 3600_000
      if (old && stat.isDirectory() && stat.uid === (process.getuid?.() ?? stat.uid)) fs.rmSync(path.join(dir, name), { recursive: true, force: true })
    } catch {
      // Best effort: another sweep or a tmp cleaner got there first.
    }
  }
}

/** Marks a directory as datme output, so a rebuild may replace it. */
const MARKER = ".datme-build"

/** Marks a directory as datme's build cache, so builds may delete in it. */
const CACHE_MARKER = ".datme-cache"
/** What datme writes in its cache: the kinds of render-cache and the dead links. */
const CACHE_ENTRIES = ["notes", "og", "img", "img-size", "img-orig", "lqip", "diagrams", "embeddings", "tts", "preview", DEAD_LINKS_FILE, NEIGHBOURS_FILE]

/** Where the system keeps caches: $XDG_CACHE_HOME or ~/.cache, ~/Library/Caches on macOS, %LOCALAPPDATA% on Windows. */
export function userCacheDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform, home = os.homedir()): string {
  if (platform === "win32") return env.LOCALAPPDATA || path.join(home, "AppData", "Local")
  if (env.XDG_CACHE_HOME) return env.XDG_CACHE_HOME
  return platform === "darwin" ? path.join(home, "Library", "Caches") : path.join(home, ".cache")
}

/**
 * Rendered notes and social cards reused by the next build: a folder per vault in the user's
 * cache directory, so two vaults never prune each other's entries and the package stays as installed.
 */
export function defaultCacheOf(vault: string, env: NodeJS.ProcessEnv): string {
  const name = path.basename(vault).replace(/[^\p{L}\p{N}._-]+/gu, "-") || "vault"
  const id = crypto.createHash("sha256").update(vault).digest("hex").slice(0, 12)
  return path.join(userCacheDir(env), "datme", `${name}-${id}`)
}

/** The build cache of a vault: DATME_CACHE moves it, an empty value turns it off. */
function cacheDirOf(env: NodeJS.ProcessEnv, cwd: string, vault: string): string | undefined {
  return env.DATME_CACHE === undefined ? defaultCacheOf(vault, env) : env.DATME_CACHE ? path.resolve(cwd, env.DATME_CACHE) : undefined
}

export const USAGE = `datme: publish an Obsidian vault as a digital garden

Usage:
  datme dev     [vault] [--port 4321] [--host]   live preview, reloads on note changes
  datme build   [vault] [--out ./dist] [--fresh] build the static site (dev, build and preview take
                                                 --drafts and --noindex)
  datme preview [vault] [--port 4321] [--host]   build, then serve the result
  datme check   [vault] [--verbose] [--external] report broken links and other problems
                                                 (--json for tools, --privacy for what leaves the vault,
                                                 --suggest for layouts that would suit notes and folders)
  datme url     <note> [vault] [--lang xx]       the URL path of a published note
  datme related <note> [vault] [--json]          notes related to one, and the published
                                                 notes its text names without a link
  datme schema  [vault]                          the styles, layouts and properties a note can use,
                                                 as JSON for editors
  datme init    [vault]                          write a starter datme.yaml
  datme doctor  [vault]                          check the machine and the vault before a build
  datme deploy  <host> [vault] [--branch main]   write a CI config publishing on every push
                                                 hosts: github, gitlab, netlify, cloudflare
                                                 (--previews also builds each merge request)
  datme export  <folder> [vault] [--format epub|html] [--out file] [--lang xx]
                                                 a folder as an EPUB, or one page to print
  datme mcp     [vault]                          serve the published notes to AI assistants
                                                 over MCP (stdio)
  datme migrate <from> [vault] [--write]         switch from another publisher; prints the
                                                 changes, --write applies them
                                                 from: publish, digital-garden, quartz

The vault defaults to $DATME_VAULT, then the current directory.
Options:
  --out <dir>    output directory of build (default: ./dist)
  --site <url>   public URL of the site, overrides site.url in datme.yaml
  --port <n>     port of dev and preview
  --host         listen on every network interface
  --fresh        ignore the cache of rendered notes and social cards
  --drafts       also build drafts and scheduled notes, marked and kept out of search engines
  --noindex      keep every page out of search engines, as previews are
  --previews     with deploy, also build every merge or pull request as a preview
  --strict       fail check and build on warnings too, not only on errors
  --verbose      also list notices: links to unpublished notes, scheduled notes;
                 with build, how many notes came from the cache
  --external     also check that links to other websites still answer
  --branch <b>   branch whose pushes publish the site (default: the current one)
  --format <f>   export as epub (default) or html
  --lang <l>     language of the export or url (default: the first one)
  --privacy      list what check would publish: notes, files, properties, links to
                 private notes and outside hosts
  --suggest      list only the layouts check suggests, with the frontmatter line to add
  --json         print the problems of check as JSON
  --write        apply the changes of migrate instead of only listing them
  -h, --help     show this help
  -v, --version  show the version`

export type Command =
  | "dev"
  | "build"
  | "preview"
  | "check"
  | "init"
  | "doctor"
  | "deploy"
  | "export"
  | "url"
  | "related"
  | "schema"
  | "migrate"
  | "mcp"
  | "help"
  | "version"

export interface Args {
  command: Command
  vault?: string
  /** Host of `datme deploy`. */
  target?: Target
  branch?: string
  /** Folder of `datme export`, relative to the vault; "." for all of it. */
  folder?: string
  format?: "epub" | "html"
  lang?: string
  out?: string
  site?: string
  port?: number
  host?: boolean
  strict?: boolean
  verbose?: boolean
  fresh?: boolean
  drafts?: boolean
  /** Every page out of search engines: a preview build. */
  noindex?: boolean
  /** `datme deploy --previews`: also build every merge or pull request. */
  previews?: boolean
  external?: boolean
  json?: boolean
  /** `datme check --privacy`: what leaves the vault, instead of the problems. */
  privacy?: boolean
  /** `datme check --suggest`: the layouts that would suit notes and folders, instead of the problems. */
  suggest?: boolean
  /** Vault-relative file of `datme url` and `datme related`. */
  note?: string
  /** Publisher `datme migrate` switches from. */
  from?: Source
  /** `datme migrate --write`: apply the changes. */
  write?: boolean
}

export class CliError extends Error {
  constructor(message?: string) {
    super(message)
    this.name = "CliError"
  }
}

export function parseArgs(argv: string[]): Args {
  const parse = () =>
    parseNodeArgs({
      args: argv,
      allowPositionals: true,
      options: {
        out: { type: "string", short: "o" },
        site: { type: "string" },
        port: { type: "string", short: "p" },
        host: { type: "boolean" },
        strict: { type: "boolean" },
        fresh: { type: "boolean" },
        drafts: { type: "boolean" },
        noindex: { type: "boolean" },
        previews: { type: "boolean" },
        external: { type: "boolean" },
        json: { type: "boolean" },
        write: { type: "boolean" },
        privacy: { type: "boolean" },
        suggest: { type: "boolean" },
        branch: { type: "string", short: "b" },
        format: { type: "string", short: "f" },
        lang: { type: "string" },
        verbose: { type: "boolean" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    })
  let parsed: ReturnType<typeof parse>
  try {
    parsed = parse()
  } catch (e) {
    throw new CliError((e as Error).message)
  }
  const { values, positionals } = parsed
  if (values.help) return { command: "help" }
  if (values.version) return { command: "version" }
  const [command = "help", ...operands] = positionals
  if (!["dev", "build", "preview", "check", "init", "doctor", "deploy", "export", "url", "related", "schema", "migrate", "mcp", "help"].includes(command)) {
    throw new CliError(`Unknown command "${command}". Run "datme --help".`)
  }
  let target: Target | undefined
  if (command === "deploy") {
    const host = operands.shift()
    if (!TARGETS.includes(host as Target)) {
      throw new CliError(`${host ? `Unknown host "${host}"` : "Missing host"}; choose one of ${TARGETS.join(", ")}.`)
    }
    target = host as Target
    if (values.previews && target === "github") {
      throw new CliError("GitHub Pages serves one site and cannot host previews yet; use cloudflare or netlify for previews.")
    }
  }
  let folder: string | undefined
  if (command === "export") {
    folder = operands.shift()
    if (!folder) throw new CliError('Missing folder to export; use "." for the whole vault.')
    if (values.format && values.format !== "epub" && values.format !== "html") {
      throw new CliError(`Unknown format "${values.format}"; choose epub or html.`)
    }
  }
  let from: Source | undefined
  if (command === "migrate") {
    const source = operands.shift()
    if (!SOURCES.includes(source as Source)) {
      throw new CliError(`${source ? `Unknown publisher "${source}"` : "Missing publisher"}; choose one of ${SOURCES.join(", ")}.`)
    }
    from = source as Source
  }
  let note: string | undefined
  if (command === "url" || command === "related") {
    note = operands.shift()
    if (!note) throw new CliError("Missing note, as a path relative to the vault.")
  }
  const [vault, ...rest] = operands
  if (rest.length) throw new CliError(`Unexpected argument "${rest[0]}".`)
  const port = values.port === undefined ? undefined : Number(values.port)
  if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65536)) {
    throw new CliError(`Invalid port "${values.port}".`)
  }
  return {
    command: command as Command,
    vault,
    ...(target ? { target, branch: values.branch, ...(values.previews ? { previews: true } : {}) } : {}),
    ...(folder ? { folder, format: (values.format ?? "epub") as "epub" | "html", lang: values.lang } : {}),
    ...(note ? { note, lang: values.lang } : {}),
    ...(from ? { from, write: values.write ?? false } : {}),
    ...(values.json ? { json: true } : {}),
    ...(values.privacy && command === "check" ? { privacy: true } : {}),
    ...(values.suggest && command === "check" ? { suggest: true } : {}),
    out: values.out,
    site: values.site,
    port,
    host: values.host,
    strict: values.strict,
    verbose: values.verbose,
    fresh: values.fresh,
    ...(values.drafts ? { drafts: true } : {}),
    ...(values.noindex ? { noindex: true } : {}),
    ...(values.external ? { external: true } : {}),
  }
}

function expandHome(p: string): string {
  return p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : p
}

export function resolveVault(arg: string | undefined, env: Record<string, string | undefined>, cwd: string): string {
  const vault = path.resolve(cwd, expandHome(arg || env.DATME_VAULT || env.VAULT_PATH || "."))
  if (!fs.existsSync(vault) || !fs.statSync(vault).isDirectory()) {
    throw new CliError(`Vault "${vault}" is not a directory.`)
  }
  return vault
}

/**
 * Refuses an output directory a build may not replace: the vault, home, the
 * filesystem root, or a directory that a previous build did not create, so a
 * mistyped --out never wipes real files. Checked before building too, so the
 * mistake shows at once.
 */
export function checkOutput(out: string, vault: string): void {
  const resolved = path.resolve(out)
  const forbidden = [path.parse(resolved).root, os.homedir(), vault, PACKAGE_ROOT].map((p) => path.resolve(p))
  if (forbidden.includes(resolved)) throw new CliError(`Refusing to write the site into "${resolved}".`)
  if (fs.existsSync(resolved)) {
    const entries = fs.readdirSync(resolved)
    if (entries.length && !entries.includes(MARKER)) {
      throw new CliError(`"${resolved}" is not empty and was not created by datme; choose another --out.`)
    }
  }
}

/**
 * Replace `out` with the staged build. The new site is copied next to it
 * first, then swapped in, so a failed copy leaves the previous site in place.
 */
export function publishOutput(staging: string, out: string, vault: string): void {
  checkOutput(out, vault)
  const resolved = path.resolve(out)
  fs.mkdirSync(path.dirname(resolved), { recursive: true })
  const next = fs.mkdtempSync(path.join(path.dirname(resolved), `.${path.basename(resolved)}-`))
  try {
    fs.cpSync(staging, next, { recursive: true })
    fs.writeFileSync(path.join(next, MARKER), "This directory is replaced on every `datme build`.\n")
    // mkdtemp makes it private to the user; a web server running as another user must read the site.
    fs.chmodSync(next, 0o777 & ~process.umask())
  } catch (e) {
    fs.rmSync(next, { recursive: true, force: true })
    throw e
  }
  if (fs.existsSync(resolved)) {
    const old = `${next}-old`
    fs.renameSync(resolved, old)
    fs.renameSync(next, resolved)
    fs.rmSync(old, { recursive: true, force: true })
  } else fs.renameSync(next, resolved)
}

/**
 * Empty the cache for --fresh, keeping the marker that makes it datme's and,
 * as pruning does, the lists of dead links and of neighbour gardens' notes:
 * those are fetched, not rendered, and the neighbours were fetched by this very run.
 */
export function emptyCache(dir: string): void {
  for (const e of fs.readdirSync(dir)) {
    if (e !== CACHE_MARKER && e !== DEAD_LINKS_FILE && e !== NEIGHBOURS_FILE) fs.rmSync(path.join(dir, e), { recursive: true, force: true })
  }
}

/**
 * Delete cache entries the last build did not use, so the cache never grows
 * past one build. Reads touch entries, so anything older than the build is stale.
 */
export function pruneCache(root: string, since: number): void {
  const walk = (dir: string) => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const p = path.join(dir, e.name)
      try {
        if (e.isDirectory()) {
          walk(p)
          if (!fs.readdirSync(p).length) fs.rmdirSync(p)
        } else if (e.name !== DEAD_LINKS_FILE && e.name !== NEIGHBOURS_FILE && e.name !== CACHE_MARKER && fs.statSync(p).mtimeMs < since) fs.rmSync(p)
      } catch (err) {
        // Another build sharing the cache may have pruned this entry already.
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err
      }
    }
  }
  walk(root)
}

/**
 * Mark a cache directory as datme's before writing in it. Refuses one that is
 * not empty and unmarked, so pruning never deletes files datme did not write.
 */
export function claimCache(dir: string): void {
  const entries = fs.existsSync(dir) ? fs.readdirSync(dir) : []
  // A cache an older datme wrote has no marker, only datme's own entries.
  if (entries.length && !entries.includes(CACHE_MARKER) && !entries.every((e) => CACHE_ENTRIES.includes(e))) {
    throw new CliError(`DATME_CACHE "${dir}" is not empty and was not created by datme; choose another directory.`)
  }
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, CACHE_MARKER), "datme's build cache: files no build uses are deleted.\n")
}

function git(cwd: string, ...args: string[]): string | undefined {
  try {
    return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || undefined
  } catch {
    return undefined
  }
}

/**
 * What the vault's pipeline must install: the TTS toolchain for a `tts` block, transformers.js for
 * `related.semantic`. Read from the raw config, as deploy needs no more; one missing or broken needs neither.
 */
export function pipelineNeeds(vault: string): { tts: boolean; semantic: boolean } {
  for (const name of CONFIG_FILES) {
    const file = path.join(vault, name)
    if (!fs.existsSync(file)) continue
    try {
      const raw = parseYaml(fs.readFileSync(file, "utf8")) as { tts?: unknown; related?: { semantic?: unknown } } | null
      return { tts: raw?.tts != null, semantic: !!raw?.related?.semantic }
    } catch {
      break
    }
  }
  return { tts: false, semantic: false }
}

/**
 * The optional packages the vault's pipeline must install, found as `datme doctor` finds them, but for
 * transformers.js, which `semantic` installs. Drafts and scheduled notes count: previews build them, and
 * a daily build publishes them on their day. A config that does not load needs none; the build says why.
 */
export async function optionalPackages(vault: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  let site: SiteConfig
  let next: SiteConfig
  try {
    const config = await import("./site.config.ts")
    site = config.site
    next = config.loadConfig(vault, { ...env, DATME_DRAFTS: "1" })
  } catch {
    return []
  }
  const { optionalNeeds } = await import("./lib/doctor.ts")
  // doctor reads the shared site config: point it at this vault for the call, in place, as reloadSite does.
  const swap = (to: object) => {
    for (const k of Object.keys(site)) delete (site as Record<string, unknown>)[k]
    Object.assign(site, to)
  }
  const before = { ...site }
  swap(next)
  try {
    return optionalNeeds()
      .map(([name]) => name)
      .filter((name) => name !== "@huggingface/transformers")
  } finally {
    swap(before)
  }
}

/** Write the CI configuration for a host at the root of the vault's repository. */
export function deploy(
  target: Target,
  dir: string,
  branch?: string,
  needs: { tts: boolean; semantic: boolean; packages?: string[] } = { tts: false, semantic: false },
  previews = false,
): void {
  // git answers with resolved paths, so the vault must be resolved too to get its place in the repository.
  const vault = fs.realpathSync(dir)
  const root = git(vault, "rev-parse", "--show-toplevel") ?? vault
  if (root === vault && !git(vault, "rev-parse", "--git-dir")) {
    console.warn(`[datme] ${vault} is not a git repository yet; CI builds need one.`)
  }
  const files = deployFiles(target, {
    vault: path.relative(root, vault) || ".",
    branch: branch ?? git(vault, "symbolic-ref", "--short", "HEAD") ?? "main",
    project: projectName(path.basename(root)),
    previews,
    ...needs,
  })
  if (needs.tts && target === "netlify") {
    console.warn("[datme] Netlify builds publish without audio (DATME_TTS=off); use GitLab or GitHub for audio.")
  }
  for (const f of files) {
    const file = path.join(root, f.path)
    if (fs.existsSync(file)) throw new CliError(`${file} already exists; remove it first to regenerate it.`)
  }
  for (const f of files) {
    const file = path.join(root, f.path)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, f.content)
    console.log(`Wrote ${file}`)
  }
  console.log(NEXT_STEPS[target])
  if (previews && target !== "github") console.log(PREVIEW_STEPS[target])
}

/** A commented datme.yaml to start from, named after the vault. */
export function starterConfig(vault: string): string {
  const name = path.basename(vault)
  return `# yaml-language-server: $schema=${SCHEMA_URL}
# datme settings: https://gitlab.com/dynamo-brain/datme
site:
  title: ${JSON.stringify(name)}
  tagline: ""
  # Public URL, needed for the sitemap, RSS and social previews.
  # url: https://notes.example.com
  # author: Your name

# The first language is served at /, the others under /<lang>/.
# Mark per-language parts of a note with <!--lang:en-US--> … <!--lang:*-->.
languages: [en-US]

# explicit: only notes with \`publish: true\`; all: every note except \`publish: false\`.
publish: explicit

# Note rendered as the home page; \`home: bento\` makes it a dashboard of tiles.
home: index.md
# home: { note: index.md, layout: bento, tiles: [now, recent, random, stats, graph, stream, tags] }

# Folders never published, on top of .obsidian, .trash, templates and private.
ignore: []

# Top-level folders shown as the stage of a note: a preset (fleeting,
# literature, permanent), a label of your own, or an icon and a label.
stages: {}
#  Inbox: fleeting
#  Sources: literature
#  Notes: permanent
#  Maps: { icon: "🗺️", label: Maps of content }

# notebook: index cards on dotted paper; classic: a quiet serif blog;
# garden: notes as plants in a bed, sized by their stage;
# terminal: a monospace TTY in green phosphor; blueprint: grid paper and drawing sheets;
# wiki: a reference page with an infobox of each note's properties;
# broadsheet: a newspaper, the home a front page and each top folder a section;
# herbarium: notes as pressed specimens in a cabinet; manuscript: a book page with sidenotes;
# lacquer: black lacquer, vermilion and gold leaf; zine: a photocopied cut-and-paste zine;
# atlas: an old atlas, each top folder a region; catalog: a card catalogue with call numbers;
# eink: an e-reader's still grey page; paddy: the garden as terraced rice fields.
appearance:
  style: notebook
  folders: {}
#    Writing: manuscript
#  seasons: true               # the garden's colours follow the season
  tags: {}                    # a style per tag, before the folder's
#    poem: classic
  stages: {}                  # a style per stage of \`stages\`, after the tags, before the folder's
#    Inbox: notebook
  languages: {}               # a site-wide style per language, instead of style
#    vi-VN: lacquer
  schedule: []                # site-wide styles for days of the year, built daily by datme deploy's CI
#    - { style: lacquer, from: "01-20", to: "02-20" }
  readerSwitch: false         # true: readers pick a style in the View menu

# A theme pack: .datme/themes/<name> in the vault, or the datme-theme-<name> package.
# theme:
#   preset: ink

# Columns of links in the footer, each a heading and entries written like nav.
footer: {}
#  Elsewhere:
#    - url: https://github.com/you
#      label: GitHub
# poweredBy: false            # hide the "grown with datme" line
`
}

/**
 * Astro writes .astro/ under its root, so the root is the work folder, which
 * links to the package's sources and packages; the package itself stays
 * untouched.
 */
export function astroRoot(packageRoot = PACKAGE_ROOT): { root: string; configFile: string } {
  const root = workDir()
  process.env.DATME_WORK = root
  // Directories are linked (a junction on Windows); the two small files are copied, as a junction cannot point at a file. Once per work folder.
  if (!fs.existsSync(path.join(root, "src"))) {
    fs.symlinkSync(path.join(packageRoot, "src"), path.join(root, "src"), "junction")
    fs.symlinkSync(modulesDir(packageRoot), path.join(root, "node_modules"), "junction")
    for (const name of ["package.json", "tsconfig.json"]) fs.copyFileSync(path.join(packageRoot, name), path.join(root, name))
  }
  return { root, configFile: path.relative(root, path.join(packageRoot, "astro.config.mjs")) }
}

/** The node_modules folder the package resolves astro from, wherever the package manager put it. */
function modulesDir(packageRoot: string): string {
  const at = (dir: string) => (path.basename(dir) === "node_modules" ? dir : path.join(dir, "node_modules"))
  let dir = packageRoot
  while (!fs.existsSync(path.join(at(dir), "astro", "package.json")) && path.dirname(dir) !== dir) dir = path.dirname(dir)
  return at(dir)
}

/**
 * Runs Astro from the work folder. An outDir outside the working directory
 * makes Astro prerender into <cwd>/.astro and rename from there, which fails
 * with EXDEV across filesystems.
 */
export async function inStaging<T>(fn: () => Promise<T>): Promise<T> {
  const cwd = process.cwd()
  process.chdir(workDir())
  try {
    return await fn()
  } finally {
    process.chdir(cwd)
  }
}

/** datme's own package.json. */
function packageJson(): { version: string; engines?: Record<string, string> } {
  return JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8"))
}

/** The language a command asked for with --lang, the site's first one by default; refuses one the site lacks. */
async function languageOf(args: Args): Promise<string> {
  const { site } = await import("./site.config.ts")
  const lang = args.lang ?? site.defaultLang
  if (!site.langs.includes(lang)) throw new CliError(`Language "${lang}" is not one of ${site.langs.join(", ")}.`)
  return lang
}

/** A note named on the command line as a vault path: forward slashes, no leading slash. */
function notePath(note: string): string {
  return note.replace(/\\/g, "/").replace(/^\/+/, "")
}

/** Run a command; returns once a build finishes, or never for dev and preview. */
export async function run(args: Args, env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): Promise<void> {
  if (args.command === "help") return void console.log(USAGE)
  if (args.command === "version") {
    return void console.log(packageJson().version)
  }

  const vault = resolveVault(args.vault, env, cwd)
  if (args.command === "init") {
    const file = path.join(vault, "datme.yaml")
    if (fs.existsSync(file)) throw new CliError(`${file} already exists.`)
    fs.writeFileSync(file, starterConfig(vault))
    return void console.log(`Wrote ${file}`)
  }

  if (args.command === "deploy") {
    // Read by the site config when it is first loaded.
    env.DATME_VAULT = vault
    const needs = { ...pipelineNeeds(vault), packages: await optionalPackages(vault, env) }
    return deploy(args.target!, vault, args.branch, needs, args.previews)
  }

  if (args.command === "migrate") {
    const plan = planMigration(vault, args.from!)
    // Described before writing: once written, datme.yaml has the keys and they would read as already set.
    const report = describePlan(vault, plan, !!args.write)
    if (args.write) applyMigration(vault, plan)
    return void console.log(report)
  }

  // The Astro project reads the vault and its config from these at load time.
  env.DATME_VAULT = vault
  if (args.site) env.DATME_SITE_URL = args.site
  if (args.drafts) env.DATME_DRAFTS = "1"
  if (args.noindex) env.DATME_NOINDEX = "1"
  const out = path.resolve(cwd, args.out ?? "dist")
  const rel = path.relative(vault, out)
  // Output written inside the vault must not be scanned on the next build; the vault names paths with "/".
  if (!rel.startsWith("..") && !path.isAbsolute(rel)) env.DATME_IGNORE = rel.split(path.sep).join("/")
  // Before anything is built: a wrong --out should not cost a whole build to find out.
  if (args.command === "build") checkOutput(out, vault)

  if (args.command === "export") {
    const lang = await languageOf(args)
    const { exportEpub, exportHtml } = await import("./lib/export.ts")
    // Named after the folder as resolved, so "./" or "notes/.." is named like the folder it is.
    const name = path.basename(path.resolve(vault, args.folder!))
    const out = path.resolve(cwd, args.out ?? `${name}.${args.format}`)
    if (fs.existsSync(out) && fs.statSync(out).isDirectory()) throw new CliError(`"${out}" is a directory; give a file name with --out.`)
    try {
      const data = args.format === "html" ? await exportHtml(args.folder!, lang) : await exportEpub(args.folder!, lang)
      fs.writeFileSync(out, data)
    } catch (e) {
      throw new CliError((e as Error).message)
    }
    return void console.log(`Wrote ${out}`)
  }

  if (args.command === "url") {
    const lang = await languageOf(args)
    const { getVault } = await import("./lib/vault.ts")
    const { docUrl } = await import("./lib/obsidian.ts")
    const vaultData = getVault()
    const rel = notePath(args.note!)
    const url = /\.(canvas|base|excalidraw(\.md)?)$/i.test(rel)
      ? vaultData.docs.has(rel)
        ? docUrl(rel, lang)
        : undefined
      : vaultData.byKey[lang].get(rel.replace(/\.md$/i, ""))?.url
    if (!url) throw new CliError(`"${rel}" is not published.`)
    return void console.log(url)
  }

  if (args.command === "doctor") {
    const { diagnose, formatDiagnosis } = await import("./lib/doctor.ts")
    const pkg = packageJson()
    const findings = diagnose({
      env,
      runtime: { bun: process.versions.bun, node: process.versions.node },
      engines: pkg.engines ?? {},
      resolves(name) {
        try {
          import.meta.resolve(name)
          return true
        } catch {
          return false
        }
      },
      which: (cmd) => (env.PATH ?? "").split(path.delimiter).some((dir) => dir && [cmd, `${cmd}.exe`].some((name) => fs.existsSync(path.join(dir, name)))),
      git: () => {
        try {
          return execFileSync("git", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
        } catch {
          return undefined
        }
      },
      gitTop: (dir) => git(dir, "rev-parse", "--show-toplevel"),
      gitShallow: (dir) => git(dir, "rev-parse", "--is-shallow-repository") === "true",
    })
    console.log(formatDiagnosis(findings))
    if (findings.some((f) => f.level === "fail")) throw new CliError("doctor found something to fix.")
    return
  }

  if (args.command === "schema") {
    const { vaultSchema } = await import("./lib/vault-schema.ts")
    return void console.log(JSON.stringify(vaultSchema(packageJson().version)))
  }

  if (args.command === "mcp") {
    const { serveStdio } = await import("./lib/mcp.ts")
    return serveStdio()
  }

  if (args.command === "related") {
    const lang = await languageOf(args)
    const rel = notePath(args.note!)
    if (!fs.existsSync(path.join(vault, rel))) throw new CliError(`"${rel}" is not a note of the vault.`)
    const { suggestionsFor, formatSuggestions } = await import("./lib/suggest.ts")
    const found = await suggestionsFor(rel, lang)
    return void console.log(args.json ? JSON.stringify(found) : formatSuggestions(found))
  }

  // Notes of neighbour gardens are looked up in their content index, fetched once before the notes convert.
  if (["check", "build", "dev", "preview"].includes(args.command)) {
    const { site } = await import("./site.config.ts")
    if (Object.keys(site.neighbours).length) {
      const { fetchNeighbours } = await import("./lib/neighbours.ts")
      const cacheDir = cacheDirOf(env, cwd, vault)
      if (cacheDir) claimCache(cacheDir)
      const file = path.join(cacheDir ?? workDir(), NEIGHBOURS_FILE)
      const failed = await fetchNeighbours(site.neighbours, site.langs, file)
      if (failed.length) console.warn(`[datme] could not reach the gardens ${failed.join(", ")}; links to them use their last known notes`)
      env.DATME_NEIGHBOURS = file
    }
  }

  if (args.command === "check" && args.privacy) {
    const { privacyReport, formatPrivacy } = await import("./lib/check.ts")
    const report = privacyReport()
    return void console.log(args.json ? JSON.stringify(report) : formatPrivacy(report))
  }

  // Asked for, the suggestions are listed even when check.layouts turns the notices off.
  if (args.command === "check" && args.suggest) {
    const { site } = await import("./site.config.ts")
    const { getVault } = await import("./lib/vault.ts")
    const { suggestLayouts, formatHints } = await import("./lib/layout-hints.ts")
    const hints = suggestLayouts(getVault(), site.defaultLang)
    return void console.log(args.json ? JSON.stringify(hints) : formatHints(hints))
  }

  if (args.command === "check" || args.command === "build") {
    // Imported only now: the config module reads the vault from the environment set above.
    const { checkVault, countProblems, formatReport, summarize, externalLinks, sortProblems } = await import("./lib/check.ts")
    const problems = checkVault()
    if (args.command === "check" && args.external) {
      const { checkExternal } = await import("./lib/links.ts")
      const urls = externalLinks()
      console.log(`Checking ${urls.size} external links…`)
      const found = await checkExternal(urls)
      problems.push(...found)
      sortProblems(problems)
      // Builds point the dead ones at the Internet Archive.
      const cacheDir = cacheDirOf(env, cwd, vault)
      if (cacheDir) {
        claimCache(cacheDir)
        const { writeDeadLinks } = await import("./lib/dead-links.ts")
        writeDeadLinks(
          cacheDir,
          found.filter((p) => p.level === "warning" && p.url).map((p) => p.url!),
        )
      }
    }
    const counts = countProblems(problems)
    const failed = counts.error > 0 || (args.strict && counts.warning > 0)
    if (args.command === "check") {
      // --json is for tools, such as the Obsidian plugin: every problem, notices included.
      // `format` counts the changes to its shape: 2 gave problems their line and column.
      console.log(args.json ? JSON.stringify({ format: 2, counts, problems }) : formatReport(problems, args.verbose))
      if (failed) throw new CliError(`check failed: ${summarize(counts)}.`)
      return
    }
    // Without --strict a build only reports: a broken link should not take a garden offline.
    if (args.strict && (counts.error || counts.warning)) {
      throw new CliError(`${formatReport(problems, args.verbose)}\nBuild stopped by --strict.`)
    }
    if (counts.error || counts.warning) console.warn(`[datme] ${summarize(counts)}; run "datme check" for details`)
  }

  const astro = await import("astro")
  // Optional packages are imported by this process, not by the Vite module runner Astro loads its config with under Node.
  ;(globalThis as { datmeImport?: (name: string) => Promise<unknown> }).datmeImport = (await import("./lib/diagrams.ts")).importPackage
  const server = { port: args.port, host: args.host }
  if (args.command === "dev") {
    env.DATME_DEV = "1"
    sweepStaging()
    await astro.dev({ ...astroRoot(), server })
    return
  }
  // An empty DATME_CACHE turns the cache off; a path moves it, e.g. somewhere CI keeps between runs.
  const cacheDir = cacheDirOf(env, cwd, vault)
  if (cacheDir) {
    claimCache(cacheDir)
    if (args.fresh) emptyCache(cacheDir)
    env.DATME_CACHE = cacheDir
    env.DATME_VERSION = packageJson().version
  }
  // Astro runs from the package root, so the voice sample and the TTS caches are pinned to the caller's directory first.
  for (const key of ["DATME_TTS_VOICE", "UV_CACHE_DIR", "HF_HOME"]) {
    if (env[key]) env[key] = path.resolve(cwd, expandHome(env[key]))
  }
  // Filesystems keep coarse timestamps; a second of slack never prunes an entry this build used.
  const started = Date.now() - 1000
  // The staging directory goes once the site is published, or the build failed; preview serves it until the process ends (the work folder goes at exit).
  sweepStaging()
  const staging = path.join(workDir(), "dist")
  const dropStaging = dropWork
  try {
    await inStaging(() => astro.build({ ...astroRoot(), outDir: staging }))
    if (cacheDir) pruneCache(cacheDir, started)
    if (args.command === "build") publishOutput(staging, out, vault)
  } finally {
    if (args.command === "build") dropStaging()
  }
  if (args.command === "build") {
    console.log(`Site written to ${out}`)
    if (args.verbose) {
      const { cacheStats, formatCacheStats } = await import("./lib/render-cache.ts")
      console.log(formatCacheStats(cacheStats()))
      const { clientDataSizes, formatClientData } = await import("./lib/client-data.ts")
      console.log(formatClientData(clientDataSizes(out)))
    }
    return
  }
  await astro.preview({ ...astroRoot(), outDir: staging, server })
}
