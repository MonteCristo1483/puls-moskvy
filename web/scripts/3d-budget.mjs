#!/usr/bin/env node
/**
 * 3d-budget.mjs — одноразовый замер бюджета запечённой 3D-геометрии Москвы.
 *
 * Что делает:
 *  1. читает НАСТОЯЩИЕ тайлы z14 из web/public/data/buildings.pmtiles;
 *  2. строит ту же геометрию, что Фаза 1 (web/app/v2/probe3d/city/geometry.ts):
 *     экструзия колец (стены) + триангуляция крыш, с теми же правилами буфера
 *     тайла (рёбра/вершины, ушедшие в буфер, не рисуются) и той же палитрой,
 *     зависящей от id дома;
 *  3. сериализует компактно: позиции и нормали int16 в локальных координатах,
 *     индексы uint32, материал-цвет отдельным uint8-массивом;
 *  4. считает байты на тайл ДО и ПОСЛЕ gzip (q9) и brotli (q11), дома на тайл,
 *     время разбора/сборки/сжатия;
 *  5. экстраполирует на все z14-тайлы архива и печатает итог для 1/2/3 LOD.
 *
 * Запуск (из web/):
 *   node scripts/3d-budget.mjs
 *   node scripts/3d-budget.mjs --pmtiles=public/data/buildings.pmtiles --sample=24
 *   node scripts/3d-budget.mjs --exact          # точный raw по всем тайлам
 *   node scripts/3d-budget.mjs --scored         # только дома со свойством index (153 280)
 *   node scripts/3d-budget.mjs --exact --json=tmp/3d-budget.json
 *
 * Зависимости — те же, что у web: pmtiles, @mapbox/vector-tile, pbf, three.
 * Продуктовые файлы скрипт не трогает и ничего не пишет, кроме --json.
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync, brotliCompressSync, constants as zlibConstants } from "node:zlib";
import { performance } from "node:perf_hooks";
import { PMTiles, tileIdToZxy } from "pmtiles";
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { Color, ShapeUtils, Vector2 } from "three";

/* ------------------------------------------------------------------ аргументы */

const DEFAULT_PMTILES = fileURLToPath(new URL("../public/data/buildings.pmtiles", import.meta.url));
const argv = new Map(
  process.argv.slice(2).map((arg) => {
    const [key, ...rest] = arg.replace(/^--/, "").split("=");
    return [key, rest.join("=") || "true"];
  }),
);
const PMTILES_PATH = argv.get("pmtiles") || DEFAULT_PMTILES;
const SAMPLE_SIZE = Number(argv.get("sample") || 24);
const BROTLI_QUALITY = Number(argv.get("brotli-quality") || 11);
const EXACT = argv.has("exact");
const SCORED = argv.has("scored");
const JSON_OUT = argv.get("json") || "";
const ZOOM = 14;

/* ------------------------------------------------------------- константы Фазы 1 */

const TILE_EXTENT = 16384;
const MIN_AREA = 20;
const DEFAULT_HEIGHT = 12;
const MAX_HEIGHT = 300;
const SIDE_LEFT = 1;
const SIDE_RIGHT = 2;
const SIDE_TOP = 4;
const SIDE_BOTTOM = 8;

const M_PER_DEG_LAT = 110540;
const ORIGIN = { lat: 55.79004, lon: 37.69255 };
const M_PER_DEG_LON = 111320 * Math.cos((ORIGIN.lat * Math.PI) / 180);
const metersAt = (lon, lat) => [(lon - ORIGIN.lon) * M_PER_DEG_LON, -(lat - ORIGIN.lat) * M_PER_DEG_LAT];

const round = (n, d = 1) => {
  const p = 10 ** d;
  return Math.round(n * p) / p;
};
const percentile = (values, p) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))];
};
const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);
const mb = (bytes) => bytes / 1024 / 1024;
const fmtMB = (bytes) => mb(bytes).toFixed(1);
const fmtBytes = (n) => (n >= 1024 * 1024 ? `${mb(n).toFixed(2)} MB` : `${(n / 1024).toFixed(0)} KB`);

/* --------------------------------------------------------------- палитра Фазы 1 */

/** 10 цветов: 5 стен (0–4), 5 крыш (5–9). Порядок = COLORS в geometry.ts. */
const PALETTE = [
  ["wallCream", "#EDEAE4"],
  ["wallGray", "#8A8A85"],
  ["wallOrange", "#E2671B"],
  ["wallRed", "#C0392B"],
  ["wallBlue", "#2D5F8A"],
  ["roofCream", "#F6F3EA"],
  ["roofBlue", "#2D5F8A"],
  ["roofRed", "#A5321F"],
  ["roofBlueDeep", "#24466A"],
  ["roofSlate", "#6F7C88"],
];
const WALL_CREAM = 0, WALL_GRAY = 1, WALL_ORANGE = 2, WALL_RED = 3, WALL_BLUE = 4;
const ROOF_CREAM = 5, ROOF_BLUE = 6, ROOF_RED = 7, ROOF_BLUE_DEEP = 8, ROOF_SLATE = 9;

