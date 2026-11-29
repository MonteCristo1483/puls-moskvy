/**
 * Деревья 3D-сцены: плоский диск на короткой ножке + чернильная обводка 1 px.
 *
 * Вид снят с референсов `design/refs3d/r01.jpg` (квартал) и `r16.jpg` (город),
 * а не придуман: крона — НЕ шар, НЕ конус и НЕ «листва из сфер», а тонкий
 * горизонтальный диск-«монета», посаженный на короткий тонкий стебель; заливка
 * кроны светлая бумажно-зелёная, кромка темнее (это затенённый борт цилиндра),
 * обводка — тонкая чернильная линия, как у домов. Кислота на кадре r01 — это
 * 0,13 % пикселей (один акцентный диск из семи), поэтому акцентных крон мало и
 * их доля в кадре считается в отчёте.
 *
 * Числа с референса r01 (замер по пикселям, `sharp`):
 *   крона #DCE4C0, газон под ней #B5BA99 (контраст 1,52:1), акцент #C9DD41.
 * У нас токен зелени СВЕТЛЕЕ референсного газона (#DCE3CE), поэтому ровно
 * светлая крона на светлом газоне не читалась бы: значение перевёрнуто
 * (крона глубже газона, контраст 1,33:1), семейство цвета и чернильная
 * обводка сохранены. Подробно — в отчёте блока.
 *
 * Расстановка детерминированная и НЕ зависит от нарезки тайлов: мировые
 * ячейки (шаг 24 м удваивается по LOD), в каждой ячейке псевдослучайный сдвиг
 * и радиус по хешу ОТ КООРДИНАТ ЯЧЕЙКИ (z/x/y тайла в сид не входят). Поэтому
 * один и тот же мир даёт одни и те же деревья, сколько бы раз их ни считали,
 * а шов тайлов не дублирует посадки: ячейкой владеет ровно тот тайл, в чей
 * extent попадает её центр.
 *
 * Требования бюджета кадра:
 *   · ОДИН InstancedMesh на все деревья (один draw call) + ОДНА линия контура
 *     (LineSegments2, 1 px) — тоже один draw call;
 *   · шаг посадки едет за высотой кадра так, чтобы средний интервал на экране
 *     был ≈26 CSS px: число деревьев в кадре ограничено ~(W/18)·(H/18), а не
 *     площадью города;
 *   · вдали диски мельчают сами (радиус честный, 3–9 м) и выключаются, когда
 *     средний диаметр падает ниже 1,3 px: на H = 30 000 / 56 000 м референс
 *     r16 показывает зелень плоской, без крон — там деревьев нет и по смыслу.
 */

import * as THREE from "three";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import type { Area } from "./basemap";
import { TILE_EXTENT, tilePointToMeters, type XY } from "./projection";
import { LEVELS } from "./terrain";
import { INK } from "./materials";

/* ------------------------------------------------------------------ числа */

