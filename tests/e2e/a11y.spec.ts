import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

/**
 * Keyboard and landmark checks (M4-06, PRD §4, AESTHETICS §8). Tabbing from the top of the page
 * reaches the header's search box, then the view toggle, then the domain list; picking a domain
 * moves focus into the inspector. Every focused control must draw a visible focus ring of at
 * least 2 px. The checks read the DOM only, never WebGL frames, so SwiftShader in CI stays fast.
 */

const TIMEOUT = 30_000;

/** Tab presses allowed before the search box is reached (the globe's DOM markers come first). */
const MAX_TABS_TO_SEARCH = 60;

test.use({ viewport: { width: 1440, height: 900 }, contextOptions: { reducedMotion: "reduce" } });

test.beforeEach(() => {
  // SwiftShader WebGL in CI is slow; the globe still boots behind every page load.
  test.setTimeout(90_000);
});

interface FocusInfo {
  /** Tag name, role and accessible label, for readable failure messages. */
  readonly description: string;
  /** The nearest landmark element around the focused control. */
  readonly landmark: "header" | "main" | "nav" | "aside" | "none";
  readonly role: string | null;
  readonly label: string | null;
  readonly domainId: string | null;
  /**
   * Width in CSS px of the visible focus ring. The view toggle's segments draw the ring on their
   * inner chip (`group-focus-visible`), not on the larger hit area, so the chip is measured there.
   */
  readonly ringWidth: number;
  readonly ringStyle: string;
}

/** Describes the focused element and its computed focus ring. */
function focused(page: Page): Promise<FocusInfo> {
  return page.evaluate(() => {
    const element = document.activeElement;
    if (!(element instanceof HTMLElement) || element === document.body) {
      return { description: "body", landmark: "none", role: null, label: null, domainId: null, ringWidth: 0, ringStyle: "none" };
    }
    const ringTarget =
      element.getAttribute("role") === "radio" && element.firstElementChild instanceof HTMLElement
        ? element.firstElementChild
        : element;
    const style = getComputedStyle(ringTarget);
    const landmark = element.closest("header, main, nav, aside");
    const role = element.getAttribute("role");
    const label = element.getAttribute("aria-label");
    return {
      description: `${element.tagName.toLowerCase()}[role=${role ?? "-"}][label=${label ?? element.textContent?.trim() ?? ""}]`,
      landmark: (landmark?.tagName.toLowerCase() ?? "none") as FocusInfo["landmark"],
      role,
      label,
      domainId: element.dataset.domainId ?? null,
      ringWidth: style.outlineStyle === "none" ? 0 : Number.parseFloat(style.outlineWidth),
      ringStyle: style.outlineStyle,
    };
  });
}

function expectVisibleRing(info: FocusInfo): void {
  expect(info.ringStyle, `${info.description} has no focus outline`).not.toBe("none");
  expect(info.ringWidth, `${info.description} focus outline is thinner than 2 px`).toBeGreaterThanOrEqual(2);
}

async function tab(page: Page): Promise<FocusInfo> {
  await page.keyboard.press("Tab");
  const info = await focused(page);
  expectVisibleRing(info);
  return info;
}

async function openApp(page: Page, path = "/"): Promise<void> {
  await page.goto(path);
  // The domain list and inspector mount once the boot overlay is gone.
  await expect(page.getByRole("navigation", { name: "Domains" })).toBeVisible({ timeout: TIMEOUT });
  await expect(page.locator('main [role="status"]')).toHaveCount(0, { timeout: TIMEOUT });
}

test("landmarks: banner, main, the Domains navigation and the inspector complementary", async ({ page }) => {
  await openApp(page, "/?domain=doomstadt");

  await expect(page.getByRole("banner")).toHaveCount(1);
  await expect(page.getByRole("banner").getByRole("heading", { level: 1 })).toContainText("BATTLEWORLD");
  await expect(page.getByRole("main")).toHaveCount(1);
  await expect(page.getByRole("main")).toHaveAccessibleName("Battleworld view");
  await expect(page.getByRole("navigation", { name: "Domains" })).toHaveCount(1);

  const inspector = page.getByRole("complementary");
  await expect(inspector).toHaveCount(1);
  await expect(inspector).toHaveAccessibleName(/doomstadt/i, { timeout: TIMEOUT });
  await expect(inspector.getByRole("heading", { level: 2 })).toHaveText(/doomstadt/i);
});

test("tab order header → search → view toggle → domain list → inspector, each with a visible focus ring", async ({ page }) => {
  await openApp(page);

  // Everything before the search box (the globe's focusable markers inside main) also needs a ring.
  let info = await tab(page);
  for (let presses = 1; info.role !== "combobox" && presses < MAX_TABS_TO_SEARCH; presses++) {
    expect(info.landmark, `${info.description} is focusable before the header`).toBe("main");
    info = await tab(page);
  }

  // Header: the search box, then the checked segment of the view toggle (a roving tabindex).
  expect(info).toMatchObject({ landmark: "header", role: "combobox", label: "Search domains" });
  info = await tab(page);
  expect(info).toMatchObject({ landmark: "header", role: "radio" });
  await expect(page.getByRole("radio", { name: "GLOBE" })).toBeFocused();

  // Domain list: the collapse toggle, the filter, then the first row.
  info = await tab(page);
  expect(info).toMatchObject({ landmark: "nav", label: "Domain list" });
  info = await tab(page);
  expect(info).toMatchObject({ landmark: "nav", label: "Filter domains" });
  info = await tab(page);
  expect(info.landmark).toBe("nav");
  const domainId = info.domainId;
  expect(domainId, "the first row after the filter is a domain button").not.toBeNull();

  // Picking the row moves focus to the inspector title; Tab then reaches its close button.
  await page.keyboard.press("Enter");
  const inspector = page.getByRole("complementary");
  await expect(inspector.getByRole("heading", { level: 2 })).toBeFocused({ timeout: TIMEOUT });
  expect(new URL(page.url()).searchParams.get("domain")).toBe(domainId);
  info = await focused(page);
  expect(info.landmark).toBe("aside");
  expectVisibleRing(info);
  info = await tab(page);
  expect(info).toMatchObject({ landmark: "aside", label: "Close inspector" });
});

test("arrow keys move the view toggle's focus ring with the selection", async ({ page }) => {
  await openApp(page);
  const globe = page.getByRole("radio", { name: "GLOBE" });
  const map = page.getByRole("radio", { name: "MAP" });

  // Reach the toggle by keyboard so :focus-visible applies, then step to MAP.
  await page.getByRole("combobox", { name: "Search domains" }).focus();
  await page.keyboard.press("Tab");
  await expect(globe).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(map).toBeFocused();
  await expect(map).toHaveAttribute("aria-checked", "true");
  expectVisibleRing(await focused(page));
});
