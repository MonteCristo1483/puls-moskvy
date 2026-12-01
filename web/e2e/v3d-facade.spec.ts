import { test, expect, type Page } from "@playwright/test";
import { SCENE_URL, waitForScene } from "./scene3d-common";

// Приёмка «фасад» в 3D-сцене (`/v2/app/?scene=3d`) — перенос смысла
// `v2-facade.spec.ts` (цвет стены и тёмные окна) из 2D, где стена читалась
// запросом фич карты, в 3D, где краска приходит из палитры Фазы 0
// (`app/v3d/geometry.ts` — 12 кремовых, 4 серых, 2 оранжевых, красный, синий).
//
// Что меряем:
//   1. цвет стены — пиксели фасада классифицируются по косинусу к токенам
//      палитры (cos ≥ 0,998 — инвариант к выдержке/освещению: затенённая краска
//      остаётся тем же классом). Бумага/чернила отсекаются по яркости и по
//      близости к #F2F1EC. Ассерт: ≥ 2 класса по ≥ 400 px и модальный класс
//      ≥ 30 % окрашенных пикселей — «стена не одного цвета и не случайный шум»;
//   2. окна — тот же кадр с `?windows=off` (флаг прокинут в сцену, плоские
//      стены): тёмных пикселей (luma < среднее − 40) с окнами больше на 100+,
//      доля тёмных выше на 1 п.п. — перенос `v2-facade.spec.ts:743-745`.
//
// Кадр — продуктовый: 390×844 DPR2, H = 320 м (ячейка окна ≈ 5 px → окна ВКЛ),
// 13:00. Пиксели считаем как в остальных спеках: скриншот кропа → base64 →
// Image + canvas 2d в самой странице.

type Rgb = [number, number, number];
type Box = { x: number; y: number; width: number; height: number };

type SceneWin = {
  __v2Scene3d?: {
    ready: boolean;
    setView: (center: [number, number] | null, heightM?: number | null) => void;
    snapshot: () => Record<string, number | boolean>;
  };
};

/** Токены Phase 0 стен — ровно `app/v3d/geometry.ts` COLORS.wall*. */
const WALL_TOKENS: { key: string; rgb: Rgb }[] = [
  { key: "cream", rgb: [0xed, 0xea, 0xe4] },
  { key: "gray", rgb: [0x8a, 0x8a, 0x85] },
  { key: "orange", rgb: [0xe2, 0x67, 0x1b] },
  { key: "red", rgb: [0xc0, 0x39, 0x2b] },
  { key: "blue", rgb: [0x2d, 0x5f, 0x8a] },
];

/** Бумага/фон сцены (`TOKENS.land` = `PAPER`). */
const PAPER: Rgb = [0xf2, 0xf1, 0xec];

/** Порог классификации: cos между пикселем и токеном. */
const COS_MIN = 0.998;
/** Чернила (#0B0B0C) и плита — ниже этого по яркости не стена. */
const INK_LUMA = 45;
/** Светлее этого — бумага/небо (#F2F1EC), а не краска стены. */
const PAPER_LUMA = 236;
/** «Ровно бумага»: допуск по каналу для плоской заливки земли. */
const PAPER_DIST = 8;

type WallStats = {
  /** Окрашенные пиксели (все классы вместе). */
  wallPoints: number;
  classes: { key: string; n: number }[];
  modal: string | null;
  modalShare: number;
  meanLuma: number;
  dark: number;
  darkShare: number;
};

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

/** Рамка кадра сцены в CSS px страницы. */
async function canvasBox(page: Page): Promise<Box> {
  const box = await page.locator("[data-v3d-canvas]").boundingBox();
  expect(box, "канвас сцены не найден").not.toBeNull();
  return box as Box;
}

/** Клип под фасады: без поиска, выносок, дока и шкалы (как v2-facade). */
function facadeClip(box: Box): Box {
  return {
    x: Math.round(box.x + box.width * 0.3),
    y: Math.round(box.y + box.height * 0.2),
    width: Math.round(box.width * 0.67),
    height: Math.round(box.height * 0.52),
  };
}