export const TREE = {
  /** Радиус диска, м: референс r01 — диаметр 8–18 м при шаге 15–25 м. */
  minRadius: 3,
  maxRadius: 9,
  /** Средний радиус — по нему считается экранный размер диска (LOD). */
  meanRadius: 6,
  /** Шаг посадки на уровне 0, м: 26 px на кадре 760 м. */
  cells: [24, 48, 96, 192] as const,
  /** Целевой средний интервал между деревьями на экране, CSS px. */
  spacingPx: 26,
  /**
   * Крона не рисуется, если средний диаметр на экране меньше 1,3 px: диск
   * 0,1–0,5 px — это шум пикселей, а не дерево (на H = 7–8 км).
   */
  minDiameterPx: 1.3,
  /**
   * Чернильная обводка только там, где диск читается: средний диаметр
   * ≥3,2 px. Иначе линия 1 px съедает весь диск (на H = 5–6 км).
   */
  inkDiameterPx: 3.2,
  /** Отступ от края полигона зелени, м: дерево не висит на дороге/дворе. */
  inset: 4.5,
  /**
   * Хотя бы одно дерево на пятно зелени (см. placeTrees): решётка 24 м редко
   * попадает центром в маленький двор, и газон оставался пустым, хотя на r01
   * дерево есть почти на каждой лужайке. Для такого «единственного» дерева
   * отступ мягче (2,5 м) и радиус считается от площади пятна.
   */
  smallInset: 2.5,
  /** Мельче этого пятно не засаживаем вовсе, м². */
  minArea: 60,
  /** Разброс точки в ячейке, доля шага (0,6 — «центр ± 30 %»). */
  jitter: 0.6,
  /** Доля акцентных (кислотных) крон — как в r01: 1 диск из ~7. */
  accentShare: 0.12,
  /** Углы диска и ножки. 16 углов = 3 px сегмента при диске 20 px. */
  discSides: 16,
  trunkSides: 6,
  /**
   * Толщина диска и радиус ножки — доли радиуса диска. Толщина 0,15: на
   * референсе r01 борт диска — 1–2 px тёмной полосы под обводкой, при 0,085 он
   * был доли пикселя и диск читался плоским пятном без «монеты».
   */
  discThickness: 0.15,
  trunkRadius: 0.09,
  /** Высота ножки — доля радиуса диска (r01: стебель ≈0,5 радиуса). */
  trunkHeight: 0.5,
  /** Сегментов обводки на дерево (совпадает с числом углов диска). */
  inkSegments: 16,
  /** Ёмкость одного InstancedMesh: держит любой кадр при шаге ≥18 px. */
  capacity: 4096,
  /** Фиксированный сид: кадр воспроизводим побайтно. */
  seed: 0x5eed7ea1,
} as const;

/**
 * Цвета крон. Крона — линейное значение цвета: шейдер дерева берёт его как
 * albedo, поэтому на горизонтальной грани (нормаль вверх) диск рендерится
 * ровно этим цветом (hemi + sun·sin(alt) = π, как у земли/зелени в terrain.ts).
 * Борт цилиндра затеняется сам — отдельный «тёмный ободок» не нарисовать.
 */
export const TREE_COLORS = {
  /** Светлая бумажная зелень кроны (глубже токена зелени — см. шапку). */
  crown: "#BECF96",
  /** Кислота референса r01 (#C9DD41 ≈ 0,13 % кадра) — только акцент. */
  accent: "#C9DD41",
  /** Чернильная ножка: тонкий тёмный стебель, как на r01. */
  trunk: "#2F2E28",
} as const;

/** Импостер крон: треугольников на дерево (диск 16 + борт 32 + ножка 12). */
export const TREE_TRIANGLES = TREE.discSides + TREE.discSides * 2 + TREE.trunkSides * 2;

/** Мировой размер сетки посадки по уровню LOD, м. */
export const treeCellFor = (level: number): number =>
  TREE.cells[Math.max(0, Math.min(TREE.cells.length - 1, level))];

/**
 * LOD деревьев по высоте кадра (м) и высоте вьюпорта (CSS px).
 *
 * Уровень посадки выбирается так, чтобы средний интервал на экране был ≈26 px:
 * на H = 760 м — 24 м, на 5 000 м — 192 м. Видимость и обводка — от честного
 * экранного диаметра среднего диска (12 м), а не от «магических» высот.
 */
export type TreeLod = {
  /** Кроны вообще рисуем. */
  visible: boolean;
  /** Чернильная обводка 1 px (только когда диск читается). */
  ink: boolean;
  /** Уровень посадки: 0 — 24 м … 3 — 192 м. */
  level: number;
  /** Шаг сетки посадки, м. */
  cell: number;
  /** Средний диаметр диска на экране, CSS px (для отчёта/проверок). */
  diameterPx: number;
};

export function treeLodFor(viewHeight: number, viewportHeight: number): TreeLod {
  const pxPerM = viewportHeight / Math.max(1, viewHeight);
  const diameterPx = 2 * TREE.meanRadius * pxPerM;
  const visible = diameterPx >= TREE.minDiameterPx;
  const ink = visible && diameterPx >= TREE.inkDiameterPx;
  const want = TREE.spacingPx / Math.max(1e-6, pxPerM);
  // Ближайшая ступень по логарифму: шаг удваивается, «полутона» не нужны —
  // смена ступени пересаживает деревья один раз, а не каждый кадр.
  const level = Math.max(
    0,
    Math.min(TREE.cells.length - 1, Math.round(Math.log2(want / TREE.cells[0]))),
  );
  return { visible, ink, level, cell: treeCellFor(level), diameterPx };
}

