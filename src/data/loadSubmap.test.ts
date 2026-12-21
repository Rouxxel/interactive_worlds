// loadSubmap (ARCHITECTURE.md §6.4) against the fixture world's sub-map, served through a
// stubbed fetch: lazy fetch, caching per world and domain, and every rejection rule.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fixtureDomainsRaw from "../../tests/fixtures/worlds/sample/domains.json?raw";
import fixtureManifestRaw from "../../tests/fixtures/worlds/sample/world.json?raw";
import fixtureSubmapMapRaw from "../../tests/fixtures/worlds/sample/submaps/glasswater/map.geojson?raw";
import fixtureSubmapRaw from "../../tests/fixtures/worlds/sample/submaps/glasswater/submap.json?raw";
import { PlanetLoadError } from "./loadPlanet";
import { loadSubmap } from "./loadSubmap";
import { DomainsFileSchema, WorldManifestSchema } from "./schema";
import type { SubmapFile, SubmapGeo, WorldData } from "./schema";

const BASE = "/data/sample/submaps/glasswater/";

/** A fresh WorldData for the fixture world (a new object = a fresh cache). */
function fixtureWorld(): WorldData {
  const manifest = WorldManifestSchema.parse(JSON.parse(fixtureManifestRaw));
  const { domains } = DomainsFileSchema.parse(JSON.parse(fixtureDomainsRaw));
  return {
    manifest,
    domains,
    byId: new Map(domains.map((d) => [d.id, d])),
    features: { type: "FeatureCollection", features: [] },
  };
}

function serve(files: { submap?: string; map?: string }) {
  const byUrl: Record<string, string | undefined> = {
    [`${BASE}submap.json`]: files.submap,
    [`${BASE}map.geojson`]: files.map,
  };
  const fetchMock = vi.fn(async (url: string) => {
    const body = byUrl[url];
    return body === undefined ? new Response("", { status: 404 }) : new Response(body, { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function edited(edit: { file?: (f: SubmapFile) => void; geo?: (g: SubmapGeo) => void }) {
  const file = JSON.parse(fixtureSubmapRaw) as SubmapFile;
  const geo = JSON.parse(fixtureSubmapMapRaw) as SubmapGeo;
  edit.file?.(file);
  edit.geo?.(geo);
  return { submap: JSON.stringify(file), map: JSON.stringify(geo) };
}

async function rejection(world: WorldData, domainId: string): Promise<PlanetLoadError> {
  const error: unknown = await loadSubmap(world, domainId).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PlanetLoadError);
  return error as PlanetLoadError;
}

afterEach(() => vi.unstubAllGlobals());

describe("loadSubmap: the fixture sub-map", () => {
  beforeEach(() => serve({ submap: fixtureSubmapRaw, map: fixtureSubmapMapRaw }));

  it("loads, validates and indexes districts by id, keeping the planar geometry as authored", async () => {
    const data = await loadSubmap(fixtureWorld(), "glasswater");
    expect(data.domainId).toBe("glasswater");
    expect(data.layers.map((l) => l.id)).toEqual(["shore", "sunken"]);
    expect(data.byId.get("weir-islet")?.tiny).toBe(true);
    expect(data.byId.get("drowned-archive")?.layer).toBe("sunken");
    const stilt = data.features.features.find((f) => f.id === "stilt-market");
    expect(stilt?.geometry).toEqual(JSON.parse(fixtureSubmapMapRaw).features[0].geometry);
  });

  it("fetches lazily and once per world and domain", async () => {
    const fetchMock = serve({ submap: fixtureSubmapRaw, map: fixtureSubmapMapRaw });
    const world = fixtureWorld();
    expect(fetchMock).not.toHaveBeenCalled();
    const [a, b] = await Promise.all([loadSubmap(world, "glasswater"), loadSubmap(world, "glasswater")]);
    expect(a).toBe(b);
    expect(await loadSubmap(world, "glasswater")).toBe(a);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await loadSubmap(fixtureWorld(), "glasswater");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});

describe("loadSubmap: rejections", () => {
  it("rejects a domain that is not in the world, or has no submap flag, without fetching", async () => {
    const fetchMock = serve({ submap: fixtureSubmapRaw, map: fixtureSubmapMapRaw });
    expect((await rejection(fixtureWorld(), "nowhere")).kind).toBe("schema");
    expect((await rejection(fixtureWorld(), "ember-reach")).message).toMatch(/no sub-map/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a missing file, and does not cache the failure", async () => {
    serve({ submap: fixtureSubmapRaw });
    const world = fixtureWorld();
    expect((await rejection(world, "glasswater")).kind).toBe("network");
    serve({ submap: fixtureSubmapRaw, map: fixtureSubmapMapRaw });
    expect((await loadSubmap(world, "glasswater")).name).toBe("Glasswater");
  });

  it("rejects a file that fails its schema", async () => {
    serve(edited({ geo: (g) => (g.features[0].geometry.coordinates[0] = [[0, 0], [2000, 0], [0, 5], [0, 0]]) }));
    expect((await rejection(fixtureWorld(), "glasswater")).kind).toBe("schema");
  });

  it("rejects a submap.json for another domain", async () => {
    serve(edited({ file: (f) => (f.domainId = "ember-reach") }));
    expect((await rejection(fixtureWorld(), "glasswater")).message).toMatch(/domainId "ember-reach"/);
  });

  it("rejects district ids that differ from the feature ids, or repeat", async () => {
    serve(edited({ geo: (g) => (g.features[3].id = "drowned-vault") }));
    expect((await rejection(fixtureWorld(), "glasswater")).message).toMatch(/district drowned-archive has no feature/);
    serve(edited({ file: (f) => f.districts.push({ ...f.districts[0] }) }));
    expect((await rejection(fixtureWorld(), "glasswater")).message).toMatch(/duplicate district id stilt-market/);
  });

  it("rejects a district or an outline on an unknown layer, and repeated layer ids", async () => {
    serve(edited({ file: (f) => (f.districts[0].layer = "attic") }));
    expect((await rejection(fixtureWorld(), "glasswater")).message).toMatch(/unknown layer attic/);
    serve(edited({ geo: (g) => (g.features[4].properties.layer = "attic") }));
    expect((await rejection(fixtureWorld(), "glasswater")).message).toMatch(/outline feature outline-shore names unknown layer/);
    serve(edited({ file: (f) => f.layers.push({ id: "shore", name: "AGAIN" }) }));
    expect((await rejection(fixtureWorld(), "glasswater")).message).toMatch(/duplicate layer id shore/);
  });
});
