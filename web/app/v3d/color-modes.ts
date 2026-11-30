/**
 * Цвет домов в 3D-сцене: `?color=a|b|c` (первая итерация) и `?color=d|e|f`
 * (вторая итерация: краска как материал, а не как градиент).
 *
 * Источник чисел — `docs/3D-COLOR-SELECTION.md` §1 (A/B/C — анти-референс
 * владельца: «однотонные дома очень скучно»), `docs/3D-COLOR-SYSTEM-2.md`
 * (разбор 15 референсов, таблица приёмов и палитры D/E/F).
 *
 * Правила второй итерации (общие для D/E/F):
 *  - ≤4 краски заливки + бумага + ink: каждая краска — отдельное значение
 *    данных, а не ступень яркости одного тона;
 *  - краска лежит на КРЫШЕ (D/E) или на СТЕНЕ (F), а вторая поверхность —
 *    бумага: у дома видно два материала, как на референсах (белые стены,
 *    цветные крыши), и объём не пропадает;
 *  - дом без данных остаётся в палитре, но отдельной строкой легенды
 *    («глина = балла нет»), а не белой дырой;
 *  - пороги АБСОЛЮТНЫЕ: квинтили пересчитались бы при обновлении данных и
 *    сломали легенду.
 *
 * Почему отдельным модулем: у `geometry.ts`/`tiles.ts` свой поток правок,
 * а здесь только таблицы и чистые функции. Сцена подключает `paintForColorMode`
 * резолвером в сборщик геометрии — сам шейдер не трогаем (кроме ночного
 * множителя `uNightMix` в materials.ts).
 *
 * Ночь: A/B/C гасит свет часа, как раньше. D/E/F поднимают крышу множителем
 * `uNightPaint` (0,9 в линейном пространстве): лист остаётся светлым (как в
 * r06 — темнеет плита, не лист), стены уходят в темноту, окна светятся.
 * Числа ночи: контраст 4,87–13,95:1 к листу, ΔL* соседних 8,7–13,2.
 */

import * as THREE from "three";
import type { Building } from "./tiles";

export type ColorMode = "a" | "b" | "c" | "d" | "e" | "f";

/** Бумага кадра (лист) — токен §1/§3. */
export const COLOR_PAPER = "#F3F1EC";
/** Чернила: кромка, крыша-плита знаковых, плашки ярлыков. */
export const COLOR_INK = "#0B0B0C";

export type PaletteStep = {
  /** Нижняя граница ступени по баллу (только A/B/C). */
  min: number;
  /** Идентификатор класса для легенды и замеров. */
  key: string;
  /** Легенда словами пользователя. */
  label: string;
  /** День. */
  day: string;
  /** Ночь: что выйдет на пикселе при `uNightPaint` = 0,9 (справочно). */
  night: string;
};

/**
 * Где лежит краска: `volume` — стена и крыша одним тоном (A/B/C),
 * `roof` — крыша красится, стены бумага (D/E), `wall` — наоборот (F).
 */
export type PaintSurface = "volume" | "roof" | "wall";

export type Palette = {
  mode: ColorMode;
  title: string;
  /** Что кодирует цвет — одной строкой для отчёта и галереи. */
  summary: string;
  /** Строка легенды словами пользователя (порядок = порядок ступеней). */
  legend: string;
  surface: PaintSurface;
  /** Ступени; `min` по возрастанию (A/B/C) или порядок легенды (D/E/F). */
  steps: PaletteStep[];
  /** Середина — бумага (только C): дома вне крайних ступеней не красим. */
  paperMiddle?: boolean;
  /** Ночной подъём крыши множителем (только D/E/F). */
  nightLift?: boolean;
  /** Класс дома для D/E/F; null — вне палитры (бумага). */
  classify?: (building: Building) => number | null;
};

/**
 * A «Плотная краска»: 5 ступеней одного тона (hue 265°), пороги 4,0 / 5,0 /
 * 6,0 / 7,0 при медиане балла 5,5 — медиана попадает в середину шкалы.
 * Оставлено как анти-референс: владелец отклонил A/B/C словами «однотонные
 * дома очень скучно выглядят».
 */
