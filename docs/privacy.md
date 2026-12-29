---
title: "Privacy"
---
# Privacy

A vault holds more than you mean to share. datme starts from "nothing is
public", and gives you several ways to share a little more.

## What gets published

- **Notes:** with `publish: explicit` (the default), only notes with
  `publish: true`. With `publish: all`, every note except those with
  `publish: false`.
- **Folders:** `.obsidian`, `.trash`, `templates`, `private`, and anything
  listed in `ignore`, are never read.
- **Files:** only the images and attachments a published note uses are copied
  to the site; those that only encrypted content uses travel inside it.
- **Photo metadata:** a phone writes where and when it took a picture, and
  with what, into its EXIF. Original pictures (PNG, JPEG, WebP, AVIF, GIF,
  TIFF, HEIC) are published without their EXIF, XMP, IPTC and comments,
  turned upright and with their colour profile kept, whatever their file name
  says; the resized copies never had it. A picture whose metadata can't be
  removed, such as a HEIC file, stops the build with a message: convert it,
  or set `images.keepMetadata: true` to publish pictures as they are.
- **Canvases and bases:** only those a published note links to or embeds, or
  all of them with `publish: all`. To keep one out whatever links to it, list
  it (or its folder) in `ignore`.
- **Drawings:** an Excalidraw drawing is published once a published note
  embeds or links to it, together with the images exported next to it. Its
  own `publish: false` only keeps it from being a page of its own (with
  `publish: all`); to keep a drawing home whatever embeds it, list it (or its
  folder) in `ignore`.
- **Queries:** Dataview, Tasks, `query` blocks and Bases only see published
  notes.
- **Properties:** a note's properties block shows every frontmatter key except
  the ones datme uses itself and those in `properties.hide`. To share only
  the keys you choose, list them in `properties.show`; a key added to a note
  later then stays home until you list it.
- **Comments:** `%%comments%%` and HTML comments never reach the page, nor the
  markdown copies made for `llms.txt`.

## Links to private notes

A published note may link to one that is not. The link can't lead anywhere,
so its words stay as plain text. Those words are often the private note's
title, and a title such as "Job interview at X" says a lot on its own.
`privateLinks` chooses what the page shows:

```yaml
privateLinks: text            # the words as written (the default)
privateLinks: placeholder     # "a private note", whatever the words were
privateLinks: hide            # nothing for [[Job interview]]; an alias, as in [[Job interview|that day]], stays
```

The setting also covers embeds, the backlink snippets of other notes,
properties, and Dataview fields. `datme check --verbose` lists every link to a
private note that still shows its name.

## Auditing what leaves the vault

`datme check --privacy` lists everything a build would publish, so you can
read it through before the first deploy:

- the published notes and their URLs, marked when protected or unlisted
- what each protected note still shows to anyone: its title, aliases, tags,
  description, stage and dates, and the public notes whose links name it
