/**
 * Второй конвейер пробы Фазы 2: basemap.pmtiles → плоские полигоны в метрах.
 *
 * Слои архива (проверено по тайлам z14/z12/z10):
 *   green, landuse, water — полигоны;
 *   river, waterway, road — линии.
 * Земля в архиве не полигон: в стиле (`web/app/map/basemap.ts`) `bm-land` —
 * это background-color, поэтому земля здесь — фон сцены и плоскость, а из
 * архива берём только воду и зелень (парки/лес).
 *
 * Extent у тайлов разный (16384 на z14, 4096 на z10–12) — берём из слоя.
 * Полигоны приходят с буфером за границей тайла: соседние тайлы перекрываются,
 * но заливки плоские и одного цвета, поэтому шов не мигает (проверено кадром
 * lod-seam). Копии фич, целиком ушедшие в буфер, не рисуем.
 */

import * as THREE from "three";
import { PMTiles } from "pmtiles";
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { TILE_EXTENT, tilePointToMeters, type XY } from "./projection";
import { DATA_BASE } from "../lib/data-base";

export const BASEMAP_URL = `${DATA_BASE}basemap.pmtiles`;
export const BASEMAP_MAX_ZOOM = 14;

/** Многоугольник зелени/воды: оболочка + дырки (острова, дворы). */
export type Area = { outer: XY[]; holes: XY[][] };

/**
 * Осевая линия дороги в метрах сцены. Ширина — по `cls` (исходный highway
 * из свойства roadclass), см. ROAD_HALF в roads.ts.
 */
export type RoadLine = { pts: XY[]; cls: string };

export type BasemapAreas = {
  water: Area[];
  green: Area[];
  /** Дороги: Lines из source-layer `road` (проверено по тайлам z10–z14). */
  roads: RoadLine[];
  /** Пиксели-вершины исходных колец — для бюджета буфера. */
  points: number;
  /** Точки осевых линий дорог — отдельно: у них своя геометрия. */
  roadPoints: number;
};

export function createBasemapArchive(): PMTiles {
  return new PMTiles(BASEMAP_URL);
}

/* --------------------------------------------------------------- разбор MVT */

type Group = { outer: XY[]; holes: XY[][]; box: [number, number, number, number] };

/** Удвоенная площадь кольца (знак — обход). Нужна и красным зонам (redzones-layer). */
export const ringArea2 = (pts: XY[]): number => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % pts.length];
    a += x0 * y1 - x1 * y0;
  }
  return a;
};

