import type { Feature, FeatureCollection, Geometry, Position } from "geojson";
import { describe, expect, it } from "vitest";
import type { Domain, PlanetData } from "../data/schema";
import { paintFillTexture, textureProjection } from "./fillTexture";
import type { FillPalette, FillTarget } from "./fillTexture";
import { rewindForD3 } from "./winding";

const WIDTH = 720;
const HEIGHT = 360;
const PALETTE: FillPalette = { water: "#water0", unclaimed: "#uncl00", unclaimedHatch: "#hatch0" };

/** RFC 7946 counter-clockwise rectangle ring. */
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

function domain(id: string, kind: "region" | "wall", color: string, legendNumber: number): Domain {
  return {
    id,
    legendNumber,
    name: id,
    kind,
    summary: "Fixture.",
    tags: [],
    color,
    center: { lat: 0, lon: 0 },
    loreStatus: "unverified",
  };
}

function planet(features: Feature[], domains: Domain[]): PlanetData {
  const fc: FeatureCollection = { type: "FeatureCollection", features };
  return { domains, byId: new Map(domains.map((d) => [d.id, d])), features: rewindForD3(fc) };
}

type Op = { op: string; args: number[]; fillStyle: string; strokeStyle: string };

/** A 2D context stand-in that records every call with the styles current at that moment. */
class RecordingContext implements FillTarget {
  fillStyle: string | CanvasGradient | CanvasPattern = "";
  strokeStyle: string | CanvasGradient | CanvasPattern = "";
  lineWidth = 1;
  readonly ops: Op[] = [];

  private record(op: string, args: number[] = []): void {
    this.ops.push({ op, args, fillStyle: String(this.fillStyle), strokeStyle: String(this.strokeStyle) });
  }
  beginPath(): void {
    this.record("beginPath");
  }
  moveTo(x: number, y: number): void {
    this.record("moveTo", [x, y]);
  }
  lineTo(x: number, y: number): void {
    this.record("lineTo", [x, y]);
  }
  arc(x: number, y: number, r: number, start: number, end: number): void {
    this.record("arc", [x, y, r, start, end]);
  }
  closePath(): void {
    this.record("closePath");
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    this.record("fillRect", [x, y, w, h]);
  }
  fill(): void {
    this.record("fill");
  }
  stroke(): void {
    this.record("stroke");
  }
  clip(): void {
    this.record("clip");
  }
  save(): void {
    this.record("save");
  }
  restore(): void {
    this.record("restore");
  }

  /** Points drawn by moveTo/lineTo between the latest beginPath before op `index` and it. */
  pathBefore(index: number): [number, number][] {
    const points: [number, number][] = [];
    for (let i = index - 1; i >= 0 && this.ops[i].op !== "beginPath"; i--) {
      const { op, args } = this.ops[i];
      if (op === "moveTo" || op === "lineTo") points.unshift([args[0], args[1]]);
    }
    return points;
  }
}

const domains = [
  domain("doomstadt", "region", "#aa0001", 19),
  domain("the-deadlands", "region", "#aa0002", 38),
  domain("the-shield", "wall", "#aa0003", 41),
];
const data = planet(
  [
    feature("doomstadt", "region", { type: "Polygon", coordinates: rect(0, 0, 20, 20) }),
    feature("the-deadlands", "region", {
      type: "MultiPolygon",
      coordinates: [rect(170, -10, 180, 10), rect(-180, -10, -170, 10)],
    }),
    feature("unclaimed-1", "unclaimed", { type: "Polygon", coordinates: rect(40, 0, 50, 10) }),
    feature("the-shield", "wall", {
      type: "LineString",
      coordinates: [
        [10, -30],
        [10, 50],
      ],
    }),
  ],
  domains,
);

function paint(): RecordingContext {
  const ctx = new RecordingContext();
  paintFillTexture(ctx, data, { width: WIDTH, height: HEIGHT, palette: PALETTE });
  return ctx;
}

describe("textureProjection", () => {
  it("maps lon -180..180 to x 0..width and lat 90..-90 to y 0..height", () => {
    const projection = textureProjection(WIDTH, HEIGHT);
    const corner = (lon: number, lat: number) => projection([lon, lat])!.map((v) => Math.round(v * 1e6) / 1e6);
    expect(corner(-180, 90)).toEqual([0, 0]);
    expect(corner(180, -90)).toEqual([WIDTH, HEIGHT]);
    expect(corner(0, 0)).toEqual([WIDTH / 2, HEIGHT / 2]);
  });
});

