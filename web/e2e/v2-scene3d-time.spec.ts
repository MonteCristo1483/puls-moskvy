import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SCENE_URL, waitForScene } from "./scene3d-common";

// Приёмка блока «свет от таймлайна» в 3D-сцене (`/v2/app/?scene=3d`).
//
// Проверяем числом и пикселем:
//   1. `?t=02:30` против `?t=12:00` — земля и фон отличаются (ΔRGB ≥ 30),
//      а под `PERF=1` кадр не хуже 30 fps (отдельный перф-тест);
//   2. дефолт без `?t=` не поехал: контрольные точки неба/земли/крыши совпадают
//      с утверждённым кадром из фикстуры (дельта ≤ 2), и `?t=12:00` на тех же
//      точках тоже ≤ 2 — свет меняет направление, но не токены;
//   3. драг по шкале таймлайна меняет яркость кадра и пишет `?t=` в URL,
//      «Сейчас» возвращает утверждённый кадр;
//   4. окна ночью светятся: яркость оконных пикселей на ближнем плане ночью
//      больше, чем у тех же пикселей днём (это ячейки окон — они и меняются);
//   5. кадры владельцу 390×844 DPR2 без HUD в `web/shots/p36h/` + галерея.
//
// Пиксели считаем тем же способом, что в существующих спеках: скриншот →
// base64 → Image + canvas 2d в самой странице (v2-plate.spec.ts, v2-palette).
// Фикстура контрольных точек задана долями bbox канваса (u,v ∈ 0..1), а не
// страничными px: смена раскладки (после #101 канвас занял весь экран 390×844,
// кадр стал крупнее) не сдвигает точки на другие объекты. Значения сняты с
// канонного кадра этой сборки, поэтому тесты 2 и 3 стерегут именно его.

const SHOTS_DIR = join(process.cwd(), "shots", "p36h");
const BASELINE_PATH = join(process.cwd(), "e2e", "fixtures", "scene3d-light-baseline.json");

type Rgb = [number, number, number];
type Box = { x: number; y: number; width: number; height: number };

type Baseline = {
  viewport: { width: number; height: number; dpr: number };
  tolerance: number;
  points: { u: number; v: number; rgb: Rgb; kind: string }[];
};

type SceneWin = {
  __v2Scene3d?: {
    ready: boolean;
    setView: (center: [number, number] | null, heightM?: number | null) => void;
    setTimeOfDay: (minutes: number | null) => void;
    snapshot: () => Record<string, number | boolean>;
    measure: (frames?: number, options?: { panX?: number; panZ?: number }) => Promise<Record<string, number>>;
  };
};

/** Продуктовый кадр: телефон владельца, DPR 2 (как в p36g). */
test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

const baseline: Baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8"));

/** Рамка кадра сцены в CSS px страницы (канвас начинается ниже полосы). */
async function canvasBox(page: Page): Promise<Box> {
  const box = await page.locator("[data-v3d-canvas]").boundingBox();
  expect(box, "канвас сцены не найден").not.toBeNull();
  return box as Box;
}

/**
 * Доли bbox канваса (u,v из фикстуры) → страничные CSS px этого кадра.
 * Замер привязан к кадру, а не к раскладке: камера/высота полосы могут
 * меняться, точки остаются на тех же объектах (земля, крыши).
 */
function pointsOnCanvas(box: Box, points: { u: number; v: number }[]): { x: number; y: number }[] {
  return points.map(({ u, v }) => ({
    x: box.x + box.width * u,
    y: box.y + box.height * v,
  }));
}

/** Клип для пиксельных чисел: без поиска, выносок, дока и шкалы. */
function sceneClip(box: Box): Box {
  return {
    x: Math.round(box.x + box.width * 0.55),
    y: Math.round(box.y + box.height * 0.22),
    width: Math.round(box.width * 0.4),
    height: Math.round(box.height * 0.28),
  };
}

/** Клип под окна ближнего плана: шире и ниже — фасады в кадре. */
function facadeClip(box: Box): Box {
  return {
    x: Math.round(box.x + box.width * 0.3),
    y: Math.round(box.y + box.height * 0.2),
    width: Math.round(box.width * 0.67),
    height: Math.round(box.height * 0.52),
  };
}

