// ── P3.3b · v2 · СИЛУЭТНЫЙ КОНТУР ДОМА ──────────────────────────────────────
//
// GL-слой `buildings-ink` (см. `ink.ts`) обводит footprint — на pitch 55° это
// читается как «план на земле»: линия лежит под объёмом, а не по кромке крыши.
// Здесь — второй контур, поверх объёма: 2D-проекция верхнего силуэта дома в
// отдельный `<canvas>` над картой. Только v2 (`skinV2.silhouette`) и только на
// время, пока камера в диапазоне. P3.6d: 2D→3D соединяются ПЛАВНО — силуэт
// рисуется уже с z14,5, а его альфа растёт линейно 0 → 1 к z16 (та же рампа,
// что у `line-opacity` чернил, см. `ink.ts`).
//
// Почему canvas, а не GL-слой: MapLibre не умеет 2D-линию по верхней кромке
// fill-extrusion без второго прохода по геометрии; canvas же стоит один
// `querySourceFeatures` + несколько тысяч `project` на кадр (замер: 84 дома,
// 51 кольцо в кадре — 0,77 мс на полную перерисовку при DPR 2).
//
// ПРОЕКЦИЯ. `map.project(lngLat)` возвращает точку на земле. Точка, поднятая
// на h метров, в перспективе MapLibre сдвигается по экрану вверх и (на краях
// кадра) вбок — это НЕ чистый сдвиг на константу: в кадре z16,5 pitch 55
// для h=30 м фактический сдвиг в центре 53,7 px, у нижней кромки 36–62 px,
// боковой снос до 14,6 px. Поэтому берём точную проекцию движка: у
// `map._camera.transform` есть `coordinatePoint(mercator, elevation, _pixelMatrix3D)` —
// та же матрица, которой MapLibre рисует fill-extrusion. Если внутренний API
// недоступен (другая сборка MapLibre), откатываемся на формулу
//     dy = h · pixelsPerMeter(zoom, lat) · sin(pitch)
// (pitch отсчитывается от вертикали: при 0° подъём не двигает план, при 90° —
// полный масштаб; cos(pitch) из задания дал бы 36 px вместо 53,7 px и «висящий»
// контур, поэтому здесь sin). Точность фолбэка — первые пиксели в центре и до
// ~15 px на краях; он только на случай, если внутренний API исчезнет.
//
// ГЕОМЕТРИЯ. Один контур на дом: у фичи собираются все ВНЕШНИЕ кольца
// (Polygon + части MultiPolygon), внутренние дворы/дырки не обводятся вовсе.
// Одно кольцо берём как есть (точная форма дома), несколько частей одной фичи
// сливаем выпуклой оболочкой — иначе комплекс читается как два силуэта.
// Дом, разрезанный стыком тайлов, по-прежнему может дать два силуэта — это
// допустимо (части приходят отдельными фичами). Вертикальных «рёбер» нет:
// на кадре они читались как «проволока» и давали линии у земли; рисуется
// только замкнутая кромка поднятого контура. Окклюзии нет (компромисс из
// спеки). Стиль — чернила #1A1917, 2 CSS px (×DPR), butt/miter, без blur.
//
// КАПЫ. z14,5–17 — ≤150 силуэтов, выше 17 — ≤60, ниже 14,5 — не рисуем вовсе
// (canvas очищается). Отбор — по высоте дома (высокие читаются силуэтом),
// затем по площади кольца. Обновление: `move` → перерисовка через rAF (не
// чаще кадра); данные `querySourceFeatures` — не чаще 120 мс и при смене
// «кэш-ключа» (зум-бакет + bbox), чтобы панорама не дёргала воркер.
// `prefers-reduced-motion` не читаем: это статичный контур, не анимация.
import type { Map as MapLibreMap, MapSourceDataEvent } from "maplibre-gl";