/* --------------------------------------------------------- расстановка */

/** Дерево в метрах сцены: центр, радиус кроны, акцент и тон (0…1). */
export type TreeInstance = {
  x: number;
  z: number;
  radius: number;
  accent: boolean;
  /** Разброс тона кроны 0…1 (детерминированный, для отчёта не нужен). */
  tone: number;
};

/** mulberry-подобный целочисленный хеш (тот же характер, что в geometry.ts). */
function hash32(a: number, b: number, c: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b);
  h ^= Math.imul(b ^ 0x7f4a7c15, 0xc2b2ae35);
  h ^= Math.imul(c ^ 0x165667b1, 0x27d4eb2f);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 13;
  h = Math.imul(h, 0x297a2d39);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Доля 0…1 из хеша: свой «сорт» на каждое поле — соли фиксированные. */
const share = (hash: number, salt: number): number =>
  ((Math.imul(hash ^ salt, 0x9e3779b1) >>> 8) & 0xffffff) / 0x1000000;

/** Точка внутри кольца (ray casting) — локальная копия, чтобы не зависеть от tiles.ts. */
function insideRing(x: number, z: number, pts: XY[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, zi] = pts[i];
    const [xj, zj] = pts[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** Расстояние от точки до кольца, м (отступ от края полигона зелени). */
function ringDistance(x: number, z: number, pts: XY[]): number {
  let best = Infinity;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [x0, z0] = pts[j];
    const [x1, z1] = pts[i];
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len2 = dx * dx + dz * dz;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - x0) * dx + (z - z0) * dz) / len2)) : 0;
    const px = x0 + dx * t;
    const pz = z0 + dz * t;
    const d = Math.hypot(x - px, z - pz);
    if (d < best) best = d;
  }
  return best;
}

/** Площадь кольца (shoelace), м² — со знаком обхода. */
function ringArea(pts: XY[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, z0] = pts[i];
    const [x1, z1] = pts[(i + 1) % pts.length];
    a += x0 * z1 - x1 * z0;
  }
  return a / 2;
}

/** Центроид площади кольца; для вырожденного — среднее точек. */
function ringCentroid(pts: XY[]): XY {
  let cx = 0;
  let cz = 0;
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, z0] = pts[i];
    const [x1, z1] = pts[(i + 1) % pts.length];
    const cross = x0 * z1 - x1 * z0;
    a += cross;
    cx += (x0 + x1) * cross;
    cz += (z0 + z1) * cross;
  }
  if (Math.abs(a) < 1e-9) {
    let sx = 0;
    let sz = 0;
    for (const [x, z] of pts) {
      sx += x;
      sz += z;
    }
    return [sx / pts.length, sz / pts.length];
  }
  return [cx / (3 * a), cz / (3 * a)];
}

/** Прямоугольник ядра тайла в метрах сцены (то, чем тайл «владеет»). */
function tileCore(z: number, tx: number, ty: number): {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
} {
  const [x0, z0] = tilePointToMeters(z, tx, ty, TILE_EXTENT, 0, 0);
  const [x1, z1] = tilePointToMeters(z, tx, ty, TILE_EXTENT, TILE_EXTENT, TILE_EXTENT);
  return {
    minX: Math.min(x0, x1),
    maxX: Math.max(x0, x1),
    minZ: Math.min(z0, z1),
    maxZ: Math.max(z0, z1),
  };
}

/**
 * Деревья одного тайла внутри его полигонов зелени.
 *
 * Сетка мировая: ячейка принадлежит тайлу, если её центр лежит в ядре тайла
 * (extent без буфера). Поэтому соседние тайлы не сажают одно дерево дважды, а
 * обрезка полигона по шву не создаёт «проплешину»: буфер тайла (27 м на z14)
 * больше отступа 4,5 м + разброса.
 *
 * `level` — ступень LOD (шаг посадки), `areas` — зелень этого тайла из
 * `parseBasemapTile`. Функция чистая: те же входные — те же деревья.
 */
