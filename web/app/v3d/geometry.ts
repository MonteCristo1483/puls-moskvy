/**
 * Геометрия одного тайла: стены + плоские крыши в ОДНОМ BufferGeometry
 * (вершины с цветом), контур — один LineSegmentsGeometry.
 *
 * Порядок вершин важен для LOD:
 *   [0 .. wallVertices)  — стены (при heightMix→0 схлопываются в ноль);
 *   [wallVertices .. )   — крыши (плоские пятна footprint'а, основа 2D-плана).
 * Поэтому «дальний план» = drawRange по одним крышам, без отдельных мешей.
 *
 * У линий первыми идут рёбра пятна (footprint), за ними верхние рёбра и
 * вертикали: дальний план рисует только instanceCount первых.
 *
 * Рёбра, ушедшие в буфер тайла, пропускаем — их дорисует соседний тайл,
 * иначе внутри дома появляется фальшстена по линии разреза.
 */

import * as THREE from "three";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import type { Building, Poly, Ring } from "./tiles";

/** Шаг окон: один тайл текстуры = одно окно, метры. */
export const WINDOW_CELL_W = 2.8;
export const FLOOR_H = 3.0;

const COLORS = {
  wallCream: "#EDEAE4",
  wallGray: "#8A8A85",
  wallOrange: "#E2671B",
  wallRed: "#C0392B",
  wallBlue: "#2D5F8A",
  roofCream: "#F6F3EA",
  roofBlue: "#2D5F8A",
  roofSlate: "#6F7C88",
  roofRed: "#A5321F",
  roofBlueDeep: "#24466A",
} as const;

export type Style = { wall: THREE.Color; roof: THREE.Color };

/** Палитра Фазы 0: 12 кремовых, 4 серых, 2 оранжевых, красный, синий на 20. */
const SLOTS = [
  ...Array<string>(12).fill("cream"),
  ...Array<string>(4).fill("gray"),
  ...Array<string>(2).fill("orange"),
  "red",
  "blue",
];

/** mulberry-подобный целочисленный хеш: цвет стабилен по id дома и между тайлами. */
function hash32(value: number): number {
  let x = value | 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  return (x ^ (x >>> 16)) >>> 0;
}

const colorCache = new Map<number, Style>();

function styleFor(id: number): Style {
  const cached = colorCache.get(id);
  if (cached) return cached;
  const hash = hash32(id);
  const slot = SLOTS[hash % SLOTS.length];
  let wall: string = COLORS.wallCream;
  let roof: string = COLORS.roofCream;
  if (slot === "gray") {
    wall = COLORS.wallGray;
  } else if (slot === "orange") {
    wall = COLORS.wallOrange;
    roof = COLORS.roofBlue;
  } else if (slot === "red") {
    wall = COLORS.wallRed;
    roof = COLORS.roofRed;
  } else if (slot === "blue") {
    wall = COLORS.wallBlue;
    roof = COLORS.roofBlueDeep;
  } else if ((hash & 0xff) < 40) {
    roof = COLORS.roofSlate; // ~16 % кремовых с серо-синей крышей, как в r01
  }
  const style = { wall: new THREE.Color(wall), roof: new THREE.Color(roof) };
  colorCache.set(id, style);
  return style;
}

type Buffers = { pos: number[]; nor: number[]; col: number[]; uv: number[]; win: number[] };

const emptyBuffers = (): Buffers => ({ pos: [], nor: [], col: [], uv: [], win: [] });

/** Треугольник с явной нормалью: вершины доводим до «лицом к нормали». */
function pushTri(
  buf: Buffers,
  a: number[],
  b: number[],
  c: number[],
  ua: [number, number],
  ub: [number, number],
  uc: [number, number],
  n: [number, number, number],
  color: THREE.Color,
  window: number,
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
    buf.pos.push(verts[i][0], verts[i][1], verts[i][2]);
    buf.nor.push(n[0], n[1], n[2]);
    buf.col.push(color.r, color.g, color.b);
    buf.uv.push(uvs[i][0], uvs[i][1]);
    buf.win.push(window);
  }
}