const SLOTS = [...Array(12).fill("cream"), ...Array(4).fill("gray"), ...Array(2).fill("orange"), "red", "blue"];

function hash32(value) {
  let x = value | 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  return (x ^ (x >>> 16)) >>> 0;
}

const styleCache = new Map();
function styleFor(id) {
  const cached = styleCache.get(id);
  if (cached) return cached;
  const hash = hash32(id);
  const slot = SLOTS[hash % SLOTS.length];
  let wall = WALL_CREAM;
  let roof = ROOF_CREAM;
  if (slot === "gray") wall = WALL_GRAY;
  else if (slot === "orange") { wall = WALL_ORANGE; roof = ROOF_BLUE; }
  else if (slot === "red") { wall = WALL_RED; roof = ROOF_RED; }
  else if (slot === "blue") { wall = WALL_BLUE; roof = ROOF_BLUE_DEEP; }
  else if ((hash & 0xff) < 40) roof = ROOF_SLATE;
  const style = { wall, roof };
  styleCache.set(id, style);
  return style;
}

/* --------------------------------------------------------------------- PMTiles */

class MemorySource {
  constructor(buffer, key) { this.buffer = buffer; this.key = key; }
  getKey() { return this.key; }
  async getBytes(offset, length) {
    const slice = this.buffer.subarray(offset, offset + length);
    return { data: slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength) };
  }
}

function openArchive(path) {
  const buffer = readFileSync(path);
  const source = new MemorySource(buffer, path);
  const archive = new PMTiles(source, undefined, async (data, compression) => {
    if (compression === 1) return data;
    if (compression === 2) {
      const out = gunzipSync(Buffer.from(data));
      return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
    }
    throw new Error(`PMTiles: сжатие ${compression} не поддержано`);
  });
  return { archive, bytes: buffer.length };
}

function readVarint(buf, state) {
  let result = 0;
  let shift = 0;
  for (;;) {
    const b = buf[state.pos++];
    result |= (b & 0x7f) << shift;
    if (b < 0x80) return result >>> 0;
    shift += 7;
    if (shift > 35) throw new Error("varint слишком длинный");
  }
}

function deserializeDirectory(raw) {
  const state = { buf: raw, pos: 0 };
  const count = readVarint(raw, state);
  const entries = [];
  let last = 0;
  for (let i = 0; i < count; i++) {
    last += readVarint(raw, state);
    entries.push({ tileId: last, offset: 0, length: 0, runLength: 1 });
  }
  for (let i = 0; i < count; i++) entries[i].runLength = readVarint(raw, state);
  for (let i = 0; i < count; i++) entries[i].length = readVarint(raw, state);
  for (let i = 0; i < count; i++) {
    const value = readVarint(raw, state);
    entries[i].offset = value === 0 && i > 0 ? entries[i - 1].offset + entries[i - 1].length : value - 1;
  }
  return entries;
}

/** Полный список тайлов архива (корневой + листовые каталоги). */
function listTiles(buffer, header) {
  const inflate = (data, compression) =>
    compression === 2 ? gunzipSync(Buffer.from(data)) : Buffer.from(data);
  const root = deserializeDirectory(
    inflate(buffer.subarray(header.rootDirectoryOffset, header.rootDirectoryOffset + header.rootDirectoryLength), header.internalCompression),
  );
  const out = [];
  const walk = (entries, depth) => {
    for (const entry of entries) {
      const [z, x, y] = tileIdToZxy(Number(entry.tileId));
      if (depth === 0 && entry.runLength === 0) {
        const leaf = inflate(
          buffer.subarray(header.leafDirectoryOffset + entry.offset, header.leafDirectoryOffset + entry.offset + entry.length),
          header.internalCompression,
        );
        walk(deserializeDirectory(leaf), depth + 1);
      } else {
        out.push({ z, x, y, length: entry.length });
      }
    }
  };
  walk(root, 0);
  return out;
}

/* ------------------------------------------------------- проекция и MVT → дома */

function tilePointToMeters(z, tx, ty, extent, px, py) {
  const n = 2 ** z;
  const lon = 360 * ((tx + px / extent) / n) - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty + py / extent)) / n))) * 180) / Math.PI;
  return metersAt(lon, lat);
}

const ringArea2 = (pts) => {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, z0] = pts[i];
    const [x1, z1] = pts[(i + 1) % pts.length];
    area += x0 * z1 - x1 * z0;
  }
  return area;
};

const bboxOf = (pts) => {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
};

const boxInside = (outer, inner) =>
  inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];

const pointInRing = (x, z, pts) => {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, zi] = pts[i];
    const [xj, zj] = pts[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
};