export function placeTrees(
  areas: readonly Area[],
  z: number,
  tx: number,
  ty: number,
  level: number,
): TreeInstance[] {
  const cell = treeCellFor(level);
  const core = tileCore(z, tx, ty);
  const out: TreeInstance[] = [];
  if (areas.length === 0) return out;
  /** Одна ячейка — одно дерево (полигоны зелени в данных могут перекрываться). */
  const seen = new Set<number>();

  for (const area of areas) {
    const pts = area.outer;
    if (pts.length < 3) continue;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const [x, zz] of pts) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (zz < minZ) minZ = zz;
      if (zz > maxZ) maxZ = zz;
    }
    const loX = Math.max(minX, core.minX);
    const hiX = Math.min(maxX, core.maxX);
    const loZ = Math.max(minZ, core.minZ);
    const hiZ = Math.min(maxZ, core.maxZ);
    if (loX > hiX || loZ > hiZ) continue;
    const ix0 = Math.floor(loX / cell) - 1;
    const ix1 = Math.floor(hiX / cell) + 1;
    const iz0 = Math.floor(loZ / cell) - 1;
    const iz1 = Math.floor(hiZ / cell) + 1;
    let acceptedHere = 0;

    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const key = ix * 1_000_003 + iz;
        if (seen.has(key)) continue;
        const hash = hash32(ix, iz, TREE.seed);
        const jx = (share(hash, 0x11) - 0.5) * TREE.jitter;
        const jz = (share(hash, 0x22) - 0.5) * TREE.jitter;
        const x = (ix + 0.5 + jx) * cell;
        const zz = (iz + 0.5 + jz) * cell;
        // Ядро тайла: полуоткрытый прямоугольник — у каждого центра один хозяин.
        if (x < core.minX || x >= core.maxX || zz < core.minZ || zz >= core.maxZ) continue;
        // Внутри зелени и не ближе отступа к краю: на дорогу/двор не свешивается.
        if (!insideRing(x, zz, pts)) continue;
        if (ringDistance(x, zz, pts) < TREE.inset) continue;
        let rejected = false;
        for (const hole of area.holes) {
          if (hole.length < 3) continue;
          if (insideRing(x, zz, hole) || ringDistance(x, zz, hole) < TREE.inset) {
            rejected = true;
            break;
          }
        }
        if (rejected) continue;
        seen.add(key);
        acceptedHere++;
        const radius = TREE.minRadius + (TREE.maxRadius - TREE.minRadius) * share(hash, 0x33);
        out.push({
          x,
          z: zz,
          radius,
          accent: share(hash, 0x44) < TREE.accentShare,
          tone: share(hash, 0x55),
        });
      }
    }

    /**
     * «Хотя бы одно дерево на пятно» — как на r01, где дерево есть на каждой
     * лужайке. Кандидаты: центроид площади и центр bbox (у Г-образного двора
     * центроид может выпасть наружу — тогда берём bbox). Радиус — от площади
     * пятна, чтобы крона не была шире газона.
     */
    if (acceptedHere === 0) {
      const polyArea = Math.abs(ringArea(pts)) - area.holes.reduce((sum, hole) => sum + Math.abs(ringArea(hole)), 0);
      if (polyArea < TREE.minArea) continue;
      const radiusBase = Math.min(
        TREE.maxRadius,
        Math.max(TREE.minRadius, 0.6 * Math.sqrt(polyArea / Math.PI)),
      );
      const candidates: XY[] = [ringCentroid(pts), [(minX + maxX) / 2, (minZ + maxZ) / 2]];
      for (const [px, pz] of candidates) {
        if (px < core.minX || px >= core.maxX || pz < core.minZ || pz >= core.maxZ) continue;
        if (!insideRing(px, pz, pts)) continue;
        if (ringDistance(px, pz, pts) < TREE.smallInset) continue;
        let inHole = false;
        for (const hole of area.holes) {
          if (hole.length < 3) continue;
          if (insideRing(px, pz, hole) || ringDistance(px, pz, hole) < TREE.smallInset) {
            inHole = true;
            break;
          }
        }
        if (inHole) continue;
        // Сид — от КООРДИНАТ точки (не от индекса в списке): пересборка тайла
        // тем же миром даёт то же дерево.
        const hash = hash32(Math.round(px * 7), Math.round(pz * 13), TREE.seed);
        out.push({
          x: px,
          z: pz,
          radius: Math.min(
            TREE.maxRadius,
            Math.max(TREE.minRadius, radiusBase * (0.85 + 0.3 * share(hash, 0x33))),
          ),
          accent: share(hash, 0x44) < TREE.accentShare,
          tone: share(hash, 0x55),
        });
        break;
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------ геометрия */

/** Базовая высота посадки: полотно зелени (деревья стоят на зелени, не на земле). */
export const TREE_BASE_Y = LEVELS.green + 0.01;

type Sink = {
  pos: number[];
  nor: number[];
  part: number[];
};

/** Треугольник с явной нормалью: обход доводим до «лицом к нормали». */
function tri(
  sink: Sink,
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
  n: [number, number, number],
  part: number,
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
    sink.pos.push(v[0], v[1], v[2]);
    sink.nor.push(n[0], n[1], n[2]);
    sink.part.push(part);
  }
}

/**
 * Прототип дерева в локальных единицах: радиус диска = 1, высота ножки =
 * TREE.trunkHeight, толщина диска = TREE.discThickness. Инстанс масштабируется
 * РАДИУСОМ (однородно), поэтому большая крона получает и ножку повыше — как на
 * референсе, где крупные деревья выше мелких.
 *
 * Треугольники: борт диска (16×2) + верхняя крышка (16) + ножка (6×2) = 60.
 * Нижняя крышка диска и торцы ножки не строятся: камера всегда сверху под
 * 35,264°, эти грани не видны ни в одном кадре сцены.
 *
 * `aPart` — 1 у кроны, 0 у ножки: по нему шейдер выбирает цвет кроны
 * (per-instance, включая акцент) или чернильный цвет стебля.
 */
export function buildTreeGeometry(): THREE.BufferGeometry {
  const sink: Sink = { pos: [], nor: [], part: [] };
  const h = TREE.trunkHeight;
  const th = TREE.discThickness;
  const top = h + th;
  const capY = top;
  const n = TREE.discSides;
  const m = TREE.trunkSides;

  // Ножка: только борт, 6 граней.
  for (let i = 0; i < m; i++) {
    const a0 = (i / m) * Math.PI * 2;
    const a1 = ((i + 1) / m) * Math.PI * 2;
    const r = TREE.trunkRadius;
    const x0 = Math.cos(a0) * r;
    const z0 = Math.sin(a0) * r;
    const x1 = Math.cos(a1) * r;
    const z1 = Math.sin(a1) * r;
    const am = (a0 + a1) / 2;
    const nx = Math.cos(am);
    const nz = Math.sin(am);
    tri(sink, [x0, 0, z0], [x1, 0, z1], [x1, h, z1], [nx, 0, nz], 0);
    tri(sink, [x0, 0, z0], [x1, h, z1], [x0, h, z0], [nx, 0, nz], 0);
  }

  // Борт диска (толщина) и верхняя крышка.
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * Math.PI * 2;
    const a1 = ((i + 1) / n) * Math.PI * 2;
    const x0 = Math.cos(a0);
    const z0 = Math.sin(a0);
    const x1 = Math.cos(a1);
    const z1 = Math.sin(a1);
    const am = (a0 + a1) / 2;
    tri(sink, [x0, h, z0], [x1, h, z1], [x1, top, z1], [Math.cos(am), 0, Math.sin(am)], 1);
    tri(sink, [x0, h, z0], [x1, top, z1], [x0, top, z0], [Math.cos(am), 0, Math.sin(am)], 1);
    // Крышка: веер из центра (нормаль вверх — освещена ровно в цвет кроны).
    tri(sink, [0, capY, 0], [x0, capY, z0], [x1, capY, z1], [0, 1, 0], 1);
  }

  const count = sink.pos.length / 3;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(sink.pos), 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(sink.nor), 3));
  geometry.setAttribute("aPart", new THREE.BufferAttribute(new Float32Array(sink.part), 1));
  // vertexColors: true требует атрибут color — он белый, цвет задаёт шейдер.
  geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(count * 3).fill(1), 3));
  geometry.computeBoundingSphere();
  return geometry;
}

