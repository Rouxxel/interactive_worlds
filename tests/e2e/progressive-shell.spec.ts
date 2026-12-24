import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

/** Keep a real production request pending while Chromium paints the destination. */
async function hold(page: Page, pattern: RegExp) {
  let release!: () => void;
  let received!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const requested = new Promise<void>((resolve) => { received = resolve; });
  await page.route(pattern, async (route) => {
    received();
    await pending;
    await route.continue();
  });
  return { release, requested };
}

/** Assert on painted pixels. A correctly sized but empty SVG also reports itself visible. */
async function expectGrid(page: Page) {
  const viewport = page.viewportSize()!;
  const png = await page.screenshot({
    clip: { x: viewport.width / 2 - 100, y: viewport.height / 2 - 100, width: 200, height: 200 },
  });
  const levels = await page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 200;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, 0, 200, 200).data;
    let min = 255;
    let max = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      min = Math.min(min, pixels[i]!);
      max = Math.max(max, pixels[i]!);
    }
    return max - min;
  }, png.toString("base64"));
  expect(levels).toBeGreaterThan(5);
}

for (const mode of ["map", "globe"] as const) {
  test(`${mode} has a painted grid before the entry bundle and while the pack is pending`, async ({ page }) => {
    const entry = await hold(page, /\/assets\/index-[^/]+\.js$/);
    const pack = await hold(page, /\/map\.geojson$/);
    await page.goto(`/?view=${mode}`, { waitUntil: "commit" });
    try {
      await Promise.all([entry.requested, pack.requested]);
      await expect(page.locator(`#entry-atlas [data-shape=${mode}]`)).toBeVisible();
      await expectGrid(page);
      await page.screenshot({ path: test.info().outputPath(`cold-${mode}.png`) });
      console.log(`${mode} first paint (cold local production, ms)`, await page.evaluate(() => performance.getEntriesByName("first-paint")[0]?.startTime));
      entry.release();
      await expect(page.locator(`main [data-shape=${mode}]`)).toBeVisible();
      await expectGrid(page);
    } finally {
      entry.release();
      pack.release();
    }
  });
}

test("first switch paints a globe while its renderer is held and the cached map survives rapid toggles", async ({ page }) => {
  const globe = await hold(page, /\/assets\/GlobeView-[^/]+\.js$/);
  await page.goto("/?view=map");
  await expect(page.locator("main [data-water]")).toBeVisible();
  await expect(page.locator("main .empty-atlas")).toHaveCount(0);

  // At the poles the Natural Earth silhouette narrows to about 55% of its equatorial width.
  // Compare the shell's whole outline against the actual renderer, including the last 5 degrees.
  const maxWidthError = await page.evaluate(() => {
    function widthAt(path: SVGGeometryElement, fraction: number) {
      const box = path.getBBox();
      const y = box.y + box.height * fraction;
      let left = box.x + box.width / 2;
      let right = box.x + box.width;
      for (let i = 0; i < 16; i++) {
        const x = (left + right) / 2;
        if (path.isPointInFill(new DOMPoint(x, y))) left = x;
        else right = x;
      }
      return (left - box.x) / box.width;
    }
    const shell = document.querySelector<SVGGeometryElement>("#atlas-map path")!;
    const native = document.querySelector<SVGGeometryElement>("main [data-water]")!;
    return Math.max(...[0.001, 0.01, 0.1, 0.25, 0.5, 0.75, 0.9, 0.99, 0.999].map((latitude) =>
      Math.abs(widthAt(shell, latitude) - widthAt(native, latitude)),
    ));
  });
  expect(maxWidthError).toBeLessThan(0.007);

  const globeButton = page.getByRole("radio", { name: "GLOBE" });
  await globeButton.evaluate((button) => button.addEventListener("click", () => {
    performance.mark("switch-start");
    requestAnimationFrame(() => requestAnimationFrame(() => performance.mark("switch-painted")));
  }, { once: true }));
  try {
    await globeButton.click();
    await globe.requested;
    await expect(page.locator("main [data-shape=globe]")).toBeVisible();
    await expectGrid(page);
    await page.screenshot({ path: test.info().outputPath("first-globe-switch.png") });
    console.log("first switch upper bound (two animation frames after click, ms)", await page.evaluate(() =>
      performance.measure("switch-paint", "switch-start", "switch-painted").duration,
    ));
    await page.getByRole("radio", { name: "MAP" }).click();
    await expect(page.locator("main [data-water]")).toBeVisible();
    await expect(page.locator("main .empty-atlas")).toHaveCount(0);
    await globeButton.click();
    await expect(page.locator("main [data-shape=globe]")).toBeVisible();
  } finally {
    globe.release();
  }
});