/** Маркер оверлея для e2e: `canvas[data-v2-silhouette]`. */
export const SILHOUETTE_ATTR = "data-v2-silhouette";
/** Чернила силуэта — тот же #1A1917, что у `buildings-ink` (ink.ts). */
export const SILHOUETTE_COLOR = "#1A1917";
/** Толщина — 2 CSS px; на DPR 2 = 4 device px (канвас масштабируется). */
export const SILHOUETTE_WIDTH_CSS_PX = 2;
/** Ниже z14,5 силуэта нет: дальний план — чертёжный 2D-язык (`ink.ts`). */
export const SILHOUETTE_MIN_ZOOM = 14.5;
/** С этого зума силуэт проявился полностью (конец рампы альфы). */
export const SILHOUETTE_FULL_ZOOM = 16;
/** Порог высоты — как у `buildings-ink`: сараи и пристройки не силуэт. */
export const SILHOUETTE_MIN_HEIGHT_M = 12;
/** z14,5–17: не больше 150 силуэтов в кадре. */
export const SILHOUETTE_CAP_Z16 = 150;
/** z > 17: не больше 60 силуэтов в кадре. */
export const SILHOUETTE_CAP_Z17 = 60;
/** Данные источника перезапрашиваем не чаще этого интервала (мс). */
export const SILHOUETTE_QUERY_INTERVAL_MS = 120;
/** Запас кадра для отсечения невидимых колец, CSS px. */
const VIEWPORT_MARGIN_PX = 24;

/** Кап по зуму: z14,5–17 — 150, выше 17 — 60. Ниже 14,5 не рисуем (0). */
export function silhouetteCapForZoom(zoom: number): number {
  if (zoom < SILHOUETTE_MIN_ZOOM) return 0;
  return zoom > 17 ? SILHOUETTE_CAP_Z17 : SILHOUETTE_CAP_Z16;
}

/**
 * Альфа силуэта на зуме — линейная рампа 0 на z14,5 → 1 на z16. Плавный ввод
 * 2D→3D: на дальнем плане силуэт не спорит с чертёжным планом, на z16 он
 * плотный. Чистая функция: ею же проверяется плавность в e2e.
 */
export function silhouetteAlphaForZoom(zoom: number): number {
  const t = (zoom - SILHOUETTE_MIN_ZOOM) / (SILHOUETTE_FULL_ZOOM - SILHOUETTE_MIN_ZOOM);
  return Math.min(1, Math.max(0, t));
}

/** Замер кадра для отчёта/e2e: что и как долго рисовали. */
export type SilhouetteFrameStats = {
  /** Зум кадра. */
  zoom: number;
  /** Сколько колец-кандидатов в кадре (до капа). */
  candidates: number;
  /** Сколько силуэтов реально нарисовано (после капа). */
  silhouettes: number;
  /** Альфа канвы кадра: 0 на z14,5 → 1 на z16 (плавный ввод 2D→3D). */
  alpha: number;
  /** Точная проекция движка (иначе фолбэк-формула). */
  exactProjection: boolean;
  /** Время перерисовки канвы, мс (без запроса источника). */
  drawMs: number;
  /** Время последнего querySourceFeatures, мс. */
  queryMs: number;
};

type ScreenPoint = { x: number; y: number };
type LngLat = [number, number];
type Ring = LngLat[];

type CachedRing = {
  ring: Ring;
  height: number;
  /** Площадь footprint в м² — второй ключ отбора после высоты. */
  area: number;
};

type PreparedRing = {
  base: ScreenPoint[];
  top: ScreenPoint[];
  height: number;
  area: number;
};

/** Внутренний 3D-проектор MapLibre (duck-typing: в публичных типах его нет). */
type Transform3D = {
  coordinatePoint?: (
    coord: { x: number; y: number },
    elevation?: number,
    matrix?: Float64Array,
  ) => { x: number; y: number };
  _pixelMatrix3D?: Float64Array;
  pixelsPerMeter?: number;
};

type CameraLike = {
  transform?: Transform3D;
  _requestedCameraState?: Transform3D;
};

type Projector = {
  exact: boolean;
  /** Проекция точки на высоте heightM метров в CSS-пиксели канвы. */
  project: (lng: number, lat: number, heightM: number) => ScreenPoint;
  /** Проекция на землю (для нижних концов рёбер). */
  projectGround: (lng: number, lat: number) => ScreenPoint;
};

/** Mercator x/y в долях мира — то, что ждёт `coordinatePoint`. */
function mercator(lng: number, lat: number): { x: number; y: number } {
  const sin = Math.sin((lat * Math.PI) / 180);
  return {
    x: (lng + 180) / 360,
    y: 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI),
  };
}

/**
 * Проектор текущего кадра. Точная ветка — матрица движка (та же, что у
 * fill-extrusion); фолбэк — вертикальный сдвиг `h·ppm·sin(pitch)` по формуле
 * из шапки, если внутренний API недоступен.
 */
