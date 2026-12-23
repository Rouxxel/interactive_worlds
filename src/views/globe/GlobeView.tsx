import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import {
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  LineBasicMaterial,
  LineSegments,
  PerspectiveCamera,
  Sphere,
  Vector3,
  WebGLRenderer,
} from "three";
import type { Camera, Mesh, Object3D, Scene, Texture, WebGLProgram, WebGLRendererParameters } from "three";
import { usePlanetData, ViewReadyGateContext } from "../../App.tsx";
import { lonLatToVec3 } from "../../geo/coords.ts";
import type { LonLat } from "../../geo/coords.ts";
import type { FillPalette } from "../../geo/fillTexture.ts";
import { appStore, useAppState } from "../../state/store.ts";
import type { AppState, AppStore } from "../../state/store.ts";
import CompassRose, { compassRotationDeg } from "../../ui/CompassRose.tsx";
import { DRAWER_QUERY, SHEET_COLLAPSED } from "../../ui/Inspector.tsx";
import { useSelectionPulse } from "../../ui/selectionPulse.ts";
import Tooltip from "../../ui/Tooltip.tsx";
import { BorderLines } from "./BorderLines.tsx";
import {
  computeGlobeLabels,
  isFacingCamera,
  LabelProjector,
  LabelRegistry,
  MarkerLayer,
  MarkerProjector,
  MarkerRegistry,
  placeMarker,
} from "./Markers3D.tsx";
import type { GlobeLabelItem, GlobeLabels } from "./Markers3D.tsx";
import { startCameraFocus } from "./cameraFocus.ts";
import type { CameraFocus } from "./cameraFocus.ts";
import { PlanetMesh } from "./PlanetMesh.tsx";
import type { HighlightPalette } from "./PlanetMesh.tsx";
import { ShieldWall } from "./ShieldWall.tsx";
import { getReducedMotionQuery, MIN_DISTANCE, useOrbitControls } from "./useOrbitControls.ts";

/** Starting camera distance: between the 1.3–4 clamps, with the whole globe in frame. */
const CAMERA_DISTANCE = 2.8;
/** Vertical field of view of the globe camera, in degrees. */
const DEFAULT_FOV_DEG = 45;

/** AESTHETICS §6 / §9: the globe graticule is a static 15° lat/lon grid, like the map's. */
const GRATICULE_STEP_DEG = 15;
/** Sample spacing along each graticule line, in degrees (smooth at the closest zoom). */
const GRATICULE_SAMPLE_DEG = 2;
/** Just above the planet (1) and below the borders (1.002) and The Shield (1.003). */
export const GRATICULE_RADIUS = 1.0015;
/** Starting radius of the selection pulse ring in CSS px; `.selection-pulse` scales it 8×. */
const PULSE_RADIUS_PX = 6;
/** Side of the pulse's SVG box: fits the ring at 8× (96 px) plus its stroke. */
const PULSE_BOX_PX = 104;

/**
 * The scene parts mount one per task after the canvas (planet, graticule, borders, The Shield),
 * so no single React commit builds the whole scene at once.
 */
const SCENE_STAGES = 4;

type PointerPosition = { x: number; y: number } | null;

/** Reads an AESTHETICS colour token (a CSS custom property from `index.css`) as a CSS colour string. */
function readToken(name: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (value === "") throw new Error(`Missing colour token ${name}`);
  return value;
}

/** Every token colour the globe uses, read once at mount. */
function readGlobeColors() {
  const palette: FillPalette = {
    water: readToken("--color-water"),
    unclaimed: readToken("--color-unclaimed"),
    unclaimedHatch: readToken("--color-unclaimed-hatch"),
  };
  const highlight: HighlightPalette = {
    text: readToken("--color-text"),
    accent: readToken("--color-accent"),
    accentDim: readToken("--color-accent-dim"),
  };
  return {
    palette,
    highlight,
    border: new Color(readToken("--color-domain-border")),
    accent: new Color(readToken("--color-accent")),
    graticule: parseHexWithAlpha(readToken("--color-graticule")),
  };
}

