import { expect, test } from "@playwright/test";

declare global {
  interface Window {
    mapRegionCounts: number[];
    mapLabelCounts: number[];
    orphanLabel: boolean;
    pathsAtFirstLabel?: number;
  }
}

test("the map paints its water, reveals the regions and keeps them on a warm return", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => {
    const counts: number[] = [];
    window.mapRegionCounts = counts;
    window.mapLabelCounts = [];
    window.orphanLabel = false;
    function sample() {
      const map = document.querySelector('[data-testid="map-view"]');
      if (map?.querySelector("path[data-water]") && map.getBoundingClientRect().height > 0) {
        const count = map.querySelectorAll("path[data-domain-id]").length;
        if (counts.at(-1) !== count) counts.push(count);
        const labels = Array.from(map.querySelectorAll<SVGGElement>("g[data-rl]"));
        const visible = labels.filter(label => getComputedStyle(label).visibility === "visible").length;
        if (visible && window.pathsAtFirstLabel === undefined) window.pathsAtFirstLabel = count;
        if (window.mapLabelCounts.at(-1) !== visible) window.mapLabelCounts.push(visible);
        if (labels.some(label => !map.querySelector(`path[data-domain-id="${CSS.escape(label.dataset.rl!)}"]`))) {
          window.orphanLabel = true;
        }
      }
      requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  await page.goto("/?view=map");
  const response = await page.request.get("/data/battleworld/domains.json");
  const total = (await response.json()).domains.length;
  const paths = page.getByTestId("map-view").locator("path[data-domain-id]");
  await expect(paths).toHaveCount(total, { timeout: 20_000 });
  const counts = await page.evaluate(() => window.mapRegionCounts);
  expect(counts[0]).toBe(0);
  expect(counts.some(count => count > 0 && count < total)).toBe(true);
  await expect.poll(() => page.evaluate(() => window.mapLabelCounts.filter(count => count > 0).length),
    { timeout: 20_000 }).toBeGreaterThan(1);
  await expect(page.locator('[data-label-layout="complete"]')).toHaveCount(1, { timeout: 20_000 });
  expect(await page.evaluate(() => window.pathsAtFirstLabel)).toBeLessThan(total);
  expect(await page.evaluate(() => window.orphanLabel)).toBe(false);
  await page.getByRole("radio", { name: "GLOBE" }).click();
  await expect(page.locator('[data-view-layer="map"]')).toHaveAttribute("inert", "");
  const warmCount = await page.getByRole("radio", { name: "MAP" }).evaluate(button => new Promise<number>(resolve => {
    (button as HTMLButtonElement).click();
    requestAnimationFrame(() => resolve(document.querySelectorAll('[data-testid="map-view"] path[data-domain-id]').length));
  }));
  expect(warmCount).toBe(total);
});
