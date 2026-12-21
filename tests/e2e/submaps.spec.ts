import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { DEFAULT_WORLD, WORLDS } from "../../src/worlds/registry.ts";

/**
 * Every sub-map of every registered world end to end (S-06): opening from the inspector,
 * district selection by a real click and by the keyboard-reachable list, the layer toggle,
 * deep links and Escape/focus restoration. The loops are data-driven, so a new world pack or a
 * new `submap: true` domain is picked up without editing this spec. Runs use `view=map` to keep
 * SwiftShader out of these already DOM-focused checks.
 */

interface DomainEntry {
  readonly id: string;
  readonly name: string;
  readonly submap?: boolean;
}

interface SubmapLayerEntry {
  readonly id: string;
  readonly name: string;
}

interface DistrictEntry {
  readonly id: string;
  readonly name: string;
  readonly layer: string;
  readonly tiny?: boolean;
}

interface SubmapEntry {
  readonly name: string;
  readonly layers: readonly SubmapLayerEntry[];
  readonly districts: readonly DistrictEntry[];
}

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 441 },
  { width: 375, height: 812 },
] as const;
const TIMEOUT = 30_000;

test.describe.configure({ mode: "parallel" });

function readPack<T>(slug: string, file: string): T {
  return JSON.parse(readFileSync(new URL(`../../public/data/${slug}/${file}`, import.meta.url), "utf8")) as T;
}

function readSubmap<T>(slug: string, domainId: string, file: string): T {
  return JSON.parse(
    readFileSync(new URL(`../../public/data/${slug}/submaps/${domainId}/${file}`, import.meta.url), "utf8"),
  ) as T;
}

/** Path plus query for this world; the default world's `world` parameter is omitted. */
function worldUrl(slug: string, params: Record<string, string> = {}): string {
  const query = new URLSearchParams();
  if (slug !== DEFAULT_WORLD) query.set("world", slug);
  for (const [key, value] of Object.entries(params)) query.set(key, value);
  const text = query.toString();
  return text ? `/?${text}` : "/";
}

function dialog(page: Page) {
  return page.locator('[role="dialog"]');
}

function mapArea(page: Page) {
  return page.locator('[data-testid="submap-map"]');
}

async function openOverlayFromInspector(page: Page, url: string, domainId: string) {
  await page.goto(url);
  const openButton = page.locator(`[data-open-submap="${domainId}"]`);
  await expect(openButton).toBeVisible({ timeout: TIMEOUT });
  await openButton.focus();
  await openButton.click();
  await expect(dialog(page)).toBeVisible({ timeout: TIMEOUT });
  // Rows appear only after the lazy sub-map pack has loaded and rendered.
  await expect(dialog(page).locator("[data-district-row]").first()).toBeVisible({ timeout: TIMEOUT });
  return { openButton };
}

async function activateLayer(page: Page, layerId: string): Promise<void> {
  if ((await mapArea(page).getAttribute("data-active-layer")) !== layerId) {
    const button = dialog(page).locator(`[data-layer="${layerId}"]`);
    await expect(button).toBeVisible({ timeout: TIMEOUT });
    await button.click();
  }
  await expect(mapArea(page)).toHaveAttribute("data-active-layer", layerId, { timeout: TIMEOUT });
}

async function expectSelectedDistrict(page: Page, submap: SubmapEntry, district: DistrictEntry): Promise<void> {
  const defaultLayer = submap.layers[0].id;
  await expect(dialog(page).locator(`[data-district-row="${district.id}"]`)).toHaveAttribute("aria-current", "true", {
    timeout: TIMEOUT,
  });
  await expect(dialog(page).locator("aside h3").first()).toHaveText(district.name, { timeout: TIMEOUT });
  await expect.poll(() => new URL(page.url()).searchParams.get("submap"), { timeout: TIMEOUT }).toBe("1");
  await expect.poll(() => new URL(page.url()).searchParams.get("district"), { timeout: TIMEOUT }).toBe(district.id);
  await expect
    .poll(() => new URL(page.url()).searchParams.get("layer"), { timeout: TIMEOUT })
    .toBe(district.layer === defaultLayer ? null : district.layer);
}