/** `#rrggbb` or `#rrggbbaa` as a three colour plus opacity (three's Color ignores the alpha byte). */
export function parseHexWithAlpha(hex: string): { color: Color; opacity: number } {
  const match = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(hex);
  if (match === null) throw new Error(`Expected a #rrggbb(aa) colour token, got ${hex}`);
  return {
    color: new Color(`#${match[1]}`),
    opacity: match[2] === undefined ? 1 : parseInt(match[2], 16) / 255,
  };
}

/**
 * Flat xyz pairs (one line segment per pair) for a `stepDeg` lat/lon grid on a sphere of
 * `radius`: every meridian from pole to pole and every parallel strictly between the poles,
 * sampled every `sampleDeg` degrees.
 */
export function graticulePositions(stepDeg: number, sampleDeg: number, radius: number): number[] {
  const out: number[] = [];
  const segment = (lonA: number, latA: number, lonB: number, latB: number) => {
    const a = lonLatToVec3(lonA, latA, radius);
    const b = lonLatToVec3(lonB, latB, radius);
    out.push(a.x, a.y, a.z, b.x, b.y, b.z);
  };
  for (let lon = -180; lon < 180; lon += stepDeg) {
    for (let lat = -90; lat < 90; lat += sampleDeg) segment(lon, lat, lon, Math.min(90, lat + sampleDeg));
  }
  for (let lat = -90 + stepDeg; lat < 90; lat += stepDeg) {
    for (let lon = -180; lon < 180; lon += sampleDeg) segment(lon, lat, Math.min(180, lon + sampleDeg), lat);
  }
  return out;
}

/** Builds the graticule line object (module-level, so the hooks never mutate three objects). */
function createGraticule(color: Color, opacity: number): LineSegments {
  const geometry = new BufferGeometry();
  geometry.setAttribute(
    "position",
    new Float32BufferAttribute(graticulePositions(GRATICULE_STEP_DEG, GRATICULE_SAMPLE_DEG, GRATICULE_RADIUS), 3),
  );
  const material = new LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false });
  // Every vertex lies on the sphere, so the bounds are known: three need not scan them all.
  geometry.boundingSphere = new Sphere(new Vector3(), GRATICULE_RADIUS);
  const lines = new LineSegments(geometry, material);
  lines.raycast = () => {}; // never steals hover or clicks from the planet
  return lines;
}

function disposeGraticule(lines: LineSegments): void {
  lines.geometry.dispose();
  (lines.material as LineBasicMaterial).dispose();
}

/** The static 15° graticule: 1 px lines in the `graticule` token, drawn under the borders. */
function Graticule({ color, opacity }: { color: Color; opacity: number }) {
  const lines = useMemo(() => createGraticule(color, opacity), [color, opacity]);
  useEffect(() => () => disposeGraticule(lines), [lines]);
  return <primitive object={lines} />;
}

const selectSelectedId = (state: AppState) => state.selectedId;
const selectHoveredId = (state: AppState) => state.hoveredId;

/** Width of the inspector drawer at >= 768 px (AESTHETICS.md §7, `w-[400px]` in `Inspector.tsx`). */
export const DRAWER_WIDTH_PX = 400;
/** Below this angle (radians) the camera still sits where the last focus left it. */
const UNMOVED_EPSILON_RAD = 0.002;

/**
 * Where the selected domain should land while the inspector is open: the centre of the area the
 * panel leaves visible, as a px offset from the canvas centre. At >= 768 px the 400 px right
 * drawer hides the right edge, so x moves left by half its width; below, the 60 % bottom sheet
 * leaves the top 40 %, whose centre lies 30 % of the height above the canvas centre.
 */
export function drawerFocusOffset(
  size: { width: number; height: number },
  isDrawer: boolean,
): { xPx: number; yPx: number } {
  if (isDrawer) return { xPx: -Math.min(DRAWER_WIDTH_PX, size.width) / 2, yPx: 0 };
  return { xPx: 0, yPx: -(SHEET_COLLAPSED * size.height) / 2 };
}

function isDrawerViewport(width: number): boolean {
  if (typeof globalThis.matchMedia === "function") return globalThis.matchMedia(DRAWER_QUERY).matches;
  return width >= 768;
}

/**
 * Moves the camera to `position`, looking at the origin, and refreshes its world matrix so a
 * click before the next frame already raycasts from there (module-level: it mutates the camera).
 */