/* ---------------------------------------------------------------- слой */

export type TreeLayerStats = {
  /** Деревьев в кадре. */
  trees: number;
  /** Треугольников крон (одним instanced-вызовом). */
  triangles: number;
  /** Сегментов чернильной обводки (0, когда обводка выключена LOD'ом). */
  segments: number;
  /** Акцентных крон в кадре. */
  accent: number;
  /** Вызовов отрисовки: 1 заливка + 1 линия (2, если обводка включена). */
  calls: number;
};

/**
 * Слой деревьев: ОДИН InstancedMesh (кроны+ножки) и ОДНА линия контура на всю
 * сцену. Инстансы и обводка переписываются только когда меняется набор
 * деревьев (приехал/уехал тайл, сменился LOD), — не каждый кадр.
 */
export class TreeLayer {
  readonly group = new THREE.Group();
  readonly mesh: THREE.InstancedMesh;
  readonly line: LineSegments2;

  private readonly capacity: number;
  private readonly material: THREE.MeshLambertMaterial;
  private readonly lineMaterial: LineMaterial;
  private readonly lineGeometry: LineSegmentsGeometry;
  private readonly lineBuffer: THREE.InstancedInterleavedBuffer;
  private readonly tint: THREE.InstancedBufferAttribute;
  private readonly matrix = new THREE.Matrix4();
  private readonly position = new THREE.Vector3();
  private readonly scale = new THREE.Vector3();
  private readonly quaternion = new THREE.Quaternion();
  private readonly crown = new THREE.Color(TREE_COLORS.crown);
  private readonly accent = new THREE.Color(TREE_COLORS.accent);
  private readonly toneColor = new THREE.Color();

