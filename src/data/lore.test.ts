// Lore content rules for every registered world pack (PRD lore rules, F-24): summaries are
// original prose of 40–120 words, and the optional lore fields, when present, hold real values.
// Files are read as raw text (Vite `?raw` globs) so this stays inside the app tsconfig.
import { describe, expect, it } from "vitest";
import { WORLDS } from "../worlds/registry";
import { DomainsFileSchema, WorldManifestSchema } from "./schema";

const manifests = import.meta.glob<string>("../../public/data/*/world.json", { query: "?raw", import: "default", eager: true });
const domainFiles = import.meta.glob<string>("../../public/data/*/domains.json", { query: "?raw", import: "default", eager: true });

const countWords = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

describe.each([...WORLDS])("lore: %s", (slug) => {
  const domains = DomainsFileSchema.parse(JSON.parse(domainFiles[`../../public/data/${slug}/domains.json`] ?? "")).domains;
  const manifest = WorldManifestSchema.parse(JSON.parse(manifests[`../../public/data/${slug}/world.json`] ?? ""));

  it.each(domains.map((domain) => [domain.id, domain] as const))("%s has a 40–120-word summary", (_id, domain) => {
    const words = countWords(domain.summary);
    expect(words).toBeGreaterThanOrEqual(40);
    expect(words).toBeLessThanOrEqual(120);
  });

  it("lists notable characters without duplicates", () => {
    for (const domain of domains) {
      const characters = domain.notableCharacters ?? [];
      expect(new Set(characters).size, domain.id).toBe(characters.length);
    }
  });

  it("gives rumoured regions unique names and a one-line summary", () => {
    const regions = manifest.rumouredRegions ?? [];
    expect(new Set(regions.map((region) => region.name)).size).toBe(regions.length);
    for (const region of regions) expect(countWords(region.summary), region.name).toBeLessThanOrEqual(40);
  });
});

describe("lore: battleworld (F-24 coverage)", () => {
  const domains = DomainsFileSchema.parse(JSON.parse(domainFiles["../../public/data/battleworld/domains.json"] ?? "")).domains;
  const manifest = WorldManifestSchema.parse(JSON.parse(manifests["../../public/data/battleworld/world.json"] ?? ""));

  it("gives every domain an origin universe and at least one notable character", () => {
    for (const domain of domains) {
      expect(domain.sourceUniverse, domain.id).toBeTruthy();
      expect(domain.notableCharacters?.length ?? 0, domain.id).toBeGreaterThan(0);
      expect(domain.loreStatus, domain.id).toBe("unverified");
    }
  });

  it("lists the six rumoured regions", () => {
    expect(manifest.rumouredRegions?.map((region) => region.name)).toEqual([
      "Breakland",
      "Subterranea",
      "Metropolitia",
      "Salvation",
      "Bug World",
      "Old Town",
    ]);
  });
});