function placeCamera(camera: Camera, position: { x: number; y: number; z: number }): void {
  camera.position.set(position.x, position.y, position.z);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
}

function cameraFov(camera: Camera): number {
  return camera instanceof PerspectiveCamera ? camera.fov : DEFAULT_FOV_DEG;
}

/**
 * Eases the camera to the selected domain's centre whenever the selection changes, including
 * a deep-linked selection at mount (AESTHETICS.md §6). The inspector opens with any selection,
 * so the domain lands in the middle of the area the drawer or sheet leaves visible. When the
 * selection is cleared (the panel closes) and the camera has not moved since, it eases back so
 * that point sits at the canvas centre again. The move cancels as soon as the user grabs or
 * zooms the globe. Must be called after `useOrbitControls()` in the same component: its frame
 * callback then runs after `controls.update()`, so the focus position wins for the frames it
 * animates, and OrbitControls simply continues from wherever the move left the camera.
 */
function useCameraFocus(): void {
  const data = usePlanetData();
  const selectedId = useAppState(selectSelectedId);
  const camera = useThree((state) => state.camera);
  const domElement = useThree((state) => state.gl.domElement);
  const getState = useThree((state) => state.get);
  const focusRef = useRef<CameraFocus | null>(null);
  /** The last off-centre focus: its domain centre and the camera position it ended at. */
  const lastFocusRef = useRef<{ center: LonLat; end: Vector3 } | null>(null);

  useEffect(() => {
    const domain = selectedId === null ? undefined : data.byId.get(selectedId);
    const from = { x: camera.position.x, y: camera.position.y, z: camera.position.z };
    const reducedMotion = getReducedMotionQuery()?.matches ?? false;
    let focus: CameraFocus;
    if (domain === undefined) {
      // Panel closed: re-centre the last focused point, unless the user has moved the globe.
      const last = lastFocusRef.current;
      lastFocusRef.current = null;
      if (last === null || camera.position.angleTo(last.end) > UNMOVED_EPSILON_RAD) return;
      focus = startCameraFocus({ from, center: last.center, startMs: performance.now(), reducedMotion });
    } else {
      // Read the viewport size only when a focus starts: resizing never re-runs it.
      const { size } = getState();
      const { xPx, yPx } = drawerFocusOffset(size, isDrawerViewport(size.width));
      const offset = {
        xPx,
        yPx,
        viewportWidth: size.width,
        viewportHeight: size.height,
        fovDeg: cameraFov(camera),
      };
      focus = startCameraFocus({
        from,
        center: domain.center,
        startMs: performance.now(),
        reducedMotion,
        offset,
        minDistance: MIN_DISTANCE,
      });
      const end = focus.sample(Number.POSITIVE_INFINITY)?.position;
      lastFocusRef.current = end === undefined ? null : { center: domain.center, end: new Vector3(end.x, end.y, end.z) };
    }
    // An instant move (reduced motion) lands now, not on the next frame: a click right after
    // the selection changes must already hit what the user sees.
    const now = focus.sample(performance.now());
    if (now?.done === true) {
      placeCamera(camera, now.position);
      focusRef.current = null;
      return;
    }
    focusRef.current = focus;
    return () => focus.cancel();
  }, [selectedId, data, camera, getState]);

  useEffect(() => {
    const cancel = () => {
      focusRef.current?.cancel();
      focusRef.current = null;
    };
    domElement.addEventListener("pointerdown", cancel);
    domElement.addEventListener("wheel", cancel, { passive: true });
    return () => {
      domElement.removeEventListener("pointerdown", cancel);
      domElement.removeEventListener("wheel", cancel);
    };
  }, [domElement]);

  useFrame(() => {
    const focus = focusRef.current;
    if (focus === null) return;
    const sample = focus.sample(performance.now());
    if (sample === null) {
      focusRef.current = null;
      return;
    }
    placeCamera(camera, sample.position);
    if (sample.done) focusRef.current = null;
  });
}

/**
 * Every compiled program in `scene`, once each. Reading a program's uniform and attribute
 * tables waits for the GPU process, so `useWarmStart` reads them one program per task instead
 * of all in the first frame.
 */
