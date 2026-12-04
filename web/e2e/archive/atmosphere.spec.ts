// АРХИВ: тесты страницы v1 на корне. Корень отдаёт v2 (03.12.2026). Не запускается, см. docs/DECISIONS.md.
import { test, expect, type Page } from "@playwright/test";
import {
  DUST_ALPHA_MAX,
  DUST_ALPHA_MIN,
  DUST_COLORS,
  DUST_MAX_SOURCES,
  dustCentroid,
  dustTrail,
  nearestDustSpots,
} from "../../app/atmosphere/dust";
import {
  createFog,
  createSnow,
  flightVector,
  rainCount,
  rainSpeedPx,
  rainStreakLengthPx,
  SNOW_BUCKETS,
  snowAlphaProfile,
  snowCount,
  snowSpeedPx,
  snowSwayPx,
} from "../../app/atmosphere/precip";
import {
  POLLEN_COLORS,
  POLLEN_MAX_SOURCES,
  POLLEN_RIBBON_LENGTH_MAX,
  POLLEN_RIBBON_LENGTH_MIN,
  createPollenRibbon,
  isPollenSeason,
  pollenAlphaProfile,
  pollenMonth,
} from "../../app/atmosphere/pollen";
import { nearestSpots } from "../../app/atmosphere/trail";
import { skyState } from "../../app/atmosphere/sky";
import {
  RIBBON_AMPLITUDE_MAX,
  RIBBON_AMPLITUDE_MIN,
  RIBBON_DENSITY_MAX,
  RIBBON_DENSITY_MIN,
  RIBBON_HALF_WIDTH_MAX,
  RIBBON_HALF_WIDTH_MIN,
  RIBBON_PERIODS_MAX,
  RIBBON_PERIODS_MIN,
  RIBBON_RADIUS_MAX,
  RIBBON_RADIUS_MIN,
  createRibbons,
  ribbonAlphaProfile,
  ribbonCurvature,
  ribbonInflections,
  seededRandom,
  streamRandom,
} from "../../app/atmosphere/streams";
import {
  ATMOSPHERE_PALETTE,
  WIND_COLOR,
  flightBearingDeg,
  streamCount,
  streamSpeedPx,
} from "../../app/atmosphere/wind";

// Слой «Поток ветра»: чистые числа (ветер, небо, осадки, пыль) + UI-проверки
// канваса. Погода мокается на уровне сети — как в weather.spec.ts.
const API = "https://api.open-meteo.com/**";

type MockWeather = {
  code?: number;
  temperature?: number;
  wind?: number;
  direction?: number;
  precipitation?: number;
};

async function mockWeather(
  page: Page,
  options: MockWeather = {},
): Promise<void> {
  const payload = {
    latitude: 55.7558,
    longitude: 37.6173,
    timezone: "Europe/Moscow",
    current: {
      time: "2026-11-27T11:00",
      temperature_2m: options.temperature ?? 3.2,
      wind_speed_10m: options.wind ?? 6,
      wind_direction_10m: options.direction ?? 210,
      precipitation: options.precipitation ?? 0.4,
      weather_code: options.code,
    },
  };
  // Один маршрут на страницу: повторная установка не должна оставлять старый.
  await page.unroute(API).catch(() => {});
  await page.route(API, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(payload),
    }),
  );
}

type Rgb = { r: number; g: number; b: number };

function hexToRgb(hex: string): Rgb {
  const value = hex.replace("#", "");
  return {
    r: parseInt(value.slice(0, 2), 16),
    g: parseInt(value.slice(2, 4), 16),
    b: parseInt(value.slice(4, 6), 16),
  };
}

/** Относительная яркость sRGB — для сравнения «приглушённости» тем. */
function luminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/** Угол вектора в экранных координатах: 0° — вверх, 90° — вправо. */
function screenAngle(dx: number, dy: number): number {
  return ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;
}

function angleDiff(a: number, b: number): number {
  return Math.abs(((a - b + 540) % 360) - 180);
}

/**
 * Кадр пыльцы в reduce-режиме (детерминированный статичный кадр) — чтобы MAD
 * мерил пыльцу, а не случайную фазу анимации.
 */
async function pollenFrame(
  page: Page,
  query: string,
  requirePollen: boolean,
): Promise<Buffer> {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.unroute(API).catch(() => {});
  await mockWeather(page, { code: 0, precipitation: 0 });
  await page.goto(`./${query}`);
  await expect(page.locator('[data-atmosphere="1"]')).toBeVisible();
  await page
    .waitForFunction(
      () => {
        const map = (
          window as unknown as {
            __map?: { loaded?: () => boolean; areTilesLoaded?: () => boolean };
          }
        ).__map;
        return Boolean(map && map.loaded?.() && map.areTilesLoaded?.());
      },
      { timeout: 25_000 },
    )
    .catch(() => {});
  // Камера — у Патриарших прудов: там в кадре несколько парков, пыльца видна.
  await page.evaluate(() => {
    const map = (
      window as unknown as {
        __map?: { jumpTo?: (options: unknown) => void };
      }
    ).__map;
    map?.jumpTo?.({ center: [37.5925, 55.7635], zoom: 15.6 });
  });
  await page.waitForTimeout(900);
  await expect(page.locator(".bg-splash")).toHaveCount(0);
  if (requirePollen) {
    await expect
      .poll(() => pollenCount(page), {
        timeout: 30_000,
        message: "пыльца появилась у парков",
      })
      .toBeGreaterThanOrEqual(1);
  }
  await page.waitForTimeout(500);
  return page.screenshot({ fullPage: false });
}

