/**
 * Проба Фазы 1: город на Three.js — стриминг тайлов buildings.pmtiles по
 * камере, батчинг (1 mesh заливки + 1 линия контура на тайл), LOD по зуму
 * (плоской план → экструзия → окна), ортокамера с паном и зумом.
 *
 * Три вещи, которые здесь проверяются числом:
 *  1) 5 000+ домов одновременно из 8+ тайлов, draw calls — десятки, не тысячи;
 *  2) переход 2D→3D непрерывный: uHeightMix/uWindowMix плавно едут по зуму,
 *     поэтому нет «прыжка» между планом и объёмом;
 *  3) тайлы вне области + запас выгружаются, геометрии не растут при пане.
 *
 * Вся сцена в метрах от ORIGIN (см. projection.ts), меши без трансформаций.
 */

import * as THREE from "three";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import type { PMTiles } from "pmtiles";
import {
  MIN_TILE_ZOOM,
  ORIGIN,
  TILE_EXTENT,
  latAt,
  lonAt,
  metersAt,
  tileKey,
  tilePointToMeters,
  tileSizeM,
  tileXForLon,
  tileYForLat,
  type XY,
} from "./projection";
import { createArchive, parseTile, type Building } from "./tiles";
import { TileGeometryBuilder, type TileGeometry } from "./geometry";
import {
  PAPER,
  createFillMaterial,
  createOutlineMaterial,
  createWindowTexture,
  type LodUniforms,
} from "./materials";

/* ---------------------------------------------------------------- параметры */

const CAM_DIST = 24000;
/** Порог «плоского плана» в мировых единицах кадра (высота frustum, м). */
const LOD_HEIGHT = { far: 2000, near: 700 };
const LOD_WINDOW = { far: 620, near: 180 };
/** Плоский режим включаем, когда высота почти нулевая — стены не рисуем. */
const FLAT_EPSILON = 0.02;
const MAX_TILES = 40;
/** Бюджет сборки геометрии в кадре, мс. */
const PUMP_BUDGET = 4;
/** Сколько тайлов грузим одновременно. */
const MAX_IN_FLIGHT = 3;

const smoothstep = (edge0: number, edge1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

const round = (n: number, digits = 0): number => {
  const p = 10 ** digits;
  return Math.round(n * p) / p;
};

const percentile = (values: number[], p: number): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))));
  return sorted[index];
};

const avg = (values: number[]): number =>
  values.length === 0 ? 0 : values.reduce((sum, v) => sum + v, 0) / values.length;

/* -------------------------------------------------------------------- типы */

export type CityStats = {
  buildings: number;
  noRoof: number;
  tiles: number;
  tilesLoading: number;
  tileZoom: number;
  heightM: number;
  centerX: number;
  centerZ: number;
  spanM: number;
  calls: number;
  triangles: number;
  geometries: number;
  textures: number;
  frameMs: number;
  frameP95: number;
  renderMs: number;
  fps: number;
  heightMix: number;
  windowMix: number;
  bufferMB: number;
  heapMB: number;
};

export type MeasureResult = {
  frames: number;
  frameMs: number;
  frameP95: number;
  renderMs: number;
  renderP95: number;
  fps: number;
  calls: number;
  triangles: number;
  buildings: number;
  tiles: number;
  geometries: number;
  textures: number;
  bufferMB: number;
  heapMB: number;
  heightMix: number;
  windowMix: number;
};

export type TileTimings = {
  built: number;
  evicted: number;
  requests: number;
  fetchP50: number;
  fetchP95: number;
  parseP50: number;
  parseP95: number;
  buildP50: number;
  buildP95: number;
  totalP50: number;
  totalP95: number;
  samples: { parse: number[]; build: number[]; total: number[]; fetch: number[] };
};