function compiledPrograms(gl: WebGLRenderer, scene: Object3D): WebGLProgram[] {
  const programs = new Set<WebGLProgram>();
  scene.traverse((object) => {
    const material = (object as Partial<Mesh>).material;
    if (material === undefined) return;
    for (const one of Array.isArray(material) ? material : [material]) {
      const program = (gl.properties.get(one) as { currentProgram?: WebGLProgram }).currentProgram;
      if (program !== undefined) programs.add(program);
    }
  });
  return [...programs];
}

/**
 * The parts of `scene` to draw one at a time while warming up: each top-level object, except
 * that a group (such as the planet's tiles) contributes its children one by one.
 */
function warmUpParts(scene: Scene): Object3D[] {
  return scene.children.flatMap((child) => (child.type === "Group" ? [...child.children] : [child]));
}

/**
 * Draws `scene` with only `part` of it visible (module-level: it toggles visibility), so the
 * part's geometry buffers are uploaded in a frame of their own. Every sibling of the part and
 * of its ancestors is hidden for the frame, then shown again. The boot overlay still covers
 * the canvas, so these partial frames are never seen.
 */
function drawPartAlone(gl: WebGLRenderer, scene: Scene, camera: Camera, part: Object3D): void {
  const hidden: Object3D[] = [];
  for (let node = part; node.parent !== null; node = node.parent) {
    for (const sibling of node.parent.children) {
      if (sibling === node || !sibling.visible) continue;
      sibling.visible = false;
      hidden.push(sibling);
    }
  }
  gl.render(scene, camera);
  for (const object of hidden) object.visible = true;
}

/**
 * Uploads `textures` one per frame. Each upload waits until the GPU has finished the one before
 * (a fence), because queued-up copies otherwise make one upload stall the main thread for
 * 30 ms while the GPU catches up.
 */
async function uploadPaced(gl: WebGLRenderer, textures: readonly Texture[], cancelled: () => boolean): Promise<void> {
  const context = gl.getContext();
  const fences = context instanceof WebGL2RenderingContext;
  let sync: WebGLSync | null = null;
  let next = 0;
  while (next < textures.length) {
    await nextFrame();
    if (cancelled()) return;
    if (sync !== null && fences) {
      if (context.getSyncParameter(sync, context.SYNC_STATUS) !== context.SIGNALED) continue;
      context.deleteSync(sync);
      sync = null;
    }
    const texture = textures[next];
    next += 1;
    if (texture === undefined) continue;
    gl.initTexture(texture);
    if (fences) {
      sync = context.fenceSync(context.SYNC_GPU_COMMANDS_COMPLETE, 0);
      context.flush();
    }
  }
  if (sync !== null && fences) context.deleteSync(sync);
}

/**
 * F-45 diagnostics: `?perf` in the URL logs the warm-up stage timings (shader compile,
 * program tables, texture upload, per-part draws, first frame) so a throttled profile can
 * be taken without devtools. Inert otherwise.
 */
const PERF_ENABLED = typeof window !== "undefined" && new URLSearchParams(window.location.search).has("perf");

function perfLog(stage: string, since: number): void {
  if (PERF_ENABLED) console.info(`[globe perf] ${stage}: ${Math.round(performance.now() - since)} ms`);
}

/**
 * Holds back rendering until the scene is complete (`textures` are the painted fill tiles,
 * `null` until then; `ready` covers the other parts), then warms the GPU up in separate tasks
 * so that no main-thread task blocks for long (Lighthouse's TTI counts every task over 50 ms
 * at its 4× CPU slowdown, i.e. 12.5 ms here):
 * 1. `compileAsync` compiles the shaders, one scene part per task (off the main thread where
 *    KHR_parallel_shader_compile exists; without it the first frame waits for the driver);
 * 2. the program tables are read, one program per task;
 * 3. the fill tiles are uploaded, one per frame, each after the GPU finished the last;
 * 4. each scene part (each planet tile on its own) is drawn alone once, one per frame, which
 *    uploads its geometry;
 * 5. rendering starts, and `onDrawn` fires once the first frame is out.
 * Rendering is taken over with a priority-1 frame callback, which runs after every other one,
 * as R3F's own render would.
 */
