// ── P3.2 · /v2/app · ПАЛИТРА КАРТЫ V2 ───────────────────────────────────────
//
// Язык v2 на настоящем движке v1: светлая чертёжная подложка, плоские заливки,
// контуры, объём с z12,5. Здесь только ЦВЕТА (движок берёт их через
// `MapEngineConfig.palette`), ни одного нового слоя.
//
// Источники значений — утверждённые, не «на глаз»:
//   · `web/app/v2/map/tokens.ts` (V2_MAP): land #F2F1EC, water #9FBCC8,
//     green #DCE3CE, building #E4E2DA, road #FFFFFF, roadCasing #8A8A85,
//     line #2E2E30, paper #F5F5F2, ink #0B0B0C, acid #BFE21A, danger #E21E28;
//   · `docs/3D-MODEL-SPEC.md`: лист #F3F1EC, контур #1A1917/#2E2E30;
//   · `docs/REDESIGN-V2.md` §5: лайм — цель, красный — опасность (стройки),
//     бирюза — вода. Поэтому выбранный дом — кислотный #BFE21A, не зелёный v1.
//
// Модель плоская: ступени индекса НЕ раскрашивают город (все пять стен и все
// пять крыш — один тон), нежилые/dim — тот же тон. Роль остаётся в палитре,
// чтобы тип `Palette` сходился с движком и v1 не пришлось трогать.
import { MAP_LIGHT, MAP_THEMES, WORKS_PAINT } from "../../map/palette";
import type { Palette } from "../../map/palette";
import type { Theme } from "../../theme";

/** Тона, вынесенные в константы: один источник для палитры и для подписей. */
const LAND = "#F2F1EC";
// CANON.md §II.1: кислота `#C9E52E` (13,8:1 с чёрным). Один акцент кадра (K-02).
const ACID = "#C9E52E";
const INK = "#0B0B0C";
const LINE = "#2E2E30";

// ── P3.6 · ТОН «СТЕНА / КРЫША» ──────────────────────────────────────────────
//
// Два варианта плоской краски объёма (никаких градиентов, blur и теней):
//   · hard — по умолчанию (решение владельца, P3.6): «плоская краска»
//     рендера — стена темнее, крыша светлее, разрыв в 30 уровней;
//   · soft — только по `?tone=soft`: разница читается, но остаётся бумажной
//     (на стартовом кадре контраст стена/крыша 1,10:1 — объём не читается).
// Роли wall* (vlow…vhigh, dim, other*) и roof* красятся из одного тона: модель
// остаётся плоской, ступени индекса город НЕ раскрашивают.
export type V2Tone = "soft" | "hard";

export const V2_TONES: Record<V2Tone, { wall: string; roof: string }> = {
  soft: { wall: "#E2E0D7", roof: "#F1EEE5" },
  hard: { wall: "#D8D6CC", roof: "#F6F3EA" },
};

export const V2_DEFAULT_TONE: V2Tone = "hard";

/**
 * Работы — янтарь, а не красный: красный занят красными зонами. Значение не
 * выдумано, а взято у слоя работ (`WORKS_PAINT.light.line`, `#b45309` —
 * 4,44:1 на бумаге), поэтому легенда и карта называют один и тот же цвет.
 */
export const V2_WORKS = WORKS_PAINT.light.line.toUpperCase();

/** Тон из `?tone=`; пустое/чужое значение — `hard` (утверждённый вариант). */
export function readFacadeTone(search: string): V2Tone {
  return new URLSearchParams(search).get("tone") === "soft" ? "soft" : "hard";
}

