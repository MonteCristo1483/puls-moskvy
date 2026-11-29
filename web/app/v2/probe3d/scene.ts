/**
 * probe3d — проба-ворота: ловится ли на Three.js вид design/refs3d/r01.jpg
 * (бумажный макет квартала: изометрия 35.264°/45°, кремовые экструзии,
 * чёрный контур, мягкая тень, тёмная плита с hazard-торцами).
 *
 * Данные — настоящие: buildings.pmtiles (MVT, слой `buildings`, свойство `height`).
 * Страница статическая (Next output: export), весь Three.js работает в браузере.
 */

import * as THREE from "three";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { PMTiles } from "pmtiles";
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";

/* ------------------------------------------------------------------ входные */

/** Точка Сокольников из брифа (метро Сокольники / ул. Сокольнический Вал). */
export const PROBE = {
  center: { lat: 55.7893, lon: 37.6795 },
  tileZoom: 14,
  /** Тайл из брифа: 14/9907/5117. Он попадает в выборку 3×3 вокруг центра. */
  startTile: { x: 9907, y: 5117 },
  targetBuildings: 500,
  archive: "/puls-moskvy/data/buildings.pmtiles",
} as const;

const DEFAULT_HEIGHT = 15;
const MAX_HEIGHT = 300;
const PLINTH_THICKNESS = 12;
const PLINTH_PADDING = 25;
/** Линию поднимаем на 15 см: при кадре ~2,5 км это < 0,1 px, зато нет z-fight с крышей. */
const LINE_LIFT = 0.15;
const LINE_WIDTH_CSS = 1;

const COLORS = {
  paper: "#F5F5F2",
  ground: "#F2F1EC",
  wall: "#F1EEE5",
  roof: "#F6F3EA",
  ink: "#1A1917",
  plinth: "#0B0B0C",
  hazard: "#F2671B",
} as const;

const M_PER_DEG_LAT = 110540;
const M_PER_DEG_LON = 111320 * Math.cos((PROBE.center.lat * Math.PI) / 180);

/* -------------------------------------------------------------------- типы */

type XY = [number, number];
type Building = {
  /** Кольца footprint в метрах: [0] — внешнее, дальше — дырки. */
  rings: XY[][];
  height: number;
  cx: number;
  cz: number;
};

export type ProbeStats = {
  buildings: number;
  tiles: number;
  zoom: number;
  /** Длинная сторона плиты, м — показывает реальный масштаб кадра. */
  spanM: number;
  calls: number;
  triangles: number;
  frameMs: number;
  renderMs: number;
  width: number;
  height: number;
};

export type ProbeHandle = {
  stats: ProbeStats;
  snapshot: () => ProbeStats;
  measure: (frames?: number) => Promise<ProbeStats>;
  resize: (width: number, height: number) => ProbeStats;
  /** Для отладки вида: объекты сцены доступны из консоли/Playwright. */
  debug: {
    scene: THREE.Scene;
    camera: THREE.OrthographicCamera;
    renderer: THREE.WebGLRenderer;
    sun: THREE.DirectionalLight;
    walls: THREE.Mesh;
    roofs: THREE.Mesh;
    outline: LineSegments2;
    plateLine: LineSegments2;
  };
  dispose: () => void;
};

export type ProbeGlobal = ProbeHandle & { ready: boolean; error?: string };

declare global {
  interface Window {
    __probe3d?: Partial<ProbeGlobal> & { ready: boolean; error?: string };
  }
}

/* ------------------------------------------------------------------ загрузка */

const round = (n: number) => Math.round(n * 100) / 100;

function metersAt(lon: number, lat: number): XY {
  return [(lon - PROBE.center.lon) * M_PER_DEG_LON, -(lat - PROBE.center.lat) * M_PER_DEG_LAT];
}

/** Точка в координатах тайла (0..extent) → [x, z] в метрах от центра кадра. */
function tilePointToMeters(z: number, tx: number, ty: number, extent: number, px: number, py: number): XY {
  const n = 2 ** z;
  const lon = 360 * ((tx + px / extent) / n) - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty + py / extent)) / n))) * 180) / Math.PI;
  return metersAt(lon, lat);
}

