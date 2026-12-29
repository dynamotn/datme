---
title: "Command line"
---
# Command line

```bash
bunx @dynamotn/datme <command> [vault] [flags]   # or npx with Node 22.18+, or `datme` when installed globally
```

The vault defaults to `$DATME_VAULT`, then the current directory.

## Commands

| Command | What it does |
| --- | --- |
| `datme dev [vault]` | Live preview that reloads when a note changes. `--port`, `--host` |
| `datme build [vault]` | Builds into `--out` (default `./dist`). An existing directory is replaced only if datme created it. |
| `datme preview [vault]` | Builds, then serves the result |
| `datme check [vault]` | Lists broken links, missing files, clashing URLs or aliases, invalid frontmatter, Dataview queries that cannot run and passwords that are easy to guess; exits 1 on errors |
| `datme deploy <host> [vault]` | Writes a CI config that publishes the vault on every push (see [Deploying](deploying.md)) |
| `datme export <folder> [vault]` | Turns a folder (`.` for the whole vault) into an EPUB book, or a printable page |
| `datme doctor [vault]` | Checks the machine and the vault before a build: the Bun or Node version, the optional packages the vault's notes need (D2, Typst, transformers.js), git and a shallow clone (which gives old notes the clone's date), the `DATME_LOCK_…` variables of group passwords, and `site.url`. Each problem comes with the command that fixes it; exits 1 if one must be fixed |
| `datme init [vault]` | Writes a starter `datme.yaml`; never overwrites one |
| `datme mcp [vault]` | Serves the published notes to AI assistants over the Model Context Protocol (stdio); see [AI assistants](#ai-assistants) |
| `datme migrate <from> [vault]` | Lists what switching from `publish` (Obsidian Publish), `digital-garden` or `quartz` changes; `--write` applies it (see [Coming from another publisher](migrating.md)) |
| `datme related <note> [vault]` | Lists the published notes related to a note (published or not), and the places where its text names one without a link; `--json` for tools such as the Obsidian plugin |
| `datme schema [vault]` | Prints, as JSON, what a note of the vault can use: styles (the theme pack's too), page layouts, chromes, stages, languages and frontmatter properties with their allowed values. For editors and plugins that complete or check them; `format` grows when its shape changes |
| `datme url <note> [vault]` | Prints the URL path of a published note, canvas or drawing (`--lang` picks the language); fails for a private one |

## Flags

| Flag | Commands | What it does |
| --- | --- | --- |
| `--site <url>` | dev, build, preview | Overrides the public URL (also `$DATME_SITE_URL`), handy for preview deploys |
| `--drafts` | dev, build, preview | Also builds drafts and scheduled notes, marked as such and kept out of search engines |
| `--noindex` | dev, build, preview | Keeps every page out of search engines (also `DATME_NOINDEX=1`): for preview deploys |
| `--strict` | check, build | Fails on warnings too, for CI |
| `--fresh` | build | Ignores the build cache and starts from scratch |
| `--verbose` | check, build | Also lists links to unpublished notes, and scheduled notes; with build, how many notes came from the cache and the size of the data readers' browsers fetch |
| `--json` | check | Prints every problem, notices included, as JSON for other tools |
| `--privacy` | check | Lists what leaves the vault instead of the problems (see [Privacy](privacy.md#auditing-what-leaves-the-vault)); JSON with `--json` |
| `--suggest` | check | Lists only the layouts that would suit notes and folders, each with the `layout:` line to add (see [Suggested layouts](#suggested-layouts)); JSON with `--json` |
| `--external` | check | Also checks that links to other websites still answer (404, 410 and unreachable hosts are reported) |
| `--write` | migrate | Applies the changes instead of only listing them |
| `--branch` | deploy | The branch to publish from (default: the current one) |
| `--previews` | deploy | Also builds every merge or pull request as a preview (see [Preview deploys](deploying.md#preview-deploys)) |
| `--format html` | export | One self-contained page to print as PDF, instead of EPUB |
| `--out` | build, export | Where to write the site (default `./dist`) or the book |
| `--lang` | export, url, related | The language of the book, URL or suggestions (default: the first one) |
| `--port`, `--host` | dev, preview | The port (default 4321); `--host` listens on every network interface |

## Checking a vault

Besides what is broken, `check --verbose` lists notices about the shape of the
garden, in its first language:

- **Orphans:** notes no published note links to and the menu doesn't lead to.
  The home page, folder notes, daily notes and unlisted notes are left out.
- **Dead ends:** notes that link to no published note (daily notes aside).
- **Hubs:** notes linking to at least 15 notes and five times as many as the
  median note; a map of content could split them.

`check: { structure: false }` in `datme.yaml` turns these off. The Obsidian
plugin lists them too when its *Show notices* setting is on.

A problem written somewhere in a note names its line and column, as compilers
do, so a terminal or an editor can jump there:
`Note.md:12:5: link to missing note "Foo"`. Each place a broken link is
written is a problem of its own. Problems with a place are broken links and
embeds, missing files and invalid values in the frontmatter (`layout`,
`style`, `chrome`, `banner`, `cover`, `audio`, an ambiguous alias, YAML that
does not parse, an unset password group), Dataview queries that cannot run,
and citations missing from the bibliography. Problems of a whole note, a
folder or `datme.yaml` have none.

`check --json` prints `{ "format": 2, "counts": …, "problems": […] }`. Each
problem has `level`, `file` and `message`, `url` for a dead external link,
and, when it has a place, `line` and `column` and usually `endLine` and
`endColumn`. Lines and columns count from 1 in the file as written,
frontmatter included; columns count UTF-16 code units, as JavaScript and
CodeMirror do; the end is just past the last character. `format` grows when
the shape of the output changes; version 1, before it, had no `format` and no
places.

With the default `minisearch` engine, `check --verbose` also notes a
language whose search index would pass about 2 MB, which every reader
downloads whole on their first search, and suggests `search.engine: pagefind`
(see [Search](configuration.md#search-images-and-maps)).

### Suggested layouts

`check --verbose` also suggests a [layout](writing.md#page-layouts) for
notes that ask for none, and a collection for folders, as notices: they never
fail `--strict`. `check --suggest` lists only them, each with the line to add
to the note's frontmatter:

```text
Interview.md
  layout: dialogue     8 of 9 paragraphs start with a speaker's name (89%)
Reading/Reading.md  (new folder note)
  layout: books        lists Reading/ as a collection: 5 of 5 notes have an author and a rating, ISBN or page count (100%)
```

A note is suggested a layout only when nearly all of it fits, so an essay
that quotes someone once, or has one task list among its paragraphs, is left
alone:

| Layout | When |
| --- | --- |
| `dialogue` | 6 paragraphs or more, and 60% of them, open with a speaker's name (`**Ada:**`, or `Ada:` said more than once), two lines a speaker or more on average |
| `quotes` | 3 quotes or more signed `— Name`, and 60% of the note's blocks |
| `checklist` | 5 tasks or more, and 60% of the note's list items and paragraphs |
| `changelog` | 3 `##` sections or more named by a version (`1.2.0`, `Unreleased`), and 80% of them |
| `timeline` | 4 `##` sections or more named by a year or a date, in order, and 80% of them |
| `faq` | 3 `##` sections or more that are questions, and 80% of them |
| `compare` | 2 `##` options or more with pros and cons (`✅`/`❌`, or `+`/`-` items), and 60% of them |
| `glossary` | 5 paragraphs or more, and 60% of them, defining a term in bold (`**Term**: …`), each term once |
| `highlights` | 3 quotes or list items or more giving a location or page (`(Location 123)`, `(p. 45)`), and half of them |
| `paper` | `authors` (or `author`) with a `doi` or `arxiv` |
| `decision` | a decision's `status` (accepted, proposed…) and Context and Decision sections |
| `letter` | `place` and `date`, with a `signature` or a first paragraph that greets (`Dear Bob,`) |
| `poem` | only stanzas of short lines, and a heading at most: 8 lines or more, 3 a stanza and 3 to 10 words a line on average |
| `recipe-card` | an Ingredients section with a list, and numbered steps |

A folder with 4 notes or more, 80% of which share the properties of a
collection, is suggested that collection in its folder note, or a folder note
to create when it has none: `number` and `audio` for `episodes`, `price` for
`wishlist`, names starting with a date for `daily`, `director` for `movies`,
`author` with `rating`, `isbn` or `pages` for `books`, `event` and `date` for
`talks`, `provider` with `instructor` or `progress` for `courses`, `role` and
`org` (or `company`) for `people`, `language` and a code block for
`snippets`, `servings` or an Ingredients section for `recipes`, `location`
for `places`, `repo` (or `start` and `status`) for `projects`, and a `source`
URL, as Web Clipper saves, for `bookmarks`. A folder a collection already
lists is left alone.

Days of the journal, flashcard decks, Kanban boards and slide decks get no
suggestion. Protected notes are never read, nor counted in a folder; drafts
are read only with `--drafts`, and private notes never.

`layout: none` keeps a note as it is, and stops its suggestion (in a folder
note, the folder's); any other `layout` does too. `check: { layouts: false }`
in `datme.yaml` turns the notices off, while `check --suggest` still lists
them. The 🎨 bar of `datme dev` previews a suggestion before you add it.

`check` also warns when `theme.accent`, set in `datme.yaml` or by a theme
pack, is too faint to read: below WCAG AA's 4.5:1 as link text on the light
or dark ground of any style the site uses (its configured styles and those
its notes take), on the accent's own pale tint over that ground (behind links and chips), or
as the ground of the white or near-black text set on it.
The warning gives each ratio and an accent of the same hue, darker or
lighter, that passes. A theme pack's style is read on the ground of its base;
a ground its stylesheets change is not seen.

`check` notices each image without alt text, the words a screen reader says
in its place: `![[photo.jpg]]`, `![[photo.jpg|300]]` (a size is not alt text)
and `![](photo.jpg)`. Write `![[photo.jpg|A bee on clover]]` or
`![A bee on clover](photo.jpg)`. Slide decks are left out, and
`check: { alt: false }` in `datme.yaml` turns the notices off.

`check` runs every Dataview query of the published notes, ```` ```dataview ````
blocks and inline `` `= …` `` alike. One that cannot run is an error, since the
page would show the error instead of a result; one that datme does not
support yet, such as a call to `regexreplace`, is a warning. Either way `--strict` stops the
build before a broken query goes live.

`check` warns about the passwords of protected notes and locked parts (see
[Privacy](privacy.md#choosing-a-password)): one shorter than 12 characters,
only digits, or among the passwords tried first, and, when the vault is in a
git repository, every note that writes its password out instead of naming a
group. A group's password is checked when its variable is set. The warnings
name the note and the part, never the password. `check: { passwords: false }`
in `datme.yaml` turns them off.

`build` prints a one-line summary of the problems `check` would report.
`datme dev` also shows a note's problems on its page, and a switcher to
preview any page in another style or chrome, and a note or folder in another
layout or collection (see
[Writing](writing.md#page-layouts)).

Dead external links found by `check --external` are remembered. The next
builds point those links at their Internet Archive copy
(`archiveDeadLinks: false` keeps them as they are).

## Exporting a book

`datme export Books` turns the `Books` folder into an EPUB. Chapters follow the
folder tree, links between chapters stay links, and images are packed in.
Protected notes are left out. With `--format html` you get one self-contained
page instead, ready to print as a PDF.

## The build cache

Builds are incremental. Rendered notes and social cards are cached and reused
as long as their content, the config and datme stay the same. On an Apple M4
Pro, a generated vault of 1,000 notes builds in 30 s from scratch and 14 s
from the cache; one of 10,000 notes in 6.3 and 4.0 minutes
(`bun tools/bench.ts`, in the repository, measures it). Protected notes and
locked parts are never written to the cache.

Notes that embed others or run queries are cached too, keyed by what they read:

- An embed: the embedded note, and whatever that one embeds or queries.
- A Dataview query whose `FROM` names only folders and tags: the notes in
  them. A note added to one of those folders counts, one added elsewhere doesn't.
- Any other query, base or map: every published note, so any change renders
  them again.
- A query that reads `today` is rendered again each day. One that reads `now`,
  or a Typst block that reads files, is never cached.

`datme build --verbose` ends with how many notes came from the cache, and
the size of the data readers' browsers fetch from `/static`, per language: the
total, the three largest files, and the neighbourhood files of the local
graphs, of which a note page fetches one:

```text
Client data, per language:
  en-US: 12.6 MB in 3 files; 3001 neighbourhood files for the local graph, 5.3 kB on average, 13.7 kB at most
    contentIndex.en-US.json  11.8 MB
    graph.en-US.json  573 kB
    explorer.en-US.html  198 kB
```

The search index (`contentIndex`) is fetched whole on a reader's first
search; when it grows to megabytes, [Pagefind](configuration.md#search-images-and-maps)
loads only what a query needs.

Each vault has its own cache in the system's cache directory: `datme/<vault
name>-<id>` under `$XDG_CACHE_HOME` (or `~/.cache`) on Linux,
`~/Library/Caches` on macOS and `%LOCALAPPDATA%` on Windows, so building one
vault never prunes another's. `$DATME_CACHE` moves it (handy for CI caches), an empty value turns it off, and `--fresh` starts from scratch.
Since datme deletes what a build no longer uses, `$DATME_CACHE` must name an
empty directory or one datme marked as its cache; any other stops the build.

## AI assistants

`datme mcp` lets an assistant such as Claude read the garden as the public
does: the same notes, without private or protected ones, locked parts or
comments. It offers four tools, `search`, `read_note`, `backlinks` and
`related`, and every published note as a resource. Each answer carries the
note's public URL, so the assistant can cite it.

```bash
claude mcp add garden -- bunx @dynamotn/datme mcp ~/MyVault   # Claude Code
```

Other clients take the same command in their settings, such as Claude
Desktop's `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "garden": { "command": "bunx", "args": ["@dynamotn/datme", "mcp", "/path/to/MyVault"] }
  }
}
```

URLs are full when `site.url` is set; without it they are paths of the site.
