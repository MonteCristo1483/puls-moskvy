// ── P3.3 · v2 · ЧЕРНИЛЬНЫЙ КОНТУР ДОМА ──────────────────────────────────────
//
// Два GL-слоя, только для v2 (`engine.ts` включает их по `skinV2.ink`; в стиле
// v1 их нет вовсе):
//
//   1. `buildings-contour` — базовый «чертёжный» контур с z12,5: заливка по
//      footprint с `fill-outline-color` #2E2E30 (1 px, без blur и градиента).
//      Он и держит первый экран `/v2/app` (z14,9), где раньше город читался
//      белыми пятнами.
//   2. `buildings-ink` — толще и чернее (#1A1917, 1,6 CSS px): крупный план,
//      где видно уже сам контур дома.
//
// P3.6d: два языка — чертёжный 2D-план (дальний план) и 3D-объём с чёрными
// кромками (крупный план) — соединяются ПЛАВНО по зуму, без скачка на z16:
//   · `buildings-contour` — `maxzoom: 16` (CONTOUR_MAX_ZOOM): ниже z16 даёт
//     тонкую сетку города, с z16 слой выключен стилем;
//   · `buildings-ink` — `minzoom: 14.5` и `line-opacity` интерполяцией
//     `["interpolate",["linear"],["zoom"], 14.5, 0, 16, 1]`: на z14,5 линии
//     нет вовсе, к z16 она проявляется в полную силу. Вместе с canvas-силуэтом
//     (`map/silhouette.ts`, там та же рампа альфы) это и есть плавный ввод.
//
// Числа, проверяются в `e2e/v2-ink.spec.ts`:
//   · цвет #1A1917 (чернила), ширина 1,6 CSS px (допуск 1,5–2), blur нет;
//   · minzoom 14,5; непрозрачность 0 на z14,5 → 1 на z16; в кадре z16,5 — ≤150,
//     выше z17 — ≤60;
//   · фильтр по высоте: в типичном московском дворе он отсекает сараи и
//     пристройки (низкие), оставляя дома, которые и читаются как город.
import type { LayerSpecification } from "maplibre-gl";

export const INK_LAYER_ID = "buildings-ink";
/** Чернила контура — значение из задания (не палитра темы). */
export const INK_COLOR = "#1A1917";
/** Ширина линии в CSS px: постоянно в допуске 1,5–2 на всех зумах. */
export const INK_WIDTH_PX = 1.6;
/** Ниже этого зума чернильной линии нет: подпись города держится сеткой. */
export const INK_MIN_ZOOM = 14.5;
/** С этого зума чернильная линия проявилась полностью (конец рампы). */
export const INK_FADE_FULL_ZOOM = 16;
/**
 * Порог высоты дома, м. Дома ниже (сараи, пристройки, павильоны) в чернилах
 * не участвуют: без порога кадр z16,5 даёт ~сотни контуров на двор.
 */
export const INK_MIN_HEIGHT_M = 12;

/** Базовый контур: заливка с контуром, виден уже на обзоре (z12,5+). */
export const CONTOUR_LAYER_ID = "buildings-contour";
/** Цвет базового контура — line чертежа v2 (`V2_MAP.line`). */
export const CONTOUR_COLOR = "#2E2E30";
/** С этого зума базовый контур есть; ниже (z12,4) — 0 контуров. */
export const CONTOUR_MIN_ZOOM = 12.5;
/** Выше этого зума базовый контур снят стилем: кромку крыши рисует силуэт. */
export const CONTOUR_MAX_ZOOM = 16;

/** Выражение фильтра: высота дома ≥ порога (нет height — считаем 9 м). */
export function inkFilter(): unknown {
  return [">=", ["coalesce", ["get", "height"], 9], INK_MIN_HEIGHT_M];
}

/**
 * Непрозрачность чернил на зуме — та же линейная рампа, что в стиле:
 * 0 на z14,5, 1 на z16. Чистая функция: ею же проверяется плавность в e2e.
 */
export function inkOpacityForZoom(zoom: number): number {
  const t = (zoom - INK_MIN_ZOOM) / (INK_FADE_FULL_ZOOM - INK_MIN_ZOOM);
  return Math.min(1, Math.max(0, t));
}

/** Выражение `line-opacity`: плавный ввод 2D→3D по зуму. */
export function inkOpacityExpression(): unknown {
  return [
    "interpolate",
    ["linear"],
    ["zoom"],
    INK_MIN_ZOOM,
    0,
    INK_FADE_FULL_ZOOM,
    1,
  ];
}

/**
 * Базовый контур: fill по footprint, который рисует ТОЛЬКО кайму
 * (`fill-outline-color`, 1 px). Заливка прозрачна по цвету (альфа 0), поэтому
 * дома не перекрашиваются: `fill-opacity` остаётся 1, а невидимым делает
 * именно цвет. Так MapLibre рисует контур в том же проходе, что и заливку.
 *
 * Слой лежит под объёмом и под `buildings-ink`: на обзоре (z12,5–16) даёт
 * чертёжную сетку города, на крупном плане его перекрывает чернильная линия.
 */
export function contourLayerSpec(): LayerSpecification {
  return {
    id: CONTOUR_LAYER_ID,
    type: "fill",
    source: "buildings",
    "source-layer": "buildings",
    minzoom: CONTOUR_MIN_ZOOM,
    // P3.6d: с z16 кромку крыши рисует canvas-силуэт; базовый контур гасим
    // стилем (maxzoom), чтобы на крупном плане не было двойной обводки.
    maxzoom: CONTOUR_MAX_ZOOM,
    paint: {
      // Альфа 0 = невидимая заливка; контур остаётся плотным.
      "fill-color": "rgba(0, 0, 0, 0)",
      "fill-outline-color": CONTOUR_COLOR,
      "fill-opacity": 1,
      "fill-antialias": true,
    },
  };
}

/**
 * Спецификация слоя. Никаких параметров темы: слой не перекрашивается, поэтому
 * `applyTheme` его не трогает (одна строка на весь движок).
 */
export function inkLayerSpec(): LayerSpecification {
  return {
    id: INK_LAYER_ID,
    type: "line",
    source: "buildings",
    "source-layer": "buildings",
    minzoom: INK_MIN_ZOOM,
    // butt/miter — углы чертёжные, без круглых концов и «мягких» стыков.
    layout: { "line-cap": "butt", "line-join": "miter" },
    paint: {
      "line-color": INK_COLOR,
      "line-width": INK_WIDTH_PX,
      // P3.6d: плавный ввод 2D→3D — на z14,5 линии нет, к z16 она плотная.
      "line-opacity": inkOpacityExpression() as never,
    },
    filter: inkFilter() as never,
  };
}