/** Убираем замыкающую точку: дальше кольцо и так обходится по кругу. */
function stripClosing(ring: XY[]): XY[] {
  if (ring.length < 2) return ring;
  const [fx, fz] = ring[0];
  const [lx, lz] = ring[ring.length - 1];
  return Math.abs(fx - lx) < 1e-6 && Math.abs(fz - lz) < 1e-6 ? ring.slice(0, -1) : ring;
}

function ringArea2(ring: XY[]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x0, z0] = ring[i];
    const [x1, z1] = ring[(i + 1) % ring.length];
    a += x0 * z1 - x1 * z0;
  }
  return a;
}

function parseTile(tile: VectorTile, z: number, tx: number, ty: number): Building[] {
  const layer = tile.layers.buildings;
  if (!layer) return [];
  const out: Building[] = [];
  for (let i = 0; i < layer.length; i++) {
    const feature = layer.feature(i);
    if (feature.type !== 3) continue; // 3 = Polygon
    const geometry = feature.loadGeometry();
    if (geometry.length === 0) continue;
    const rings = geometry
      .map((ring) => stripClosing(ring.map((p) => tilePointToMeters(z, tx, ty, layer.extent, p.x, p.y))))
      .filter((ring) => ring.length >= 3);
    if (rings.length === 0) continue;
    const outer = rings[0];
    if (Math.abs(ringArea2(outer)) < 1) continue; // < 1 м² — мусор
    let sx = 0;
    let sz = 0;
    for (const [x, zz] of outer) {
      sx += x;
      sz += zz;
    }
    const rawHeight = Number(feature.properties.height);
    const height = Number.isFinite(rawHeight) && rawHeight > 0 ? Math.min(rawHeight, MAX_HEIGHT) : DEFAULT_HEIGHT;
    out.push({ rings, height, cx: sx / outer.length, cz: sz / outer.length });
  }
  return out;
}

type LoadedCity = { buildings: Building[]; tiles: number; zoom: number };

/** 3×3 тайла z14 вокруг точки + тайл из брифа; если пусто — соседние зумы из архива. */
async function loadCity(onStatus?: (text: string) => void): Promise<LoadedCity> {
  const archive = new PMTiles(PROBE.archive);
  onStatus?.("читаю заголовок архива…");
  const header = await archive.getHeader();
  const zooms: number[] = [];
  const from = Math.min(PROBE.tileZoom, header.maxZoom);
  for (let z = from; z >= header.minZoom; z--) zooms.push(z);
  for (let z = PROBE.tileZoom + 1; z <= header.maxZoom; z++) zooms.push(z);

  let best: LoadedCity | null = null;
  for (const z of zooms) {
    const n = 2 ** z;
    const tx = Math.floor(((PROBE.center.lon + 180) / 360) * n);
    const latRad = (PROBE.center.lat * Math.PI) / 180;
    const ty = Math.floor(
      ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n,
    );
    const keys = new Set<string>();
    if (z === PROBE.tileZoom) keys.add(`${PROBE.startTile.x}/${PROBE.startTile.y}`);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) keys.add(`${tx + dx}/${ty + dy}`);

    onStatus?.(`z${z}: читаю ${keys.size} тайлов…`);
    const buildings: Building[] = [];
    let tiles = 0;
    for (const key of keys) {
      const [x, y] = key.split("/").map(Number);
      const raw = await archive.getZxy(z, x, y);
      if (!raw) continue;
      tiles++;
      buildings.push(...parseTile(new VectorTile(new PbfReader(raw.data)), z, x, y));
    }
    if (buildings.length === 0) continue;
    if (!best || buildings.length > best.buildings.length) best = { buildings, tiles, zoom: z };
    if (best.buildings.length >= PROBE.targetBuildings) break;
  }
  if (!best) throw new Error("в buildings.pmtiles не нашлось домов вокруг Сокольников");
  return best;
}

/* ---------------------------------------------------------------- геометрия */

type Bounds = { minX: number; maxX: number; minZ: number; maxZ: number; maxHeight: number };

