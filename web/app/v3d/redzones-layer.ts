/**
 * Красные зоны в 3D: source-layer `redzones` из `overlays.pmtiles`.
 *
 * Схема проверена по тайлам z13/z14 (scripts, временная папка):
 *   · свойства: `kind` (есть у всех) и `class` (только линии);
 *   · `kind`: road, railway — LineString (тип 2); construction, industrial —
 *     Polygon (тип 3). Других kind в архиве нет;
 *   · `class` у дорог — класс улицы, у ж/д — `rail`. На цвет не влияет:
 *     2D-фильтры (`map/engine.ts:634,686,730,767`) красят всё `palette.redzone`
 *     и различают только по `kind`.
 *
 * 2D-правила, которым следуем (файло-строки — `map/engine.ts`, `map/poi.ts`):
 *   · линии — red/railway, `line-width` 1 px, `line-blur` 0, opacity 1
 *     (v2 flat: engine.ts:2119-2126), minzoom 9 (poi.ts:114);
 *   · заливка — industrial/construction, `fill-opacity` 0.10 (z14) → 0.16
 *     (z17.5), minzoom 13 (engine.ts:709-722, poi.ts:116).
 *
 * Слой подключён к конвейеру basemap: те же z/x/y, вызов из `startBaseFetch`,
 * выгрузка из `removeTile` (scene3d.ts). Своей сетки и своего цикла нет.
 *
 * Бюджет: не более 760 линий (по длине) и 240 полигонов (по площади) на тайл,
 * отбор детерминированный — сортировка по метрике с сохранением исходного
 * порядка при равенстве. Геометрия ВСЕХ тайлов сливается в один меш заливки +
 * одну линию (LineSegments2), то есть +2 draw call'а на сцену независимо от
 * числа тайлов: на z13 в кадре 13 тайлов, и «2 на тайл» давали бы +26 к
 * бюджету calls. Пересборка — по флагу dirty в `update()` (один раз на кадр),
 * не в каждом кадре. При выгрузке тайла его данные удаляются и геометрия
 * пересобирается без него.
 *
 * LOD: слой живёт только на тайлах z13–z14 (`REDZONES_MIN_ZOOM = 13`) — там,
 * где 2D включает заливку и где плотность зон осмысленна. Порог по ширине
 * кадра не годится: при ракурсе 45° spanM ≈ 2,48·height, и z13 при height 3000
 * даёт spanM 7446 — любой единый порог либо режет z13, либо впускает тяжёлый
 * z12 (до 2824 линий в тайле). Число не привязано к порогам работ
 * (`WORKS_HIDE_SPAN_M = 12 000`): у зон своя плотность.
 */
import * as THREE from "three";
import { PMTiles } from "pmtiles";
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { DATA_BASE } from "../lib/data-base";
import { TILE_EXTENT, tilePointToMeters, type XY } from "./projection";
import { LEVELS } from "./terrain";
import { bboxOf, groupRings, isBufferCopy, ringArea2 } from "./basemap";

export const OVERLAYS_URL = `${DATA_BASE}overlays.pmtiles`;
/** Минимальный zoom тайлов: ниже z13 зоны не грузятся и скрыты. */
export const REDZONES_MIN_ZOOM = 13;
/** Кап линий на тайл (по длине): в плотном z13-тайле их до ~1400. */
export const REDZONES_MAX_LINES = 760;
/** Кап полигонов на тайл (по площади): в самом плотном z13-тайле 147. */
export const REDZONES_MAX_POLYS = 240;
/** Всего фич на тайл — для отчёта и бюджета. */
export const REDZONES_MAX_FEATURES = REDZONES_MAX_LINES + REDZONES_MAX_POLYS;
/** Заливка зон — как в 2D, с z13 (poi.ts: REDZONE_FILL_MIN_ZOOM). */
export const REDZONES_FILL_MIN_ZOOM = 13;

/** Канон `palette-v2.ts:75` (CANON §II.1 `#E0222A`, контраст 4,19:1). */
const REDZONE_COLOR = "#E0222A";
/** 2D красит 0.10 (z14) → 0.16 (z17.5); здесь — середина, чтобы не мылить карту. */
const FILL_OPACITY = 0.14;
/** 2D v2 flat: штрих 1 px, blur 0, opacity 1. */
const LINE_PX = 1;