  private trees = 0;
  private accentCount = 0;
  private inkOn = false;
  private visible = true;

  /** Деревьев в слое сейчас (без аллокации статистики — для горячего пути). */
  get count(): number {
    return this.trees;
  }

  constructor(capacity = TREE.capacity) {
    this.capacity = capacity;
    this.group.name = "trees";

    const prototype = buildTreeGeometry();
    this.material = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    this.material.onBeforeCompile = (shader) => {
      shader.uniforms.uTrunk = { value: new THREE.Color(TREE_COLORS.trunk) };
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          "#include <common>\nattribute vec3 aTint;\nattribute float aPart;\nuniform vec3 uTrunk;",
        )
        // Цвет кроны — per-instance (включая акцент), цвет ножки — чернильный.
        .replace(
          "#include <color_vertex>",
          "#include <color_vertex>\n\tvColor = vec4( mix( uTrunk, aTint, aPart ), 1.0 );",
        );
    };
    this.material.customProgramCacheKey = () => "tree-lambert";

    this.tint = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    this.tint.setUsage(THREE.DynamicDrawUsage);
    prototype.setAttribute("aTint", this.tint);

    this.mesh = new THREE.InstancedMesh(prototype, this.material, capacity);
    this.mesh.name = "trees-fill";
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = false;
    this.mesh.renderOrder = 1;

    // Контур: своя линия на всю сцену. Буфер преаллоцирован под ёмкость и
    // переписывается на месте — setPositions() каждый раз аллоцировал бы новый.
    this.lineMaterial = new LineMaterial({
      color: new THREE.Color(INK),
      linewidth: 1,
      worldUnits: false,
    });
    this.lineGeometry = new LineSegmentsGeometry();
    this.lineBuffer = new THREE.InstancedInterleavedBuffer(
      new Float32Array(capacity * TREE.inkSegments * 6),
      6,
      1,
    );
    this.lineBuffer.setUsage(THREE.DynamicDrawUsage);
    this.lineGeometry.setAttribute(
      "instanceStart",
      new THREE.InterleavedBufferAttribute(this.lineBuffer, 3, 0),
    );
    this.lineGeometry.setAttribute(
      "instanceEnd",
      new THREE.InterleavedBufferAttribute(this.lineBuffer, 3, 3),
    );
    this.lineGeometry.instanceCount = 0;
    this.line = new LineSegments2(this.lineGeometry, this.lineMaterial);
    this.line.name = "trees-ink";
    this.line.frustumCulled = false;
    this.line.renderOrder = 3;
    this.line.visible = false;

