/**
 * Слой работ (набор 2855) в 3D-сцене: точки, линии и полигоны в метрах сцены.
 *
 * Данные — общий стор `layers/works-store.ts` (один запрос на страницу).
 * Модуль не грузит файл при создании: `load()` зовёт сцена по первому
 * включению чипа `works`, поэтому старт сцены не ждёт 6,5 МБ GeoJSON.
 *
 * Проекция — только `metersAt` (projection.ts): те же метры, что у тайлов.
 * Рисуется тремя объектами: одна заливка полигонов (BufferGeometry), ОДНА
 * линия на все линейные объекты и контуры полигонов (LineSegments2, как у
 * деревьев/контуров тайлов) и один InstancedMesh дисков на все точки.
 * Итого +3 draw call'а и ~+80k треугольников на весь слой.
 *
 * Цвета — янтарные из палитры работ (`map/palette.ts`, светлая тема):
 * линия `#b45309` (контраст 4,44:1 на бумаге), заливка `#c2410c` 16 %,
 * точки `#b45309`. Ничего не подбираем на глаз и не накладываем фильтров.
 *
 * LOD — по ширине кадра `spanM` (метры, scene3d.snapshot):
 *   · spanM > 12 000 — работ не видно вовсе (город и дальше: 4109 объектов
 *     на кадре — шум, диск 10 м меньше 1 px);
 *   · 6 000 < spanM ≤ 12 000 — только линии и заливка, без дисков
 *     (диск 10 м на 6 000 м кадра — ~1,2 px);
 *   · spanM ≤ 6 000 — всё, диски ~9 px при heightM 800 (z13-подобный вид).
 */
import * as THREE from "three";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import type { Position } from "geojson";
import { WORKS_PAINT } from "../map/palette";
import { loadWorks, type WorksData } from "../layers/works-store";
import {
  worksPerfFinish,
  worksPerfMeasure,
  worksPerfSetMode,
} from "../layers/works-perf";
import { metersAt } from "./projection";
import { LEVELS } from "./terrain";

/** Ширина кадра, дальше которой слой работ скрыт, м. */
export const WORKS_HIDE_SPAN_M = 12000;
/** Ширина кадра, дальше которой остаются только линии, м. */
export const WORKS_LINES_SPAN_M = 6000;
/**
 * Радиус диска в метрах: диаметр 10 м — при кадре 800 м и 720 CSS px это
 * 9 px, при 1200 м — 6 px. Меньше 8 м на z13-подобном виде тонет.
 */
export const WORK_POINT_RADIUS_M = 5;
/** Сегментов в диске: 12 хватает на 9–20 px, 3528 дисков = 42 336 треугольников. */
const WORK_POINT_SEGMENTS = 12;
/** Толщина линии в CSS px — как у контуров сцены (читается на телефоне). */
const WORK_LINE_PX = 1.5;

/**
 * Высоты слоя над плитой: дороги — LEVELS.roadBody (-0,09), дома — y=0.
 * Работы лежат выше дорог и ниже домов, чтобы не спорить с обоими.
 */
const WORK_Y = {
  fill: LEVELS.roadBody + 0.02,
  line: LEVELS.roadBody + 0.03,
  point: LEVELS.roadBody + 0.04,
} as const;

const COLORS = WORKS_PAINT.light;

export type WorksLayerCounts = {
  /** Дисков точек (координат MultiPoint) в слое. */
  points: number;
  /** Линейных объектов (MultiLineString). */
  lines: number;
  /** Полигонов (Polygon + MultiPolygon). */
  polys: number;
};

export type WorksLayer = {
  /** Группа слоя: видимость ею управляет `setVisible`, геометрия не пересоздаётся. */
  group: THREE.Group;
  /** Резолвится после первой попытки загрузки (данные есть или их нет). */
  ready: Promise<void>;
  /** Состав построенного слоя (до `load()` — нули). */
  counts: WorksLayerCounts;
  /** Загрузить данные и построить геометрию. Повторный вызов — тот же промис. */
  load: () => Promise<void>;
  /** Видимость слоя по чипу `works`. Первое включение запускает загрузку. */
  setVisible: (visible: boolean) => void;
  /** LOD по ширине кадра сцены, м (`Scene3dStats.spanM`). */
  setLod: (spanM: number) => void;
  /** Разрешение канваса для LineMaterial (как у контуров тайлов). */
  setResolution: (width: number, height: number) => void;
  /** Сколько фич видно в сцене и сколько дисков точек — для `Scene3dStats`. */
  stats: () => { works: number; worksPoints: number };
  /** Освободить геометрию и материалы. Повторный вызов безопасен. */
  dispose: () => void;
};