function groupRings(rings) {
  if (rings.length === 1) return [{ outer: rings[0], holes: [], box: bboxOf(rings[0]) }];
  const items = rings
    .map((pts) => ({ pts, area: Math.abs(ringArea2(pts)), box: bboxOf(pts) }))
    .sort((a, b) => b.area - a.area);
  const groups = [];
  for (const item of items) {
    let host = null;
    let hostArea = Infinity;
    for (const group of groups) {
      if (!boxInside(group.box, item.box)) continue;
      if (group.outer.length < 3) continue;
      if (!pointInRing(item.pts[0][0], item.pts[0][1], group.outer)) continue;
      const area = Math.abs(ringArea2(group.outer));
      if (area < hostArea) { host = group; hostArea = area; }
    }
    if (host) host.holes.push(item.pts);
    else groups.push({ outer: item.pts, holes: [], box: item.box });
  }
  return groups;
}

function toRing(pts, z, tx, ty, extent) {
  const out = [];
  const side = new Uint8Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    const [px, py] = pts[i];
    out.push(tilePointToMeters(z, tx, ty, extent, px, py));
    let s = 0;
    if (px < 0) s |= SIDE_LEFT; else if (px > extent) s |= SIDE_RIGHT;
    if (py < 0) s |= SIDE_TOP; else if (py > extent) s |= SIDE_BOTTOM;
    side[i] = s;
  }
  return { pts: out, side };
}

/** Порт parseTile() из tiles.ts (Phase 1). */
function parseTile(data, z, tx, ty) {
  const tile = new VectorTile(new PbfReader(data));
  const layer = tile.layers.buildings;
  if (!layer) return [];
  const extent = layer.extent || TILE_EXTENT;
  const out = [];
  for (let i = 0; i < layer.length; i++) {
    const feature = layer.feature(i);
    if (feature.type !== 3) continue;
    // --scored: только дома с баллом (свойство index) — 153 280 из 289 870.
    if (SCORED && feature.properties.index === undefined) continue;
    const geometry = feature.loadGeometry();
    if (!geometry.length) continue;
    const raw = geometry.map((ring) => ring.map((p) => [p.x, p.y])).filter((ring) => ring.length >= 3);
    if (!raw.length) continue;
    const box = bboxOf(raw.flat());
    if (box[2] <= 0 || box[0] >= extent || box[3] <= 0 || box[1] >= extent) continue;
    const groups = groupRings(raw);
    const polys = [];
    let area = 0;
    for (const group of groups) {
      const outer = toRing(group.outer, z, tx, ty, extent);
      if (outer.pts.length < 3) continue;
      const polyArea = Math.abs(ringArea2(outer.pts));
      if (polyArea < MIN_AREA) continue;
      area += polyArea;
      polys.push({
        outer,
        holes: group.holes.map((hole) => toRing(hole, z, tx, ty, extent)).filter((hole) => hole.pts.length >= 3),
      });
    }
    if (!polys.length) continue;
    const rawHeight = Number(feature.properties.height);
    const height = Number.isFinite(rawHeight) && rawHeight > 0 ? Math.min(rawHeight, MAX_HEIGHT) : DEFAULT_HEIGHT;
    const id = Number(feature.id);
    out.push({
      id: Number.isFinite(id) && id > 0 ? id : Math.round(area * 1000 + box[0]),
      height,
      polys,
      area,
    });
  }
  return out;
}

/* ------------------------------------------------------------------- геометрия */

/** 1/32 м: диапазон int16 ±1024 м покрывает тайл z14 (~1376 м) с буфером. */
const SCALE = 32;
const NORMAL_SCALE = 32767;

class MeshBuilder {
  constructor() {
    this.positions = [];
    this.normals = [];
    this.materials = [];
    this.indices = [];
    this.lookup = new Map();
  }

  vertex(x, y, z, nx, ny, nz, material) {
    const px = Math.round(x * SCALE);
    const py = Math.round(y * SCALE);
    const pz = Math.round(z * SCALE);
    const qx = Math.round(nx * NORMAL_SCALE);
    const qy = Math.round(ny * NORMAL_SCALE);
    const qz = Math.round(nz * NORMAL_SCALE);
    const key = `${px},${py},${pz},${qx},${qy},${qz},${material}`;
    const found = this.lookup.get(key);
    if (found !== undefined) return found;
    const index = this.positions.length / 3;
    this.positions.push(px, py, pz);
    this.normals.push(qx, qy, qz);
    this.materials.push(material);
    this.lookup.set(key, index);
    return index;
  }

  /** Треугольник с явной нормалью: обход вершин доводим «лицом к нормали». */
  triangle(a, b, c, normal, material) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    const facing = cx * normal[0] + cy * normal[1] + cz * normal[2] >= 0;
    const [b2, c2] = facing ? [b, c] : [c, b];
    const push = (p) => this.vertex(p[0], p[1], p[2], normal[0], normal[1], normal[2], material);
    this.indices.push(push(a), push(b2), push(c2));
  }

  get vertices() { return this.positions.length / 3; }
  get triangles() { return this.indices.length / 3; }
}