function useWarmStart(ready: boolean, textures: readonly Texture[] | null, onDrawn: () => void): void {
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  const camera = useThree((state) => state.camera);
  const [warm, setWarm] = useState(false);
  const drawnRef = useRef(false);

  useEffect(() => {
    if (!ready || textures === null) return;
    let cancelled = false;
    const isCancelled = () => cancelled;
    const warmUp = async () => {
      const started = performance.now();
      // A failed warm-up only means the first frame compiles the shaders itself.
      const compiling: Promise<unknown>[] = [];
      for (const part of [...scene.children]) {
        await nextTask();
        if (cancelled) return;
        compiling.push(gl.compileAsync(part, camera, scene).catch(() => undefined));
      }
      await Promise.all(compiling);
      perfLog("shaders compiled", started);
      if (cancelled) return;
      for (const program of compiledPrograms(gl, scene)) {
        await nextTask();
        if (cancelled) return;
        program.getUniforms(); // three caches both tables on the program
        program.getAttributes();
      }
      perfLog("program tables", started);
      await uploadPaced(gl, textures, isCancelled);
      perfLog("textures uploaded", started);
      for (const part of warmUpParts(scene)) {
        await nextFrame();
        if (cancelled) return;
        drawPartAlone(gl, scene, camera, part);
      }
      perfLog("parts drawn", started);
      await nextFrame();
      if (!cancelled) {
        perfLog("warm-up done", started);
        setWarm(true);
      }
    };
    void warmUp();
    return () => {
      cancelled = true;
    };
  }, [ready, textures, gl, scene, camera]);

  useFrame((state) => {
    if (!warm) return;
    state.gl.render(state.scene, state.camera);
    if (drawnRef.current) return;
    drawnRef.current = true;
    setTimeout(onDrawn, 0);
  }, 1);
}

/**
 * Production builds skip three's shader error checks: reading the program info log right after
 * a parallel compile blocks the main thread until the driver finishes (over 100 ms on ANGLE /
 * D3D11). Development keeps them, so a broken shader still reports its log.
 */
function disableShaderErrorChecks({ gl }: { gl: WebGLRenderer }): void {
  gl.debug.checkShaderErrors = import.meta.env.DEV;
}

/** Resolves after the next animation frame, which gives the GPU a frame for the work queued before it. */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

/** Resolves in a later task, so the work before and after it never share one. */
function nextTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** R3F's default device-pixel-ratio range for `<Canvas>` (`dpr={[1, 2]}`). */
const DPR_RANGE = [1, 2] as const;

/**
 * The WebGL extensions three's renderer asks for while it starts and warms up (its
 * `WebGLExtensions.init` list, anisotropic filtering and parallel shader compile). The first
 * `getExtension` call for each is a round trip to the GPU process, so they are enabled ahead of
 * time, one per task, and three's own calls then only read the browser's cache.
 */
const WARM_EXTENSIONS = [
  "EXT_color_buffer_float",
  "WEBGL_clip_cull_distance",
  "OES_texture_float_linear",
  "EXT_color_buffer_half_float",
  "WEBGL_multisampled_render_to_texture",
  "WEBGL_render_shared_exponent",
  "EXT_texture_filter_anisotropic",
  "KHR_parallel_shader_compile",
] as const;

/**
 * Creates the renderer (a transparent, antialiased WebGL context) over several tasks of its
 * own: R3F awaits an async factory, so the canvas mount, the context creation, three's
 * renderer set-up and the first scene commit never share one task. The renderer is also sized
 * here (device pixel ratio, then the container's size, as R3F will ask for), because each
 * resize reallocates the antialiased drawing buffer; R3F's own calls then find nothing to change.
 */