type Pt = [number, number];

const projectPosition = (value: Position): Pt | null => {
  const lon = value[0];
  const lat = value[1];
  if (typeof lon !== "number" || typeof lat !== "number") return null;
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  return metersAt(lon, lat);
};

const projectRing = (ring: Position[]): Pt[] => {
  const out: Pt[] = [];
  for (const value of ring) {
    const point = projectPosition(value);
    if (point) out.push(point);
  }
  return out;
};

/**
 * Слой работ: группа + ленивая загрузка + LOD. Всё состояние внутри замыкания,
 * глобалов нет; создание дешёвое (геометрия строится только после `load()`).
 */
export function createWorksLayer(options: { width?: number; height?: number } = {}): WorksLayer {
  const group = new THREE.Group();
  group.name = "works";
  group.visible = false;

  const counts: WorksLayerCounts = { points: 0, lines: 0, polys: 0 };

  const fillMaterial = new THREE.MeshBasicMaterial({
    color: new THREE.Color(COLORS.fill),
    transparent: true,
    opacity: COLORS.fillOpacity,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const pointMaterial = new THREE.MeshBasicMaterial({
    color: new THREE.Color(COLORS.point),
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const lineMaterial = new LineMaterial({
    color: new THREE.Color(COLORS.line),
    linewidth: WORK_LINE_PX,
    worldUnits: false,
  });
  lineMaterial.resolution.set(options.width ?? 1, options.height ?? 1);

  let fillMesh: THREE.Mesh | null = null;
  let lineObject: LineSegments2 | null = null;
  let lineGeometry: LineSegmentsGeometry | null = null;
  let pointsMesh: THREE.InstancedMesh | null = null;
  let discGeometry: THREE.CircleGeometry | null = null;

  let enabled = false;
  let spanM = Infinity;
  let built = false;
  let disposed = false;
  let featureParts = 0;
  let discCount = 0;
  let loadPromise: Promise<void> | null = null;

  let resolveReady!: () => void;
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });

  const applyVisibility = (): void => {
    const inRange = built && enabled && !disposed && spanM <= WORKS_HIDE_SPAN_M;
    group.visible = inRange;
    if (pointsMesh) pointsMesh.visible = inRange && spanM <= WORKS_LINES_SPAN_M;
  };

  const build = (data: WorksData | null): void => {
    if (disposed) return;
    const linePositions: number[] = [];
    const fillPositions: number[] = [];
    const pointPositions: number[] = [];
    let lineFeatures = 0;
    let polyFeatures = 0;
    let pointFeatures = 0;

    const addSegment = (a: Pt, b: Pt): void => {
      linePositions.push(a[0], WORK_Y.line, a[1], b[0], WORK_Y.line, b[1]);
    };

    const addOutline = (points: Pt[], close: boolean): void => {
      for (let i = 0; i < points.length - 1; i++) addSegment(points[i], points[i + 1]);
      if (close && points.length > 2) {
        const first = points[0];
        const last = points[points.length - 1];
        // Кольца GeoJSON уже замкнуты (первая точка = последней) — не дублируем.
        if (first[0] !== last[0] || first[1] !== last[1]) addSegment(last, first);
      }
    };

    const addPolygon = (rings: Position[][]): void => {
      polyFeatures++;
      if (rings.length === 0) return;
      const projected = rings.map(projectRing);
      const contour = projected[0];
      if (contour.length < 3) return;
      // Контур — Vector2(x, z): триангуляция Earcut живёт в плоскости (x, z).
      const contourVec = contour.map(([x, z]) => new THREE.Vector2(x, z));
      const holesVec = projected
        .slice(1)
        .filter((ring) => ring.length >= 3)
        .map((ring) => ring.map(([x, z]) => new THREE.Vector2(x, z)));
      try {
        // Индексы граней — в объединённом списке контур + дыры (mutates arrays).
        const faces = THREE.ShapeUtils.triangulateShape(contourVec, holesVec);
        const vertices = holesVec.length ? [...contourVec, ...holesVec.flat()] : contourVec;
        for (const face of faces) {
          const a = vertices[face[0]];
          const b = vertices[face[1]];
          const c = vertices[face[2]];
          if (!a || !b || !c) continue;
          fillPositions.push(
            a.x, WORK_Y.fill, a.y,
            b.x, WORK_Y.fill, b.y,
            c.x, WORK_Y.fill, c.y,
          );
        }
      } catch {
        // Вырожденный/самопересекающийся полигон — без заливки, контур остаётся.
      }
      for (const ring of projected) addOutline(ring, true);
    };

    const features = data?.collection.features ?? [];
    for (const feature of features) {
      const geometry = feature.geometry;
      if (!geometry) continue;
      switch (geometry.type) {
        case "MultiPoint": {
          pointFeatures++;
          for (const value of geometry.coordinates) {
            const point = projectPosition(value);
            if (!point) continue;
            pointPositions.push(point[0], point[1]);
          }
          break;
        }
        case "MultiLineString": {
          lineFeatures++;
          for (const part of geometry.coordinates) addOutline(projectRing(part), false);
          break;
        }
        case "Polygon": {
          addPolygon(geometry.coordinates);
          break;
        }
        case "MultiPolygon": {
          for (const polygon of geometry.coordinates) addPolygon(polygon);
          break;
        }
        default:
          break;
      }
    }

    featureParts = features.length;
    counts.points = pointPositions.length / 2;
    counts.lines = lineFeatures;
    counts.polys = polyFeatures;
    discCount = counts.points;

    if (fillPositions.length > 0) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(fillPositions, 3));
      geometry.computeBoundingSphere();
      fillMesh = new THREE.Mesh(geometry, fillMaterial);
      fillMesh.name = "works-fill";
      fillMesh.renderOrder = 2;
      fillMesh.frustumCulled = false;
      group.add(fillMesh);
    }

    if (linePositions.length > 0) {
      lineGeometry = new LineSegmentsGeometry();
      lineGeometry.setPositions(linePositions);
      lineObject = new LineSegments2(lineGeometry, lineMaterial);
      lineObject.name = "works-line";
      lineObject.renderOrder = 3;
      lineObject.frustumCulled = false;
      group.add(lineObject);
    }

    if (pointPositions.length > 0) {
      discGeometry = new THREE.CircleGeometry(WORK_POINT_RADIUS_M, WORK_POINT_SEGMENTS);
      discGeometry.rotateX(-Math.PI / 2);
      pointsMesh = new THREE.InstancedMesh(discGeometry, pointMaterial, counts.points);
      const matrix = pointsMesh.instanceMatrix.array as Float32Array;
      for (let i = 0; i < counts.points; i++) {
        const offset = i * 16;
        matrix[offset] = 1;
        matrix[offset + 5] = 1;
        matrix[offset + 10] = 1;
        matrix[offset + 12] = pointPositions[i * 2];
        matrix[offset + 13] = WORK_Y.point;
        matrix[offset + 14] = pointPositions[i * 2 + 1];
        matrix[offset + 15] = 1;
      }
      pointsMesh.instanceMatrix.needsUpdate = true;
      pointsMesh.name = "works-point";
      pointsMesh.renderOrder = 3;
      pointsMesh.frustumCulled = false;
      group.add(pointsMesh);
    }

    built = true;
    applyVisibility();
  };

  const load = (): Promise<void> => {
    if (loadPromise) return loadPromise;
    if (disposed) {
      resolveReady();
      loadPromise = Promise.resolve();
      return loadPromise;
    }
    worksPerfSetMode("3d");
    loadPromise = loadWorks()
      .then((data) => {
        worksPerfMeasure("buildMs", () => build(data));
        worksPerfFinish({ features: data?.collection.features.length ?? 0 });
      })
      .catch(() => {
        // Нет файла/битый ответ — слоя нет, сцена не падает (карточка скажет сама).
      })
      .finally(() => {
        resolveReady();
      });
    return loadPromise;
  };

  return {
    group,
    ready,
    counts,
    load,
    setVisible: (visible) => {
      enabled = visible;
      if (visible && !built && !disposed) void load();
      applyVisibility();
    },
    setLod: (nextSpan) => {
      if (!Number.isFinite(nextSpan) || Math.abs(nextSpan - spanM) < 1) return;
      spanM = nextSpan;
      applyVisibility();
    },
    setResolution: (width, height) => {
      lineMaterial.resolution.set(width, height);
    },
    stats: () => ({
      works: group.visible ? featureParts : 0,
      worksPoints: pointsMesh?.visible ? discCount : 0,
    }),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      enabled = false;
      group.visible = false;
      if (fillMesh) {
        fillMesh.geometry.dispose();
        group.remove(fillMesh);
      }
      if (lineObject && lineGeometry) {
        lineGeometry.dispose();
        group.remove(lineObject);
      }
      if (pointsMesh && discGeometry) {
        discGeometry.dispose();
        group.remove(pointsMesh);
      }
      fillMaterial.dispose();
      pointMaterial.dispose();
      lineMaterial.dispose();
      fillMesh = null;
      lineObject = null;
      lineGeometry = null;
      pointsMesh = null;
      discGeometry = null;
      built = false;
      resolveReady();
    },
  };
}