/** Жёлтые пиксели кадра: R ≥ 200, G ≥ 150, B ≤ 140 (не белый, не голубой). */
async function countYellowPixels(page: Page, buffer: Buffer): Promise<number> {
  return page.evaluate(async (data: string) => {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = reject;
      element.src = data;
    });
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return 0;
    ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
    let count = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      if (
        pixels[index] >= 200 &&
        pixels[index + 1] >= 150 &&
        pixels[index + 2] <= 140
      ) {
        count += 1;
      }
    }
    return count;
  }, `data:image/png;base64,${buffer.toString("base64")}`);
}

/** Сколько очагов пыльцы на канвасе (атрибут слоя). */
function pollenCount(page: Page): Promise<number> {
  return page.evaluate(() =>
    Number(
      document
        .querySelector('[data-atmosphere="1"]')
        ?.getAttribute("data-atmosphere-pollen") ?? 0,
    ),
  );
}

function streamScene() {
  const width = 390;
  const height = 844;
  const bearing = flightBearingDeg(210); // 30°
  const count = streamCount(3); // 3 ленты
  const ribbons = createRibbons({
    count,
    width,
    height,
    bearingDeg: bearing,
    rand: streamRandom(count),
  });
  return { width, height, bearing, count, ribbons };
}

async function openAtmosphere(
  page: Page,
  options: MockWeather = {},
  query = "",
) {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockWeather(page, options);
  await page.goto(`./${query}`);
  const canvas = page.locator('[data-atmosphere="1"]');
  await expect(canvas).toBeVisible();
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          Number(
            document
              .querySelector('[data-atmosphere="1"]')
              ?.getAttribute("data-atmosphere-particles") ?? 0,
          ),
        ),
      { timeout: 20_000 },
    )
    .toBeGreaterThan(0);
  return canvas;
}

/**
 * Кадр состояния при одной камере, теме и времени (как в D4): ждём, пока
 * карта и тайлы устоятся, затем снимаем весь экран.
 */
async function skyShot(page: Page, options: MockWeather): Promise<Buffer> {
  await page.setViewportSize({ width: 390, height: 844 });
  // Кадры снимаем в reduce-режиме: слой рисует один детерминированный кадр,
  // поэтому MAD меряет состояние неба, а не случайную фазу анимации.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.unroute(API).catch(() => {});
  await mockWeather(page, options);
  await page.goto("./?theme=light");
  await expect(page.locator('[data-atmosphere="1"]')).toBeVisible();
  await page
    .waitForFunction(
      () => {
        const map = (
          window as unknown as {
            __map?: { loaded?: () => boolean; areTilesLoaded?: () => boolean };
          }
        ).__map;
        return Boolean(
          map && map.loaded?.() && map.areTilesLoaded?.(),
        );
      },
      { timeout: 25_000 },
    )
    .catch(() => {});
  await expect(page.locator(".bg-splash")).toHaveCount(0);
  await page.waitForTimeout(800);
  return page.screenshot({ fullPage: false });
}

/**
 * MAD двух кадров (средняя абсолютная разница по каналам, 0–255) и средняя
 * яркость. Считаем в canvas страницы — без новых зависимостей. Сравниваем
 * «зону карты» (без панелей и плашек), а яркость проверяем по всему кадру.
 */
type FrameStats = {
  mad: number;
  meanFirst: number;
  meanSecond: number;
  madFull: number;
  meanFirstFull: number;
  meanSecondFull: number;
};

const MAP_ZONE = { x: 175, y: 120, width: 200, height: 460 };