async function createRendererLater(defaults: WebGLRendererParameters): Promise<WebGLRenderer> {
  const canvas = defaults.canvas as HTMLCanvasElement;
  const pixelRatio = Math.min(Math.max(DPR_RANGE[0], window.devicePixelRatio || 1), DPR_RANGE[1]);
  await nextTask();
  // The drawing buffer is allocated at its final size (as `setSize` below will set it), so
  // the antialiased buffers are not allocated twice.
  const box = canvas.parentElement?.getBoundingClientRect();
  const sized = box !== undefined && box.width > 0 && box.height > 0;
  if (sized) {
    canvas.width = Math.floor(box.width * pixelRatio);
    canvas.height = Math.floor(box.height * pixelRatio);
  }
  // The attributes three would ask for with these parameters.
  const context = canvas.getContext("webgl2", {
    alpha: true,
    antialias: true,
    depth: true,
    stencil: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: false,
    powerPreference: defaults.powerPreference ?? "default",
    failIfMajorPerformanceCaveat: false,
  });
  for (const name of WARM_EXTENSIONS) {
    await nextTask();
    context?.getExtension(name);
  }
  await nextTask();
  const renderer = new WebGLRenderer({ ...defaults, ...(context === null ? {} : { context }), alpha: true, antialias: true });
  await nextTask();
  renderer.capabilities.getMaxAnisotropy(); // cached by three for the planet's textures
  if (sized) {
    // Same buffer size as the canvas already has, so neither call reallocates it (a plain
    // `setPixelRatio` would first resize it to the CSS size times the ratio).
    renderer.setDrawingBufferSize(box.width, box.height, pixelRatio);
    renderer.setSize(box.width, box.height);
  } else {
    renderer.setPixelRatio(pixelRatio);
  }
  await nextTask();
  return renderer;
}

interface GlobeProps {
  onPointer: (position: PointerPosition) => void;
  /** Called once the first frame of the complete globe is drawn. */
  onDrawn: () => void;
}

const Globe = memo(function Globe({ onPointer, onDrawn }: GlobeProps) {
  const [stage, setStage] = useState(0);
  const [textures, setTextures] = useState<Texture[] | null>(null);
  const [bordersReady, setBordersReady] = useState(false);
  useEffect(() => {
    if (stage >= SCENE_STAGES) return;
    const timer = setTimeout(() => setStage(stage + 1), 0);
    return () => clearTimeout(timer);
  }, [stage]);
  const markTextureReady = useCallback((painted: Texture[]) => setTextures(painted), []);
  const markBordersReady = useCallback(() => setBordersReady(true), []);
  useWarmStart(stage >= SCENE_STAGES && bordersReady, textures, onDrawn);

  const autoRotate = useOrbitControls();
  useCameraFocus();
  // Any selection (globe, list, search, deep link) holds auto-rotate off, so it never turns
  // the focused domain away; clearing it restarts the 30 s idle window.
  const selectedId = useAppState(selectSelectedId);
  useEffect(() => autoRotate.hold(selectedId !== null), [autoRotate, selectedId]);
  const colors = useMemo(() => readGlobeColors(), []);

  return (
    <>
      {stage >= 1 && (
        <PlanetMesh
          palette={colors.palette}
          highlight={colors.highlight}
          onPointer={onPointer}
          onTextureReady={markTextureReady}
        />
      )}
      {stage >= 2 && <Graticule color={colors.graticule.color} opacity={colors.graticule.opacity} />}
      {stage >= 3 && <BorderLines color={colors.border} onReady={markBordersReady} />}
      {stage >= 4 && <ShieldWall color={colors.accent} />}
    </>
  );
});

/**
 * Renders `children` one task after it mounts. The canvas's first commit (R3F's root render,
 * inside React DOM's commit) then holds only R3F's own set-up; the scene's components and their
 * hooks mount in a commit of their own.
 */
function MountInNextTask({ children }: { children: ReactNode }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setMounted(true), 0);
    return () => clearTimeout(timer);
  }, []);
  return mounted ? children : null;
}

/** The hovered domain's name next to the cursor (pointer devices only). */
function GlobeTooltip({ position }: { position: PointerPosition }) {
  const data = usePlanetData();
  const hoveredId = useAppState(selectHoveredId);
  const label = hoveredId === null ? null : (data.byId.get(hoveredId)?.name ?? null);
  return <Tooltip label={label} position={position} />;
}

const pulseScratch = new Vector3();