const shot = (page: Page, clip: Box): Promise<Buffer> => page.screenshot({ clip });

/** Дождаться кадров сцены: uniforms и карта теней применяются в rAF. */
const waitFrames = (page: Page, frames = 3): Promise<void> =>
  page.evaluate(
    (count) =>
      new Promise<void>((resolve) => {
        let left = count;
        const step = () => {
          left -= 1;
          if (left <= 0) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    frames,
  );

const luma = (rgb: Rgb): number => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];

/** Значения в контрольных точках (среднее 3×3, чтобы не ловить край). */
async function pixelsAt(
  page: Page,
  png: Buffer,
  points: { x: number; y: number }[],
  clip: Box,
): Promise<Rgb[]> {
  return page.evaluate(
    async (payload) => {
      const img = new Image();
      img.src = `data:image/png;base64,${payload.b64}`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("canvas 2d недоступен");
      ctx.drawImage(img, 0, 0);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      // Скриншот снят клипом: начало изображения — это clip.x/clip.y страницы.
      const scale = canvas.width / payload.clip.width;
      const px = (x: number, y: number): Rgb => {
        const ix = Math.round((x - payload.clip.x) * scale);
        const iy = Math.round((y - payload.clip.y) * scale);
        const offset = (iy * canvas.width + ix) * 4;
        return [data[offset], data[offset + 1], data[offset + 2]];
      };
      return payload.points.map((point) => {
        const sum: Rgb = [0, 0, 0];
        let count = 0;
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const value = px(point.x + dx, point.y + dy);
            sum[0] += value[0];
            sum[1] += value[1];
            sum[2] += value[2];
            count += 1;
          }
        }
        return [Math.round(sum[0] / count), Math.round(sum[1] / count), Math.round(sum[2] / count)] as Rgb;
      });
    },
    { b64: png.toString("base64"), points, clip },
  );
}

const maxChannelDelta = (a: Rgb, b: Rgb): number =>
  Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));

/** Средний цвет клипа, доля токена земли и доля тёмных пикселей. */
async function frameSummary(
  page: Page,
  png: Buffer,
  clip: Box,
): Promise<{ mean: Rgb; landShare: number; darkShare: number }> {
  return page.evaluate(
    async (payload) => {
      const img = new Image();
      img.src = `data:image/png;base64,${payload.b64}`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("canvas 2d недоступен");
      ctx.drawImage(img, 0, 0);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const scale = canvas.width / payload.clip.width;
      let sum: Rgb = [0, 0, 0];
      let count = 0;
      let land = 0;
      let dark = 0;
      for (let y = 0; y < payload.clip.height; y += 1) {
        for (let x = 0; x < payload.clip.width; x += 1) {
          const offset = (Math.round(y * scale) * canvas.width + Math.round(x * scale)) * 4;
          const r = data[offset];
          const g = data[offset + 1];
          const b = data[offset + 2];
          sum = [sum[0] + r, sum[1] + g, sum[2] + b];
          count += 1;
          if (Math.abs(r - 242) <= 12 && Math.abs(g - 241) <= 12 && Math.abs(b - 236) <= 12) land += 1;
          if (0.2126 * r + 0.7152 * g + 0.0722 * b < 40) dark += 1;
        }
      }
      return {
        mean: [Math.round(sum[0] / count), Math.round(sum[1] / count), Math.round(sum[2] / count)] as Rgb,
        landShare: +((land / count) * 100).toFixed(1),
        darkShare: +((dark / count) * 100).toFixed(1),
      };
    },
    { b64: png.toString("base64"), clip },
  );
}

/**
 * Земля и фон: маска «токен земли» берётся по дневному кадру (бумага и
 * освещённая земля — оба #F2F1EC), затем те же координаты читаются ночью.
 */
