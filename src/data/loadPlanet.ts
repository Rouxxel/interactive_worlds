// The only module that fetches planet data: fetch -> parse -> validate -> rewind -> index.
import * as z from "zod/mini";
import { rewindForD3 } from "../geo/winding";
import { DomainsFileSchema, PlanetFeatureCollectionSchema, SLUG_PATTERN } from "./schema";
import type { Domain, PlanetData } from "./schema";

export type PlanetSlug = "battleworld";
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

/** Loads and validates `public/data/<slug>/`. Rejects with a `PlanetLoadError`. */
export async function loadPlanet(slug: PlanetSlug): Promise<PlanetData> {
  if (!SLUG_PATTERN.test(slug)) {
    throw new PlanetLoadError("schema", `"${slug}" is not a valid planet slug`);
  }
  const base = `${import.meta.env.BASE_URL}data/${slug}/`;
  const domainsUrl = `${base}domains.json`;
  const mapUrl = `${base}map.geojson`;

  const [domainsJson, mapJson] = await Promise.all([fetchJson(domainsUrl), fetchJson(mapUrl)]);
  const { domains } = validate(DomainsFileSchema, domainsJson, domainsUrl);
  const features = validate(PlanetFeatureCollectionSchema, mapJson, mapUrl);

  return {
    domains,
    byId: indexById(domains, domainsUrl),
    features: rewindForD3(features),
  };
}
