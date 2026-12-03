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

// ── P3.7 · ПРЕВЬЮ ВАРИАНТОВ ПАЛИТРЫ ─────────────────────────────────────────
//
// Временный слой для выбора владельцем, включается ТОЛЬКО query-параметром
// `?palette=mono|roles|clair|clair2`. Без параметра палитра прежняя, бит-в-бит
// (дефолт не меняется). Значения — из CANON.md §II.1/§II.2, не «на глаз».
//
//   · mono   — «маркировка»: нейтральная бумажная подложка, цвет остаётся
//     только на ролях-сигналах (метро — синий структуры, работы — маджента,
//     опасность — красный, выбор — кислота);
//   · roles  — «канонные роли»: вода — циан, зелень — мятно-серый, сигналы те
//     же, что в mono;
//   · clair  — clair-obscur, сильный контраст: тёмные массы домов (стена —
//     канонная линия `#2E2E30`) против бумажного поля, цвет — редкая вспышка;
//   · clair2 — clair-obscur, мягкий: те же тихие подложки, но стена `#D6D3CA`
//     и крыша `#E7E4DC` — дома читаются массой, не проваливаясь в чёрный.
export type V2PaletteVariant = "mono" | "roles" | "clair" | "clair2";

/** `?palette=`; пустое/чужое значение — `null` (текущий вид). */
export function readPaletteVariant(search: string): V2PaletteVariant | null {
  const raw = new URLSearchParams(search).get("palette");
  return raw === "mono" || raw === "roles" || raw === "clair" || raw === "clair2"
    ? raw
    : null;
}

/** Краски варианта: перекрывают только перечисленные роли. */
type V2VariantPaint = {
  wall: string;
  roof: string;
  land: string;
  landUse: string;
  park: string;
  wood: string;
  water: string;
  tree: string;
  treeDark: string;
  road: string;
  roadCasing: string;
  poiMetro: string;
  poiPinMetro: string;
  poiGreen: string;
  poiPinGreen: string;
  redzone: string;
  redIcon: string;
  selected: string;
};

/**
 * Подложка clair-obscur, общая у обоих клайров: поле спокойное, почти
 * монохромное; вода — серо-слэйт без голубизны, зелень — тихий мятно-серый;
 * цвет остаётся редкой вспышкой (метро/красное/выбор — канон). Различаются
 * только массы домов, поэтому тон стен/крыш задаётся в самих вариантах.
 */
const V2_CLAIR_GROUND: Omit<V2VariantPaint, "wall" | "roof"> = {
  land: "#F2F1EC",
  landUse: "#EAE7DF",
  park: "#C3CEC0",
  wood: "#AEBAA9",
  water: "#AEBABC",
  tree: "#C3CEC0",
  treeDark: "#9FAE9C",
  road: "#FFFFFF",
  roadCasing: "#8A8D88",
  poiMetro: "#1E63D6",
  poiPinMetro: "#1E63D6",
  poiGreen: "#0B0B0C",
  poiPinGreen: "#0B0B0C",
  redzone: "#E0222A",
  redIcon: "#E0222A",
  selected: ACID,
};

// Метро/работы/опасность/выбор — канон во всех вариантах (K-03). Пин зелени в
// `roles` и клайрах чернильный: парки уже цветные, второй цвет вне канона не
// вводим.
const V2_VARIANTS: Record<V2PaletteVariant, V2VariantPaint> = {
  mono: {
    wall: "#E8E6DF",
    roof: "#F1EFE9",
    land: "#F2F1EC",
    landUse: "#E4E2D9",
    park: "#E1E0D8",
    wood: "#D8D6CE",
    water: "#DCDAD3",
    tree: "#D3D1C9",
    treeDark: "#C9C7BF",
    road: "#FFFFFF",
    roadCasing: "#8A8D88",
    poiMetro: "#1E63D6",
    poiPinMetro: "#1E63D6",
    poiGreen: "#0B0B0C",
    poiPinGreen: "#0B0B0C",
    redzone: "#E0222A",
    redIcon: "#E0222A",
    selected: ACID,
  },
  roles: {
    wall: "#E8E6DF",
    roof: "#F1EFE9",
    land: "#F2F1EC",
    landUse: "#EDEBE4",
    park: "#AFC7BC",
    wood: "#9DB6AA",
    water: "#2BC0D8",
    tree: "#AFC7BC",
    treeDark: "#9DB6AA",
    road: "#FFFFFF",
    roadCasing: "#8A8D88",
    poiMetro: "#1E63D6",
    poiPinMetro: "#1E63D6",
    poiGreen: "#0B0B0C",
    poiPinGreen: "#0B0B0C",
    redzone: "#E0222A",
    redIcon: "#E0222A",
    selected: ACID,
  },
  clair: {
    ...V2_CLAIR_GROUND,
    // Стена — канонная линия II.2 `#2E2E30`, крыша на ступень светлее: массы
    // домов дают городу контраст, бумага остаётся полем.
    wall: "#2E2E30",
    roof: "#3B3C39",
  },
  clair2: {
    ...V2_CLAIR_GROUND,
    // Мягкий клайр: те же тихие подложки, но дома — тёплые серые массы.
    wall: "#D6D3CA",
    roof: "#E7E4DC",
  },
};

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
 *
 * `variant` — временное превью `?palette=mono|roles|clair|clair2` (см. V2_VARIANTS). При
 * `null` (дефолт) результат тот же, что и до появления варианта, бит-в-бит.
 */
export function v2Palette(
  tone: V2Tone = V2_DEFAULT_TONE,
  variant: V2PaletteVariant | null = null,
): Palette {
  const paint = variant === null ? null : V2_VARIANTS[variant];
  const { wall, roof } = V2_TONES[tone];
  const body = paint?.wall ?? wall;
  const top = paint?.roof ?? roof;
  const palette: Palette = {
    ...V2_PALETTE_BASE,
    vlow: body,
    low: body,
    mid: body,
    high: body,
    vhigh: body,
    roofVlow: top,
    roofLow: top,
    roofMid: top,
    roofHigh: top,
    roofVhigh: top,
    roofDim: top,
    otherOverview: body,
    other: body,
    roofOtherOverview: top,
    roofOther: top,
    // dim/нежилые — тот же тон: плоская краска без «второй серой» шкалы.
    dim: body,
  };
  if (paint === null) return palette;
  // Превью: подменяем только подложку и сигнальные роли, остальное — как есть.
  // Ключи V2_PALETTE_BASE уже на месте, поэтому порядок ключей не меняется.
  return {
    ...palette,
    land: paint.land,
    landUse: paint.landUse,
    park: paint.park,
    wood: paint.wood,
    water: paint.water,
    tree: paint.tree,
    treeDark: paint.treeDark,
    roadMinor: paint.road,
    roadMajor: paint.road,
    roadCasing: paint.roadCasing,
    roadMajorCasing: paint.roadCasing,
    poiMetro: paint.poiMetro,
    poiPinMetro: paint.poiPinMetro,
    poiGreen: paint.poiGreen,
    poiPinGreen: paint.poiPinGreen,
    redzone: paint.redzone,
    redIcon: paint.redIcon,
    selected: paint.selected,
    selectedBody: paint.selected,
    selectedRoof: paint.selected,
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