describe("paintFillTexture", () => {
  it("paints water over the whole canvas before anything else", () => {
    const ctx = paint();
    const firstPaint = ctx.ops.find((o) => o.op === "fill" || o.op === "fillRect" || o.op === "stroke");
    expect(firstPaint).toEqual({ op: "fillRect", args: [0, 0, WIDTH, HEIGHT], fillStyle: PALETTE.water, strokeStyle: "" });
  });

  it("fills each region exactly once, in its domain colour", () => {
    const fills = paint().ops.filter((o) => o.op === "fill");
    for (const id of ["doomstadt", "the-deadlands"]) {
      expect(fills.filter((o) => o.fillStyle === domains.find((d) => d.id === id)!.color)).toHaveLength(1);
    }
  });

  it("paints the same from the structured-clonable subset the texture worker receives", () => {
    const subset = new RecordingContext();
    const byId = new Map([...data.byId].map(([id, d]): [string, { color: string }] => [id, { color: d.color }]));
    paintFillTexture(subset, structuredClone({ features: data.features, byId }), {
      width: WIDTH,
      height: HEIGHT,
      palette: PALETTE,
    });
    expect(subset.ops).toEqual(paint().ops);
  });

  it("never fills or strokes the wall", () => {
    const ctx = paint();
    const wallColor = domains.find((d) => d.id === "the-shield")!.color;
    expect(ctx.ops.some((o) => o.fillStyle === wallColor || o.strokeStyle === wallColor)).toBe(false);
    // Fills: two regions plus one unclaimed area; no fourth fill for the wall.
    expect(ctx.ops.filter((o) => o.op === "fill")).toHaveLength(3);
  });

  it("fills unclaimed land in the unclaimed colour and hatches it inside a clip", () => {
    const ctx = paint();
    const unclaimedFills = ctx.ops.filter((o) => o.op === "fill" && o.fillStyle === PALETTE.unclaimed);
    expect(unclaimedFills).toHaveLength(1);
    const strokeIndex = ctx.ops.findIndex((o) => o.op === "stroke");
    expect(ctx.ops[strokeIndex].strokeStyle).toBe(PALETTE.unclaimedHatch);
    const clipIndex = ctx.ops.findIndex((o) => o.op === "clip");
    expect(clipIndex).toBeGreaterThan(-1);
    expect(clipIndex).toBeLessThan(strokeIndex);
    expect(ctx.ops.slice(strokeIndex + 1).some((o) => o.op === "restore")).toBe(true);
    // Hatch lines rise at 45°: every moveTo/lineTo pair has |dx| == |dy|.
    const hatch = ctx.pathBefore(strokeIndex);
    expect(hatch.length).toBeGreaterThan(2);
    for (let i = 0; i + 1 < hatch.length; i += 2) {
      const dx = hatch[i + 1][0] - hatch[i][0];
      const dy = hatch[i + 1][1] - hatch[i][1];
      expect(Math.abs(Math.abs(dx) - Math.abs(dy))).toBeLessThan(1e-9);
      expect(dx * dy).toBeLessThan(0); // up and to the right on screen ("/")
    }
  });

  it("paints a region split at the antimeridian on both edges of the canvas", () => {
    const ctx = paint();
    const color = domains.find((d) => d.id === "the-deadlands")!.color;
    const fillIndex = ctx.ops.findIndex((o) => o.op === "fill" && o.fillStyle === color);
    const xs = ctx.pathBefore(fillIndex).map(([x]) => x);
    expect(Math.min(...xs)).toBeCloseTo(0, 6);
    expect(Math.max(...xs)).toBeCloseTo(WIDTH, 6);
    // Neither part may become a band across the whole map.
    expect(xs.filter((x) => x > 0.1 && x < WIDTH - 0.1).every((x) => x <= WIDTH * (20 / 360) || x >= WIDTH * (340 / 360))).toBe(true);
  });

  it("skips a region whose domain is missing", () => {
    const orphan = planet([feature("ghost", "region", { type: "Polygon", coordinates: rect(0, 0, 5, 5) })], []);
    const ctx = new RecordingContext();
    paintFillTexture(ctx, orphan, { width: WIDTH, height: HEIGHT, palette: PALETTE });
    expect(ctx.ops.filter((o) => o.op === "fill")).toHaveLength(0);
  });
});