/**
 * Плотнейшее ядро из `count` домов в загруженном окне.
 *
 * Данные Сокольников разреженные (парк): 500 ближайших к точке из брифа домов
 * расходятся на ~1,1 км, и кадр превращается в пустую карту. Поэтому центр
 * выбираем по данным в два прохода:
 *  1) «шахматная» метрика max(|dx|,|dz|) — кандидаты, заполняющие прямоугольник,
 *     а не круг с пустыми углами (кандидатов прореживаем, чтобы было быстро);
 *  2) среди лучших кандидатов берём тот, у кого минимальная площадь габарита:
 *     иначе в выборку попадает полоса домов за парком и в плите появляется дыра.
 */
function pickDenseCluster(buildings: Building[], count: number): Building[] {
  const chebyshev = (dx: number, dz: number) => Math.max(Math.abs(dx), Math.abs(dz));

  const candidates: { cx: number; cz: number; radius: number }[] = [];
  for (let i = 0; i < buildings.length; i += 6) {
    const candidate = buildings[i];
    const distances = new Float64Array(buildings.length);
    for (let j = 0; j < buildings.length; j++) {
      distances[j] = chebyshev(buildings[j].cx - candidate.cx, buildings[j].cz - candidate.cz);
    }
    distances.sort();
    candidates.push({
      cx: candidate.cx,
      cz: candidate.cz,
      radius: distances[Math.min(count, distances.length) - 1],
    });
  }
  candidates.sort((a, b) => a.radius - b.radius);

  let best: Building[] = [];
  let bestArea = Infinity;
  for (const candidate of candidates.slice(0, 12)) {
    const selected = [...buildings]
      .sort(
        (a, b) =>
          chebyshev(a.cx - candidate.cx, a.cz - candidate.cz) -
          chebyshev(b.cx - candidate.cx, b.cz - candidate.cz),
      )
      .slice(0, count);
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const b of selected) {
      minX = Math.min(minX, b.cx);
      maxX = Math.max(maxX, b.cx);
      minZ = Math.min(minZ, b.cz);
      maxZ = Math.max(maxZ, b.cz);
    }
    const area = (maxX - minX) * (maxZ - minZ);
    if (area < bestArea) {
      bestArea = area;
      best = selected;
    }
  }
  return best;
}

type CityMeshes = {
  walls: THREE.Mesh;
  roofs: THREE.Mesh;
  outline: LineSegments2;
  outlineMaterial: LineMaterial;
  bounds: Bounds;
};

/**
 * Треугольник с явной нормалью. Порядок вершин доводим до «лицом к нормали»:
 * иначе DoubleSide-материал отдаёт back-face и шейдер переворачивает нормаль
 * (крыши получались чёрными, стены — случайно тёмными).
 */
function pushTri(
  pos: number[],
  nor: number[],
  a: number[],
  b: number[],
  c: number[],
  n: number[],
) {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  const cx = uy * vz - uz * vy;
  const cy = uz * vx - ux * vz;
  const cz = ux * vy - uy * vx;
  const facing = cx * n[0] + cy * n[1] + cz * n[2] >= 0;
  const verts = facing ? [a, b, c] : [a, c, b];
  for (const v of verts) {
    pos.push(v[0], v[1], v[2]);
    nor.push(n[0], n[1], n[2]);
  }
}