/**
 * Clicks a point inside a district path. Scans the bounding box with isPointInFill to find
 * a point inside the polygon (handles concave shapes), then clicks at that screen coordinate.
 * The elementFromPoint guard is omitted: SwiftShader on CI does not reliably reflect CSS
 * transforms on SVG groups in hit-testing, causing the check to always return null.
 */
async function clickDistrictPath(page: Page, districtId: string): Promise<void> {
  const path = mapArea(page).locator(`svg path[data-district-id="${districtId}"]`);
  await expect(path).toBeVisible({ timeout: TIMEOUT });
  const point = await path.evaluate((element) => {
    if (!(element instanceof SVGPathElement)) throw new Error("district target is not an SVG path");
    const svg = element.ownerSVGElement;
    if (svg === null) throw new Error("district path has no owner SVG");
    const matrix = svg.getScreenCTM();
    if (matrix === null) throw new Error("district SVG has no screen transform");
    const box = element.getBBox();
    const screenPoint = svg.createSVGPoint();
    const divisions = 32;
    for (let yStep = 0; yStep < divisions; yStep += 1) {
      for (let xStep = 0; xStep < divisions; xStep += 1) {
        const x = box.x + (box.width * (xStep + 0.5)) / divisions;
        const y = box.y + (box.height * (yStep + 0.5)) / divisions;
        if (!element.isPointInFill(new DOMPoint(x, y))) continue;
        screenPoint.x = x;
        screenPoint.y = y;
        const screen = screenPoint.matrixTransform(matrix);
        return { x: screen.x, y: screen.y };
      }
    }
    // Fallback: bounding-box centre (works for convex polygons).
    screenPoint.x = box.x + box.width / 2;
    screenPoint.y = box.y + box.height / 2;
    const screen = screenPoint.matrixTransform(matrix);
    return { x: screen.x, y: screen.y };
  });
  await page.mouse.click(point.x, point.y);
}

async function clearDistrictSelection(page: Page): Promise<void> {
  const box = await mapArea(page).boundingBox();
  if (box === null) throw new Error("sub-map area has no bounding box");
  // fitExtent leaves at least 12 px of water padding around every feature.
  await page.mouse.click(box.x + 2, box.y + 2);
  await expect.poll(() => new URL(page.url()).searchParams.has("district"), { timeout: TIMEOUT }).toBe(false);
  await expect(dialog(page).locator("text=SELECT A DISTRICT")).toBeVisible({ timeout: TIMEOUT });
}

