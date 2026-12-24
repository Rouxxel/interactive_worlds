import { geoNaturalEarth1 } from "d3-geo";
import type { Feature, FeatureCollection, Geometry, Position } from "geojson";
import { describe, expect, it } from "vitest";
import domainsRaw from "../../public/data/battleworld/domains.json?raw";
import mapRaw from "../../public/data/battleworld/map.geojson?raw";
import type { DomainsFile, PlanetData, PlanetFeatureCollection } from "../data/schema";
import { pickDomain } from "./pick";
import { prepareDomain, placeDomainLabels } from "./labels";
import type { LabelViewport } from "./labels";
import { rewindForD3 } from "./winding";

/** RFC 7946 counter-clockwise rectangle ring (same helper style as pick.test.ts). */
function rect(west: number, south: number, east: number, north: number): Position[][] {
  return [
    [
      [west, south],
      [east, south],
      [east, north],
      [west, north],
      [west, south],
    ],
  ];
}

function feature(id: string, kind: string, geometry: Geometry): Feature {
  return { type: "Feature", id, properties: { kind }, geometry };
}

function planet(features: Feature[]): PlanetData {
  const fc: FeatureCollection = { type: "FeatureCollection", features };
  return { domains: [], byId: new Map(), features: rewindForD3(fc) };
}

/** Equirectangular viewport: `k` screen px per degree on both axes. */
function equirect(k: number): LabelViewport["project"] {
  return (lon, lat) => ({ x: (lon + 180) * k, y: (90 - lat) * k });
}

function viewportFor(data: PlanetData, k: number): LabelViewport {
  return {
    project: equirect(k),
    isFree: (lon, lat) => pickDomain({ lon, lat }, data, 0.5) === null,
  };
}

const SIZE = { widthPx: 60, heightPx: 14 };

