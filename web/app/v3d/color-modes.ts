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

/* ─────────────────────────── ?look=next · редкий акцент ────────────────────── */

/**
 * `?look=next` — третий слой правок поверх дефолтного кадра (без флага кадр
 * не меняется ни на пиксель): окна уходят в ink (см. `materials.ts`,
 * `uWindowInk`), а краска становится РЕДКИМ АКЦЕНТОМ.
 *
 * Замер внутри силуэта (15 референсов, дневные 14): краска 8,8 % медиана
 * (4,0–17,0), а у наших кадров 18,8–24,0 % — в 2–3 раза больше. Причина не в
 * палитре, а в охвате: D/E красят КРЫШУ каждого дома с данными, то есть ~45 %
 * площади города. Поэтому здесь красится только верхний слой сигнала.
 *
 * Порог 6,2 балла выбран по данным, а не на глаз: скрипт
 * `scripts/look-next-threshold.mjs` считает тот же архив `buildings.pmtiles`
 * (z14, окно камеры продукта 760 м, 2 513 домов, 259 тыс. м² застройки):
 *   ≥ 6,0 → 18,3 % домов / 18,9 % площади (краска ≈ 13 % силуэта — выше цели);
 *   ≥ 6,2 → 14,2 % домов / 15,1 % площади (краска ≈ 10,5 % — середина 8–12);
 *   ≥ 6,5 →  9,4 % домов /  9,8 % площади (краска ≈ 7 % — ниже цели);
 *   ≥ 7,0 →  5,8 % домов /  5,5 % площади (краска ≈ 4 %).
 * Пересчёт «площадь → силуэт» — по замеру, а не по догадке: в кадре продукта
 * стены 42,5 % силуэта, крыши 57,5 %, и краска-крыша при пороге 6,3 дала 5,0 %
 * силуэта (ink-audit). Значит доля объёма ≈ доле площади застройки, а не в 2×
 * меньше: красим весь дом, как на референсах.
 *
 * Краска одна: терракота #8E3B2E. На кадре пиксель выходит L* 37–40 / C* 44–46
 * (стена/крыша под своим светом) — это честная «краска» по порогу замера
 * (C* ≥ 20) и контраст ≈ 5,7:1 к бумаге. Один тон вместо четырёх классов:
 * акцент не спорит с данными и читается как одна строка легенды.
 */
export const LOOK_NEXT = {
  /** Нижняя граница балла, с которой дом получает краску. */
  paintMin: 6.2,
  /** Единственный тон краски (объём): L* 37–40 на кадре. */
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
   *   токен   #96979B — L* 62,5, C* 2,3;
   *   ΔL* к бумажной стене 32,3 (медиана стены L* 100), к самой тёмной
   *   бумажной стене 20,4 (L* 88) — норма ≥ 7, то есть объём дома читается.
   * Ночью крыша не светится: `uNightMix` включается только у `?color=d|e|f`
   * (`nightLift`), в `?look=next` он 0, и крыша гаснет вместе со стенами.
   */
  roofSlate: "#96979B",
  /**
   * Порог «крыша серая»: непокрашенные дома от 4 этажей (высота > 9,5 м).
   *
   * Почему не «все непокрашенные»: у крыши и стены один цвет бумаги, поэтому
   * перенос крыши из бумаги в середину сохраняет сумму бумага+середина
   * (десктоп 70,3 пп, телефон 76,4, квартал 71,8). Отсюда окно допустимого
   * охвата 71–86 % площади бумажной крыши (иначе середина выходит из 34–50 или
   * бумага из 21–56); 100 % даёт середину 53,9–57,1 при бумаге 16,4–19,3.
   *
   * Охват выбран замером, а не моделью. Модель по архиву (площадь застройки в
   * окне камеры 900×650 м, 2 513 домов) обещает для «от 3 этажей» 77 % и
   * попадание в диапазон; факт на кадрах — 91 % бумажной крыши у телефона,
   * середина 52,4 (выше 50), потому что поле кадра уже архивного окна. Поэтому
   * срез поднят до «от 4 этажей»: архив 65 %, факт 84 / 74 / 93 % по кадрам.
   * Итог — все три кадра в норме:
   *   середина 48,7 / 42,7 / 42,7 % (телефон / десктоп / квартал) при 34–50;
   *   бумага  27,8 / 27,6 / 29,1 % при 21–56 (было 70,8 / 59,3 / 66,0).
   * Тоном эту правку не сделать: тон не меняет площадь, а сумма
   * бумага+середина от тона не зависит.
   * Смысл среза визуальный, как на референсах: у мелкой постройки (1–3 этажа —
   * сараи, павильоны, гаражи) крыша остаётся бумагой, у дома — шифер.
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
 * `?look=next`: краска — редкий акцент, крыша непокрашенного дома — серо-шиферная
 * «середина». Красим ВЕСЬ ОБЪЁМ (стена + крыша) только верхнего слоя сигнала
 * (балл ≥ `LOOK_NEXT.paintMin`); у остальных домов от 4 этажей
 * (`height > LOOK_NEXT.slateMinHeight`) серая КРЫША, стена — бумага; мелкие
 * постройки (1–3 этажа) остаются бумагой целиком. Дом без балла — бумага: это
 * не «плохой дом», а «нет сигнала», и в легенде режима он не строка, а фон.
 *
 * Почему объём, а не одна крыша (как D/E): в кадре продукта стены — 41,7 %
 * силуэта, крыши — 56,8 % (замер ink-audit). Краска только на крыше дала бы
 * 56,8 % × 12,5 % ≈ 5 % силуэта — вдвое ниже цели 8–12 %, а объём при том же
 * пороге даёт замеренные 11,0 % (порог 6,2: 15,1 % площади застройки × 0,70).
 * Это тот же «дом = краска» приём, что на референсах, где цветной дом окрашен
 * целиком, а не одной плоскостью.
 *
 * Середина считается в `scripts/look-slate-tone.mjs`: тон — медиана середины
 * референсов, охват — единственный срез данных, попадающий в 34–50 % силуэта
 * при бумаге 21–56 %. Числа замера — в `LOOK_NEXT.roofSlate`.
 */
export function paintForLookNext(building: Building): PaintStyle {
  const index = building.index;
  if (index === null || !Number.isFinite(index) || index < LOOK_NEXT.paintMin) {
    // Непокрашенный дом: крыша — нейтральная середина, стена — бумага.
    if (Number.isFinite(building.height) && building.height > LOOK_NEXT.slateMinHeight) {
      const key = "look:slate";
      const cached = paintCache.get(key);
      if (cached) return cached;
      const style: PaintStyle = {
        wall: new THREE.Color(COLOR_PAPER),
        roof: new THREE.Color(LOOK_NEXT.roofSlate),
      };
      paintCache.set(key, style);
      return style;
    }
    return paperStyle();
  }
  const key = "look:accent";
  const cached = paintCache.get(key);
  if (cached) return cached;
  const accent = new THREE.Color(LOOK_NEXT.accent);
  const style: PaintStyle = { wall: accent, roof: accent };
  paintCache.set(key, style);
  return style;
}
