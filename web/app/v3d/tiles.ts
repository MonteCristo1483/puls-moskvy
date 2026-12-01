/**
 * Чтение buildings.pmtiles: PMTiles getZxy → MVT → дома в метрах сцены.
 *
 * Нарезка tippecanoe (проверено на архиве): extent 16384, буфер 320 единиц
 * (~27 м на z14), у фич стабильный id, дом у границы приходит в двух тайлах.
 * Поэтому:
 *  - фича, целиком лежащая вне extent своего тайла, — буферная копия соседа,
 *    её не рисуем (иначе двойные стены и z-fight);
 *  - рёбра/вертикали, целиком ушедшие в буфер, не рисуем: их дорисует сосед,
 *    а «фальшстена» разреза внутри дома пропадает;
 *  - цвет берём от id, чтобы копии-перекрытия совпали по цвету и были
 *    невидимы (перекрытие крыш компланарно).
 */

import { PMTiles } from "pmtiles";
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { MAX_TILE_ZOOM, MIN_TILE_ZOOM, TILE_EXTENT, tilePointToMeters, type XY } from "./projection";
import { DATA_BASE } from "../lib/data-base";

export { MAX_TILE_ZOOM, MIN_TILE_ZOOM, TILE_EXTENT };

export const ARCHIVE_URL = `${DATA_BASE}buildings.pmtiles`;
const LAYER = "buildings";

const DEFAULT_HEIGHT = 12;
/** Шаг этажа, м — тот же, что в вьюхе buildings_with_height (миграция 002). */
const FLOOR_HEIGHT = 3;
const MAX_HEIGHT = 300;
/** Меньше 20 м² — киоск/мусор, как в Фазе 0. */
const MIN_AREA = 20;

/** Битовая маска «точка в буфере за границей тайла». */
const SIDE_LEFT = 1;
const SIDE_RIGHT = 2;
const SIDE_TOP = 4;
const SIDE_BOTTOM = 8;

export type Ring = {
  /** Кольцо в метрах сцены. */
  pts: XY[];
  /** Для каждой точки: биты SIDE_*, 0 — точка внутри extent. */
  side: Uint8Array;
};

/** Многоугольник дома: внешнее кольцо + дырки (дворы). */
export type Poly = { outer: Ring; holes: Ring[] };

export type Building = {
  id: number;
  /** Высота, м: из свойства height, иначе этажи × 3, иначе 12. */
  height: number;
  /**
   * Этажность из тайла (1..60), null — в архиве её нет.
   * Нужна карточке: «N эт.» — это данные, а не догадка.
   */
  levels: number | null;
  /**
   * Откуда высота: 0 — данных нет (высота 12 м — догадка),
   * 1 — этажи × 3, 2 — измеренная высота из тега height.
   * null — свойства в тайле нет (старый архив).
   */
  hsrc: number | null;
  polys: Poly[];
  /** Площадь застройки, м². */
  area: number;
  /** Центр пятна (средневзвешенный по площади), метры сцены. */
  center: XY;
  /** Габарит пятна, метры сцены: [minX, minZ, maxX, maxZ] — для тапа. */
  bbox: [number, number, number, number];
  /** Адрес из тайла (тот же, что в карточке движка), null — нет свойства. */
  address: string | null;
  /** Индекс окружения из тайла, null — нет свойства. */
  index: number | null;
  /** Год постройки из тайла, null — нет свойства. */
  year: number | null;
  /**
   * `is_home` из тайла: true/false — свойство есть; null — архива без него.
   * Для карточки это важно: без свойства нельзя честно отличить нежилое.
   */
  isHome: boolean | null;
};

export function createArchive(): PMTiles {
  return new PMTiles(ARCHIVE_URL);
}

const ringArea2 = (pts: XY[]): number => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, z0] = pts[i];
    const [x1, z1] = pts[(i + 1) % pts.length];
    a += x0 * z1 - x1 * z0;
  }
  return a;
};

const centroidOf = (pts: XY[]): XY => {
  let x = 0;
  let z = 0;
  for (const [px, pz] of pts) {
    x += px;
    z += pz;
  }
  return [x / pts.length, z / pts.length];
};

export const pointInRing = (x: number, z: number, pts: XY[]): boolean => {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, zi] = pts[i];
    const [xj, zj] = pts[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
};

/** Кратчайшее расстояние от точки до рёбер кольца, м (для тапа по стене). */
export const ringEdgeDistance = (x: number, z: number, pts: XY[]): number => {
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
    best = Math.min(best, Math.hypot(x - px, z - pz));
  }
  return best;
};

/** MVT: кольца одного полигона идут подряд, дырки — после оболочки. */
type RawGroup = { outer: XY[]; holes: XY[][]; box: [number, number, number, number] };

const bboxOf = (pts: XY[]): [number, number, number, number] => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
};

const boxInside = (outer: [number, number, number, number], inner: [number, number, number, number]) =>
  inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];

/**
 * Кольца → многоугольники. MVT не помечает «внешнее/дырка» явно: сортируем по
 * площади и вкладываем кольцо в наименьшую оболочку, которая его содержит.
 * Для MultiPolygon так же: непересекающиеся кольца становятся отдельными домами.
 */