/** Douglas–Peucker для кольца; возвращает замкнутый контур без повтора. */
function simplifyRing(points, epsilon) {
  if (points.length <= 4) return points.slice();
  const sqEps = epsilon * epsilon;
  const sqDist = (p, a, b) => {
    let x = a[0], z = a[1];
    let dx = b[0] - x, dz = b[1] - z;
    if (dx !== 0 || dz !== 0) {
      const t = ((p[0] - x) * dx + (p[1] - z) * dz) / (dx * dx + dz * dz);
      if (t > 1) { x = b[0]; z = b[1]; }
      else if (t > 0) { x += dx * t; z += dz * t; }
    }
    dx = p[0] - x;
    dz = p[1] - z;
    return dx * dx + dz * dz;
  };
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop();
    let maxDist = 0;
    let index = -1;
    for (let i = first + 1; i < last; i++) {
      const dist = sqDist(points[i], points[first], points[last]);
      if (dist > maxDist) { maxDist = dist; index = i; }
    }
    if (maxDist > sqEps && index > 0) {
      keep[index] = 1;
      stack.push([first, index], [index, last]);
    }
  }
  const out = [];
  for (let i = 0; i < points.length; i++) if (keep[i]) out.push(points[i]);
  return out.length >= 3 ? out : points.slice();
}

/** Триангуляция крыши как в geometry.ts: контур + дырки, ShapeUtils. */
function triangulateRoof(outer, holes) {
  const contour = outer.map(([x, z]) => new Vector2(x, z));
  const holeContours = holes.map((hole) => hole.map(([x, z]) => new Vector2(x, z)));
  if (contour.length < 3) return [];
  let faces;
  try {
    faces = ShapeUtils.triangulateShape(contour, holeContours);
  } catch {
    return [];
  }
  const vertices = [...contour, ...holeContours.flat()];
  const out = [];
  for (const face of faces) {
    if (face.length < 3) continue;
    out.push([
      [vertices[face[0]].x, vertices[face[0]].y],
      [vertices[face[1]].x, vertices[face[1]].y],
      [vertices[face[2]].x, vertices[face[2]].y],
    ]);
  }
  return out;
}

function ringCentroid(pts) {
  let x = 0, z = 0;
  for (const [px, pz] of pts) { x += px; z += pz; }
  return [x / pts.length, z / pts.length];
}

/**
 * Сборка тайла. local(x,z) = мировые метры − центр тайла.
 * lod0 — стены+крыши с дырками (Фаза 1);
 * lod1 — упрощённый контур (eps 1,5 м), без дырок, стены+крыши;
 * lod2 — только крыши (дальний LOD Фазы 1: drawRange по крышам).
 */
function buildTileMesh(buildings, origin, lod, simplifyEpsilon = 1.5) {
  const mesh = new MeshBuilder();
  const local = (x, z) => [x - origin[0], z - origin[1]];
  for (const building of buildings) {
    const style = styleFor(building.id);
    const height = building.height;
    for (const poly of building.polys) {
      if (lod === 2) {
        const faces = triangulateRoof(poly.outer.pts, poly.holes.map((hole) => hole.pts));
        for (const face of faces) {
          const a = local(face[0][0], face[0][1]);
          const b = local(face[1][0], face[1][1]);
          const c = local(face[2][0], face[2][1]);
          mesh.triangle([a[0], height, a[1]], [b[0], height, b[1]], [c[0], height, c[1]], [0, 1, 0], style.roof);
        }
        continue;
      }
      const outerPts = lod === 1 ? simplifyRing(poly.outer.pts, simplifyEpsilon) : poly.outer.pts;
      const holes = lod === 1 ? [] : poly.holes;

      // стены
      for (const [ring, sign] of [[{ pts: outerPts, side: new Uint8Array(outerPts.length) }, 1], ...holes.map((hole) => [hole, -1])]) {
        const pts = ring.pts;
        if (pts.length < 3) continue;
        const [cx, cz] = ringCentroid(pts);
        for (let i = 0; i < pts.length; i++) {
          const j = (i + 1) % pts.length;
          if (ring.side[i] & ring.side[j]) continue;
          const [x0, z0] = pts[i];
          const [x1, z1] = pts[j];
          const dx = x1 - x0;
          const dz = z1 - z0;
          const len = Math.hypot(dx, dz);
          if (len < 1e-4) continue;
          let nx = dz / len;
          let nz = -dx / len;
          if (sign * (nx * (x0 + x1 - 2 * cx) + nz * (z0 + z1 - 2 * cz)) < 0) { nx = -nx; nz = -nz; }
          const a = local(x0, z0);
          const b = local(x1, z1);
          mesh.triangle([a[0], 0, a[1]], [b[0], 0, b[1]], [b[0], height, b[1]], [nx, 0, nz], style.wall);
          mesh.triangle([a[0], 0, a[1]], [b[0], height, b[1]], [a[0], height, a[1]], [nx, 0, nz], style.wall);
        }
      }

      // крыша
      const faces = triangulateRoof(outerPts, lod === 1 ? [] : holes.map((hole) => hole.pts));
      for (const face of faces) {
        const a = local(face[0][0], face[0][1]);
        const b = local(face[1][0], face[1][1]);
        const c = local(face[2][0], face[2][1]);
        mesh.triangle([a[0], height, a[1]], [b[0], height, b[1]], [c[0], height, c[1]], [0, 1, 0], style.roof);
      }
    }
  }
  return mesh;
}