/** Дождаться кадров сцены: uniforms применяются в rAF. */
const waitFrames = (page: Page, frames = 4): Promise<void> =>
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

/**
 * Открыть кадр H = 320 м и дождаться устойчивого состояния окон:
 * `snapshot().windowsOn` — контракт сцены, поэтому ждём его, а не сон.
 */
async function openFacade(
  page: Page,
  url: string,
  windowsOn: boolean,
): Promise<{ box: Box; snapshot: Record<string, number | boolean> }> {
  await page.goto(url);
  await waitForScene(page);
  await page.evaluate(
    () => (window as unknown as SceneWin).__v2Scene3d!.setView(null, 320),
  );
  await page.waitForFunction(
    (expected) => {
      const scene = (window as unknown as SceneWin).__v2Scene3d;
      return Boolean(scene && scene.snapshot().windowsOn === expected);
    },
    windowsOn,
    { timeout: 30_000 },
  );
  await waitFrames(page, 4);
  await page.waitForTimeout(900);
  const snapshot = await page.evaluate(
    () => (window as unknown as SceneWin).__v2Scene3d!.snapshot(),
  );
  expect(snapshot.windowsOn, "режим окон из snapshot").toBe(windowsOn);
  return { box: await canvasBox(page), snapshot };
}

/**
 * Классифицирует пиксели кропа по токенам стен и считает тёмные пиксели
 * (окна: luma < среднее по стене − 40, как в v2-facade) на тех же пикселях.
 */
async function wallStats(page: Page, png: Buffer): Promise<WallStats> {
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

      const lumaOf = (r: number, g: number, b: number): number =>
        0.2126 * r + 0.7152 * g + 0.0722 * b;
      const tokens = payload.tokens;
      const norms = tokens.map((t) =>
        Math.hypot(t.rgb[0], t.rgb[1], t.rgb[2]),
      );
      const counts = tokens.map(() => 0);
      // Яркости окрашенных пикселей: среднее нужно до счёта тёмных.
      const lums = new Float32Array(data.length / 4);
      let wallPoints = 0;
      const paper = payload.paper;

      for (let i = 0; i < data.length; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const l = lumaOf(r, g, b);
        // Чернила, плита, выноски и тёмные окна в классы стен не идут.
        if (l < payload.inkLuma) continue;
        // Бумага: светлая и ровная заливка #F2F1EC — это земля, не стена.
        if (l >= payload.paperLuma) continue;
        if (
          Math.max(
            Math.abs(r - paper[0]),
            Math.abs(g - paper[1]),
            Math.abs(b - paper[2]),
          ) <= payload.paperDist
        ) {
          continue;
        }
        const norm = Math.hypot(r, g, b) || 1;
        let best = -1;
        let bestDist = Infinity;
        for (let t = 0; t < tokens.length; t += 1) {
          const [tr, tg, tb] = tokens[t].rgb;
          const cos =
            (r * tr + g * tg + b * tb) / (norm * norms[t]);
          if (cos < payload.cosMin) continue;
          // У кремового и серого одна хроматичность (оба нейтральные) —
          // между ними решает ближайший тон, а не косинус.
          const dist = Math.hypot(r - tr, g - tg, b - tb);
          if (dist < bestDist) {
            bestDist = dist;
            best = t;
          }
        }
        if (best < 0) continue;
        counts[best] += 1;
        lums[wallPoints] = l;
        wallPoints += 1;
      }

      let sum = 0;
      for (let i = 0; i < wallPoints; i += 1) sum += lums[i];
      const meanLuma = wallPoints > 0 ? sum / wallPoints : 0;
      let dark = 0;
      for (let i = 0; i < wallPoints; i += 1) {
        if (lums[i] < meanLuma - 40) dark += 1;
      }

      const classes = tokens
        .map((t, index) => ({ key: t.key as string, n: counts[index] }))
        .filter((entry) => entry.n > 0)
        .sort((a, b) => b.n - a.n);

      return {
        wallPoints,
        classes,
        modal: classes[0]?.key ?? null,
        modalShare:
          wallPoints > 0 ? ((classes[0]?.n ?? 0) / wallPoints) * 100 : 0,
        meanLuma,
        dark,
        darkShare: wallPoints > 0 ? (dark / wallPoints) * 100 : 0,
      };
    },
    {
      b64: png.toString("base64"),
      tokens: WALL_TOKENS,
      paper: PAPER,
      cosMin: COS_MIN,
      inkLuma: INK_LUMA,
      paperLuma: PAPER_LUMA,
      paperDist: PAPER_DIST,
    },
  );
}

