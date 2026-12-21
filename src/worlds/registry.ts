// The world registry (ARCHITECTURE.md §5.2). A world exists only if it is listed here: there is
// no runtime discovery. Adding a world adds exactly one entry to `WORLDS`.

export const WORLDS = ["battleworld"] as const;

export type WorldSlug = (typeof WORLDS)[number];

export const DEFAULT_WORLD: WorldSlug = "battleworld";

/** True when `slug` names a registered world. */
export function isWorldSlug(slug: string): slug is WorldSlug {
  return (WORLDS as readonly string[]).includes(slug);
}
