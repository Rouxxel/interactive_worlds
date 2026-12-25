import { useFrame, useThree } from "@react-three/fiber";
import type { ThreeEvent } from "@react-three/fiber";
import { geoPath } from "d3-geo";
import type { GeoContext } from "d3-geo";
import type { Feature } from "geojson";
import { useEffect, useMemo, useRef, useState } from "react";
import { CanvasTexture, PerspectiveCamera, SphereGeometry, SRGBColorSpace } from "three";
import type { Mesh, MeshBasicMaterial } from "three";
import { usePlanetData } from "../../App.tsx";
import type { PlanetData } from "../../data/schema.ts";
import { uvToLonLat } from "../../geo/coords.ts";
import { fillTextureSteps, textureProjection } from "../../geo/fillTexture.ts";
import type { FillPalette } from "../../geo/fillTexture.ts";
import { pickDomain } from "../../geo/pick.ts";
import { appStore, useAppState } from "../../state/store.ts";
import type { AppState } from "../../state/store.ts";
import { applyFadeOpacity, HOVER_FADE_MS, OpacityFade, screenPxToSurfaceDeg } from "./cameraFocus.ts";
import { createGlobePreview, type GlobeWork } from "./globeReveal.ts";
import type { FillPaintRequest, FillPaintResponse } from "./textureWorker.ts";
import { getReducedMotionQuery } from "./useOrbitControls.ts";

/** Preferred fill-texture size (equirectangular 2:1), and the fallback for small GPUs. */
const TEXTURE_SIZE = { width: 4096, height: 2048 } as const;
const FALLBACK_TEXTURE_SIZE = { width: 2048, height: 1024 } as const;
/** The highlight overlay only carries one or two domains, so it can be smaller. */
const OVERLAY_SIZE = { width: 2048, height: 1024 } as const;
/** Just above the base sphere and below the borders (1.002). */
const OVERLAY_RADIUS = 1.001;

/** Sphere tessellation: enough segments that the silhouette stays round at the closest zoom. */
const WIDTH_SEGMENTS = 128;
const HEIGHT_SEGMENTS = 64;

/**
 * The fill texture is cut into this grid of tiles, each on its own patch of the sphere with
 * its own texture. Uploading a canvas costs a fixed amount per pixel (over 50 ms for all of
 * 4096 × 2048 at a 4× CPU slowdown); one tile per frame keeps every upload short.
 */
export const FILL_TILE_COLUMNS = 8;
export const FILL_TILE_ROWS = 2;

/** The Shield wins a pick within this many CSS px of its line (ARCHITECTURE.md §2). */
const SHIELD_TOLERANCE_PX = 12;
/** A press that moved further than this (CSS px) was a drag of the globe, not a click. */
const CLICK_SLOP_PX = 5;
/** Fallback field of view should the camera ever not be a perspective camera. */
const DEFAULT_FOV_DEG = 45;

/**
 * Highlight strokes, in overlay texels. 1 texel is about 0.18° (≈ 0.8 px at the default
 * zoom); borders are drawn twice as wide because the 1.002 border lines sit on top of them.
 */
const HOVER_BORDER_TEXELS = 2.5;
const SELECTED_BORDER_TEXELS = 4.5;
const HOVER_WALL_TEXELS = 6;
const SELECTED_WALL_TEXELS = 8;
/**
 * Hover wash: `text` at this alpha over the domain's fill, strong enough to read on vivid
 * fills. Matches `fill-text/18` in the 2D map's `DomainHighlights`, and stays below the
 * selection's 20 % `accent-dim` red plus its thicker `accent` border, so selection reads stronger.
 */
const HOVER_LIGHTEN_ALPHA = 0.18;

/** Token colours for the highlight overlay (AESTHETICS.md §2 map states). */
export interface HighlightPalette {
  /** `text`: hover border, and the lighten wash. */
  text: string;
  /** `accent`: selected border. */
  accent: string;
  /** `accent-dim`: selected fill. */
  accentDim: string;
}