async function groundDelta(
  page: Page,
  day: Buffer,
  night: Buffer,
  clip: Box,
): Promise<{ pixels: number; dayMean: Rgb; nightMean: Rgb; delta: Rgb }> {
  return page.evaluate(
    async (payload) => {
      const load = async (b64: string) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("canvas 2d недоступен");
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, canvas.width, canvas.height);
      };
      const dayImage = await load(payload.day);
      const nightImage = await load(payload.night);
      const scale = dayImage.width / payload.clip.width;
      const at = (image: ImageData, x: number, y: number): [number, number, number] => {
        const offset = (Math.round(y * scale) * image.width + Math.round(x * scale)) * 4;
        return [image.data[offset], image.data[offset + 1], image.data[offset + 2]];
      };
      let daySum: [number, number, number] = [0, 0, 0];
      let nightSum: [number, number, number] = [0, 0, 0];
      let pixels = 0;
      for (let y = 0; y < payload.clip.height; y += 1) {
        for (let x = 0; x < payload.clip.width; x += 1) {
          const value = at(dayImage, x, y);
          const isLand =
            Math.abs(value[0] - 242) <= 8 &&
            Math.abs(value[1] - 241) <= 8 &&
            Math.abs(value[2] - 236) <= 8;
          if (!isLand) continue;
          const nightValue = at(nightImage, x, y);
          daySum = [daySum[0] + value[0], daySum[1] + value[1], daySum[2] + value[2]];
          nightSum = [nightSum[0] + nightValue[0], nightSum[1] + nightValue[1], nightSum[2] + nightValue[2]];
          pixels += 1;
        }
      }
      const mean = (sum: [number, number, number]): Rgb =>
        pixels === 0 ? [0, 0, 0] : [Math.round(sum[0] / pixels), Math.round(sum[1] / pixels), Math.round(sum[2] / pixels)];
      const dayMean = mean(daySum);
      const nightMean = mean(nightSum);
      return {
        pixels,
        dayMean,
        nightMean,
        delta: [
          Math.abs(dayMean[0] - nightMean[0]),
          Math.abs(dayMean[1] - nightMean[1]),
          Math.abs(dayMean[2] - nightMean[2]),
        ] as Rgb,
      };
    },
    { day: day.toString("base64"), night: night.toString("base64"), clip },
  );
}

/**
 * Окна: маска «светится ночью» — тёплый яркий пиксель ночью (r ≥ 170 и
 * r − b ≥ 70). Днём на тех же координатах стоит ячейка окна (тёмная, но
 * размытая мип-уровнем), поэтому сравнение честное: те же пиксели, те же места.
 */
async function windowGlow(
  page: Page,
  day: Buffer,
  night: Buffer,
  clip: Box,
): Promise<{
  windows: number;
  nightMean: number;
  dayMean: number;
  delta: number;
  deltaMedian: number;
  dayBrighterShare: number;
}> {
  return page.evaluate(
    async (payload) => {
      const load = async (b64: string) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("canvas 2d недоступен");
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, canvas.width, canvas.height);
      };
      const nightImage = await load(payload.night);
      const dayImage = await load(payload.day);
      const scale = nightImage.width / payload.clip.width;
      const at = (image: ImageData, x: number, y: number): [number, number, number] => {
        const offset = (Math.round(y * scale) * image.width + Math.round(x * scale)) * 4;
        return [image.data[offset], image.data[offset + 1], image.data[offset + 2]];
      };
      const lumaOf = (rgb: [number, number, number]): number =>
        0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
      let windows = 0;
      let nightSum = 0;
      let daySum = 0;
      let dayBrighter = 0;
      const diffs: number[] = [];
      for (let y = 0; y < payload.clip.height; y += 1) {
        for (let x = 0; x < payload.clip.width; x += 1) {
          const value = at(nightImage, x, y);
          if (value[0] < 170 || value[0] - value[2] < 70) continue;
          const dayLuma = lumaOf(at(dayImage, x, y));
          const nightLuma = lumaOf(value);
          windows += 1;
          nightSum += nightLuma;
          daySum += dayLuma;
          if (dayLuma >= nightLuma) dayBrighter += 1;
          diffs.push(nightLuma - dayLuma);
        }
      }
      diffs.sort((a, b) => a - b);
      return {
        windows,
        nightMean: windows ? +(nightSum / windows).toFixed(1) : 0,
        dayMean: windows ? +(daySum / windows).toFixed(1) : 0,
        delta: windows ? +((nightSum - daySum) / windows).toFixed(1) : 0,
        deltaMedian: windows ? +diffs[Math.round(0.5 * (diffs.length - 1))].toFixed(1) : 0,
        dayBrighterShare: windows ? +((dayBrighter / windows) * 100).toFixed(1) : 0,
      };
    },
    { day: day.toString("base64"), night: night.toString("base64"), clip },
  );
}

