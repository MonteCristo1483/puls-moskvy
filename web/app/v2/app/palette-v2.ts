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
import { MAP_LIGHT, MAP_THEMES } from "../../map/palette";
import type { Palette } from "../../map/palette";
import type { Theme } from "../../theme";

/** Тона, вынесенные в константы: один источник для палитры и для подписей. */
const LAND = "#F2F1EC";
const WALL = "#E4E2DA";
const ROOF = "#EFECE3";
const ACID = "#BFE21A";
const INK = "#0B0B0C";
const LINE = "#2E2E30";

export const V2_PALETTE: Palette = {
  // Роли, которых нет в задании v2 (routeCore, iso, pill-классы, roadMark),
  // наследуются от светлой темы — тип сходится, новых значений не выдумываем.
  ...MAP_THEMES.light,
  // Ступени балла: плоская краска. Пять стен — один тон, пять крыш — один.
  // Цвет ступени остаётся в данных карточки/карточки дома, но не на карте.
  vlow: WALL,
  low: WALL,
  mid: WALL,
  high: WALL,
  vhigh: WALL,
  // Выбранный дом: кислота (REDESIGN-V2 §5: лайм — цель), не зелёный v1.
  selectedVlow: ACID,
  selectedLow: ACID,
  selectedMid: ACID,
  selectedHigh: ACID,
  selectedVhigh: ACID,
  roofVlow: ROOF,
  roofLow: ROOF,
  roofMid: ROOF,
  roofHigh: ROOF,
  roofVhigh: ROOF,
  roofDim: ROOF,
  otherOverview: WALL,
  other: WALL,
  roofOtherOverview: ROOF,
  roofOther: ROOF,
  selected: ACID,
  // Крыша выбранного: #D4EF4E (движок берёт это значение через
  // `selectedRoofColor`; иначе он осветлял бы кислоту на 5 %).
  selectedRoof: "#D4EF4E",
  // Тело выбранного дома в светлой теме движок красит ступенью (selectedV*).
  selectedBody: ACID,
  // dim/нежилые — тот же тон: плоская краска без «второй серой» шкалы.
  dim: WALL,
  // Ореол и контур выбранного — чернила на бумаге, не цвет дома.
  halo: INK,
  outlineCore: INK,
  // Стройки и опасность — только красный v2.
  redzone: "#E21E28",
  // Маршруты — синий чертежа, не бирюза v1.
  route: "#20568A",
  // Подписи парков: тёмная бирюза (контраст к бумаге > 10:1).
  poiGreen: "#194751",
  poiMetro: "#C81E5F",
  // Пины POI: проверены на белом круге (≥ 4,5:1, см. e2e/palette).
  poiPinGreen: "#194751",
  poiPinMetro: "#C81E5F",
  redIcon: "#E21E28",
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
 * Свет сцены для плоской модели: белый, интенсивность 0.
 *
 * Зачем: fill-extrusion в MapLibre тонирует стены светом (v1: #fff6ea, 0.5), и
 * одна и та же стена #E4E2DA получала разный тон по ориентации — пастельная
 * светотень v1 вместо плоской заливки. В v2 объём читается контуром и планом,
 * а не градиентом: при белом свете и нулевой интенсивности шейдер отдаёт
 * цвет палитры с постоянной поправкой (замер кадра: стена 232,230,222).
 */
export const V2_MAP_LIGHT: (typeof MAP_LIGHT)[Theme] = {
  anchor: "viewport",
  color: "#FFFFFF",
  intensity: 0,
  position: MAP_LIGHT.light.position,
};

/** Бумага/чернила v2 для плашек: `V2_MAP.paper` и `V2_MAP.ink`. */
export const V2_PAPER = "#F5F5F2";