const PALETTE_A: Palette = {
  mode: "a",
  title: "A · плотная краска, 5 ступеней",
  summary: "балл, одна шкала из 5 ступеней одного тона",
  legend: "чем темнее — тем выше балл",
  surface: "volume",
  steps: [
    { min: -Infinity, key: "s1", label: "балл < 4,0", day: "#7a8ba7", night: "#626f85" },
    { min: 4, key: "s2", label: "4,0–4,9", day: "#617799", night: "#4d5e78" },
    { min: 5, key: "s3", label: "5,0–5,9", day: "#47638b", night: "#384e6c" },
    { min: 6, key: "s4", label: "6,0–6,9", day: "#29517c", night: "#213e5f" },
    { min: 7, key: "s5", label: "≥ 7,0", day: "#003f6e", night: "#002f53" },
  ],
};

/** B «Три марки»: те же дома, 3 порога по смыслу — 4,5 / 6,5. */
const PALETTE_B: Palette = {
  mode: "b",
  title: "B · три марки, 3 ступени",
  summary: "балл, 3 ступени одного тона",
  legend: "ниже 4,5 / 4,5–6,4 / 6,5 и выше",
  surface: "volume",
  steps: [
    { min: -Infinity, key: "s1", label: "< 4,5", day: "#7a8ba7", night: "#626f85" },
    { min: 4.5, key: "s2", label: "4,5–6,4", day: "#47638b", night: "#384e6c" },
    { min: 6.5, key: "s3", label: "≥ 6,5", day: "#003f6e", night: "#002f53" },
  ],
};

/** C «Только края»: красим хвосты <4,0 и ≥7,0; середина 4,0–6,9 — бумага. */
const PALETTE_C: Palette = {
  mode: "c",
  title: "C · только края, 2 ступени",
  summary: "балл, только хвосты",
  legend: "ниже 4,0 и 7,0 и выше; середина — бумага",
  surface: "volume",
  paperMiddle: true,
  steps: [
    { min: -Infinity, key: "s1", label: "< 4,0", day: "#7a8ba7", night: "#626f85" },
    { min: 7, key: "s2", label: "≥ 7,0", day: "#003f6e", night: "#002f53" },
  ],
};

/**
 * Общие краски второй итерации — из таблицы SPEC-TABLE референсов, но
 * пересчитаны под шейдер: крыша светлеет на ×1,215, поэтому «на пикселе»
 * получается L* 50,4 / 41,1 / 31,4 / 16,5 и контраст 3,91 / 5,49 / 7,86 /
 * 12,90 к листу. ΔL* соседних 9,4 / 9,7 / 14,9 — при норме ≥7.
 */
const CLAY = { day: "#726d68", night: "#6d6863" };
const RED = { day: "#a62829", night: "#9e2627" };
const STEEL = { day: "#2b4560", night: "#29415b" };
const DEEP = { day: "#182634", night: "#162431" };

/** Балл: < 5,0 — красный, 5,0–6,4 — сталь, ≥ 6,5 — глубина; нет балла — глина. */
const scoreStep = (building: Building): number | null => {
  const value = building.index;
  if (value === null || !Number.isFinite(value)) return 0;
  if (value < 5) return 1;
  if (value < 6.5) return 2;
  return 3;
};

/**
 * Этажность: 1–2 эт. (≤ 6,5 м) — глина, 3–5 (до 16,5) — сталь, 6–9 (до 28,5) —
 * глубина, 10 и выше — красный. Полосы по ЭТАЖАМ, а не по «красивым» метрам:
 * человек считает этажи, а не метры (шаг этажа 3 м — из вьюхи и тайлов).
 */
const floorStep = (building: Building): number | null => {
  const height = building.height;
  if (!Number.isFinite(height) || height <= 0) return 0;
  if (height <= 6.5) return 0;
  if (height <= 16.5) return 1;
  if (height <= 28.5) return 2;
  return 3;
};

