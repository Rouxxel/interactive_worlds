import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";

type Phase = "empty" | "partial" | "complete";
interface Sample { time: number; count: number; coloredPixels: number; image: string }
declare global {
  interface Window {
    globeFrames: Partial<Record<Phase, Sample>>;
    globeStart: number;
    firstSelection?: string | null;
    firstCount?: number;
    globeShell?: number;
    firstColor?: number;
    globePick?: { x: number; y: number };
  }
}

/** Copy the real WebGL drawing buffer after rendering and before browser compositing clears it.
 * Keep just three frames. Empty needs opaque water AND grid lines, partial needs chromatic land. */
async function observeGlobe(page: Page, fallback: boolean, total: number, findPick = false) {
  await page.addInitScript(({ fallback, total, findPick }) => {
    if (fallback) Object.defineProperty(window, "OffscreenCanvas", { value: undefined });
    window.globeStart = 0;
    window.globeFrames = {};
    const readback = document.createElement("canvas");
    readback.width = 480;
    readback.height = 300;
    const ctx = readback.getContext("2d", { willReadFrequently: true })!;
    let lastTime = -1;
    function observe(frame: number) {
      if (lastTime === frame || window.globeFrames.complete) return;
      const shell = document.querySelector<SVGElement>('main [data-shape="globe"], #entry-atlas [data-shape="globe"]');
      if (window.globeShell === undefined && shell && shell.getBoundingClientRect().width > 0) {
        window.globeShell = performance.now() - window.globeStart;
      }
      const view = document.querySelector<HTMLElement>('[data-testid="globe-view"]');
      const canvas = view?.querySelector("canvas");
      if (!view || !canvas || view.closest("[inert]") || view.dataset.surfaceReady !== "true") return;
      const count = Number(view.dataset.regionCount);
      if (count > 0 && window.firstCount === undefined) {
        window.firstCount = count;
        window.firstSelection = view.querySelector("[data-selected-label]")?.getAttribute("data-selected-label");
      }
      const phase: Phase = count === 0 ? "empty" : count < total ? "partial" : "complete";
      if (window.globeFrames[phase] || (phase === "complete" && (view.dataset.detailReady !== "true" || !view.querySelector("[data-globe-label]")))) return;
      ctx.clearRect(0, 0, readback.width, readback.height);
      ctx.drawImage(canvas, 0, 0, readback.width, readback.height);
      const pixels = ctx.getImageData(0, 0, readback.width, readback.height).data;
      let grid = 0, water = 0, color = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] < 240) continue;
        const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
        if (Math.max(r, g, b) - Math.min(r, g, b) > 8) color++;
        else if (r > 10) grid++;
        else water++;
      }
      if (water < 100 || grid < 10 || (phase === "empty" ? color > 0 : color < 20)) return;
      if (phase === "partial") {
        window.firstColor ??= performance.now() - window.globeStart;
        if (count < 5 || color < 300) return;
        const rect = canvas.getBoundingClientRect();
        for (let y = 5; findPick && y < readback.height - 5 && !window.globePick; y += 3) {
          for (let x = 5; x < readback.width - 5; x += 3) {
            const inside = [-4, 0, 4].every(dy => [-4, 0, 4].every(dx => {
              const i = ((y + dy) * readback.width + x + dx) * 4;
              return Math.max(...pixels.slice(i, i + 3)) - Math.min(...pixels.slice(i, i + 3)) > 40;
            }));
            if (!inside) continue;
            const point = { x: rect.x + rect.width * x / readback.width, y: rect.y + rect.height * y / readback.height };
            if (document.elementFromPoint(point.x, point.y) !== canvas) continue;
            window.globePick = point;
            break;
          }
        }
      }
      if (findPick && phase === "partial" && !window.globePick) return;
      lastTime = frame;
      window.globeFrames[phase] = { time: performance.now() - window.globeStart, count, coloredPixels: color, image: readback.toDataURL() };
    }
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => raf(time => { callback(time); observe(time); });
  }, { fallback, total, findPick });
}

