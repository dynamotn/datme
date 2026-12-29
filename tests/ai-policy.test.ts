import { afterEach, describe, expect, test } from "bun:test"
import { AI_CRAWLERS, robotsTxt } from "../src/lib/ai-policy"
import { formatPrivacy, privacyReport } from "../src/lib/check"
import { askAiLinks } from "../src/lib/llms"
import { getVault } from "../src/lib/vault"
import { resolveConfig, site } from "../src/site.config"

const robots = (ai: Record<string, boolean> | undefined, env = {}) =>
  robotsTxt(resolveConfig({ site: { url: "https://garden.example" }, ...(ai && { ai }) }, "/v", env))
const SITEMAP = "Sitemap: https://garden.example/sitemap-index.xml\n"

const before = site.ai
afterEach(() => {
  site.ai = before
})

describe("the AI policy in robots.txt", () => {
  test("a policy left out changes nothing", () => {
    expect(robots(undefined)).toBe(`User-agent: *\nAllow: /\n\n${SITEMAP}`)
    expect(robots({})).toBe(robots(undefined))
  })

  test("train: false names the shared preference and each training crawler, and stays open to search", () => {
    const names = AI_CRAWLERS.train.map((n) => `User-agent: ${n}\n`).join("")
    expect(robots({ train: false })).toBe(
      `User-agent: *\nContent-Signal: ai-train=no\nAllow: /\n\nUser-agent: __usage_ai-training\nDisallow: /\n\n${names}Disallow: /\n\n${SITEMAP}`,
    )
    expect(robots({ train: false })).not.toMatch(/Googlebot|Bingbot|OAI-SearchBot|ChatGPT-User/i)
  })

  test("train: true says so, and refuses no one", () => {
    expect(robots({ train: true })).toBe(`User-agent: *\nContent-Signal: ai-train=yes\nAllow: /\n\nUser-agent: __usage_ai-training\nAllow: /\n\n${SITEMAP}`)
  })

  test("search and agents refuse their own crawlers, and share one signal only when they agree", () => {
    expect(robots({ search: false })).toContain("User-agent: OAI-SearchBot\n")
    expect(robots({ search: false })).not.toMatch(/ChatGPT-User|Content-Signal/)
    expect(robots({ search: true, agents: false })).toContain("User-agent: ChatGPT-User\n")
    expect(robots({ search: true, agents: false })).not.toContain("ai-input")
    expect(robots({ search: false, agents: false })).toContain("Content-Signal: ai-input=no\n")
  })

  test("--noindex still closes the whole site", () => {
    expect(robots(undefined, { DATME_NOINDEX: "1" })).toBe("User-agent: *\nDisallow: /\n")
    expect(robots({ train: false }, { DATME_NOINDEX: "1" })).toStartWith("User-agent: *\nContent-Signal: ai-train=no\nDisallow: /\n")
  })

  test("a misspelt use is an error", () => {
    expect(() => robots({ training: false })).toThrow("training")
  })
})

describe("the AI policy elsewhere", () => {
  test("agents: false takes the assistants out of a note's menu", () => {
    const note = getVault().notes[site.defaultLang].find((n) => askAiLinks(n).length)!
    site.ai = { agents: false }
    expect(askAiLinks(note)).toEqual([])
  })

  test("check --privacy says what is asked, and that it is only asked", () => {
    site.ai = { train: false, search: true }
    const text = formatPrivacy(privacyReport())
    expect(text).toContain("What AI is asked\n  training models: refused\n  AI search and answers: allowed\n  assistants fetching a page: not said\n")
    expect(text).toContain("Crawlers choose whether to follow it")
  })
})