/**
 * Год постройки: до 1917 — красный (историческое), 1918–1991 — сталь
 * (советское), 1992 и новее — глубина. Года нет — глина: 67 % домов архива
 * его не несут, и это честная строка легенды, а не «плохой дом».
 */
const yearStep = (building: Building): number | null => {
  const year = building.year;
  if (year === null || !Number.isFinite(year)) return 0;
  if (year < 1917) return 1;
  if (year < 1992) return 2;
  return 3;
};

/**
 * D «Светофор балла»: краска на крыше, стены — бумага. Отвечает на вопрос
 * «где жить хорошо», а не «насколько дом тёмный».
 */
const PALETTE_D: Palette = {
  mode: "d",
  title: "D · светофор балла (крыша)",
  summary: "цвет крыши = балл района: 3 класса + «нет балла»",
  legend:
    "глина — балла нет · красный — ниже 5,0 · сталь — 5,0–6,4 · глубина — 6,5 и выше",
  surface: "roof",
  nightLift: true,
  classify: scoreStep,
  steps: [
    { min: 0, key: "nodata", label: "балла нет", ...CLAY },
    { min: 1, key: "low", label: "ниже 5,0", ...RED },
    { min: 2, key: "mid", label: "5,0–6,4", ...STEEL },
    { min: 3, key: "high", label: "6,5 и выше", ...DEEP },
  ],
};

/**
 * E «Этажность»: краска на крыше по числу этажей. Отвечает на вопрос «что это
 * за город по масштабу» — читается как макет, а не как рейтинг.
 */
const PALETTE_E: Palette = {
  mode: "e",
  title: "E · этажность (крыша)",
  summary: "цвет крыши = этажность: 4 полосы, покрытие 100 %",
  legend:
    "глина — 1–2 эт. · сталь — 3–5 эт. · глубина — 6–9 эт. · красный — 10 эт. и выше",
  surface: "roof",
  nightLift: true,
  classify: floorStep,
  steps: [
    { min: 0, key: "low", label: "1–2 эт.", ...CLAY },
    { min: 1, key: "mid", label: "3–5 эт.", ...STEEL },
    { min: 2, key: "high", label: "6–9 эт.", ...DEEP },
    { min: 3, key: "tower", label: "10 эт. и выше", ...RED },
  ],
};

/**
 * F «Год постройки»: краска на СТЕНЕ, крыши — бумага. Проверяет обратную
 * раскладку материалов (цвет на вертикалях, план белый) на другом поле данных:
 * исторический центр / советская застройка / новостройки.
 */
const PALETTE_F: Palette = {
  mode: "f",
  title: "F · год постройки (стена)",
  summary: "цвет стены = эпоха: 3 класса + «год неизвестен»",
  legend:
    "глина — год неизвестен · красный — до 1917 · сталь — 1918–1991 · глубина — 1992 и новее",
  surface: "wall",
  nightLift: true,
  classify: yearStep,
  steps: [
    { min: 0, key: "nodata", label: "год неизвестен", ...CLAY },
    { min: 1, key: "old", label: "до 1917", ...RED },
    { min: 2, key: "soviet", label: "1918–1991", ...STEEL },
    { min: 3, key: "new", label: "1992 и новее", ...DEEP },
  ],
};

export const COLOR_PALETTES: Record<ColorMode, Palette> = {
  a: PALETTE_A,
  b: PALETTE_B,
  c: PALETTE_C,
  d: PALETTE_D,
  e: PALETTE_E,
  f: PALETTE_F,
};

/* ───────────────── ?look=next · цвет крыши = эпоха постройки ───────────────── */