/** Базовая палитра без ролей тона: их подставляет `v2Palette(tone)`. */
const V2_PALETTE_BASE: Palette = {
  // Роли, которых нет в задании v2 (routeCore, iso, pill-классы, roadMark),
  // наследуются от светлой темы — тип сходится, новых значений не выдумываем.
  ...MAP_THEMES.light,
  // Ступени балла и тона стены/крыши подставляет `v2Palette(tone)`: здесь их
  // нет намеренно, чтобы значение тона жило в одном месте (V2_TONES).
  // Выбранный дом: кислота (REDESIGN-V2 §5: лайм — цель), не зелёный v1.
  selectedVlow: ACID,
  selectedLow: ACID,
  selectedMid: ACID,
  selectedHigh: ACID,
  selectedVhigh: ACID,
  selected: ACID,
  // Крыша выбранного — тот же акцент, что и тело (K-03: лайм = выбор, один
  // тон). Раньше здесь был #D4EF4E — второй оттенок кислоты, его убрали.
  selectedRoof: ACID,
  // Тело выбранного дома в светлой теме движок красит ступенью (selectedV*).
  selectedBody: ACID,
  // Ореол и контур выбранного — чернила на бумаге, не цвет дома.
  halo: INK,
  outlineCore: INK,
  // Стройки и опасность — красный канона (CANON §II.1 `#E0222A`, K-03).
  redzone: "#E0222A",
  // Маршруты — структура: синий канона `#1E63D6` (K-03), не бирюза v1.
  route: "#1E63D6",
  // Подписи парков: тёмная бирюза (контраст к бумаге > 10:1).
  poiGreen: "#194751",
  poiMetro: "#C81E5F",
  // Пины POI: проверены на белом круге (≥ 4,5:1, см. e2e/palette).
  poiPinGreen: "#194751",
  poiPinMetro: "#C81E5F",
  redIcon: "#E0222A",
  // ── Подложка ────────────────────────────────────────────────────────────
  land: LAND,
  // Landuse чуть темнее земли, без градиента: 0,75 непрозрачности поверх
  // земли даёт ~#EEEDE7 — в допуске ±6 к бумаге.
  landUse: "#EDECE6",
  park: "#DCE3CE",
  wood: "#CFD9C2",
  water: "#9FBCC8",
  // Контур воды — линия чертежа.
  waterLine: LINE,
  // Дороги: белое полотно в кайме #8A8A85. Магистрали НЕ темнее каймы —
  // иерархия держится шириной, а не тоном (плоская модель).
  roadMinor: "#FFFFFF",
  roadCasing: "#8A8A85",
  roadMajor: "#FFFFFF",
  roadMajorCasing: "#8A8A85",
  // Подписи: чернила на бумажном ореоле.
  label: INK,
  labelHalo: LAND,
  labelWater: INK,
  labelWaterHalo: LAND,
  // Кроны: светлая зелень в тон парку, без тёмно-зелёной «листвы» v1.
  tree: "#CFD9C2",
  treeDark: "#CFD9C2",
  // Контактные тени домов: в плоском языке их нет — слой окрашен в землю,
  // поэтому 6 % чёрного больше не пачкают бумагу.
  shadow: LAND,
};

/**
 * Палитра v2 выбранного тона. Все роли стены и крыши — один тон: модель
 * плоская, ступени индекса город не раскрашивают (это закреплено в e2e).
 */
export function v2Palette(tone: V2Tone = V2_DEFAULT_TONE): Palette {
  const { wall, roof } = V2_TONES[tone];
  return {
    ...V2_PALETTE_BASE,
    vlow: wall,
    low: wall,
    mid: wall,
    high: wall,
    vhigh: wall,
    roofVlow: roof,
    roofLow: roof,
    roofMid: roof,
    roofHigh: roof,
    roofVhigh: roof,
    roofDim: roof,
    otherOverview: wall,
    other: wall,
    roofOtherOverview: roof,
    roofOther: roof,
    // dim/нежилые — тот же тон: плоская краска без «второй серой» шкалы.
    dim: wall,
  };
}

/** Утверждённая палитра маршрута `/v2/app/` — тон `hard` по умолчанию. */
export const V2_PALETTE: Palette = v2Palette(V2_DEFAULT_TONE);

/**
 * Свет сцены для плоской модели: белый, интенсивность 0.
 *
 * Зачем: fill-extrusion в MapLibre тонирует стены светом (v1: #fff6ea, 0.5), и
 * одна и та же стена #E4E2DA получала разный тон по ориентации — пастельная
 * светотень v1 вместо плоской заливки. В v2 объём читается контуром и планом,
 * а не градиентом: при белом свете и нулевой интенсивности шейдер отдаёт
 * тон палитры без светотени (проверяется пикселями кадра в e2e v2-facade).
 */
export const V2_MAP_LIGHT: (typeof MAP_LIGHT)[Theme] = {
  anchor: "viewport",
  color: "#FFFFFF",
  intensity: 0,
  position: MAP_LIGHT.light.position,
};

/** Бумага/чернила v2 для плашек: `V2_MAP.paper` и `V2_MAP.ink`. */
// Бумага/поле — CANON.md §II.1 `#F2F1EC` (совпадает с землёй карты и с 3D).
export const V2_PAPER = "#F2F1EC";