async function frameDiff(
  page: Page,
  first: Buffer,
  second: Buffer,
): Promise<FrameStats> {
  return page.evaluate(
    async ({ firstData, secondData, zone }) => {
      const load = (source: string) =>
        new Promise<HTMLImageElement>((resolve, reject) => {
          const image = new Image();
          image.onload = () => resolve(image);
          image.onerror = reject;
          image.src = source;
        });
      const [a, b] = await Promise.all([load(firstData), load(secondData)]);
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) {
        return {
          mad: 0,
          meanFirst: 0,
          meanSecond: 0,
          madFull: 0,
          meanFirstFull: 0,
          meanSecondFull: 0,
        };
      }

      const measure = (
        sourceA: HTMLImageElement,
        sourceB: HTMLImageElement,
        area: { x: number; y: number; width: number; height: number },
      ) => {
        canvas.width = area.width;
        canvas.height = area.height;
        ctx.drawImage(
          sourceA,
          area.x,
          area.y,
          area.width,
          area.height,
          0,
          0,
          area.width,
          area.height,
        );
        const pixelsA = ctx.getImageData(0, 0, area.width, area.height).data;
        ctx.clearRect(0, 0, area.width, area.height);
        ctx.drawImage(
          sourceB,
          area.x,
          area.y,
          area.width,
          area.height,
          0,
          0,
          area.width,
          area.height,
        );
        const pixelsB = ctx.getImageData(0, 0, area.width, area.height).data;
        let diff = 0;
        let sumA = 0;
        let sumB = 0;
        let count = 0;
        for (let index = 0; index < pixelsA.length; index += 4) {
          for (let channel = 0; channel < 3; channel += 1) {
            diff += Math.abs(
              pixelsA[index + channel] - pixelsB[index + channel],
            );
            sumA += pixelsA[index + channel];
            sumB += pixelsB[index + channel];
            count += 1;
          }
        }
        return {
          mad: diff / count,
          meanFirst: sumA / count,
          meanSecond: sumB / count,
        };
      };

      const zoneStats = measure(a, b, zone);
      const fullStats = measure(a, b, {
        x: 0,
        y: 0,
        width: a.width,
        height: a.height,
      });
      return {
        mad: zoneStats.mad,
        meanFirst: zoneStats.meanFirst,
        meanSecond: zoneStats.meanSecond,
        madFull: fullStats.mad,
        meanFirstFull: fullStats.meanFirst,
        meanSecondFull: fullStats.meanSecond,
      };
    },
    {
      firstData: `data:image/png;base64,${first.toString("base64")}`,
      secondData: `data:image/png;base64,${second.toString("base64")}`,
      zone: MAP_ZONE,
    },
  );
}

test("Атмосфера: скорость потока 12 + 7.5·v, азимут полёта обратен метео", () => {
  expect(streamSpeedPx(0)).toBeCloseTo(12, 6);
  expect(streamSpeedPx(5)).toBeCloseTo(49.5, 6);
  expect(streamSpeedPx(10)).toBeCloseTo(87, 6);
  expect(flightBearingDeg(210)).toBeCloseTo(30, 6);
  expect(flightBearingDeg(0)).toBeCloseTo(180, 6);
  expect(flightBearingDeg(90)).toBeCloseTo(270, 6);
  expect(flightBearingDeg(270)).toBeCloseTo(90, 6);
  expect(flightBearingDeg(-10)).toBeCloseTo(170, 6);
  expect(flightBearingDeg(180)).toBeCloseTo(0, 6);
});

test("Атмосфера: струй 2–4, при слабом ветре две, при сильном четыре", () => {
  expect(streamCount(0)).toBe(2);
  expect(streamCount(2)).toBe(2);
  expect(streamCount(10)).toBe(4);
  expect(streamCount(30)).toBe(4);
  for (let windMs = 0; windMs <= 40; windMs += 0.5) {
    expect(streamCount(windMs)).toBeGreaterThanOrEqual(2);
    expect(streamCount(windMs)).toBeLessThanOrEqual(4);
  }
});

test("Атмосфера: палитра — лазурная днём, холоднее и приглушённее ночью", () => {
  const day = ATMOSPHERE_PALETTE.light;
  const night = ATMOSPHERE_PALETTE.dark;
  expect(day.wind.toLowerCase()).toBe(WIND_COLOR);
  expect(WIND_COLOR).toBe("#7fd3ff");
  expect(night.wind.toLowerCase()).not.toBe(day.wind.toLowerCase());
  expect(luminance(night.wind)).toBeLessThan(luminance(day.wind));
  for (const color of [day.wind, night.wind]) {
    const { r, g, b } = hexToRgb(color);
    expect(b).toBeGreaterThan(g);
    expect(b).toBeGreaterThan(r);
  }
});

test("Ленты ветра: S-кривая, длина ≥0,6 диагонали, ≥2 перегиба", () => {
  const { width, height, ribbons } = streamScene();
  const diagonal = Math.hypot(width, height);
  expect(ribbons.length).toBeGreaterThanOrEqual(2);
  expect(ribbons.length).toBeLessThanOrEqual(4);
  let maxCurvature = 0;
  for (const ribbon of ribbons) {
    expect(ribbon.length).toBeGreaterThanOrEqual(0.6 * diagonal);
    expect(ribbon.amplitude).toBeGreaterThanOrEqual(RIBBON_AMPLITUDE_MIN);
    expect(ribbon.amplitude).toBeLessThanOrEqual(RIBBON_AMPLITUDE_MAX);
    expect(ribbon.periods).toBeGreaterThanOrEqual(RIBBON_PERIODS_MIN);
    expect(ribbon.periods).toBeLessThanOrEqual(RIBBON_PERIODS_MAX);
    maxCurvature = Math.max(maxCurvature, ribbonCurvature(ribbon));
    // S, а не дуга: знак кривизны меняется не меньше двух раз.
    expect(ribbonInflections(ribbon)).toBeGreaterThanOrEqual(2);
  }
  // Хотя бы одна лента отклоняется от прямой на 30 px и больше.
  expect(maxCurvature).toBeGreaterThanOrEqual(30);
});

