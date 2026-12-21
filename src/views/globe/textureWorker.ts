// Paints the globe's fill texture off the main thread (F-08). The main thread posts the
// features and domain colours once; this worker paints the whole equirectangular fill on an
// OffscreenCanvas, cuts it into the sphere's tiles and posts them back as ImageBitmaps
// (transferred, not copied). Rasterising the 4096 × 2048 map costs tens of ms; here none of
// it runs on the main thread. `PlanetMesh` keeps a main-thread fallback for browsers without
// Worker / OffscreenCanvas (and for jsdom in the unit tests).
import type { FeatureCollection } from "geojson";
import { paintFillTexture } from "../../geo/fillTexture.ts";
import type { FillPalette } from "../../geo/fillTexture.ts";

export interface FillPaintRequest {
  width: number;
  height: number;
  columns: number;
  rows: number;
  palette: FillPalette;
  /** Rewound to d3 winding, as in `PlanetData.features`. */
  features: FeatureCollection;
  /** `[domain id, colour]` pairs. */
  colors: [string, string][];
}

export type FillPaintResponse =
  /** One bitmap per tile, row by row from the north, column by column from −180°. */
  { ok: true; bitmaps: ImageBitmap[] } | { ok: false; message: string };

async function paint(request: FillPaintRequest): Promise<ImageBitmap[]> {
  const { width, height, columns, rows, palette } = request;
  const canvas = new OffscreenCanvas(width, height);
  // CPU raster: a GPU-backed canvas would rasterise in the GPU process, which the main
  // thread's WebGL context then has to wait for.
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (ctx === null) throw new Error("2D OffscreenCanvas context unavailable for the globe texture");
  // Painted bottom-up, so each tile already has the row order the GPU wants (flipY off).
  ctx.setTransform(1, 0, 0, -1, 0, height);
  const byId = new Map(request.colors.map(([id, color]) => [id, { color }]));
  paintFillTexture(ctx, { features: request.features, byId }, { width, height, palette });

  const tileWidth = width / columns;
  const tileHeight = height / rows;
  const bitmaps: Promise<ImageBitmap>[] = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      // The canvas holds the map bottom-up, so the northern tiles sit in its lower rows.
      const sourceY = (rows - 1 - row) * tileHeight;
      bitmaps.push(createImageBitmap(canvas, column * tileWidth, sourceY, tileWidth, tileHeight));
    }
  }
  return Promise.all(bitmaps);
}

self.onmessage = (event: MessageEvent<FillPaintRequest>) => {
  paint(event.data).then(
    (bitmaps) => self.postMessage({ ok: true, bitmaps } satisfies FillPaintResponse, { transfer: bitmaps }),
    (error: unknown) =>
      self.postMessage({ ok: false, message: error instanceof Error ? error.message : String(error) } satisfies FillPaintResponse),
  );
};
