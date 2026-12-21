import { createContext, useContext } from "react";
import type { WorldManifest } from "../data/schema.ts";

/**
 * The loaded world's manifest (ARCHITECTURE.md §5.4). `App` provides it around the whole shell,
 * header and boot overlay included; it is `null` until the world has loaded (or when it failed),
 * so readers fall back to generic, world-neutral wording. Kept apart from `PlanetDataContext`
 * because the chrome needs it while the planet data is still absent.
 */
export const WorldManifestContext = createContext<WorldManifest | null>(null);

/** The loaded world's manifest, or `null` before the world has loaded. */
export function useWorldManifest(): WorldManifest | null {
  return useContext(WorldManifestContext);
}
