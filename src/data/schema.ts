// Data contract for a world data pack (ARCHITECTURE.md §3 and §5). The zod schemas are
// authoritative; the exported types are inferred from them. The schemas are generic over
// worlds: per-world rules (slug match, legend size) are enforced by `loadWorld`.
import * as z from "zod/mini";
import type { FeatureCollection } from "geojson";

export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const COLOR_PATTERN = /^#[0-9a-f]{6}$/;

const slug = z.string().check(z.regex(SLUG_PATTERN));
const nonEmptyString = z.string().check(z.minLength(1));

export const DomainKindSchema = z.enum(["region", "wall"]);
export const LoreStatusSchema = z.enum(["unverified", "verified"]);

export const LatLonSchema = z.object({
  lat: z.number().check(z.gte(-90), z.lte(90)),
  lon: z.number().check(z.gte(-180), z.lte(180)),
});

export const DomainSchema = z.object({
  id: slug,
  /** 1..`WorldManifest.legendSize`; the upper bound is checked per world by `loadWorld`. */
  legendNumber: z.int().check(z.gte(1)),
  name: nonEmptyString,
  kind: DomainKindSchema,
  ruler: z.optional(nonEmptyString),
  sourceUniverse: z.optional(nonEmptyString),
  summary: nonEmptyString,
  tags: z.array(nonEmptyString),
  color: z.string().check(z.regex(COLOR_PATTERN)),
  center: LatLonSchema,
  /** Optional lore: the domain's best-known figures, shown by the inspector when present. */
  notableCharacters: z.optional(z.array(nonEmptyString)),
  notableLocations: z.optional(z.array(nonEmptyString)),
  tiny: z.optional(z.boolean()),
  loreStatus: LoreStatusSchema,
  /** True <=> `submaps/<id>/` exists in the pack (ARCHITECTURE.md §6.1); absent = no sub-map. */
  submap: z.optional(z.boolean()),
});

export const DomainsFileSchema = z.object({
  /** The world slug; equals the pack's folder name (checked by `loadWorld`). */
  planet: slug,
  version: z.literal(1),
  domains: z.array(DomainSchema),
});

// --- world.json (ARCHITECTURE.md §5.1) ---

export const ViewKindSchema = z.enum(["globe", "map"]);

/** A region named in the lore but without geometry: listed as text only, never selectable. */
export const RumouredRegionSchema = z.object({ name: nonEmptyString, summary: nonEmptyString });

export const WorldManifestSchema = z.object({
  slug,
  name: nonEmptyString,
  title: nonEmptyString,
  bootLine: nonEmptyString,
  universe: nonEmptyString,
  legendSize: z.int().check(z.gte(1)),
  defaultView: ViewKindSchema,
  theme: slug,
  credits: nonEmptyString,
  /** Optional 2D map projection hints; absent = the geoNaturalEarth1 defaults. */
  projection: z.optional(z.record(z.string(), z.unknown())),
  /** Optional lore-only regions with no map geometry (the domain list's "Rumoured regions" group). */
  rumouredRegions: z.optional(z.array(RumouredRegionSchema)),
});

// --- map.geojson (RFC 7946, coordinates [lon, lat] in degrees) ---

const PositionSchema = z.tuple(
  [z.number().check(z.gte(-180), z.lte(180)), z.number().check(z.gte(-90), z.lte(90))],
  z.number(),
);
const LinearRingSchema = z.array(PositionSchema).check(z.minLength(4));
const LineCoordsSchema = z.array(PositionSchema).check(z.minLength(2));
const PolygonCoordsSchema = z.array(LinearRingSchema).check(z.minLength(1));

export const PolygonSchema = z.object({ type: z.literal("Polygon"), coordinates: PolygonCoordsSchema });
export const MultiPolygonSchema = z.object({
  type: z.literal("MultiPolygon"),
  coordinates: z.array(PolygonCoordsSchema).check(z.minLength(1)),
});
export const LineStringSchema = z.object({ type: z.literal("LineString"), coordinates: LineCoordsSchema });
export const MultiLineStringSchema = z.object({
  type: z.literal("MultiLineString"),
  coordinates: z.array(LineCoordsSchema).check(z.minLength(1)),
});

const AreaGeometrySchema = z.union([PolygonSchema, MultiPolygonSchema]);
const LineGeometrySchema = z.union([LineStringSchema, MultiLineStringSchema]);

/** Claimed land: `id` is the matching `Domain.id`. */
export const RegionFeatureSchema = z.object({
  type: z.literal("Feature"),
  id: slug,
  properties: z.object({ kind: z.literal("region") }),
  geometry: AreaGeometrySchema,
});

/** The Shield. Walls may be LineString/MultiLineString (the classic line) or Polygon/MultiPolygon (a filled band). */
export const WallFeatureSchema = z.object({
  type: z.literal("Feature"),
  id: slug,
  properties: z.object({ kind: z.literal("wall") }),
  geometry: z.union([LineGeometrySchema, AreaGeometrySchema]),
});

/** Land with no legend number: id `unclaimed-<n>`, no `domains.json` entry. */
export const UnclaimedFeatureSchema = z.object({
  type: z.literal("Feature"),
  id: z.string().check(z.regex(/^unclaimed-[0-9]+$/)),
  properties: z.object({ kind: z.literal("unclaimed") }),
  geometry: AreaGeometrySchema,
});

export const PlanetFeatureSchema = z.union([RegionFeatureSchema, WallFeatureSchema, UnclaimedFeatureSchema]);