/** Байты буфера Фазы 1 (float32 pos/normal/color/uv/window + линии). */
function phase1BufferBytes(buildings) {
  let vertices = 0;
  let segments = 0;
  for (const building of buildings) {
    const height = building.height;
    for (const poly of building.polys) {
      for (const ring of [poly.outer, ...poly.holes]) {
        const pts = ring.pts;
        for (let i = 0; i < pts.length; i++) {
          const j = (i + 1) % pts.length;
          if (ring.side[i] & ring.side[j]) continue;
          vertices += 6; // стена: 2 треугольника
          segments += 1; // ребро пятна
          segments += 1; // верхнее ребро
        }
      }
      for (let i = 0; i < poly.outer.pts.length; i++) if (!poly.outer.side[i]) segments += 1;
      for (const hole of poly.holes) for (let i = 0; i < hole.pts.length; i++) if (!hole.side[i]) segments += 1;
      // крыша: треугольники триангуляции
      const faces = triangulateRoof(poly.outer.pts, poly.holes.map((h) => h.pts));
      vertices += faces.length * 3;
      void height;
    }
  }
  return { vertices, segments, bytes: vertices * 48 + segments * 6 * 4 };
}

/* --------------------------------------------------------- сериализация/сжатие */

const HEADER_BYTES = 40;

function serialize(mesh, lod, origin) {
  const vertexCount = mesh.vertices;
  const indexCount = mesh.indices.length;
  const header = Buffer.alloc(HEADER_BYTES);
  header.write("P3DB", 0, "ascii");
  header.writeUInt8(1, 4); // версия
  header.writeUInt8(lod, 5);
  header.writeUInt16LE(SCALE, 6);
  header.writeUInt32LE(vertexCount, 8);
  header.writeUInt32LE(indexCount, 12);
  header.writeDoubleLE(origin[0], 16);
  header.writeDoubleLE(origin[1], 24);
  header.writeUInt32LE(0, 32); // резерв: id тайла/смещение палитры
  header.writeUInt32LE(0, 36);

  const positions = Buffer.alloc(vertexCount * 6);
  const normals = Buffer.alloc(vertexCount * 6);
  const materials = Buffer.alloc(vertexCount);
  for (let i = 0; i < vertexCount; i++) {
    positions.writeInt16LE(mesh.positions[i * 3], i * 6);
    positions.writeInt16LE(mesh.positions[i * 3 + 1], i * 6 + 2);
    positions.writeInt16LE(mesh.positions[i * 3 + 2], i * 6 + 4);
    normals.writeInt16LE(mesh.normals[i * 3], i * 6);
    normals.writeInt16LE(mesh.normals[i * 3 + 1], i * 6 + 2);
    normals.writeInt16LE(mesh.normals[i * 3 + 2], i * 6 + 4);
    materials[i] = mesh.materials[i];
  }
  const indices = Buffer.alloc(indexCount * 4);
  for (let i = 0; i < indexCount; i++) indices.writeUInt32LE(mesh.indices[i], i * 4);

  return Buffer.concat([header, positions, normals, materials, indices]);
}