/**
 * Высоты: над дорожным полотном (roadBody −0,09) и под работами (fill +0,02),
 * чтобы зоны не спорили ни с подложкой, ни с янтарным слоем.
 */
const Y_FILL = LEVELS.roadBody + 0.006;
const Y_LINE = LEVELS.roadBody + 0.012;

export function createOverlaysArchive(): PMTiles {
  return new PMTiles(OVERLAYS_URL);
}

/* --------------------------------------------------------------- разбор MVT */

type LineItem = { pts: XY[]; length: number };
type PolyItem = { outer: XY[]; holes: XY[][]; area: number };

type ParsedTile = {
  linePositions: number[];
  fillPositions: number[];
  /** Сколько фич попало в геометрию после капа. */
  features: number;
};

const EMPTY_TILE: ParsedTile = { linePositions: [], fillPositions: [], features: 0 };

const polylineLength = (pts: XY[]): number => {
  let sum = 0;
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - pts[i - 1][0];
    const dz = pts[i][1] - pts[i - 1][1];
    sum += Math.hypot(dx, dz);
  }
  return sum;
};

/** Совпавшие подряд точки (после округления) дают нулевой сегмент. */
const cleanLine = (pts: XY[]): XY[] => {
  const out: XY[] = [];
  for (const point of pts) {
    const last = out[out.length - 1];
    if (last && Math.abs(last[0] - point[0]) < 0.05 && Math.abs(last[1] - point[1]) < 0.05) continue;
    out.push(point);
  }
  return out;
};

const pushLine = (out: number[], pts: XY[]): void => {
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    out.push(a[0], Y_LINE, a[1], b[0], Y_LINE, b[1]);
  }
};

/** Кольцо GeoJSON/MVT приходит замкнутым? Замыкаем только если угла нет. */
const pushRing = (out: number[], ring: XY[]): void => {
  if (ring.length < 2) return;
  pushLine(out, ring);
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) pushLine(out, [last, first]);
};

/** Полигон: триангуляция оболочки с дырками + контур всех колец. */
const addPolygon = (fill: number[], line: number[], outer: XY[], holes: XY[][]): void => {
  pushRing(line, outer);
  for (const hole of holes) pushRing(line, hole);
  const contour = outer.map(([x, z]) => new THREE.Vector2(x, z));
  const holeVecs = holes.map((hole) => hole.map(([x, z]) => new THREE.Vector2(x, z)));
  try {
    const faces = THREE.ShapeUtils.triangulateShape(contour, holeVecs);
    const vertices = holeVecs.length ? [...contour, ...holeVecs.flat()] : contour;
    for (const face of faces) {
      const a = vertices[face[0]];
      const b = vertices[face[1]];
      const c = vertices[face[2]];
      if (!a || !b || !c) continue;
      fill.push(a.x, Y_FILL, a.y, b.x, Y_FILL, b.y, c.x, Y_FILL, c.y);
    }
  } catch {
    // Вырожденный/самопересекающийся полигон — без заливки, контур остаётся.
  }
};

/**
 * Разбор одного тайла redzones в метры сцены. Экспорт — для проверок
 * (stats/скрипты), сцена зовёт его через `request()`.
 */
