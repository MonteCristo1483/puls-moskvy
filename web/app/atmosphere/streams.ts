// Ленты ветра: длинные светящиеся потоки частиц вдоль S-образной кривой.
// Чистая геометрия без canvas и DOM: положение точки считается из времени,
// скорости ветра и параметров ленты, поэтому проверяется без браузера.
//
// Осевая линия: прямая по ветру плюс синус поперёк — амплитуда 24–48 px и
// 1,5–2,5 периода на длину ленты. Частицы едут вдоль кривой со скоростью
// ветра, концы ленты гаснут по smoothstep (первые и последние 12 % длины),
// амплитуда «дышит» на ±10 % за 6–9 секунд.
import type { Theme } from "../theme";

export type RandomSource = () => number;

/** Seed картины слоя: проверки считают ту же картину, что видит человек. */
export const STREAM_SEED = 20_261_128;

/** ГПСЧ слоя: один и тот же seed на то же число лент. */
export function streamRandom(count: number): RandomSource {
  return seededRandom(STREAM_SEED + count * 7919);
}

/** Детерминированный ПСЧ (mulberry32). */
export function seededRandom(seed: number): RandomSource {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const RIBBON_MIN_COUNT = 2;
export const RIBBON_MAX_COUNT = 4;
/** Амплитуда S-кривой, px. */
export const RIBBON_AMPLITUDE_MIN = 24;
export const RIBBON_AMPLITUDE_MAX = 48;
/** Число периодов синуса на длину ленты. */
export const RIBBON_PERIODS_MIN = 1.5;
export const RIBBON_PERIODS_MAX = 2.5;
/** Полуширина ядра, px: полная ширина 8–14. */
export const RIBBON_HALF_WIDTH_MIN = 4;
export const RIBBON_HALF_WIDTH_MAX = 7;
/** Частиц на ленту. */
export const RIBBON_DENSITY_MIN = 180;
export const RIBBON_DENSITY_MAX = 260;
/** Радиус точки, px. */
export const RIBBON_RADIUS_MIN = 0.8;
export const RIBBON_RADIUS_MAX = 2.6;
/** Доля длины, на которой концы растворяются. */
export const RIBBON_TAPER = 0.12;
/** «Дыхание» амплитуды: ±10 % за 6–9 с. */
export const RIBBON_BREATH = 0.1;
export const RIBBON_BREATH_PERIOD_MIN = 6;
export const RIBBON_BREATH_PERIOD_MAX = 9;

export type RibbonSpriteStop = { at: number; color: string; alpha: number };

/**
 * Стопы спрайта точки ленты: яркое светлое ядро, голубой ореол, прозрачный
 * край. Альфа убывает монотонно — в кадре нет кольца и резкой границы.
 */
export const RIBBON_SPRITE_STOPS: Record<
  Theme,
  readonly RibbonSpriteStop[]
> = {
  light: [
    { at: 0, color: "234,248,255", alpha: 1 },
    { at: 0.35, color: "200,235,255", alpha: 0.85 },
    { at: 0.55, color: "127,211,255", alpha: 0.55 },
    { at: 0.78, color: "127,211,255", alpha: 0.2 },
    { at: 1, color: "127,211,255", alpha: 0 },
  ],
  dark: [
    { at: 0, color: "214,240,255", alpha: 1 },
    { at: 0.35, color: "150,220,255", alpha: 0.9 },
    { at: 0.55, color: "105,158,211", alpha: 0.6 },
    { at: 0.78, color: "105,158,211", alpha: 0.22 },
    { at: 1, color: "105,158,211", alpha: 0 },
  ],
};

/** Профиль альфы спрайта ленты в доле радиуса 0…1 (монотонный). */
export function ribbonAlphaProfile(
  t: number,
  stops: readonly RibbonSpriteStop[] = RIBBON_SPRITE_STOPS.light,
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

const TAU = Math.PI * 2;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export type RibbonParticle = {
  /** Положение вдоль ленты, 0…1. */
  u: number;
  /** Поперечное смещение в долях полуширины, −1…1. */
  cross: number;
  /** Фаза собственного дрейфа, рад. */
  driftPhase: number;
  /** Радиус точки, px. */
  radius: number;
  /** Базовая яркость ядра, 0,55–0,90. */
  weight: number;
};

export type WindRibbon = {
  /** Смещение ленты поперёк ветра от центра экрана, px. */
  offset: number;
  /** Амплитуда S-кривой, px. */
  amplitude: number;
  /** Периодов синуса на длину ленты. */
  periods: number;
  /** Фаза кривой, рад. */
  phase: number;
  /** Длина ленты, px. */
  length: number;
  /** Полуширина ядра, px. */
  halfWidth: number;
  /** Альфа ядра ленты, 0,55–0,90. */
  coreAlpha: number;
  /** Альфа ореола вокруг ленты, 0,10–0,18. */
  haloAlpha: number;
  breathPhase: number;
  breathPeriod: number;
  particles: RibbonParticle[];
};

export type RibbonOptions = {
  count: number;
  width: number;
  height: number;
  /** Направление полёта, градусы (0 — север, 90 — восток). */
  bearingDeg: number;
  rand?: RandomSource;
};

export type RibbonSpec = {
  offset: number;
  amplitude: number;
  periods: number;
  phase: number;
  length: number;
  halfWidth: number;
  coreAlpha: number;
  haloAlpha: number;
  breathPhase: number;
  breathPeriod: number;
  density: number;
  minRadius: number;
  maxRadius: number;
};

/** smoothstep(0→1) для мягких концов ленты. */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x < edge0 ? 0 : 1;
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Яркость точки у концов ленты: первые и последние 12 % гаснут. */
export function ribbonEdgeFade(u: number): number {
  return (
    smoothstep(0, RIBBON_TAPER, u) * smoothstep(0, RIBBON_TAPER, 1 - u)
  );
}

/** «Дыхание» амплитуды: 1 ± 0,1 с собственным периодом ленты. */
export function ribbonBreath(ribbon: WindRibbon, timeSec: number): number {
  return (
    1 +
    RIBBON_BREATH *
      Math.sin((TAU * timeSec) / ribbon.breathPeriod + ribbon.breathPhase)
  );
}

/**
 * Поперечное смещение осевой линии на доле u (0 — хвост, 1 — голова).
 * Прямая по ветру проходит через ноль, поэтому это же отклонение от прямой.
 */
export function ribbonAxis(
  ribbon: WindRibbon,
  u: number,
  timeSec: number,
): number {
  const breath = ribbonBreath(ribbon, timeSec);
  return (
    ribbon.amplitude *
    breath *
    Math.sin(TAU * ribbon.periods * u + ribbon.phase)
  );
}

/** Сколько раз кривая меняет знак кривизны (S-образность) на длине. */
export function ribbonInflections(ribbon: WindRibbon): number {
  const samples = 400;
  let previousSign = 0;
  let changes = 0;
  for (let index = 2; index <= samples; index += 1) {
    const u = index / samples;
    const step = 1 / samples;
    const second =
      ribbonAxis(ribbon, u + step, 0) -
      2 * ribbonAxis(ribbon, u, 0) +
      ribbonAxis(ribbon, u - step, 0);
    const sign = Math.sign(second);
    if (sign === 0) continue;
    if (previousSign !== 0 && sign !== previousSign) changes += 1;
    previousSign = sign;
  }
  return changes;
}

/** Максимальное отклонение осевой от прямой (хорды по концам), px. */
export function ribbonCurvature(ribbon: WindRibbon): number {
  const start = ribbonAxis(ribbon, 0, 0);
  const end = ribbonAxis(ribbon, 1, 0);
  let max = 0;
  for (let index = 0; index <= 200; index += 1) {
    const u = index / 200;
    const chord = start + (end - start) * u;
    max = Math.max(max, Math.abs(ribbonAxis(ribbon, u, 0) - chord));
  }
  return max;
}

function createParticles(
  spec: RibbonSpec,
  rand: RandomSource,
): RibbonParticle[] {
  const particles: RibbonParticle[] = [];
  for (let index = 0; index < spec.density; index += 1) {
    // Шаг вдоль ленты неровный: ±35 % от среднего.
    const spread = (rand() - 0.5) * 0.7;
    const u = Math.min(
      0.9995,
      Math.max(0.0005, (index + 0.5 + spread) / spec.density),
    );
    particles.push({
      u,
      // Треугольное распределение: основная масса у оси, края мягкие.
      cross: (rand() + rand() + rand()) / 1.5 - 1,
      driftPhase: rand() * TAU,
      radius: spec.minRadius + rand() * (spec.maxRadius - spec.minRadius),
      weight: 0.55 + rand() * 0.35,
    });
  }
  return particles;
}

/** Одна лента по спецификации — общая для ветра и пыльцы. */
export function createRibbon(
  spec: RibbonSpec,
  rand: RandomSource,
): WindRibbon {
  return {
    offset: spec.offset,
    amplitude: spec.amplitude,
    periods: spec.periods,
    phase: spec.phase,
    length: spec.length,
    halfWidth: spec.halfWidth,
    coreAlpha: spec.coreAlpha,
    haloAlpha: spec.haloAlpha,
    breathPhase: spec.breathPhase,
    breathPeriod: spec.breathPeriod,
    particles: createParticles(spec, rand),
  };
}

/**
 * Ленты ветра: 2–4 штуки, каждая пересекает экран целиком, у каждой своя
 * кривизна, фаза, ширина и «дыхание».
 */
export function createRibbons(options: RibbonOptions): WindRibbon[] {
  const { width, height, bearingDeg } = options;
  const rand = options.rand ?? Math.random;
  const count = Math.max(
    RIBBON_MIN_COUNT,
    Math.min(RIBBON_MAX_COUNT, Math.round(options.count)),
  );
  const diagonal = Math.hypot(width, height);
  const shortAxis = Math.min(width, height);
  const ribbons: WindRibbon[] = [];
  for (let index = 0; index < count; index += 1) {
    const lane = (index + 0.5) / count - 0.5;
    const offset =
      lane * shortAxis * 0.55 * (0.8 + rand() * 0.4) + (rand() - 0.5) * 10;
    ribbons.push(
      createRibbon(
        {
          offset,
          amplitude:
            RIBBON_AMPLITUDE_MIN +
            rand() * (RIBBON_AMPLITUDE_MAX - RIBBON_AMPLITUDE_MIN),
          periods:
            RIBBON_PERIODS_MIN +
            rand() * (RIBBON_PERIODS_MAX - RIBBON_PERIODS_MIN),
          phase: rand() * TAU,
          // Лента длиннее 0,6 диагонали: пересекает экран целиком.
          length: diagonal * (0.7 + rand() * 0.25),
          halfWidth:
            RIBBON_HALF_WIDTH_MIN +
            rand() * (RIBBON_HALF_WIDTH_MAX - RIBBON_HALF_WIDTH_MIN),
          // Ядро 0,55–0,90, ореол 0,10–0,18 — на каждую ленту своё.
          coreAlpha: 0.55 + rand() * 0.35,
          haloAlpha: 0.1 + rand() * 0.08,
          breathPhase: rand() * TAU,
          breathPeriod:
            RIBBON_BREATH_PERIOD_MIN +
            rand() * (RIBBON_BREATH_PERIOD_MAX - RIBBON_BREATH_PERIOD_MIN),
          density: Math.round(
            RIBBON_DENSITY_MIN +
              rand() * (RIBBON_DENSITY_MAX - RIBBON_DENSITY_MIN),
          ),
          minRadius: RIBBON_RADIUS_MIN,
          maxRadius: RIBBON_RADIUS_MAX,
        },
        rand,
      ),
    );
  }
  return ribbons;
}

/** Всего точек во всех лентах — для атрибута `data-atmosphere-particles`. */
export function streamParticleTotal(
  ribbons: readonly WindRibbon[],
): number {
  let total = 0;
  for (const ribbon of ribbons) total += ribbon.particles.length;
  return total;
}

export type RibbonDot = {
  x: number;
  y: number;
  radius: number;
  /** Яркость ядра 0…1 с учётом растворения концов. */
  alpha: number;
};

export type RibbonDotOptions = {
  bearingDeg: number;
  /** Точка привязки ленты на экране (центр экрана или очаг парка). */
  anchorX: number;
  anchorY: number;
  timeSec: number;
  speedPx: number;
};

/**
 * Точки ленты в экранных координатах. Частицы едут вдоль кривой: их положение
 * u смещается на пройденный путь, концы гаснут по smoothstep.
 */
export function ribbonDots(
  ribbon: WindRibbon,
  options: RibbonDotOptions,
): RibbonDot[] {
  const { bearingDeg, anchorX, anchorY, timeSec, speedPx } = options;
  const rad = toRadians(bearingDeg);
  const dirX = Math.sin(rad);
  const dirY = -Math.cos(rad);
  const perpX = Math.cos(rad);
  const perpY = Math.sin(rad);
  const flow = (timeSec * speedPx) / Math.max(1, ribbon.length);
  const dots: RibbonDot[] = [];

  for (const particle of ribbon.particles) {
    const u = (particle.u + flow) % 1;
    const edge = ribbonEdgeFade(u);
    if (edge <= 0.002) continue;
    const along = (u - 0.5) * ribbon.length;
    const axis = ribbonAxis(ribbon, u, timeSec);
    const sway = Math.sin(timeSec * 0.8 + particle.driftPhase) * 0.12;
    const lateral =
      ribbon.offset + axis + (particle.cross + sway) * ribbon.halfWidth;
    dots.push({
      x: anchorX + dirX * along + perpX * lateral,
      y: anchorY + dirY * along + perpY * lateral,
      radius: particle.radius * (0.6 + 0.4 * edge),
      alpha: particle.weight * edge,
    });
  }
  return dots;
}
