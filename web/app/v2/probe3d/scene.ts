/**
 * probe3d — проба-ворота: ловится ли на Three.js вид design/refs3d/r01.jpg
 * (бумажный макет квартала: изометрия 35.264°/45°, кремовые и цветные объёмы,
 * окна на фасадах, земля на плите с дорогами и газонами, чёрный контур,
 * тёмная плита 14 м с hazard-торцами).
 *
 * Данные — настоящие: buildings.pmtiles (MVT, слой `buildings`, свойство `height`).
 * Страница статическая (Next output: export), весь Three.js работает в браузере.
 *
 * Кадр — не «500 домов», а квартал: окно ±150 м вокруг плотного ядра и 20–40
 * домов на плите-квадрате. Ядро выбрано по данным (см. PROBE.center).
 */

import * as THREE from "three";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { PMTiles } from "pmtiles";
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";

/* ------------------------------------------------------------------ входные */

/**
 * Центр кадра — ул. Матросская Тишина / 2-я Боевская (Сокольники).
 * Выбран по данным, а не по названию: перебрали сетку центров ±1,1 км вокруг
 * точки из брифа и оставили окно ±150 м, где 20–36 домов целиком, застройка
 * ≥ 30 % плиты и нет башен. Прежняя точка (55.7893/37.6795) давала 16 %
 * застройки (две мега-плиты 125×176 м и башни 140 м) — кадр читался пустым.
 */
export const PROBE = {
  label: "МАТРОССКАЯ ТИШИНА · СОКОЛЬНИКИ",
  center: { lat: 55.79004, lon: 37.69255 },
  /** Окно отбора, м (полуширина): плита получается ~348 м — «квартал». */
  regionHalf: 150,
  /** Потолок числа домов: больше 40 в кадре уже не читается как r01. */
  maxBuildings: 40,
  tileZoom: 14,
  targetBuildings: 400,
  archive: "/puls-moskvy/data/buildings.pmtiles",
} as const;

const DEFAULT_HEIGHT = 12;
const MAX_HEIGHT = 300;
/** Толщина плиты, м: в r01 торец читается как «толстая подложка». */
const PLINTH_THICKNESS = 14;
const PLINTH_PADDING = 14;
/** Линию поднимаем на 15 см: при кадре ~350 м это < 0,1 px, зато нет z-fight. */
const LINE_LIFT = 0.15;
const LINE_WIDTH_CSS = 1;

/** Шаг окон: один тайл текстуры = одно окно, размеры в метрах. */
const WINDOW_CELL_W = 2.8;
const FLOOR_H = 3.0;
const WINDOW_TEX = 256;

/** Земля на плите: одна canvas-текстура на всю плиту. */
const PLATE_TEX = 2048;
const ROAD_WIDTH = 10;
const ROAD_PITCH = 84;
const ROAD_LINE_W = 0.35;
const LAWN_CELL = 6;
const TREE_MAX = 58;

const SEED = 0x5eed2026;

const COLORS = {
  paper: "#F5F2ED",
  plateTop: "#F1EFE8",
  plateTopRim: "#FCFBF8",
  road: "#D9D7CF",
  pavement: "#E7E4DC",
  roadLine: "#FCFCFA",
  lawn: "#DCE3CE",
  tree: "#86AC70",
  treeShade: "rgba(26, 25, 23, 0.17)",
  ink: "#1A1917",
  plinth: "#0B0B0C",
  hazard: "#F2671B",
  /** Фасады: кремовый — большинство, остальные — акценты как в r01. */
  wallCream: "#EDEAE4",
  wallGray: "#8A8A85",
  wallOrange: "#E2671B",
  wallRed: "#C0392B",
  wallBlue: "#2D5F8A",
  roofCream: "#F6F3EA",
  roofBlue: "#2D5F8A",
  roofSlate: "#6F7C88",
  /** Тёмный прямоугольник окна на белой текстуре (× кремовый = #3A3A3A). */
  window: "#3F3F3F",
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
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
};

/** Стиль дома: фасад и крыша (крыша — отдельный цвет, без окон). */
type Style = { wall: string; roof: string };
type Tree = { x: number; z: number; r: number };

type TextureInfo = { name: string; width: number; height: number; bytes: number };