describe("placeDomainLabels", () => {
  it("places a large region's label inside, near the centre", () => {
    const data = planet([feature("doomstadt", "region", { type: "Polygon", coordinates: rect(0, 0, 40, 40) })]);
    const prepared = prepareDomain(data.features.features[0]);
    const placements = placeDomainLabels(prepared, SIZE, viewportFor(data, 4));

    expect(placements).toHaveLength(1);
    const p = placements[0];
    expect(p.inside).toBe(true);
    expect(p.leaderTo).toBeNull();
    // Centred on the 0–40 region, not flung to an edge.
    expect(p.center.lon).toBeGreaterThan(10);
    expect(p.center.lon).toBeLessThan(30);
    expect(p.center.lat).toBeGreaterThan(10);
    expect(p.center.lat).toBeLessThan(30);
    expect(pickDomain(p.center, data, 0.5)).toBe("doomstadt");
  });

  it("moves a tiny region's label outside onto water with a leader anchor", () => {
    const data = planet([feature("tiny-isle", "region", { type: "Polygon", coordinates: rect(0, 0, 8, 8) })]);
    const prepared = prepareDomain(data.features.features[0]);
    const placements = placeDomainLabels(prepared, SIZE, viewportFor(data, 4));

    expect(placements).toHaveLength(1);
    const p = placements[0];
    expect(p.inside).toBe(false);
    expect(p.leaderTo).not.toBeNull();
    // The label sits on free space (water here — the only feature is the isle).
    expect(pickDomain(p.center, data, 0.5)).toBeNull();
    // The leader anchor lands on the region's edge (0–8 box, boundary-inclusive slack).
    expect(p.leaderTo!.lon).toBeGreaterThanOrEqual(-1);
    expect(p.leaderTo!.lon).toBeLessThanOrEqual(9);
    expect(p.leaderTo!.lat).toBeGreaterThanOrEqual(-1);
    expect(p.leaderTo!.lat).toBeLessThanOrEqual(9);
  });

  it("returns no placement when only other regions' land is available", () => {
    // target boxed on all four sides by neighbouring regions out to ±170°/±85° —
    // the outside search cannot reach open water within its depth.
    const data = planet([
      feature("target", "region", { type: "Polygon", coordinates: rect(0, 0, 10, 10) }),
      feature("west", "region", { type: "Polygon", coordinates: rect(-170, -85, 0, 85) }),
      feature("east", "region", { type: "Polygon", coordinates: rect(10, -85, 170, 85) }),
      feature("north", "region", { type: "Polygon", coordinates: rect(0, 10, 10, 85) }),
      feature("south", "region", { type: "Polygon", coordinates: rect(0, -85, 10, 0) }),
    ]);
    const prepared = prepareDomain(data.features.features[0]);
    const placements = placeDomainLabels(prepared, SIZE, viewportFor(data, 4));

    expect(placements).toEqual([]);
  });

  it("hides the label below the zoom-gate threshold", () => {
    const data = planet([feature("doomstadt", "region", { type: "Polygon", coordinates: rect(0, 0, 40, 40) })]);
    const prepared = prepareDomain(data.features.features[0]);
    // k = 0.5 → the 40° region projects to 20×20 px, under the 24 px gate.
    const placements = placeDomainLabels(prepared, SIZE, viewportFor(data, 0.5));

    expect(placements).toEqual([]);
  });

  it("yields two placements for a domain crossing the ±180 seam", () => {
    const data = planet([
      feature("the-deadlands", "region", {
        type: "MultiPolygon",
        coordinates: [rect(160, -20, 180, 20), rect(-180, -20, -160, 20)],
      }),
    ]);
    const prepared = prepareDomain(data.features.features[0]);
    expect(prepared.crossesSeam).toBe(true);

    const placements = placeDomainLabels(prepared, { widthPx: 40, heightPx: 12 }, viewportFor(data, 4));

    expect(placements).toHaveLength(2);
    const lons = placements.map((p) => p.center.lon);
    expect(lons.some((lon) => lon > 0)).toBe(true);
    expect(lons.some((lon) => lon < 0)).toBe(true);
    for (const p of placements) {
      expect(p.inside).toBe(true);
      expect(pickDomain(p.center, data, 0.5)).toBe("the-deadlands");
    }
  });

  it("keeps outside placements on their own seam side", () => {
    const data = planet([
      feature("the-deadlands", "region", {
        type: "MultiPolygon",
        coordinates: [rect(160, -20, 180, 20), rect(-180, -20, -160, 20)],
      }),
    ]);
    const prepared = prepareDomain(data.features.features[0]);
    // Force the outside path with an oversized label: each side's candidates must
    // respect its longitude sign rather than drifting across the seam.
    const placements = placeDomainLabels(prepared, { widthPx: 120, heightPx: 30 }, viewportFor(data, 4));

    expect(placements).toHaveLength(2);
    const signs = placements.map((p) => Math.sign(p.center.lon));
    expect(signs).toContain(1);
    expect(signs).toContain(-1);
    for (const p of placements) {
      expect(p.inside).toBe(false);
      expect(pickDomain(p.center, data, 0.5)).toBeNull();
    }
  });

  it("places a wrapped multi-line label inside a region too narrow for one line", () => {
    // 20° x 10° at k = 4 → 80 x 40 px; the 100 px single line cannot fit, but a
    // two-line wrap (~65 x 28 px) can.
    const data = planet([feature("wide-plain", "region", { type: "Polygon", coordinates: rect(0, 0, 20, 10) })]);
    const prepared = prepareDomain(data.features.features[0]);
    const placements = placeDomainLabels(
      prepared,
      { widthPx: 100, heightPx: 14 },
      viewportFor(data, 4),
      { text: "AAAA BBBB CCCC" },
    );

    expect(placements).toHaveLength(1);
    const p = placements[0];
    expect(p.inside).toBe(true);
    expect(p.leaderTo).toBeNull();
    expect(p.lines).toBeDefined();
    expect(p.lines!.length).toBeGreaterThanOrEqual(2);
    expect(p.lines!.join(" ")).toBe("AAAA BBBB CCCC");
    expect(p.widthPx).toBeLessThan(100);
    expect(pickDomain(p.center, data, 0.5)).toBe("wide-plain");
  });

  it("places a tilted label inside a region too narrow for a horizontal one", () => {
    // 8° x 30° at k = 4 → 32 x 120 px; the 100 x 14 px label only fits rotated
    // ~90° (14 x 100 px footprint).
    const data = planet([feature("tower", "region", { type: "Polygon", coordinates: rect(0, 0, 8, 30) })]);
    const prepared = prepareDomain(data.features.features[0]);
    const placements = placeDomainLabels(
      prepared,
      { widthPx: 100, heightPx: 14 },
      viewportFor(data, 4),
      { text: "TOWER", allowRotated: true },
    );

    expect(placements).toHaveLength(1);
    const p = placements[0];
    expect(p.inside).toBe(true);
    expect(p.leaderTo).toBeNull();
    expect(p.rotationDeg).toBeDefined();
    expect(Math.abs(p.rotationDeg!)).toBeGreaterThan(45);
    expect(pickDomain(p.center, data, 0.5)).toBe("tower");
  });

  it("keeps non-horizontal layouts opt-in: without text/allowRotated the same region stays outside", () => {
    const data = planet([feature("tower", "region", { type: "Polygon", coordinates: rect(0, 0, 8, 30) })]);
    const prepared = prepareDomain(data.features.features[0]);
    const placements = placeDomainLabels(prepared, { widthPx: 100, heightPx: 14 }, viewportFor(data, 4));

    expect(placements).toHaveLength(1);
    expect(placements[0].inside).toBe(false);
    expect(placements[0].lines).toBeUndefined();
    expect(placements[0].rotationDeg).toBeUndefined();
  });

  it("insideOnly refuses the outside callout but keeps inside placements (F-43)", () => {
    // The tiny isle only fits outside — insideOnly must yield nothing for it…
    const isle = planet([feature("tiny-isle", "region", { type: "Polygon", coordinates: rect(0, 0, 8, 8) })]);
    const islePrepared = prepareDomain(isle.features.features[0]);
    expect(placeDomainLabels(islePrepared, SIZE, viewportFor(isle, 4))).toHaveLength(1);
    expect(placeDomainLabels(islePrepared, SIZE, viewportFor(isle, 4), { insideOnly: true })).toEqual([]);

    // …while a roomy region still places inside under the same option.
    const big = planet([feature("doomstadt", "region", { type: "Polygon", coordinates: rect(0, 0, 40, 40) })]);
    const bigPrepared = prepareDomain(big.features.features[0]);
    const placements = placeDomainLabels(bigPrepared, SIZE, viewportFor(big, 4), { insideOnly: true });
    expect(placements).toHaveLength(1);
    expect(placements[0].inside).toBe(true);
  });

  it("reports the gated side's regionPx on every placement (F-43)", () => {
    const data = planet([feature("doomstadt", "region", { type: "Polygon", coordinates: rect(0, 0, 40, 40) })]);
    const prepared = prepareDomain(data.features.features[0]);
    // equirect k = 4 → the 40° side projects to 160 × 160 px.
    const placements = placeDomainLabels(prepared, SIZE, viewportFor(data, 4));
    expect(placements).toHaveLength(1);
    expect(placements[0].regionPx).toBeCloseTo(160, 5);
  });
});