export type TileGeometry = {
  fill: THREE.BufferGeometry;
  outline: LineSegmentsGeometry;
  /** Вершин в заливке всего. */
  fillVertices: number;
  /** Вершин стен (первые в буфере). */
  wallVertices: number;
  /** Сегментов контура всего. */
  segments: number;
  /** Сегментов контура пятна (первые в буфере). */
  footprintSegments: number;
  /** Занято буферами, байт. */
  bytes: number;
  /** Домов в тайле. */
  buildings: number;
  /** Многоугольники, где триангуляция крыши не дала ни одного треугольника. */
  noRoof: number;
};

/**
 * Инкрементальный сборщик: дома добавляются порциями, чтобы кадр не
 * проваливался на 40 мс при построении тайла на 500 домов.
 */
export class TileGeometryBuilder {
  private wall: Buffers = emptyBuffers();
  private roof: Buffers = emptyBuffers();
  private lineFoot: number[] = [];
  private lineTop: number[] = [];
  private lineVert: number[] = [];
  private footSegments = 0;
  private buildings = 0;
  private noRoof = 0;

  /** Сколько домов уже взято из тайла. */
  cursor = 0;
  /** Чистое время сборки, мс (без ожидания кадров). */
  durationMs = 0;

  /**
   * Своя краска дома (`?color=`): резолвер из `color-modes.ts`. `undefined` —
   * палитра Фазы 0 по хешу id, то есть утверждённый кадр по умолчанию.
   */
  private paint?: (building: Building) => Style;

  constructor(paint?: (building: Building) => Style) {
    this.paint = paint;
  }

  add(building: Building): void {
    const started = performance.now();
    const style = this.paint ? this.paint(building) : styleFor(building.id);
    const height = building.height;

    for (const poly of building.polys) {
      this.extrudeRing(poly.outer, 1, height, style.wall);
      for (const hole of poly.holes) this.extrudeRing(hole, -1, height, style.wall);
      this.roofPoly(poly, height, style.roof);

      // контур: пятно (низ) → верх → вертикали; три массива, порядок важен
      this.ringEdges(poly.outer, true);
      for (const hole of poly.holes) this.ringEdges(hole, true);
    }

    for (const poly of building.polys) {
      this.ringEdges(poly.outer, false, height);
      for (const hole of poly.holes) this.ringEdges(hole, false, height);
      this.ringVerticals(poly.outer, height);
      for (const hole of poly.holes) this.ringVerticals(hole, height);
    }

    this.buildings++;
    this.durationMs += performance.now() - started;
  }

  /** Стены кольца; sign=1 — наружу от центроида кольца, -1 — внутрь. */
  private extrudeRing(ring: Ring, sign: number, height: number, color: THREE.Color) {
    const pts = ring.pts;
    if (pts.length < 3) return;
    const [cx, cz] = ringCentroid(pts);
    const { wall } = this;
    for (let i = 0; i < pts.length; i++) {
      const j = (i + 1) % pts.length;
      if (ring.side[i] & ring.side[j]) continue; // ребро ушло в буфер тайла
      const [x0, z0] = pts[i];
      const [x1, z1] = pts[j];
      const dx = x1 - x0;
      const dz = z1 - z0;
      const len = Math.hypot(dx, dz);
      if (len < 1e-4) continue;
      let nx = dz / len;
      let nz = -dx / len;
      const mx = (x0 + x1) / 2;
      const mz = (z0 + z1) / 2;
      if (sign * (nx * (mx - cx) + nz * (mz - cz)) < 0) {
        nx = -nx;
        nz = -nz;
      }
      // UV в метрах, число окон/этажей — целое, чтобы окна не резались.
      const cols = Math.max(1, Math.round(len / WINDOW_CELL_W));
      const rows = Math.max(1, Math.round(height / FLOOR_H));
      const u1 = cols * WINDOW_CELL_W;
      const v1 = rows * FLOOR_H;
      const a = [x0, 0, z0];
      const b = [x1, 0, z1];
      const c = [x1, height, z1];
      const d = [x0, height, z0];
      pushTri(wall, a, b, c, [0, 0], [u1, 0], [u1, v1], [nx, 0, nz], color, 1);
      pushTri(wall, a, c, d, [0, 0], [u1, v1], [0, v1], [nx, 0, nz], color, 1);
    }
  }