export function parseRedzonesTile(data: ArrayBuffer, z: number, tx: number, ty: number): ParsedTile {
  const tile = new VectorTile(new PbfReader(data));
  const layer = tile.layers.redzones;
  if (!layer) return EMPTY_TILE;
  const extent = layer.extent || TILE_EXTENT;
  const lines: LineItem[] = [];
  const polys: PolyItem[] = [];

  for (let i = 0; i < layer.length; i++) {
    const feature = layer.feature(i);
    const kind = String(feature.properties?.kind ?? "");
    if (kind !== "road" && kind !== "railway" && kind !== "industrial" && kind !== "construction") continue;
    const geometry = feature.loadGeometry();
    if (geometry.length === 0) continue;

    if (kind === "road" || kind === "railway") {
      if (feature.type !== 2) continue;
      for (const raw of geometry) {
        if (raw.length < 2) continue;
        const box = bboxOf(raw.map((p) => [p.x, p.y] as XY));
        if (isBufferCopy(box, extent)) continue;
        const pts = cleanLine(raw.map((p) => tilePointToMeters(z, tx, ty, extent, p.x, p.y)));
        if (pts.length < 2) continue;
        lines.push({ pts, length: polylineLength(pts) });
      }
      continue;
    }

    if (feature.type !== 3 || z < REDZONES_FILL_MIN_ZOOM) continue;
    const rawRings = geometry
      .map((ring) => ring.map((p) => [p.x, p.y] as XY))
      .filter((ring) => ring.length >= 3);
    if (rawRings.length === 0) continue;
    if (isBufferCopy(bboxOf(rawRings.flat()), extent)) continue;
    for (const group of groupRings(rawRings)) {
      const outer = group.outer.map(([px, py]) => tilePointToMeters(z, tx, ty, extent, px, py));
      if (outer.length < 3) continue;
      const holes = group.holes
        .map((ring) => ring.map(([px, py]) => tilePointToMeters(z, tx, ty, extent, px, py)))
        .filter((ring) => ring.length >= 3);
      polys.push({ outer, holes, area: Math.abs(ringArea2(outer)) / 2 });
    }
  }

  // Детерминированный кап: крупное — важнее. Array.sort стабилен в ES2019,
  // поэтому равные метрики сохраняют исходный порядок тайла.
  lines.sort((a, b) => b.length - a.length);
  polys.sort((a, b) => b.area - a.area);
  const keptLines = lines.slice(0, REDZONES_MAX_LINES);
  const keptPolys = polys.slice(0, REDZONES_MAX_POLYS);

  const linePositions: number[] = [];
  const fillPositions: number[] = [];
  for (const line of keptLines) pushLine(linePositions, line.pts);
  for (const poly of keptPolys) addPolygon(fillPositions, linePositions, poly.outer, poly.holes);

  return {
    linePositions,
    fillPositions,
    features: keptLines.length + keptPolys.length,
  };
}

/* -------------------------------------------------------------------- слой */

export type RedzonesLayer = {
  /** Группа слоя: видимостью управляет `setVisible`, геометрия не пересоздаётся. */
  group: THREE.Group;
  /** Запросить тайл (идемпотентно). Зовётся из конвейера basemap. */
  request: (key: string, z: number, x: number, y: number) => void;
  /** Выгрузить тайл: его данные удаляются, общая геометрия пересоберётся. */
  drop: (key: string) => void;
  /** Нужен ли слой сейчас: чип включён, zoom в LOD и сцена жива. */
  wants: () => boolean;
  setVisible: (visible: boolean) => void;
  /** LOD по фактическому zoom тайлов сцены (`Scene3dStats.tileZoom`). */
  setTileZoom: (zoom: number) => void;
  /** Пересобрать общую геометрию, если набор тайлов изменился. Дёшев без изменений. */
  update: () => void;
  /** Разрешение канваса для LineMaterial (как у контуров тайлов). */
  setResolution: (width: number, height: number) => void;
  /** Сколько фич реально в сцене (для `Scene3dStats.redzones`). */
  stats: () => { redzones: number };
  dispose: () => void;
};

