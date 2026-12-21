// The fixture world (tests/fixtures/worlds/sample/) proves that a second world works with no
// code changes (ARCHITECTURE.md §5.6): it is injected through this test-only registry override,
// loads through the real `loadWorld`, and passes the same integrity suite as every real world.
// Production never lists it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fixtureDomainsRaw from "../../tests/fixtures/worlds/sample/domains.json?raw";
import fixtureMapRaw from "../../tests/fixtures/worlds/sample/map.geojson?raw";
import fixtureManifestRaw from "../../tests/fixtures/worlds/sample/world.json?raw";
import { loadWorld, PlanetLoadError } from "../data/loadPlanet";
import type { DomainsFile, PlanetFeatureCollection, WorldManifest } from "../data/schema";
import {
  centerViolations,
  describeWorldIntegrity,
  legendViolations,
  neighbourColourClashes,
  overlapViolations,
  pairingViolations,
  parseWorldPack,
  tinyIds,
  tinyViolations,
  type WorldPackFiles,
} from "../data/worldIntegrity";
import type { WorldSlug } from "./registry";

const FIXTURE = "sample";

// Test-only registry override: the real registry plus the fixture world.
vi.mock("./registry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./registry")>();
  const worlds: readonly string[] = [...actual.WORLDS, "sample"];
  return { ...actual, WORLDS: worlds, isWorldSlug: (slug: string) => worlds.includes(slug) };
});

const FIXTURE_FILES: WorldPackFiles = { manifest: fixtureManifestRaw, domains: fixtureDomainsRaw, map: fixtureMapRaw };

/** A copy of the fixture with one file edited, to show that the checks catch a broken rule. */
function brokenFixture(edit: {
  manifest?: (m: WorldManifest) => void;
  domains?: (d: DomainsFile) => void;
  map?: (f: PlanetFeatureCollection) => void;
}): WorldPackFiles {
  const manifest = JSON.parse(FIXTURE_FILES.manifest) as WorldManifest;
  const domains = JSON.parse(FIXTURE_FILES.domains) as DomainsFile;
  const map = JSON.parse(FIXTURE_FILES.map) as PlanetFeatureCollection;
  edit.manifest?.(manifest);
  edit.domains?.(domains);
  edit.map?.(map);
  return { manifest: JSON.stringify(manifest), domains: JSON.stringify(domains), map: JSON.stringify(map) };
}

/** Serves a world pack at /data/sample/ to `loadWorld`'s fetch calls. */
function serve(files: WorldPackFiles) {
  const byUrl: Record<string, string> = {
    [`/data/${FIXTURE}/world.json`]: files.manifest,
    [`/data/${FIXTURE}/domains.json`]: files.domains,
    [`/data/${FIXTURE}/map.geojson`]: files.map,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const body = byUrl[url];
      return body === undefined ? new Response("", { status: 404 }) : new Response(body, { status: 200 });
    }),
  );
}

// Vite requires the glob options as an inline object literal.
const MANIFESTS = import.meta.glob<string>("../../public/data/*/world.json", { query: "?raw", import: "default", eager: true });

describe("world registry (production)", () => {
  it("never lists the fixture world", async () => {
    const actual = await vi.importActual<typeof import("./registry")>("./registry");
    expect(actual.WORLDS as readonly string[]).not.toContain(FIXTURE);
    expect(actual.isWorldSlug(FIXTURE)).toBe(false);
    expect(actual.WORLDS as readonly string[]).toContain(actual.DEFAULT_WORLD);
  });

  it("names every registered world exactly as its world.json name (WORLD_NAMES)", async () => {
    const actual = await vi.importActual<typeof import("./registry")>("./registry");
    expect(Object.keys(actual.WORLD_NAMES).sort()).toEqual([...actual.WORLDS].sort());
    for (const slug of actual.WORLDS) {
      const raw = MANIFESTS[`../../public/data/${slug}/world.json`];
      expect(raw, `public/data/${slug}/world.json`).toBeTypeOf("string");
      const manifest = JSON.parse(raw) as WorldManifest;
      expect(actual.WORLD_NAMES[slug], slug).toBe(manifest.name);
    }
  });
});

