import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

test("home page responds 200 and renders the main landmark", async ({ page }) => {
  const response = await page.goto("/");
  expect(response?.status()).toBe(200);
  await expect(page.locator("main")).toBeVisible();
});

test("globe view renders a visible canvas inside main", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("main canvas")).toBeVisible();
});

/** Screen-space radius of the globe relative to half the canvas height (fov 45°, camera at 2.8). */
const GLOBE_RADIUS_FRACTION = 0.9;

/**
 * Takes a screenshot of the globe canvas and returns the colours (as `r,g,b`) at a 3 × 3
 * grid inside the globe disc. The PNG is decoded in the page, so the WebGL renderer needs no
 * `preserveDrawingBuffer` and the test needs no image library.
 */
async function sampleGlobeColours(page: Page): Promise<string[]> {
  const canvas = page.locator("main canvas");
  const png = (await canvas.screenshot()).toString("base64");
  return page.evaluate(
    async ({ data, radiusFraction }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const scratch = document.createElement("canvas");
      scratch.width = image.width;
      scratch.height = image.height;
      const ctx = scratch.getContext("2d");
      if (ctx === null) throw new Error("2D context unavailable");
      ctx.drawImage(image, 0, 0);
      const cx = image.width / 2;
      const cy = image.height / 2;
      const step = (image.height / 2) * radiusFraction * 0.5;
      const colours: string[] = [];
      for (const dy of [-1, 0, 1]) {
        for (const dx of [-1, 0, 1]) {
          const [r, g, b] = ctx.getImageData(Math.round(cx + dx * step), Math.round(cy + dy * step), 1, 1).data;
          colours.push(`${r},${g},${b}`);
        }
      }
      return colours;
    },
    { data: png, radiusFraction: GLOBE_RADIUS_FRACTION },
  );
}

test("globe renders the data pack: 9 sampled points give at least 3 distinct colours", async ({ page }) => {
  // SwiftShader WebGL in CI is slow; reduced motion stops auto-rotate so the samples are stable.
  test.setTimeout(90_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.locator("main canvas")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('main [role="status"]')).toHaveCount(0, { timeout: 30_000 });

  await expect
    .poll(async () => new Set(await sampleGlobeColours(page)).size, { timeout: 30_000, intervals: [500, 1000, 2000] })
    .toBeGreaterThanOrEqual(3);
});

test("clicking the projected screen position of doomstadt.center selects it; clicking space clears", async ({ page }) => {
  // SwiftShader WebGL in CI is slow. Reduced motion makes the camera focus instant and stops auto-rotate.
  test.setTimeout(120_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 900 });
  // The deep link selects doomstadt, so the camera focuses it: its centre projects to the middle of the canvas.
  await page.goto("/?domain=doomstadt");
  const canvas = page.locator("main canvas");
  await expect(canvas).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('main [role="status"]')).toHaveCount(0, { timeout: 30_000 });
  const inspector = page.getByRole("complementary");
  await expect(inspector.getByRole("heading", { level: 2 })).toHaveText(/doomstadt/i, { timeout: 30_000 });

  const box = await canvas.boundingBox();
  if (box === null) throw new Error("globe canvas has no bounding box");

  // Empty space in the bottom-left corner, well outside the globe disc: clears the selection.
  await page.mouse.click(box.x + 40, box.y + box.height - 40);
  await expect(page).not.toHaveURL(/domain=/, { timeout: 30_000 });
  await expect(inspector).toHaveCount(0, { timeout: 30_000 });

  // The camera still looks at doomstadt.center, which projects to the canvas centre.
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page).toHaveURL(/[?&]domain=doomstadt(&|$)/, { timeout: 30_000 });
  await expect(page.getByRole("complementary").getByRole("heading", { level: 2 })).toHaveText(/doomstadt/i, {
    timeout: 30_000,
  });
});

test("loading / requests the globe chunk but never the map chunk", async ({ page }) => {
  test.setTimeout(90_000);
  const scripts: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "script") scripts.push(new URL(request.url()).pathname);
  });
  await page.goto("/");
  await expect(page.locator("main canvas")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('main [role="status"]')).toHaveCount(0, { timeout: 30_000 });
  expect(scripts.some((path) => /\/GlobeView-[^/]*\.js$/.test(path))).toBe(true);
  expect(scripts.filter((path) => /\/MapView-[^/]*\.js$/.test(path))).toEqual([]);
});

test("the view toggle switches globe and map, keeping the selection and the URL in sync", async ({ page }) => {
  // SwiftShader WebGL in CI is slow; reduced motion makes the switch instant (no crossfade).
  test.setTimeout(120_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?domain=doomstadt");
  await expect(page.locator("main canvas")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('main [role="status"]')).toHaveCount(0, { timeout: 30_000 });

  const toggle = page.getByRole("radiogroup", { name: "View" });
  const globeRadio = toggle.getByRole("radio", { name: "GLOBE" });
  const mapRadio = toggle.getByRole("radio", { name: "MAP" });
  const inspectorTitle = page.getByRole("complementary").getByRole("heading", { level: 2 });
  await expect(globeRadio).toHaveAttribute("aria-checked", "true");
  await expect(inspectorTitle).toHaveText(/doomstadt/i, { timeout: 30_000 });

  await mapRadio.click();
  await expect(mapRadio).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => new URL(page.url()).searchParams.get("view")).toBe("map");
  expect(new URL(page.url()).searchParams.get("domain")).toBe("doomstadt");
  await expect(page.locator('main path[data-domain-id="doomstadt"]').first()).toBeAttached({ timeout: 30_000 });
  await expect(page.locator("main canvas")).toHaveCount(0);
  await expect(inspectorTitle).toHaveText(/doomstadt/i);

  // Back to the globe with the keyboard only: the checked radio holds focus, ← selects GLOBE.
  await mapRadio.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(globeRadio).toHaveAttribute("aria-checked", "true");
  await expect(globeRadio).toBeFocused();
  await expect(page.locator("main canvas")).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => new URL(page.url()).searchParams.has("view")).toBe(false);
  expect(new URL(page.url()).searchParams.get("domain")).toBe("doomstadt");
  await expect(inspectorTitle).toHaveText(/doomstadt/i);
});

test("?view=map opens the map directly on first load", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/?view=map&domain=doomstadt");
  await expect(page.locator('main path[data-domain-id="doomstadt"]').first()).toBeAttached({ timeout: 30_000 });
  await expect(page.getByRole("radio", { name: "MAP" })).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("main canvas")).toHaveCount(0);
});