    this.group.add(this.mesh, this.line);
  }

  /** Включение/выключение слоя по LOD. Возвращает true, если обводка сменилась. */
  setLod(lod: TreeLod): boolean {
    this.visible = lod.visible;
    const ink = lod.visible && lod.ink;
    const changed = ink !== this.inkOn;
    this.inkOn = ink;
    this.group.visible = lod.visible;
    this.line.visible = ink && this.trees > 0;
    return changed;
  }

  /** Тени: включаем вместе с общим shadow-pass сцены (ближний LOD). */
  setShadow(on: boolean) {
    this.mesh.castShadow = on;
  }

  setResolution(width: number, height: number) {
    this.lineMaterial.resolution.set(width, height);
  }

  /** Переписать инстансы и обводку под текущий набор деревьев и LOD. */
  update(list: readonly TreeInstance[], lod: TreeLod): void {
    const count = Math.min(list.length, this.capacity);
    const matrix = this.mesh.instanceMatrix.array as Float32Array;
    const tint = this.tint.array as Float32Array;
    const inkSegments = this.inkOn ? count * TREE.inkSegments : 0;
    const ink = this.lineBuffer.array as Float32Array;

    let accent = 0;
    for (let i = 0; i < count; i++) {
      const tree = list[i];
      const s = tree.radius;
      // Матрица = перенос (x, baseY, z) × масштаб s (однородный).
      this.position.set(tree.x, TREE_BASE_Y, tree.z);
      this.scale.set(s, s, s);
      this.matrix.compose(this.position, this.quaternion, this.scale);
      const m = this.matrix.elements;
      const o = i * 16;
      for (let k = 0; k < 16; k++) matrix[o + k] = m[k];

      // Тон кроны: ±4 % — парк не выглядит одной заливкой.
      const base = tree.accent ? this.accent : this.crown;
      this.toneColor.copy(base).multiplyScalar(0.96 + tree.tone * 0.08);
      tint[i * 3] = this.toneColor.r;
      tint[i * 3 + 1] = this.toneColor.g;
      tint[i * 3 + 2] = this.toneColor.b;
      if (tree.accent) accent++;

      if (inkSegments > 0) {
        // Обводка — верхний обрез диска: 16 отрезков по кругу на высоте
        // крышки, чуть выше и чуть шире борта, чтобы линия не спорила с
        // гранью по глубине.
        const y = TREE_BASE_Y + (TREE.trunkHeight + TREE.discThickness + 0.02) * s;
        const r = s * 1.004;
        for (let k = 0; k < TREE.inkSegments; k++) {
          const a0 = (k / TREE.inkSegments) * Math.PI * 2;
          const a1 = ((k + 1) / TREE.inkSegments) * Math.PI * 2;
          const o = (i * TREE.inkSegments + k) * 6;
          ink[o] = tree.x + Math.cos(a0) * r;
          ink[o + 1] = y;
          ink[o + 2] = tree.z + Math.sin(a0) * r;
          ink[o + 3] = tree.x + Math.cos(a1) * r;
          ink[o + 4] = y;
          ink[o + 5] = tree.z + Math.sin(a1) * r;
        }
      }
    }

    this.trees = count;
    this.accentCount = accent;
    this.mesh.count = count;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.tint.needsUpdate = true;
    this.lineGeometry.instanceCount = inkSegments;
    if (inkSegments > 0) this.lineBuffer.needsUpdate = true;
    this.line.visible = this.visible && this.inkOn && count > 0;
  }

  stats(): TreeLayerStats {
    return {
      trees: this.trees,
      triangles: this.trees * TREE_TRIANGLES,
      segments: this.inkOn ? this.trees * TREE.inkSegments : 0,
      accent: this.accentCount,
      calls: this.trees === 0 ? 0 : this.inkOn ? 2 : 1,
    };
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.lineGeometry.dispose();
    this.lineMaterial.dispose();
    this.group.clear();
  }
}