function makeProjector(map: MapLibreMap): Projector {
  const camera = (map as unknown as { _camera?: CameraLike })._camera;
  const publicTransform = (map as unknown as { transform?: Transform3D }).transform;
  const transform =
    camera?.transform ??
    camera?._requestedCameraState ??
    publicTransform;

  if (
    transform &&
    typeof transform.coordinatePoint === "function" &&
    transform._pixelMatrix3D instanceof Float64Array
  ) {
    const matrix = transform._pixelMatrix3D;
    const coordinatePoint = transform.coordinatePoint.bind(transform);
    return {
      exact: true,
      project: (lng, lat, heightM) => {
        const p = coordinatePoint(mercator(lng, lat), heightM, matrix);
        return { x: p.x, y: p.y };
      },
      projectGround: (lng, lat) => {
        const p = map.project([lng, lat]);
        return { x: p.x, y: p.y };
      },
    };
  }

  // Фолбэк: pixelsPerMeter из движка, иначе — из масштаба Веб-Меркатора.
  const center = map.getCenter();
  const zoom = map.getZoom();
  const pitchRad = (map.getPitch() * Math.PI) / 180;
  const metersPerPixel =
    (156543.03392 * Math.cos((center.lat * Math.PI) / 180)) / 2 ** zoom;
  const ppm =
    typeof transform?.pixelsPerMeter === "number" && transform.pixelsPerMeter > 0
      ? transform.pixelsPerMeter
      : 1 / metersPerPixel;
  const lift = Math.sin(pitchRad);
  return {
    exact: false,
    project: (lng, lat, heightM) => {
      const p = map.project([lng, lat]);
      return { x: p.x, y: p.y - heightM * ppm * lift };
    },
    projectGround: (lng, lat) => {
      const p = map.project([lng, lat]);
      return { x: p.x, y: p.y };
    },
  };
}

/**
 * Andrew monotone chain: индексы вершин выпуклой оболочки. Нужна только
 * слияния частей одной фичи в один контур (дырки и так не берём).
 */
function convexHullIndices(points: ScreenPoint[]): number[] {
  const n = points.length;
  if (n <= 3) return points.map((_, i) => i);
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => {
    const pa = points[a];
    const pb = points[b];
    return pa.x === pb.x ? pa.y - pb.y : pa.x - pb.x;
  });
  const cross = (o: number, a: number, b: number) =>
    (points[a].x - points[o].x) * (points[b].y - points[o].y) -
    (points[a].y - points[o].y) * (points[b].x - points[o].x);
  const lower: number[] = [];
  for (const i of order) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2], lower[lower.length - 1], i) <= 0
    ) {
      lower.pop();
    }
    lower.push(i);
  }
  const upper: number[] = [];
  for (let k = order.length - 1; k >= 0; k--) {
    const i = order[k];
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2], upper[upper.length - 1], i) <= 0
    ) {
      upper.pop();
    }
    upper.push(i);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

/**
 * Один контур из нескольких внешних колец одной фичи: выпуклая оболочка в
 * локальных метрах. Дырки/дворы сюда не попадают — их просто нет во входе.
 */
function hullRing(rings: Ring[]): Ring {
  const [lon0, lat0] = rings[0][0];
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const ky = 110574;
  const points: ScreenPoint[] = [];
  for (const ring of rings) {
    for (const [lng, lat] of ring) {
      points.push({ x: (lng - lon0) * kx, y: (lat - lat0) * ky });
    }
  }
  const hull = convexHullIndices(points);
  return hull.map((index) => {
    const point = points[index];
    return [lon0 + point.x / kx, lat0 + point.y / ky] as LngLat;
  });
}

/** Площадь кольца в м² (для приоритета при капе) — локальная равнинная. */
function ringAreaM2(ring: Ring): number {
  if (ring.length < 3) return 0;
  const [lon0, lat0] = ring[0];
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const ky = 110574;
  let area2 = 0;
  for (let i = 0; i < ring.length; i++) {
    const [lng1, lat1] = ring[i];
    const [lng2, lat2] = ring[(i + 1) % ring.length];
    const x1 = (lng1 - lon0) * kx;
    const y1 = (lat1 - lat0) * ky;
    const x2 = (lng2 - lon0) * kx;
    const y2 = (lat2 - lat0) * ky;
    area2 += x1 * y2 - x2 * y1;
  }
  return Math.abs(area2) / 2;
}