/**
 * `?look=next` — третий слой правок поверх дефолтного кадра (без флага кадр не
 * меняется ни на пиксель): окна уходят в ink (см. `materials.ts`, `uWindowInk`),
 * а КРЫША получает цвет ЭПОХИ постройки — четыре РАЗНЫХ тона, а не один акцент.
 *
 * Почему не серо-шифер (прошлая итерация): владелец сказал «стал серо красный,
 * я что-то не понимаю, что тут выбирать». Причина была в том, что краска
 * осталась ОДНИМ терракотовым тоном, а все прочие крыши ушли в серый шифер
 * #96979B: город потерял цвет. Шифер снят — крыша непокрашенного дома снова
 * бумага, а цвет на крыше отвечает на вопрос «когда построено».
 *
 * Пороги АБСОЛЮТНЫЕ по году из тайла (`year`), а не квинтили: пересборка
 * архива не пересчитает классы и не сломает легенду. Дом без года — бумага:
 * это «нет сигнала», а не «плохой дом».
 */
export type EpochKey = "old" | "early" | "soviet" | "new";

export type EpochStep = {
  key: EpochKey;
  /** Строка легенды словами пользователя. */
  label: string;
  /** Верхняя граница года (исключительно); null — «и новее». */
  below: number | null;
  /** Токен краски крыши (день). Ночью шейдер множит на `uNightPaint`. */
  day: string;
};

/**
 * Четыре эпохи — четыре РАЗНЫХ тона, а не ступени одной шкалы: красный/охра —
 * тёплые (довоенное и старое), синие — холодные (позднее), и направление
 * «тепло → холод» совпадает с временем. Границы 1917 / 1956 / 1992 покрывают
 * ось без дыр: четыре класса + «года нет» = 100 % домов.
 *
 * Тона проверены замером: днём ΔL* соседних 7,9–10,3; ночью (`?t=22:00`)
 * 8,2–10,9 при норме ≥ 7, контраст к бумаге ночью 4,62–12,9:1 при норме ≥ 4,5.
 * Поэтому сталь-синий взят насыщеннее брифа (#214669 вместо #2B4560: у того
 * C* ≈ 19 на крыше — ниже порога «краска» 20), а «глубина» — синий #0B2C4F,
 * а не сине-зелёный #1E4A44/#182634: у них C* 17,2/13,1, то есть замер не
 * считал бы их краской, а по светлоте они сливаются со сталью (ΔL* 2).
 * Охра #A86222 — тот же класс, что #C97B2E, но темнее: светлая охра даёт
 * контраст 3,3:1 к бумаге ночью — ниже нормы 4,5.
 */
export const EPOCH_STEPS: readonly EpochStep[] = [
  { key: "old", label: "до 1917", below: 1917, day: "#A62829" },
  { key: "early", label: "1917–1955", below: 1956, day: "#A86222" },
  { key: "soviet", label: "1956–1991", below: 1992, day: "#214669" },
  { key: "new", label: "1992 и новее", below: null, day: "#0B2C4F" },
];

/** Ступень эпохи по году; null — года нет (дом остаётся бумагой). */
export function epochStepFor(year: number | null | undefined): number | null {
  if (year === null || year === undefined || !Number.isFinite(year)) return null;
  for (let i = 0; i < EPOCH_STEPS.length; i++) {
    const below = EPOCH_STEPS[i].below;
    if (below === null || year < below) return i;
  }
  return EPOCH_STEPS.length - 1;
}

/** Где лежит краска эпохи: только крыша или весь объём (крыша + стена). */
export type LookNextSurface = "roof" | "volume";

export const LOOK_NEXT = {
  /**
   * Крыша непокрашенного дома — БУМАГА, как до шифера: это токен плиты
   * (`geometry.ts` → COLORS.roofCream). Стена непокрашенного дома — бумага
   * кадра `COLOR_PAPER`, поэтому у дома видно два материала, как в D/E.
   */
  roofPaper: "#F6F3EA",
  /**
   * Носитель цвета. `roof` — красится только крыша (стена — бумага, как в D/E);
   * `volume` — весь объём (как на референсах, где цветной дом окрашен целиком).
   * Выбор сделан замером доли краски в силуэте (телефон / десктоп / квартал):
   * `roof` даёт 5,3 / 6,6 / 5,8 % — ниже цели 12–20 %, `volume` — 9,6 / 12,7 /
   * 14,6 %. См. отчёт `web/shots/warm-city/gallery.html`.
   */
  surface: "volume" as LookNextSurface,
} as const;