test("Ленты: ширина ≤22 px, 180–260 точек, радиусы 0,8–2,6, профиль монотонен", () => {
  const { ribbons } = streamScene();
  for (const ribbon of ribbons) {
    expect(ribbon.halfWidth).toBeGreaterThanOrEqual(RIBBON_HALF_WIDTH_MIN);
    expect(ribbon.halfWidth).toBeLessThanOrEqual(RIBBON_HALF_WIDTH_MAX);
    expect(ribbon.particles.length).toBeGreaterThanOrEqual(RIBBON_DENSITY_MIN);
    expect(ribbon.particles.length).toBeLessThanOrEqual(RIBBON_DENSITY_MAX);
    let outside = 0;
    for (const particle of ribbon.particles) {
      expect(particle.radius).toBeGreaterThanOrEqual(RIBBON_RADIUS_MIN);
      expect(particle.radius).toBeLessThanOrEqual(RIBBON_RADIUS_MAX);
      if (Math.abs(particle.cross) * ribbon.halfWidth > 22) outside += 1;
    }
    // 95 % частиц — в полосе ≤ 22 px от осевой.
    expect(outside / ribbon.particles.length).toBeLessThanOrEqual(0.05);
  }
  // Профиль альфы спрайта ленты монотонно убывает к краю (6 замеров).
  const fractions = [0, 0.2, 0.4, 0.6, 0.8, 1];
  const alphas = fractions.map((fraction) => ribbonAlphaProfile(fraction));
  for (let index = 1; index < alphas.length; index += 1) {
    expect(alphas[index]).toBeLessThanOrEqual(alphas[index - 1] + 0.01);
  }
  expect(alphas[0]).toBeGreaterThanOrEqual(0.9);
  expect(alphas[alphas.length - 1]).toBeLessThanOrEqual(0.01);
});

test("Небо: код WMO и температура дают clear / rain / snow / fog", () => {
  expect(skyState({ weatherCode: 0, temperatureC: 3 })).toBe("clear");
  expect(skyState({ weatherCode: 1, temperatureC: 3 })).toBe("clear");
  expect(skyState({ weatherCode: 3, temperatureC: 3 })).toBe("clear");
  expect(skyState({ weatherCode: 61, temperatureC: 3 })).toBe("rain");
  expect(skyState({ weatherCode: 80, temperatureC: 2 })).toBe("rain");
  expect(skyState({ weatherCode: 51, temperatureC: 0.2 })).toBe("snow");
  expect(skyState({ weatherCode: 71, temperatureC: 3 })).toBe("snow");
  expect(skyState({ weatherCode: 85, temperatureC: -4 })).toBe("snow");
  expect(skyState({ weatherCode: 45, temperatureC: 3 })).toBe("fog");
  expect(skyState({ weatherCode: 48, temperatureC: -5 })).toBe("fog");
  expect(skyState({ weatherCode: null, temperatureC: 3 })).toBe("clear");
  expect(skyState(null)).toBe("clear");
});

test("Дождь: ≥250 капель, штрих строго по ветру, скорость ≥380 px/с", () => {
  expect(rainCount(390, 844)).toBeGreaterThanOrEqual(250);
  // Наклон штриха = азимут полёта ветра (допуск 3°).
  const bearing = flightBearingDeg(210);
  const { dx, dy } = flightVector(bearing);
  expect(angleDiff(screenAngle(dx, dy), bearing)).toBeLessThanOrEqual(3);
  // Скорость: 380–520 px/с плюс снос ветром — всегда ≥ 380.
  expect(rainSpeedPx(0, 0)).toBeGreaterThanOrEqual(380);
  expect(rainSpeedPx(3, 0)).toBeGreaterThanOrEqual(380);
  expect(rainSpeedPx(3, 1)).toBeGreaterThanOrEqual(rainSpeedPx(3, 0));
  // Длина штриха растёт с силой ветра.
  expect(rainStreakLengthPx(10)).toBeGreaterThan(rainStreakLengthPx(0));
});

