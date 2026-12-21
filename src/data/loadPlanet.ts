// The only module that fetches world data: fetch -> parse -> validate -> check world rules -> rewind -> index.
import * as z from "zod/mini";
import { rewindForD3 } from "../geo/winding";
import { isWorldSlug, type WorldSlug } from "../worlds/registry";
import { DomainsFileSchema, PlanetFeatureCollectionSchema, SLUG_PATTERN, WorldManifestSchema } from "./schema";
import type { Domain, DomainsFile, PlanetData, WorldData, WorldManifest } from "./schema";

/** Old name of `WorldSlug`, kept with the `loadPlanet` alias until F-15. */
export type PlanetSlug = WorldSlug;
export type PlanetLoadErrorKind = "network" | "parse" | "schema";

export class PlanetLoadError extends Error {
  readonly kind: PlanetLoadErrorKind;

  constructor(kind: PlanetLoadErrorKind, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PlanetLoadError";
    this.kind = kind;
  }
}

async function fetchJson(url: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url);
  } catch (cause) {
    throw new PlanetLoadError("network", `Could not reach ${url}`, { cause });
  }
  if (!response.ok) {
    throw new PlanetLoadError("network", `Request for ${url} failed with HTTP ${response.status}`);
  }
  try {
    return await response.json();
  } catch (cause) {
    throw new PlanetLoadError("parse", `${url} is not valid JSON`, { cause });
  }
}

function validate<T>(schema: z.ZodMiniType<T>, data: unknown, url: string): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new PlanetLoadError("schema", `${url} does not match the data contract:\n${z.prettifyError(result.error)}`, {
      cause: result.error,
    });
  }
  return result.data;
}

function indexById(domains: Domain[], url: string): ReadonlyMap<string, Domain> {
  const byId = new Map<string, Domain>();
  for (const domain of domains) {
    if (byId.has(domain.id)) {
      throw new PlanetLoadError("schema", `${url} contains the domain id "${domain.id}" more than once`);
    }
    byId.set(domain.id, domain);
  }
  return byId;
}

function checkWorldRules(slug: WorldSlug, manifest: WorldManifest, file: DomainsFile, urls: { manifest: string; domains: string }): void {
  if (manifest.slug !== slug) {
    throw new PlanetLoadError("schema", `${urls.manifest} declares slug "${manifest.slug}", expected "${slug}"`);
  }
  if (file.planet !== slug) {
    throw new PlanetLoadError("schema", `${urls.domains} declares planet "${file.planet}", expected "${slug}"`);
  }
  if (file.domains.length !== manifest.legendSize) {
    throw new PlanetLoadError(
      "schema",
      `${urls.manifest} declares legendSize ${manifest.legendSize}, but ${urls.domains} lists ${file.domains.length} domains`,
    );
  }
  const seen = new Set<number>();
  for (const domain of file.domains) {
    if (domain.legendNumber > manifest.legendSize) {
      throw new PlanetLoadError(
        "schema",
        `${urls.domains}: "${domain.id}" has legendNumber ${domain.legendNumber}, above legendSize ${manifest.legendSize}`,
      );
    }
    if (seen.has(domain.legendNumber)) {
      throw new PlanetLoadError("schema", `${urls.domains} uses legendNumber ${domain.legendNumber} more than once`);
    }
    seen.add(domain.legendNumber);
  }
}

/** Resolves in a later task. */
function nextTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Loads and validates the world pack `public/data/<slug>/` (`world.json`, `domains.json`,
 * `map.geojson`). Rejects with a `PlanetLoadError` (ARCHITECTURE.md §5.3).
 */
export async function loadWorld(slug: WorldSlug): Promise<WorldData> {
  if (!isWorldSlug(slug) || !SLUG_PATTERN.test(slug)) {
    throw new PlanetLoadError("schema", `"${String(slug)}" is not a registered world`);
  }
  const base = `${import.meta.env.BASE_URL}data/${slug}/`;
  const manifestUrl = `${base}world.json`;
  const domainsUrl = `${base}domains.json`;
  const mapUrl = `${base}map.geojson`;

  const [manifestJson, domainsJson, mapJson] = await Promise.all([
    fetchJson(manifestUrl),
    fetchJson(domainsUrl),
    fetchJson(mapUrl),
  ]);
  const manifest = validate(WorldManifestSchema, manifestJson, manifestUrl);
  const domainsFile = validate(DomainsFileSchema, domainsJson, domainsUrl);
  checkWorldRules(slug, manifest, domainsFile, { manifest: manifestUrl, domains: domainsUrl });
  const { domains } = domainsFile;
  // Validating and rewinding the map are each a few ms of work; separate tasks keep the
  // main thread free in between (no single long task while the globe chunk still loads).
  await nextTask();
  const features = validate(PlanetFeatureCollectionSchema, mapJson, mapUrl);
  await nextTask();
  const rewound = rewindForD3(features);

  return {
    manifest,
    domains,
    byId: indexById(domains, domainsUrl),
    features: rewound,
  };
}

/** Thin alias of `loadWorld`, kept until its callers switch over (F-15). The data includes the manifest. */
export function loadPlanet(slug: PlanetSlug): Promise<PlanetData> {
  return loadWorld(slug);
}
