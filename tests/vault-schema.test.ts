import { afterEach, describe, expect, test } from "bun:test"
import { LAYOUTS } from "../src/lib/vault-types"
import { vaultSchema } from "../src/lib/vault-schema"
import { site, STYLES } from "../src/site.config"

const { styles, pack } = site
afterEach(() => {
  Object.assign(site, { styles, pack })
})

describe("datme schema", () => {
  test("covers every style, layout, stage and language, each described", () => {
    const s = vaultSchema("1.2.3")
    expect(s).toMatchObject({ format: 1, version: "1.2.3", languages: site.langs })
    expect(s.styles.map((x) => x.value)).toEqual([...STYLES])
    expect(s.layouts.map((x) => x.value)).toEqual([...LAYOUTS])
    expect(s.layouts.filter((l) => l.collection).map((l) => l.value)).toContain("books")
    expect(s.layouts.find((l) => l.value === "cv")!.collection).toBe(false)
    expect(s.stages.map((x) => x.value)).toEqual(Object.keys(site.stages))
    for (const c of [...s.styles, ...s.layouts, ...s.chromes, ...s.stages, ...s.properties]) expect(c.description).toBeTruthy()
  })

  test("a property with known values lists them all", () => {
    const values = Object.fromEntries(vaultSchema("1").properties.map((p) => [p.name, p.values]))
    expect(values.layout).toEqual([...LAYOUTS, "none"])
    expect(values.chrome).toEqual(["full", "minimal"])
    expect(values.style).toEqual(site.styles)
    expect(values.title).toBeUndefined()
  })

  test("a theme pack's style comes with the style it is based on", () => {
    Object.assign(site, { styles: [...styles, "ink"], pack: { styles: { ink: { base: "garden" } } } })
    expect(vaultSchema("1").styles.at(-1)).toEqual({ value: "ink", description: "From the theme pack, on garden", base: "garden" })
  })
})
