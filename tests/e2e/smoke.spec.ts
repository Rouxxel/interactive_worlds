import { expect, test } from "@playwright/test";

test("home page responds 200 and renders the main landmark", async ({ page }) => {
  const response = await page.goto("/");
  expect(response?.status()).toBe(200);
  await expect(page.locator("main")).toBeVisible();
});

test("globe view renders a visible canvas inside main", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("main canvas")).toBeVisible();
});