export type CityHandle = {
  stats: CityStats;
  snapshot: () => CityStats;
  measure: (frames?: number, options?: { panX?: number; panZ?: number }) => Promise<MeasureResult>;
  waitForStream: (timeoutMs?: number) => Promise<void>;
  setView: (next: { cx?: number; cz?: number; height?: number }) => void;
  panBy: (dx: number, dz: number) => void;
  zoomBy: (factor: number) => void;
  resize: (width: number, height: number) => void;
  tileTimings: () => TileTimings;
  dispose: () => void;
  debug: {
    scene: THREE.Scene;
    camera: THREE.OrthographicCamera;
    renderer: THREE.WebGLRenderer;
    lod: LodUniforms;
  };
};

export type CityGlobal = CityHandle & { ready: boolean; error?: string };

declare global {
  interface Window {
    __probe3dCity?: Partial<CityGlobal> & { ready: boolean; error?: string };
  }
}

type TileEntry = {
  key: string;
  z: number;
  x: number;
  y: number;
  state: "fetch" | "build" | "ready";
  buildings: Building[] | null;
  builder: TileGeometryBuilder | null;
  geometry: TileGeometry | null;
  mesh: THREE.Mesh | null;
  outline: LineSegments2 | null;
  parseMs: number;
  buildMs: number;
  count: number;
  bytes: number;
  noRoof: number;
  flat: boolean | null;
};

type Heap = { usedJSHeapSize: number };
const heapSize = (): number => {
  const memory = (performance as unknown as { memory?: Heap }).memory;
  return memory ? round(memory.usedJSHeapSize / 1024 / 1024, 1) : 0;
};

/* Направление изометрии r01: подъём 35.264°, азимут 45°. */
function isoDirection(): THREE.Vector3 {
  const elevation = THREE.MathUtils.degToRad(35.264);
  const azimuth = THREE.MathUtils.degToRad(45);
  return new THREE.Vector3(
    Math.cos(elevation) * Math.sin(azimuth),
    Math.sin(elevation),
    Math.cos(elevation) * Math.cos(azimuth),
  ).normalize();
}

/* -------------------------------------------------------------------- сцена */

