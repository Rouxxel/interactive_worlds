import { geoArea } from "d3-geo";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPlanet, PlanetLoadError } from "./loadPlanet";
import type { PlanetLoadErrorKind } from "./loadPlanet";
import type { DomainsFile, PlanetFeatureCollection } from "./schema";

const DOMAINS_URL = "/data/battleworld/domains.json";
const MAP_URL = "/data/battleworld/map.geojson";

function square(lon: number, lat: number, size: number): [number, number][][] {
  // Counter-clockwise, as RFC 7946 (and geojson.io) writes exterior rings.
  return [
    [
      [lon, lat],
      [lon + size, lat],
      [lon + size, lat + size],
      [lon, lat + size],
      [lon, lat],
    ],
  ];
}

function validDomains(): DomainsFile {
  return {
    planet: "battleworld",
    version: 1,
    domains: [
      {
        id: "doomstadt",
        legendNumber: 19,
        name: "Doomstadt",
        kind: "region",
        ruler: "God Emperor Doom",
        summary: "Fixture summary.",
        tags: ["Capital"],
        color: "#3a5f8c",
        center: { lat: 5, lon: 5 },
        loreStatus: "unverified",
      },
      {
        id: "spider-island",
        legendNumber: 7,
        name: "Spider-Island",
        kind: "region",
        summary: "Fixture summary.",
        tags: [],
        color: "#8c3a5f",
        center: { lat: 21, lon: 21 },
        tiny: true,
        loreStatus: "unverified",
      },
      {
        id: "the-shield",
        legendNumber: 41,
        name: "The Shield",
        kind: "wall",
        summary: "Fixture summary.",
        tags: ["Wall"],
        color: "#c0c0c0",
        center: { lat: -10, lon: 0 },
        notableLocations: ["The Wall"],
        loreStatus: "verified",
      },
    ],
  };
}

function validMap(): PlanetFeatureCollection {
  return {
    type: "FeatureCollection",
    features: [
      { type: "Feature", id: "doomstadt", properties: { kind: "region" }, geometry: { type: "Polygon", coordinates: square(0, 0, 10) } },
      {
        type: "Feature",
        id: "spider-island",
        properties: { kind: "region" },
        geometry: { type: "MultiPolygon", coordinates: [square(20, 20, 2), square(23, 20, 1)] },
      },
      {
        type: "Feature",
        id: "the-shield",
        properties: { kind: "wall" },
        geometry: {
          type: "LineString",
          coordinates: [
            [-20, -10],
            [20, -10],
          ],
        },
      },
      { type: "Feature", id: "unclaimed-1", properties: { kind: "unclaimed" }, geometry: { type: "Polygon", coordinates: square(-40, 0, 5) } },
    ],
  };
}

type Responder = () => Response | Promise<Response>;

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

function stubFetch(overrides: Partial<Record<string, Responder>> = {}) {
  const routes: Record<string, Responder> = {
    [DOMAINS_URL]: () => jsonResponse(validDomains()),
    [MAP_URL]: () => jsonResponse(validMap()),
    ...overrides,
  };
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const route = routes[String(input)];
    return route ? route() : new Response("Not Found", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function expectLoadError(kind: PlanetLoadErrorKind): Promise<PlanetLoadError> {
  const error: unknown = await loadPlanet("battleworld").then(
    () => expect.fail("loadPlanet resolved"),
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PlanetLoadError);
  expect((error as PlanetLoadError).kind).toBe(kind);
  return error as PlanetLoadError;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("loadPlanet", () => {
  it("loads a valid pack, indexes every domain and rewinds the geometry", async () => {
    const fetchMock = stubFetch();

    const planet = await loadPlanet("battleworld");

    expect(fetchMock).toHaveBeenCalledWith(DOMAINS_URL);
    expect(fetchMock).toHaveBeenCalledWith(MAP_URL);
    expect(planet.domains).toHaveLength(3);
    expect([...planet.byId.keys()].sort()).toEqual(["doomstadt", "spider-island", "the-shield"]);
    for (const domain of planet.domains) {
      expect(planet.byId.get(domain.id)).toBe(domain);
    }
    expect(planet.features.features.map((f) => f.id)).toEqual(["doomstadt", "spider-island", "the-shield", "unclaimed-1"]);
    for (const feature of planet.features.features) {
      expect(geoArea(feature.geometry)).toBeLessThan(2 * Math.PI);
    }
  });

  it("rejects with kind 'network' when the request fails", async () => {
    stubFetch({
      [MAP_URL]: () => {
        throw new TypeError("Failed to fetch");
      },
    });
    await expectLoadError("network");
  });

  it("rejects with kind 'network' on a non-2xx response", async () => {
    stubFetch({ [DOMAINS_URL]: () => new Response("Server Error", { status: 500 }) });
    const error = await expectLoadError("network");
    expect(error.message).toContain("500");
  });

  it("rejects with kind 'parse' when a file is not JSON", async () => {
    stubFetch({ [MAP_URL]: () => new Response("{ not json", { status: 200 }) });
    await expectLoadError("parse");
  });

  it("rejects with kind 'schema' when a file breaks the contract", async () => {
    const domains = validDomains();
    stubFetch({ [DOMAINS_URL]: () => jsonResponse({ ...domains, domains: [{ ...domains.domains[0], color: "red" }] }) });
    await expectLoadError("schema");
  });

  it("rejects a domain id that is not a kebab-case slug", async () => {
    const domains = validDomains();
    stubFetch({ [DOMAINS_URL]: () => jsonResponse({ ...domains, domains: [{ ...domains.domains[0], id: "Doom Stadt" }] }) });
    const error = await expectLoadError("schema");
    expect(error.message).toContain("domains.json");
  });

  it("rejects a feature id that is not a kebab-case slug", async () => {
    const map = validMap();
    stubFetch({ [MAP_URL]: () => jsonResponse({ ...map, features: [{ ...map.features[0], id: "doomstadt_" }] }) });
    await expectLoadError("schema");
  });

  it("rejects duplicate domain ids", async () => {
    const domains = validDomains();
    stubFetch({ [DOMAINS_URL]: () => jsonResponse({ ...domains, domains: [domains.domains[0], domains.domains[0]] }) });
    await expectLoadError("schema");
  });

  it("rejects a feature whose geometry does not fit its kind", async () => {
    const map = validMap();
    const wallAsPolygon = { ...map.features[2], geometry: map.features[0].geometry };
    stubFetch({ [MAP_URL]: () => jsonResponse({ ...map, features: [wallAsPolygon] }) });
    await expectLoadError("schema");
  });
});
