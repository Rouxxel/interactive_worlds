import { geoPath } from "d3-geo";
import { CanvasTexture, LinearFilter, SRGBColorSpace } from "three";
import type { PlanetData } from "../../data/schema.ts";
import { textureProjection } from "../../geo/fillTexture.ts";

const WIDTH = 1024;
const HEIGHT = WIDTH / 2;
const FADE_MS = 160;

function surface() {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas unavailable for globe preview");
  return ctx;
}

/** Rasterize each published polygon once. Only still-fading paths are composited again. */
export function createGlobePreview(data: PlanetData, water: string, border: string) {
  const settled = surface();
  const frame = surface();
  settled.fillStyle = water;
  settled.fillRect(0, 0, WIDTH, HEIGHT);
  frame.drawImage(settled.canvas, 0, 0);
  const map = new CanvasTexture(frame.canvas);
  map.colorSpace = SRGBColorSpace;
  map.generateMipmaps = false;
  map.minFilter = LinearFilter;
  const project = geoPath(textureProjection(WIDTH, HEIGHT));
  const features = new Map<string, typeof data.features.features>();
  for (const feature of data.features.features) {
    const id = String(feature.id);
    const entries = features.get(id);
    if (entries) entries.push(feature);
    else features.set(id, [feature]);
  }
  const published = new Set<string>();
  const fading: { path: Path2D; color: string; start: number }[] = [];
  function draw(ctx: CanvasRenderingContext2D, region: (typeof fading)[number], opacity: number) {
    ctx.globalAlpha = opacity;
    ctx.fillStyle = region.color;
    ctx.fill(region.path);
    ctx.strokeStyle = border;
    ctx.lineWidth = 0.5;
    ctx.stroke(region.path);
    ctx.globalAlpha = 1;
  }
  return {
    map,
    release() {
      settled.canvas.width = frame.canvas.width = 0;
      map.dispose();
    },
    update(ids: ReadonlySet<string>, elapsed: number, reduced: boolean) {
      if (published.size === ids.size && fading.length === 0) return true;
      for (const id of ids) {
        if (published.has(id)) continue;
        published.add(id);
        const domain = data.byId.get(id);
        if (!domain) continue;
        const path = new Path2D();
        for (const feature of features.get(id) ?? []) {
          if (feature.geometry?.type !== "Polygon" && feature.geometry?.type !== "MultiPolygon") continue;
          const svg = project(feature);
          if (svg) path.addPath(new Path2D(svg));
        }
        fading.push({ path, color: domain.color, start: elapsed });
      }
      // Commit finished regions to the backing canvas, preserving geographic reveal order.
      while (fading.length && (reduced || elapsed - fading[0].start >= FADE_MS)) {
        draw(settled, fading.shift()!, 1);
      }
      frame.drawImage(settled.canvas, 0, 0);
      for (const region of fading) {
        draw(frame, region, Math.min(1, (elapsed - region.start + 16) / FADE_MS));
      }
      map.needsUpdate = true;
      return fading.length === 0;
    },
  };
}

/** Cooperative startup tasks retain their place while the keep-alive globe is hidden. */
export class GlobeWork {
  private active = false;
  private waiting = new Set<() => void>();
  setActive(active: boolean) {
    this.active = active;
    if (active) {
      for (const resume of this.waiting) resume();
      this.waiting.clear();
    }
  }
  yield = async (signal: AbortSignal) => {
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    while (!this.active && !signal.aborted) {
      await new Promise<void>(resolve => {
        const resume = () => {
          this.waiting.delete(resume);
          signal.removeEventListener("abort", resume);
          resolve();
        };
        this.waiting.add(resume);
        signal.addEventListener("abort", resume, { once: true });
      });
    }
    signal.throwIfAborted();
  };
  slices(steps: (() => void)[], done: () => void) {
    const abort = new AbortController();
    const run = async () => {
      let index = 0;
      while (index < steps.length) {
        await this.yield(abort.signal);
        const until = performance.now() + 6;
        do { steps[index++](); } while (index < steps.length && performance.now() < until);
      }
      done();
    };
    void run().catch(error => { if (!abort.signal.aborted) throw error; });
    return () => abort.abort();
  }
}
