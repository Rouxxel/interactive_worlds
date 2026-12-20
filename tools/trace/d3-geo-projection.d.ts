// Minimal local typings: d3-geo-projection ships none. Declare only what tools/trace uses.
declare module "d3-geo-projection" {
  import type { GeoProjection } from "d3-geo";

  export function geoRobinson(): GeoProjection;
  export function geoMollweide(): GeoProjection;
}