test("Снег: медленный (≤110 px/с), качается ±8 px, ≥400 снежинок", () => {
  expect(snowCount(390, 844)).toBeGreaterThanOrEqual(400);
  expect(snowSpeedPx(1)).toBeLessThanOrEqual(110);
  expect(snowSpeedPx(0)).toBeGreaterThanOrEqual(70);
  const flakes = createSnow({ width: 390, height: 844, rand: seededRandom(5) });
  expect(flakes.length).toBeGreaterThanOrEqual(400);
  const buckets = [0, 0, 0];
  for (const flake of flakes) {
    const spec = SNOW_BUCKETS[flake.bucket];
    expect(flake.radius).toBeGreaterThanOrEqual(spec.minRadius);
    expect(flake.radius).toBeLessThanOrEqual(spec.maxRadius);
    expect(flake.alpha).toBeGreaterThanOrEqual(0.85);
    expect(flake.alpha).toBeLessThanOrEqual(1);
    buckets[flake.bucket] += 1;
  }
  // Крупных ~15 %, мелких ~50 % (с допуском на выборку).
  const smallShare = buckets[0] / flakes.length;
  const largeShare = buckets[2] / flakes.length;
  expect(smallShare).toBeGreaterThanOrEqual(0.4);
  expect(smallShare).toBeLessThanOrEqual(0.6);
  expect(largeShare).toBeGreaterThanOrEqual(0.08);
  expect(largeShare).toBeLessThanOrEqual(0.22);

  const flake = flakes[0];
  const swayA = snowSwayPx(flake, 0);
  const swayB = snowSwayPx(flake, 1.3);
  expect(swayA).not.toBe(swayB);
  expect(Math.abs(swayA)).toBeLessThanOrEqual(8);
  expect(Math.abs(swayB)).toBeLessThanOrEqual(8);
});

test("Снег: профиль альфы монотонно убывает к краю — без кольца", () => {
  // Шесть замеров по радиусу: 0, 0,2, 0,4, 0,6, 0,8, 1,0 доли.
  const fractions = [0, 0.2, 0.4, 0.6, 0.8, 1];
  const alphas = fractions.map((fraction) => snowAlphaProfile(fraction));
  for (let index = 1; index < alphas.length; index += 1) {
    // Каждое следующее значение не больше предыдущего (+0,01 на шум).
    expect(alphas[index]).toBeLessThanOrEqual(alphas[index - 1] + 0.01);
  }
  // Ядро почти белое и непрозрачное, край полностью прозрачный.
  expect(alphas[0]).toBeGreaterThanOrEqual(0.9);
  expect(alphas[alphas.length - 1]).toBeLessThanOrEqual(0.01);
  expect(alphas[2]).toBeGreaterThan(0.4);
  expect(alphas[2]).toBeLessThan(0.8);
});

test("Туман: 6–9 клочьев радиусом 60–140 px, альфа 0,18–0,40", () => {
  const puffs = createFog({ width: 390, height: 844, rand: seededRandom(9) });
  expect(puffs.length).toBeGreaterThanOrEqual(6);
  expect(puffs.length).toBeLessThanOrEqual(9);
  for (const puff of puffs) {
    expect(puff.radius).toBeGreaterThanOrEqual(60);
    expect(puff.radius).toBeLessThanOrEqual(140);
    expect(puff.alpha).toBeGreaterThanOrEqual(0.18);
    expect(puff.alpha).toBeLessThanOrEqual(0.4);
  }
});

test("Пыль: ≤6 очагов, шлейф по ветру, цвет #ff6b52", () => {
  const spots = Array.from({ length: 10 }, (_, index) => ({
    x: index * 100,
    y: 400,
  }));
  const nearest = nearestDustSpots(spots, 500, 400);
  expect(nearest).toHaveLength(DUST_MAX_SOURCES);
  expect(nearest).toHaveLength(6);

  const bearing = flightBearingDeg(210);
  const trail = dustTrail({
    x: 200,
    y: 400,
    windDirectionFrom: 210,
    rand: seededRandom(42),
    timeSec: 0,
  });
  expect(trail.points.length).toBeGreaterThanOrEqual(12);
  expect(trail.points.length).toBeLessThanOrEqual(20);
  for (const point of trail.points) {
    expect(point.alpha).toBeGreaterThanOrEqual(DUST_ALPHA_MIN - 0.001);
    expect(point.alpha).toBeLessThanOrEqual(DUST_ALPHA_MAX + 0.001);
  }
  const { dx, dy } = dustCentroid(trail, 200, 400);
  expect(angleDiff(screenAngle(dx, dy), bearing)).toBeLessThanOrEqual(10);
  expect(DUST_COLORS.light).toBe("#ff6b52");
  expect(DUST_COLORS.dark).toBe("#e8604a");
});

test("Пыльца: сезон апрель–сентябрь, оверрайд месяца для проверок", () => {
  expect(isPollenSeason(3)).toBe(false);
  expect(isPollenSeason(4)).toBe(true);
  expect(isPollenSeason(9)).toBe(true);
  expect(isPollenSeason(10)).toBe(false);
  expect(pollenMonth("?month=7")).toBe(7);
  const real = pollenMonth("");
  expect(real).toBeGreaterThanOrEqual(1);
  expect(real).toBeLessThanOrEqual(12);
  // Некорректный оверрайд не ломает сезон: берётся реальный месяц.
  expect(pollenMonth("?month=13")).toBe(real);
});