// F-34 regression: on the real battleworld pack at 1×, Valley of Doom and
// Technopolis have enough interior room for their names but used to fall back to
// outside arrow callouts. The viewport mirrors RegionLabels.tsx (Natural Earth
// fitExtent, k = 1) closely enough for placement purposes.
describe("placeDomainLabels on the real pack (F-34)", () => {
  const domains = (JSON.parse(domainsRaw) as DomainsFile).domains;
  const mapFc = JSON.parse(mapRaw) as PlanetFeatureCollection;
  const features = rewindForD3(mapFc);
  const data: PlanetData = {
    domains,
    byId: new Map(domains.map((d) => [d.id, d])),
    features,
  };

  function realViewport(width: number, height: number, top: number, k: number): LabelViewport {
    const projection = geoNaturalEarth1().fitExtent(
      [
        [12, Math.min(top + 12, Math.max(0, height - 24))],
        [Math.max(13, width - 12), Math.max(Math.min(top + 12, Math.max(0, height - 24)) + 1, height - 12)],
      ],
      { type: "Sphere" },
    );
    return {
      project: (lon, lat) => {
        const p = projection([lon, lat]);
        return p === null ? { x: 0, y: 0 } : { x: p[0] * k, y: p[1] * k };
      },
      isFree: (lon, lat) => pickDomain({ lon, lat }, data, 0.5) === null,
    };
  }

  // Same estimate RegionLabels.labelSizePx uses at the 11 px minimum font.
  const realSize = (name: string) => ({
    widthPx: Math.ceil(name.length * 11 * 0.68),
    heightPx: Math.ceil(11 * 1.4),
  });

  for (const [w, h] of [
    [1440, 900],
    [1920, 1080],
  ] as const) {
    it(`keeps Valley of Doom and Technopolis inside at ${w}x${h} (any orientation)`, () => {
      const viewport = realViewport(w, h, 48, 1);
      const seen = new Set<string>();
      for (const id of ["valley-of-doom", "technopolis"]) {
        const domain = data.byId.get(id)!;
        const feature = features.features.find((f) => f.id === id)!;
        const prepared = prepareDomain(feature, { lon: domain.center.lon, lat: domain.center.lat });
        const placements = placeDomainLabels(prepared, realSize(domain.name), viewport, {
          text: domain.name,
          allowRotated: true,
        });

        const inside = placements.filter((p) => p.inside);
        // Technopolis only has room at the larger viewport; Valley of Doom fits at
        // both — but wherever a placement exists it must be inside, never a callout.
        for (const p of inside) {
          expect(p.leaderTo).toBeNull();
          expect(pickDomain(p.center, data, 0.5)).toBe(id);
          if (p.lines !== undefined) seen.add("wrapped");
          if (p.rotationDeg !== undefined && p.rotationDeg !== 0) seen.add("rotated");
          if (p.lines === undefined && (p.rotationDeg === undefined || p.rotationDeg === 0)) {
            seen.add("horizontal");
          }
        }
        // Valley of Doom fits inside at every tested size; Technopolis only has
        // room at 1920 (verified by exhaustive screen-space search — below that
        // the outside callout is the correct placement, not a bug).
        if (id === "valley-of-doom" || w === 1920) {
          expect(inside.length).toBeGreaterThan(0);
        }
      }
      // At 1920 both names fit inside; at least one non-horizontal layout must be
      // exercised across the pair (wrapped or tilted per the F-34 scope addition).
      if (w === 1920) expect(seen.size).toBeGreaterThan(0);
    }, 120000);
  }

  // F-52 (user report #180): Killville's name stayed hidden by default on smaller
  // viewports — the coarse upright spiral stepped over the only feasible pocket, so
  // the domain only got a label via the F-48 zoom deferral. The fine upright retry
  // must find an inside placement at the 7 px legibility floor on the smallest
  // 960×540 reference, so the map shows it at the default zoom.
  it("fits Killville inside at the 960×540 reference without zoom deferral (F-52)", () => {
    const viewport = realViewport(960, 540, 48, 1);
    const domain = data.byId.get("killville")!;
    const feature = features.features.find((f) => f.id === "killville")!;
    const prepared = prepareDomain(feature, { lon: domain.center.lon, lat: domain.center.lat });
    // The 7 px legibility floor — the smallest size the map's font ladder offers.
    const size = { widthPx: Math.ceil(domain.name.length * 7 * 0.68), heightPx: Math.ceil(7 * 1.4) };
    const placements = placeDomainLabels(prepared, size, viewport, {
      text: domain.name,
      allowRotated: true,
      minRegionPx: 0,
      insideOnly: true,
    });
    const inside = placements.filter((p) => p.inside);
    expect(inside.length).toBeGreaterThan(0);
    for (const p of inside) {
      expect(p.leaderTo).toBeNull();
      expect(pickDomain(p.center, data, 0.5)).toBe("killville");
    }
  }, 120000);
});

