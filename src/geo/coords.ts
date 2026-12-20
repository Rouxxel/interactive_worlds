// Conversions between geographic coordinates (degrees), 3D positions on a sphere and
// texture UVs. The layout matches three's default `SphereGeometry` (phiStart = 0,
// phiLength = 2π, thetaStart = 0, thetaLength = π) so that an equirectangular texture
// with lon -180 at u = 0 and lat 90 at v = 1 wraps the sphere correctly. Three's
// vertices are x = -r·cos(φ)·sin(θ), y = r·cos(θ), z = r·sin(φ)·sin(θ) with
// φ = 2π·u and θ = π·(1 - v); substituting φ = lon + π and θ = π/2 - lat gives the
// formulas below. Plain objects only: this module must not import three.

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface LonLat {
  lon: number;
  lat: number;
}

const DEG = Math.PI / 180;

/** Position on a sphere of radius `r` for a longitude/latitude in degrees. */
export function lonLatToVec3(lon: number, lat: number, r: number): Vec3 {
  const lambda = lon * DEG;
  const phi = lat * DEG;
  const ring = r * Math.cos(phi);
  return { x: ring * Math.cos(lambda), y: r * Math.sin(phi), z: -ring * Math.sin(lambda) };
}

/** Longitude in [-180, 180] and latitude in [-90, 90] (degrees) of a non-zero vector. */
export function vec3ToLonLat(v: Vec3): LonLat {
  return {
    lon: Math.atan2(-v.z, v.x) / DEG,
    lat: Math.atan2(v.y, Math.hypot(v.x, v.z)) / DEG,
  };
}

/** Longitude/latitude (degrees) for a texture coordinate of three's `SphereGeometry`. */
export function uvToLonLat(u: number, v: number): LonLat {
  return { lon: u * 360 - 180, lat: v * 180 - 90 };
}