/* ───────────── ?look=slate · прошлая итерация (шифер + акцент) ─────────────── */

/**
 * `?look=slate` — кадр прошлой итерации, сохранённый отдельным флагом: окна в
 * ink, редкий терракотовый акцент по баллу и серо-шиферная крыша у остальных
 * домов от 4 этажей. В `?look=next` его НЕТ: владелец забраковал серый город.
 * Оставлен, чтобы «как сейчас» можно было переснять с той же сборки.
 */
export const LOOK_SLATE = {
  /** Нижняя граница балла, с которой дом получает единственный акцент. */
  paintMin: 6.2,
  /** Единственный тон акцента (объём): L* 37–40 на кадре. */
  accent: "#8E3B2E",
  /**
   * Серо-шиферная крыша непокрашенного дома — «нейтральная середина» (четвёртая
   * ось сходства). Тон НЕ на глаз: `scripts/look-slate-tone.mjs` берёт медиану
   * L* нейтральной середины 14 дневных референсов (35 ≤ L* < 80, C* ≤ 12):
   * 67,7 (55,7…72,1) — и переводит её в токен через измеренный множитель света
   * крыши: шейдер выводит toSrgb(vColor × lightNorm), поэтому
   * токен = линейный(пиксель) / свет. Свет 1,212 измерен по уже отрисованной
   * краске (#8E3B2E → пиксель 155,65,51), а не по формуле.
   *
   * Что получается на кадре (13:00, тот же свет):
   *   пиксель #A3A5A9 — L* 67,7, C* 2,3 (нейтральный, норма C* < 20);
   *   токен   #96979B — L* 62,5, C* 2,3.
   * В `?look=next` этот тон не используется.
   */
  roofSlate: "#96979B",
  /**
   * Порог «крыша серая»: непокрашенные дома от 4 этажей (высота > 9,5 м).
   * Числа охвата — в отчёте прошлой итерации (shots/look-slate/gallery.html).
   */
  slateMinHeight: 9.5,
} as const;

const MODES: ColorMode[] = ["a", "b", "c", "d", "e", "f"];

/** Разбор `?color=`; пусто/чужое значение — `null` (дефолтный вид кадра). */
export function readColorMode(search: string): ColorMode | null {
  const raw = new URLSearchParams(search).get("color");
  return MODES.includes(raw as ColorMode) ? (raw as ColorMode) : null;
}

/** Ступень по баллу (A/B/C); `index` — балл из тайла (может быть null). */
export function stepIndexFor(palette: Palette, index: number | null): number | null {
  if (index === null || !Number.isFinite(index)) return null;
  // Середина бумагой (C): 4,0 ≤ балл < 7,0 не красим вовсе.
  if (palette.paperMiddle && index >= 4 && index < 7) return null;
  let step = 0;
  for (let i = 0; i < palette.steps.length; i++) {
    if (index >= palette.steps[i].min) step = i;
  }
  return step;
}

export type PaintStyle = { wall: THREE.Color; roof: THREE.Color };

/** Кэш: один объект цвета на ступень (в вершины копируются значения). */
const paintCache = new Map<string, PaintStyle>();
const paperStyle = (): PaintStyle => {
  const key = "paper";
  const cached = paintCache.get(key);
  if (cached) return cached;
  const color = new THREE.Color(COLOR_PAPER);
  const style = { wall: color, roof: color };
  paintCache.set(key, style);
  return style;
};

/**
 * Цвет дома для варианта палитры.
 *
 * `volume` (A/B/C) — ступень одним тоном и на стене, и на крыше.
 * `roof` (D/E)   — крыша красится, стена остаётся бумагой.
 * `wall` (F)     — стена красится, крыша остаётся бумагой.
 *
 * Дом без класса (`null`, только C) — бумага: силуэт держит ink-кромка.
 */
