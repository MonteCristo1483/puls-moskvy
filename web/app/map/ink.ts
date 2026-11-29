// ── P3.3 · v2 · ЧЕРНИЛЬНЫЙ КОНТУР ДОМА ──────────────────────────────────────
//
// Два GL-слоя, только для v2 (`engine.ts` включает их по `skinV2.ink`; в стиле
// v1 их нет вовсе):
//
//   1. `buildings-contour` — базовый «чертёжный» контур с z12,5: заливка по
//      footprint с `fill-outline-color` #2E2E30 (1 px, без blur и градиента).
//      Он и держит первый экран `/v2/app` (z14,9), где раньше город читался
//      белыми пятнами.
//   2. `buildings-ink` — толще и чернее (#1A1917, 1,6 CSS px) с z16: крупный
//      план, где видно уже сам контур дома.
//
// P3.3b: с z16 работу контуров забирает canvas-силуэт (`map/silhouette.ts`) —
// он обводит кромку крыши, а не footprint. Двойного контура на крупном плане
// больше нет:
//   · `buildings-contour` — `maxzoom: 16`: ниже z16 работает как раньше,
//     с z16 слой выключен стилем (без мерцания и без JS-переключений);
//   · `buildings-ink` — остаётся в стиле (это контракт `v2-ink.spec.ts`,
//     который считает его фичи), но с `line-opacity: 0`: линия по footprint
//     на крупном плане не рисуется вовсе — её заменяет силуэт.
//
// Числа — из задания блока P3.3, проверяются в `e2e/v2-ink.spec.ts`:
//   · цвет #1A1917 (чернила), ширина 1,6 CSS px (допуск 1,5–2), blur нет;
//   · minzoom 16: ниже z16 — 0 контуров, в кадре z16,5 — ≤150, выше z17 — ≤60;
//   · фильтр по высоте: в типичном московском дворе он отсекает сараи и
//     пристройки (низкие), оставляя дома, которые и читаются как город.
import type { LayerSpecification } from "maplibre-gl";

export const INK_LAYER_ID = "buildings-ink";
/** Чернила контура — значение из задания (не палитра темы). */
export const INK_COLOR = "#1A1917";
/** Ширина линии в CSS px: постоянно в допуске 1,5–2 на всех зумах. */
export const INK_WIDTH_PX = 1.6;
/** Ниже этого зума контуров нет: подпись города держится массой, не сеткой. */
export const INK_MIN_ZOOM = 16;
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

/** Выражение фильтра: высота дома ≥ порога (нет height — считаем 9 м). */
export function inkFilter(): unknown {
  return [">=", ["coalesce", ["get", "height"], 9], INK_MIN_HEIGHT_M];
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
    // P3.3b: с z16 контур крыши рисует canvas-силуэт; здесь слой выключен
    // стилем (maxzoom), чтобы на крупном плане не было двойной обводки.
    maxzoom: INK_MIN_ZOOM,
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
      // P3.3b: footprint-линия на крупном плане больше не рисуется — её
      // место занял canvas-силуэт по кромке крыши. Слой остаётся в стиле
      // (контракт v2-ink.spec.ts), но невидим.
      "line-opacity": 0,
    },
    filter: inkFilter() as never,
  };
}