interface PlanetMeshProps {
  /** Token colours for water and unclaimed land, read by the caller at runtime. */
  palette: FillPalette;
  highlight: HighlightPalette;
  /** Cursor position (client px) while a mouse or pen hovers the globe, `null` when it leaves. */
  onPointer?: (position: { x: number; y: number } | null) => void;
  border: string;
  visibleIds: ReadonlySet<string>;
  complete: boolean;
  reducedMotion: boolean;
  work: GlobeWork;
  onColored: () => void;
  onDetailed: () => void;
}

/** One fill tile: its column and row in the grid (row 0 is the north), canvas, texture and sphere patch. */
interface FillTile {
  column: number;
  row: number;
  ctx: CanvasRenderingContext2D;
  /** Shows the tile canvas (main-thread paint) or the worker's bitmap of the tile. */
  map: CanvasTexture<HTMLCanvasElement | ImageBitmap>;
  geometry: SphereGeometry;
}

/** The size of the whole fill texture and the tiles it is cut into. */
interface Fill {
  size: { width: number; height: number };
  tiles: FillTile[];
}

/**
 * A CPU-backed 2D canvas (`willReadFrequently`). A GPU-backed canvas defers its drawing until
 * something reads it, so the first texture upload would make the GPU rasterise the whole map
 * at once (about 90 ms) while the page waits for it. On the CPU the drawing happens in the
 * paint slices themselves, and each tile uploads in a few ms.
 */
function create2d(width: number, height: number, label: string): CanvasRenderingContext2D {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (ctx === null) throw new Error(`2D canvas context unavailable for the ${label}`);
  return ctx;
}

/**
 * The canvas the whole fill is painted on before it is cut into tiles. It is painted
 * bottom-up, so each tile already has the row order the GPU wants (flipY off); with its
 * premultiplied pixels kept as they are too (the fill is opaque), a tile uploads without a
 * conversion pass.
 */
function createFillCanvas(size: { width: number; height: number }): CanvasRenderingContext2D {
  const ctx = create2d(size.width, size.height, "globe texture");
  ctx.setTransform(1, 0, 0, -1, 0, size.height);
  return ctx;
}

/** The unit-sphere patch of the tile in `column`, `row` (row 0 is the north), with its own 0–1 UVs. */
export function createTileGeometry(column: number, row: number): SphereGeometry {
  return new SphereGeometry(
    1,
    WIDTH_SEGMENTS / FILL_TILE_COLUMNS,
    HEIGHT_SEGMENTS / FILL_TILE_ROWS,
    (column * 2 * Math.PI) / FILL_TILE_COLUMNS,
    (2 * Math.PI) / FILL_TILE_COLUMNS,
    (row * Math.PI) / FILL_TILE_ROWS,
    Math.PI / FILL_TILE_ROWS,
  );
}

/**
 * One step per tile, each adding the tile (empty canvas, texture, sphere patch) to `fill`:
 * building all of them in one go takes a noticeable moment (module-level: it mutates `fill`).
 */
function tileCreateSteps(fill: Fill, maxAnisotropy: number): (() => void)[] {
  const steps: (() => void)[] = [];
  for (let row = 0; row < FILL_TILE_ROWS; row++) {
    for (let column = 0; column < FILL_TILE_COLUMNS; column++)
      steps.push(() => {
        // Sized when the tile is cut: an empty canvas costs nothing at mount.
        const tileCtx = create2d(0, 0, "globe texture tile");
        const map = new CanvasTexture<HTMLCanvasElement | ImageBitmap>(tileCtx.canvas);
        map.flipY = false;
        map.premultiplyAlpha = true;
        map.colorSpace = SRGBColorSpace;
        map.anisotropy = maxAnisotropy;
        const geometry = createTileGeometry(column, row);
        fill.tiles.push({ column, row, ctx: tileCtx, map, geometry });
      });
  }
  return steps;
}

/**
 * One step per tile, to run after the paint: copies the tile's part of the painted fill
 * canvas into the tile and flags its texture for upload; the last one frees the big canvas
 * (module-level: they mutate the textures).
 */
