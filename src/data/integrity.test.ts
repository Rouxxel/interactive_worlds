// Integrity of every registered world pack (public/data/<slug>/) against the ARCHITECTURE.md
// §3 "Geometry invariants" (§5.6: no hard-coded slugs or counts). Files are read as raw text
// (Vite `?raw` globs) so this stays inside the app tsconfig without Node types. The checks
// live in ./worldIntegrity, which src/worlds/registry.test.ts also runs on the fixture world.
import { describe, expect, it } from "vitest";
import { WORLDS } from "../worlds/registry";
import { describeWorldIntegrity, parseThemeColours, parseWorldPack, themeColours } from "./worldIntegrity";

// Vite requires the glob options as inline object literals.
const manifests = import.meta.glob<string>("../../public/data/*/world.json", { query: "?raw", import: "default", eager: true });
const domainFiles = import.meta.glob<string>("../../public/data/*/domains.json", { query: "?raw", import: "default", eager: true });
const maps = import.meta.glob<string>("../../public/data/*/map.geojson", { query: "?raw", import: "default", eager: true });

function packFile(files: Record<string, string>, slug: string, name: string): string | undefined {
  return files[`../../public/data/${slug}/${name}`];
}

describe("world registry: data packs", () => {
  it("lists at least one world", () => {
    expect(WORLDS.length).toBeGreaterThan(0);
  });

  it.each([...WORLDS])("ships world.json, domains.json and map.geojson for %s", (slug) => {
    expect(packFile(manifests, slug, "world.json")).toBeTypeOf("string");
    expect(packFile(domainFiles, slug, "domains.json")).toBeTypeOf("string");
    expect(packFile(maps, slug, "map.geojson")).toBeTypeOf("string");
  });
});

describe("theme palettes: read from src/themes/<theme>.css", () => {
  it("reads the battleworld domain tokens in token order, and its accent", () => {
    const theme = themeColours("battleworld");
    expect(theme?.palette).toHaveLength(12);
    expect(theme?.palette[0]).toBe("#2b9440");
    expect(theme?.accent).toBe("#e10600");
  });

  it("orders tokens by number, ignores comments and look-alike tokens", () => {
    const css = `/* --color-domain-1: #000000; */ :root { --color-accent-hover: #ff0000; --color-domain-10: #0000AA;
      --color-domain-2: #00aa00; --color-domain-1: #aa0000; --color-domain-border: #ffffff; --color-accent: #E10600; }`;
    expect(parseThemeColours(css)).toEqual({ palette: ["#aa0000", "#00aa00", "#0000aa"], accent: "#e10600" });
  });

  it("skips the palette checks for a theme without domain tokens", () => {
    expect(parseThemeColours(":root { --color-accent: #e10600; }")).toBeUndefined();
    expect(themeColours("no-such-theme")).toBeUndefined();
  });
});

for (const slug of WORLDS) {
  const manifest = packFile(manifests, slug, "world.json");
  const domains = packFile(domainFiles, slug, "domains.json");
  const map = packFile(maps, slug, "map.geojson");
  if (manifest === undefined || domains === undefined || map === undefined) continue; // reported above
  describeWorldIntegrity(parseWorldPack(slug, { manifest, domains, map }));
}
