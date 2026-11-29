import { chromium, test, expect, type Browser, type Page } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import {
  CONTOUR_COLOR,
  CONTOUR_LAYER_ID,
  CONTOUR_MAX_ZOOM,
  CONTOUR_MIN_ZOOM,
  INK_COLOR,
  INK_FADE_FULL_ZOOM,
  INK_MIN_HEIGHT_M,
  INK_MIN_ZOOM,
  INK_WIDTH_PX,
  inkOpacityExpression,
  inkOpacityForZoom,
} from "../app/map/ink";
import { V2_PALETTE, V2_PAPER } from "../app/v2/app/palette-v2";
import { V2_SKIN } from "../app/v2/app/skin-v2";

// ── Приёмка P3.3 «Пульс Москвы» · чернильный язык v2 ────────────────────────
//
// Всё числом, а не на глаз:
//   1. v1 `/` не сдвинулся: дамп `getStyle().layers` против фикстуры, снятой с
//      нетронутого HEAD, — 0 расхождений; слоёв контуров в v1 нет;
//   2. слой `buildings-ink` в v2: minzoom 14,5, цвет #1A1917, ширина 1,5–2 px,
//      без blur и скруглений; z16,5 — >0 и ≤150 контуров, z17,5 — ≤60;
//      непрозрачность — плавная рампа 14,5 → 0, 16 → 1 (2D→3D без скачка);
//   3. базовый контур `buildings-contour` (fill-outline #2E2E30) с z12,5 до
//      maxzoom 16: на z14,9 фичи есть, на z12,4 — 0; с z16 слой снят стилем;
//      ink на z14,5–16 частично прозрачен, ниже z14,5 — 0 фич;
//   4. стройки v2 — плоская краска: line-blur 0, ширина 1, цвет #E21E28,
//      непрозрачность 1 (читаем getPaintProperty у всех line-слоёв redzones);
//   5. маршруты и изохроны в кадре v2 — visibility: none; маршруты остаются
//      ручным чипом панели (паритет с v1, закреплён в v2-app.spec.ts), изохроны
//      в v2 не включаются вовсе;
//   6. плашка POI v2 — квадрат: читаем настоящий растр иконки через getImage:
//      углы непрозрачны (радиус 0), рамка чёрная, бумага #F5F5F2;
//   7. частиц ветра в v2 нет: canvas-атмосферы (`data-atmosphere`) ноль, при
//      этом чип «Погода и ветер» в панели остаётся;
//   8. перф (только PERF=1, аппаратный Chromium): rAF 2,5 с на зуме 15↔17 и на
//      пане — p95 ≤33 мс, fps ≥30; по умолчанию проверка skipped;
//   9. норма кадра: тач ≥44, кегль ≥12, контраст ≥4,5:1, кислота ≤5 %,
//      прокрутки нет, свой JS маршрута ≤250 КБ gzip;
//  10. кадры 390×844 (DPR 2), десктоп, крупный план z16,8 и `v1-after.png`.
const WEB_ROOT = process.cwd();
const SHOTS_DIR = join(WEB_ROOT, "shots");
const FIXTURE = join(WEB_ROOT, "e2e", "fixtures", "v1-style-baseline.json");
const BUILDING_ID = 84742766; // тот же дом, что в S8, v2-app и v2-palette.
const CENTER: [number, number] = [37.554, 55.756];
const REDZONE_LINE_LAYERS = [
  "redzones-glow",
  "redzones-core",
  "redzones-road",
  "redzones-rail",
];

// Перф — единственная проверка, которой нужен аппаратный WebGL: штатный
// headless-shell рисует через SwiftShader (программно), и там кадр v2 стоит
// ~28 мс независимо от сцены (v1 в тех же условиях — 50 мс) — измерялся бы
// растеризатор CI, а не приложение. Поэтому перф-группа сама поднимает полный
// Chromium (аппаратный ANGLE: в прогоне приёмки NVIDIA RTX 2060 SUPER, D3D11)
// и по умолчанию пропускается: без PERF=1 её нет ни в CI, ни в обычном
// `npm run e2e`. Остальные 11 проверок идут штатным браузером и от рендерера
// не зависят.
//
// Почему не `test.use({ channel })` в describe: Playwright это запрещает —
// «Cannot use({ channel }) in a describe group, because it forces a new
// worker». Поэтому браузер поднимается руками внутри самой перф-проверки.

type MapWin = {
  __map?: {
    loaded: () => boolean;
    areTilesLoaded: () => boolean;
    isStyleLoaded: () => boolean;
    isMoving: () => boolean;
    getZoom: () => number;
    getStyle: () => { layers: Record<string, unknown>[] };
    getPaintProperty: (layer: string, prop: string) => unknown;
    getLayoutProperty: (layer: string, prop: string) => unknown;
    getLayer: (id: string) => { minzoom?: number; maxzoom?: number } | undefined;
    queryRenderedFeatures: (o?: unknown) => {
      layer: { id: string };
      properties?: Record<string, unknown>;
      id?: number | string;
    }[];
    jumpTo: (o: unknown) => void;
    easeTo: (o: unknown) => void;
    panBy: (delta: [number, number], options?: { duration: number }) => void;
    project: (lngLat: [number, number]) => { x: number; y: number };
    listImages: () => string[];
    getImage: (id: string) => {
      data: { width: number; height: number; data: Uint8Array };
    };
    getContainer: () => HTMLElement;
    getCanvas: () => HTMLCanvasElement;
  };
};

