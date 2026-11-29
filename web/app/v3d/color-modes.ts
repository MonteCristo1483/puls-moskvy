/**
 * Цвет домов в 3D-сцене: три варианта палитры (`?color=a|b|c`).
 *
 * Источник чисел — `docs/3D-COLOR-SELECTION.md` §1 (таблицы A/B/C) и §3 (ночь).
 * Правило одно на все три варианта: красим только дом, у которого ЕСТЬ балл
 * (`index` из тайла); дом без балла / без данных — бумага + ink-кромка, это
 * «нет утверждения», а не «плохо». Пороги АБСОЛЮТНЫЕ: квинтили пересчитались
 * бы при обновлении данных и сломали легенду (см. §1 «Общее для A/B/C»).
 *
 * Почему отдельным модулем: у `geometry.ts`/`tiles.ts` свой поток правок,
 * а здесь только таблицы и одна чистая функция `paintForColorMode`. Сцена
 * подключает её как резолвер в сборщик геометрии — сам шейдер не трогаем.
 *
 * Крыша = тело: в документе §4.2 стоит «светлее тела на 5 %», но тогда каждая
 * ступень даёт ДВА кластера заливки, и норма «≤5 тонов на кадр» ломается на
 * ровном месте (A → 10). Плоская краска читается как печатная градация,
 * поэтому ступень — один тон и на стене, и на крыше.
 */

import * as THREE from "three";

export type ColorMode = "a" | "b" | "c";

/** Бумага кадра (лист) — токен §1/§3. */
export const COLOR_PAPER = "#F3F1EC";
/** Чернила: кромка, крыша-плита знаковых, плашки ярлыков. */
export const COLOR_INK = "#0B0B0C";

export type PaletteStep = {
  /** Нижняя граница ступени по баллу; дом попадает в последнюю ступень,
   *  чей `min` ≤ балла. */
  min: number;
  /** День (§1). */
  day: string;
  /** Ночь (§3), n1…n5 — только для справки: сцена гасит тон светом часа,
   *  отдельная ночная палитра кадр по умолчанию не меняет. */
  night: string;
};

export type Palette = {
  mode: ColorMode;
  title: string;
  /** Ступени от светлой к тёмной; `min` по возрастанию. */
  steps: PaletteStep[];
  /** Середина — бумага (только C): дома вне крайних ступеней не красим. */
  paperMiddle?: boolean;
};

/**
 * A «Плотная краска»: 5 ступеней одного тона (hue 265°), пороги 4,0 / 5,0 /
 * 6,0 / 7,0 при медиане балла 5,5 — медиана попадает в середину шкалы.
 */
const PALETTE_A: Palette = {
  mode: "a",
  title: "A · плотная краска, 5 ступеней",
  steps: [
    { min: -Infinity, day: "#7a8ba7", night: "#626f85" },
    { min: 4, day: "#617799", night: "#4d5e78" },
    { min: 5, day: "#47638b", night: "#384e6c" },
    { min: 6, day: "#29517c", night: "#213e5f" },
    { min: 7, day: "#003f6e", night: "#002f53" },
  ],
};

/** B «Три марки»: те же дома, 3 порога по смыслу — 4,5 / 6,5. */
const PALETTE_B: Palette = {
  mode: "b",
  title: "B · три марки, 3 ступени",
  steps: [
    { min: -Infinity, day: "#7a8ba7", night: "#626f85" },
    { min: 4.5, day: "#47638b", night: "#384e6c" },
    { min: 6.5, day: "#003f6e", night: "#002f53" },
  ],
};

/** C «Только края»: красим хвосты <4,0 и ≥7,0; середина 4,0–6,9 — бумага. */
const PALETTE_C: Palette = {
  mode: "c",
  title: "C · только края, 2 ступени",
  steps: [
    { min: -Infinity, day: "#7a8ba7", night: "#626f85" },
    { min: 7, day: "#003f6e", night: "#002f53" },
  ],
  paperMiddle: true,
};

export const COLOR_PALETTES: Record<ColorMode, Palette> = {
  a: PALETTE_A,
  b: PALETTE_B,
  c: PALETTE_C,
};

/** Разбор `?color=`; пусто/чужое значение — `null` (дефолтный вид кадра). */
export function readColorMode(search: string): ColorMode | null {
  const raw = new URLSearchParams(search).get("color");
  return raw === "a" || raw === "b" || raw === "c" ? raw : null;
}

/** Ступень по баллу; `index` — балл из тайла (может быть null). */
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
 * Цвет дома для варианта палитры. `null` — дома нет в данных с баллом или он
 * в «бумажной середине»: стена и крыша = бумага, силуэт держит ink-кромка.
 */
export function paintForColorMode(mode: ColorMode, index: number | null): PaintStyle {
  const palette = COLOR_PALETTES[mode];
  const step = stepIndexFor(palette, index);
  if (step === null) return paperStyle();
  const key = `${mode}:${step}`;
  const cached = paintCache.get(key);
  if (cached) return cached;
  const color = new THREE.Color(palette.steps[step].day);
  const style = { wall: color, roof: color };
  paintCache.set(key, style);
  return style;
}
