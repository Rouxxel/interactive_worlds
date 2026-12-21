// Per-world themes (ARCHITECTURE.md §5.5). The tests import the CSS as text (`?raw`; vitest.config.ts
// opts src/index.css and src/themes/*.css out of Vitest's CSS stubbing) and let jsdom's cascade
// resolve the custom properties on `<html>`.
import { afterEach, describe, expect, it } from "vitest";
import indexHtml from "../../index.html?raw";
import { WorldManifestSchema } from "../data/schema.ts";
import indexCss from "../index.css?raw";
import { DEFAULT_WORLD, WORLDS } from "../worlds/registry.ts";

const THEME_FILES = import.meta.glob<string>("./*.css", { query: "?raw", import: "default", eager: true });
const MANIFESTS = import.meta.glob<string>("../../public/data/*/world.json", { query: "?raw", import: "default", eager: true });
const SPECS = import.meta.glob<string>("../../documentation/specs/worlds/*/AESTHETICS.md", {
  query: "?raw",
  import: "default",
  eager: true,
});

function file(files: Record<string, string>, key: string): string {
  const text = files[key];
  if (text === undefined || text === "") throw new Error(`Missing or empty ${key}`);
  return text;
}

/** The `@theme static { … }` block of `src/index.css` (it contains no nested braces). */
function themeBlock(): string {
  const match = /@theme static \{([^}]*)\}/.exec(indexCss);
  if (match === null) throw new Error("src/index.css has no @theme static block");
  return match[1];
}

/** `--name: value;` declarations of a CSS body, comments removed, wildcards (`--color-*`) skipped. */
function declarations(body: string): Map<string, string> {
  const map = new Map<string, string>();
  const clean = body.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const match of clean.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) map.set(match[1], match[2].trim());
  return map;
}

/** Token names whose value each theme supplies: colours and font families. */
const THEMED = [...declarations(themeBlock()).keys()].filter((name) => /^--(color|font)-/.test(name));

/** `token → value` rows of the colour tables in a world's AESTHETICS.md (`| \`bg\` | \`#0a0a0a\` | …`). */
function specColours(slug: string): Map<string, string> {
  const spec = file(SPECS, `../../documentation/specs/worlds/${slug}/AESTHETICS.md`);
  const map = new Map<string, string>();
  for (const match of spec.matchAll(/^\| `([a-z0-9-]+)` \| `(#[0-9a-f]{6,8})` \|/gim)) {
    map.set(`--color-${match[1]}`, match[2].toLowerCase());
  }
  return map;
}

function themeOf(slug: string): string {
  return WorldManifestSchema.parse(JSON.parse(file(MANIFESTS, `../../public/data/${slug}/world.json`))).theme;
}

/** Installs the neutral defaults (as Tailwind emits them on :root) and every theme file. */
function installStyles(): void {
  const defaults = document.createElement("style");
  defaults.textContent = `:root { ${themeBlock().replace(/--[a-z-]+-\*\s*:\s*initial;/g, "")} }`;
  document.head.append(defaults);
  for (const theme of new Set(WORLDS.map(themeOf))) {
    const style = document.createElement("style");
    style.textContent = file(THEME_FILES, `./${theme}.css`).replace(/@import[^;]+;/g, "");
    document.head.append(style);
  }
}

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

afterEach(() => {
  document.head.innerHTML = "";
  delete document.documentElement.dataset.world;
});

describe("world themes", () => {
  it("declares the colour and font token names in index.css", () => {
    expect(THEMED.length).toBeGreaterThan(30);
    expect(THEMED).toContain("--color-bg");
    expect(THEMED).toContain("--color-domain-12");
    expect(THEMED).toContain("--font-display");
  });

  it.each(WORLDS)("imports a theme file for %s that is scoped to its slug", (slug) => {
    const theme = themeOf(slug);
    expect(indexCss).toContain(`@import "./themes/${theme}.css";`);
    expect(file(THEME_FILES, `./${theme}.css`)).toContain(`[data-world="${slug}"]`);
  });

  it.each(WORLDS)("overrides every themed token, and only declared token names, for %s", (slug) => {
    installStyles();
    document.documentElement.dataset.world = slug;
    const css = file(THEME_FILES, `./${themeOf(slug)}.css`);
    for (const name of declarations(css).keys()) expect(THEMED, `${name} is not an index.css token`).toContain(name);
    for (const name of THEMED) expect(token(name), name).not.toBe("");
    expect(THEMED.filter((name) => !declarations(css).has(name)), "tokens left at the neutral default").toEqual([]);
  });

  it('resolves the tokens to the Battleworld values under data-world="battleworld"', () => {
    installStyles();
    const spec = specColours("battleworld");
    expect(spec.size).toBe(THEMED.filter((name) => name.startsWith("--color-")).length);

    // Without the attribute the neutral defaults apply…
    expect(token("--color-accent")).not.toBe("#e10600");
    // …and under it every colour is the spec value.
    document.documentElement.dataset.world = "battleworld";
    for (const [name, value] of spec) expect(token(name).toLowerCase(), name).toBe(value);
    expect(token("--font-display")).toMatch(/^"Rajdhani"/);
    expect(token("--font-mono")).toMatch(/^"JetBrains Mono"/);
  });

  it("themes the page with the default world before any script runs", () => {
    expect(indexHtml).toContain(`<html lang="en" data-world="${DEFAULT_WORLD}">`);
  });
});