/** Стены (экструзия по контуру), плоские крыши (триангуляция с дырками) и чёрные рёбра. */
function buildCity(buildings: Building[]): CityMeshes {
  const wallPos: number[] = [];
  const wallNor: number[] = [];
  const roofPos: number[] = [];
  const roofNor: number[] = [];
  const linePos: number[] = [];
  const bounds: Bounds = {
    minX: Infinity,
    maxX: -Infinity,
    minZ: Infinity,
    maxZ: -Infinity,
    maxHeight: 0,
  };

  const pushWall = (x0: number, z0: number, x1: number, z1: number, h: number, nx: number, nz: number) => {
    const a = [x0, 0, z0];
    const b = [x1, 0, z1];
    const c = [x1, h, z1];
    const d = [x0, h, z0];
    const normal = [nx, 0, nz];
    pushTri(wallPos, wallNor, a, b, c, normal);
    pushTri(wallPos, wallNor, a, c, d, normal);
  };

  for (const building of buildings) {
    const rings = building.rings.map(stripClosing).filter((ring) => ring.length >= 3);
    const outer = rings[0];
    if (!outer) continue;
    const h = building.height;

    for (let i = 0; i < outer.length; i++) {
      const [x0, z0] = outer[i];
      const [x1, z1] = outer[(i + 1) % outer.length];
      const dx = x1 - x0;
      const dz = z1 - z0;
      const len = Math.hypot(dx, dz);
      if (len < 1e-4) continue;
      let nx = dz / len;
      let nz = -dx / len;
      if (nx * ((x0 + x1) / 2 - building.cx) + nz * ((z0 + z1) / 2 - building.cz) < 0) {
        nx = -nx;
        nz = -nz;
      }
      pushWall(x0, z0, x1, z1, h, nx, nz);
    }

    const contour = outer.map(([x, z]) => new THREE.Vector2(x, z));
    const holes = rings.slice(1).map((ring) => ring.map(([x, z]) => new THREE.Vector2(x, z)));
    const faces = THREE.ShapeUtils.triangulateShape(contour, holes);
    const vertices = [...contour, ...holes.flat()];
    for (const face of faces) {
      const points = face.map((index) => vertices[index]);
      pushTri(
        roofPos,
        roofNor,
        [points[0].x, h, points[0].y],
        [points[1].x, h, points[1].y],
        [points[2].x, h, points[2].y],
        [0, 1, 0],
      );
    }

    for (const ring of rings) {
      for (let i = 0; i < ring.length; i++) {
        const [x0, z0] = ring[i];
        const [x1, z1] = ring[(i + 1) % ring.length];
        linePos.push(x0, h + LINE_LIFT, z0, x1, h + LINE_LIFT, z1);
      }
    }
    // Пята дома: без линии низ читается «наклейкой» без опоры.
    for (let i = 0; i < outer.length; i++) {
      const [x0, z0] = outer[i];
      const [x1, z1] = outer[(i + 1) % outer.length];
      linePos.push(x0, LINE_LIFT, z0, x1, LINE_LIFT, z1);
    }
    for (const [x, z] of outer) {
      linePos.push(x, LINE_LIFT, z, x, h + LINE_LIFT, z);
    }

    bounds.minX = Math.min(bounds.minX, ...outer.map(([x]) => x));
    bounds.maxX = Math.max(bounds.maxX, ...outer.map(([x]) => x));
    bounds.minZ = Math.min(bounds.minZ, ...outer.map(([, z]) => z));
    bounds.maxZ = Math.max(bounds.maxZ, ...outer.map(([, z]) => z));
    bounds.maxHeight = Math.max(bounds.maxHeight, h);
  }

  const wallGeometry = new THREE.BufferGeometry();
  wallGeometry.setAttribute("position", new THREE.Float32BufferAttribute(wallPos, 3));
  wallGeometry.setAttribute("normal", new THREE.Float32BufferAttribute(wallNor, 3));
  wallGeometry.computeBoundingSphere();

  const roofGeometry = new THREE.BufferGeometry();
  roofGeometry.setAttribute("position", new THREE.Float32BufferAttribute(roofPos, 3));
  roofGeometry.setAttribute("normal", new THREE.Float32BufferAttribute(roofNor, 3));
  roofGeometry.computeBoundingSphere();

  const walls = new THREE.Mesh(
    wallGeometry,
    new THREE.MeshLambertMaterial({ color: new THREE.Color(COLORS.wall), side: THREE.DoubleSide }),
  );
  walls.castShadow = true;
  walls.receiveShadow = true;
  walls.name = "walls";

  const roofs = new THREE.Mesh(
    roofGeometry,
    new THREE.MeshLambertMaterial({ color: new THREE.Color(COLORS.roof), side: THREE.DoubleSide }),
  );
  roofs.castShadow = true;
  roofs.receiveShadow = true;
  roofs.name = "roofs";

  const outlineGeometry = new LineSegmentsGeometry();
  outlineGeometry.setPositions(linePos);
  const outlineMaterial = new LineMaterial({
    color: new THREE.Color(COLORS.ink),
    linewidth: LINE_WIDTH_CSS,
    worldUnits: false,
    dashed: false,
  });
  outlineMaterial.resolution.set(1, 1);
  const outline = new LineSegments2(outlineGeometry, outlineMaterial);
  outline.name = "outline";
  outline.renderOrder = 2;

  return { walls, roofs, outline, outlineMaterial, bounds };
}