// --- WCAG 2.x: своя формула, проверка не зависит от страницы. --------------
function channel(value: number): number {
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const h = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Токены брифа — независимая копия: проверяем страницу, а не себя. */
const TOKENS = {
  bg: "#0B0B0C",
  panel: "#121214",
  line: "#2E2E30",
  paper: "#F5F5F2",
  ink: "#0B0B0C",
  muted: "#8F8F91",
  acid: "#BFE21A",
  danger: "#E21E28",
} as const;

async function waitForMap(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const map = (window as unknown as MapWin).__map;
      return Boolean(map && map.loaded() && map.areTilesLoaded());
    },
    { timeout: 90_000 },
  );
}

/**
 * Ставит камеру и ждёт отрисованный кадр: зум применён, тайлы на месте,
 * карта не движется. `jumpTo` вне анимации, чтобы замер/счёт были по кадру,
 * а не по промежуточному состоянию.
 */
async function setView(page: Page, zoom: number): Promise<void> {
  await page.evaluate(
    (options: { center: [number, number]; zoom: number }) => {
      const map = (window as unknown as MapWin).__map;
      map?.jumpTo({ center: options.center, zoom: options.zoom, pitch: 55, bearing: -25 });
    },
    { center: CENTER, zoom },
  );
  await page.waitForFunction(
    (target: number) => {
      const map = (window as unknown as MapWin).__map;
      return Boolean(map && Math.abs(map.getZoom() - target) < 0.02 && !map.isMoving());
    },
    zoom,
    { timeout: 30_000 },
  );
  // После смены зума стиль дорисовывает тайлы — ждём спокойный кадр.
  await page.waitForTimeout(400);
  await page.waitForFunction(
    () => {
      const map = (window as unknown as MapWin).__map;
      return Boolean(map && map.loaded() && map.areTilesLoaded() && !map.isMoving());
    },
    { timeout: 90_000 },
  );
  await page.waitForTimeout(500);
}

/** Контуры домов в кадре: сколько фич слоя реально отрисовано. */
async function inkFrame(page: Page): Promise<{ rendered: number; unique: number }> {
  return page.evaluate(() => {
    const map = (window as unknown as MapWin).__map;
    if (!map?.getLayer("buildings-ink")) return { rendered: -1, unique: -1 };
    const features = map.queryRenderedFeatures({ layers: ["buildings-ink"] });
    const unique = new Set(features.map((f) => String(f.id ?? "?"))).size;
    return { rendered: features.length, unique };
  });
}

// --- Дамп стиля: та же нормализация, что при снятии фикстуры. --------------
async function styleDump(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const map = (window as unknown as MapWin).__map;
    if (!map) throw new Error("карты нет");
    const norm = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(norm);
      if (value && typeof value === "object") {
        const out: Record<string, unknown> = {};
        for (const key of Object.keys(value as Record<string, unknown>).sort()) {
          out[key] = norm((value as Record<string, unknown>)[key]);
        }
        return out;
      }
      return value;
    };
    return map
      .getStyle()
      .layers.map((layer) => JSON.stringify(norm(layer)))
      .sort();
  });
}

async function stableStyleDump(page: Page): Promise<string[]> {
  let previous = "";
  let stable = 0;
  let last: string[] = [];
  for (let i = 0; i < 60; i += 1) {
    last = await styleDump(page);
    const hash = last.join("|");
    if (hash === previous) stable += 1;
    else stable = 0;
    previous = hash;
    if (stable >= 3) return last;
    await page.waitForTimeout(400);
  }
  throw new Error("стиль карты не стабилизировался за 60 замеров");
}

/** Доля пикселей кадра в пределах ±12 по каналам от цвета. */
async function colorShare(page: Page, png: Buffer, hex: string): Promise<number> {
  return page.evaluate(async (payload: { b64: string; rgb: [number, number, number] }) => {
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
    let hit = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (
        Math.abs(data[i] - payload.rgb[0]) <= 12 &&
        Math.abs(data[i + 1] - payload.rgb[1]) <= 12 &&
        Math.abs(data[i + 2] - payload.rgb[2]) <= 12
      ) {
        hit += 1;
      }
    }
    return (hit / (canvas.width * canvas.height)) * 100;
  }, {
    b64: png.toString("base64"),
    rgb: [
      parseInt(hex.slice(1, 3), 16),
      parseInt(hex.slice(3, 5), 16),
      parseInt(hex.slice(5, 7), 16),
    ] as [number, number, number],
  });
}