/** Moves the pulse over `point`, or hides it while `point` faces away or is off screen (module-level: it mutates the camera's matrices). */
function placePulse(element: HTMLElement, point: Vector3, camera: Camera, size: { width: number; height: number }): void {
  if (!isFacingCamera(point, camera.position)) {
    placeMarker(element, null);
    return;
  }
  camera.updateMatrixWorld();
  pulseScratch.copy(point).project(camera);
  const onScreen = Math.abs(pulseScratch.x) <= 1 && Math.abs(pulseScratch.y) <= 1;
  placeMarker(
    element,
    onScreen ? { x: ((pulseScratch.x + 1) / 2) * size.width, y: ((1 - pulseScratch.y) / 2) * size.height } : null,
  );
}

/**
 * Inside the `<Canvas>`: while the selection pulse plays (registered in `registry` under the
 * selected domain's id), places it over the domain centre every frame, so it follows the camera
 * focus. Mount it after `Globe`, so it sees the camera's final position for the frame.
 */
function PulseProjector({ registry }: { registry: MarkerRegistry }) {
  const data = usePlanetData();
  const selectedId = useAppState(selectSelectedId);
  const camera = useThree((state) => state.camera);
  const size = useThree((state) => state.size);
  const point = useMemo(() => {
    const domain = selectedId === null ? undefined : data.byId.get(selectedId);
    if (domain === undefined) return null;
    const p = lonLatToVec3(domain.center.lon, domain.center.lat, 1);
    return new Vector3(p.x, p.y, p.z);
  }, [data, selectedId]);

  useFrame(() => {
    if (point === null || selectedId === null) return;
    const element = registry.get(selectedId);
    if (element !== undefined) placePulse(element, point, camera, size);
  });
  return null;
}

/**
 * Inside the `<Canvas>`: counter-rotates the compass rose's marker ring with the camera
 * azimuth every frame (F-47), so the rose keeps indicating world north while the globe spins.
 * The azimuth is `atan2(x, z)` of the camera position — the same angle OrbitControls reports
 * as `getAzimuthalAngle()` (three's `Spherical.theta`). Mount it after the controls and the
 * camera focus so it sees the camera's final position for the frame; like every `useFrame`
 * it freezes while the keep-alive view is hidden (`frameloop="never"`), which is correct —
 * the rose resumes with the scene. Writes the CSS transform straight onto the ring `<g>`,
 * the same direct-DOM pattern as `MarkerProjector` (no React re-render).
 */
function CompassRoseProjector({ ringRef }: { ringRef: RefObject<SVGGElement | null> }) {
  const camera = useThree((state) => state.camera);
  useFrame(() => {
    const ring = ringRef.current;
    if (ring === null) return;
    const azimuth = Math.atan2(camera.position.x, camera.position.z);
    ring.style.transform = `rotate(${compassRotationDeg(azimuth).toFixed(3)}deg)`;
  });
  return null;
}

interface GlobePulseLayerProps {
  registry: MarkerRegistry;
  /** Defaults to the app-wide store; tests pass their own. */
  store?: AppStore;
}

/**
 * DOM overlay for the selection pulse (AESTHETICS §6): one `accent` ring, 600 ms, once per
 * selection, never under reduced motion. `PulseProjector` positions it in screen space, so the
 * ring has the same pixel size as the map's.
 */
export function GlobePulseLayer({ registry, store = appStore }: GlobePulseLayerProps) {
  const selectedId = useAppState(selectSelectedId, store);
  const pulse = useSelectionPulse(selectedId);
  if (pulse === null) return null;
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
      <div
        key={pulse.key}
        data-selection-pulse={pulse.id}
        ref={(element) => {
          if (element === null) return;
          registry.attach(pulse.id, element);
          return () => registry.detach(pulse.id, element);
        }}
        className="absolute top-0 left-0"
      >
        <svg width={PULSE_BOX_PX} height={PULSE_BOX_PX} className="block overflow-visible">
          <circle
            cx={PULSE_BOX_PX / 2}
            cy={PULSE_BOX_PX / 2}
            r={PULSE_RADIUS_PX}
            fill="none"
            className="selection-pulse stroke-accent"
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      </div>
    </div>
  );
}