function tileCutSteps(fill: Fill, source: CanvasRenderingContext2D): (() => void)[] {
  const { width, height } = fill.size;
  const tileWidth = width / FILL_TILE_COLUMNS;
  const tileHeight = height / FILL_TILE_ROWS;
  const steps = fill.tiles.map((tile) => () => {
    // The canvas holds the map bottom-up, so the northern tiles sit in its lower rows.
    const sourceY = (FILL_TILE_ROWS - 1 - tile.row) * tileHeight;
    const sourceX = tile.column * tileWidth;
    tile.ctx.canvas.width = tileWidth;
    tile.ctx.canvas.height = tileHeight;
    tile.ctx.drawImage(source.canvas, sourceX, sourceY, tileWidth, tileHeight, 0, 0, tileWidth, tileHeight);
    tile.map.needsUpdate = true;
  });
  steps.push(() => {
    source.canvas.width = 0; // releases its pixels; the tiles keep their copies
  });
  return steps;
}

function disposeFill(fill: Fill): void {
  for (const tile of fill.tiles) {
    tile.map.dispose();
    if (typeof ImageBitmap !== "undefined" && tile.map.image instanceof ImageBitmap) tile.map.image.close();
    tile.geometry.dispose();
  }
}

/**
 * Whether the fill can be painted in `textureWorker.ts`: needs module workers with
 * OffscreenCanvas and createImageBitmap (jsdom and older browsers paint on the main thread).
 */
function canPaintInWorker(): boolean {
  return typeof Worker !== "undefined" && typeof OffscreenCanvas !== "undefined" && typeof createImageBitmap !== "undefined";
}

/** Hands the worker's tile bitmaps to the tile textures (module-level: it mutates the textures). */
function applyTileBitmaps(fill: Fill, bitmaps: readonly ImageBitmap[]): void {
  fill.tiles.forEach((tile, index) => {
    const bitmap = bitmaps[index];
    if (bitmap === undefined) return;
    tile.map.image = bitmap;
    tile.map.needsUpdate = true;
  });
}

/** What the worker needs to paint `data`: the features and each domain's colour (plain, clonable data). */
function paintRequest(data: PlanetData, size: { width: number; height: number }, palette: FillPalette): FillPaintRequest {
  return {
    ...size,
    columns: FILL_TILE_COLUMNS,
    rows: FILL_TILE_ROWS,
    palette,
    features: data.features,
    colors: [...data.byId].map(([id, domain]): [string, string] => [id, domain.color]),
  };
}

/**
 * Texture coordinates on the whole equirectangular map (as on a single sphere) for the point
 * at `uv` on the tile in `column`, `row`, so picking can treat the tiles as one texture.
 */
export function tileUvToGlobal(column: number, row: number, uv: { x: number; y: number }): { u: number; v: number } {
  return {
    u: (column + uv.x) / FILL_TILE_COLUMNS,
    v: (FILL_TILE_ROWS - 1 - row + uv.y) / FILL_TILE_ROWS,
  };
}

const selectSelectedId = (state: AppState) => state.selectedId;
const selectHoveredId = (state: AppState) => state.hoveredId;

function featureId(feature: Feature): string | null {
  return feature.id === undefined ? null : String(feature.id);
}

/** Canvas 2D context subset used to paint the overlay. */
type OverlayContext = CanvasRenderingContext2D;

/**
 * A d3 path context that drops segments running along the texture's left or right edge.
 * Features are cut at ±180°, so their outlines include the cut line; on the globe that is
 * the texture seam, not a border, and must not be stroked.
 */