test("Пыльца: короткая лента 0,4–0,7 диагонали, жёлтая, профиль монотонен", () => {
  const diagonal = Math.hypot(390, 844);
  const ribbon = createPollenRibbon({ diagonal, rand: seededRandom(77) });
  const share = ribbon.length / diagonal;
  expect(share).toBeGreaterThanOrEqual(POLLEN_RIBBON_LENGTH_MIN);
  expect(share).toBeLessThanOrEqual(POLLEN_RIBBON_LENGTH_MAX);
  // Та же геометрия, что у ветра: S-кривая и ядро/ореол.
  expect(ribbon.particles.length).toBeGreaterThanOrEqual(140);
  expect(ribbon.particles.length).toBeLessThanOrEqual(190);
  expect(POLLEN_COLORS.light).toBe("#ffd166");
  expect(POLLEN_COLORS.dark).toBe("#e8b84f");
  // Профиль альфы спрайта пыльцы монотонно убывает к краю (6 замеров).
  const fractions = [0, 0.2, 0.4, 0.6, 0.8, 1];
  const alphas = fractions.map((fraction) => pollenAlphaProfile(fraction));
  for (let index = 1; index < alphas.length; index += 1) {
    expect(alphas[index]).toBeLessThanOrEqual(alphas[index - 1] + 0.01);
  }
  expect(alphas[0]).toBeGreaterThanOrEqual(0.9);
  expect(alphas[alphas.length - 1]).toBeLessThanOrEqual(0.01);
});

test("Пыльца: не больше пяти очагов в кадре", () => {
  const spots = Array.from({ length: 12 }, (_, index) => ({
    x: index * 60,
    y: 400,
  }));
  expect(nearestSpots(spots, 360, 400, POLLEN_MAX_SOURCES)).toHaveLength(5);
});