for (const entry of ["cold", "first switch"] as const) {
  test(`${entry} globe paints geographic frames and preserves the finished camera`, async ({ page }, info) => {
    test.setTimeout(90_000);
    const cold = entry === "cold";
    await page.setViewportSize({ width: 960, height: 600 });
    const pack = await (await page.request.get("/data/battleworld/domains.json")).json();
    const total = pack.domains.length;
    // Exercise the bitmap worker on cold entry and main-thread fallback on first switch.
    await observeGlobe(page, !cold, total);
    let worker = false;
    page.on("worker", w => { if (w.url().includes("textureWorker")) worker = true; });
    await page.goto(cold ? "/?view=globe&domain=doomstadt" : "/?view=map&domain=doomstadt");
    const globe = page.getByTestId("globe-view");
    const mapButton = page.getByRole("radio", { name: "MAP" });
    const globeButton = page.getByRole("radio", { name: "GLOBE" });
    if (!cold) {
      await expect(page.getByTestId("map-view")).toBeVisible();
      await globeButton.evaluate(el => { window.globeStart = performance.now(); (el as HTMLElement).click(); });
    }
    await expect.poll(() => page.evaluate(() => !!window.globeFrames.complete), { timeout: 60_000 }).toBe(true);
    const frames = await page.evaluate(() => window.globeFrames);
    expect(frames.empty?.count).toBe(0);
    expect(frames.partial?.count).toBeGreaterThan(0);
    expect(frames.partial?.count).toBeLessThan(total);
    expect(frames.complete?.count).toBe(total);
    expect(frames.complete!.coloredPixels).toBeGreaterThan(frames.partial!.coloredPixels);
    if (cold) {
      expect(await page.evaluate(() => window.firstSelection)).toBe("doomstadt");
    }
    expect(worker).toBe(cold);
    const ready = await globe.locator("[data-globe-label]").evaluateAll(els => ({
      front: els.filter(el => getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).display !== "none").length,
      total: els.length,
    }));
    expect(ready.front).toBeGreaterThan(0);
    expect(ready.front).toBeLessThan(ready.total);
    for (const phase of ["empty", "partial", "complete"] as const) {
      await writeFile(info.outputPath(`${phase}.png`), Buffer.from(frames[phase]!.image.split(",")[1], "base64"));
    }

    await page.emulateMedia({ reducedMotion: "reduce" });
    const ring = globe.locator("[data-compass-rose] g[style]").first();
    const camera = await ring.evaluate(el => el.getAttribute("style"));
    await mapButton.click();
    await expect(page.locator('[data-view-layer="globe"]')).toHaveAttribute("inert", "");
    const warm = await globeButton.evaluate(button => new Promise<number>(resolve => {
      const start = performance.now();
      (button as HTMLElement).click();
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - start)));
    }));
    await expect(globe).toHaveAttribute("data-detail-ready", "true");
    await expect(globe).toHaveAttribute("data-region-count", String(total));
    expect(await ring.evaluate(el => el.getAttribute("style"))).toBe(camera);
    const early = await page.evaluate(() => ({ shell: window.globeShell, firstColor: window.firstColor }));
    console.log(entry, "SwiftShader production ms", { ...early, empty: frames.empty!.time, partial: frames.partial!.count, complete: frames.complete!.time, warm });
  });
}


test("a partially revealed region accepts a click, pauses hidden, then resumes with reduced motion", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 960, height: 600 });
  const pack = await (await page.request.get("/data/battleworld/domains.json")).json();
  await observeGlobe(page, false, pack.domains.length, true);
  await page.goto("/?view=globe");
  const globe = page.getByTestId("globe-view");
  await page.waitForFunction(() => window.globePick !== undefined);
  const point = await page.evaluate(() => window.globePick!);
  await page.mouse.click(point.x, point.y);
  await expect(page).toHaveURL(/domain=/);
  await page.getByRole("radio", { name: "MAP" }).evaluate(button => (button as HTMLElement).click());
  await expect(page.locator('[data-view-layer="globe"]')).toHaveAttribute("inert", "");
  const paused = Number(await globe.getAttribute("data-region-count"));
  expect(paused).toBeGreaterThan(0);
  expect(paused).toBeLessThan(pack.domains.length);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(globe).toHaveAttribute("data-region-count", String(paused));
  const counts = await page.getByRole("radio", { name: "GLOBE" }).evaluate(button => new Promise<number[]>(resolve => {
    const view = document.querySelector<HTMLElement>('[data-testid="globe-view"]')!;
    const seen = new Set([Number(view.dataset.regionCount)]);
    const observer = new MutationObserver(() => seen.add(Number(view.dataset.regionCount)));
    observer.observe(view, { attributes: true, attributeFilter: ["data-region-count"] });
    (button as HTMLElement).click();
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => {
      observer.disconnect();
      resolve([...seen]);
    })));
  }));
  expect(counts).toEqual([paused, pack.domains.length]);
  await expect(globe).toHaveAttribute("data-detail-ready", "true", { timeout: 20_000 });
});