export type ProbeStats = {
  buildings: number;
  trees: number;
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
  textures: TextureInfo[];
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
    walls: THREE.Group;
    roofs: THREE.Group;
    trees: THREE.InstancedMesh;
    outline: LineSegments2;
    ground: THREE.Mesh;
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
    if (Math.abs(ringArea2(outer)) < 30) continue; // < 30 м² — киоск/мусор
    let sx = 0;
    let sz = 0;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const [x, zz] of outer) {
      sx += x;
      sz += zz;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, zz);
      maxZ = Math.max(maxZ, zz);
    }
    const rawHeight = Number(feature.properties.height);
    const height = Number.isFinite(rawHeight) && rawHeight > 0 ? Math.min(rawHeight, MAX_HEIGHT) : DEFAULT_HEIGHT;
    out.push({ rings, height, cx: sx / outer.length, cz: sz / outer.length, minX, maxX, minZ, maxZ });
  }
  return out;
}

type LoadedCity = { buildings: Building[]; tiles: number; zoom: number };

/** 3×3 тайла на максимальном зуме вокруг центра; если пусто — соседние зумы. */
async function loadCity(onStatus?: (text: string) => void): Promise<LoadedCity> {
  const archive = new PMTiles(PROBE.archive);
  onStatus?.("читаю заголовок архива…");
  const header = await archive.getHeader();
  const zooms: number[] = [];
  const from = Math.min(PROBE.tileZoom, header.maxZoom);
  for (let z = from; z >= header.minZoom; z--) zooms.push(z);

  let best: LoadedCity | null = null;
  for (const z of zooms) {
    const n = 2 ** z;
    const tx = Math.floor(((PROBE.center.lon + 180) / 360) * n);
    const latRad = (PROBE.center.lat * Math.PI) / 180;
    const ty = Math.floor(
      ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n,
    );
    const keys = new Set<string>();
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
    // На границе тайлов MVT режет дома: одна и та же коробка приходит из двух
    // тайлов. Склеиваем по центроиду+площади, иначе дом считается дважды.
    const seen = new Set<string>();
    const unique = buildings.filter((b) => {
      const key = `${b.cx.toFixed(1)}:${b.cz.toFixed(1)}:${Math.round((b.maxX - b.minX) * (b.maxZ - b.minZ))}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (!best || unique.length > best.buildings.length) best = { buildings: unique, tiles, zoom: z };
    if (best.buildings.length >= PROBE.targetBuildings) break;
  }
  if (!best) throw new Error("в buildings.pmtiles не нашлось домов вокруг центра кадра");
  return best;
}

/* ---------------------------------------------------------------- геометрия */

type Bounds = { minX: number; maxX: number; minZ: number; maxZ: number; maxHeight: number };

/**
 * Квартал в кадре: дома, которые целиком (вместе с габаритом) попадают в окно
 * ±regionHalf. Обрезанные краем окна дома не берём — иначе на плите появляются
 * «отрубленные» стены. Крупные дома ограничены maxBuildings.
 */
function selectQuarter(buildings: Building[], half: number): Building[] {
  const selected = buildings.filter(
    (b) =>
      Math.abs(b.cx) <= half &&
      Math.abs(b.cz) <= half &&
      b.minX >= -half - 6 &&
      b.maxX <= half + 6 &&
      b.minZ >= -half - 6 &&
      b.maxZ <= half + 6,
  );
  if (selected.length <= PROBE.maxBuildings) return selected;
  return [...selected]
    .sort((a, b) => (b.maxX - b.minX) * (b.maxZ - b.minZ) - (a.maxX - a.minX) * (a.maxZ - a.minZ))
    .slice(0, PROBE.maxBuildings);
}

/** mulberry32: детерминированный сид — цвета/деревья/газоны не «прыгают» между кадрами. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Палитра домов. Как в r01: большинство кремовые, акценты реже.
 * Слоты (20): 12 кремовых, 4 серых, 2 оранжевых, 1 красный, 1 синий;
 * слоты перемешиваются сидом, поэтому акценты распределены по кварталу.
 */
const SLOTS: string[] = [
  ...Array<string>(12).fill("cream"),
  ...Array<string>(4).fill("gray"),
  ...Array<string>(2).fill("orange"),
  "red",
  "blue",
];

function assignStyles(buildings: Building[]): Style[] {
  const rng = mulberry32(SEED);
  const slots = [...SLOTS];
  for (let i = slots.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [slots[i], slots[j]] = [slots[j], slots[i]];
  }
  // Порядок домов для раздачи стилей — детерминированный (по координатам).
  const order = [...buildings.keys()].sort((a, b) => {
    const A = buildings[a];
    const B = buildings[b];
    return A.cx - B.cx || A.cz - B.cz;
  });
  const styles: Style[] = new Array(buildings.length);
  order.forEach((index, i) => {
    const slot = slots[i % slots.length];
    let wall: string = COLORS.wallCream;
    let roof: string = COLORS.roofCream;
    if (slot === "gray") {
      wall = COLORS.wallGray;
      roof = COLORS.roofCream;
    } else if (slot === "orange") {
      wall = COLORS.wallOrange;
      roof = COLORS.roofBlue; // в r01 у оранжевых объёмов синие крыши
    } else if (slot === "red") {
      wall = COLORS.wallRed;
      roof = "#A5321F";
    } else if (slot === "blue") {
      wall = COLORS.wallBlue;
      roof = "#24466A";
    } else if (rng() < 0.16) {
      roof = COLORS.roofSlate; // часть кремовых — с серо-синей крышей, как в r01
    }
    styles[index] = { wall, roof };
  });
  return styles;
}

/** Треугольник с явной нормалью и UV. Вершины доводим до «лицом к нормали». */
function pushTri(
  pos: number[],
  nor: number[],
  uv: number[],
  a: number[],
  b: number[],
  c: number[],
  ua: XY,
  ub: XY,
  uc: XY,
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
  const uvs = facing ? [ua, ub, uc] : [ua, uc, ub];
  for (let i = 0; i < 3; i++) {
    pos.push(verts[i][0], verts[i][1], verts[i][2]);
    nor.push(n[0], n[1], n[2]);
    uv.push(uvs[i][0], uvs[i][1]);
  }
}

type Group = { pos: number[]; nor: number[]; uv: number[] };

type CityMeshes = {
  walls: THREE.Group;
  roofs: THREE.Group;
  outline: LineSegments2;
  outlineMaterial: LineMaterial;
  bounds: Bounds;
};

/**
 * Стены (экструзия по контуру, UV в метрах — окна не растягиваются), плоские
 * крыши (триангуляция с дырками) и чёрные рёбра. Стены группируются по цвету:
 * отдельный материал на палитру, чтобы окна были общей текстурой.
 */
function buildCity(buildings: Building[], styles: Style[], windowTexture: THREE.Texture): CityMeshes {
  const wallGroups = new Map<string, Group>();
  const roofGroups = new Map<string, Group>();
  const linePos: number[] = [];
  const bounds: Bounds = {
    minX: Infinity,
    maxX: -Infinity,
    minZ: Infinity,
    maxZ: -Infinity,
    maxHeight: 0,
  };

  const wallGroup = (color: string): Group => {
    let group = wallGroups.get(color);
    if (!group) {
      group = { pos: [], nor: [], uv: [] };
      wallGroups.set(color, group);
    }
    return group;
  };
  const roofGroup = (color: string): Group => {
    let group = roofGroups.get(color);
    if (!group) {
      group = { pos: [], nor: [], uv: [] };
      roofGroups.set(color, group);
    }
    return group;
  };

  for (let index = 0; index < buildings.length; index++) {
    const building = buildings[index];
    const rings = building.rings.map(stripClosing).filter((ring) => ring.length >= 3);
    const outer = rings[0];
    if (!outer) continue;
    const h = building.height;
    const style = styles[index];
    const walls = wallGroup(style.wall);
    const roofs = roofGroup(style.roof);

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
      // UV вдоль стены в метрах; число окон/этажей — целое, чтобы окна не резались.
      const cols = Math.max(1, Math.round(len / WINDOW_CELL_W));
      const rows = Math.max(1, Math.round(h / FLOOR_H));
      const u1 = cols * WINDOW_CELL_W;
      const v1 = rows * FLOOR_H;
      const a = [x0, 0, z0];
      const b = [x1, 0, z1];
      const c = [x1, h, z1];
      const d = [x0, h, z0];
      pushTri(walls.pos, walls.nor, walls.uv, a, b, c, [0, 0], [u1, 0], [u1, v1], [nx, 0, nz]);
      pushTri(walls.pos, walls.nor, walls.uv, a, c, d, [0, 0], [u1, v1], [0, v1], [nx, 0, nz]);
    }

    const contour = outer.map(([x, z]) => new THREE.Vector2(x, z));
    const holes = rings.slice(1).map((ring) => ring.map(([x, z]) => new THREE.Vector2(x, z)));
    const faces = THREE.ShapeUtils.triangulateShape(contour, holes);
    const vertices = [...contour, ...holes.flat()];
    for (const face of faces) {
      const points = face.map((i) => vertices[i]);
      pushTri(
        roofs.pos,
        roofs.nor,
        roofs.uv,
        [points[0].x, h, points[0].y],
        [points[1].x, h, points[1].y],
        [points[2].x, h, points[2].y],
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1, 0],
      );
    }

    // Контур: верхнее ребро, пятно и вертикали. Вертикали нужны, иначе углы
    // цветных объёмов «слипаются» с соседями без границы.
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i++) {
        const [x0, z0] = ring[i];
        const [x1, z1] = ring[(i + 1) % ring.length];
        linePos.push(x0, h + LINE_LIFT, z0, x1, h + LINE_LIFT, z1);
      }
    }
    for (let i = 0; i < outer.length; i++) {
      const [x0, z0] = outer[i];
      const [x1, z1] = outer[(i + 1) % outer.length];
      linePos.push(x0, LINE_LIFT, z0, x1, LINE_LIFT, z1);
    }
    for (const [x, z] of outer) {
      linePos.push(x, LINE_LIFT, z, x, h + LINE_LIFT, z);
    }

    bounds.minX = Math.min(bounds.minX, building.minX);
    bounds.maxX = Math.max(bounds.maxX, building.maxX);
    bounds.minZ = Math.min(bounds.minZ, building.minZ);
    bounds.maxZ = Math.max(bounds.maxZ, building.maxZ);
    bounds.maxHeight = Math.max(bounds.maxHeight, h);
  }

  const walls = new THREE.Group();
  walls.name = "walls";
  for (const [color, group] of wallGroups) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(group.pos, 3));
    geometry.setAttribute("normal", new THREE.Float32BufferAttribute(group.nor, 3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(group.uv, 2));
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(
      geometry,
      new THREE.MeshLambertMaterial({
        color: new THREE.Color(color),
        map: windowTexture,
        side: THREE.DoubleSide,
      }),
    );
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = `walls-${color}`;
    walls.add(mesh);
  }

  const roofs = new THREE.Group();
  roofs.name = "roofs";
  for (const [color, group] of roofGroups) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(group.pos, 3));
    geometry.setAttribute("normal", new THREE.Float32BufferAttribute(group.nor, 3));
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(
      geometry,
      new THREE.MeshLambertMaterial({ color: new THREE.Color(color), side: THREE.DoubleSide }),
    );
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = `roofs-${color}`;
    roofs.add(mesh);
  }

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

/* ------------------------------------------------------------ текстура окон */

/**
 * Одно окно = один тайл: белая стена и тёмный прямоугольник. Белая стена —
 * чтобы цвет фасада задавал материал (color × map), а окна остались тёмными
 * на кремовом, красном, синем и оранжевом одинаково.
 */
function makeWindowTexture(): THREE.CanvasTexture {
  const size = WINDOW_TEX;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("нет 2d-контекста для текстуры окон");
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, size, size);
  // Окно: 44 % ширины ячейки, 50 % высоты этажа — «тонкие» проёмы как в r01.
  const w = Math.round(size * 0.44);
  const h = Math.round(size * 0.5);
  const x = Math.round((size - w) / 2);
  const y = Math.round(size * 0.27);
  ctx.fillStyle = COLORS.window;
  ctx.fillRect(x, y, w, h);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(1 / WINDOW_CELL_W, 1 / FLOOR_H);
  texture.anisotropy = 4;
  return texture;
}

/* ------------------------------------------------------------------- плита */

/** Hazard-полоса: 45°, но не по всей длине торца — в r01 полосы читаются
 * «маячками» на концах плиты, а середина торца остаётся чёрной. */
function makeHazardTexture(spanM: number, thicknessM: number): THREE.CanvasTexture {
  const width = 2048;
  const height = Math.max(64, Math.round((width * thicknessM) / spanM));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("нет 2d-контекста для hazard-текстуры");
  ctx.fillStyle = COLORS.plinth;
  ctx.fillRect(0, 0, width, height);

  // Пропорции в мире: 1 м = width/spanM px по обеим осям, поэтому 45° честные.
  const pxPerM = width / spanM;
  const period = 3.0 * pxPerM;
  const band = 1.35 * pxPerM;

  // Полоса только у одного конца грани: в r01 hazard стоит «маячком» на торце,
  // а не забором по всему периметру.
  const paints: [number, number][] = [[0, 0.2]];
  for (const [from, to] of paints) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(from * width, 0, (to - from) * width, height);
    ctx.clip();
    ctx.fillStyle = COLORS.hazard;
    for (let x = -height; x < width + height; x += period) {
      ctx.beginPath();
      ctx.moveTo(x, height);
      ctx.lineTo(x + height, 0);
      ctx.lineTo(x + height + band, 0);
      ctx.lineTo(x + band, height);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.anisotropy = 4;
  return texture;
}

/* ------------------------------------------------- земля на плите: дороги/газоны */

const pointInRing = (x: number, z: number, ring: XY[]): boolean => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
};

const segmentDistance = (px: number, pz: number, ax: number, az: number, bx: number, bz: number): number => {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  if (len2 < 1e-9) return Math.hypot(px - ax, pz - az);
  let t = ((px - ax) * dx + (pz - az) * dz) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
};

/** Дома повёрнуты в плане на ~35°: дороги/газоны ведём в их собственной сетке. */
function dominantAngle(rings: XY[][]): number {
  const bin = Math.PI / 60; // 3°
  const hist = new Map<number, number>();
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const [x0, z0] = ring[i];
      const [x1, z1] = ring[(i + 1) % ring.length];
      const len = Math.hypot(x1 - x0, z1 - z0);
      if (len < 3) continue;
      let angle = Math.atan2(z1 - z0, x1 - x0);
      // Мод 90°: улица и перпендикулярная ей — одна сетка.
      angle = ((angle % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
      const key = Math.round(angle / bin) % Math.round(Math.PI / 2 / bin);
      hist.set(key, (hist.get(key) ?? 0) + len);
    }
  }
  let best = 0;
  let bestWeight = -1;
  for (const [key, weight] of hist) {
    if (weight > bestWeight) {
      bestWeight = weight;
      best = key;
    }
  }
  return best * bin;
}

/**
 * Земля на плите одной canvas-текстурой: база, дороги с белой осевой, газоны,
 * тени деревьев, светлая кромка. Всё считается один раз, «поплыть» не может.
 * Деревья возвращаются отдельно — они ещё и объёмные круги на плите.
 */
function makePlateTexture(args: {
  cx: number;
  cz: number;
  span: number;
  rings: XY[][];
  angle: number;
}): { texture: THREE.CanvasTexture; trees: Tree[]; roads: number } {
  const { cx, cz, span, rings, angle } = args;
  const size = PLATE_TEX;
  const scale = size / span;
  const x0 = cx - span / 2;
  const z0 = cz - span / 2;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("нет 2d-контекста для текстуры плиты");

  // Работаем в мировых координатах: 1 единица контекста = 1 м.
  ctx.setTransform(scale, 0, 0, scale, -x0 * scale, -z0 * scale);

  ctx.fillStyle = COLORS.plateTop;
  ctx.fillRect(x0, z0, span, span);

  const rng = mulberry32(SEED ^ 0x9e3779b9);
  const half = span / 2;

  // --- дороги: сетка в осях квартала
  const reach = span;
  const lines: number[] = [];
  for (let k = -6; k <= 6; k++) lines.push(k * ROAD_PITCH);
  ctx.save();
  ctx.translate(cx, cz);
  ctx.rotate(angle);
  // Сначала тротуарная полоса — читается как «проезд» шире асфальта.
  ctx.fillStyle = COLORS.pavement;
  for (const u of lines) {
    ctx.fillRect(u - (ROAD_WIDTH + 7) / 2, -reach, ROAD_WIDTH + 7, reach * 2);
    ctx.fillRect(-reach, u - (ROAD_WIDTH + 7) / 2, reach * 2, ROAD_WIDTH + 7);
  }
  ctx.fillStyle = COLORS.road;
  for (const u of lines) {
    ctx.fillRect(u - ROAD_WIDTH / 2, -reach, ROAD_WIDTH, reach * 2);
    ctx.fillRect(-reach, u - ROAD_WIDTH / 2, reach * 2, ROAD_WIDTH);
  }
  ctx.fillStyle = COLORS.roadLine;
  for (const u of lines) {
    ctx.fillRect(u - ROAD_LINE_W / 2, -reach, ROAD_LINE_W, reach * 2);
    ctx.fillRect(-reach, u - ROAD_LINE_W / 2, reach * 2, ROAD_LINE_W);
  }
  ctx.restore();

  // --- газоны: только в свободных от домов и дорог местах
  const edges: number[][] = [];
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const [ax, az] = ring[i];
      const [bx, bz] = ring[(i + 1) % ring.length];
      edges.push([ax, az, bx, bz]);
    }
  }
  const clearance = (x: number, z: number): number => {
    if (rings.some((ring) => pointInRing(x, z, ring))) return 0;
    let best = Infinity;
    for (const [ax, az, bx, bz] of edges) {
      const d = segmentDistance(x, z, ax, az, bx, bz);
      if (d < best) best = d;
      if (best < 1) break;
    }
    return best;
  };
  // Расстояние до ближайшей дороги в осях квартала.
  const roadDistance = (x: number, z: number): number => {
    const dx = x - cx;
    const dz = z - cz;
    const ca = Math.cos(-angle);
    const sa = Math.sin(-angle);
    const u = dx * ca - dz * sa;
    const v = dx * sa + dz * ca;
    let best = Infinity;
    for (const line of lines) {
      best = Math.min(best, Math.abs(u - line), Math.abs(v - line));
    }
    return best;
  };

  const lawns: { x: number; z: number }[] = [];
  ctx.fillStyle = COLORS.lawn;
  for (let gz = -half; gz < half; gz += LAWN_CELL) {
    for (let gx = -half; gx < half; gx += LAWN_CELL) {
      const x = cx + gx + LAWN_CELL / 2;
      const z = cz + gz + LAWN_CELL / 2;
      const gap = clearance(x, z);
      // Газон — во дворах (в разрывах между домами), а не по всей плите:
      // в r01 платформа светло-бумажная, зелень — пятнами, за дорогами её нет.
      if (gap < 3.0 || gap > 40) continue;
      if (roadDistance(x, z) < ROAD_WIDTH / 2 + 4) continue;
      lawns.push({ x, z });
      // Ячейка чуть больше шага — соседние сливаются в сплошной газон.
      ctx.save();
      ctx.translate(x, z);
      ctx.rotate(angle);
      const pad = 1.6;
      const side = LAWN_CELL + pad * 2;
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") {
        ctx.roundRect(-side / 2, -side / 2, side, side, 2.2);
      } else {
        ctx.rect(-side / 2, -side / 2, side, side);
      }
      ctx.fill();
      ctx.restore();
    }
  }

  // --- деревья: детерминированно, с зазором от домов, дорог и друг друга
  const trees: Tree[] = [];
  for (let i = lawns.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [lawns[i], lawns[j]] = [lawns[j], lawns[i]];
  }
  const shade = new THREE.Vector2(0.5, -1).normalize(); // куда падает тень от солнца
  for (const spot of lawns) {
    if (trees.length >= TREE_MAX) break;
    const x = spot.x + (rng() - 0.5) * LAWN_CELL * 0.7;
    const z = spot.z + (rng() - 0.5) * LAWN_CELL * 0.7;
    if (clearance(x, z) < 4.5) continue;
    if (roadDistance(x, z) < ROAD_WIDTH / 2 + 3.4) continue;
    if (trees.some((t) => Math.hypot(t.x - x, t.z - z) < 11)) continue;
    const r = 3.3 + rng() * 2.6;
    trees.push({ x, z, r });
  }
  ctx.fillStyle = COLORS.treeShade;
  for (const tree of trees) {
    ctx.beginPath();
    ctx.ellipse(
      tree.x - shade.x * tree.r * 0.85,
      tree.z - shade.y * tree.r * 0.85,
      tree.r * 0.92,
      tree.r * 0.78,
      angle,
      0,
      Math.PI * 2,
    );
    ctx.fill();
  }

  // --- кромка плиты: светлая полоса и тонкая линия по ребру (r01)
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.strokeStyle = COLORS.plateTopRim;
  ctx.lineWidth = 1.8 * scale;
  ctx.strokeRect(ctx.lineWidth / 2, ctx.lineWidth / 2, size - ctx.lineWidth, size - ctx.lineWidth);
  ctx.strokeStyle = COLORS.ink;
  ctx.globalAlpha = 0.55;
  ctx.lineWidth = Math.max(1, 0.25 * scale);
  ctx.strokeRect(ctx.lineWidth, ctx.lineWidth, size - ctx.lineWidth * 2, size - ctx.lineWidth * 2);
  ctx.globalAlpha = 1;

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  return { texture, trees, roads: lines.length };
}

/** Объёмные круги деревьев: один InstancedMesh, одна-две draw call на всё. */
function buildTrees(trees: Tree[]): { mesh: THREE.InstancedMesh; outline: LineSegments2; material: LineMaterial } {
  const disc = new THREE.CircleGeometry(1, 18);
  const material = new THREE.MeshLambertMaterial({
    color: new THREE.Color(COLORS.tree),
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.InstancedMesh(disc, material, Math.max(1, trees.length));
  mesh.name = "trees";
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
  const scale = new THREE.Vector3();
  const position = new THREE.Vector3();
  const color = new THREE.Color();
  trees.forEach((tree, i) => {
    position.set(tree.x, 0.55, tree.z);
    scale.set(tree.r, tree.r, 1);
    matrix.compose(position, quaternion, scale);
    mesh.setMatrixAt(i, matrix);
    // Лёгкое расхождение по зелени: ряд деревьев не выглядит печатью.
    color.set(COLORS.tree).offsetHSL(0, 0, (i % 5) * 0.008 - 0.016);
    mesh.setColorAt(i, color);
  });
  mesh.count = trees.length;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

  const linePos: number[] = [];
  const segments = 18;
  for (const tree of trees) {
    for (let s = 0; s < segments; s++) {
      const a0 = (s / segments) * Math.PI * 2;
      const a1 = ((s + 1) / segments) * Math.PI * 2;
      linePos.push(
        tree.x + Math.cos(a0) * tree.r,
        0.57,
        tree.z + Math.sin(a0) * tree.r,
        tree.x + Math.cos(a1) * tree.r,
        0.57,
        tree.z + Math.sin(a1) * tree.r,
      );
    }
  }
  const geometry = new LineSegmentsGeometry();
  geometry.setPositions(linePos);
  const lineMaterial = new LineMaterial({
    color: new THREE.Color(COLORS.ink),
    linewidth: LINE_WIDTH_CSS,
    worldUnits: false,
  });
  lineMaterial.resolution.set(1, 1);
  const outline = new LineSegments2(geometry, lineMaterial);
  outline.name = "tree-outline";
  outline.renderOrder = 2;
  return { mesh, outline, material: lineMaterial };
}

/* --------------------------------------------------------------------- свет */

function addLights(scene: THREE.Scene, center: THREE.Vector3, radius: number, maxHeight: number) {
  // Бумажный макет: свет в основном рассеянный, солнце «проявляет» объём.
  // Значения подобраны по пикселям: пол плиты #F2F1EC (242,241,236) на hemi 2.6
  // и sun 0.95, иначе 2.9/1.05 выжигал кремовые стены в чистый белый.
  const hemi = new THREE.HemisphereLight(0xffffff, 0xe4dfd2, 2.6);
  scene.add(hemi);

  // Солнце справа и чуть с севера: тени уходят влево-вниз, как на r01.
  const sunDir = new THREE.Vector3(0.5, 1.15, -1).normalize();
  const sun = new THREE.DirectionalLight(0xfffdf6, 0.95);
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
  onStatus?.("загружаю дома квартала…");
  const loaded = await loadCity(onStatus);
  const buildings = selectQuarter(loaded.buildings, PROBE.regionHalf);
  if (buildings.length === 0) throw new Error("квартал пуст: в окне нет домов");
  onStatus?.(`${buildings.length} домов, строю геометрию…`);

  const styles = assignStyles(buildings);
  const windowTexture = makeWindowTexture();
  const windowInfo: TextureInfo = {
    name: "окна",
    width: WINDOW_TEX,
    height: WINDOW_TEX,
    bytes: WINDOW_TEX * WINDOW_TEX * 4,
  };

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.setClearColor(new THREE.Color(COLORS.paper), 1);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false; // сцена статическая: карту теней обновляем один раз
  renderer.shadowMap.needsUpdate = true;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(COLORS.paper);

  const { walls, roofs, outline, outlineMaterial, bounds } = buildCity(buildings, styles, windowTexture);
  scene.add(walls, roofs, outline);

  // Плита — квадрат: ромб в изометрии заполняет кадр ровно, как лист r01.
  const pad = PLINTH_PADDING;
  const span = Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ) + pad * 2;
  const plateCX = (bounds.minX + bounds.maxX) / 2;
  const plateCZ = (bounds.minZ + bounds.maxZ) / 2;

  // Земля: дороги/газоны/тени деревьев в текстуре плиты, деревья — объёмами.
  const angle = dominantAngle(buildings.map((b) => b.rings[0]));
  const plate = makePlateTexture({
    cx: plateCX,
    cz: plateCZ,
    span,
    rings: buildings.map((b) => b.rings[0]),
    angle,
  });
  const plateInfo: TextureInfo = {
    name: "плита",
    width: PLATE_TEX,
    height: PLATE_TEX,
    bytes: PLATE_TEX * PLATE_TEX * 4,
  };
  const groundMaterial = new THREE.MeshLambertMaterial({ color: 0xffffff, map: plate.texture });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(span, span), groundMaterial);
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(plateCX, 0.02, plateCZ);
  ground.receiveShadow = true;
  ground.name = "ground";
  scene.add(ground);

  const treeMeshes = buildTrees(plate.trees);
  scene.add(treeMeshes.mesh, treeMeshes.outline);

  // Hazard на всех четырёх торцах: полосы на концах, середина чёрная (r01).
  const hazard = makeHazardTexture(span, PLINTH_THICKNESS);
  const hazardInfo: TextureInfo = {
    name: "hazard",
    width: hazard.image.width,
    height: hazard.image.height,
    bytes: hazard.image.width * hazard.image.height * 4,
  };
  const hazardMaterial = new THREE.MeshLambertMaterial({ color: 0xffffff, map: hazard });
  const inkMaterial = new THREE.MeshLambertMaterial({ color: new THREE.Color(COLORS.plinth) });
  const topMaterial = new THREE.MeshLambertMaterial({ color: new THREE.Color(COLORS.plateTop) });
  const plinthMaterials = [
    hazardMaterial,
    hazardMaterial,
    topMaterial,
    inkMaterial,
    hazardMaterial,
    hazardMaterial,
  ];
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(span, PLINTH_THICKNESS, span), plinthMaterials);
  plinth.position.set(plateCX, -PLINTH_THICKNESS / 2, plateCZ);
  plinth.name = "plinth";
  scene.add(plinth);

  const center = new THREE.Vector3(plateCX, 0, plateCZ);
  const radius = 0.5 * Math.hypot(span, span);
  const { sun } = addLights(scene, center, radius, bounds.maxHeight);

  // Все восемь углов габарита: плита вниз на толщину, дома вверх на maxHeight.
  const corners: THREE.Vector3[] = [];
  for (const x of [plateCX - span / 2, plateCX + span / 2]) {
    for (const z of [plateCZ - span / 2, plateCZ + span / 2]) {
      for (const y of [-PLINTH_THICKNESS, bounds.maxHeight]) corners.push(new THREE.Vector3(x, y, z));
    }
  }

  const camera = makeCamera();
  frameCamera(camera, host.clientWidth || 1280, host.clientHeight || 720, center, corners, 1.08);

  const stats: ProbeStats = {
    buildings: buildings.length,
    trees: plate.trees.length,
    tiles: loaded.tiles,
    zoom: loaded.zoom,
    spanM: Math.round(span),
    calls: 0,
    triangles: 0,
    frameMs: 0,
    renderMs: 0,
    width: 0,
    height: 0,
    textures: [windowInfo, plateInfo, hazardInfo],
  };

  const applySize = (width: number, height: number) => {
    if (width <= 0 || height <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height, false);
    outlineMaterial.resolution.set(width, height);
    treeMeshes.material.resolution.set(width, height);
    frameCamera(camera, width, height, center, corners, 1.08);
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

  // Непрерывный цикл: честная метрика кадра и живой resize.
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
      // Считаем именно отрисованные кадры: буфер samples ограничен 240 записями.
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
    debug: { scene, camera, renderer, sun, walls, roofs, trees: treeMeshes.mesh, outline, ground },
    resize: (width: number, height: number) => {
      applySize(width, height);
      renderer.shadowMap.needsUpdate = true;
      renderer.render(scene, camera);
      return readStats();
    },
    dispose: () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      windowTexture.dispose();
      hazard.dispose();
      plate.texture.dispose();
      for (const group of [walls, roofs]) {
        for (const child of group.children) {
          const mesh = child as THREE.Mesh;
          mesh.geometry.dispose();
          const material = mesh.material;
          if (Array.isArray(material)) material.forEach((m) => m.dispose());
          else material.dispose();
        }
      }
      for (const object of [ground, plinth, treeMeshes.mesh]) {
        object.geometry.dispose();
        const material = object.material;
        if (Array.isArray(material)) material.forEach((m) => m.dispose());
        else (material as THREE.Material).dispose();
      }
      outline.geometry.dispose();
      outlineMaterial.dispose();
      treeMeshes.outline.geometry.dispose();
      treeMeshes.material.dispose();
      renderer.dispose();
      delete window.__probe3d;
    },
  };

  window.__probe3d = { ...handle, ready: true };
  onStatus?.("");
  return handle;
}