test.describe("фасад в 3D: цвет стены и окна", () => {
  test("1. стена — палитра Фазы 0: ≥ 2 класса по ≥ 400 px, мода ≥ 30 %", async ({
    page,
  }) => {
    test.setTimeout(360_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));

    const { box } = await openFacade(
      page,
      `${SCENE_URL}&t=13:00`,
      true,
    );
    const clip = facadeClip(box);
    const stats = await wallStats(page, await page.screenshot({ clip }));

    console.log(
      `[facade3d] клип ${clip.width}×${clip.height} CSS px (DPR2): окрашено ` +
        `${stats.wallPoints} px, средняя яркость ${stats.meanLuma.toFixed(0)}`,
    );
    console.log(
      "[facade3d] классы стен: " +
        stats.classes
          .map(
            (entry) =>
              `${entry.key} ${entry.n} px (${(
                (entry.n / Math.max(stats.wallPoints, 1)) *
                100
              ).toFixed(1)} %)`,
          )
          .join(", ") +
        ` · мода ${stats.modal} ${stats.modalShare.toFixed(1)} %`,
    );

    const big = stats.classes.filter((entry) => entry.n >= 400);
    expect(big.length, "классов стен по ≥ 400 px").toBeGreaterThanOrEqual(2);
    expect(stats.modalShare, "доля модального класса, %").toBeGreaterThanOrEqual(
      30,
    );
    expect(errors, "ошибки в консоли страницы").toEqual([]);
  });

  test("2. окна: тёмных пикселей и их доли больше, чем при ?windows=off", async ({
    page,
  }) => {
    test.setTimeout(360_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));

    const on = await openFacade(page, `${SCENE_URL}&t=13:00`, true);
    const clip = facadeClip(on.box);
    const onPng = await page.screenshot({ clip });
    const onStats = await wallStats(page, onPng);
    console.log(
      `[facade3d] окна ВКЛ: стена ${onStats.wallPoints} px, тёмных ${onStats.dark} ` +
        `(${onStats.darkShare.toFixed(2)} %), средняя яркость ${onStats.meanLuma.toFixed(0)}`,
    );

    const off = await openFacade(page, `${SCENE_URL}&t=13:00&windows=off`, false);
    expect(Math.round(off.box.width), "кадр того же размера").toBe(
      Math.round(on.box.width),
    );
    const offPng = await page.screenshot({ clip });
    const offStats = await wallStats(page, offPng);
    console.log(
      `[facade3d] окна ВЫКЛ: стена ${offStats.wallPoints} px, тёмных ${offStats.dark} ` +
        `(${offStats.darkShare.toFixed(2)} %), средняя яркость ${offStats.meanLuma.toFixed(0)}`,
    );
    console.log(
      `[facade3d] Δ тёмных ${onStats.dark - offStats.dark} px, ` +
        `Δ доли ${(onStats.darkShare - offStats.darkShare).toFixed(2)} п.п.`,
    );

    expect(onStats.dark, "тёмных пикселей с окнами").toBeGreaterThan(
      offStats.dark + 100,
    );
    expect(
      onStats.darkShare,
      "доля тёмных пикселей, п.п.",
    ).toBeGreaterThan(offStats.darkShare + 1);
    expect(errors, "ошибки в консоли страницы").toEqual([]);
  });
});
