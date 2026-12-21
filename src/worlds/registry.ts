// The world registry (ARCHITECTURE.md §5.2). A world exists only if it is listed here: there is
// no runtime discovery. Adding a world adds its slug to `WORLDS` and its name to `WORLD_NAMES`.

export const WORLDS = ["battleworld"] as const;

export type WorldSlug = (typeof WORLDS)[number];

/**
 * The display name of every registered world, shown in the world switcher's menu without
 * fetching each `world.json`. Each value equals that world's `world.json` `name`
 * (src/worlds/registry.test.ts checks this).
 */
export const WORLD_NAMES: Readonly<Record<WorldSlug, string>> = {
  battleworld: "Battleworld",
};

export const DEFAULT_WORLD: WorldSlug = "battleworld";

/** True when `slug` names a registered world. */
export function isWorldSlug(slug: string): slug is WorldSlug {
  return (WORLDS as readonly string[]).includes(slug);
}