test.describe("Атмосфера: поток частиц на карте", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("на 390×844 есть канвас с частицами, стрелок нет, клики не перехвачены", async ({
    page,
  }) => {
    const canvas = await openAtmosphere(page, { code: 0, wind: 6 });

    expect(await canvas.getAttribute("data-atmosphere-particles")).not.toBeNull();
    expect(await canvas.getAttribute("data-atmosphere-sky")).toBe("clear");

    const streams = Number(
      await canvas.getAttribute("data-atmosphere-streams"),
    );
    expect(streams).toBeGreaterThanOrEqual(2);
    expect(streams).toBeLessThanOrEqual(4);
    expect(
      Number(await canvas.getAttribute("data-atmosphere-bearing")),
    ).toBeCloseTo(30, 5);

    // Symbol-слоёв стрелок больше нет в стиле карты (ветер и пыль).
    const hasMap = await page.evaluate(() =>
      Boolean((window as unknown as { __map?: unknown }).__map),
    );
    if (hasMap) {
      type StyleMap = {
        getStyle?: () => { layers?: { id: string }[] } | undefined;
      };
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const map = (window as unknown as { __map?: StyleMap }).__map;
              return (map?.getStyle?.()?.layers ?? []).length;
            }),
          { timeout: 20_000, message: "стиль карты загружен" },
        )
        .toBeGreaterThan(0);
      const layerIds = await page.evaluate(() => {
        const map = (window as unknown as { __map?: StyleMap }).__map;
        return (map?.getStyle?.()?.layers ?? []).map((layer) => layer.id);
      });
      expect(layerIds).not.toContain("weather-wind-arrows");
      expect(layerIds).not.toContain("shadows-dust-arrows");
    }

    // Канвас не перехватывает клики: под точкой видимого контрола — сам контрол.
    // D1 (28.11): на 390 px колонка чипов свёрнута в пилюлю «Слои», поэтому тот
    // же смысл проверяем на пилюле — клик доходит до кнопки интерфейса, а не до
    // канваса частиц.
    await expect(page.locator(".bg-splash")).toHaveCount(0);
    const control = page.getByRole("button", { name: /Слои/ }).first();
    await expect(control).toBeVisible();
    const box = await control.boundingBox();
    expect(box).not.toBeNull();
    const hit = await page.evaluate(
      ({ x, y }) => {
        const element = document.elementFromPoint(x, y);
        const overlay = document.querySelector('[data-atmosphere="1"]');
        return {
          inChip: Boolean(element?.closest("label, button")),
          isAtmosphere: Boolean(element?.closest('[data-atmosphere="1"]')),
          pointerEvents: overlay
            ? getComputedStyle(overlay).pointerEvents
            : null,
        };
      },
      {
        x: (box?.x ?? 0) + (box?.width ?? 0) / 2,
        y: (box?.y ?? 0) + (box?.height ?? 0) / 2,
      },
    );
    expect(hit.pointerEvents).toBe("none");
    expect(hit.isAtmosphere).toBe(false);
    expect(hit.inChip).toBe(true);
  });

  test("дождь: ≥250 частиц, штрих по ветру, струи гаснут до 0,3", async ({
    page,
  }) => {
    const canvas = await openAtmosphere(page, {
      code: 61,
      temperature: 3.2,
      wind: 3,
    });
    await expect(canvas).toHaveAttribute("data-atmosphere-sky", "rain");
    expect(
      Number(await canvas.getAttribute("data-atmosphere-precip")),
    ).toBeGreaterThanOrEqual(250);
    expect(
      Number(await canvas.getAttribute("data-atmosphere-rain-speed")),
    ).toBeGreaterThanOrEqual(380);
    expect(
      Number(await canvas.getAttribute("data-atmosphere-rain-bearing")),
    ).toBeCloseTo(
      Number(await canvas.getAttribute("data-atmosphere-bearing")),
      0,
    );
    await page.waitForTimeout(600);
    expect(
      Number(await canvas.getAttribute("data-atmosphere-stream-opacity")),
    ).toBeLessThanOrEqual(0.3);
  });

  test("снег: ≥400 частиц, падение ≤110 px/с", async ({ page }) => {
    const canvas = await openAtmosphere(page, {
      code: 71,
      temperature: -3,
      wind: 3,
    });
    await expect(canvas).toHaveAttribute("data-atmosphere-sky", "snow");
    expect(
      Number(await canvas.getAttribute("data-atmosphere-precip")),
    ).toBeGreaterThanOrEqual(400);
    expect(
      Number(await canvas.getAttribute("data-atmosphere-snow-speed")),
    ).toBeLessThanOrEqual(110);
  });

  test("туман: осадков 0, 6–9 клочьев, альфа ≤0,40, струи гаснут", async ({
    page,
  }) => {
    const canvas = await openAtmosphere(page, { code: 45, wind: 3 });
    await expect(canvas).toHaveAttribute("data-atmosphere-sky", "fog");
    expect(Number(await canvas.getAttribute("data-atmosphere-precip"))).toBe(0);
    const puffs = Number(
      await canvas.getAttribute("data-atmosphere-fog-puffs"),
    );
    expect(puffs).toBeGreaterThanOrEqual(6);
    expect(puffs).toBeLessThanOrEqual(9);
    expect(
      Number(await canvas.getAttribute("data-atmosphere-fog-alpha")),
    ).toBeLessThanOrEqual(0.4);
    await page.waitForTimeout(600);
    expect(
      Number(await canvas.getAttribute("data-atmosphere-stream-opacity")),
    ).toBe(0);
  });

  test("ясно: 0 осадков, струи на месте", async ({ page }) => {
    const canvas = await openAtmosphere(page, { code: 0, wind: 3 });
    await expect(canvas).toHaveAttribute("data-atmosphere-sky", "clear");
    expect(Number(await canvas.getAttribute("data-atmosphere-precip"))).toBe(0);
    expect(
      Number(await canvas.getAttribute("data-atmosphere-streams")),
    ).toBeGreaterThanOrEqual(2);
  });

  test("кадр: туман виден — MAD ≥5, яркость растёт ≤18/255", async ({
    page,
  }) => {
    const clear = await skyShot(page, { code: 0, precipitation: 0 });
    const fog = await skyShot(page, { code: 45, precipitation: 0 });
    const stats = await frameDiff(page, clear, fog);
    console.log(`MAD fog ${JSON.stringify(stats)}`);
    // Туман — видимость, а не засветка: кадр заметно отличается, но не белеет.
    expect(stats.mad).toBeGreaterThanOrEqual(5);
    expect(stats.meanSecondFull - stats.meanFirstFull).toBeLessThanOrEqual(18);
  });

  test("кадр: снег виден — MAD ≥4", async ({ page }) => {
    const clear = await skyShot(page, { code: 0, precipitation: 0 });
    const snow = await skyShot(page, {
      code: 71,
      temperature: -3,
      precipitation: 0.4,
    });
    const stats = await frameDiff(page, clear, snow);
    console.log(`MAD snow ${JSON.stringify(stats)}`);
    expect(stats.mad).toBeGreaterThanOrEqual(4);
  });

  test("кадр: дождь виден — MAD ≥6", async ({ page }) => {
    const clear = await skyShot(page, { code: 0, precipitation: 0 });
    const rain = await skyShot(page, { code: 61, precipitation: 0.4 });
    const stats = await frameDiff(page, clear, rain);
    console.log(`MAD rain ${JSON.stringify(stats)}`);
    expect(stats.mad).toBeGreaterThanOrEqual(6);
  });

  test("пыльца: ?month=7 — 1–5 очагов, жёлтые ленты, цвет #ffd166", async ({
    page,
  }) => {
    const canvas = await openAtmosphere(
      page,
      { code: 0, precipitation: 0 },
      "?month=7&theme=light",
    );
    await expect(canvas).toHaveAttribute("data-atmosphere-pollen-season", "1");
    await expect
      .poll(() => pollenCount(page), {
        timeout: 30_000,
        message: "пыльца появилась у парков",
      })
      .toBeGreaterThanOrEqual(1);
    const count = Number(
      await canvas.getAttribute("data-atmosphere-pollen"),
    );
    expect(count).toBeLessThanOrEqual(5);
    const points = Number(
      await canvas.getAttribute("data-atmosphere-pollen-points"),
    );
    expect(points / count).toBeGreaterThanOrEqual(50);
    expect(points / count).toBeLessThanOrEqual(200);
    expect(await canvas.getAttribute("data-atmosphere-pollen-color")).toBe(
      "#ffd166",
    );
  });

  test("пыльца: ?month=11 — частиц нет, дождь работает", async ({ page }) => {
    const canvas = await openAtmosphere(
      page,
      { code: 61, precipitation: 0.4 },
      "?month=11&theme=light",
    );
    await expect(canvas).toHaveAttribute("data-atmosphere-pollen-season", "0");
    expect(await pollenCount(page)).toBe(0);
    expect(
      Number(await canvas.getAttribute("data-atmosphere-precip")),
    ).toBeGreaterThanOrEqual(250);
  });

  test("пыльца: границы сезона — 4 и 9 есть, 3 и 10 нет", async ({ page }) => {
    for (const month of [4, 9]) {
      const canvas = await openAtmosphere(
        page,
        { code: 0, precipitation: 0 },
        `?month=${month}&theme=light`,
      );
      await expect(canvas).toHaveAttribute(
        "data-atmosphere-pollen-season",
        "1",
      );
      await expect
        .poll(() => pollenCount(page), {
          timeout: 30_000,
          message: `пыльца в месяце ${month}`,
        })
        .toBeGreaterThanOrEqual(1);
    }
    for (const month of [3, 10]) {
      const canvas = await openAtmosphere(
        page,
        { code: 0, precipitation: 0 },
        `?month=${month}&theme=light`,
      );
      await expect(canvas).toHaveAttribute(
        "data-atmosphere-pollen-season",
        "0",
      );
      expect(await pollenCount(page)).toBe(0);
    }
  });

  test("кадр: пыльца видна — жёлтых пикселей ≥150, MAD ≥2", async ({
    page,
  }) => {
    const withPollen = await pollenFrame(
      page,
      "?month=7&theme=light",
      true,
    );
    const yellow = await countYellowPixels(page, withPollen);
    // «Кадр без пыльцы» при той же камере и погоде — только оверрайд.
    const withoutPollen = await pollenFrame(
      page,
      "?month=7&pollen=0&theme=light",
      false,
    );
    expect(await pollenCount(page)).toBe(0);
    const stats = await frameDiff(page, withoutPollen, withPollen);
    console.log(`POLLEN yellow ${yellow} ${JSON.stringify(stats)}`);
    expect(yellow).toBeGreaterThanOrEqual(150);
    // MAD по зоне карты — как у fog/snow/rain в этом же файле.
    expect(stats.mad).toBeGreaterThanOrEqual(2);
  });

  test("«О данных»: пыльца помечена как приближение", async ({ page }) => {
    await mockWeather(page, { code: 0 });
    await page.goto("./");
    await page.locator("[data-attribution-plate]").click();
    const dialog = page.locator("[data-about-data]");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Пыльца");
    await expect(dialog).toContainText("приближение");
    await expect(dialog).toContainText("OpenStreetMap");
  });

  test("чип «Погода и ветер» выключает поток частиц вместе с плашкой", async ({
    page,
  }) => {
    await mockWeather(page, { code: 0 });
    await page.goto("./");

    const canvas = page.locator('[data-atmosphere="1"]');
    const pill = page.locator("[data-weather-pill]");
    await expect(canvas).toBeVisible();
    await expect(pill).toBeVisible();

    const toggle = () =>
      page.evaluate(() => {
        const label = [...document.querySelectorAll("label")].find((element) =>
          element.textContent?.includes("Погода и ветер"),
        );
        const input = label?.querySelector("input");
        if (!input) throw new Error("чип «Погода и ветер» не найден");
        input.click();
      });

    await toggle();
    await expect(canvas).toHaveCount(0);
    await expect(pill).toHaveCount(0);

    await toggle();
    await expect(canvas).toBeVisible();
    await expect(pill).toBeVisible();
  });

  test("без данных погоды частиц нет (S9)", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route(API, (route) => route.abort("internetdisconnected"));
    await page.goto("./");

    await expect(page.locator("[data-weather-pill]")).toHaveAttribute(
      "data-weather-status",
      "error",
    );
    await expect(page.locator('[data-atmosphere="1"]')).toHaveCount(0);
  });

  test("prefers-reduced-motion: статичный кадр без анимации", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const canvas = await openAtmosphere(page, { code: 0 });
    await expect(canvas).toHaveAttribute("data-atmosphere-motion", "static");
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            Number(
              document
                .querySelector('[data-atmosphere="1"]')
                ?.getAttribute("data-atmosphere-particles") ?? 0,
            ),
          ),
        { timeout: 20_000 },
      )
      .toBeGreaterThan(0);

    const checksum = () =>
      page.evaluate(() => {
        const element = document.querySelector<HTMLCanvasElement>(
          '[data-atmosphere="1"]',
        );
        const context = element?.getContext("2d");
        if (!element || !context) return -1;
        const pixels = context.getImageData(
          0,
          0,
          element.width,
          element.height,
        ).data;
        let sum = 0;
        for (let index = 0; index < pixels.length; index += 97) {
          sum = (sum + pixels[index]) % 1_000_000_007;
        }
        return sum;
      });
    const first = await checksum();
    expect(first).toBeGreaterThan(0);
    await page.waitForTimeout(800);
    expect(await checksum()).toBe(first);
  });
});
