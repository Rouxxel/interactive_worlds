import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

/**
 * Every domain end to end (M4-03): for each of the 41 domains in the data pack, the globe deep
 * link, a keyboard-only pick from the domain list, and the map deep link. The checks wait only
 * for the DOM (inspector title, URL), never for WebGL frames, so SwiftShader in CI stays fast.
 */

interface DomainEntry {
  readonly id: string;
  readonly name: string;
}

const DOMAINS: readonly DomainEntry[] = (
  JSON.parse(readFileSync(new URL("../../public/data/battleworld/domains.json", import.meta.url), "utf8")) as {
    domains: DomainEntry[];
  }
).domains.map(({ id, name }) => ({ id, name }));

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

test("the data pack lists 41 domains", () => {
  expect(DOMAINS).toHaveLength(41);
});

for (const { id, name } of DOMAINS) {
  test.describe(`${id}`, () => {
    test(`/?domain=${id} opens the inspector titled "${name}"`, async ({ page }) => {
      await page.goto(`/?domain=${encodeURIComponent(id)}`);
      await expect(inspectorTitle(page)).toHaveText(name, { timeout: TIMEOUT });
      expect(new URL(page.url()).searchParams.get("domain")).toBe(id);
    });

    test(`on /, picking "${name}" from the domain list with the keyboard writes ?domain=${id}`, async ({ page }) => {
      await page.goto("/");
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

    test(`/?domain=${id}&view=map opens the inspector titled "${name}"`, async ({ page }) => {
      await page.goto(`/?domain=${encodeURIComponent(id)}&view=map`);
      await expect(inspectorTitle(page)).toHaveText(name, { timeout: TIMEOUT });
      await expect(page.getByRole("radio", { name: "MAP" })).toHaveAttribute("aria-checked", "true");
      const params = new URL(page.url()).searchParams;
      expect(params.get("domain")).toBe(id);
      expect(params.get("view")).toBe("map");
    });
  });
}

test("/?domain=not-a-domain loads without the inspector and drops the domain parameter", async ({ page }) => {
  await page.goto("/?domain=not-a-domain");
  // The list rows render once the data pack has loaded, so the unknown id has been resolved by then.
  await expect(page.getByRole("navigation", { name: "Domains" }).locator("button[data-domain-id]")).toHaveCount(
    DOMAINS.length,
    { timeout: TIMEOUT },
  );
  await expect.poll(() => new URL(page.url()).searchParams.has("domain"), { timeout: TIMEOUT }).toBe(false);
  await expect(page.getByRole("complementary")).toHaveCount(0);
});