export function createRedzonesLayer(options: { width?: number; height?: number } = {}): RedzonesLayer {
  const group = new THREE.Group();
  group.name = "redzones";

  const fillMaterial = new THREE.MeshBasicMaterial({
    color: new THREE.Color(REDZONE_COLOR),
    transparent: true,
    opacity: FILL_OPACITY,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const lineMaterial = new LineMaterial({
    color: new THREE.Color(REDZONE_COLOR),
    linewidth: LINE_PX,
    worldUnits: false,
  });
  lineMaterial.resolution.set(options.width ?? 1, options.height ?? 1);

  const archive = createOverlaysArchive();
  /** Разобранные тайлы: вход общей геометрии. Геометрия — одна на сцену. */
  const tiles = new Map<string, ParsedTile>();
  /** Тайлы «в полёте»: key → поколение запроса (защита от гонки с drop). */
  const pending = new Map<string, number>();
  let seq = 0;

  let enabled = true;
  let inRange = false;
  let disposed = false;
  let tileZoom = 0;
  let dirty = false;

  let fillMesh: THREE.Mesh | null = null;
  let lineObject: LineSegments2 | null = null;
  let lineGeometry: LineSegmentsGeometry | null = null;

  const wants = (): boolean => enabled && inRange && !disposed;

  const applyVisibility = (): void => {
    group.visible = wants();
  };

  const drop = (key: string): void => {
    pending.delete(key);
    if (tiles.delete(key)) dirty = true;
  };

  /** Один меш + одна линия на все тайлы: +2 draw call'а независимо от их числа. */
  const rebuild = (): void => {
    dirty = false;
    if (fillMesh) {
      group.remove(fillMesh);
      fillMesh.geometry.dispose();
      fillMesh = null;
    }
    if (lineObject && lineGeometry) {
      group.remove(lineObject);
      lineGeometry.dispose();
      lineObject = null;
      lineGeometry = null;
    }
    if (disposed || tiles.size === 0) return;

    const fillPositions: number[] = [];
    const linePositions: number[] = [];
    // Цикл, а не push(...arr): у тайла бывает до сотен тысяч чисел, спред
    // упёрся бы в лимит аргументов V8 (RangeError) на плотном z13-тайле.
    for (const tile of tiles.values()) {
      for (const value of tile.fillPositions) fillPositions.push(value);
      for (const value of tile.linePositions) linePositions.push(value);
    }

    if (fillPositions.length > 0) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(fillPositions, 3));
      geometry.computeBoundingSphere();
      const mesh = new THREE.Mesh(geometry, fillMaterial);
      mesh.name = "redzones-fill";
      mesh.renderOrder = 2;
      mesh.frustumCulled = false;
      group.add(mesh);
      fillMesh = mesh;
    }

    if (linePositions.length > 0) {
      lineGeometry = new LineSegmentsGeometry();
      lineGeometry.setPositions(linePositions);
      lineObject = new LineSegments2(lineGeometry, lineMaterial);
      lineObject.name = "redzones-line";
      lineObject.renderOrder = 3;
      lineObject.frustumCulled = false;
      group.add(lineObject);
    }
  };

  const request = (key: string, z: number, x: number, y: number): void => {
    if (!wants() || tiles.has(key) || pending.has(key)) return;
    const generation = ++seq;
    pending.set(key, generation);
    archive
      .getZxy(z, x, y)
      .then((raw) => {
        if (pending.get(key) !== generation) return; // тайл выгрузили/перезапросили
        pending.delete(key);
        if (!raw || !wants()) return;
        let built = EMPTY_TILE;
        try {
          built = parseRedzonesTile(raw.data, z, x, y);
        } catch (error) {
          console.warn("[city] redzones-тайл не разобран", key, error);
          return;
        }
        if (built.features > 0) {
          tiles.set(key, built);
          dirty = true;
        }
      })
      .catch((error) => {
        if (pending.get(key) === generation) pending.delete(key);
        if (!disposed) console.warn("[city] redzones-тайл не загружен", key, error);
      });
  };

  return {
    group,
    request,
    drop,
    wants,
    setVisible: (visible) => {
      enabled = visible;
      applyVisibility();
    },
    setTileZoom: (zoom) => {
      if (zoom === tileZoom) return;
      tileZoom = zoom;
      inRange = tileZoom >= REDZONES_MIN_ZOOM;
      applyVisibility();
    },
    update: () => {
      if (dirty) rebuild();
    },
    setResolution: (width, height) => {
      lineMaterial.resolution.set(width, height);
    },
    stats: () => {
      if (!group.visible) return { redzones: 0 };
      let count = 0;
      for (const tile of tiles.values()) count += tile.features;
      return { redzones: count };
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      enabled = false;
      if (fillMesh) {
        group.remove(fillMesh);
        fillMesh.geometry.dispose();
      }
      if (lineObject && lineGeometry) {
        group.remove(lineObject);
        lineGeometry.dispose();
      }
      fillMesh = null;
      lineObject = null;
      lineGeometry = null;
      tiles.clear();
      pending.clear();
      fillMaterial.dispose();
      lineMaterial.dispose();
      group.visible = false;
      group.removeFromParent();
    },
  };
}
