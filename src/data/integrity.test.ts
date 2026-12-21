// Integrity of every registered world pack (public/data/<slug>/) against the ARCHITECTURE.md
// §3 "Geometry invariants" (§5.6: no hard-coded slugs or counts). Files are read as raw text
// (Vite `?raw` globs) so this stays inside the app tsconfig without Node types. The checks
// live in ./worldIntegrity, which src/worlds/registry.test.ts also runs on the fixture world.
import { describe, expect, it } from "vitest";
import fixtureDomainsRaw from "../../tests/fixtures/worlds/sample/domains.json?raw";
import fixtureMapRaw from "../../tests/fixtures/worlds/sample/map.geojson?raw";
import fixtureManifestRaw from "../../tests/fixtures/worlds/sample/world.json?raw";
import { WORLDS } from "../worlds/registry";
import type { SubmapFile, SubmapGeo } from "./schema";
import {
  describeWorldIntegrity,
  describeWorldSubmaps,
  parseSubmapPack,
  parseThemeColours,
  parseWorldPack,
  planarArea,
  submapFilesByFolder,
  submapFlagViolations,
  submapIdIntegrity,
  submapLayerIntegrity,
  submapNeighbourColourClashes,
  submapOverlapViolations,
  submapSummaryViolations,
  submapThemeColourViolations,
  submapTinyViolations,
  themeColours,
  type SubmapPack,
} from "./worldIntegrity";

// Vite requires the glob options as inline object literals.
const manifests = import.meta.glob<string>("../../public/data/*/world.json", { query: "?raw", import: "default", eager: true });
const domainFiles = import.meta.glob<string>("../../public/data/*/domains.json", { query: "?raw", import: "default", eager: true });
const maps = import.meta.glob<string>("../../public/data/*/map.geojson", { query: "?raw", import: "default", eager: true });
const submapFiles = {
  ...import.meta.glob<string>("../../public/data/*/submaps/*/submap.json", { query: "?raw", import: "default", eager: true }),
  ...import.meta.glob<string>("../../public/data/*/submaps/*/map.geojson", { query: "?raw", import: "default", eager: true }),
};
const fixtureSubmapFiles = {
  ...import.meta.glob<string>("../../tests/fixtures/worlds/sample/submaps/*/submap.json", {
    query: "?raw",
    import: "default",
    eager: true,
  }),
  ...import.meta.glob<string>("../../tests/fixtures/worlds/sample/submaps/*/map.geojson", {
    query: "?raw",
    import: "default",
    eager: true,
  }),
};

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
  const pack = parseWorldPack(slug, { manifest, domains, map });
  describeWorldIntegrity(pack);
  // §6.5: every flagged domain of every world (zero sub-maps is a pass), flag <=> folder.
  describeWorldSubmaps(pack, submapFilesByFolder(`../../public/data/${slug}/submaps/`, submapFiles));
}

// --- The fixture world's sub-map (tests/fixtures/worlds/sample/submaps/glasswater/) ---

const FIXTURE = "sample";
const FIXTURE_SUBMAP = "glasswater";
const FIXTURE_PACK = parseWorldPack(FIXTURE, {
  manifest: fixtureManifestRaw,
  domains: fixtureDomainsRaw,
  map: fixtureMapRaw,
});
const FIXTURE_SUBMAP_FILES = submapFilesByFolder(`../../tests/fixtures/worlds/${FIXTURE}/submaps/`, fixtureSubmapFiles);

describeWorldSubmaps(FIXTURE_PACK, FIXTURE_SUBMAP_FILES);

describe("fixture sub-map: covers the cases it exists for", () => {
  it("is flagged, has two layers, a tiny district and a cross-layer overlap", () => {
    expect(FIXTURE_PACK.domains.filter((d) => d.submap === true).map((d) => d.id)).toEqual([FIXTURE_SUBMAP]);
    const sp = fixtureSubmap();
    expect(sp.file.layers.map((l) => l.id)).toEqual(["shore", "sunken"]);
    expect(sp.file.districts.filter((d) => d.tiny === true).map((d) => d.id)).toEqual(["weir-islet"]);
    // drowned-archive (sunken) lies under both shore halves: allowed across layers.
    expect(submapOverlapViolations(sp)).toEqual([]);
  });
});

function fixtureSubmap(edit?: { file?: (f: SubmapFile) => void; geo?: (g: SubmapGeo) => void }): SubmapPack {
  const files = FIXTURE_SUBMAP_FILES.get(FIXTURE_SUBMAP);
  if (files?.submap === undefined || files.map === undefined) throw new Error("fixture sub-map files are missing");
  const file = JSON.parse(files.submap) as SubmapFile;
  const geo = JSON.parse(files.map) as SubmapGeo;
  edit?.file?.(file);
  edit?.geo?.(geo);
  return parseSubmapPack(FIXTURE, FIXTURE_SUBMAP, { submap: JSON.stringify(file), map: JSON.stringify(geo) });
}