/** Общая разница двух кадров одного размера: средняя, максимальная и доля > 2. */
async function frameDelta(
  page: Page,
  a: Buffer,
  b: Buffer,
): Promise<{ mean: number; max: number; over2Share: number }> {
  return page.evaluate(
    async (payload) => {
      const load = async (b64: string) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("canvas 2d недоступен");
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, canvas.width, canvas.height);
      };
      const first = await load(payload.a);
      const second = await load(payload.b);
      if (first.width !== second.width || first.height !== second.height) {
        throw new Error(`кадры разного размера: ${first.width}×${first.height} / ${second.width}×${second.height}`);
      }
      let sum = 0;
      let max = 0;
      let over2 = 0;
      let count = 0;
      for (let offset = 0; offset < first.data.length; offset += 4) {
        const delta = Math.max(
          Math.abs(first.data[offset] - second.data[offset]),
          Math.abs(first.data[offset + 1] - second.data[offset + 1]),
          Math.abs(first.data[offset + 2] - second.data[offset + 2]),
        );
        sum += delta;
        if (delta > max) max = delta;
        if (delta > 2) over2 += 1;
        count += 1;
      }
      return {
        mean: +(sum / count).toFixed(2),
        max,
        over2Share: +((over2 / count) * 100).toFixed(1),
      };
    },
    { a: a.toString("base64"), b: b.toString("base64") },
  );
}

/** Открыть кадр, дождаться тайлов и спокойного кадра. */
async function openScene(page: Page, url: string, heightM?: number): Promise<Box> {
  await page.goto(url);
  await waitForScene(page);
  if (heightM !== undefined) {
    await page.evaluate(
      (height) => (window as unknown as SceneWin).__v2Scene3d!.setView(null, height),
      heightM,
    );
  }
  await waitFrames(page, 4);
  await page.waitForTimeout(900);
  return canvasBox(page);
}