function seamlessStroke(ctx: OverlayContext, width: number): GeoContext {
  const onSeam = (x: number) => x < 0.5 || x > width - 0.5;
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastY = 0;
  const lineTo = (x: number, y: number) => {
    if (onSeam(x) && onSeam(lastX) && Math.abs(x - lastX) < 1) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
    lastX = x;
    lastY = y;
  };
  return {
    moveTo(x, y) {
      ctx.moveTo(x, y);
      startX = lastX = x;
      startY = lastY = y;
    },
    lineTo,
    closePath() {
      if (lastX !== startX || lastY !== startY) lineTo(startX, startY);
    },
    arc(x, y, radius, startAngle, endAngle) {
      ctx.arc(x, y, radius, startAngle, endAngle);
    },
    beginPath() {
      ctx.beginPath();
    },
  };
}

function paintDomain(
  ctx: OverlayContext,
  data: PlanetData,
  id: string,
  style: {
    fill: string;
    fillAlpha: number;
    stroke: string;
    borderWidth: number;
    wallWidth: number;
  },
): void {
  const { width, height } = ctx.canvas;
  const projection = textureProjection(width, height);
  const fillPath = geoPath(projection, ctx);
  const strokePath = geoPath(projection, seamlessStroke(ctx, width));
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const feature of data.features.features) {
    if (featureId(feature) !== id || feature.geometry === null) continue;
    const kind = feature.properties?.kind;
    if (kind === "region") {
      ctx.globalAlpha = style.fillAlpha;
      ctx.fillStyle = style.fill;
      ctx.beginPath();
      fillPath(feature);
      ctx.fill();
      ctx.globalAlpha = 1;
      if (style.borderWidth <= 0) continue;
      ctx.strokeStyle = style.stroke;
      ctx.lineWidth = style.borderWidth;
      ctx.beginPath();
      strokePath(feature);
      ctx.stroke();
    } else if (kind === "wall" && style.wallWidth > 0) {
      ctx.strokeStyle = style.stroke;
      ctx.lineWidth = style.wallWidth;
      ctx.beginPath();
      strokePath(feature);
      ctx.stroke();
    }
  }
}

/** Repaints the selection overlay: the selected domain in red (instant). */
function paintSelection(
  ctx: OverlayContext,
  data: PlanetData,
  selectedId: string | null,
  colors: HighlightPalette,
): void {
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  if (selectedId === null) return;
  paintDomain(ctx, data, selectedId, {
    fill: colors.accentDim,
    fillAlpha: 1,
    stroke: colors.accent,
    borderWidth: SELECTED_BORDER_TEXELS,
    wallWidth: SELECTED_WALL_TEXELS,
  });
}

/**
 * Repaints the hover overlay, drawn under the selection overlay: the hovered domain
 * lightened (an 18 % `text` wash) with a `text` border. Hovering the selection only lightens it under the red wash.
 */
function paintHover(
  ctx: OverlayContext,
  data: PlanetData,
  selectedId: string | null,
  hoveredId: string | null,
  colors: HighlightPalette,
): void {
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  if (hoveredId === null) return;
  const selected = hoveredId === selectedId;
  paintDomain(ctx, data, hoveredId, {
    fill: colors.text,
    fillAlpha: HOVER_LIGHTEN_ALPHA,
    stroke: colors.text,
    borderWidth: selected ? 0 : HOVER_BORDER_TEXELS,
    wallWidth: selected ? 0 : HOVER_WALL_TEXELS,
  });
}

interface Overlay {
  ctx: OverlayContext;
  map: CanvasTexture;
}

function createOverlay(maxAnisotropy: number, label: string): Overlay {
  const canvas = document.createElement("canvas");
  canvas.width = OVERLAY_SIZE.width;
  canvas.height = OVERLAY_SIZE.height;
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error(`2D canvas context unavailable for the ${label} overlay`);
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = maxAnisotropy;
  return { ctx, map };
}

/** The two highlight overlays and the tessellated sphere they share (scaled to OVERLAY_RADIUS). */
interface Highlights {
  sphere: SphereGeometry;
  selection: Overlay;
  hover: Overlay;
}

/**
 * One step per part of the highlights (sphere, selection overlay, hover overlay): each allocates
 * a large canvas or buffer, too much for one task next to the planet's first commit. The last
 * step hands the finished set to `onBuilt` (module-level: the steps fill in a shared object).
 */