function square(x: number, y: number, size: number): SubmapGeo["features"][number]["geometry"] {
  return { type: "Polygon", coordinates: [[[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]] };
}

describe("fixture sub-map: breaking one rule fails the integrity checks", () => {
  const theme = themeColours("battleworld");

  it("ids: a duplicated district id and a district without a feature", () => {
    expect(submapIdIntegrity(fixtureSubmap({ file: (f) => (f.districts[1].id = "stilt-market") }))).toEqual([
      "duplicate district id stilt-market",
      "feature reed-channels has no district",
    ]);
    expect(submapIdIntegrity(fixtureSubmap({ geo: (g) => g.features.splice(3, 1) }))).toEqual([
      "district drowned-archive has no feature",
    ]);
  });

  it("ids: submap.json names another domain", () => {
    expect(submapIdIntegrity(fixtureSubmap({ file: (f) => (f.domainId = "ember-reach") }))).toEqual([
      'submap.json domainId "ember-reach" is not "glasswater"',
    ]);
  });

  it("layers: a district and an outline on an unknown layer, repeated layer ids", () => {
    expect(submapLayerIntegrity(fixtureSubmap({ file: (f) => (f.districts[3].layer = "attic") }))).toEqual([
      "district drowned-archive names unknown layer attic",
      "district feature drowned-archive is on layer sunken, its district on attic",
    ]);
    expect(
      submapLayerIntegrity(
        fixtureSubmap({
          geo: (g) => {
            g.features[4].id = "outline-attic";
            g.features[4].properties.layer = "attic";
          },
        }),
      ),
    ).toEqual(["outline feature outline-attic names unknown layer attic"]);
    expect(submapLayerIntegrity(fixtureSubmap({ file: (f) => (f.layers[1].id = "shore") }))).toContain("duplicate layer id shore");
  });

  it("overlaps: a district moved on top of another of its layer", () => {
    expect(submapOverlapViolations(fixtureSubmap({ geo: (g) => (g.features[1].geometry = square(400, 400, 200)) }))).toEqual([
      "stilt-market / reed-channels",
    ]);
  });

  it("colours: the tiny islet takes the colour of the district it borders", () => {
    expect(submapNeighbourColourClashes(fixtureSubmap({ file: (f) => (f.districts[2].color = f.districts[1].color) }))).toEqual([
      "reed-channels / weir-islet (#7f9119)",
    ]);
  });

  it("colours: the same colour on different layers or on non-neighbours is allowed", () => {
    expect(submapNeighbourColourClashes(fixtureSubmap({ file: (f) => (f.districts[3].color = f.districts[0].color) }))).toEqual([]);
    expect(submapNeighbourColourClashes(fixtureSubmap({ file: (f) => (f.districts[2].color = f.districts[0].color) }))).toEqual([]);
  });

  it("colours: a non-palette colour and a red-band colour", () => {
    expect(theme).toBeDefined();
    if (!theme) return;
    expect(submapThemeColourViolations(fixtureSubmap({ file: (f) => (f.districts[0].color = "#123456") }), theme)).toEqual([
      "stilt-market colour #123456 is not a palette token",
    ]);
    expect(submapThemeColourViolations(fixtureSubmap({ file: (f) => (f.districts[0].color = "#e10600") }), theme)).toEqual([
      "stilt-market colour #e10600 is not a palette token",
      "stilt-market colour #e10600 is in the red band",
    ]);
  });

  it("flag: submap: true without a folder, and a folder without the flag", () => {
    const domains = FIXTURE_PACK.domains;
    expect(submapFlagViolations(domains, [])).toEqual(["glasswater has submap: true but no submaps/glasswater/"]);
    expect(submapFlagViolations(domains, ["glasswater", "ember-reach"])).toEqual([
      "submaps/ember-reach/ exists but ember-reach has no submap: true",
    ]);
    expect(submapFlagViolations(domains, ["glasswater", "nowhere"])).toEqual(["submaps/nowhere/ is not a domain"]);
  });

  it("tiny: a large district marked tiny", () => {
    expect(submapTinyViolations(fixtureSubmap({ file: (f) => (f.districts[0].tiny = true) }))).toEqual([
      "stilt-market is tiny but covers 49.88 % of layer shore",
    ]);
  });

  it("summaries: a district summary under 40 words", () => {
    expect(submapSummaryViolations(fixtureSubmap({ file: (f) => (f.districts[0].summary = "Too short.") }))).toEqual([
      "stilt-market summary has 2 words",
    ]);
  });

  it("schema: coordinates outside the planar 0–1000 box are rejected", () => {
    expect(() => fixtureSubmap({ geo: (g) => (g.features[0].geometry = square(900, 900, 200)) })).toThrow(/SubmapGeoSchema/);
  });

  it("planar area: shoelace area regardless of winding, minus holes", () => {
    const sp = fixtureSubmap();
    expect(planarArea(sp.features[0])).toBe(400 * 800);
    const holed = fixtureSubmap({
      geo: (g) => {
        g.features[0].geometry = {
          type: "Polygon",
          coordinates: [
            [[100, 100], [100, 900], [500, 900], [500, 100], [100, 100]],
            [[200, 200], [300, 200], [300, 300], [200, 300], [200, 200]],
          ],
        };
      },
    });
    expect(planarArea(holed.features[0])).toBe(400 * 800 - 100 * 100);
  });
});