// --- 1. v1 не сдвинулся ----------------------------------------------------
test.describe("v1 не сдвинулся", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("1. стиль / совпадает с фикстурой: 0 расхождений, контуров v2 нет", async ({
    page,
  }) => {
    test.setTimeout(300_000);
    mkdirSync(SHOTS_DIR, { recursive: true });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));

    // Фикстура снята в тёмной теме (ночная съёмка). Тема v1 выводится из
    // высоты Солнца, поэтому без фиксации тест «зеленел» только ночью, а после
    // рассвета падал на 96 расхождениях paint-цветов. `?theme=` — штатный
    // оверрайд для тестов и скриншотов (D3/D4), поведение продукта не меняет.
    await page.goto("./?theme=dark");
    await waitForMap(page);
    const after = await stableStyleDump(page);
    const before = JSON.parse(readFileSync(FIXTURE, "utf8")).layers as string[];
    const beforeSet = new Set(before);
    const afterSet = new Set(after);

    const lost = before.filter((layer) => !afterSet.has(layer));
    const added = after.filter((layer) => !beforeSet.has(layer));
    const diffs = lost.length + added.length;
    console.log(
      `[ink] v1: слоёв до ${before.length}, после ${after.length}, ` +
        `расхождений ${diffs} (потеряно ${lost.length}, добавлено ${added.length})`,
    );
    for (const layer of lost) console.log(`[ink] v1 потеряно: ${layer.slice(0, 220)}`);
    for (const layer of added) console.log(`[ink] v1 добавлено: ${layer.slice(0, 220)}`);

    const v1Layers = await page.evaluate(() => {
      const map = (window as unknown as MapWin).__map;
      return {
        ink: Boolean(map?.getLayer("buildings-ink")),
        contour: Boolean(map?.getLayer("buildings-contour")),
      };
    });
    console.log(
      `[ink] в v1: buildings-ink ${v1Layers.ink ? "есть" : "нет"}, ` +
        `buildings-contour ${v1Layers.contour ? "есть" : "нет"}`,
    );

    await page.screenshot({ path: join(SHOTS_DIR, "v1-after.png") });

    expect(diffs, "расхождений стиля v1").toBe(0);
    expect(after.length, "слоёв в стиле v1").toBe(before.length);
    expect(v1Layers.ink, "слой чернил в v1 отсутствует").toBe(false);
    expect(v1Layers.contour, "базовый контур в v1 отсутствует").toBe(false);
    expect(errors, "ошибки страницы v1").toEqual([]);
  });
});

// --- 2–3. Контуры домов ----------------------------------------------------
test.describe("чернильные контуры", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("2. z16,5: слой есть, контуры >0 и ≤150, цвет/ширина/зум из задания", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.goto("v2/app/");
    await waitForMap(page);

    const paint = await page.evaluate(() => {
      const map = (window as unknown as MapWin).__map;
      if (!map) throw new Error("карты нет");
      return {
        layer: map.getLayer("buildings-ink") ?? null,
        color: map.getPaintProperty("buildings-ink", "line-color"),
        width: map.getPaintProperty("buildings-ink", "line-width"),
        blur: map.getPaintProperty("buildings-ink", "line-blur"),
        opacity: map.getPaintProperty("buildings-ink", "line-opacity"),
        cap: map.getLayoutProperty("buildings-ink", "line-cap"),
        join: map.getLayoutProperty("buildings-ink", "line-join"),
      };
    });

    console.log(
      `[ink] слой: minzoom ${paint.layer?.minzoom}, цвет ${paint.color}, ` +
        `ширина ${paint.width}, blur ${paint.blur ?? "нет"}, ` +
        `opacity ${JSON.stringify(paint.opacity)}, cap ${paint.cap}, join ${paint.join}`,
    );

    expect(paint.layer, "слой buildings-ink").not.toBeNull();
    expect(paint.layer?.minzoom, "minzoom контуров").toBe(INK_MIN_ZOOM);
    expect(String(paint.color).toUpperCase(), "цвет контура").toBe(INK_COLOR.toUpperCase());
    expect(Number(paint.width), "ширина контура").toBeGreaterThanOrEqual(1.5);
    expect(Number(paint.width), "ширина контура").toBeLessThanOrEqual(2);
    expect(Number(paint.width), "ширина — константа задания").toBeCloseTo(INK_WIDTH_PX, 5);
    expect(paint.blur ?? 0, "blur у контура").toBe(0);
    expect(paint.cap, "концы линии без скруглений").toBe("butt");
    expect(paint.join, "стыки без скруглений").toBe("miter");
    // P3.6d: непрозрачность — рампа 2D→3D, а не константа 0/1.
    expect(
      JSON.stringify(paint.opacity),
      "line-opacity — плавная рампа 14,5→16",
    ).toBe(JSON.stringify(inkOpacityExpression()));

    await setView(page, 16.5);
    const frame = await inkFrame(page);
    console.log(
      `[ink] z16,5: контуров ${frame.rendered} (уникальных ${frame.unique}), ` +
        `порог высоты ${INK_MIN_HEIGHT_M} м`,
    );
    expect(frame.rendered, "контуры на z16,5 нарисованы").toBeGreaterThan(0);
    expect(frame.rendered, "контуров на z16,5 не больше 150").toBeLessThanOrEqual(150);
  });

  test("3. плавный ввод: ниже z14,5 ink 0; z14,5–16 частично прозрачен, контур с z12,5", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.goto("v2/app/");
    await waitForMap(page);

    // Базовый контур: заливка с контуром #2E2E30 с z12,5, без градиента/blur.
    const contour = await page.evaluate(() => {
      const map = (window as unknown as MapWin).__map;
      if (!map) throw new Error("карты нет");
      return {
        layer: map.getLayer("buildings-contour") ?? null,
        outline: map.getPaintProperty("buildings-contour", "fill-outline-color"),
        fill: map.getPaintProperty("buildings-contour", "fill-color"),
        opacity: map.getPaintProperty("buildings-contour", "fill-opacity"),
        antialias: map.getPaintProperty("buildings-contour", "fill-antialias"),
      };
    });
    console.log(
      `[ink] базовый контур: minzoom ${contour.layer?.minzoom}, maxzoom ${contour.layer?.maxzoom}, ` +
        `outline ${contour.outline}, fill ${contour.fill}, ` +
        `opacity ${contour.opacity}, antialias ${contour.antialias}`,
    );
    expect(contour.layer, "слой buildings-contour").not.toBeNull();
    expect(contour.layer?.minzoom, "minzoom базового контура").toBe(12.5);
    expect(contour.layer?.maxzoom, "maxzoom базового контура").toBe(CONTOUR_MAX_ZOOM);
    expect(String(contour.outline).toUpperCase(), "цвет контура").toBe(
      "#2E2E30",
    );
    // Заливка невидима цветом, а не прозрачностью: контур остаётся плотным.
    expect(String(contour.fill).replace(/\s/g, ""), "заливка прозрачна по цвету").toBe(
      "rgba(0,0,0,0)",
    );
    expect(contour.opacity, "непрозрачность заливки").toBe(1);
    expect(contour.antialias, "контур включён (antialias)").toBe(true);

    // P3.6d: ink-линия вводится плавно — фичи есть с z14,5, но непрозрачность
    // на этих зумах меньше 1; базовый контур при этом работает как раньше.
    for (const zoom of [15.9, 15, 14.9]) {
      await setView(page, zoom);
      const ink = await inkFrame(page);
      const base = await page.evaluate(
        () =>
          (window as unknown as MapWin).__map?.queryRenderedFeatures({
            layers: ["buildings-contour"],
          }).length ?? -1,
      );
      console.log(
        `[ink] z${zoom}: buildings-ink ${ink.rendered}, рампа ${inkOpacityForZoom(zoom).toFixed(2)}, ` +
          `контур ${base}`,
      );
      expect(ink.rendered, `чернильные контуры на z${zoom} есть`).toBeGreaterThan(0);
      expect(inkOpacityForZoom(zoom), `непрозрачность ink на z${zoom} > 0`).toBeGreaterThan(0);
      expect(inkOpacityForZoom(zoom), `непрозрачность ink на z${zoom} < 1`).toBeLessThan(1);
      expect(base, `базовый контур на z${zoom}`).toBeGreaterThan(0);
    }

    // Ниже начала рампы чернильной линии нет. Считать фичи через
    // queryRenderedFeatures на z14,4 нельзя: MapLibre отдаёт фичи
    // overzoom-тайлов (z15) и сверяет minzoom слоя с зумом ТАЙЛА, а не камеры
    // (поэтому 167 фич при выключенном слое). Проверяем контракт стиля и
    // значение рампы — при minzoom 14,5 и альфе 0 линия не рисуется.
    await setView(page, 14.4);
    const belowInk = await page.evaluate(() => {
      const map = (window as unknown as MapWin).__map;
      if (!map) throw new Error("карты нет");
      return {
        minzoom: map.getLayer("buildings-ink")?.minzoom ?? null,
        zoom: map.getZoom(),
      };
    });
    console.log(
      `[ink] z${belowInk.zoom.toFixed(2)}: minzoom слоя ${belowInk.minzoom}, ` +
        `рампа ${inkOpacityForZoom(belowInk.zoom).toFixed(2)}`,
    );
    expect(belowInk.zoom, "камера ниже рампы").toBeLessThan(14.5);
    expect(belowInk.minzoom, "слой выключен ниже z14,5").toBe(14.5);
    expect(inkOpacityForZoom(belowInk.zoom), "непрозрачность ink ниже z14,5").toBe(0);

    // Ниже z12,5 контуров нет вовсе.
    await setView(page, 12.4);
    const below = await page.evaluate(
      () =>
        (window as unknown as MapWin).__map?.queryRenderedFeatures({
          layers: ["buildings-contour"],
        }).length ?? -1,
    );
    console.log(`[ink] z12,4: контур ${below}`);
    expect(below, "базовый контур на z12,4").toBe(0);
  });

  test("4. выше z17 — контуры есть и их ≤60", async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto("v2/app/");
    await waitForMap(page);

    await setView(page, 17.5);
    const frame = await inkFrame(page);
    console.log(`[ink] z17,5: контуров ${frame.rendered} (уникальных ${frame.unique})`);
    expect(frame.rendered, "контуры на z17,5 нарисованы").toBeGreaterThan(0);
    expect(frame.rendered, "контуров на z17,5 не больше 60").toBeLessThanOrEqual(60);
  });
});