export function paintForColorMode(mode: ColorMode, building: Building): PaintStyle {
  const palette = COLOR_PALETTES[mode];
  const step =
    palette.classify !== undefined
      ? palette.classify(building)
      : stepIndexFor(palette, building.index);
  if (step === null) return paperStyle();
  const key = `${mode}:${step}`;
  const cached = paintCache.get(key);
  if (cached) return cached;
  const paint = new THREE.Color(palette.steps[step].day);
  const paper = new THREE.Color(COLOR_PAPER);
  let style: PaintStyle;
  if (palette.surface === "roof") style = { wall: paper, roof: paint };
  else if (palette.surface === "wall") style = { wall: paint, roof: paper };
  else style = { wall: paint, roof: paint };
  paintCache.set(key, style);
  return style;
}

/**
 * Бумага `?look=next`: стена — бумага кадра, крыша — бумага плиты
 * (`LOOK_NEXT.roofPaper`). Отдельно от `paperStyle()` A/B/C-F, чтобы дефолтные
 * палитры не сдвинулись ни на пиксель.
 */
const lookPaperStyle = (): PaintStyle => {
  const key = "look:paper";
  const cached = paintCache.get(key);
  if (cached) return cached;
  const style: PaintStyle = {
    wall: new THREE.Color(COLOR_PAPER),
    roof: new THREE.Color(LOOK_NEXT.roofPaper),
  };
  paintCache.set(key, style);
  return style;
};

/**
 * `?look=next`: цвет крыши = эпоха постройки. Четыре тона — четыре значения
 * данных (`EPOCH_STEPS`), а не ступени яркости одного; дом без года — бумага.
 *
 * Доля краски в силуэте выбрана замером, а не на глаз: в окне камеры продукта
 * (900×650 м, `scripts/look-warm-year.mjs`) год есть у 26 % домов и 23,9 %
 * площади застройки; крыша даёт 0,40 от площади пятна в пикселях силуэта,
 * объём — 0,70. Отсюда `roof` ≈ 9,5 %, `volume` ≈ 16 % силуэта (цель 12–20).
 */
export function paintForLookNext(building: Building): PaintStyle {
  const step = epochStepFor(building.year);
  if (step === null) return lookPaperStyle();
  const key = `look:epoch:${step}:${LOOK_NEXT.surface}`;
  const cached = paintCache.get(key);
  if (cached) return cached;
  const paint = new THREE.Color(EPOCH_STEPS[step].day);
  const paper = new THREE.Color(COLOR_PAPER);
  const style: PaintStyle =
    LOOK_NEXT.surface === "roof"
      ? { wall: paper, roof: paint }
      : { wall: paint, roof: paint };
  paintCache.set(key, style);
  return style;
}

/**
 * `?look=slate` — прошлая итерация `?look=next`, сохранённая отдельным флагом.
 * Красим ВЕСЬ ОБЪЁМ только верхнего слоя балла (≥ `paintMin`), у остальных
 * домов от 4 этажей серая крыша, мелкие постройки — бумага. Ровно те же числа,
 * что были в `?look=next` до отказа владельца: тон, пороги и охват не менять.
 */
export function paintForLookSlate(building: Building): PaintStyle {
  const index = building.index;
  if (index === null || !Number.isFinite(index) || index < LOOK_SLATE.paintMin) {
    // Непокрашенный дом: крыша — нейтральная середина, стена — бумага.
    if (Number.isFinite(building.height) && building.height > LOOK_SLATE.slateMinHeight) {
      const key = "look:slate";
      const cached = paintCache.get(key);
      if (cached) return cached;
      const style: PaintStyle = {
        wall: new THREE.Color(COLOR_PAPER),
        roof: new THREE.Color(LOOK_SLATE.roofSlate),
      };
      paintCache.set(key, style);
      return style;
    }
    return paperStyle();
  }
  const key = "look:accent";
  const cached = paintCache.get(key);
  if (cached) return cached;
  const accent = new THREE.Color(LOOK_SLATE.accent);
  const style: PaintStyle = { wall: accent, roof: accent };
  paintCache.set(key, style);
  return style;
}