export const bboxOf = (pts: XY[]): [number, number, number, number] => {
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

const pointInRing = (x: number, y: number, pts: XY[]): boolean => {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

/** Кольца одного полигона → оболочка + дырки (та же логика, что у домов). */
export function groupRings(rings: XY[][]): Group[] {
  if (rings.length === 1) return [{ outer: rings[0], holes: [], box: bboxOf(rings[0]) }];
  const items = rings
    .map((pts) => ({ pts, area: Math.abs(ringArea2(pts)), box: bboxOf(pts) }))
    .sort((a, b) => b.area - a.area);
  const groups: Group[] = [];
  for (const item of items) {
    let host: Group | null = null;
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

function toArea(ring: XY[], z: number, tx: number, ty: number, extent: number): XY[] {
  return ring.map(([px, py]) => tilePointToMeters(z, tx, ty, extent, px, py));
}

/** Копия фичи, целиком ушедшая в буфер тайла, — её дорисует сосед. */
export const isBufferCopy = (box: [number, number, number, number], extent: number): boolean => {
  const [minX, minY, maxX, maxY] = box;
  return maxX <= 0 || minX >= extent || maxY <= 0 || minY >= extent;
};

function parseLayer(tile: VectorTile, name: string, z: number, tx: number, ty: number, out: Area[]): number {
  const layer = tile.layers[name];
  if (!layer) return 0;
  const extent = layer.extent || TILE_EXTENT;
  let points = 0;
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
    for (const group of groupRings(raw)) {
      const outer = toArea(group.outer, z, tx, ty, extent);
      if (outer.length < 3) continue;
      out.push({ outer, holes: group.holes.map((hole) => toArea(hole, z, tx, ty, extent)) });
      points += group.outer.length + group.holes.reduce((sum, hole) => sum + hole.length, 0);
    }
  }
  return points;
}

/**
 * Дороги — LineString (тип 2), по одной фиче на участок улицы; в свойствах
 * `roadclass` (motorway…pedestrian) задаёт ширину. MultiLineString приходит
 * несколькими geometry-кольцами одной фичи — каждое отдельная лента.
 */
function parseRoadLayer(tile: VectorTile, z: number, tx: number, ty: number): { roads: RoadLine[]; points: number } {
  const layer = tile.layers.road;
  if (!layer) return { roads: [], points: 0 };
  const extent = layer.extent || TILE_EXTENT;
  const roads: RoadLine[] = [];
  let points = 0;
  for (let i = 0; i < layer.length; i++) {
    const feature = layer.feature(i);
    if (feature.type !== 2) continue; // 2 = LineString
    const geometry = feature.loadGeometry();
    const cls = String(feature.properties?.roadclass ?? feature.properties?.class ?? "");
    for (const raw of geometry) {
      if (raw.length < 2) continue;
      const pts = raw.map((p) => tilePointToMeters(z, tx, ty, extent, p.x, p.y));
      const box = bboxOf(raw.map((p) => [p.x, p.y] as XY));
      if (isBufferCopy(box, extent)) continue;
      // Совпавшие подряд точки (после округления) дают нулевой сегмент.
      const clean: XY[] = [];
      for (const point of pts) {
        const last = clean[clean.length - 1];
        if (last && Math.abs(last[0] - point[0]) < 0.05 && Math.abs(last[1] - point[1]) < 0.05) continue;
        clean.push(point);
      }
      if (clean.length < 2) continue;
      roads.push({ pts: clean, cls });
      points += clean.length;
    }
  }
  return { roads, points };
}

/** Разбор тайла basemap: вода, зелень и дороги, в метрах сцены. */
export function parseBasemapTile(data: ArrayBuffer, z: number, tx: number, ty: number): BasemapAreas {
  const tile = new VectorTile(new PbfReader(data));
  const water: Area[] = [];
  const green: Area[] = [];
  let points = 0;
  points += parseLayer(tile, "water", z, tx, ty, water);
  points += parseLayer(tile, "green", z, tx, ty, green);
  const { roads, points: roadPoints } = parseRoadLayer(tile, z, tx, ty);
  return { water, green, roads, points, roadPoints };
}

/* -------------------------------------------------------------- геометрия */

/**
 * Плоская заливка: все полигоны тайла в ОДИН BufferGeometry на слой.
 * Триангуляция — ShapeUtils.triangulateShape (умеет дырки), высота слоя — y.
 */
export function buildAreaGeometry(areas: Area[], y: number): THREE.BufferGeometry | null {
  const pos: number[] = [];
  const nor: number[] = [];
  for (const area of areas) {
    const outer = area.outer;
    if (outer.length < 3) continue;
    const contour = outer.map(([x, z]) => new THREE.Vector2(x, z));
    const holes = area.holes
      .filter((hole) => hole.length >= 3)
      .map((hole) => hole.map(([x, z]) => new THREE.Vector2(x, z)));
    let faces: number[][];
    try {
      faces = THREE.ShapeUtils.triangulateShape(contour, holes);
    } catch {
      continue;
    }
    if (faces.length === 0) continue;
    const vertices = [...contour, ...holes.flat()];
    for (const face of faces) {
      for (const index of face) {
        const point = vertices[index];
        if (!point) continue;
        pos.push(point.x, y, point.y);
        nor.push(0, 1, 0);
      }
    }
  }
  if (pos.length < 9) return null;
  // Earcut даёт треугольники в произвольном обходе: доводим каждый до
  // «лицом вверх». Иначе DoubleSide разворачивает нормаль вниз и солнце
  // перестаёт освещать заливку (вода/зелень темнели ровно на hemi/π).
  for (let t = 0; t < pos.length; t += 9) {
    const ax = pos[t];
    const az = pos[t + 2];
    const bx = pos[t + 3];
    const bz = pos[t + 5];
    const cx = pos[t + 6];
    const cz = pos[t + 8];
    const cross = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
    if (cross > 0) {
      // b и c местами
      pos[t + 3] = cx;
      pos[t + 5] = cz;
      pos[t + 6] = bx;
      pos[t + 8] = bz;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pos), 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(nor), 3));
  geometry.computeBoundingSphere();
  return geometry;
}

/** Байт в буферах заливки (position + normal). */
export const areaGeometryBytes = (geometry: THREE.BufferGeometry): number => {
  const attribute = geometry.getAttribute("position");
  return attribute ? attribute.array.byteLength * 2 : 0;
};