// --- 5. Стройки — плоская краска ------------------------------------------
test.describe("стройки v2", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("5. redzones без blur: line-blur 0, ширина 1, цвет #E21E28, opacity 1", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.goto("v2/app/");
    await waitForMap(page);

    const painted = await page.evaluate((layers: string[]) => {
      const map = (window as unknown as MapWin).__map;
      if (!map) throw new Error("карты нет");
      return layers.map((id) => ({
        id,
        exists: Boolean(map.getLayer(id)),
        blur: map.getPaintProperty(id, "line-blur"),
        width: map.getPaintProperty(id, "line-width"),
        color: map.getPaintProperty(id, "line-color"),
        opacity: map.getPaintProperty(id, "line-opacity"),
      }));
    }, REDZONE_LINE_LAYERS);

    for (const layer of painted) {
      console.log(
        `[ink] ${layer.id}: blur ${layer.blur}, ширина ${layer.width}, ` +
          `цвет ${layer.color}, opacity ${layer.opacity}`,
      );
      expect(layer.exists, `слой ${layer.id}`).toBe(true);
      expect(layer.blur, `${layer.id}: line-blur`).toBe(0);
      expect(layer.width, `${layer.id}: ширина`).toBe(1);
      expect(String(layer.color).toUpperCase(), `${layer.id}: цвет`).toBe(
        TOKENS.danger.toUpperCase(),
      );
      expect(layer.opacity, `${layer.id}: непрозрачность`).toBe(1);
    }
  });
});