/* ------------------------------------------------------------------- плита */

/** Hazard-полоса: диагональ 45°, тайл бесшовный по (x+y). */
function makeHazardTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("нет 2d-контекста для hazard-текстуры");
  const image = ctx.createImageData(size, size);
  const ink = [11, 11, 12];
  const warn = [242, 103, 27];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // 44% оранжевого: при плите 12 м полосы не должны сливаться в грязь.
      const band = (x + y) % size;
      const c = band < size * 0.44 ? warn : ink;
      const i = (y * size + x) * 4;
      image.data[i] = c[0];
      image.data[i + 1] = c[1];
      image.data[i + 2] = c[2];
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
}

/* --------------------------------------------------------------------- свет */

function addLights(scene: THREE.Scene, center: THREE.Vector3, radius: number, maxHeight: number) {
  // Бумажный макет: солнце только «проявляет» объём (мягкие тени), свет в основном рассеянный.
  // Тон подобрано так, чтобы земля светлее стен (#F2F1EC), а тень читалась, но не чернила кадр.
  const hemi = new THREE.HemisphereLight(0xffffff, 0xe4dfd2, 2.9);
  scene.add(hemi);

  // Солнце справа и чуть с севера: тени уходят влево-вниз, как на r01,
  // а южные фасады остаются светлыми за счёт рассеянного света.
  const sunDir = new THREE.Vector3(0.5, 1.15, -1).normalize();
  const sun = new THREE.DirectionalLight(0xfffdf6, 0.9);
  sun.position.copy(center).addScaledVector(sunDir, 3000);
  sun.target.position.copy(center);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  const half = radius + maxHeight;
  const cam = sun.shadow.camera;
  cam.left = -half;
  cam.right = half;
  cam.top = half;
  cam.bottom = -half;
  cam.near = 1;
  cam.far = 8000;
  cam.updateProjectionMatrix();
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 1.2;
  scene.add(sun);
  scene.add(sun.target);
  return { sun, hemi };
}

/* ------------------------------------------------------------------- камера */

function makeCamera(): THREE.OrthographicCamera {
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 20000);
  camera.up.set(0, 1, 0);
  return camera;
}

/** Изометрия r01: подъём 35.264°, азимут 45°. */
function isometricDirection(): THREE.Vector3 {
  const elevation = THREE.MathUtils.degToRad(35.264);
  const azimuth = THREE.MathUtils.degToRad(45);
  return new THREE.Vector3(
    Math.cos(elevation) * Math.sin(azimuth),
    Math.sin(elevation),
    Math.cos(elevation) * Math.cos(azimuth),
  ).normalize();
}

/** Вписываем все углы сцены в ортокадр с полями; работает и после resize. */
function frameCamera(
  camera: THREE.OrthographicCamera,
  width: number,
  height: number,
  center: THREE.Vector3,
  corners: THREE.Vector3[],
  margin: number,
) {
  const aspect = Math.max(0.2, width / height);
  const direction = isometricDirection();
  camera.position.copy(center).addScaledVector(direction, 6000);
  camera.lookAt(center);
  camera.updateMatrixWorld(true);

  const inverse = camera.matrixWorldInverse;
  const point = new THREE.Vector3();
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const corner of corners) {
    point.copy(corner).applyMatrix4(inverse);
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  }

  const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
  const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
  const offsetX = (minX + maxX) / 2;
  const offsetY = (minY + maxY) / 2;
  camera.position.addScaledVector(right, offsetX).addScaledVector(up, offsetY);
  camera.updateMatrixWorld(true);

  let halfWidth = ((maxX - minX) / 2) * margin;
  let halfHeight = ((maxY - minY) / 2) * margin;
  if (halfWidth / halfHeight < aspect) halfWidth = halfHeight * aspect;
  else halfHeight = halfWidth / aspect;

  camera.left = -halfWidth;
  camera.right = halfWidth;
  camera.top = halfHeight;
  camera.bottom = -halfHeight;
  camera.near = 1;
  camera.far = 20000;
  camera.updateProjectionMatrix();
}

