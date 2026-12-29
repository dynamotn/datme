/**
 * What the author lets AI do with the garden (`ai` in datme.yaml), said the ways crawlers read it. Each is a
 * request: only a crawler that chooses to honours it. A use the config leaves out is left unsaid everywhere.
 */
import type { SiteConfig } from "../site.config"

export type AiPolicy = SiteConfig["ai"]
type Use = keyof AiPolicy

/**
 * The shared "no AI training" preference, which Anthropic follows, and Microsoft and Google plan to from 2027:
 * https://datatracker.ietf.org/doc/draft-kelley-aipref-training-preference-signal/ (`*` never covers it).
 */
const TRAINING_TOKEN = "__usage_ai-training"

/** The crawlers each use goes by, as their operators document them. Those of ordinary search engines are never here. */
export const AI_CRAWLERS: Record<Use, readonly string[]> = {
  train: ["GPTBot", "ClaudeBot", "CCBot", "Google-Extended", "Applebot-Extended", "Meta-ExternalAgent", "MistralAI-Training", "Bytespider"],
  search: ["OAI-SearchBot", "Claude-SearchBot", "PerplexityBot", "MistralAI-Index"],
  agents: ["ChatGPT-User", "Claude-User", "Perplexity-User", "MistralAI-User", "Meta-ExternalFetcher"],
}

const yes = (v: boolean) => (v ? "yes" : "no")

/** The Content-Signal of the policy (https://contentsignals.org), or none when it says nothing. */
function contentSignal({ train, search, agents }: AiPolicy): string[] {
  const signals = [
    // One signal covers AI answers and assistants, so it is given only when both have the same answer.
    ...(search !== undefined && search === agents ? [`ai-input=${yes(search)}`] : []),
    ...(train !== undefined ? [`ai-train=${yes(train)}`] : []),
  ]
  return signals.length ? [`Content-Signal: ${signals.join(", ")}`] : []
}

/** robots.txt: everything open, or closed with `--noindex`, then what the AI policy refuses. */
export function robotsTxt(site: SiteConfig): string {
  const { ai, noindex, url } = site
  const refused = (Object.keys(AI_CRAWLERS) as Use[]).filter((use) => ai[use] === false).flatMap((use) => AI_CRAWLERS[use])
  const groups = [
    ["User-agent: *", ...contentSignal(ai), noindex ? "Disallow: /" : "Allow: /"],
    ...(ai.train !== undefined ? [[`User-agent: ${TRAINING_TOKEN}`, ai.train ? "Allow: /" : "Disallow: /"]] : []),
    ...(refused.length ? [[...refused.map((name) => `User-agent: ${name}`), "Disallow: /"]] : []),
    ...(url && !noindex ? [[`Sitemap: ${url}/sitemap-index.xml`]] : []),
  ]
  return groups.map((g) => g.join("\n") + "\n").join("\n")
}

/** /.well-known/tdmrep.json, reserving text and data mining rights over the whole site: https://www.w3.org/community/tdmrep/ */
export const TDMREP = [{ location: "/", "tdm-reservation": 1 }]