// --- 6. Маршруты и изохроны выключены --------------------------------------
test.describe("маршруты и изохроны v2", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("6. routes-* и isochrone-* погашены; маршруты — только ручным чипом", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.goto("v2/app/");
    await waitForMap(page);

    const hidden = await page.evaluate(() => {
      const map = (window as unknown as MapWin).__map;
      if (!map) throw new Error("карты нет");
      const ids = [
        "routes-glow",
        "routes-line",
        "routes-dots",
        "isochrone-fill",
        "isochrone-line",
      ];
      return ids.map((id) => ({
        id,
        exists: Boolean(map.getLayer(id)),
        visibility: map.getLayoutProperty(id, "visibility"),
      }));
    });
    for (const layer of hidden) {
      console.log(`[ink] ${layer.id}: visibility ${layer.visibility}`);
      expect(layer.exists, `слой ${layer.id}`).toBe(true);
      expect(layer.visibility, `${layer.id}: visibility`).toBe("none");
    }

    // Чип «Маршруты» в панели v2 — ручной (как в v1): в кадре по умолчанию
    // маршрутов нет, а включение чипа их возвращает. Это поведение закреплено
    // существующим `v2-app.spec.ts` (пункт 4), поэтому мы его не ломаем:
    // проверяем, что до включения слои погашены, после — оживают ровно по чипу,
    // а изохроны остаются погашенными всегда.
    await page.locator("[data-v2-layers-pill]").click();
    await page.locator("[data-v2-group='works']").click();
    const routes = page.locator('[data-v2-chip="routes"]');
    await expect(routes).toBeVisible();
    if ((await routes.getAttribute("aria-checked")) !== "true") await routes.click();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(600);

    const afterToggle = await page.evaluate(() => {
      const map = (window as unknown as MapWin).__map;
      return {
        routesLine: map?.getLayoutProperty("routes-line", "visibility"),
        isochroneFill: map?.getLayoutProperty("isochrone-fill", "visibility"),
        rendered: map?.queryRenderedFeatures({ layers: ["routes-line"] }).length ?? -1,
      };
    });
    console.log(
      `[ink] после чипа «Маршруты»: routes-line ${afterToggle.routesLine}, ` +
        `isochrone-fill ${afterToggle.isochroneFill}, фич ${afterToggle.rendered}`,
    );
    expect(afterToggle.routesLine, "маршруты возвращаются чипом (v1-паритет)").toBe(
      "visible",
    );
    // Без выбранного дома маршрутов нет: источник пуст.
    expect(afterToggle.rendered, "маршрутов без выбора дома не рисуется").toBe(0);
    expect(afterToggle.isochroneFill, "изохроны в v2 не включаются").toBe("none");

    // Выключили чип — снова погашено. Панель помнит раскрытую группу, поэтому
    // кликаем по чипу, только если он уже виден, иначе раскрываем «Стройки».
    await page.locator("[data-v2-layers-pill]").click();
    const routesAgain = page.locator('[data-v2-chip="routes"]');
    if (!(await routesAgain.isVisible())) {
      await page.locator("[data-v2-group='works']").click();
    }
    await routesAgain.click();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
    const back = await page.evaluate(
      () =>
        (window as unknown as MapWin).__map?.getLayoutProperty("routes-line", "visibility"),
    );
    expect(back, "маршруты снова погашены").toBe("none");
  });
});

// --- 7. Плашка POI — квадрат ----------------------------------------------
test.describe("плашка POI v2", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("7. растр иконки: прямоугольник с бумагой #F5F5F2 и чёрной рамкой", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.goto("v2/app/");
    await waitForMap(page);
    await page.waitForFunction(
      () => {
        const map = (window as unknown as MapWin).__map;
        return Boolean(map && map.listImages().some((id) => id.startsWith("poi-light-")));
      },
      { timeout: 60_000 },
    );

    const image = await page.evaluate(() => {
      const map = (window as unknown as MapWin).__map;
      if (!map) throw new Error("карты нет");
      const id = map.listImages().find((name) => name.startsWith("poi-light-"));
      if (!id) throw new Error("иконки POI не зарегистрированы");
      const { width, height, data } = map.getImage(id).data;
      const at = (x: number, y: number): number[] => {
        const i = (y * width + x) * 4;
        return [data[i], data[i + 1], data[i + 2], data[i + 3]];
      };
      const near = (rgb: number[], hex: string, tolerance = 10): boolean => {
        const expected = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
        return expected.every((value, i) => Math.abs(rgb[i] - value) <= tolerance);
      };
      return {
        id,
        width,
        height,
        topLeft: at(0, 0),
        topRight: at(width - 1, 0),
        bottomLeft: at(0, height - 1),
        bottomRight: at(width - 1, height - 1),
        // Пиксель рамки: у квадрата рамка 1 CSS px = 2 device px по краю.
        frameTop: at(Math.floor(width / 2), 0),
        // Бумага: угол внутри рамки, далеко от глифа в центре.
        paper: at(Math.round(width * 0.2), Math.round(height * 0.2)),
        paperHex: "#F5F5F2",
        isPaper: near(at(Math.round(width * 0.2), Math.round(height * 0.2)), "#F5F5F2"),
      };
    });

    console.log(
      `[ink] иконка ${image.id}: ${image.width}×${image.height}, ` +
        `углы ${JSON.stringify([image.topLeft, image.topRight, image.bottomLeft, image.bottomRight])}, ` +
        `рамка ${JSON.stringify(image.frameTop)}, бумага ${JSON.stringify(image.paper)}`,
    );

    // Квадрат: углы непрозрачны (у капли v1 они прозрачные).
    for (const [name, pixel] of [
      ["левый верх", image.topLeft],
      ["правый верх", image.topRight],
      ["левый низ", image.bottomLeft],
      ["правый низ", image.bottomRight],
    ] as const) {
      expect(pixel[3], `угол «${name}» непрозрачен`).toBe(255);
    }
    // Рамка — чернила (не белая обводка капли v1).
    expect(Math.max(image.frameTop[0], image.frameTop[1], image.frameTop[2])).toBeLessThanOrEqual(60);
    // Бумага плашки — #F5F5F2, не белый круг и не подложка.
    expect(image.isPaper, `бумага плашки ${image.paperHex}`).toBe(true);
  });
});

