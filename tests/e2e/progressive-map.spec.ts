import { expect, test } from "@playwright/test";

declare global {
  interface Window { mapRegionCounts: number[] }
}

test("the map paints its water, reveals the regions and keeps them on a warm return", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => {
    const counts: number[] = [];
    window.mapRegionCounts = counts;
    function sample() {
      const map = document.querySelector('[data-testid="map-view"]');
      if (map?.querySelector("path[data-water]") && map.getBoundingClientRect().height > 0) {
        const count = map.querySelectorAll("path[data-domain-id]").length;
        if (counts.at(-1) !== count) counts.push(count);
      }
      requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  await page.goto("/?view=map");
  const response = await page.request.get("/data/battleworld/domains.json");
  const total = (await response.json()).domains.length;
  const paths = page.getByTestId("map-view").locator("path[data-domain-id]");
  await expect(paths).toHaveCount(total);
  const counts = await page.evaluate(() => window.mapRegionCounts);
  expect(counts[0]).toBe(0);
  expect(counts.some(count => count > 0 && count < total)).toBe(true);
  await page.getByRole("radio", { name: "GLOBE" }).click();
  await expect(page.getByTestId("map-view")).toBeHidden();
  const warmCount = await page.getByRole("radio", { name: "MAP" }).evaluate(button => new Promise<number>(resolve => {
    (button as HTMLButtonElement).click();
    requestAnimationFrame(() => resolve(document.querySelectorAll('[data-testid="map-view"] path[data-domain-id]').length));
  }));
  expect(warmCount).toBe(total);
});
