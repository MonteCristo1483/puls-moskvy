// Пыльца: жёлтые ленты у зелёных зон, только апрель–сентябрь.
//
// Источника данных о пыльце не существует: это приближение по сезону и паркам
// из OpenStreetMap, а не замер. Геометрия лент — общая (`streams.ts`), цвет и
// спрайт — только здесь.
import type { Theme } from "../theme";
import { createRibbon, type WindRibbon } from "./streams";

/** Цвет пыльцы: тёплый жёлтый днём, приглушённый ночью. */
export const POLLEN_COLORS: Record<Theme, string> = {
  light: "#ffd166",
  dark: "#e8b84f",
};

/** Больше пяти очагов в кадре — каша; берём ближайшие к центру. */
export const POLLEN_MAX_SOURCES = 5;

/** Во сколько раз спрайт пыльцы шире её ядра. */
export const POLLEN_SPRITE_RADIUS_SCALE = 3.2;

export type PollenSpriteStop = { at: number; color: string; alpha: number };

function mixTowardWhite(rgb: [number, number, number], t: number): string {
  const [r, g, b] = rgb;
  const mix = (value: number) => Math.round(value + (255 - value) * t);
  return `${mix(r)},${mix(g)},${mix(b)}`;
}

function parseHex(hex: string): [number, number, number] {
  const value = hex.replace("#", "");
  return [
    parseInt(value.slice(0, 2), 16),
    parseInt(value.slice(2, 4), 16),
    parseInt(value.slice(4, 6), 16),
  ];
}

/**
 * Стопы радиального градиента пыльцы: центр почти непрозрачный жёлтый, к краю
 * светлее и прозрачнее. Альфа убывает монотонно — кольца нет.
 */
export function pollenSpriteStops(theme: Theme): readonly PollenSpriteStop[] {
  if (theme === "light") {
    return [
      { at: 0, color: "255,209,102", alpha: 0.95 },
      { at: 0.5, color: "255,214,120", alpha: 0.6 },
      { at: 1, color: "255,222,140", alpha: 0 },
    ];
  }
  const rgb = parseHex(POLLEN_COLORS.dark);
  return [
    { at: 0, color: `${rgb[0]},${rgb[1]},${rgb[2]}`, alpha: 0.95 },
    { at: 0.5, color: mixTowardWhite(rgb, 0.12), alpha: 0.6 },
    { at: 1, color: mixTowardWhite(rgb, 0.25), alpha: 0 },
  ];
}

/**
 * Профиль альфы спрайта в доле радиуса 0…1 (кусочно-линейный между стопами).
 * Чистая функция: по ней проверяется, что альфа не растёт к краю.
 */
export function pollenAlphaProfile(
  t: number,
  stops: readonly PollenSpriteStop[] = pollenSpriteStops("light"),
): number {
  const clamped = Math.min(1, Math.max(0, t));
  for (let index = 1; index < stops.length; index += 1) {
    const previous = stops[index - 1];
    const next = stops[index];
    if (clamped <= next.at) {
      const span = next.at - previous.at;
      const k = span <= 0 ? 0 : (clamped - previous.at) / span;
      return previous.alpha + (next.alpha - previous.alpha) * k;
    }
  }
  return stops[stops.length - 1].alpha;
}

/** Сезон пыльцы: апрель–сентябрь включительно (4…9). */
export const POLLEN_SEASON_FROM = 4;
export const POLLEN_SEASON_TO = 9;

export function isPollenSeason(month: number): boolean {
  if (!Number.isFinite(month)) return false;
  return month >= POLLEN_SEASON_FROM && month <= POLLEN_SEASON_TO;
}

/**
 * Месяц пыльцы, 1–12.
 *
 * `?month=7` — оверрайд только для проверок и кадров (как `?theme=` и `?t=`):
 * календарный тест иначе зависел бы от даты запуска. В обычной работе
 * параметра нет и берётся реальная московская дата (UTC+3 без перехода на
 * летнее время).
 */
export function pollenMonth(
  search: string,
  now: number = Date.now(),
): number {
  const raw = new URLSearchParams(search).get("month");
  if (raw !== null) {
    const parsed = Number(raw);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 12) return parsed;
  }
  return new Date(now + 3 * 60 * 60 * 1000).getUTCMonth() + 1;
}

/**
 * `?pollen=0` — оверрайд только для проверок и кадров: выключает пыльцу, чтобы
 * снять «кадр без пыльцы» при той же камере для MAD. В обычной работе
 * параметра нет, и пыльца зависит только от сезона.
 */
export function pollenEnabled(search: string): boolean {
  return new URLSearchParams(search).get("pollen") !== "0";
}

// ── Пыльцевые ленты ──────────────────────────────────────────────────────

/** Длина пыльцевой ленты — доля диагонали экрана (0,4–0,7). */
export const POLLEN_RIBBON_LENGTH_MIN = 0.4;
export const POLLEN_RIBBON_LENGTH_MAX = 0.7;
const POLLEN_RIBBON_DENSITY_MIN = 140;
const POLLEN_RIBBON_DENSITY_MAX = 190;
const TAU = Math.PI * 2;

/**
 * Короткая жёлтая лента у парка: та же геометрия S-кривой, что у ветра
 * (`createRibbon`), но короче — 0,4–0,7 диагонали экрана.
 */
export function createPollenRibbon(options: {
  /** Диагональ экрана, px: от неё считается длина. */
  diagonal: number;
  rand: () => number;
}): WindRibbon {
  const { diagonal, rand } = options;
  return createRibbon(
    {
      offset: 0,
      amplitude: 20 + rand() * 16,
      periods: 1.5 + rand(),
      phase: rand() * TAU,
      length:
        diagonal *
        (POLLEN_RIBBON_LENGTH_MIN +
          rand() * (POLLEN_RIBBON_LENGTH_MAX - POLLEN_RIBBON_LENGTH_MIN)),
      halfWidth: 4 + rand() * 3,
      coreAlpha: 0.55 + rand() * 0.35,
      haloAlpha: 0.1 + rand() * 0.08,
      breathPhase: rand() * TAU,
      breathPeriod: 6 + rand() * 3,
      density: Math.round(
        POLLEN_RIBBON_DENSITY_MIN +
          rand() * (POLLEN_RIBBON_DENSITY_MAX - POLLEN_RIBBON_DENSITY_MIN),
      ),
      minRadius: 1.0,
      maxRadius: 2.2,
    },
    rand,
  );
}
