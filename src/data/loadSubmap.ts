// Lazy loader for one domain's sub-map (ARCHITECTURE.md §6.4): fetch -> validate -> check the
// id and layer contract -> index. Fetched the first time a sub-map opens, never at app start,
// and cached per world and domain. The id and layer checks are pure and exported, so the
// integrity suite (worldIntegrity.ts) runs exactly the same rules on every shipped sub-map.
import type { FeatureCollection } from "geojson";
import { fetchJson, PlanetLoadError, validate } from "./loadPlanet";
import { SubmapFileSchema, SubmapGeoSchema } from "./schema";
import type { District, SubmapData, SubmapFeature, SubmapFile, WorldData } from "./schema";

function duplicates(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) out.add(value);
    seen.add(value);
  }
  return [...out];
}

/**
 * Id rules: `submap.json` names the requested domain; district ids and district feature ids
 * are each unique and are the same set. Returns the violations (empty = pass).
 */
export function submapIdViolations(domainId: string, file: SubmapFile, features: readonly SubmapFeature[]): string[] {
  const out: string[] = [];
  if (file.domainId !== domainId) out.push(`submap.json domainId "${file.domainId}" is not "${domainId}"`);
  const districtIds = file.districts.map((d) => d.id);
  const featureIds = features.filter((f) => f.properties.kind === "district").map((f) => f.id);
  for (const id of duplicates(districtIds)) out.push(`duplicate district id ${id}`);
  for (const id of duplicates(features.map((f) => f.id))) out.push(`duplicate feature id ${id}`);
  const featureSet = new Set(featureIds);
  const districtSet = new Set(districtIds);
  for (const id of districtSet) if (!featureSet.has(id)) out.push(`district ${id} has no feature`);
  for (const id of featureSet) if (!districtSet.has(id)) out.push(`feature ${id} has no district`);
  return out;
}

/**
 * Layer rules: layer ids are unique; every district, district feature and outline names a
 * layer of the sub-map; a district feature's layer is its district's; an outline's id is
 * `outline-<layer>`. Returns the violations (empty = pass).
 */
export function submapLayerViolations(file: SubmapFile, features: readonly SubmapFeature[]): string[] {
  const out: string[] = [];
  const layerIds = file.layers.map((l) => l.id);
  for (const id of duplicates(layerIds)) out.push(`duplicate layer id ${id}`);
  const layers = new Set(layerIds);
  const layerOf = new Map(file.districts.map((d) => [d.id, d.layer]));
  for (const district of file.districts) {
    if (!layers.has(district.layer)) out.push(`district ${district.id} names unknown layer ${district.layer}`);
  }
  for (const feature of features) {
    const { kind, layer } = feature.properties;
    if (!layers.has(layer)) out.push(`${kind} feature ${feature.id} names unknown layer ${layer}`);
    if (kind === "outline" && feature.id !== `outline-${layer}`) {
      out.push(`outline feature ${feature.id} is not named outline-${layer}`);
    }
    const districtLayer = layerOf.get(feature.id);
    if (kind === "district" && districtLayer !== undefined && districtLayer !== layer) {
      out.push(`district feature ${feature.id} is on layer ${layer}, its district on ${districtLayer}`);
    }
  }
  return out;
}

const cache = new WeakMap<WorldData, Map<string, Promise<SubmapData>>>();

async function fetchSubmap(world: WorldData, domainId: string): Promise<SubmapData> {
  const domain = world.byId.get(domainId);
  if (!domain) {
    throw new PlanetLoadError("schema", `"${domainId}" is not a domain of ${world.manifest.slug}`);
  }
  if (domain.submap !== true) {
    throw new PlanetLoadError("schema", `"${domainId}" has no sub-map (submap: true is not set)`);
  }
  const base = `${import.meta.env.BASE_URL}data/${world.manifest.slug}/submaps/${domainId}/`;
  const fileUrl = `${base}submap.json`;
  const mapUrl = `${base}map.geojson`;
  const [fileJson, mapJson] = await Promise.all([fetchJson(fileUrl), fetchJson(mapUrl)]);
  const file = validate(SubmapFileSchema, fileJson, fileUrl);
  const geo = validate(SubmapGeoSchema, mapJson, mapUrl);
  const violations = [...submapIdViolations(domainId, file, geo.features), ...submapLayerViolations(file, geo.features)];
  if (violations.length > 0) {
    throw new PlanetLoadError("schema", `${base} breaks the sub-map contract:\n${violations.join("\n")}`);
  }
  const byId = new Map<string, District>(file.districts.map((d) => [d.id, d]));
  return { ...file, byId, features: geo as FeatureCollection };
}

/**
 * Loads the sub-map `public/data/<slug>/submaps/<domainId>/` of a loaded world. Cached per
 * world and domain; a failed load is not cached, so a retry fetches again. Rejects with a
 * `PlanetLoadError` (ARCHITECTURE.md §6.4).
 */
export function loadSubmap(world: WorldData, domainId: string): Promise<SubmapData> {
  const byDomain = cache.get(world) ?? new Map<string, Promise<SubmapData>>();
  cache.set(world, byDomain);
  const cached = byDomain.get(domainId);
  if (cached) return cached;
  const pending = fetchSubmap(world, domainId);
  byDomain.set(domainId, pending);
  pending.catch(() => {
    if (byDomain.get(domainId) === pending) byDomain.delete(domainId);
  });
  return pending;
}