- the canvases, bases and drawings published as pages
- every file copied to the site
- the frontmatter keys shown in properties blocks, and the notes showing each
- the links to private notes, with the words each leaves on the page
- the outside hosts the site loads from, and why
- what AI crawlers are asked (see [AI crawlers](#ai-crawlers))

`--json` prints the same as JSON.

## Unlisted notes

`unlisted: true` publishes the note but leaves it out of the explorer, folder
and tag pages, lists, related notes, the backlinks of the notes it links to,
the site's search, Dataview and Bases results, and the markdown copies. People
who have the link can still read it.

## AI crawlers

`ai` in `datme.yaml` says what AI may do with the garden. Each key takes
`true` or `false`; one you leave out is left unsaid, and without `ai` nothing
is added to the site.

```yaml
ai:
  train: false    # train models on it
  search: true    # index it for AI search and answers
  agents: true    # let an assistant open a page a person asks it about
```

| Where it is said | For which keys |
| --- | --- |
| `robots.txt`: the known crawlers of each use you refuse are disallowed | all |
| `robots.txt`: the shared `__usage_ai-training` preference, an [IETF draft](https://datatracker.ietf.org/doc/draft-kelley-aipref-training-preference-signal/) that Anthropic follows, and that Microsoft and Google plan to from 2027 | `train` |
| `robots.txt`: `Content-Signal` with `ai-train`, and `ai-input` when `search` and `agents` have the same answer, as it covers both | all |
| `/.well-known/tdmrep.json` and a `tdm-reservation` tag on each page, reserving text and data mining rights ([TDMRep](https://www.w3.org/community/tdmrep/)) | `train: false` |
| No "open in ChatGPT or Claude" links in a note's Markdown menu | `agents: false` |

These are requests, not locks. A crawler can ignore them, a new one may not be
on the list, and OpenAI and Perplexity say that a fetch a person asked for may
not follow `robots.txt`. Ordinary search engines are not affected: refusing
`search` does not take a page out of Google's or Bing's AI answers, which use
their usual index. Refusing `train` does keep Gemini from citing your pages, as
`Google-Extended` covers both. What was collected before stays collected. To keep a note
from AI, give it a password or do not publish it.

Crawlers read `robots.txt` and `/.well-known/` at the root of a host only. On a
site under a path, such as `https://me.github.io/garden/`, only the tag on each
page counts, unless you copy the rules to the site at the root.

## Drafts and scheduled notes

- `draft: true` (or `yes`) keeps a note private.
- `publish_date: 2025-01-31` keeps it private until that day; the first build
  after it publishes the note. [Deploying](deploying.md#one-command) shows how to
  get a daily build on each host.

A value datme cannot read, such as `publish_date: 31/12/2027` or
`publish: nope`, and frontmatter that is not valid YAML keep the note off the
site too, with `publish: all` as well. `datme check` names the note and the
property to correct.

`dev`, `build` and `preview` with `--drafts` include both, marked as drafts and
kept out of search engines. That's handy for preview deploys.

## Password-protected notes

A note with a `password` field is published encrypted, and readers unlock it in
the browser:

```markdown
---
publish: true
password: rusty lantern under the willow
---
```

- Encryption is AES-256-GCM, with a key derived from the password by PBKDF2.
  Set the number of rounds with `encryption.iterations`.
- Nothing of the note's content reaches excerpts, search, feeds, embeds, the
  graph, the build cache or the markdown copies.
- Its `banner`, `cover` and `audio` files are not published either, so the
  social card is the generated one.
- The password is removed from the frontmatter before anything renders.
- Only the text is encrypted. The note's URL, title, aliases, tags,
  description, stage and dates stay public: they reach the explorer, search,
  feeds, the social card and timelines, and the notes linking to it show its
  title. Keep out of them what the password should guard;
  `datme check --privacy` lists them for every protected note.

## Locked parts

*Live example: [Locked part](showcase/Locked%20part.md), password `datme`.*

To protect only a passage, wrap it the way language blocks are written:

```markdown
Anyone can read this.

<!--lock:rusty lantern under the willow-->
## Just for friends
Only readers with the password see this, links and all.
<!--lock:*-->

And this is public again.
```

- The part is taken out of the note before anything else reads it. Its text
  and links never reach search, excerpts, feeds, the graph, the build cache or
  the markdown copies.
- The page carries the part encrypted, with an unlock form in its place.
- A note can hold several parts, each with its own password or
  [group](#group-passwords-kept-out-of-the-vault). A password that
  opens one part also opens the others it fits.
- Once a password works, it opens the parts and protected notes it fits on
  the next pages too, until a reload. See
  [What the browser keeps](#what-the-browser-keeps).
- Locked parts work inside language blocks. Keep them at the top level of the
  note, not inside a callout or a list. In a canvas card, which cannot be
  locked, a locked part is left out.

## Group passwords, kept out of the vault

A password written in a note sits in the vault as plain text. To keep it out,
name a group instead, with `@`:

```markdown
<!--lock:@friends-->
For friends only.
<!--lock:*-->
```

or `password: "@friends"` in the frontmatter of a whole note. The password is
read from the environment variable `DATME_LOCK_FRIENDS` (`@close-friends` reads
`DATME_LOCK_CLOSE_FRIENDS`), so it can live in your CI secrets:

- **GitLab:** add a masked CI/CD variable; pipelines see it as is.
- **GitHub and Cloudflare:** add a repository secret, then uncomment the
  `DATME_LOCK_…` line that `datme deploy` wrote into the workflow's `env`.
- **Netlify:** add an environment variable to the site.

Changing a group's password is then one setting, for every note that uses it.

If the variable is missing, nothing is published in the clear: a locked part
is left out of the page, a protected note is not published at all, and
`datme check` reports it as an error.

## What the browser keeps

The password a reader types is never stored. As the reader moves through
the site, it is kept in memory, as a key the page's scripts cannot read back,
and tried on the locked parts and protected notes of the next pages; a reload
forgets it. What survives a reload, in the tab's `sessionStorage`, is the AES
key of each part the reader opened: it opens that part again, and nothing
else, and tells nothing of the password. Closing the tab forgets both.
Passwords that older versions of datme stored there are removed, unread, on
the next page.

## Choosing a password

A published page can be copied and tried offline, as fast and as long as
anyone likes: the PBKDF2 rounds slow each guess, but `password: garden` still
falls in seconds. Choose a passphrase of several unrelated words, and keep it
out of the vault with a [group](#group-passwords-kept-out-of-the-vault).

`datme check` warns, so that `--strict` fails, when a password:

- is shorter than 12 characters, only digits, or among the passwords tried
  first (`password`, `qwerty`, `letmein`, `correct horse battery staple`…,
  whatever their case, spacing or trailing digits);
- is written in a note of a vault kept in git, whose history keeps it in plain
  text even after you change it.

A group's password is checked once its variable is set. The warnings name the
note and the part (`locked part 2`), never the password, not even in part.
`check: { passwords: false }` in `datme.yaml` turns them off, for a garden
whose passwords are public on purpose.

## Files of encrypted content

An image, a PDF or any other file that only a locked part or a protected note
uses is never published as a file of its own. It travels inside the ciphertext,
as a data URI, and appears once the reader unlocks. A file that a public note
also uses stays an ordinary file, since it is public anyway.

## Audio in your voice

The recording that `DATME_TTS_VOICE` points to stays outside the vault and is
never published or committed. Protected notes get no audio, and locked parts
are never spoken (the unlocked parts of the same note are). Audio is published
like the note itself: a note that is public has public audio, so only select
notes you are happy to have heard.

The voice is cloned on the machine that builds: the clip is never uploaded.
The build downloads the VieNeu model and its audio codec (about 640 MB) from
Hugging Face, each pinned to a commit, and the Python packages that run them
from PyPI, pinned to their versions as of a fixed date.
## Note history

`history: true` gives each note that changed a page showing how it grew: every
version, newest first, with the paragraphs added and removed. It's built from
the vault's git history, and it's off by default for a reason: **it publishes
what you later deleted.**

What it never shows is what readers could not have seen on that day:

- Versions where the note was private, a draft or protected are skipped.
- Each version is cleaned like the note itself: no frontmatter, comments,
  locked parts or other languages.
- Commit messages are never shown, only dates.

A note opts out with `history: false` in its frontmatter. History pages are
kept out of search engines.

## What the site loads from elsewhere

A built site is self-contained, apart from what you opt into:

- Google Fonts, when `theme.fonts` names families, and the fonts of the Marp
  theme a deck uses.
- Atkinson Hyperlegible, only when a reader picks the legible font.
- Images of link preview cards, and embedded videos, tweets and map tiles.
- Analytics, comments and webmentions, when configured.

`headers: { csp: true }` adds a Content Security Policy derived from the
features in use. It stays off by default: it would block iframes and scripts
you write into notes by hand, and the fonts some Marp themes load.

Whatever `csp` says, `_headers` asks browsers to keep to HTTPS when `site.url`
is `https://`, and serves the SVG, HTML and XML files of the vault with a
sandboxing policy, so a script in one of them never runs on the site's origin
when the file is opened on its own. Pictures and frames that show them in a
page are unaffected.