test.describe("время суток в 3D-сцене (?t= и таймлайн)", () => {
  test("1. ?t=02:30 против ?t=12:00: земля и фон отличаются (ΔRGB ≥ 30)", async ({ page }) => {
    test.setTimeout(420_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });

    const night = await openScene(page, `${SCENE_URL}&t=02:30`);
    const clip = sceneClip(night);
    const nightPng = await shot(page, clip);

    const day = await openScene(page, `${SCENE_URL}&t=12:00`);
    expect(Math.round(day.width), "кадр того же размера").toBe(Math.round(night.width));
    const dayPng = await shot(page, clip);

    const nightStats = await frameSummary(page, nightPng, clip);
    const dayStats = await frameSummary(page, dayPng, clip);
    const ground = await groundDelta(page, dayPng, nightPng, clip);

    console.log(
      `[time] клип ${clip.width}×${clip.height}: день ${dayStats.mean.join("/")} ` +
        `(земля ${dayStats.landShare} %), ночь ${nightStats.mean.join("/")} (тёмных ${nightStats.darkShare} %)`,
    );
    console.log(
      `[time] земля/фон: ${ground.pixels} px, день ${ground.dayMean.join("/")} → ` +
        `ночь ${ground.nightMean.join("/")}, Δ ${ground.delta.join("/")}`,
    );

    // Днём в кадре действительно земля/бумага, а не «что-то светлое».
    expect(dayStats.landShare, "доля токена земли днём, %").toBeGreaterThan(15);
    // Земля и фон: каждый канал уехал не меньше чем на 30.
    expect(ground.pixels, "пикселей земли в клипе").toBeGreaterThan(5_000);
    for (let channel = 0; channel < 3; channel += 1) {
      expect(
        ground.delta[channel],
        `Δ канала ${channel} земли/фона день→ночь`,
      ).toBeGreaterThanOrEqual(30);
    }
    // Кадр целиком тоже стал заметно темнее (а не только пятно земли).
    const frameDeltaValue = maxChannelDelta(dayStats.mean, nightStats.mean);
    console.log(`[time] кадр целиком: Δ среднего ${frameDeltaValue}`);
    expect(frameDeltaValue, "Δ среднего цвета кадра день→ночь").toBeGreaterThanOrEqual(30);

    expect(errors, "ошибки в консоли страницы").toEqual([]);
  });

  test("2. дефолт не поехал: контрольные точки неба/земли/крыши ≤ 2 (и при ?t=12:00)", async ({
    page,
  }) => {
    test.setTimeout(420_000);

    await openScene(page, SCENE_URL);
    await expect(page.locator("[data-v3d-hud]"), "кадр без HUD").toHaveCount(0);
    const defaultBox = await canvasBox(page);
    const defaultPng = await shot(page, defaultBox);
    expect(page.url(), "дефолт без ?t=").not.toContain("t=");

    await openScene(page, `${SCENE_URL}&t=12:00`);
    const noonBox = await canvasBox(page);
    const noonPng = await shot(page, noonBox);

    const points = pointsOnCanvas(defaultBox, baseline.points);
    const defaultValues = await pixelsAt(page, defaultPng, points, defaultBox);
    const noonValues = await pixelsAt(
      page,
      noonPng,
      pointsOnCanvas(noonBox, baseline.points),
      noonBox,
    );

    console.log(
      "[time] контрольные точки (ожидание фикстуры → дефолт / 12:00):",
    );
    baseline.points.forEach((point, index) => {
      const inDefault = defaultValues[index];
      const inNoon = noonValues[index];
      const dDefault = maxChannelDelta(point.rgb, inDefault);
      const dNoon = maxChannelDelta(point.rgb, inNoon);
      console.log(
        `  ${point.kind} (u ${point.u}, v ${point.v}): ${point.rgb.join("/")} → ` +
          `${inDefault.join("/")} (Δ${dDefault}) / ${inNoon.join("/")} (Δ${dNoon})`,
      );
      expect(dDefault, `дефолт: ${point.kind}`).toBeLessThanOrEqual(baseline.tolerance);
      expect(dNoon, `12:00: ${point.kind}`).toBeLessThanOrEqual(baseline.tolerance);
      // И дефолт с полуднем совпадают между собой на этих точках.
      expect(
        maxChannelDelta(inDefault, inNoon),
        `дефолт ↔ 12:00: ${point.kind}`,
      ).toBeLessThanOrEqual(baseline.tolerance);
    });

    // Свет всё-таки переехал: направление Солнца другое, значит тени и стены
    // в кадре не те же — но это НЕ контрольные точки.
    const overall = await frameDelta(page, defaultPng, noonPng);
    console.log(
      `[time] дефолт ↔ 12:00 целиком: средняя Δ ${overall.mean}, максимум ${overall.max}, ` +
        `доля >2 — ${overall.over2Share} % (это тени и ориентация стен)`,
    );
    expect(overall.mean, "направление Солнца должно измениться").toBeGreaterThan(0.5);
  });

  test("3. драг по шкале меняет яркость кадра и ?t=, «Сейчас» возвращает дефолт", async ({
    page,
  }) => {
    test.setTimeout(420_000);
    await openScene(page, SCENE_URL);
    const clip = sceneClip(await canvasBox(page));
    const beforePng = await shot(page, clip);
    const before = await frameSummary(page, beforePng, clip);
    const beforeLuma = luma(before.mean);

    const slider = page.locator("[data-v2-timeline-slider]");
    const box = await slider.boundingBox();
    expect(box, "шкала таймлайна").not.toBeNull();
    const track = box as Box;
    const y = track.y + track.height / 2;
    await page.mouse.move(track.x + 6, y);
    await page.mouse.down();
    for (let step = 1; step <= 8; step += 1) {
      await page.mouse.move(track.x + 6 + ((track.width - 12) * step) / 8, y, { steps: 2 });
    }
    await page.mouse.up();

    await expect(page, "драг пишет ?t= в URL").toHaveURL(/[?&]t=23:00/);
    await expect(page.locator("[data-v2-timeline]")).toHaveAttribute(
      "data-v2-timeline-mode",
      "fixed",
    );
    await waitFrames(page, 4);
    await page.waitForTimeout(500);

    const afterPng = await shot(page, clip);
    const after = await frameSummary(page, afterPng, clip);
    const afterLuma = luma(after.mean);
    console.log(
      `[time] драг по шкале: яркость ${beforeLuma.toFixed(0)} → ${afterLuma.toFixed(0)} ` +
        `(кадр ${before.mean.join("/")} → ${after.mean.join("/")}), URL t=23:00`,
    );
    expect(afterLuma, "драг по шкале должен заметно погасить кадр").toBeLessThan(
      beforeLuma - 60,
    );

    // «Сейчас» снимает `?t=` и возвращает утверждённый кадр без изменений.
    await page.locator("[data-v2-now]").click();
    await expect(page).not.toHaveURL(/[?&]t=/);
    await waitFrames(page, 4);
    await page.waitForTimeout(500);
    const backPng = await shot(page, clip);
    const back = await frameSummary(page, backPng, clip);
    const backLuma = luma(back.mean);
    console.log(`[time] «Сейчас»: яркость ${backLuma.toFixed(0)} (было ${beforeLuma.toFixed(0)})`);
    expect(Math.abs(backLuma - beforeLuma), "«Сейчас» вернуло дневной кадр").toBeLessThanOrEqual(5);

    // И это именно утверждённый кадр, а не «похожий по яркости»: контрольные
    // точки неба/земли/крыши совпадают с фикстурой канонного кадра.
    const fullBox = await canvasBox(page);
    const fullPng = await shot(page, fullBox);
    const controlPoints = pointsOnCanvas(fullBox, baseline.points);
    const values = await pixelsAt(page, fullPng, controlPoints, fullBox);
    values.forEach((value, index) => {
      expect(
        maxChannelDelta(baseline.points[index].rgb, value),
        `после «Сейчас»: ${baseline.points[index].kind}`,
      ).toBeLessThanOrEqual(baseline.tolerance);
    });
    console.log(`[time] «Сейчас»: ${values.length} контрольных точек вернулись к утверждённым`);
  });

  test("4. окна ночью светятся: яркость оконных пикселей ночью > днём", async ({ page }) => {
    test.setTimeout(420_000);

    // Ближний план: ячейка окна 5,2 CSS px — окна читаются (windowsOn).
    await openScene(page, `${SCENE_URL}&t=02:30`, 320);
    const windowsOn = await page.evaluate(
      () => (window as unknown as SceneWin).__v2Scene3d!.snapshot().windowsOn,
    );
    expect(windowsOn, "на ближнем плане окна включены").toBe(true);
    const box = await canvasBox(page);
    const clip = facadeClip(box);
    const nightPng = await shot(page, clip);

    await openScene(page, `${SCENE_URL}&t=12:00`, 320);
    const dayPng = await shot(page, clip);

    const glow = await windowGlow(page, dayPng, nightPng, clip);
    console.log(
      `[time] окна: ${glow.windows} px светятся ночью, яркость ночь ${glow.nightMean} ` +
        `против день ${glow.dayMean} (Δ ${glow.delta}, медиана Δ ${glow.deltaMedian}, ` +
        `день ярче у ${glow.dayBrighterShare} % — это края ячеек)`,
    );
    expect(glow.windows, "оконных пикселей ночью").toBeGreaterThan(500);
    expect(glow.delta, "ночь минус день по яркости окон").toBeGreaterThanOrEqual(20);
    expect(glow.deltaMedian, "медиана Δ яркости окон").toBeGreaterThanOrEqual(20);
  });

  test("5. перф: кадр 02:30 и 12:00 не хуже 30 fps", async ({ page }) => {
    test.setTimeout(420_000);
    test.skip(
      !process.env.PERF,
      "перф — только по PERF=1: CI-растеризатор (SwiftShader) не меряет приложение",
    );

    await openScene(page, `${SCENE_URL}&t=02:30`);
    for (const label of ["02:30", "12:00"]) {
      if (label === "12:00") {
        await openScene(page, `${SCENE_URL}&t=12:00`);
      }
      const measured = await page.evaluate(() =>
        (window as unknown as SceneWin).__v2Scene3d!.measure(60),
      );
      console.log(
        `[time] перф ${label}: fps ${measured.fps}, кадр ${measured.frameMs} мс, ` +
          `p95 ${measured.frameP95} мс, render ${measured.renderMs} мс, ` +
          `draw ${measured.calls}, треуг ${measured.triangles}`,
      );
      expect(measured.fps, `fps на ${label}`).toBeGreaterThanOrEqual(30);
    }
  });

  test.describe("кадры владельцу", () => {
    test("6. 390×844 DPR2 без HUD: time-1200/1900/0230 + gallery.html", async ({ page }) => {
      test.setTimeout(420_000);
      mkdirSync(SHOTS_DIR, { recursive: true });
      const frames = [
        {
          file: "time-1200.png",
          time: "12:00",
          title: "12:00 · день",
          note: "Солнце +12,6°, азимут 176° (восход 08:31, закат 16:04)",
        },
        {
          file: "time-1900.png",
          time: "19:00",
          title: "19:00 · вечер",
          note: "Солнце −23,6°: зимой света уже нет, сцена та же, что в 02:30 — отличается только час",
        },
        {
          file: "time-0230.png",
          time: "02:30",
          title: "02:30 · ночь",
          note: "Солнце −47,8°: глухая ночь, окна — единственный свет",
        },
      ] as const;

      for (const frame of frames) {
        await openScene(page, `${SCENE_URL}&t=${frame.time}`);
        await expect(page.locator("[data-v3d-hud]"), "кадр без HUD").toHaveCount(0);
        const path = join(SHOTS_DIR, frame.file);
        await page.screenshot({ path });
        const png = readFileSync(path);
        const size = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
        console.log(`[time] кадр ${frame.file}: ${size.width}×${size.height} (DPR2)`);
        expect(size.width, "ширина кадра 390×DPR2").toBe(780);
        expect(size.height, "высота кадра 844×DPR2").toBe(1688);
      }

      const gallery = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Пульс Москвы · свет от таймлайна (3D)</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; padding: 16px; background: #0b0b0c; color: #f2f1ec;
         font: 14px/1.35 "Martian Mono", ui-monospace, monospace; }
  h1 { font-size: 16px; letter-spacing: .04em; margin: 0 0 4px; }
  p.hint { margin: 0 0 16px; color: #9a978f; }
  .grid { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); }
  figure { margin: 0; }
  img { width: 100%; height: auto; display: block; border: 1px solid #26262a; }
  figcaption { margin-top: 6px; }
  .time { color: #d6f24a; font-weight: 700; }
  .note { color: #9a978f; }
</style>
</head>
<body>
  <h1>СВЕТ ОТ ТАЙМЛАЙНА · ?scene=3d</h1>
  <p class="hint">Кадры 390×844 DPR2, без HUD. ?t=HH:MM — свет, тени и окна на выбранный час; без ?t= — утверждённый вид.</p>
  <div class="grid">
${frames
  .map(
    (frame) => `    <figure>
      <a href="${frame.file}"><img src="${frame.file}" alt="${frame.title}" /></a>
      <figcaption><span class="time">${frame.title}</span><br /><span class="note">${frame.note} · ${frame.file}</span></figcaption>
    </figure>`,
  )
  .join("\n")}
  </div>
</body>
</html>
`;
      writeFileSync(join(SHOTS_DIR, "gallery.html"), gallery, "utf8");
      console.log(`[time] галерея: ${join(SHOTS_DIR, "gallery.html")} (3 кадра)`);
    });
  });
});