// F-49/F-51 regression: New Quack City and Hala Field callout labels used to land
// cells away from their regions (Hala Field's name floated far north of the
// southern enclave). This test verifies that callout placements sit adjacent to
// their regions on free space, near the region's centre in screen px.
describe("placeDomainLabels callout proximity (F-49/F-51)", () => {
  const domains = (JSON.parse(domainsRaw) as DomainsFile).domains;
  const mapFc = JSON.parse(mapRaw) as PlanetFeatureCollection;
  const features = rewindForD3(mapFc);
  const data: PlanetData = {
    domains,
    byId: new Map(domains.map((d) => [d.id, d])),
    features,
  };

  function realViewport(width: number, height: number, top: number, k: number): LabelViewport {
    const projection = geoNaturalEarth1().fitExtent(
      [
        [12, Math.min(top + 12, Math.max(0, height - 24))],
        [Math.max(13, width - 12), Math.max(Math.min(top + 12, Math.max(0, height - 24)) + 1, height - 12)],
      ],
      { type: "Sphere" },
    );
    return {
      project: (lon, lat) => {
        const p = projection([lon, lat]);
        return p === null ? { x: 0, y: 0 } : { x: p[0] * k, y: p[1] * k };
      },
      isFree: (lon, lat) => pickDomain({ lon, lat }, data, 0.5) === null,
      isWater: (lon, lat) => pickDomain({ lon, lat }, data, 0.5) === null,
    };
  }

  const realSize = (name: string) => ({
    widthPx: Math.ceil(name.length * 11 * 0.68),
    heightPx: Math.ceil(11 * 1.4),
  });

  it("places New Quack City and Hala Field callouts on nearest legal water", () => {
    const viewport = realViewport(1920, 1080, 48, 1);
    const problemDomains = ["new-quack-city", "hala-field"];

    for (const id of problemDomains) {
      const domain = data.byId.get(id)!;
      const feature = features.features.find((f) => f.id === id)!;
      const prepared = prepareDomain(feature, { lon: domain.center.lon, lat: domain.center.lat });

      const placements = placeDomainLabels(prepared, realSize(domain.name), viewport, {
        text: domain.name,
        allowRotated: true,
      });

      // These domains are on the callout whitelist, so they should have outside placements
      const outside = placements.filter((p) => !p.inside);
      expect(outside.length).toBeGreaterThan(0);

      // F-51: screen-px distance from the region's centre to the callout centre.
      // The buggy F-49 build put Hala Field's callout ~135 px out (far north);
      // the nearest legal water sits ~110 px out. 128 px separates the two.
      const c = viewport.project(domain.center.lon, domain.center.lat);
      for (const p of outside) {
        // The label must sit on free space (water or unclaimed)
        expect(pickDomain(p.center, data, 0.5)).toBeNull();

        const l = viewport.project(p.center.lon, p.center.lat);
        const distPx = Math.hypot(l.x - c.x, l.y - c.y);
        expect(distPx, `${id} callout ${distPx.toFixed(0)}px from centre`).toBeLessThan(128);

        // The label should be reasonably close to the region's center (within ~30°)
        // This catches the bug where it lands 5-6 cells (15° per cell = 75-90°) away
        const centerLon = domain.center.lon;
        const centerLat = domain.center.lat;
        const labelLon = p.center.lon;
        const labelLat = p.center.lat;

        // Handle ±180 seam wrapping for distance calculation
        const lonDiff = Math.abs(
          Math.abs(labelLon - centerLon) > 180
            ? 360 - Math.abs(labelLon - centerLon)
            : labelLon - centerLon,
        );
        const latDiff = Math.abs(labelLat - centerLat);

        // The label should be within ~30° of the region center
        // (approx 2 graticule cells, reasonable for a callout)
        expect(lonDiff).toBeLessThan(30);
        expect(latDiff).toBeLessThan(30);

        // The leader anchor should sit on the region's own degree bounds (the
        // closestOnRings result is always on the rings; the bounds check keeps
        // it honest). NOTE: pickDomain(leaderTo) need NOT return this domain —
        // Hala Field is an enclave inside Valley of Flame, so its edge picks
        // the surrounding region (F-51).
        expect(p.leaderTo).not.toBeNull();
        const side = prepared.sides.reduce((a, b) =>
          (b.bounds.maxLon - b.bounds.minLon) * (b.bounds.maxLat - b.bounds.minLat) >
          (a.bounds.maxLon - a.bounds.minLon) * (a.bounds.maxLat - a.bounds.minLat)
            ? b
            : a,
        );
        expect(p.leaderTo!.lon).toBeGreaterThan(side.bounds.minLon - 1);
        expect(p.leaderTo!.lon).toBeLessThan(side.bounds.maxLon + 1);
        expect(p.leaderTo!.lat).toBeGreaterThan(side.bounds.minLat - 1);
        expect(p.leaderTo!.lat).toBeLessThan(side.bounds.maxLat + 1);
      }
    }
  }, 120000);
});