export async function createCityScene(
  canvas: HTMLCanvasElement,
  host: HTMLElement,
  options: { onStats?: (stats: CityStats) => void; onStatus?: (text: string) => void } = {},
): Promise<CityHandle> {
  const onStats = options.onStats;
  const onStatus = options.onStatus;

  onStatus?.("открываю buildings.pmtiles…");
  const archive: PMTiles = createArchive();

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.setClearColor(new THREE.Color(PAPER), 1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(PAPER);

  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 60000);
  camera.up.set(0, 1, 0);

  const windowTexture = createWindowTexture();
  const { material: fillMaterial, uniforms: lod } = createFillMaterial(windowTexture);
  const { material: outlineMaterial } = createOutlineMaterial(lod, 1, 1);

  const origin = metersAt(ORIGIN.lon, ORIGIN.lat);
  const view = { cx: origin[0], cz: origin[1], height: 2200 };

  let width = host.clientWidth || 1280;
  let height = host.clientHeight || 720;
  /** Обновить HUD сразу после смены вида: иначе кадр снимает старые числа. */
  let forceStats = false;

  const cameraDir = isoDirection();
  const tmpVec = new THREE.Vector3();
  const tmpForward = new THREE.Vector3();

  const applyCamera = () => {
    camera.position.set(view.cx, 0, view.cz).addScaledVector(cameraDir, CAM_DIST);
    camera.lookAt(view.cx, 0, view.cz);
    camera.updateMatrixWorld(true);
    const aspect = Math.max(0.2, width / height);
    camera.left = (-view.height * aspect) / 2;
    camera.right = (view.height * aspect) / 2;
    camera.top = view.height / 2;
    camera.bottom = -view.height / 2;
    camera.updateProjectionMatrix();
  };

  /* --------------------------------------------------------------- стриминг */

  const tiles = new Map<string, TileEntry>();
  const missing = new Set<string>();
  let inFlight = 0;
  let requests = 0;
  let built = 0;
  let evicted = 0;
  let tileZoom = 14;
  let neededSig = "";
  let dirty = true;
  let flatMode = false;
  const timings = { parse: [] as number[], build: [] as number[], total: [] as number[], fetch: [] as number[] };

  const spanM = (): number => {
    const quad = groundQuad();
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const [x, z] of quad) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    return Math.round(Math.max(maxX - minX, maxZ - minZ));
  };

  /** Четыре точки земли под углами кадра (ортокамера → все лучи параллельны). */
  function groundQuad(): XY[] {
    camera.getWorldDirection(tmpForward);
    const points: XY[] = [];
    for (const [nx, ny] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ]) {
      tmpVec.set(nx, ny, -1).unproject(camera);
      const t = -tmpVec.y / tmpForward.y;
      points.push([tmpVec.x + tmpForward.x * t, tmpVec.z + tmpForward.z * t]);
    }
    return points;
  }

  /** Точка земли под экранными координатами (для зума по курсору). */
  function groundAt(px: number, py: number): XY {
    camera.getWorldDirection(tmpForward);
    const ndcX = (px / width) * 2 - 1;
    const ndcY = -(py / height) * 2 + 1;
    tmpVec.set(ndcX, ndcY, -1).unproject(camera);
    const t = -tmpVec.y / tmpForward.y;
    return [tmpVec.x + tmpForward.x * t, tmpVec.z + tmpForward.z * t];
  }

  /** Зум тайлов: примерно 2 тайла по высоте кадра. */
  const tileZoomFor = (viewHeight: number): number => {
    const target = 0.55 * viewHeight;
    const z = Math.round(Math.log2(tileSizeM(0) / target));
    return Math.min(14, Math.max(MIN_TILE_ZOOM, z));
  };

  const screenRect = (z: number, x: number, y: number): [number, number, number, number] => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [gx, gy] of [
      [0, 0],
      [TILE_EXTENT, 0],
      [TILE_EXTENT, TILE_EXTENT],
      [0, TILE_EXTENT],
    ]) {
      const [mx, mz] = tilePointToMeters(z, x, y, TILE_EXTENT, gx, gy);
      tmpVec.set(mx, 0, mz).project(camera);
      const sx = (tmpVec.x * 0.5 + 0.5) * width;
      const sy = (-tmpVec.y * 0.5 + 0.5) * height;
      minX = Math.min(minX, sx);
      maxX = Math.max(maxX, sx);
      minY = Math.min(minY, sy);
      maxY = Math.max(maxY, sy);
    }
    return [minX, minY, maxX, maxY];
  };

  /** Тайлы, чей экранный прямоугольник пересекает кадр с запасом padPx. */
  const visibleKeys = (z: number, padPx: number): Set<string> => {
    const keys = new Set<string>();
    const quad = groundQuad();
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const [x, zz] of quad) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, zz);
      maxZ = Math.max(maxZ, zz);
    }
    const x0 = Math.floor(tileXForLon(lonAt(minX), z)) - 1;
    const x1 = Math.floor(tileXForLon(lonAt(maxX), z)) + 1;
    const y0 = Math.floor(tileYForLat(latAt(minZ), z)) - 1;
    const y1 = Math.floor(tileYForLat(latAt(maxZ), z)) + 1;
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const [sx0, sy0, sx1, sy1] = screenRect(z, x, y);
        if (sx1 < -padPx || sx0 > width + padPx) continue;
        if (sy1 < -padPx || sy0 > height + padPx) continue;
        keys.add(tileKey(z, x, y));
      }
    }
    return keys;
  };

  const removeTile = (entry: TileEntry) => {
    if (entry.mesh) scene.remove(entry.mesh);
    if (entry.outline) scene.remove(entry.outline);
    entry.geometry?.fill.dispose();
    entry.geometry?.outline.dispose();
    tiles.delete(entry.key);
    evicted++;
  };

  const startFetch = (entry: TileEntry) => {
    entry.state = "fetch";
    inFlight++;
    requests++;
    const started = performance.now();
    archive
      .getZxy(entry.z, entry.x, entry.y)
      .then((raw) => {
        inFlight--;
        if (tiles.get(entry.key) !== entry) return; // тайл выгрузили, пока грузили
        if (!raw) {
          missing.add(entry.key);
          tiles.delete(entry.key);
          return;
        }
        const parseStart = performance.now();
        timings.fetch.push(parseStart - started);
        let buildings: Building[] = [];
        try {
          buildings = parseTile(raw.data, entry.z, entry.x, entry.y);
        } catch (error) {
          console.warn("[city] тайл не разобран", entry.key, error);
        }
        entry.parseMs = performance.now() - parseStart;
        timings.parse.push(entry.parseMs);
        entry.buildings = buildings;
        entry.count = buildings.length;
        entry.builder = new TileGeometryBuilder();
        entry.state = "build";
      })
      .catch((error) => {
        inFlight--;
        missing.add(entry.key);
        tiles.delete(entry.key);
        console.warn("[city] тайл не загружен", entry.key, error);
      });
  };

  const applyTileLod = (entry: TileEntry) => {
    const geometry = entry.geometry;
    if (!geometry) return;
    if (entry.flat === flatMode) return;
    entry.flat = flatMode;
    if (flatMode) {
      // дальний план: только крыши, только рёбра пятна
      geometry.fill.setDrawRange(geometry.wallVertices, geometry.fillVertices - geometry.wallVertices);
      geometry.outline.instanceCount = geometry.footprintSegments;
    } else {
      geometry.fill.setDrawRange(0, geometry.fillVertices);
      geometry.outline.instanceCount = geometry.segments;
    }
  };

  const finishTile = (entry: TileEntry) => {
    const builder = entry.builder;
    if (!builder) return;
    const geometry = builder.finish();
    entry.builder = null;
    entry.buildMs = builder.durationMs;
    entry.bytes = geometry.bytes;
    entry.noRoof = geometry.noRoof;
    timings.build.push(entry.buildMs);
    timings.total.push(entry.buildMs + entry.parseMs);

    if (geometry.fillVertices === 0) {
      geometry.fill.dispose();
      geometry.outline.dispose();
      entry.state = "ready";
      return;
    }

    entry.geometry = geometry;

    const mesh = new THREE.Mesh(geometry.fill, fillMaterial);
    mesh.frustumCulled = false;
    mesh.name = `tile-${entry.key}`;
    const outline = new LineSegments2(geometry.outline, outlineMaterial);
    outline.frustumCulled = false;
    outline.renderOrder = 2;
    outline.name = `tile-outline-${entry.key}`;
    scene.add(mesh, outline);
    entry.mesh = mesh;
    entry.outline = outline;
    entry.state = "ready";
    built++;
    applyTileLod(entry);
  };

  const pump = (budgetMs: number) => {
    if (tiles.size === 0) return;
    const deadline = performance.now() + budgetMs;
    for (const entry of tiles.values()) {
      if (entry.state !== "build") continue;
      const builder = entry.builder;
      const list = entry.buildings;
      if (!builder || !list) continue;
      const sliceStart = performance.now();
      while (builder.cursor < list.length) {
        const end = Math.min(list.length, builder.cursor + 16);
        while (builder.cursor < end) builder.add(list[builder.cursor++]);
        if (performance.now() - sliceStart > budgetMs * 0.5) break;
      }
      if (builder.cursor >= list.length) finishTile(entry);
      if (performance.now() >= deadline) return;
    }
  };

  const updateStream = () => {
    const padLoad = Math.max(48, height * 0.06);
    let z = tileZoomFor(view.height);
    let load = visibleKeys(z, padLoad);
    while (z > MIN_TILE_ZOOM && load.size > MAX_TILES) {
      z--;
      load = visibleKeys(z, padLoad);
    }
    tileZoom = z;
    const keep = visibleKeys(z, padLoad + height * 0.6);
    const sig = `${z}|${[...load].sort().join(",")}`;
    if (sig === neededSig) return;
    neededSig = sig;

    for (const key of load) {
      if (tiles.has(key) || missing.has(key)) continue;
      const [tz, tx, ty] = key.split("/").map(Number);
      const entry: TileEntry = {
        key,
        z: tz,
        x: tx,
        y: ty,
        state: "fetch",
        buildings: null,
        builder: null,
        geometry: null,
        mesh: null,
        outline: null,
        parseMs: 0,
        buildMs: 0,
        count: 0,
        bytes: 0,
        noRoof: 0,
        flat: null,
      };
      tiles.set(key, entry);
      if (inFlight < MAX_IN_FLIGHT) startFetch(entry);
      else entry.state = "fetch";
    }
    // очередь: свободные слоты добираем в pump
    for (const [key, entry] of tiles) {
      if (!keep.has(key)) removeTile(entry);
    }
  };

  const drainQueue = () => {
    if (inFlight >= MAX_IN_FLIGHT) return;
    for (const entry of tiles.values()) {
      if (entry.state !== "fetch" || entry.buildings) continue;
      startFetch(entry);
      if (inFlight >= MAX_IN_FLIGHT) return;
    }
  };

  const updateLod = () => {
    const heightMix = smoothstep(LOD_HEIGHT.far, LOD_HEIGHT.near, view.height);
    const windowMix = smoothstep(LOD_WINDOW.far, LOD_WINDOW.near, view.height);
    lod.uHeightMix.value = heightMix;
    lod.uWindowMix.value = windowMix;
    const nextFlat = heightMix < FLAT_EPSILON;
    if (nextFlat !== flatMode) {
      flatMode = nextFlat;
      for (const entry of tiles.values()) if (entry.state === "ready") applyTileLod(entry);
    }
  };

  /* ---------------------------------------------------------------- метрики */

  const frameDts: number[] = [];
  let lastTime = 0;
  let lastStatsAt = 0;
  let measureProgram: {
    frames: number;
    panX: number;
    panZ: number;
    dts: number[];
    renders: number[];
    resolve: (result: MeasureResult) => void;
  } | null = null;

  const totals = () => {
    let buildings = 0;
    let bytes = 0;
    let ready = 0;
    let loading = 0;
    let noRoof = 0;
    for (const entry of tiles.values()) {
      if (entry.state === "ready") {
        buildings += entry.count;
        bytes += entry.bytes;
        noRoof += entry.noRoof;
        ready++;
      } else loading++;
    }
    return { buildings, bytes, ready, loading, noRoof };
  };

  const snapshot = (): CityStats => {
    const { buildings, bytes, ready, loading, noRoof } = totals();
    const info = renderer.info;
    const frameMs = avg(frameDts);
    return {
      buildings,
      noRoof,
      tiles: ready,
      tilesLoading: loading,
      tileZoom,
      heightM: Math.round(view.height),
      centerX: Math.round(view.cx),
      centerZ: Math.round(view.cz),
      spanM: spanM(),
      calls: info.render.calls,
      triangles: info.render.triangles,
      geometries: info.memory.geometries,
      textures: info.memory.textures,
      frameMs: round(frameMs, 1),
      frameP95: round(percentile(frameDts, 0.95), 1),
      renderMs: round(lastRenderMs, 1),
      fps: frameMs > 0 ? round(1000 / frameMs, 0) : 0,
      heightMix: round(lod.uHeightMix.value, 2),
      windowMix: round(lod.uWindowMix.value, 2),
      bufferMB: round(bytes / 1024 / 1024, 1),
      heapMB: heapSize(),
    };
  };

  let lastRenderMs = 0;

  const measure = (frames = 120, options2: { panX?: number; panZ?: number } = {}) =>
    new Promise<MeasureResult>((resolve, reject) => {
      if (measureProgram) {
        reject(new Error("замер уже идёт"));
        return;
      }
      measureProgram = {
        frames,
        panX: options2.panX ?? 0,
        panZ: options2.panZ ?? 0,
        dts: [],
        renders: [],
        resolve,
      };
    });

  const waitForStream = (timeoutMs = 60_000) =>
    new Promise<void>((resolve, reject) => {
      const started = performance.now();
      const check = () => {
        drainQueue();
        let pending = 0;
        for (const entry of tiles.values()) if (entry.state !== "ready") pending++;
        if (pending === 0 && inFlight === 0) {
          // метрики HUD — по кадрам уже загруженного вида, без всплесков загрузки
          frameDts.length = 0;
          resolve();
          return;
        }
        if (performance.now() - started > timeoutMs) {
          reject(new Error(`тайлы не догрузились за ${timeoutMs} мс`));
          return;
        }
        requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    });

  /* ------------------------------------------------------------------- цикл */

  const loop = (time: number) => {
    raf = requestAnimationFrame(loop);
    const frameStart = performance.now();
    if (measureProgram) {
      view.cx += measureProgram.panX;
      view.cz += measureProgram.panZ;
      dirty = true;
    }
    if (dirty) {
      applyCamera();
      updateStream();
      dirty = false;
    }
    updateLod();
    drainQueue();
    pump(PUMP_BUDGET);
    renderer.render(scene, camera);
    const renderMs = performance.now() - frameStart;
    lastRenderMs = renderMs;

    if (lastTime > 0) {
      const dt = time - lastTime;
      frameDts.push(dt);
      if (frameDts.length > 120) frameDts.shift();
      if (measureProgram) {
        measureProgram.dts.push(dt);
        measureProgram.renders.push(renderMs);
        if (measureProgram.dts.length >= measureProgram.frames) {
          const program = measureProgram;
          measureProgram = null;
          const current = snapshot();
          program.resolve({
            frames: program.dts.length,
            frameMs: round(avg(program.dts), 1),
            frameP95: round(percentile(program.dts, 0.95), 1),
            renderMs: round(avg(program.renders), 1),
            renderP95: round(percentile(program.renders, 0.95), 1),
            fps: round(1000 / Math.max(0.001, avg(program.dts)), 0),
            calls: current.calls,
            triangles: current.triangles,
            buildings: current.buildings,
            tiles: current.tiles,
            geometries: current.geometries,
            textures: current.textures,
            bufferMB: current.bufferMB,
            heapMB: current.heapMB,
            heightMix: current.heightMix,
            windowMix: current.windowMix,
          });
        }
      }
    }
    lastTime = time;

    if ((forceStats || time - lastStatsAt > 250) && onStats) {
      lastStatsAt = time;
      forceStats = false;
      onStats(snapshot());
    }
  };

  let raf = 0;

  /* ------------------------------------------------------------------ ввод */

  const worldPerPx = () => view.height / height;

  const panByScreen = (dx: number, dy: number) => {
    const w = worldPerPx();
    // мир на 1 px вправо и на 1 px вверх (по земле, iso 35.264/45)
    view.cx -= 0.70710678 * dx * w;
    view.cz += 0.70710678 * dx * w;
    view.cx += -1.22474487 * dy * w;
    view.cz += -1.22474487 * dy * w;
    dirty = true;
  };

  const zoomAt = (factor: number, px: number, py: number) => {
    const before = groundAt(px, py);
    view.height = Math.min(6000, Math.max(70, view.height * factor));
    applyCamera();
    const after = groundAt(px, py);
    view.cx += before[0] - after[0];
    view.cz += before[1] - after[1];
    dirty = true;
  };

  let dragging = false;
  let lastX = 0;
  let lastY = 0;

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    dragging = true;
    lastX = event.clientX;
    lastY = event.clientY;
    canvas.setPointerCapture(event.pointerId);
    canvas.style.cursor = "grabbing";
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!dragging) return;
    const dx = event.clientX - lastX;
    const dy = event.clientY - lastY;
    lastX = event.clientX;
    lastY = event.clientY;
    panByScreen(dx, dy);
  };
  const onPointerUp = (event: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    canvas.releasePointerCapture(event.pointerId);
    canvas.style.cursor = "grab";
  };
  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    const factor = Math.exp(event.deltaY * 0.0015);
    const rect = canvas.getBoundingClientRect();
    zoomAt(factor, event.clientX - rect.left, event.clientY - rect.top);
  };

  canvas.style.cursor = "grab";
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  canvas.addEventListener("wheel", onWheel, { passive: false });

  /* ------------------------------------------------------------------- старт */

  const applySize = (nextWidth: number, nextHeight: number) => {
    if (nextWidth <= 0 || nextHeight <= 0) return;
    width = nextWidth;
    height = nextHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height, false);
    outlineMaterial.resolution.set(width, height);
    applyCamera();
    dirty = true;
  };

  applySize(host.clientWidth || 1280, host.clientHeight || 720);
  applyCamera();
  updateLod();
  updateStream();
  onStatus?.("гружу первые тайлы…");

  // Первые тайлы грузим заранее, чтобы кадр был не пустым.
  while (inFlight < MAX_IN_FLIGHT) {
    const pending = [...tiles.values()].find((entry) => entry.state === "fetch");
    if (!pending) break;
    startFetch(pending);
  }

  renderer.render(scene, camera);
  raf = requestAnimationFrame(loop);

  const observer = new ResizeObserver(() => {
    applySize(host.clientWidth, host.clientHeight);
  });
  observer.observe(host);

  const stats = snapshot();

  const handle: CityHandle = {
    stats,
    snapshot: () => {
      const next = snapshot();
      Object.assign(stats, next);
      return next;
    },
    measure,
    waitForStream,
    setView: (next) => {
      if (next.cx !== undefined) view.cx = next.cx;
      if (next.cz !== undefined) view.cz = next.cz;
      if (next.height !== undefined) view.height = Math.min(6000, Math.max(70, next.height));
      dirty = true;
      forceStats = true;
      // HUD должен показывать кадры ЭТОГО вида, а не загрузку предыдущего.
      frameDts.length = 0;
    },
    panBy: (dx, dz) => {
      view.cx += dx;
      view.cz += dz;
      dirty = true;
      forceStats = true;
    },
    zoomBy: (factor) => {
      view.height = Math.min(6000, Math.max(70, view.height * factor));
      dirty = true;
      forceStats = true;
    },
    resize: (nextWidth, nextHeight) => {
      applySize(nextWidth, nextHeight);
      renderer.render(scene, camera);
      forceStats = true;
      frameDts.length = 0;
    },
    tileTimings: () => ({
      built,
      evicted,
      requests,
      fetchP50: round(percentile(timings.fetch, 0.5), 1),
      fetchP95: round(percentile(timings.fetch, 0.95), 1),
      parseP50: round(percentile(timings.parse, 0.5), 1),
      parseP95: round(percentile(timings.parse, 0.95), 1),
      buildP50: round(percentile(timings.build, 0.5), 1),
      buildP95: round(percentile(timings.build, 0.95), 1),
      totalP50: round(percentile(timings.total, 0.5), 1),
      totalP95: round(percentile(timings.total, 0.95), 1),
      samples: timings,
    }),
    dispose: () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      canvas.removeEventListener("wheel", onWheel);
      for (const entry of [...tiles.values()]) removeTile(entry);
      fillMaterial.dispose();
      outlineMaterial.dispose();
      windowTexture.dispose();
      renderer.dispose();
      delete window.__probe3dCity;
    },
    debug: { scene, camera, renderer, lod },
  };

  window.__probe3dCity = { ...handle, ready: true };
  onStatus?.("");
  return handle;
}