/** Чистое кольцо: без замыкающей точки, без соседних дублей, ≤64 вершины. */
function cleanRing(ring: Ring): Ring | null {
  const pts: Ring = [];
  for (const pt of ring) {
    const lng = pt[0];
    const lat = pt[1];
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
    const prev = pts[pts.length - 1];
    if (!prev || Math.abs(prev[0] - lng) > 1e-9 || Math.abs(prev[1] - lat) > 1e-9) {
      pts.push([lng, lat]);
    }
  }
  if (pts.length > 1) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (Math.abs(first[0] - last[0]) < 1e-9 && Math.abs(first[1] - last[1]) < 1e-9) {
      pts.pop();
    }
  }
  if (pts.length < 3) return null;
  // Очень подробные контуры не нужны: силуэт читается по углам.
  if (pts.length > 64) {
    const step = pts.length / 64;
    const thinned: Ring = [];
    for (let i = 0; i < 64; i++) thinned.push(pts[Math.floor(i * step)]);
    return thinned;
  }
  return pts;
}

/** bbox кольца (lng/lat) — для отсечения по кадру на этапе запроса. */
function ringBounds(ring: Ring): [number, number, number, number] {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const [lng, lat] of ring) {
    if (lng < w) w = lng;
    if (lng > e) e = lng;
    if (lat < s) s = lat;
    if (lat > n) n = lat;
  }
  return [w, s, e, n];
}

/** Внешние кольца фичи источника (Polygon/MultiPolygon), без дырок. */
function outerRings(geometry: {
  type?: string;
  coordinates?: unknown;
} | null): Ring[] {
  if (!geometry) return [];
  if (geometry.type === "Polygon") {
    const coords = geometry.coordinates as Ring[] | undefined;
    return coords?.[0]?.length ? [coords[0]] : [];
  }
  if (geometry.type === "MultiPolygon") {
    const coords = geometry.coordinates as Ring[][] | undefined;
    return (coords ?? [])
      .map((poly) => poly?.[0])
      .filter((ring): ring is Ring => Boolean(ring && ring.length));
  }
  return [];
}

/**
 * Вешает canvas-оверлей силуэта на карту. Возвращает функцию снятия:
 * слушатели, rAF и сам canvas удаляются, `window.__silhouetteStats` — тоже.
 */