function groupRings(rings: XY[][]): RawGroup[] {
  if (rings.length === 1) return [{ outer: rings[0], holes: [], box: bboxOf(rings[0]) }];
  const items = rings
    .map((pts) => ({ pts, area: Math.abs(ringArea2(pts)), box: bboxOf(pts) }))
    .sort((a, b) => b.area - a.area);
  const groups: RawGroup[] = [];
  for (const item of items) {
    let host: RawGroup | null = null;
    let hostArea = Infinity;
    for (const group of groups) {
      if (!boxInside(group.box, item.box)) continue;
      if (group.outer.length < 3) continue;
      if (!pointInRing(item.pts[0][0], item.pts[0][1], group.outer)) continue;
      const area = Math.abs(ringArea2(group.outer));
      if (area < hostArea) {
        host = group;
        hostArea = area;
      }
    }
    if (host) host.holes.push(item.pts);
    else groups.push({ outer: item.pts, holes: [], box: item.box });
  }
  return groups;
}

function toRing(pts: XY[], z: number, tx: number, ty: number, extent: number): Ring {
  const out: XY[] = [];
  const side = new Uint8Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    const [px, py] = pts[i];
    out.push(tilePointToMeters(z, tx, ty, extent, px, py));
    let s = 0;
    if (px < 0) s |= SIDE_LEFT;
    else if (px > extent) s |= SIDE_RIGHT;
    if (py < 0) s |= SIDE_TOP;
    else if (py > extent) s |= SIDE_BOTTOM;
    side[i] = s;
  }
  return { pts: out, side };
}

/** Фича целиком вне extent своего тайла — это буферная копия соседнего тайла. */
function isBufferCopy(box: [number, number, number, number], extent: number): boolean {
  const [minX, minY, maxX, maxY] = box;
  return maxX <= 0 || minX >= extent || maxY <= 0 || minY >= extent;
}

/**
 * Разбор одного тайла. Возвращает дома в метрах сцены; тайлы, где данных нет,
 * дают пустой массив.
 */
export function parseTile(data: ArrayBuffer, z: number, tx: number, ty: number): Building[] {
  const tile = new VectorTile(new PbfReader(data));
  const layer = tile.layers[LAYER];
  if (!layer) return [];
  const extent = layer.extent || TILE_EXTENT;
  const out: Building[] = [];

  for (let i = 0; i < layer.length; i++) {
    const feature = layer.feature(i);
    if (feature.type !== 3) continue; // 3 = Polygon
    const geometry = feature.loadGeometry();
    if (geometry.length === 0) continue;

    const raw = geometry
      .map((ring) => ring.map((p) => [p.x, p.y] as XY))
      .filter((ring) => ring.length >= 3);
    if (raw.length === 0) continue;

    const box = bboxOf(raw.flat());
    if (isBufferCopy(box, extent)) continue;

    const groups = groupRings(raw);
    const polys: Poly[] = [];
    let area = 0;
    for (const group of groups) {
      const outer = toRing(group.outer, z, tx, ty, extent);
      if (outer.pts.length < 3) continue;
      const polyArea = Math.abs(ringArea2(outer.pts));
      if (polyArea < MIN_AREA) continue;
      area += polyArea;
      polys.push({
        outer,
        holes: group.holes
          .map((hole) => toRing(hole, z, tx, ty, extent))
          .filter((hole) => hole.pts.length >= 3),
      });
    }
    if (polys.length === 0) continue;

    const properties = feature.properties as {
      height?: unknown;
      levels?: unknown;
      hsrc?: unknown;
      address?: unknown;
      year?: unknown;
      index?: unknown;
      is_home?: unknown;
    };
    const numeric = (value: unknown): number | null => {
      if (value === null || value === undefined || value === "") return null;
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : null;
    };
    const rawLevels = numeric(properties.levels);
    const levels =
      rawLevels !== null && rawLevels >= 1 && rawLevels <= 60 ? Math.round(rawLevels) : null;
    const rawHeight = numeric(properties.height);
    // Приоритет источника: измеренная высота → этажи × 3 → догадка 12 м.
    // До этого тайлы несли только height, и отсутствие значения означало 12 м
    // даже там, где этажность в данных была.
    const height =
      rawHeight !== null && rawHeight > 0
        ? Math.min(rawHeight, MAX_HEIGHT)
        : levels !== null
          ? Math.min(levels * FLOOR_HEIGHT, MAX_HEIGHT)
          : DEFAULT_HEIGHT;
    const rawSrc = numeric(properties.hsrc);
    const hsrc = rawSrc === null ? null : Math.round(rawSrc);
    const id = Number(feature.id);
    const rawHome = properties.is_home;
    // Тайл может не нести is_home вовсе: это данные архива, а не наше решение.
    const isHome =
      rawHome === undefined || rawHome === null
        ? null
        : rawHome === true || rawHome === 1 || rawHome === "1" || rawHome === "true";
    const address =
      typeof properties.address === "string" && properties.address.trim().length > 0
        ? properties.address
        : null;
    let cx = 0;
    let cz = 0;
    let weighted = 0;
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    for (const poly of polys) {
      const polyArea = Math.abs(ringArea2(poly.outer.pts));
      const [px, pz] = centroidOf(poly.outer.pts);
      cx += px * polyArea;
      cz += pz * polyArea;
      weighted += polyArea;
      for (const [x, z] of poly.outer.pts) {
        minX = Math.min(minX, x);
        minZ = Math.min(minZ, z);
        maxX = Math.max(maxX, x);
        maxZ = Math.max(maxZ, z);
      }
    }
    const center: XY = weighted > 0 ? [cx / weighted, cz / weighted] : [box[0], box[1]];
    out.push({
      id: Number.isFinite(id) && id > 0 ? id : Math.round(area * 1000 + box[0]),
      height,
      levels,
      hsrc,
      polys,
      area,
      center,
      bbox: [minX, minZ, maxX, maxZ],
      address,
      index: numeric(properties.index),
      year: numeric(properties.year),
      isHome,
    });
  }

  return out;
}

/** Стороны, на которых ребро целиком ушло в буфер. */
export const edgeSide = (a: number, b: number): number => a & b;