describe("fixture world through the registry override", () => {
  beforeEach(() => serve(FIXTURE_FILES));
  afterEach(() => vi.unstubAllGlobals());

  it("loads through loadWorld with no code changes", async () => {
    const world = await loadWorld(FIXTURE as WorldSlug);
    expect(world.manifest.slug).toBe(FIXTURE);
    expect(world.domains).toHaveLength(world.manifest.legendSize);
    expect(world.byId.get("ember-reach")?.name).toBe("Ember Reach");
    expect(world.features.features.map((f) => f.id)).toContain("unclaimed-1");
    const ember = world.features.features.find((f) => f.id === "ember-reach");
    expect(ember?.geometry.type).toBe("MultiPolygon");
  });

  it("covers the edge cases it exists for: a ±180° MultiPolygon, a tiny domain and a wall", () => {
    const pack = parseWorldPack(FIXTURE, FIXTURE_FILES);
    const ember = pack.features.find((f) => f.id === "ember-reach");
    const lons = ember?.geometry.type === "MultiPolygon" ? ember.geometry.coordinates.flat(2).map((p) => p[0]) : [];
    expect(lons).toContain(180);
    expect(lons).toContain(-180);
    expect(tinyIds(pack)).toEqual(["the-lantern-isle"]);
    expect(pack.domains.filter((d) => d.kind === "wall").map((d) => d.id)).toEqual(["the-hollow-wall"]);
  });

  it("is rejected by loadWorld when legendSize no longer matches the domains", async () => {
    serve(brokenFixture({ manifest: (m) => (m.legendSize = 5) }));
    const error: unknown = await loadWorld(FIXTURE as WorldSlug).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PlanetLoadError);
    expect((error as PlanetLoadError).kind).toBe("schema");
  });
});

// The same suite src/data/integrity.test.ts runs for every registered world.
describeWorldIntegrity(parseWorldPack(FIXTURE, FIXTURE_FILES));

describe("fixture world: breaking one rule fails the integrity checks", () => {
  function pack(edit: Parameters<typeof brokenFixture>[0]) {
    return parseWorldPack(FIXTURE, brokenFixture(edit));
  }

  it("legend: legendSize differs from the number of domains", () => {
    expect(legendViolations(pack({ manifest: (m) => (m.legendSize = 5) }))).not.toEqual([]);
  });

  it("neighbours: the tiny isle takes the colour of the land it borders", () => {
    expect(
      neighbourColourClashes(pack({ domains: (d) => (d.domains[2].color = d.domains[1].color) })),
    ).toEqual(["glasswater / the-lantern-isle (#1890b4)"]);
  });

  it("centers: a center moved outside its region", () => {
    expect(centerViolations(pack({ domains: (d) => (d.domains[1].center = { lat: 50, lon: 15 }) }))).toEqual([
      "glasswater center lies outside its geometry",
    ]);
  });

  it("overlaps: the unclaimed land moved on top of a region", () => {
    const moved = pack({
      map: (fc) => {
        fc.features[4].geometry = {
          type: "Polygon",
          coordinates: [[[5, -5], [25, -5], [25, 15], [5, 15], [5, -5]]],
        };
      },
    });
    expect(overlapViolations(moved)).toEqual(["glasswater / unclaimed-1"]);
  });

  it("walls: a wall feature with no wall declared in domains.json", () => {
    const extra = pack({
      map: (fc) => {
        fc.features.push({
          type: "Feature",
          id: "a-second-wall",
          properties: { kind: "wall" },
          geometry: { type: "LineString", coordinates: [[-120, -5], [-120, 5]] },
        });
      },
    });
    expect(pairingViolations(extra)).toEqual(["feature a-second-wall (wall) has no domain"]);
  });

  it("tiny: a large region marked tiny", () => {
    expect(tinyViolations(pack({ domains: (d) => (d.domains[1].tiny = true) }))).not.toEqual([]);
  });
});
