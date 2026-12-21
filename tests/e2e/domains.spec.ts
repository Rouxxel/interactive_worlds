import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { DEFAULT_WORLD, WORLDS } from "../../src/worlds/registry.ts";

/**
 * Every domain of every registered world end to end (M4-03, F-17): for each domain in the
 * world's data pack, the globe deep link, a keyboard-only pick from the domain list, and the map
 * deep link. The default world is addressed without `?world=` (ARCHITECTURE.md §5.4), every other
 * world with `?world=<slug>`. The checks wait only for the DOM (inspector title, URL), never for
 * WebGL frames, so SwiftShader in CI stays fast.
 */

interface DomainEntry {
  readonly id: string;
  readonly name: string;
}

function readPack<T>(slug: string, file: string): T {
  return JSON.parse(readFileSync(new URL(`../../public/data/${slug}/${file}`, import.meta.url), "utf8")) as T;
}

const TIMEOUT = 30_000;

test.describe.configure({ mode: "parallel" });

test.use({ viewport: { width: 1440, height: 900 }, contextOptions: { reducedMotion: "reduce" } });

test.beforeEach(() => {
  // SwiftShader WebGL in CI is slow; the globe still boots behind every page load.
  test.setTimeout(90_000);
});

function inspectorTitle(page: Page) {
  return page.getByRole("complementary").getByRole("heading", { level: 2 });
}

for (const slug of WORLDS) {
  const legendSize = readPack<{ legendSize: number }>(slug, "world.json").legendSize;
  const domains: readonly DomainEntry[] = readPack<{ domains: DomainEntry[] }>(slug, "domains.json").domains.map(
    ({ id, name }) => ({ id, name }),
  );
  /** Path plus query for this world; `params` are appended after `world` (absent for the default world). */
  const at = (params: Record<string, string> = {}) => {
    const query = new URLSearchParams(slug === DEFAULT_WORLD ? params : { world: slug, ...params }).toString();
    return query ? `/?${query}` : "/";
  };

  test.describe(`${slug}`, () => {
    test(`the data pack lists legendSize (${legendSize}) domains`, () => {
      expect(domains).toHaveLength(legendSize);
    });

    for (const { id, name } of domains) {
      test.describe(`${id}`, () => {
        test(`${at({ domain: id })} opens the inspector titled "${name}"`, async ({ page }) => {
          await page.goto(at({ domain: id }));
          await expect(inspectorTitle(page)).toHaveText(name, { timeout: TIMEOUT });
          expect(new URL(page.url()).searchParams.get("domain")).toBe(id);
        });

        test(`on ${at()}, picking "${name}" from the domain list with the keyboard writes ?domain=${id}`, async ({
          page,
        }) => {
          await page.goto(at());
          const list = page.getByRole("navigation", { name: "Domains" });
          await expect(list.getByRole("button", { name: "Domain list" })).toHaveAttribute("aria-expanded", "true", {
            timeout: TIMEOUT,
          });
          const filter = list.getByRole("textbox", { name: "Filter domains" });
          await filter.focus();
          await page.keyboard.type(name);
          const row = list.locator(`button[data-domain-id="${id}"]`);
          await expect(row).toBeVisible({ timeout: TIMEOUT });

          // Tab from the filter through the matching rows until the wanted one has focus.
          const rowCount = await list.locator("button[data-domain-id]").count();
          for (let step = 0; step < rowCount; step += 1) {
            await page.keyboard.press("Tab");
            if (await row.evaluate((element) => element === document.activeElement)) break;
          }
          await expect(row).toBeFocused();
          await page.keyboard.press("Enter");

          await expect.poll(() => new URL(page.url()).searchParams.get("domain"), { timeout: TIMEOUT }).toBe(id);
          await expect(row).toHaveAttribute("aria-current", "true");
          await expect(inspectorTitle(page)).toHaveText(name, { timeout: TIMEOUT });
        });

        test(`${at({ domain: id, view: "map" })} opens the inspector titled "${name}"`, async ({ page }) => {
          await page.goto(at({ domain: id, view: "map" }));
          await expect(inspectorTitle(page)).toHaveText(name, { timeout: TIMEOUT });
          await expect(page.getByRole("radio", { name: "MAP" })).toHaveAttribute("aria-checked", "true");
          const params = new URL(page.url()).searchParams;
          expect(params.get("domain")).toBe(id);
          expect(params.get("view")).toBe("map");
        });
      });
    }

    test(`${at({ domain: "not-a-domain" })} loads without the inspector and drops the domain parameter`, async ({
      page,
    }) => {
      await page.goto(at({ domain: "not-a-domain" }));
      // The list rows render once the data pack has loaded, so the unknown id has been resolved by then.
      await expect(page.getByRole("navigation", { name: "Domains" }).locator("button[data-domain-id]")).toHaveCount(
        domains.length,
        { timeout: TIMEOUT },
      );
      await expect.poll(() => new URL(page.url()).searchParams.has("domain"), { timeout: TIMEOUT }).toBe(false);
      await expect(page.getByRole("complementary")).toHaveCount(0);
    });
  });
}