function highlightSteps(maxAnisotropy: number, onBuilt: (highlights: Highlights) => void): (() => void)[] {
  const parts: Partial<Highlights> = {};
  return [
    () => {
      parts.sphere = new SphereGeometry(1, WIDTH_SEGMENTS, HEIGHT_SEGMENTS);
    },
    () => {
      parts.selection = createOverlay(maxAnisotropy, "selection");
    },
    () => {
      parts.hover = createOverlay(maxAnisotropy, "hover");
      onBuilt(parts as Highlights);
    },
  ];
}

function disposeHighlights(highlights: Highlights | null): void {
  highlights?.sphere.dispose();
  highlights?.selection.map.dispose();
  highlights?.hover.map.dispose();
}

/** Flags an overlay texture for re-upload after a repaint (module-level: it mutates the texture). */
function markDirty(overlay: Overlay): void {
  overlay.map.needsUpdate = true;
}

/** Hides a fully faded overlay (module-level: it mutates the mesh). */
function showWhileVisible(mesh: Mesh, material: MeshBasicMaterial): void {
  mesh.visible = material.opacity > 0;
}

function setCursor(element: HTMLElement, cursor: string): void {
  element.style.cursor = cursor;
}

/**
 * The unit sphere wearing the planet's fill texture (ARCHITECTURE.md §2), plus two transparent
 * highlight spheres just above it (hover, fading over 120 ms, under selection). The base
 * texture is painted once (spread over short tasks) and shown as a grid of tiles; hover and
 * selection only repaint their overlay. Pointer input raycasts the base tiles: UV → lon/lat →
 * `pickDomain`.
 */
