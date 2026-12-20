import { useThree } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import { CanvasTexture, SRGBColorSpace } from "three";
import { usePlanetData } from "../../App.tsx";
import { paintFillTexture } from "../../geo/fillTexture.ts";
import type { FillPalette } from "../../geo/fillTexture.ts";

/** Preferred fill-texture size (equirectangular 2:1), and the fallback for small GPUs. */
const TEXTURE_SIZE = { width: 4096, height: 2048 } as const;
const FALLBACK_TEXTURE_SIZE = { width: 2048, height: 1024 } as const;

/** Sphere tessellation: enough segments that the silhouette stays round at the closest zoom. */
const WIDTH_SEGMENTS = 128;
const HEIGHT_SEGMENTS = 64;

interface PlanetMeshProps {
  /** Token colours for water and unclaimed land, read by the caller at runtime. */
  palette: FillPalette;
}

/**
 * The unit sphere wearing the planet's fill texture (ARCHITECTURE.md §2). The texture is
 * painted once into an offscreen canvas; hover and selection never repaint it.
 */
export function PlanetMesh({ palette }: PlanetMeshProps) {
  const data = usePlanetData();
  const gl = useThree((state) => state.gl);

  const texture = useMemo(() => {
    const size = gl.capabilities.maxTextureSize >= TEXTURE_SIZE.width ? TEXTURE_SIZE : FALLBACK_TEXTURE_SIZE;
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (ctx === null) throw new Error("2D canvas context unavailable for the globe texture");
    paintFillTexture(ctx, data, { ...size, palette });

    const map = new CanvasTexture(canvas);
    map.colorSpace = SRGBColorSpace;
    map.anisotropy = gl.capabilities.getMaxAnisotropy();
    return map;
  }, [data, gl, palette]);

  useEffect(() => () => texture.dispose(), [texture]);

  return (
    <mesh>
      <sphereGeometry args={[1, WIDTH_SEGMENTS, HEIGHT_SEGMENTS]} />
      {/* Unlit and not tone-mapped, so the texture shows the exact token and domain colours. */}
      <meshBasicMaterial map={texture} toneMapped={false} />
    </mesh>
  );
}