// --- 8. Частиц ветра в v2 нет ---------------------------------------------
test.describe("частицы v2", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("8. canvas-атмосферы нет, чип «Погода и ветер» остаётся", async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto("v2/app/");
    await waitForMap(page);
    await page.waitForTimeout(2500); // погода приходит сетью; ждём, если бы canvas был

    const atmosphere = await page.evaluate(() => {
      const canvases = Array.from(document.querySelectorAll("[data-atmosphere]"));
      const glCanvas = document.querySelectorAll(".maplibregl-canvas").length;
      return {
        canvases: canvases.length,
        particles: canvases.map(
          (el) => (el as HTMLElement).dataset.atmosphereParticles ?? null,
        ),
        glCanvas,
      };
    });
    console.log(
      `[ink] атмосфера v2: канвасов ${atmosphere.canvases}, ` +
        `частиц ${JSON.stringify(atmosphere.particles)}, GL-канвасов ${atmosphere.glCanvas}`,
    );
    expect(atmosphere.canvases, "canvas атмосферы в v2").toBe(0);

    // Чип остаётся: слой «Погода и ветер» никуда не делся.
    await page.locator("[data-v2-layers-pill]").click();
    const chip = page.locator('[data-v2-chip="weather"]');
    await expect(chip).toBeVisible();
    console.log(`[ink] чип «Погода и ветер»: ${await chip.getAttribute("aria-checked")}`);
  });
});

// --- 9. Перф (только PERF=1, аппаратный WebGL) -----------------------------
test.describe("перф", () => {
  test.skip(
    !process.env.PERF,
    "перф — только по PERF=1: CI-растеризатор (SwiftShader) не меряет приложение",
  );

  test("9. зум 15↔17 и пан: p95 ≤33 мс, fps ≥30 (GPU-Chromium)", async ({
    baseURL,
  }) => {
    test.setTimeout(300_000);
    // Свой браузер: полный Chromium с аппаратным ANGLE. Если канала нет
    // (например, на машине без установленного chromium), честно откатываемся
    // на штатный и говорим об этом в отчёте — числа будут про SwiftShader.
    let browser: Browser;
    let hardware = true;
    try {
      browser = await chromium.launch({ channel: "chromium" });
    } catch {
      hardware = false;
      browser = await chromium.launch();
    }
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
    });
    try {
      const page = await context.newPage();
      await page.goto(new URL("v2/app/", baseURL).href);
      await waitForMap(page);

      const stats = await page.evaluate(async () => {
        const map = (window as unknown as MapWin).__map;
        if (!map) throw new Error("карты нет");
        const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

        // Рендерер — в отчёт: на SwiftShader числа не про приложение.
        const probe = document.createElement("canvas").getContext("webgl2") as
          | WebGL2RenderingContext
          | null;
        const debug = probe?.getExtension("WEBGL_debug_renderer_info");
        const renderer = debug
          ? String(probe?.getParameter(debug.UNMASKED_RENDERER_WEBGL))
          : "неизвестен";

        const measure = async (
          durationMs: number,
          animate: () => void,
          perFrame?: () => void,
        ): Promise<{ frames: number; p50: number; p95: number; fps: number }> => {
          const deltas: number[] = [];
          let last = 0;
          let active = true;
          const loop = (time: number) => {
            if (!active) return;
            if (last) deltas.push(time - last);
            last = time;
            perFrame?.();
            requestAnimationFrame(loop);
          };
          requestAnimationFrame(loop);
          await sleep(400); // прогрев: первые кадры после смены зума
          const started = performance.now();
          const warmup = deltas.length;
          animate();
          await sleep(durationMs);
          active = false;
          const window = deltas.slice(warmup);
          const sorted = [...window].sort((a, b) => a - b);
          const pick = (p: number) =>
            sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)))] ?? 0;
          return {
            frames: window.length,
            p50: pick(0.5),
            p95: pick(0.95),
            fps: (window.length / (performance.now() - started)) * 1000,
          };
        };

        // Зум 15↔17: обе стороны анимации камеры внутри окна замера.
        const zoom = await measure(2500, () => {
          map.easeTo({ zoom: 17, duration: 1200, essential: true });
          setTimeout(() => map.easeTo({ zoom: 15, duration: 1200, essential: true }), 1250);
        });
        await sleep(500);
        // Пан — та же методика, что в штатном `perf-probe.tsx`: непрерывный
        // panBy на кадр (без moveend-хитчей) 2,5 с.
        const pan = await measure(
          2500,
          () => undefined,
          () => map.panBy([2.6, 1.2], { duration: 0 }),
        );
        return { renderer, zoom, pan };
      });

      const line = (name: string, stat: typeof stats.zoom) =>
        `[ink] ${name}: кадров ${stat.frames}, p50 ${stat.p50.toFixed(1)} мс, ` +
        `p95 ${stat.p95.toFixed(1)} мс, fps ${stat.fps.toFixed(1)}`;
      console.log(
        `[ink] рендерер: ${stats.renderer}${hardware ? "" : " (канал chromium недоступен — fallback)"}`,
      );
      console.log(line("зум 15↔17", stats.zoom));
      console.log(line("пан", stats.pan));

      for (const [name, stat] of [
        ["зум 15↔17", stats.zoom],
        ["пан", stats.pan],
      ] as const) {
        expect(stat.frames, `${name}: кадры шли`).toBeGreaterThan(10);
        expect(stat.p95, `${name}: p95`).toBeLessThanOrEqual(33);
        expect(stat.fps, `${name}: fps`).toBeGreaterThanOrEqual(30);
      }
    } finally {
      await context.close();
      await browser.close();
    }
  });
});