function compress(buffer) {
  const started = performance.now();
  const gzip = gzipSync(buffer, { level: 9 });
  const gzipMs = performance.now() - started;
  const brotliStarted = performance.now();
  const brotli = brotliCompressSync(buffer, {
    params: {
      [zlibConstants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY,
      [zlibConstants.BROTLI_PARAM_SIZE_HINT]: buffer.length,
    },
  });
  const brotliMs = performance.now() - brotliStarted;
  return { gzip, brotli, gzipMs, brotliMs };
}

/* -------------------------------------------------------------- основной прогон */

async function main() {
  const { archive, bytes: fileBytes } = openArchive(PMTILES_PATH);
  const header = await archive.getHeader();
  const buffer = readFileSync(PMTILES_PATH);
  const allTiles = listTiles(buffer, header);
  const z14 = allTiles.filter((tile) => tile.z === ZOOM);
  if (!z14.length) throw new Error(`в архиве нет тайлов z${ZOOM}`);

  console.log("=== buildings.pmtiles ===");
  console.log(`файл: ${PMTILES_PATH}`);
  console.log(`размер архива: ${fmtMB(fileBytes)} MB; тайлов всего: ${allTiles.length}; z14: ${z14.length}`);
  console.log(`bbox: ${header.minLon},${header.minLat} .. ${header.maxLon},${header.maxLat}; maxzoom ${header.maxZoom}; tileType ${header.tileType}`);
  console.log(`режим: ${SCORED ? "только дома с index (153 280)" : "все дома слоя buildings"}`);

  // проход 1: точные счётчики по всем z14
  const scanned = [];
  const uniqueIds = new Set();
  const rawUniqueIds = new Set();
  let totalInstances = 0;
  let totalFootprint = 0;
  let raws = 0;
  for (const tile of z14) {
    const raw = await archive.getZxy(ZOOM, tile.x, tile.y);
    const buildings = parseTile(raw.data, ZOOM, tile.x, tile.y);
    const rawLayer = new VectorTile(new PbfReader(raw.data)).layers.buildings;
    if (rawLayer) {
      for (let i = 0; i < rawLayer.length; i++) {
        const f = rawLayer.feature(i);
        if (f.type === 3) raws++;
        const id = Number(f.id);
        if (Number.isFinite(id) && id > 0) rawUniqueIds.add(id);
      }
    }
    for (const b of buildings) { uniqueIds.add(b.id); totalFootprint += b.area; }
    totalInstances += buildings.length;
    scanned.push({ ...tile, buildings: buildings.length, footprint: buildings.reduce((s, b) => s + b.area, 0) });
  }
  const nonEmpty = scanned.filter((t) => t.buildings > 0);

  console.log("\n--- объём данных (z14) ---");
  console.log(`тайлов z14 с геометрией: ${nonEmpty.length} из ${z14.length}`);
  console.log(`домов всего: уникальных ${uniqueIds.size}; экземпляров в тайлах ${totalInstances} (стыки +${round((totalInstances / uniqueIds.size - 1) * 100, 1)}%)`);
  console.log(`сырых polygon-фич z14: ${raws}; уникальных id: ${rawUniqueIds.size}`);
  console.log(`площадь застройки: ${round(totalFootprint / 1e6, 1)} км²`);

  // выборка: стратифицированно по плотности домов
  const sorted = [...nonEmpty].sort((a, b) => a.buildings - b.buildings || a.x - b.x || a.y - b.y);
  const sample = [];
  const used = new Set();
  for (let i = 0; i < SAMPLE_SIZE; i++) {
    const index = Math.round((i + 0.5) * (sorted.length / SAMPLE_SIZE));
    let pick = sorted[Math.min(sorted.length - 1, Math.max(0, index))];
    let guard = 0;
    while (used.has(pick) && guard++ < sorted.length) pick = sorted[(sorted.indexOf(pick) + 1) % sorted.length];
    used.add(pick);
    sample.push(pick);
  }
  sample.sort((a, b) => b.buildings - a.buildings);

  console.log(`\n--- выборка ${sample.length} тайлов z14 (по стратам плотности) ---`);

  const rows = [];
  for (const tile of sample) {
    const startedParse = performance.now();
    const raw = await archive.getZxy(ZOOM, tile.x, tile.y);
    const buildings = parseTile(raw.data, ZOOM, tile.x, tile.y);
    const parseMs = performance.now() - startedParse;

    // центр тайла в мировых метрах — локальное начало координат
    const origin = tilePointToMeters(ZOOM, tile.x, tile.y, TILE_EXTENT, TILE_EXTENT / 2, TILE_EXTENT / 2);
    const row = { key: `${ZOOM}/${tile.x}/${tile.y}`, buildings: buildings.length, parseMs, sourceBytes: tile.length, lod: {} };

    for (const lod of [0, 1, 2]) {
      const startedBuild = performance.now();
      const mesh = buildTileMesh(buildings, origin, lod);
      const buildMs = performance.now() - startedBuild;
      const payload = serialize(mesh, lod, origin);
      const { gzip, brotli, gzipMs, brotliMs } = compress(payload);
      row.lod[lod] = {
        vertices: mesh.vertices,
        triangles: mesh.triangles,
        rawBytes: payload.length,
        gzipBytes: gzip.length,
        brotliBytes: brotli.length,
        buildMs,
        gzipMs,
        brotliMs,
      };
    }
    row.phase1 = phase1BufferBytes(buildings);
    rows.push(row);
    const l0 = row.lod[0];
    console.log(
      `${row.key}  домов ${String(row.buildings).padStart(5)}  ` +
      `L0: v ${String(l0.vertices).padStart(6)} t ${String(l0.triangles).padStart(6)}  ` +
      `raw ${String(Math.round(l0.rawBytes / 1024)).padStart(5)} KB  gz ${String(Math.round(l0.gzipBytes / 1024)).padStart(5)} KB  br ${String(Math.round(l0.brotliBytes / 1024)).padStart(5)} KB  ` +
      `build ${round(l0.buildMs, 1)} ms  parse ${round(parseMs, 1)} ms`,
    );
  }

  const aggregate = (lod) => {
    const rowsLod = rows.map((row) => row.lod[lod]);
    return {
      vertices: rowsLod.reduce((s, r) => s + r.vertices, 0),
      triangles: rowsLod.reduce((s, r) => s + r.triangles, 0),
      rawBytes: rowsLod.reduce((s, r) => s + r.rawBytes, 0),
      gzipBytes: rowsLod.reduce((s, r) => s + r.gzipBytes, 0),
      brotliBytes: rowsLod.reduce((s, r) => s + r.brotliBytes, 0),
      rawPerTile: mean(rowsLod.map((r) => r.rawBytes)),
      gzipPerTile: mean(rowsLod.map((r) => r.gzipBytes)),
      brotliPerTile: mean(rowsLod.map((r) => r.brotliBytes)),
      rawP50: percentile(rowsLod.map((r) => r.rawBytes), 0.5),
      rawP95: percentile(rowsLod.map((r) => r.rawBytes), 0.95),
      gzipP50: percentile(rowsLod.map((r) => r.gzipBytes), 0.5),
      gzipP95: percentile(rowsLod.map((r) => r.gzipBytes), 0.95),
      brotliP50: percentile(rowsLod.map((r) => r.brotliBytes), 0.5),
      brotliP95: percentile(rowsLod.map((r) => r.brotliBytes), 0.95),
      buildP50: percentile(rowsLod.map((r) => r.buildMs), 0.5),
      buildP95: percentile(rowsLod.map((r) => r.buildMs), 0.95),
      gzipMsP50: percentile(rowsLod.map((r) => r.gzipMs), 0.5),
      brotliMsP50: percentile(rowsLod.map((r) => r.brotliMs), 0.5),
    };
  };
  const agg = { 0: aggregate(0), 1: aggregate(1), 2: aggregate(2) };
  const sampleBuildings = rows.reduce((s, r) => s + r.buildings, 0);
  const sampleSource = rows.reduce((s, r) => s + r.sourceBytes, 0);
  const samplePhase1 = rows.reduce((s, r) => s + r.phase1.bytes, 0);

  const perHouse = (bytes) => bytes / sampleBuildings;

  console.log("\n--- итоги выборки ---");
  console.log(`домов в выборке: ${sampleBuildings}; исходных PMTiles-байт: ${fmtBytes(sampleSource)} (${(sampleSource / sampleBuildings).toFixed(0)} B/дом)`);
  console.log(`буфер Фазы 1 (float32 + линии): ${fmtMB(samplePhase1)} MB = ${(perHouse(samplePhase1)).toFixed(0)} B/дом; вершин ${rows.reduce((s, r) => s + r.phase1.vertices, 0)}`);
  for (const lod of [0, 1, 2]) {
    const a = agg[lod];
    console.log(
      `LOD${lod}: ${(perHouse(a.rawBytes)).toFixed(0)} B/дом raw, ${(perHouse(a.gzipBytes)).toFixed(0)} B/дом gzip, ${(perHouse(a.brotliBytes)).toFixed(0)} B/дом brotli; ` +
      `тайл p50 ${fmtBytes(a.rawP50)} raw / ${fmtBytes(a.brotliP50)} br (p95 ${fmtBytes(a.rawP95)} / ${fmtBytes(a.brotliP95)}); v/треуг на дом ${(a.vertices / sampleBuildings).toFixed(1)}/${(a.triangles / sampleBuildings).toFixed(1)}; ` +
      `сборка p50 ${round(a.buildP50, 1)} p95 ${round(a.buildP95, 1)} мс; br(q${BROTLI_QUALITY}) p50 ${round(a.brotliMsP50, 0)} мс/тайл`,
    );
  }

  // экстраполяция: B/дом × экземпляры; и альтернативно B/тайл × тайлы
  const totals = {};
  for (const lod of [0, 1, 2]) {
    const a = agg[lod];
    totals[lod] = {
      rawByHouse: perHouse(a.rawBytes) * totalInstances,
      gzipByHouse: perHouse(a.gzipBytes) * totalInstances,
      brotliByHouse: perHouse(a.brotliBytes) * totalInstances,
      rawByTile: a.rawPerTile * z14.length,
      brotliByTile: a.brotliPerTile * z14.length,
    };
  }
  const sum = (levels, field) => levels.reduce((s, lod) => s + totals[lod][field], 0);
  void sum; // зарезервировано под ручные срезы вариантов

  console.log("\n--- экстраполяция по выборке (B/дом × экземпляры) ---");
  console.log(`домов-экземпляров: ${totalInstances}; тайлов z14: ${z14.length}`);
  console.log("выборка стратифицирована по тайлам, поэтому B/дом смещён: редкие сложные дома дают больше геометрии на дом, чем плотная застройка.");
  for (const [name, levels] of [["1 LOD (L0)", [0]], ["2 LOD (L0+L2)", [0, 2]], ["3 LOD (L0+L1+L2)", [0, 1, 2]]]) {
    console.log(
      `${name}: raw ${fmtMB(sum(levels, "rawByHouse"))} MB, gzip ${fmtMB(sum(levels, "gzipByHouse"))} MB, ` +
      `brotli ${fmtMB(sum(levels, "brotliByHouse"))} MB; по-тайлово raw ${fmtMB(sum(levels, "rawByTile"))} MB`,
    );
  }

  // точный проход по всем тайлам: объём raw без сжатия (сжатие — по коэффициенту выборки)
  let exact = null;
  if (EXACT) {
    console.log("\n--- точный проход: все тайлы, LOD0+LOD1+LOD2 (raw) ---");
    const started = performance.now();
    const levels = [0, 1, 2].map((lod) => ({ lod, raw: 0, vertices: 0, triangles: 0, tiles: 0 }));
    for (const tile of z14) {
      const data = await archive.getZxy(ZOOM, tile.x, tile.y);
      const buildings = parseTile(data.data, ZOOM, tile.x, tile.y);
      if (!buildings.length) continue;
      const origin = tilePointToMeters(ZOOM, tile.x, tile.y, TILE_EXTENT, TILE_EXTENT / 2, TILE_EXTENT / 2);
      for (const level of levels) {
        const mesh = buildTileMesh(buildings, origin, level.lod);
        level.raw += HEADER_BYTES + mesh.vertices * 13 + mesh.triangles * 12;
        level.vertices += mesh.vertices;
        level.triangles += mesh.triangles;
      }
      levels.forEach((level) => level.tiles++);
    }
    exact = { levels, seconds: round((performance.now() - started) / 1000, 1) };
    const gzipRatio = (lod) => agg[lod].gzipBytes / agg[lod].rawBytes;
    const brotliRatio = (lod) => agg[lod].brotliBytes / agg[lod].rawBytes;
    for (const level of levels) {
      const a = agg[level.lod];
      level.gzip = level.raw * (a.gzipBytes / a.rawBytes);
      level.brotli = level.raw * (a.brotliBytes / a.rawBytes);
      exact.levels[level.lod] = level;
      console.log(
        `LOD${level.lod}: тайлов ${level.tiles}; вершин ${level.vertices}; треугольников ${level.triangles}; ` +
        `raw ${fmtMB(level.raw)} MB; gzip×${round(gzipRatio(level.lod), 3)} ≈ ${fmtMB(level.gzip)} MB; ` +
        `brotli×${round(brotliRatio(level.lod), 3)} ≈ ${fmtMB(level.brotli)} MB`,
      );
    }
    console.log(`точный проход: ${exact.seconds} с`);
  }

  const sums = (levels) => ({
    raw: levels.reduce((s, lod) => s + (exact ? exact.levels[lod].raw : totals[lod].rawByHouse), 0),
    gzip: levels.reduce((s, lod) => s + (exact ? exact.levels[lod].gzip : totals[lod].gzipByHouse), 0),
    brotli: levels.reduce((s, lod) => s + (exact ? exact.levels[lod].brotli : totals[lod].brotliByHouse), 0),
  });
  const variants = {
    lod1: sums([0]),
    lod2: sums([0, 2]),
    lod2mid: sums([0, 1]),
    lod3: sums([0, 1, 2]),
  };
  console.log(`\n--- итог по Москве (${exact ? "точный raw + сжатие по выборке" : "экстраполяция"}) ---`);
  for (const [name, value] of [
    ["1 LOD (L0)", variants.lod1],
    ["2 LOD (L0+L2, ближний+дальний)", variants.lod2],
    ["2 LOD (L0+L1, ближний+средний)", variants.lod2mid],
    ["3 LOD (L0+L1+L2)", variants.lod3],
  ]) {
    console.log(`${name}: raw ${fmtMB(value.raw)} MB, gzip ${fmtMB(value.gzip)} MB, brotli ${fmtMB(value.brotli)} MB`);
  }

  if (JSON_OUT) {
    mkdirSync(dirname(JSON_OUT), { recursive: true });
    writeFileSync(JSON_OUT, JSON.stringify({
      archive: { path: PMTILES_PATH, fileBytes, header, tiles: allTiles.length, tilesZ14: z14.length },
      city: { uniqueBuildings: uniqueIds.size, instances: totalInstances, rawFeatures: raws, rawUniqueIds: rawUniqueIds.size, footprintKm2: round(totalFootprint / 1e6, 1) },
      sample: { size: sample.length, buildings: sampleBuildings, sourceBytes: sampleSource, phase1Bytes: samplePhase1, rows },
      aggregate: agg,
      totals,
      exact,
      variants,
    }, null, 1));
    console.log(`\nJSON: ${JSON_OUT}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