  private roofPoly(poly: Poly, height: number, color: THREE.Color) {
    const contour = poly.outer.pts.map(([x, z]) => new THREE.Vector2(x, z));
    const holes = poly.holes.map((hole) => hole.pts.map(([x, z]) => new THREE.Vector2(x, z)));
    if (contour.length < 3) return;
    let faces: number[][];
    try {
      faces = THREE.ShapeUtils.triangulateShape(contour, holes);
    } catch {
      this.noRoof++;
      return;
    }
    if (faces.length === 0) this.noRoof++;
    const vertices = [...contour, ...holes.flat()];
    for (const face of faces) {
      if (face.length < 3) continue;
      const p0 = vertices[face[0]];
      const p1 = vertices[face[1]];
      const p2 = vertices[face[2]];
      pushTri(
        this.roof,
        [p0.x, height, p0.y],
        [p1.x, height, p1.y],
        [p2.x, height, p2.y],
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1, 0],
        color,
        0,
      );
    }
  }

  /** Рёбра кольца в массив контура; footprint — счётчик для дальнего LOD. */
  private ringEdges(ring: Ring, footprint: boolean, height = 0) {
    const pts = ring.pts;
    const target = footprint ? this.lineFoot : this.lineTop;
    const y = footprint ? 0 : height;
    for (let i = 0; i < pts.length; i++) {
      const j = (i + 1) % pts.length;
      if (ring.side[i] & ring.side[j]) continue;
      const [x0, z0] = pts[i];
      const [x1, z1] = pts[j];
      target.push(x0, y, z0, x1, y, z1);
      if (footprint) this.footSegments++;
    }
  }

  private ringVerticals(ring: Ring, height: number) {
    for (let i = 0; i < ring.pts.length; i++) {
      if (ring.side[i]) continue; // угол в буфере — вертикаль дорисует сосед
      const [x, z] = ring.pts[i];
      this.lineVert.push(x, 0, z, x, height, z);
    }
  }

  /** Высота вертикалей берётся из второй точки — её выставляет finish(). */
  finish(): TileGeometry {
    const wallVerts = this.wall.pos.length / 3;
    const roofVerts = this.roof.pos.length / 3;
    const total = wallVerts + roofVerts;

    const position = new Float32Array(total * 3);
    const normal = new Float32Array(total * 3);
    const color = new Float32Array(total * 3);
    const uv = new Float32Array(total * 2);
    const window = new Float32Array(total);

    append(position, this.wall.pos, 0);
    append(position, this.roof.pos, wallVerts * 3);
    append(normal, this.wall.nor, 0);
    append(normal, this.roof.nor, wallVerts * 3);
    append(color, this.wall.col, 0);
    append(color, this.roof.col, wallVerts * 3);
    append(uv, this.wall.uv, 0);
    append(uv, this.roof.uv, wallVerts * 2);
    append(window, this.wall.win, 0);
    append(window, this.roof.win, wallVerts);

    const fill = new THREE.BufferGeometry();
    fill.setAttribute("position", new THREE.BufferAttribute(position, 3));
    fill.setAttribute("normal", new THREE.BufferAttribute(normal, 3));
    fill.setAttribute("aColor", new THREE.BufferAttribute(color, 3));
    fill.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    fill.setAttribute("aWindow", new THREE.BufferAttribute(window, 1));
    fill.computeBoundingSphere();

    // Вертикали уже с высотой дома (add() знает её при сборке).
    const lines: number[] = [...this.lineFoot, ...this.lineTop, ...this.lineVert];
    const outline = new LineSegmentsGeometry();
    outline.setPositions(lines);
    outline.instanceCount = lines.length / 6;
    const footprintSegments = this.footSegments;
    const segments = lines.length / 6;

    let bytes = 0;
    for (const attribute of Object.values(fill.attributes)) {
      const a = attribute as THREE.BufferAttribute;
      bytes += a.array.byteLength;
    }
    bytes += segments * 6 * 4; // instanceStart/instanceEnd

    return {
      fill,
      outline,
      fillVertices: total,
      wallVertices: wallVerts,
      segments,
      footprintSegments,
      bytes,
      buildings: this.buildings,
      noRoof: this.noRoof,
    };
  }
}