// --- 10. Норма кадра ------------------------------------------------------
test.describe("норма кадра", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("10. тач ≥44, кегль ≥12, контраст ≥4,5:1, кислота ≤5 %, без прокрутки, JS ≤250 КБ", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.goto("v2/app/");
    await waitForMap(page);

    const scroll = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      bodyHeight: document.body.scrollHeight,
      scrollWidth: document.documentElement.scrollWidth,
      innerHeight: window.innerHeight,
      innerWidth: window.innerWidth,
    }));
    console.log(
      `[ink] прокрутка: ${scroll.scrollHeight}/${scroll.innerHeight} px, ` +
        `${scroll.scrollWidth}/${scroll.innerWidth} px`,
    );
    expect(scroll.scrollHeight).toBeLessThanOrEqual(844);
    expect(scroll.bodyHeight).toBeLessThanOrEqual(844);
    expect(scroll.scrollWidth).toBeLessThanOrEqual(390);

    const targets = await page.evaluate(() => {
      const heights: Record<string, number> = {};
      const selectors: Record<string, string> = {
        search: "[data-v2-search-toggle]",
        pill: "[data-v2-layers-pill]",
        now: "[data-v2-now]",
        close: "[data-v2-card-close]",
        slider: "[data-v2-timeline-slider]",
      };
      for (const [key, selector] of Object.entries(selectors)) {
        const el = document.querySelector(selector);
        heights[key] = el ? el.getBoundingClientRect().height : 0;
      }
      return heights;
    });
    console.log(`[ink] тач: ${JSON.stringify(targets)}`);
    for (const [key, height] of Object.entries(targets)) {
      expect(height, `тач «${key}»`).toBeGreaterThanOrEqual(44);
    }

    // Кегль подписей на карте — ≥12 px.
    const labelSizes = await page.evaluate(() => {
      const sizes: number[] = [];
      for (const marker of Array.from(document.querySelectorAll(".maplibregl-marker"))) {
        const box = marker.getBoundingClientRect();
        if (box.width < 8 || box.height < 8) continue;
        if (getComputedStyle(marker as HTMLElement).pointerEvents !== "none") continue;
        const inner = marker.querySelector("div > div") as HTMLElement | null;
        if (!inner || !(inner.textContent ?? "").trim()) continue;
        sizes.push(Number.parseFloat(getComputedStyle(inner).fontSize));
      }
      return sizes;
    });
    console.log(`[ink] подписи: ${labelSizes.length}, кегли ${JSON.stringify(labelSizes)}`);
    expect(labelSizes.length, "подписи найдены").toBeGreaterThanOrEqual(2);
    for (const size of labelSizes) expect(size, "кегль подписи").toBeGreaterThanOrEqual(12);

    // Контраст — по формуле WCAG, независимые пары токенов.
    const pairs: [string, string, string][] = [
      ["бумага на чёрном", TOKENS.paper, TOKENS.bg],
      ["чёрный на бумаге", TOKENS.ink, TOKENS.paper],
      ["вторичный на панели", TOKENS.muted, TOKENS.panel],
      ["кислота на чёрном", TOKENS.acid, TOKENS.bg],
      ["чернила на бумаге", "#0B0B0C", V2_PAPER],
    ];
    let worst = Number.POSITIVE_INFINITY;
    for (const [name, fg, bg] of pairs) {
      const value = contrast(fg, bg);
      worst = Math.min(worst, value);
      console.log(`[ink] контраст «${name}»: ${value.toFixed(2)}:1`);
      expect(value, `контраст «${name}»`).toBeGreaterThanOrEqual(4.5);
    }

    const png = await page.screenshot();
    const acid = await colorShare(page, png, TOKENS.acid);
    console.log(`[ink] кислота: ${acid.toFixed(2)} %, худший контраст ${worst.toFixed(2)}:1`);
    expect(acid, "доля кислоты").toBeLessThanOrEqual(5);

    // Свой JS маршрута — по собранному dist (как v2-app).
    const distHtml = join(WEB_ROOT, "dist", "v2", "app", "index.html");
    const baselineHtml = join(WEB_ROOT, "dist", "index.html");
    if (existsSync(distHtml) && existsSync(baselineHtml)) {
      const html = readFileSync(distHtml, "utf8");
      const baseline = readFileSync(baselineHtml, "utf8");
      const scripts = (source: string): string[] =>
        Array.from(source.matchAll(/<script[^>]+src="([^"]+\.js)"/g))
          .map((match) => match[1].replace(/^\/puls-moskvy\//, ""))
          .filter((src) => !src.includes("_next/static/chunks/polyfills"));
      const own = scripts(html);
      const shared = new Set(scripts(baseline));
      const routeOnly = own.filter((src) => !shared.has(src));
      const sizeOf = (file: string): number => {
        const path = join(WEB_ROOT, "dist", file);
        return existsSync(path) ? gzipSync(readFileSync(path)).length : 0;
      };
      const routeBytes = routeOnly.reduce((sum, src) => sum + sizeOf(src), 0);
      console.log(
        `[ink] JS маршрута: ${(routeBytes / 1024).toFixed(1)} КБ gzip ` +
          `(${routeOnly.length} файлов)`,
      );
      expect(routeOnly.length, "свои чанки маршрута").toBeGreaterThan(0);
      expect(routeBytes, "свой JS ≤ 250 КБ gzip").toBeLessThanOrEqual(250 * 1024);
    }
  });
});

