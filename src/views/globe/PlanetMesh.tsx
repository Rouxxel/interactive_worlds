import { useFrame, useThree } from "@react-three/fiber";
import type { ThreeEvent } from "@react-three/fiber";
import { geoPath } from "d3-geo";
import type { GeoContext } from "d3-geo";
import type { Feature } from "geojson";
import { useEffect, useMemo, useRef, useState } from "react";
import { CanvasTexture, PerspectiveCamera, SRGBColorSpace } from "three";
import type { MeshBasicMaterial } from "three";
import { usePlanetData } from "../../App.tsx";
import type { PlanetData } from "../../data/schema.ts";
import { uvToLonLat } from "../../geo/coords.ts";
import { fillTextureSteps, textureProjection } from "../../geo/fillTexture.ts";
import type { FillPalette } from "../../geo/fillTexture.ts";
import { pickDomain } from "../../geo/pick.ts";
import { appStore, useAppState } from "../../state/store.ts";
import type { AppState } from "../../state/store.ts";
import { applyFadeOpacity, HOVER_FADE_MS, OpacityFade, screenPxToSurfaceDeg } from "./cameraFocus.ts";
import { getReducedMotionQuery } from "./useOrbitControls.ts";

/** Preferred fill-texture size (equirectangular 2:1), and the fallback for small GPUs. */
const TEXTURE_SIZE = { width: 4096, height: 2048 } as const;
const FALLBACK_TEXTURE_SIZE = { width: 2048, height: 1024 } as const;
/** The highlight overlay only carries one or two domains, so it can be smaller. */
const OVERLAY_SIZE = { width: 2048, height: 1024 } as const;
/** Just above the base sphere and below the borders (1.002). */
const OVERLAY_RADIUS = 1.001;

/**
 * Longest stretch of texture painting per task, in ms. Lighthouse's mobile run slows the CPU
 * 4×, so this stays under its 50 ms long-task line even when one step overruns it a little.
 */
const PAINT_SLICE_MS = 8;

/** Sphere tessellation: enough segments that the silhouette stays round at the closest zoom. */
const WIDTH_SEGMENTS = 128;
const HEIGHT_SEGMENTS = 64;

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
 * `text` at this alpha over a domain tone lightens it by about one step of the
 * `domain-1…8` ramp (≈ 11/255 per channel; AESTHETICS.md §2).
 */
const HOVER_LIGHTEN_ALPHA = 0.06;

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
  /** Called once the fill texture is fully painted (it is painted over several tasks). */
  onTextureReady?: () => void;
}

/**
 * Runs `steps` in order, as many per task as fit in `sliceMs`, yielding to the browser between
 * tasks; calls `onDone` after the last one. Returns a function that cancels the remaining steps.
 */
export function runInSlices(steps: readonly (() => void)[], onDone: () => void, sliceMs = PAINT_SLICE_MS): () => void {
  let index = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    const deadline = performance.now() + sliceMs;
    do {
      const step = steps[index];
      if (step === undefined) break;
      step();
      index += 1;
    } while (performance.now() < deadline);
    if (index < steps.length) timer = setTimeout(run, 0);
    else onDone();
  };
  timer = setTimeout(run, 0);
  return () => clearTimeout(timer);
}

interface FillTexture {
  ctx: CanvasRenderingContext2D;
  map: CanvasTexture;
  size: { width: number; height: number };
}

