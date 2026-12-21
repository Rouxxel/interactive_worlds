import { describe, expect, it } from "vitest";
import { createTileGeometry, FILL_TILE_COLUMNS, FILL_TILE_ROWS, tileUvToGlobal } from "./PlanetMesh.tsx";

/** The UV a single full `SphereGeometry` gives the unit-sphere point (x, y, z). */
function fullSphereUv(x: number, y: number, z: number): { u: number; v: number } {
  // three's sphere: x = -cos(phi) sin(theta), y = cos(theta), z = sin(phi) sin(theta).
  const phi = (Math.atan2(z, -x) + 2 * Math.PI) % (2 * Math.PI);
  return { u: phi / (2 * Math.PI), v: 1 - Math.acos(Math.max(-1, Math.min(1, y))) / Math.PI };
}

describe("fill tiles", () => {
  it("map every tile vertex to the UV the single sphere gives that point", () => {
    let checked = 0;
    for (let row = 0; row < FILL_TILE_ROWS; row++) {
      for (let column = 0; column < FILL_TILE_COLUMNS; column++) {
        const geometry = createTileGeometry(column, row);
        const position = geometry.getAttribute("position");
        const uv = geometry.getAttribute("uv");
        for (let i = 0; i < position.count; i++) {
          const [x, y, z] = [position.getX(i), position.getY(i), position.getZ(i)];
          if (Math.hypot(x, z) < 1e-6) continue; // the poles have no longitude
          const global = tileUvToGlobal(column, row, { x: uv.getX(i), y: uv.getY(i) });
          const expected = fullSphereUv(x, y, z);
          // u = 0 and u = 1 are the same meridian (the seam).
          const du = Math.abs(global.u - expected.u);
          expect(Math.min(du, 1 - du)).toBeLessThan(1e-6);
          expect(global.v).toBeCloseTo(expected.v, 6);
          checked += 1;
        }
        geometry.dispose();
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it("puts the tile corners at the matching corners of the whole map", () => {
    expect(tileUvToGlobal(0, 0, { x: 0, y: 1 })).toEqual({ u: 0, v: 1 });
    expect(tileUvToGlobal(FILL_TILE_COLUMNS - 1, FILL_TILE_ROWS - 1, { x: 1, y: 0 })).toEqual({ u: 1, v: 0 });
  });
});