// --- 11. Кадры ------------------------------------------------------------
test.describe("кадры", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("11. v2-ink-default/card/layers/search, десктоп и крупный план z16,8", async ({
    page,
  }) => {
    test.setTimeout(300_000);
    mkdirSync(SHOTS_DIR, { recursive: true });

    await page.goto("v2/app/?t=19:00");
    await waitForMap(page);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: join(SHOTS_DIR, "v2-ink-default.png") });

    await page.locator("[data-v2-layers-pill]").click();
    await expect(page.locator("[data-v2-layers-panel]")).toBeVisible();
    await page.locator("[data-v2-group='works']").click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(SHOTS_DIR, "v2-ink-layers.png") });

    await page.keyboard.press("Escape");
    await page.locator("[data-v2-search-toggle]").click();
    await page.locator("[data-v2-search-input]").fill("улица");
    await expect
      .poll(() => page.locator("[data-v2-suggestion]").count(), { timeout: 45_000 })
      .toBeGreaterThan(0);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(SHOTS_DIR, "v2-ink-search.png") });

    await page.goto(`v2/app/?building=${BUILDING_ID}`);
    await expect(page.locator("#building-sheet")).toHaveAttribute("data-sheet", "open", {
      timeout: 90_000,
    });
    await page.waitForTimeout(2500);
    await page.screenshot({ path: join(SHOTS_DIR, "v2-ink-card.png") });

    // Крупный план домов с контурами (z16,8) — тот же лист, без карточки.
    await page.goto("v2/app/");
    await waitForMap(page);
    await setView(page, 16.8);
    await page.waitForTimeout(600);
    await page.screenshot({ path: join(SHOTS_DIR, "v2-ink-zoom16.png") });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`v2/app/?t=19:00&building=${BUILDING_ID}`);
    await waitForMap(page);
    await expect(page.locator("#building-sheet")).toHaveAttribute("data-sheet", "open", {
      timeout: 90_000,
    });
    await page.waitForTimeout(2500);
    await page.screenshot({ path: join(SHOTS_DIR, "v2-ink-desktop.png") });

    for (const file of [
      "v2-ink-default.png",
      "v2-ink-layers.png",
      "v2-ink-search.png",
      "v2-ink-card.png",
      "v2-ink-zoom16.png",
      "v2-ink-desktop.png",
      "v1-after.png",
    ]) {
      const path = join(SHOTS_DIR, file);
      expect(statSync(path).size, `${file} не пустой`).toBeGreaterThan(20_000);
    }
  });
});

// --- 12. Константы связки v2 ----------------------------------------------
test("12. связка v2: значения языка и палитры совпадают с заданием", () => {
  expect(V2_SKIN.ink, "контуры в v2 включены").toBe(true);
  expect(V2_SKIN.flatRedzones, "плоские стройки в v2").toBe(true);
  expect(V2_SKIN.hideRouteOverlays, "маршруты в v2 скрыты").toBe(true);
  expect(V2_SKIN.poiPlate.paper.toUpperCase(), "бумага плашки").toBe(
    TOKENS.paper.toUpperCase(),
  );
  expect(V2_SKIN.poiPlate.radius, "радиус плашки").toBe(0);
  expect(V2_SKIN.poiPlate.borderPx, "рамка плашки").toBe(1);
  expect(V2_PALETTE.redzone.toUpperCase(), "красный строек").toBe(
    TOKENS.danger.toUpperCase(),
  );
  expect(INK_MIN_ZOOM, "начало рампы контуров").toBe(14.5);
  expect(INK_FADE_FULL_ZOOM, "конец рампы контуров").toBe(16);
  expect(inkOpacityForZoom(14.5), "ink на z14,5").toBe(0);
  expect(inkOpacityForZoom(15), "ink на z15,0 — частично").toBeGreaterThan(0);
  expect(inkOpacityForZoom(15), "ink на z15,0 — меньше полной").toBeLessThan(1);
  expect(inkOpacityForZoom(16), "ink на z16 — полная").toBe(1);
  expect(CONTOUR_MAX_ZOOM, "maxzoom базового контура").toBe(16);
  expect(INK_MIN_HEIGHT_M, "порог высоты").toBeGreaterThan(0);
  expect(CONTOUR_MIN_ZOOM, "порог базового контура").toBe(12.5);
  expect(CONTOUR_COLOR.toUpperCase(), "цвет базового контура").toBe("#2E2E30");
  expect(CONTOUR_LAYER_ID, "id базового контура").toBe("buildings-contour");
  console.log(
    `[ink] связка: ink ${V2_SKIN.ink}, flatRedzones ${V2_SKIN.flatRedzones}, ` +
      `hideRoutes ${V2_SKIN.hideRouteOverlays}, плашка ${V2_SKIN.poiPlate.paper}`,
  );
});