/** Flags the fill texture for upload once its paint finished (module-level: it mutates the texture). */
function markTextureDirty(texture: FillTexture): void {
  texture.map.needsUpdate = true;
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
  style: { fill: string; fillAlpha: number; stroke: string; borderWidth: number; wallWidth: number },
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
function paintSelection(ctx: OverlayContext, data: PlanetData, selectedId: string | null, colors: HighlightPalette): void {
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
 * Repaints the hover overlay, drawn under the selection overlay: the hovered domain one tone
 * lighter with a `text` border. Hovering the selection only lightens it under the red wash.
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

/** Flags an overlay texture for re-upload after a repaint (module-level: it mutates the texture). */
function markDirty(overlay: Overlay): void {
  overlay.map.needsUpdate = true;
}

function setCursor(element: HTMLElement, cursor: string): void {
  element.style.cursor = cursor;
}

/**
 * The unit sphere wearing the planet's fill texture (ARCHITECTURE.md §2), plus two transparent
 * highlight spheres just above it (hover, fading over 120 ms, under selection). The base
 * texture is painted once (spread over short tasks); hover and selection only repaint their overlay. Pointer input
 * raycasts the base sphere: UV → lon/lat → `pickDomain`.
 */
export function PlanetMesh({ palette, highlight, onPointer, onTextureReady }: PlanetMeshProps) {
  const data = usePlanetData();
  const gl = useThree((state) => state.gl);
  const camera = useThree((state) => state.camera);
  const viewportHeight = useThree((state) => state.size.height);
  const selectedId = useAppState(selectSelectedId);
  const hoveredId = useAppState(selectHoveredId);

  // The canvas is created blank here; the effect below paints it over several short tasks.
  const fill = useMemo((): FillTexture => {
    const size = gl.capabilities.maxTextureSize >= TEXTURE_SIZE.width ? TEXTURE_SIZE : FALLBACK_TEXTURE_SIZE;
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (ctx === null) throw new Error("2D canvas context unavailable for the globe texture");
    const map = new CanvasTexture(canvas);
    map.colorSpace = SRGBColorSpace;
    map.anisotropy = gl.capabilities.getMaxAnisotropy();
    return { ctx, map, size };
  }, [gl]);
  const texture = fill.map;

  useEffect(() => {
    const steps = fillTextureSteps(fill.ctx, data, { ...fill.size, palette });
    return runInSlices(steps, () => {
      markTextureDirty(fill);
      onTextureReady?.();
    });
  }, [fill, data, palette, onTextureReady]);

  const selectionOverlay = useMemo(() => createOverlay(gl.capabilities.getMaxAnisotropy(), "selection"), [gl]);
  const hoverOverlay = useMemo(() => createOverlay(gl.capabilities.getMaxAnisotropy(), "hover"), [gl]);
  const [hoverFade] = useState(() => new OpacityFade(HOVER_FADE_MS));
  const hoverMaterialRef = useRef<MeshBasicMaterial>(null);
  /** The domain the hover overlay currently shows (it keeps the last one while fading out). */
  const paintedHoverRef = useRef<string | null>(null);

  useEffect(() => () => texture.dispose(), [texture]);
  useEffect(() => () => selectionOverlay.map.dispose(), [selectionOverlay]);
  useEffect(() => () => hoverOverlay.map.dispose(), [hoverOverlay]);

  // Selection changes repaint the selection overlay instantly.
  useEffect(() => {
    paintSelection(selectionOverlay.ctx, data, selectedId, highlight);
    markDirty(selectionOverlay);
  }, [selectionOverlay, data, highlight, selectedId]);

  // Hover changes fade the hover overlay over 120 ms ease-out (AESTHETICS.md §6): a new domain
  // fades in from 0, leaving fades the last one out; instant under reduced motion.
  useEffect(() => {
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
    if (material !== null) applyFadeOpacity(material, hoverFade, performance.now());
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
    if (event.uv === undefined) return undefined;
    const fov = camera instanceof PerspectiveCamera ? camera.fov : DEFAULT_FOV_DEG;
    const toleranceDeg = screenPxToSurfaceDeg(SHIELD_TOLERANCE_PX, camera.position.length(), fov, viewportHeight);
    return pickDomain(uvToLonLat(event.uv.x, event.uv.y), data, toleranceDeg);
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
      <mesh onPointerMove={onPointerMove} onPointerOut={onPointerOut} onClick={onClick}>
        <sphereGeometry args={[1, WIDTH_SEGMENTS, HEIGHT_SEGMENTS]} />
        {/* Unlit and not tone-mapped, so the texture shows the exact token and domain colours. */}
        <meshBasicMaterial map={texture} toneMapped={false} />
      </mesh>
      {/* Hover under selection: the red wash covers the lightened selected domain. */}
      <mesh raycast={() => null} renderOrder={1}>
        <sphereGeometry args={[OVERLAY_RADIUS, WIDTH_SEGMENTS, HEIGHT_SEGMENTS]} />
        <meshBasicMaterial
          ref={hoverMaterialRef}
          map={hoverOverlay.map}
          transparent
          depthWrite={false}
          toneMapped={false}
        />
      </mesh>
      <mesh raycast={() => null} renderOrder={2}>
        <sphereGeometry args={[OVERLAY_RADIUS, WIDTH_SEGMENTS, HEIGHT_SEGMENTS]} />
        <meshBasicMaterial map={selectionOverlay.map} transparent depthWrite={false} toneMapped={false} />
      </mesh>
    </>
  );
}