/** The 3D globe view: a transparent canvas, so `bg` and the vignette show through. */
export default function GlobeView({ active = true }: { active?: boolean }) {
  const [pointer, setPointer] = useState<PointerPosition>(null);
  const data = usePlanetData();
  // Shared between the projector inside the canvas and the DOM marker layer above it.
  const [markers] = useState(() => new MarkerRegistry());
  const [pulses] = useState(() => new MarkerRegistry());
  // F-33 region-name labels: computed once per data load / viewport-height change,
  // projected every frame by `LabelProjector` through a ref (never re-creates the canvas).
  const [labelRegistry] = useState(() => new LabelRegistry());
  const labelSetRef = useRef<GlobeLabels>({ items: [], isFree: () => true, isWater: () => true });
  const [labels, setLabels] = useState<GlobeLabelItem[]>([]);
  const rootRef = useRef<HTMLDivElement>(null);
  // F-47 compass rose: the DOM overlay's rotating marker ring, written per frame by
  // `CompassRoseProjector` inside the canvas.
  const roseRingRef = useRef<SVGGElement>(null);
  const selectedId = useAppState(selectSelectedId);
  const [viewportHeight, setViewportHeight] = useState(0);

  // Label placement depends on the viewport height (px-per-degree); recompute when it
  // settles. jsdom has no ResizeObserver: the compute falls back to a default height.
  useEffect(() => {
    const element = rootRef.current;
    if (element === null || typeof ResizeObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const observer = new ResizeObserver(() => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => setViewportHeight(element.clientHeight), 150);
    });
    observer.observe(element);
    setViewportHeight(element.clientHeight);
    return () => {
      observer.disconnect();
      if (timer !== null) clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void computeGlobeLabels(data, viewportHeight).then((result) => {
      if (cancelled) return;
      labelSetRef.current = result;
      setLabels(result.items);
    });
    return () => {
      cancelled = true;
    };
  }, [data, viewportHeight]);

  // Keep the boot overlay up until the first frame is drawn (see `useWarmStart`).
  const gate = useContext(ViewReadyGateContext);
  const releaseRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (gate === null) return;
    const release = gate.hold();
    releaseRef.current = release;
    return release;
  }, [gate]);
  const markDrawn = useCallback(() => releaseRef.current?.(), []);

  // Keep-alive (F-45): the view stays mounted while another view is shown. `frameloop`
  // pauses the render loop while hidden — an invisible WebGL canvas must not burn GPU —
  // and resuming renders the preserved scene (camera, textures, compiled shaders) in one
  // frame, which is what makes switching back to the globe instant.
  // The canvas never re-renders for pointer moves; only the tooltip does.
  const canvas = useMemo(
    () => (
      <Canvas
        gl={createRendererLater}
        camera={{ position: [0, 0, CAMERA_DISTANCE], fov: DEFAULT_FOV_DEG, near: 0.1, far: 100 }}
        frameloop={active ? "always" : "never"}
        // A click on empty space (no globe under the cursor, no drag) clears the selection.
        onPointerMissed={() => appStore.select(null)}
        onCreated={disableShaderErrorChecks}
      >
        <MountInNextTask>
          <Globe onPointer={setPointer} onDrawn={markDrawn} />
          {/* After Globe, so its frame callback sees the camera after controls and focus moved it. */}
          <MarkerProjector registry={markers} />
          <LabelProjector registry={labelRegistry} labels={labelSetRef} />
          <PulseProjector registry={pulses} />
          {/* Last, so it reads the camera after controls.update() and the camera focus. */}
          <CompassRoseProjector ringRef={roseRingRef} />
        </MountInNextTask>
      </Canvas>
    ),
    [markers, pulses, labelRegistry, markDrawn, active],
  );

  return (
    // The vignette sits behind the transparent canvas; the scanlines lie over it, under the markers.
    <div ref={rootRef} data-testid="globe-view" className="globe-vignette absolute inset-0">
      {canvas}
      <div aria-hidden="true" className="scanlines pointer-events-none absolute inset-0" />
      <GlobePulseLayer registry={pulses} />
      <MarkerLayer registry={markers} labelRegistry={labelRegistry} labels={labels} />
      {/* F-47: floating at the bottom-right corner (where the map keeps its zoom pair); the
          marker ring counter-rotates with camera azimuth via `CompassRoseProjector`. */}
      <CompassRose inspectorOpen={selectedId !== null} ringRef={roseRingRef} />
      <GlobeTooltip position={pointer} />
    </div>
  );
}
