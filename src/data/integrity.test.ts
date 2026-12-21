// Integrity of every registered world pack (public/data/<slug>/) against the ARCHITECTURE.md
// §3 "Geometry invariants" (§5.6: no hard-coded slugs or counts). Files are read as raw text
// (Vite `?raw` globs) so this stays inside the app tsconfig without Node types. The checks
// live in ./worldIntegrity, which src/worlds/registry.test.ts also runs on the fixture world.
import { describe, expect, it } from "vitest";
import { WORLDS } from "../worlds/registry";
import { describeWorldIntegrity, parseWorldPack } from "./worldIntegrity";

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

for (const slug of WORLDS) {
  const manifest = packFile(manifests, slug, "world.json");
  const domains = packFile(domainFiles, slug, "domains.json");
  const map = packFile(maps, slug, "map.geojson");
  if (manifest === undefined || domains === undefined || map === undefined) continue; // reported above
  describeWorldIntegrity(parseWorldPack(slug, { manifest, domains, map }));
}
