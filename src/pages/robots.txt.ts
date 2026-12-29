import { site } from "~/site.config"
import { robotsTxt } from "~/lib/ai-policy"

export const GET = () => new Response(robotsTxt(site), { headers: { "content-type": "text/plain; charset=utf-8" } })