function append(target: Float32Array, source: number[], offset: number) {
  target.set(source, offset);
}

export type SelectionGeometry = {
  /**
   * Сегменты контура выбранного дома, метры сцены: пятно (y=0), верх (y=height)
   * и вертикали по углам. Массив готов для `LineSegmentsGeometry.setPositions`.
   */
  line: number[];
  /** Треугольники крыши (пятно с дворами) на высоте дома; null — не собрались. */
  roof: THREE.BufferGeometry | null;
};

/**
 * Геометрия ОДНОГО дома для подсветки выбора: контур пятна/верха/вертикалей и
 * крыша. Строится из уже разобранных колец тайла — своей формы не выдумываем.
 *
 * Отличие от `TileGeometryBuilder`: здесь не нужны стены/окна/цвета и не
 * действует правило «ребро в буфере тайла пропускаем» — подсветка рисуется
 * поверх сцены одним цветом, и разрыв контура по шву тайла читался бы как
 * «дом разрезан». Поэтому рисуем все рёбра кольца, включая пограничные.
 */
export function buildSelectionGeometry(building: Building): SelectionGeometry {
  const line: number[] = [];
  const roofPositions: number[] = [];
  const height = building.height;

  for (const poly of building.polys) {
    for (const ring of [poly.outer, ...poly.holes]) {
      const pts = ring.pts;
      if (pts.length < 2) continue;
      for (let i = 0; i < pts.length; i++) {
        const [x0, z0] = pts[i];
        const [x1, z1] = pts[(i + 1) % pts.length];
        // Пятно по земле и то же кольцо по крыше.
        line.push(x0, 0, z0, x1, 0, z1);
        line.push(x0, height, z0, x1, height, z1);
      }
      // Вертикальные рёбра по углам — по ним видно, какой именно дом.
      for (const [x, z] of pts) line.push(x, 0, z, x, height, z);
    }

    const contour = poly.outer.pts.map(([x, z]) => new THREE.Vector2(x, z));
    if (contour.length < 3) continue;
    const holes = poly.holes.map((hole) =>
      hole.pts.map(([x, z]) => new THREE.Vector2(x, z)),
    );
    let faces: number[][] = [];
    try {
      faces = THREE.ShapeUtils.triangulateShape(contour, holes);
    } catch {
      faces = [];
    }
    const vertices = [...contour, ...holes.flat()];
    for (const face of faces) {
      if (face.length < 3) continue;
      for (const index of face) {
        const vertex = vertices[index];
        if (!vertex) continue;
        roofPositions.push(vertex.x, height, vertex.y);
      }
    }
  }

  let roof: THREE.BufferGeometry | null = null;
  if (roofPositions.length >= 9) {
    roof = new THREE.BufferGeometry();
    roof.setAttribute("position", new THREE.BufferAttribute(new Float32Array(roofPositions), 3));
    roof.computeBoundingSphere();
  }
  return { line, roof };
}

function ringCentroid(pts: [number, number][]): [number, number] {
  let x = 0;
  let z = 0;
  for (const [px, pz] of pts) {
    x += px;
    z += pz;
  }
  return [x / pts.length, z / pts.length];
}