for (const viewport of VIEWPORTS) {
  test.describe(`${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport, contextOptions: { reducedMotion: "reduce" } });

    test.beforeEach(() => {
      test.setTimeout(90_000);
    });

    for (const slug of WORLDS) {
      const domains = readPack<{ domains: DomainEntry[] }>(slug, "domains.json").domains;
      const submapDomains = domains.filter((domain) => domain.submap === true);

      for (const domain of submapDomains) {
        const submap = readSubmap<SubmapEntry>(slug, domain.id, "submap.json");
        const defaultLayer = submap.layers[0].id;
        const nonDefaultLayer = submap.layers.find((layer) => layer.id !== defaultLayer);
        const deepLinkDistrict = submap.districts.find((district) => district.layer !== defaultLayer) ?? submap.districts[0];
        const at = (params: Record<string, string> = {}) => worldUrl(slug, params);

        test.describe(`${slug}/${domain.id}`, () => {
          test("opens from the inspector, writes submap=1, and Escape closes with focus returned", async ({ page }) => {
            const { openButton } = await openOverlayFromInspector(page, at({ view: "map", domain: domain.id }), domain.id);

            await expect.poll(() => new URL(page.url()).searchParams.get("submap"), { timeout: TIMEOUT }).toBe("1");
            expect(new URL(page.url()).searchParams.get("domain")).toBe(domain.id);
            expect(new URL(page.url()).searchParams.get("view")).toBe("map");
            await expect(dialog(page).locator("[data-district-row]")).toHaveCount(
              submap.districts.filter((district) => district.layer === defaultLayer).length,
            );

            await page.keyboard.press("Escape");
            await expect(dialog(page)).toHaveCount(0, { timeout: TIMEOUT });
            await expect(openButton).toBeFocused({ timeout: TIMEOUT });
            const params = new URL(page.url()).searchParams;
            expect(params.has("submap")).toBe(false);
            expect(params.has("district")).toBe(false);
            expect(params.has("layer")).toBe(false);
            expect(params.get("domain")).toBe(domain.id);
          });

          test("the layer toggle writes non-default layers, omits the default and clears the district", async ({
            page,
          }) => {
            await openOverlayFromInspector(page, at({ view: "map", domain: domain.id }), domain.id);
            if (nonDefaultLayer === undefined) {
              await expect(dialog(page).getByRole("radiogroup", { name: "Layer" })).toHaveCount(0);
              expect(new URL(page.url()).searchParams.has("layer")).toBe(false);
              return;
            }

            const defaultDistrict = submap.districts.find((district) => district.layer === defaultLayer);
            if (defaultDistrict === undefined) throw new Error(`${domain.id} has no district on its default layer`);
            await dialog(page).locator(`[data-district-row="${defaultDistrict.id}"]`).click();
            await expectSelectedDistrict(page, submap, defaultDistrict);

            await dialog(page).locator(`[data-layer="${nonDefaultLayer.id}"]`).click();
            await expect(mapArea(page)).toHaveAttribute("data-active-layer", nonDefaultLayer.id);
            await expect
              .poll(() => new URL(page.url()).searchParams.get("layer"), { timeout: TIMEOUT })
              .toBe(nonDefaultLayer.id);
            expect(new URL(page.url()).searchParams.has("district")).toBe(false);

            await dialog(page).locator(`[data-layer="${defaultLayer}"]`).click();
            await expect(mapArea(page)).toHaveAttribute("data-active-layer", defaultLayer);
            await expect.poll(() => new URL(page.url()).searchParams.has("layer"), { timeout: TIMEOUT }).toBe(false);
          });

          test("a district deep link restores the overlay, layer, selection and focus return", async ({ page }) => {
            const params: Record<string, string> = { view: "map", domain: domain.id, district: deepLinkDistrict.id };
            if (deepLinkDistrict.layer !== defaultLayer) params.layer = deepLinkDistrict.layer;
            await page.goto(at(params));
            await expect(dialog(page)).toBeVisible({ timeout: TIMEOUT });
            await expect(dialog(page).locator("[data-district-row]").first()).toBeVisible({ timeout: TIMEOUT });

            await expect(mapArea(page)).toHaveAttribute("data-active-layer", deepLinkDistrict.layer, {
              timeout: TIMEOUT,
            });
            await expectSelectedDistrict(page, submap, deepLinkDistrict);
            expect(new URL(page.url()).searchParams.get("domain")).toBe(domain.id);

            await page.keyboard.press("Escape");
            await expect(dialog(page)).toHaveCount(0, { timeout: TIMEOUT });
            await expect(page.locator(`[data-open-submap="${domain.id}"]`)).toBeFocused({ timeout: TIMEOUT });
            const afterClose = new URL(page.url()).searchParams;
            expect(afterClose.has("submap")).toBe(false);
            expect(afterClose.has("district")).toBe(false);
            expect(afterClose.has("layer")).toBe(false);
          });

          for (const district of submap.districts) {
            test(`district ${district.id} is reachable by a map click and by the district list`, async ({ page }) => {
              await openOverlayFromInspector(page, at({ view: "map", domain: domain.id }), domain.id);
              await activateLayer(page, district.layer);

              if (district.tiny === true) {
                const marker = dialog(page).locator(`[data-marker="${district.id}"]`);
                await expect(marker).toBeVisible({ timeout: TIMEOUT });
                await marker.click();
              } else {
                await clickDistrictPath(page, district.id);
              }
              await expectSelectedDistrict(page, submap, district);

              await clearDistrictSelection(page);
              const row = dialog(page).locator(`[data-district-row="${district.id}"]`);
              await expect(row).toBeVisible({ timeout: TIMEOUT });
              await row.click();
              await expectSelectedDistrict(page, submap, district);
            });
          }
        });
      }
    }
  });
}