export function mountSilhouette(map: MapLibreMap): () => void {
  const win = window as unknown as {
    __silhouetteStats?: SilhouetteFrameStats;
  };
  const canvas = document.createElement("canvas");
  canvas.setAttribute(SILHOUETTE_ATTR, "1");
  canvas.setAttribute("aria-hidden", "true");
  canvas.setAttribute("role", "presentation");
  canvas.className = "v2-silhouette";
  // Выше GL-канвы, ниже контролов MapLibre (у них z-index 2); клики
  // проходят насквозь — оверлей не перехватывает жесты и наведение.
  canvas.style.cssText =
    "position:absolute;inset:0;pointer-events:none;z-index:1;" +
    "width:100%;height:100%;";
  const container = map.getContainer();
  container.appendChild(canvas);
  const ctx = canvas.getContext("2d");

  let dpr = 1;
  let cssWidth = 0;
  let cssHeight = 0;
  const resize = () => {
    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    dpr = window.devicePixelRatio || 1;
    if (width === cssWidth && height === cssHeight && canvas.width > 0) return;
    cssWidth = width;
    cssHeight = height;
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
  };

  let cache: CachedRing[] = [];
  let lastQueryKey = "";
  let lastQueryAt = 0;
  let lastQueryMs = 0;
  let frame: number | null = null;
  let disposed = false;
  let forceRefresh = false;
  let publishedCount = -1;
  let publishedCandidates = -1;

  const clearCache = () => {
    cache = [];
    lastQueryKey = "";
  };

  const refresh = (zoom: number, force: boolean) => {
    if (zoom < SILHOUETTE_MIN_ZOOM) {
      clearCache();
      return;
    }
    if (!map.isStyleLoaded()) return;
    const bounds = map.getBounds();
    // Кэш-ключ: зум-бакет 0,5 + bbox кадра с округлением ~20 м. Панорама
    // меняет bbox — запрос повторяется, но не чаще SILHOUETTE_QUERY_INTERVAL_MS.
    const key = [
      Math.round(zoom * 2) / 2,
      bounds.getWest().toFixed(4),
      bounds.getSouth().toFixed(4),
      bounds.getEast().toFixed(4),
      bounds.getNorth().toFixed(4),
    ].join("|");
    const now = performance.now();
    if (!force && now - lastQueryAt < SILHOUETTE_QUERY_INTERVAL_MS) return;
    // Камера не двигалась — кэш уже описывает этот кадр.
    if (!force && key === lastQueryKey) return;
    lastQueryKey = key;
    lastQueryAt = now;

    const started = performance.now();
    let features;
    try {
      features = map.querySourceFeatures("buildings", {
        sourceLayer: "buildings",
        // Тот же порог, что у buildings-ink: дома ниже 12 м — не силуэт.
        filter: [">=", ["coalesce", ["get", "height"], 9], SILHOUETTE_MIN_HEIGHT_M] as never,
      });
    } catch {
      lastQueryMs = performance.now() - started;
      clearCache();
      return;
    }

    // Кадр с запасом: в overzoom тайл z14 отдаёт дома и за пределами экрана.
    const padLng = (bounds.getEast() - bounds.getWest()) * 0.25 + 0.001;
    const padLat = (bounds.getNorth() - bounds.getSouth()) * 0.25 + 0.001;
    const west = bounds.getWest() - padLng;
    const east = bounds.getEast() + padLng;
    const south = bounds.getSouth() - padLat;
    const north = bounds.getNorth() + padLat;

    const seen = new Set<string>();
    const next: CachedRing[] = [];
    for (const feature of features) {
      const props = feature.properties as
        | { id?: number | string; height?: number | string }
        | undefined;
      const rawHeight = Number(props?.height);
      const height = Number.isFinite(rawHeight) ? Math.max(0, rawHeight) : 9;
      if (height < SILHOUETTE_MIN_HEIGHT_M) continue;
      const id = feature.id ?? props?.id ?? "?";
      // Один контур на фичу: внешние кольца без дворов; несколько частей
      // (MultiPolygon) сливаем оболочкой, одно кольцо оставляем точным.
      const parts: Ring[] = [];
      for (const raw of outerRings(feature.geometry)) {
        const ring = cleanRing(raw);
        if (ring) parts.push(ring);
      }
      if (!parts.length) continue;
      const ring = parts.length === 1 ? parts[0] : hullRing(parts);
      const [w, s, e, n] = ringBounds(ring);
      if (e < west || w > east || n < south || s > north) continue;
      // Один и тот же дом может прийти из соседних тайлов: ключ — id +
      // высота + начало контура (полные дубли отбрасываем, обрезки тайлов
      // остаются отдельными силуэтами — это допустимо).
      const first = ring[0];
      const dedupe = `${id}:${height}:${ring.length}:${first[0].toFixed(5)},${first[1].toFixed(5)}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      next.push({ ring, height, area: ringAreaM2(ring) });
      if (next.length >= 600) break;
    }
    cache = next;
    // Пустой кадр (тайлы ещё не пришли) — не «замораживаем» кэш: следующий
    // idle после загрузки тайлов должен запросить источник заново.
    if (!next.length) lastQueryKey = "";
    lastQueryMs = performance.now() - started;
  };

  const publish = (stats: SilhouetteFrameStats) => {
    win.__silhouetteStats = stats;
    const count = String(stats.silhouettes);
    if (publishedCount !== stats.silhouettes) {
      publishedCount = stats.silhouettes;
      canvas.dataset.silhouettes = count;
    }
    if (publishedCandidates !== stats.candidates) {
      publishedCandidates = stats.candidates;
      canvas.dataset.candidates = String(stats.candidates);
    }
    canvas.dataset.exact = stats.exactProjection ? "1" : "0";
    canvas.dataset.zoom = String(Math.round(stats.zoom * 100) / 100);
    // Плавность видна и в разметке: e2e читает альфу рампы прямо отсюда.
    canvas.dataset.alpha = String(Math.round(stats.alpha * 1000) / 1000);
  };

  const draw = () => {
    if (disposed || !ctx) return;
    const zoom = map.getZoom();
    const force = forceRefresh;
    forceRefresh = false;
    // Ниже z14,5 — не рисуем вовсе: канвас обязан быть пустым (0 пикселей).
    if (zoom < SILHOUETTE_MIN_ZOOM) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      publish({
        zoom,
        candidates: 0,
        silhouettes: 0,
        alpha: 0,
        exactProjection: true,
        drawMs: 0,
        queryMs: lastQueryMs,
      });
      return;
    }

    refresh(zoom, force);
    const projector = makeProjector(map);
    const cap = silhouetteCapForZoom(zoom);
    const started = performance.now();

    const prepared: PreparedRing[] = [];
    for (const cached of cache) {
      const base: ScreenPoint[] = [];
      const top: ScreenPoint[] = [];
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      let behind = false;
      for (const [lng, lat] of cached.ring) {
        // Точки за камерой MapLibre заносит за край экрана; такие кольца
        // не рисуем, иначе получаются линии через весь кадр.
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
          behind = true;
          break;
        }
        const p = projector.projectGround(lng, lat);
        base.push(p);
        const q = projector.project(lng, lat, cached.height);
        top.push(q);
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
        if (q.y < minY) minY = q.y;
      }
      if (behind) continue;
      if (
        maxX < -VIEWPORT_MARGIN_PX ||
        minX > cssWidth + VIEWPORT_MARGIN_PX ||
        maxY < -VIEWPORT_MARGIN_PX ||
        minY > cssHeight + VIEWPORT_MARGIN_PX
      ) {
        continue;
      }
      prepared.push({
        base,
        top,
        height: cached.height,
        area: cached.area,
      });
    }

    prepared.sort((a, b) => b.height - a.height || b.area - a.area);
    const drawn = prepared.slice(0, cap);

    // DPR: канвас в device-пикселях, рисуем в CSS-координатах.
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);
    ctx.strokeStyle = SILHOUETTE_COLOR;
    ctx.lineWidth = SILHOUETTE_WIDTH_CSS_PX;
    ctx.lineJoin = "miter";
    ctx.lineCap = "butt";
    // Плавный ввод: на z14,5 альфа 0, к z16 — 1. Один и тот же градиент у всех
    // силуэтов кадра — язык не «мигает» отдельными домами.
    const alpha = silhouetteAlphaForZoom(zoom);
    ctx.globalAlpha = alpha;

    for (const item of drawn) {
      const { top } = item;
      // Только кромка крыши — замкнутый контур поднятого кольца. Никаких
      // рёбер к земле и нижних линий: на кадре они читались «проволокой».
      ctx.beginPath();
      ctx.moveTo(top[0].x, top[0].y);
      for (let i = 1; i < top.length; i++) ctx.lineTo(top[i].x, top[i].y);
      ctx.closePath();
      ctx.stroke();
    }

    publish({
      zoom,
      candidates: prepared.length,
      silhouettes: drawn.length,
      alpha,
      exactProjection: projector.exact,
      drawMs: performance.now() - started,
      queryMs: lastQueryMs,
    });
  };

  const scheduleDraw = () => {
    if (disposed || frame !== null) return;
    frame = window.requestAnimationFrame(() => {
      frame = null;
      draw();
    });
  };

  /** Остановка камеры/загрузка: обновить данные источника обязательно. */
  const scheduleForceDraw = () => {
    if (disposed) return;
    forceRefresh = true;
    scheduleDraw();
  };

  const onResize = () => {
    resize();
    scheduleDraw();
  };

  /**
   * В overzoom тайл z14 отдаёт дома не сразу: первый `querySourceFeatures`
   * может увидеть половину квартала. Каждый догрузившийся тайл зданий —
   * повод перезапросить источник (после остановки камеры, не чаще кадра).
   */
  const onSourceData = (event: MapSourceDataEvent) => {
    if (disposed || event.sourceId !== "buildings") return;
    if (!event.tile && !event.isSourceLoaded) return;
    if (map.isMoving() || map.getZoom() < SILHOUETTE_MIN_ZOOM) return;
    scheduleForceDraw();
  };

  resize();
  map.on("move", scheduleDraw);
  map.on("moveend", scheduleForceDraw);
  map.on("zoomend", scheduleForceDraw);
  map.on("resize", onResize);
  map.on("load", scheduleForceDraw);
  map.on("sourcedata", onSourceData);
  map.on("idle", scheduleDraw);
  // Первый кадр: стиль может быть ещё не загружен — draw дождётся.
  scheduleDraw();

  return () => {
    disposed = true;
    if (frame !== null) {
      window.cancelAnimationFrame(frame);
      frame = null;
    }
    map.off("move", scheduleDraw);
    map.off("moveend", scheduleForceDraw);
    map.off("zoomend", scheduleForceDraw);
    map.off("resize", onResize);
    map.off("load", scheduleForceDraw);
    map.off("sourcedata", onSourceData);
    map.off("idle", scheduleDraw);
    canvas.remove();
    if (win.__silhouetteStats) delete win.__silhouetteStats;
  };
}