/* -------------------------------------------------------------------- сцена */

export async function createProbe(
  canvas: HTMLCanvasElement,
  host: HTMLElement,
  options: { onStatus?: (text: string) => void } = {},
): Promise<ProbeHandle> {
  const onStatus = options.onStatus;
  onStatus?.("загружаю дома Сокольников…");
  const loaded = await loadCity(onStatus);
  const buildings = pickDenseCluster(loaded.buildings, PROBE.targetBuildings);
  onStatus?.(`${buildings.length} домов, строю геометрию…`);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.setClearColor(new THREE.Color(COLORS.paper), 1);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false; // сцена статическая: карту теней обновляем один раз
  renderer.shadowMap.needsUpdate = true;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(COLORS.paper);

  const { walls, roofs, outline, outlineMaterial, bounds } = buildCity(buildings);
  scene.add(walls, roofs, outline);

  const pad = PLINTH_PADDING;
  const plinthW = bounds.maxX - bounds.minX + pad * 2;
  const plinthD = bounds.maxZ - bounds.minZ + pad * 2;
  const plinthCX = (bounds.minX + bounds.maxX) / 2;
  const plinthCZ = (bounds.minZ + bounds.maxZ) / 2;

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(plinthW, plinthD),
    new THREE.MeshLambertMaterial({ color: new THREE.Color(COLORS.ground) }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(plinthCX, 0.02, plinthCZ);
  ground.receiveShadow = true;
  ground.name = "ground";
  scene.add(ground);

  const hazard = makeHazardTexture();
  const hazardMaterial = new THREE.MeshLambertMaterial({ color: 0xffffff, map: hazard });
  hazardMaterial.map!.repeat.set((plinthW >= plinthD ? plinthD : plinthW) / PLINTH_THICKNESS, 1);
  const inkMaterial = new THREE.MeshLambertMaterial({ color: new THREE.Color(COLORS.plinth) });
  const topMaterial = new THREE.MeshLambertMaterial({ color: new THREE.Color(COLORS.ground) });

  // BoxGeometry: [px, nx, py, ny, pz, nz]. Торцы (короткие грани) — hazard.
  const longAxisX = plinthW >= plinthD;
  const plinthMaterials = longAxisX
    ? [hazardMaterial, hazardMaterial, topMaterial, inkMaterial, inkMaterial, inkMaterial]
    : [inkMaterial, inkMaterial, topMaterial, inkMaterial, hazardMaterial, hazardMaterial];
  const plinth = new THREE.Mesh(
    new THREE.BoxGeometry(plinthW, PLINTH_THICKNESS, plinthD),
    plinthMaterials,
  );
  plinth.position.set(plinthCX, -PLINTH_THICKNESS / 2, plinthCZ);
  plinth.name = "plinth";
  scene.add(plinth);

  // Чёрный контур верхней кромки плиты.
  const plateOutline = new LineSegmentsGeometry();
  const edgeY = 0.03;
  const x0 = plinthCX - plinthW / 2;
  const x1 = plinthCX + plinthW / 2;
  const z0 = plinthCZ - plinthD / 2;
  const z1 = plinthCZ + plinthD / 2;
  plateOutline.setPositions([
    x0, edgeY, z0, x1, edgeY, z0,
    x1, edgeY, z0, x1, edgeY, z1,
    x1, edgeY, z1, x0, edgeY, z1,
    x0, edgeY, z1, x0, edgeY, z0,
  ]);
  const plateLineMaterial = new LineMaterial({
    color: new THREE.Color(COLORS.ink),
    linewidth: LINE_WIDTH_CSS,
    worldUnits: false,
  });
  plateLineMaterial.resolution.set(1, 1);
  const plateLine = new LineSegments2(plateOutline, plateLineMaterial);
  plateLine.renderOrder = 2;
  scene.add(plateLine);

  const center = new THREE.Vector3(plinthCX, 0, plinthCZ);
  const radius = 0.5 * Math.hypot(plinthW, plinthD);
  const { sun } = addLights(scene, center, radius, bounds.maxHeight);

  // Все восемь углов габарита (плита вниз на 12 м, дома вверх на maxHeight).
  const corners: THREE.Vector3[] = [];
  for (const x of [bounds.minX - pad, bounds.maxX + pad]) {
    for (const z of [bounds.minZ - pad, bounds.maxZ + pad]) {
      for (const y of [-PLINTH_THICKNESS, bounds.maxHeight]) corners.push(new THREE.Vector3(x, y, z));
    }
  }

  const camera = makeCamera();
  frameCamera(camera, host.clientWidth || 1280, host.clientHeight || 720, center, corners, 1.06);

  const stats: ProbeStats = {
    buildings: buildings.length,
    tiles: loaded.tiles,
    zoom: loaded.zoom,
    spanM: Math.round(Math.max(plinthW, plinthD)),
    calls: 0,
    triangles: 0,
    frameMs: 0,
    renderMs: 0,
    width: 0,
    height: 0,
  };

  const applySize = (width: number, height: number) => {
    if (width <= 0 || height <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height, false);
    outlineMaterial.resolution.set(width, height);
    plateLineMaterial.resolution.set(width, height);
    frameCamera(camera, width, height, center, corners, 1.06);
    stats.width = width;
    stats.height = height;
  };

  const readStats = () => {
    stats.calls = renderer.info.render.calls;
    stats.triangles = renderer.info.render.triangles;
    return stats;
  };

  applySize(host.clientWidth || 1280, host.clientHeight || 720);
  renderer.render(scene, camera);
  readStats();

  // Непрерывный цикл: заодно даёт честную метрику кадра и живой resize.
  const samples: { frame: number; cpu: number }[] = [];
  let frameCount = 0;
  let last = 0;
  let lastCpu = 0;
  let raf = 0;
  const loop = (time: number) => {
    raf = requestAnimationFrame(loop);
    const started = performance.now();
    renderer.render(scene, camera);
    lastCpu = performance.now() - started;
    if (last > 0) samples.push({ frame: time - last, cpu: lastCpu });
    last = time;
    frameCount++;
    if (samples.length > 240) samples.splice(0, samples.length - 240);
    readStats();
  };
  raf = requestAnimationFrame(loop);

  const measure = (frames = 60) =>
    new Promise<ProbeStats>((resolve) => {
      // Считаем именно отрисованные кадры: буфер samples ограничен 240 записями,
      // поэтому «дождаться прироста длины» нельзя.
      const target = frameCount + frames;
      const wait = () => {
        if (frameCount >= target) {
          const slice = samples.slice(-frames);
          stats.frameMs = round(slice.reduce((sum, s) => sum + s.frame, 0) / slice.length);
          stats.renderMs = round(slice.reduce((sum, s) => sum + s.cpu, 0) / slice.length);
          resolve(readStats());
          return;
        }
        requestAnimationFrame(wait);
      };
      requestAnimationFrame(wait);
    });

  const observer = new ResizeObserver(() => {
    applySize(host.clientWidth, host.clientHeight);
    renderer.shadowMap.needsUpdate = true;
  });
  observer.observe(host);

  const handle: ProbeHandle = {
    stats,
    snapshot: () => readStats(),
    measure,
    debug: { scene, camera, renderer, sun, walls, roofs, outline, plateLine },
    resize: (width: number, height: number) => {
      applySize(width, height);
      renderer.shadowMap.needsUpdate = true;
      renderer.render(scene, camera);
      return readStats();
    },
    dispose: () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      hazard.dispose();
      for (const object of [walls, roofs, ground, plinth]) {
        object.geometry.dispose();
        const material = object.material;
        if (Array.isArray(material)) material.forEach((m) => m.dispose());
        else (material as THREE.Material).dispose();
      }
      outline.geometry.dispose();
      outlineMaterial.dispose();
      plateLine.geometry.dispose();
      plateLineMaterial.dispose();
      renderer.dispose();
      delete window.__probe3d;
    },
  };

  window.__probe3d = { ...handle, ready: true };
  onStatus?.("");
  return handle;
}