export const PlanetFeatureCollectionSchema = z.object({
  type: z.literal("FeatureCollection"),
  features: z.array(PlanetFeatureSchema),
});

export type ViewKind = z.infer<typeof ViewKindSchema>;
export type WorldManifest = z.infer<typeof WorldManifestSchema>;
export type RumouredRegion = z.infer<typeof RumouredRegionSchema>;
export type DomainKind = z.infer<typeof DomainKindSchema>;
export type LoreStatus = z.infer<typeof LoreStatusSchema>;
export type Domain = z.infer<typeof DomainSchema>;
export type DomainsFile = z.infer<typeof DomainsFileSchema>;
export type FeatureKind = PlanetFeature["properties"]["kind"];
export type RegionFeature = z.infer<typeof RegionFeatureSchema>;
export type WallFeature = z.infer<typeof WallFeatureSchema>;
export type UnclaimedFeature = z.infer<typeof UnclaimedFeatureSchema>;
export type PlanetFeature = z.infer<typeof PlanetFeatureSchema>;
export type PlanetFeatureCollection = z.infer<typeof PlanetFeatureCollectionSchema>;

export interface PlanetData {
  domains: Domain[];
  byId: ReadonlyMap<string, Domain>;
  /** Rewound to d3 spherical winding (see `geo/winding.ts`). */
  features: FeatureCollection;
}

/** A loaded world: its manifest plus the planet data (ARCHITECTURE.md §5.3). */
export interface WorldData extends PlanetData {
  manifest: WorldManifest;
}

// --- Sub-maps (ARCHITECTURE.md §6): submaps/<domain-id>/submap.json and map.geojson ---

export const SubmapLayerSchema = z.object({
  /** Unique within the sub-map; the first layer is the default. */
  id: slug,
  /** Toggle label, e.g. "SURFACE". */
  name: nonEmptyString,
});

export const DistrictSchema = z.object({
  /** Unique within the sub-map; equals its feature id. */
  id: slug,
  name: nonEmptyString,
  /** A `SubmapLayer.id` of this sub-map (checked by `loadSubmap`). */
  layer: slug,
  universe: z.optional(nonEmptyString),
  summary: nonEmptyString,
  tags: z.optional(z.array(nonEmptyString)),
  color: z.string().check(z.regex(COLOR_PATTERN)),
  loreStatus: LoreStatusSchema,
  /** Only for districts under 2 % of their layer's area (checked by the integrity suite). */
  tiny: z.optional(z.boolean()),
});

export const SubmapFileSchema = z.object({
  /** Equals the folder name and a `Domain.id` with `submap: true`. */
  domainId: slug,
  /** Breadcrumb name, e.g. "Manhattan". */
  name: nonEmptyString,
  layers: z.array(SubmapLayerSchema).check(z.minLength(1)),
  districts: z.array(DistrictSchema).check(z.minLength(1)),
});

/** Sub-map geometry is planar (§6.3): unitless [x, y] in a 0–1000 box, y pointing down. */
const PlanarCoord = z.number().check(z.gte(0), z.lte(1000));
const PlanarPositionSchema = z.tuple([PlanarCoord, PlanarCoord]);
const PlanarRingSchema = z.array(PlanarPositionSchema).check(z.minLength(4));
const PlanarPolygonCoordsSchema = z.array(PlanarRingSchema).check(z.minLength(1));

export const PlanarPolygonSchema = z.object({ type: z.literal("Polygon"), coordinates: PlanarPolygonCoordsSchema });
export const PlanarMultiPolygonSchema = z.object({
  type: z.literal("MultiPolygon"),
  coordinates: z.array(PlanarPolygonCoordsSchema).check(z.minLength(1)),
});
const PlanarAreaGeometrySchema = z.union([PlanarPolygonSchema, PlanarMultiPolygonSchema]);

/** One district: `id` is the `District.id`. */
export const DistrictFeatureSchema = z.object({
  type: z.literal("Feature"),
  id: slug,
  properties: z.object({ kind: z.literal("district"), layer: slug }),
  geometry: PlanarAreaGeometrySchema,
});

/** Optional footprint of one layer: `id` is `outline-<layer-id>`. */
export const OutlineFeatureSchema = z.object({
  type: z.literal("Feature"),
  id: z.string().check(z.regex(/^outline-[a-z0-9]+(-[a-z0-9]+)*$/)),
  properties: z.object({ kind: z.literal("outline"), layer: slug }),
  geometry: PlanarAreaGeometrySchema,
});

export const SubmapFeatureSchema = z.union([DistrictFeatureSchema, OutlineFeatureSchema]);

export const SubmapGeoSchema = z.object({
  type: z.literal("FeatureCollection"),
  features: z.array(SubmapFeatureSchema),
});

export type SubmapLayer = z.infer<typeof SubmapLayerSchema>;
export type District = z.infer<typeof DistrictSchema>;
export type SubmapFile = z.infer<typeof SubmapFileSchema>;
export type DistrictFeature = z.infer<typeof DistrictFeatureSchema>;
export type OutlineFeature = z.infer<typeof OutlineFeatureSchema>;
export type SubmapFeature = z.infer<typeof SubmapFeatureSchema>;
export type SubmapGeo = z.infer<typeof SubmapGeoSchema>;

/** A loaded sub-map (§6.4): the file plus its districts by id and its planar features, as authored. */
export interface SubmapData extends SubmapFile {
  byId: ReadonlyMap<string, District>;
  features: FeatureCollection;
}