export function PlanetMesh({
  palette, border, highlight, onPointer, visibleIds, complete, reducedMotion, work, onColored, onDetailed,
}: PlanetMeshProps) {
  const data = usePlanetData();
  const gl = useThree((state) => state.gl);
  const camera = useThree((state) => state.camera);
  const viewportHeight = useThree((state) => state.size.height);
  const selection = useAppState(selectSelectedId);
  const hover = useAppState(selectHoveredId);
  const selectedId = selection !== null && visibleIds.has(selection) ? selection : null;
  const hoveredId = hover !== null && visibleIds.has(hover) ? hover : null;
  const preview = useMemo(() => createGlobePreview(data, palette.water, border), [data, palette.water, border]);
  useEffect(() => () => preview.map.dispose(), [preview]);
  const [started, setStarted] = useState(false);
  const [painted, setPainted] = useState(false);
  const [detailed, setDetailed] = useState(false);
  useEffect(() => {
    if (detailed) preview.release();
  }, [detailed, preview]);
  const uploaded = useRef(0);
  const elapsed = useRef(0);


  // The highlights and the tiles are built over a few tasks, then the effect below paints the
  // fill and cuts it into the tiles. Overlay meshes stay hidden while they show nothing, so
  // their textures upload on first use.
  const [fill, setFill] = useState<Fill | null>(null);
  const [highlights, setHighlights] = useState<Highlights | null>(null);
  useEffect(() => {
    if (!started) return;
    const size = gl.capabilities.maxTextureSize >= TEXTURE_SIZE.width ? TEXTURE_SIZE : FALLBACK_TEXTURE_SIZE;
    const maxAnisotropy = gl.capabilities.getMaxAnisotropy();
    const built: Fill = { size, tiles: [] };
    let builtHighlights: Highlights | null = null;
    const steps = [
      ...highlightSteps(maxAnisotropy, (done) => {
        builtHighlights = done;
      }),
      ...tileCreateSteps(built, maxAnisotropy),
    ];
    const cancel = work.slices(steps, () => {
      setHighlights(builtHighlights);
      setFill(built);
    });
    return () => {
      cancel();
      disposeFill(built);
      disposeHighlights(builtHighlights);
    };
  }, [gl, started, work]);
  const selectionOverlay = highlights?.selection ?? null;
  const hoverOverlay = highlights?.hover ?? null;

  useEffect(() => {
    if (fill === null) return;
    const done = () => setPainted(true);
    // The main-thread paint: short steps spread over tasks, then cut into the tiles.
    const paintHere = () => {
      // Created here rather than at mount: allocating 4096 × 2048 pixels takes a moment.
      const source = createFillCanvas(fill.size);
      const steps = fillTextureSteps(source, data, { ...fill.size, palette });
      return work.slices([...steps, ...tileCutSteps(fill, source)], done);
    };
    if (!canPaintInWorker()) return paintHere();

    // Painting the 4096 × 2048 fill takes tens of ms of rasterisation; the worker does it off
    // the main thread and transfers one bitmap per tile. Any failure falls back to `paintHere`.
    let cancelFallback: (() => void) | null = null;
    let worker: Worker;
    try {
      worker = new Worker(new URL("./textureWorker.ts", import.meta.url), { type: "module" });
    } catch {
      return paintHere();
    }
    const fallBack = () => {
      worker.terminate();
      if (cancelFallback === null) cancelFallback = paintHere();
    };
    const abort = new AbortController();
    worker.onmessage = (event: MessageEvent<FillPaintResponse>) => {
      if ("next" in event.data) {
        void work.yield(abort.signal).then(() => worker.postMessage(null)).catch(error => {
          if (!abort.signal.aborted) throw error;
        });
        return;
      }
      if (!event.data.ok) {
        fallBack();
        return;
      }
      worker.terminate();
      applyTileBitmaps(fill, event.data.bitmaps);
      done();
    };
    worker.onerror = (event) => {
      event.preventDefault();
      fallBack();
    };
    worker.postMessage(paintRequest(data, fill.size, palette));
    return () => {
      worker.terminate();
      abort.abort();
      cancelFallback?.();
    };
  }, [fill, data, palette, work]);

  useFrame((_, delta) => {
    if (detailed) return;
    elapsed.current += Math.min(delta, 0.05) * 1000;
    const settled = preview.update(visibleIds, elapsed.current, reducedMotion);
    if (!started && (visibleIds.size > 0 || complete)) {
      setStarted(true);
      onColored();
    }
    if (!painted || fill === null) return;
    // Upload off-screen tiles one at a time. Swap the whole sphere only after the
    // last geographic fade and upload, so a rectangle can never appear mid-sweep.
    if (uploaded.current < fill.tiles.length) {
      gl.initTexture(fill.tiles[uploaded.current++].map);
    } else if (complete && settled) {
      setDetailed(true);
      onDetailed();
    }
  });

  const [hoverFade] = useState(() => new OpacityFade(HOVER_FADE_MS));
  const hoverMaterialRef = useRef<MeshBasicMaterial>(null);
  const hoverMeshRef = useRef<Mesh>(null);
  /** The domain the hover overlay currently shows (it keeps the last one while fading out). */
  const paintedHoverRef = useRef<string | null>(null);

  // Selection changes repaint the selection overlay instantly.
  useEffect(() => {
    if (selectionOverlay === null) return;
    paintSelection(selectionOverlay.ctx, data, selectedId, highlight);
    markDirty(selectionOverlay);
  }, [selectionOverlay, data, highlight, selectedId]);

  // Hover changes fade the hover overlay over 120 ms ease-out (AESTHETICS.md §6): a new domain
  // fades in from 0, leaving fades the last one out; instant under reduced motion.
  useEffect(() => {
    if (hoverOverlay === null) return;
    const now = performance.now();
    const reducedMotion = getReducedMotionQuery()?.matches ?? false;
    if (hoveredId === null) {
      hoverFade.to(0, now, reducedMotion);
      return;
    }
    // A different domain starts from 0; the same one (back after a quick exit) resumes from where it is.
    hoverFade.to(1, now, reducedMotion, hoveredId === paintedHoverRef.current ? undefined : 0);
    paintedHoverRef.current = hoveredId;
    paintHover(hoverOverlay.ctx, data, selectedId, hoveredId, highlight);
    markDirty(hoverOverlay);
  }, [hoverOverlay, hoverFade, data, highlight, selectedId, hoveredId]);

  useFrame(() => {
    const material = hoverMaterialRef.current;
    if (material === null) return;
    applyFadeOpacity(material, hoverFade, performance.now());
    if (hoverMeshRef.current !== null) showWhileVisible(hoverMeshRef.current, material);
  });

  // A pointer cursor over anything clickable.
  useEffect(() => {
    setCursor(gl.domElement, hoveredId === null ? "" : "pointer");
  }, [gl, hoveredId]);

  // Leaving the view (unmount) must not leave a stale hover behind.
  useEffect(
    () => () => {
      appStore.hover(null);
      setCursor(gl.domElement, "");
    },
    [gl],
  );

  const pick = (event: ThreeEvent<PointerEvent | MouseEvent>): string | null | undefined => {
    const tile = (event.object.userData as { tile?: FillTile }).tile;
    if (event.uv === undefined) return undefined;
    const { u, v } = tile ? tileUvToGlobal(tile.column, tile.row, event.uv) : { u: event.uv.x, v: event.uv.y };
    const fov = camera instanceof PerspectiveCamera ? camera.fov : DEFAULT_FOV_DEG;
    const toleranceDeg = screenPxToSurfaceDeg(SHIELD_TOLERANCE_PX, camera.position.length(), fov, viewportHeight);
    const id = pickDomain(uvToLonLat(u, v), data, toleranceDeg);
    return id !== null && visibleIds.has(id) ? id : null;
  };

  const onPointerMove = (event: ThreeEvent<PointerEvent>) => {
    // Hover and the tooltip are for pointer devices only; touch goes straight to tap-to-select.
    if (event.pointerType === "touch") return;
    const id = pick(event);
    if (id === undefined) return;
    appStore.hover(id);
    onPointer?.({ x: event.clientX, y: event.clientY });
  };

  const onPointerOut = () => {
    appStore.hover(null);
    onPointer?.(null);
  };

  const onClick = (event: ThreeEvent<MouseEvent>) => {
    if (event.delta > CLICK_SLOP_PX) return;
    const id = pick(event);
    if (id === undefined) return;
    // Water and unclaimed land pick as null, which clears the selection.
    appStore.select(id);
  };

  return (
    <>
      {/* The handlers sit on the group, so moving between tiles never counts as leaving the globe. */}
      <group onPointerMove={onPointerMove} onPointerOut={onPointerOut} onClick={onClick}>
        {!detailed && (
          <mesh>
            <sphereGeometry args={[1, WIDTH_SEGMENTS, HEIGHT_SEGMENTS]} />
            <meshBasicMaterial map={preview.map} toneMapped={false} />
          </mesh>
        )}
        {detailed && fill?.tiles.map((tile) => (
          <mesh key={`${tile.column}:${tile.row}`} geometry={tile.geometry} userData={{ tile }}>
            {/* Unlit and not tone-mapped, so the texture shows the exact token and domain colours. */}
            <meshBasicMaterial map={tile.map} toneMapped={false} />
          </mesh>
        ))}
      </group>
      {/* Hover under selection: the red wash covers the lightened selected domain. */}
      {highlights !== null && (
        <>
          <mesh ref={hoverMeshRef} geometry={highlights.sphere} scale={OVERLAY_RADIUS} raycast={() => null} renderOrder={1}>
            <meshBasicMaterial
              ref={hoverMaterialRef}
              map={highlights.hover.map}
              transparent
              depthWrite={false}
              toneMapped={false}
            />
          </mesh>
          <mesh
            geometry={highlights.sphere}
            scale={OVERLAY_RADIUS}
            visible={selectedId !== null}
            raycast={() => null}
            renderOrder={2}
          >
            <meshBasicMaterial map={highlights.selection.map} transparent depthWrite={false} toneMapped={false} />
          </mesh>
        </>
      )}
    </>
  );
}
