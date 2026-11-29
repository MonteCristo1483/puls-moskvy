import { chromium, test, expect, type Browser, type Page } from "@playwright/test";
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  SILHOUETTE_ATTR,
  SILHOUETTE_CAP_Z16,
  SILHOUETTE_CAP_Z17,
  SILHOUETTE_COLOR,
  SILHOUETTE_FULL_ZOOM,
  SILHOUETTE_MIN_HEIGHT_M,
  SILHOUETTE_MIN_ZOOM,
  SILHOUETTE_QUERY_INTERVAL_MS,
  SILHOUETTE_WIDTH_CSS_PX,
  silhouetteAlphaForZoom,
  silhouetteCapForZoom,
} from "../app/map/silhouette";
import { inkOpacityExpression, inkOpacityForZoom } from "../app/map/ink";
import { V2_SKIN } from "../app/v2/app/skin-v2";

// ── Приёмка P3.3b «Пульс Москвы» · силуэтный контур ─────────────────────────
//
// 1. z16,5: canvas-силуэт нарисован, «чернильных» пикселей > 0, силуэтов ≤150;
//    точная проекция движка (не формула), DPR-масштаб, 2 CSS px, #1A1917,
//    альфа 1 (конец рампы);
// 2. ниже z14,5 (14,4 и 14): canvas пуст, пикселей 0, силуэтов 0;
// 2b. плавный ввод 2D→3D: z15,0 — силуэт есть и его альфа 0,3–0,7, z16 — 1;
//    ink-линия той же рампой (14,5 → 0, 16 → 1); порог «ниже 14,5 нет» — прежний;
// 3. z17,5: силуэты есть и их ≤60;
// 4. оверлей не перехватывает клики: elementFromPoint в центре — canvas карты;
// 5. в v1 canvas-силуэта нет вовсе (ни на одном зуме), stats не публикуются;
// 6. связка: флаг v2, кап по зуму, цвет/толщина/порог высоты — из задания;
// 7. кадры default / zoom16 / desktop;
// 8. перф (PERF=1, аппаратный Chromium): зум 15↔17 и пан на z16,5 —
//    p95 ≤33 мс, fps ≥30, силуэт при этом реально рисуется.
const WEB_ROOT = process.cwd();
const SHOTS_DIR = join(WEB_ROOT, "shots");
const CENTER: [number, number] = [37.554, 55.756];

type MapWin = {
  __map?: {
    loaded: () => boolean;
    areTilesLoaded: () => boolean;
    isMoving: () => boolean;
    getZoom: () => number;
    getLayer: (id: string) => { minzoom?: number; maxzoom?: number } | undefined;
    getPaintProperty: (layer: string, prop: string) => unknown;
    queryRenderedFeatures: (o?: unknown) => unknown[];
    jumpTo: (o: unknown) => void;
    easeTo: (o: unknown) => void;
    panBy: (delta: [number, number], options?: { duration: number }) => void;
    getContainer: () => HTMLElement;
    getCanvas: () => HTMLCanvasElement;
  };
  __silhouetteStats?: {
    zoom: number;
    candidates: number;
    silhouettes: number;
    alpha: number;
    exactProjection: boolean;
    drawMs: number;
    queryMs: number;
  };
};

async function waitForMap(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const map = (window as unknown as MapWin).__map;
      return Boolean(map && map.loaded() && map.areTilesLoaded());
    },
    { timeout: 90_000 },
  );
}

/** Ставит камеру и ждёт спокойный отрисованный кадр (как в v2-ink). */
async function setView(page: Page, zoom: number): Promise<void> {
  await page.evaluate(
    (options: { center: [number, number]; zoom: number }) => {
      (window as unknown as MapWin).__map?.jumpTo({
        center: options.center,
        zoom: options.zoom,
        pitch: 55,
        bearing: -25,
      });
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
  await page.waitForFunction(
    () => {
      const map = (window as unknown as MapWin).__map;
      return Boolean(map && map.loaded() && map.areTilesLoaded() && !map.isMoving());
    },
    { timeout: 90_000 },
  );
  // moveend/zoomend → force-перерисовка силуэта; даём ей пройти.
  await page.waitForTimeout(500);
}

/** Ждёт, пока модуль опубликует кадр на нужном зуме. */
async function waitForZoomStats(page: Page, zoom: number, silhouettes: number): Promise<void> {
  await page.waitForFunction(
    (expected: { zoom: number; silhouettes: number }) => {
      const stats = (window as unknown as MapWin).__silhouetteStats;
      return Boolean(
        stats &&
          Math.abs(stats.zoom - expected.zoom) < 0.05 &&
          stats.silhouettes === expected.silhouettes,
      );
    },
    { zoom, silhouettes },
    { timeout: 30_000 },
  );
}

type SilhouetteInfo = {
  exists: boolean;
  stats: MapWin["__silhouetteStats"] | null;
  dataset: Record<string, string | undefined>;
  canvas: {
    width: number;
    height: number;
    clientWidth: number;
    clientHeight: number;
    pointerEvents: string;
    position: string;
    ariaHidden: string | null;
    role: string | null;
    dpr: number;
    rect: { x: number; y: number; width: number; height: number };
    containerRect: { x: number; y: number; width: number; height: number };
  } | null;
  pixels: { opaque: number; ink: number; total: number; sample: [number, number, number, number] };
  elementAtCenter: { tag: string; className: string } | null;
  layers: { ink: boolean; contour: boolean };
  contourMaxZoom: number | undefined;
  inkOpacity: unknown;
  inkRendered: number;
  contourRendered: number;
};

async function silhouetteInfo(page: Page): Promise<SilhouetteInfo> {
  return page.evaluate((attr: string) => {
    const map = (window as unknown as MapWin).__map;
    const canvas = document.querySelector(`canvas[${attr}]`) as HTMLCanvasElement | null;
    const layers = {
      ink: Boolean(map?.getLayer("buildings-ink")),
      contour: Boolean(map?.getLayer("buildings-contour")),
    };
    // P3.6d: с z16 базовый контур снят (maxzoom 16), у ink-линии — плавная
    // рампа непрозрачности; canvas-силуэт рисует кромку крыши.
    const contourMaxZoom = map?.getLayer("buildings-contour")?.maxzoom;
    const inkOpacity = map?.getPaintProperty("buildings-ink", "line-opacity");
    const inkRendered = map
      ? map.queryRenderedFeatures({ layers: ["buildings-ink"] }).length
      : -1;
    const contourRendered = map
      ? map.queryRenderedFeatures({ layers: ["buildings-contour"] }).length
      : -1;
    if (!canvas) {
      return {
        exists: false,
        stats: (window as unknown as MapWin).__silhouetteStats ?? null,
        dataset: {},
        canvas: null,
        pixels: { opaque: 0, ink: 0, total: 0, sample: [0, 0, 0, 0] },
        elementAtCenter: null,
        layers,
        contourMaxZoom,
        inkOpacity,
        inkRendered,
        contourRendered,
      };
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas 2d недоступен");
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let opaque = 0;
    let ink = 0;
    let sample: [number, number, number, number] = [0, 0, 0, 0];
    let bestAlpha = -1;
    for (let i = 0; i < data.length; i += 4) {
      const alpha = data[i + 3];
      if (alpha > 0) opaque += 1;
      // «Чернила»: непрозрачный пиксель, все каналы тёмные (антиалиасинг
      // даёт полупрозрачные края — их считаем только при alpha ≥ 64).
      if (
        alpha >= 64 &&
        data[i] <= 90 &&
        data[i + 1] <= 90 &&
        data[i + 2] <= 90
      ) {
        ink += 1;
      }
      if (alpha > bestAlpha) {
        bestAlpha = alpha;
        sample = [data[i], data[i + 1], data[i + 2], alpha];
      }
    }
    const rect = canvas.getBoundingClientRect();
    const container = map?.getContainer().getBoundingClientRect();
    const hit = document.elementFromPoint(
      window.innerWidth / 2,
      rect.y + rect.height / 2,
    ) as HTMLElement | null;
    const css = getComputedStyle(canvas);
    return {
      exists: true,
      stats: (window as unknown as MapWin).__silhouetteStats ?? null,
      dataset: { ...canvas.dataset },
      canvas: {
        width: canvas.width,
        height: canvas.height,
        clientWidth: canvas.clientWidth,
        clientHeight: canvas.clientHeight,
        pointerEvents: css.pointerEvents,
        position: css.position,
        ariaHidden: canvas.getAttribute("aria-hidden"),
        role: canvas.getAttribute("role"),
        dpr: window.devicePixelRatio,
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        containerRect: {
          x: container?.x ?? 0,
          y: container?.y ?? 0,
          width: container?.width ?? 0,
          height: container?.height ?? 0,
        },
      },
      pixels: { opaque, ink, total: canvas.width * canvas.height, sample },
      elementAtCenter: hit
        ? { tag: hit.tagName, className: String(hit.className ?? "") }
        : null,
      layers,
      contourMaxZoom,
      inkOpacity,
      inkRendered,
      contourRendered,
    };
  }, SILHOUETTE_ATTR);
}

async function waitForSilhouettes(page: Page, min: number): Promise<void> {
  await page.waitForFunction(
    (floor: number) => {
      const stats = (window as unknown as MapWin).__silhouetteStats;
      return Boolean(stats && stats.silhouettes >= floor);
    },
    min,
    { timeout: 30_000 },
  );
}

// --- 1. z16,5: силуэт нарисован --------------------------------------------
test.describe("силуэт на z16", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("1. z16,5: пиксели-чернила >0, силуэтов >0 и ≤150, 1 px, #1A1917, DPR", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.goto("v2/app/");
    await waitForMap(page);
    await setView(page, 16.5);
    await waitForSilhouettes(page, 1);

    const info = await silhouetteInfo(page);
    console.log(
      `[silhouette] z16,5: силуэтов ${info.stats?.silhouettes}, ` +
        `кандидатов ${info.stats?.candidates}, чернильных пикселей ${info.pixels.ink}, ` +
        `непрозрачных ${info.pixels.opaque}, точная проекция ${info.stats?.exactProjection}, ` +
        `рисование ${info.stats?.drawMs.toFixed(2)} мс, запрос ${info.stats?.queryMs.toFixed(2)} мс`,
    );
    console.log(
      `[silhouette] canvas ${info.canvas?.width}×${info.canvas?.height} device, ` +
        `${info.canvas?.clientWidth}×${info.canvas?.clientHeight} CSS, DPR ${info.canvas?.dpr}, ` +
        `pointer-events ${info.canvas?.pointerEvents}, ${info.canvas?.position}, ` +
        `образец пикселя ${JSON.stringify(info.pixels.sample)}`,
    );

    expect(info.exists, "canvas-силуэт существует").toBe(true);
    expect(info.canvas?.ariaHidden, "canvas aria-hidden").toBe("true");
    expect(info.canvas?.pointerEvents, "клики сквозь оверлей").toBe("none");
    expect(info.canvas?.position, "canvas поверх карты").toBe("absolute");
    // DPR-масштаб: буфер канвы = CSS-размер × DPR (2 в этом проекте).
    expect(info.canvas?.width, "ширина канвы в device px").toBe(
      Math.round((info.canvas?.clientWidth ?? 0) * (info.canvas?.dpr ?? 1)),
    );
    expect(info.canvas?.height, "высота канвы в device px").toBe(
      Math.round((info.canvas?.clientHeight ?? 0) * (info.canvas?.dpr ?? 1)),
    );
    // Канвас покрывает контейнер карты, а не висит в углу.
    expect(Math.abs((info.canvas?.rect.x ?? 0) - (info.canvas?.containerRect.x ?? 0))).toBeLessThanOrEqual(1);
    expect(Math.abs((info.canvas?.rect.y ?? 0) - (info.canvas?.containerRect.y ?? 0))).toBeLessThanOrEqual(1);
    expect(Math.abs((info.canvas?.rect.width ?? 0) - (info.canvas?.containerRect.width ?? 0))).toBeLessThanOrEqual(1);
    expect(Math.abs((info.canvas?.rect.height ?? 0) - (info.canvas?.containerRect.height ?? 0))).toBeLessThanOrEqual(1);

    expect(info.pixels.opaque, "непрозрачные пиксели силуэта").toBeGreaterThan(0);
    expect(info.pixels.ink, "чернильные пиксели силуэта").toBeGreaterThan(0);
    // Цвет самой плотной точки — #1A1917 (антиалиасинг вокруг не считается).
    const [r, g, b] = info.pixels.sample;
    expect(Math.abs(r - 0x1a), "канал R чернил").toBeLessThanOrEqual(12);
    expect(Math.abs(g - 0x19), "канал G чернил").toBeLessThanOrEqual(12);
    expect(Math.abs(b - 0x17), "канал B чернил").toBeLessThanOrEqual(12);

    expect(info.stats?.zoom, "зум кадра").toBeCloseTo(16.5, 1);
    expect(info.stats?.exactProjection, "проекция матрицей движка").toBe(true);
    expect(info.stats?.silhouettes, "силуэтов на z16,5").toBeGreaterThan(0);
    expect(info.stats?.silhouettes, "силуэтов на z16,5 не больше 150").toBeLessThanOrEqual(
      SILHOUETTE_CAP_Z16,
    );
    expect(info.dataset.silhouettes, "dataset сообщает число силуэтов").toBe(
      String(info.stats?.silhouettes),
    );
    // P3.6d: с z16 базовый контур снят (maxzoom 16), а ink-линия, наоборот,
    // проявилась полностью: 3D-язык — объём с чёрными кромками.
    expect(info.layers.ink, "buildings-ink в v2 остаётся").toBe(true);
    expect(info.layers.contour, "buildings-contour в v2 остаётся").toBe(true);
    console.log(
      `[silhouette] z16,5: contour maxzoom ${info.contourMaxZoom}, ` +
        `ink opacity ${JSON.stringify(info.inkOpacity)}, ink фич ${info.inkRendered}, ` +
        `contour фич ${info.contourRendered}, альфа ${info.stats?.alpha}`,
    );
    expect(info.contourMaxZoom, "buildings-contour выключен с z16").toBe(16);
    expect(
      JSON.stringify(info.inkOpacity),
      "line-opacity ink — плавная рампа 14,5→16",
    ).toBe(JSON.stringify(inkOpacityExpression()));
    expect(info.inkRendered, "чернильная линия на z16,5 рисуется").toBeGreaterThan(0);
    expect(info.contourRendered, "базового контура на z16,5 нет").toBe(0);
    expect(info.stats?.alpha, "альфа силуэта на z16,5 — полная").toBe(1);
    expect(Number(info.dataset.alpha), "dataset сообщает альфу").toBe(1);
  });

  test("2. ниже z14,5: canvas пуст — 0 пикселей и 0 силуэтов", async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto("v2/app/");
    await waitForMap(page);

    for (const zoom of [14.4, 14]) {
      await setView(page, zoom);
      await waitForZoomStats(page, zoom, 0);
      const info = await silhouetteInfo(page);
      console.log(
        `[silhouette] z${zoom}: силуэтов ${info.stats?.silhouettes}, ` +
          `непрозрачных пикселей ${info.pixels.opaque}, кандидатов ${info.stats?.candidates}`,
      );
      expect(info.exists, "canvas существует и ниже z14,5").toBe(true);
      expect(info.stats?.silhouettes, `силуэтов на z${zoom}`).toBe(0);
      expect(info.stats?.candidates, `кандидатов на z${zoom}`).toBe(0);
      expect(info.stats?.alpha, `альфа на z${zoom}`).toBe(0);
      expect(info.pixels.opaque, `непрозрачных пикселей на z${zoom}`).toBe(0);
      // Ниже z14,5 работает GL-контур: его работу силуэт не забирает.
      expect(info.contourRendered, `GL-контур на z${zoom}`).toBeGreaterThan(0);
    }
  });

  test("2b. плавный ввод: z15,0 — альфа 0,3–0,7, z16 — 1; ink та же рампа", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.goto("v2/app/");
    await waitForMap(page);

    await setView(page, 15);
    await waitForSilhouettes(page, 1);
    const mid = await silhouetteInfo(page);
    const alphaMid = mid.stats?.alpha ?? -1;
    console.log(
      `[silhouette] z15,0: силуэтов ${mid.stats?.silhouettes}, альфа ${alphaMid} ` +
        `(dataset ${mid.dataset.alpha}), пикселей ${mid.pixels.opaque}`,
    );
    expect(mid.stats?.silhouettes, "силуэт на z15,0 есть").toBeGreaterThan(0);
    expect(mid.pixels.opaque, "пиксели силуэта на z15,0 есть").toBeGreaterThan(0);
    // Рампа 14,5→16: на z15,0 это ровно треть — не скачок, но и не полная.
    expect(alphaMid, "альфа на z15,0 — середина рампы").toBeGreaterThanOrEqual(0.3);
    expect(alphaMid, "альфа на z15,0 меньше полной").toBeLessThanOrEqual(0.7);
    expect(Number(mid.dataset.alpha), "dataset альфы = stats").toBeCloseTo(alphaMid, 2);

    // ink-линия идёт той же рампой (значения из модуля стиля).
    expect(inkOpacityForZoom(14.5), "ink на z14,5").toBe(0);
    expect(inkOpacityForZoom(15), "ink на z15,0 — частично").toBeGreaterThan(0);
    expect(inkOpacityForZoom(15), "ink на z15,0 меньше полной").toBeLessThan(1);
    expect(inkOpacityForZoom(16), "ink на z16 — полная").toBe(1);

    await setView(page, 16);
    await waitForSilhouettes(page, 1);
    const full = await silhouetteInfo(page);
    console.log(
      `[silhouette] z16: силуэтов ${full.stats?.silhouettes}, альфа ${full.stats?.alpha}, ` +
        `ink фич ${full.inkRendered}`,
    );
    expect(full.stats?.alpha, "альфа на z16 — полная").toBe(1);
    expect(Number(full.dataset.alpha), "dataset альфы на z16").toBe(1);
    expect(full.inkRendered, "ink-линия на z16 рисуется").toBeGreaterThan(0);
  });

  test("3. z17,5: силуэты есть и их ≤60", async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto("v2/app/");
    await waitForMap(page);
    await setView(page, 17.5);
    await waitForSilhouettes(page, 1);

    const info = await silhouetteInfo(page);
    console.log(
      `[silhouette] z17,5: силуэтов ${info.stats?.silhouettes}, ` +
        `кандидатов ${info.stats?.candidates}, пикселей ${info.pixels.ink}`,
    );
    expect(info.stats?.silhouettes, "силуэтов на z17,5").toBeGreaterThan(0);
    expect(info.stats?.silhouettes, "силуэтов на z17,5 не больше 60").toBeLessThanOrEqual(
      SILHOUETTE_CAP_Z17,
    );
    expect(info.pixels.ink, "чернильные пиксели на z17,5").toBeGreaterThan(0);
  });

  test("4. оверлей не перехватывает клики: elementFromPoint — canvas карты", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.goto("v2/app/");
    await waitForMap(page);
    await setView(page, 16.5);
    await waitForSilhouettes(page, 1);

    const hit = await page.evaluate(() => {
      const canvas = document.querySelector(
        "canvas[data-v2-silhouette]",
      ) as HTMLCanvasElement | null;
      if (!canvas) throw new Error("canvas-силуэта нет");
      const rect = canvas.getBoundingClientRect();
      const points: [number, number][] = [
        [rect.x + rect.width / 2, rect.y + rect.height / 2],
        [rect.x + rect.width * 0.25, rect.y + rect.height * 0.3],
        [rect.x + rect.width * 0.75, rect.y + rect.height * 0.7],
      ];
      return points.map(([x, y]) => {
        const el = document.elementFromPoint(x, y) as HTMLElement | null;
        return { tag: el?.tagName ?? "none", className: String(el?.className ?? "") };
      });
    });
    console.log(`[silhouette] elementFromPoint: ${JSON.stringify(hit)}`);
    for (const point of hit) {
      expect(point.tag, "под оверлеем — canvas карты").toBe("CANVAS");
      expect(point.className, "это GL-канва MapLibre").toContain("maplibregl-canvas");
    }

    // Клик в центр не должен ломать карту (событие уходит GL-канве).
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.mouse.click(195, 450);
    await page.waitForTimeout(300);
    expect(errors, "ошибки страницы после клика").toEqual([]);
  });
});

// --- 2. v1 не получает оверлей --------------------------------------------
test.describe("v1 без силуэта", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("5. в v1 canvas отсутствует на всех зумах, stats не публикуются", async ({
    page,
  }) => {
    test.setTimeout(300_000);
    await page.goto("./");
    await waitForMap(page);

    const check = () =>
      page.evaluate(() => ({
        canvases: document.querySelectorAll("canvas[data-v2-silhouette]").length,
        stats: (window as unknown as MapWin).__silhouetteStats ?? null,
      }));
    const atDefault = await check();
    console.log(`[silhouette] v1 default: канвасов ${atDefault.canvases}`);
    expect(atDefault.canvases, "canvas-силуэта в v1 на первом экране").toBe(0);
    expect(atDefault.stats, "stats в v1 не публикуются").toBeNull();

    await setView(page, 16.5);
    await page.waitForTimeout(600);
    const atZoom = await check();
    console.log(`[silhouette] v1 z16,5: канвасов ${atZoom.canvases}`);
    expect(atZoom.canvases, "canvas-силуэта в v1 на z16,5").toBe(0);
    expect(atZoom.stats, "stats в v1 после зума").toBeNull();
  });
});

// --- 3. Связка модуля с заданием ------------------------------------------
test("6. связка: флаг v2, капы, альфа-рампа, цвет/толщина/порог высоты", () => {
  expect(V2_SKIN.silhouette, "силуэт включён в v2").toBe(true);
  expect(V2_SKIN.ink, "чернильные контуры v2 остаются").toBe(true);
  expect(SILHOUETTE_MIN_ZOOM, "порог силуэта").toBe(14.5);
  expect(SILHOUETTE_FULL_ZOOM, "конец рампы альфы").toBe(16);
  expect(SILHOUETTE_CAP_Z16, "кап z14,5–17").toBe(150);
  expect(SILHOUETTE_CAP_Z17, "кап выше z17").toBe(60);
  expect(SILHOUETTE_WIDTH_CSS_PX, "толщина силуэта").toBe(2);
  expect(SILHOUETTE_COLOR.toUpperCase(), "цвет силуэта").toBe("#1A1917");
  expect(SILHOUETTE_MIN_HEIGHT_M, "порог высоты дома").toBe(12);
  expect(SILHOUETTE_QUERY_INTERVAL_MS, "интервал обновления данных").toBeGreaterThan(0);
  expect(silhouetteCapForZoom(14.49), "кап ниже z14,5").toBe(0);
  expect(silhouetteCapForZoom(14.5), "кап ровно z14,5").toBe(150);
  expect(silhouetteCapForZoom(15.35), "кап на стартовом кадре z15,35").toBe(150);
  expect(silhouetteCapForZoom(16), "кап ровно z16").toBe(150);
  expect(silhouetteCapForZoom(17), "кап на z17").toBe(150);
  expect(silhouetteCapForZoom(17.01), "кап сразу выше z17").toBe(60);
  expect(silhouetteCapForZoom(18), "кап на z18").toBe(60);
  // Плавность: альфа 0 на z14,5 → 1 на z16, дальше не растёт.
  expect(silhouetteAlphaForZoom(14.5), "альфа на z14,5").toBe(0);
  expect(silhouetteAlphaForZoom(15), "альфа на z15,0 — середина").toBeGreaterThanOrEqual(0.3);
  expect(silhouetteAlphaForZoom(15), "альфа на z15,0 — середина").toBeLessThanOrEqual(0.7);
  expect(silhouetteAlphaForZoom(16), "альфа на z16 — полная").toBe(1);
  expect(silhouetteAlphaForZoom(17.5), "выше z16 альфа не растёт").toBe(1);
  expect(SILHOUETTE_ATTR, "атрибут canvas").toBe("data-v2-silhouette");
  console.log(
    `[silhouette] связка: флаг ${V2_SKIN.silhouette}, капы ${SILHOUETTE_CAP_Z16}/${SILHOUETTE_CAP_Z17}, ` +
      `рампа ${SILHOUETTE_MIN_ZOOM}→${SILHOUETTE_FULL_ZOOM}, ` +
      `цвет ${SILHOUETTE_COLOR}, ${SILHOUETTE_WIDTH_CSS_PX} px, порог ${SILHOUETTE_MIN_HEIGHT_M} м`,
  );
});

// --- 4. Кадры -------------------------------------------------------------
test.describe("кадры", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("7. default 390×844, крупный план z16,5 и десктоп 1440×900", async ({ page }) => {
    test.setTimeout(300_000);
    mkdirSync(SHOTS_DIR, { recursive: true });

    await page.goto("v2/app/?t=19:00");
    await waitForMap(page);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: join(SHOTS_DIR, "v2-silhouette-default.png") });

    await setView(page, 16.5);
    await waitForSilhouettes(page, 1);
    await page.screenshot({ path: join(SHOTS_DIR, "v2-silhouette-zoom16.png") });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("v2/app/?t=19:00");
    await waitForMap(page);
    await setView(page, 16.5);
    await waitForSilhouettes(page, 1);
    await page.screenshot({ path: join(SHOTS_DIR, "v2-silhouette-desktop.png") });

    for (const file of [
      "v2-silhouette-default.png",
      "v2-silhouette-zoom16.png",
      "v2-silhouette-desktop.png",
    ]) {
      const path = join(SHOTS_DIR, file);
      console.log(`[silhouette] кадр ${file}: ${statSync(path).size} байт`);
      expect(statSync(path).size, `${file} не пустой`).toBeGreaterThan(20_000);
    }
  });
});

// --- 5. Перф (только PERF=1, аппаратный WebGL) ----------------------------
test.describe("перф", () => {
  test.skip(
    !process.env.PERF,
    "перф — только по PERF=1: CI-растеризатор (SwiftShader) не меряет приложение",
  );

  test("8. зум 15↔17 и пан на z16,5: p95 ≤33 мс, fps ≥30 (GPU-Chromium)", async ({
    baseURL,
  }) => {
    test.setTimeout(300_000);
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

        const probe = document.createElement("canvas").getContext("webgl2");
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
          await sleep(400);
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

        const zoom = await measure(2500, () => {
          map.easeTo({ zoom: 17, duration: 1200, essential: true });
          setTimeout(() => map.easeTo({ zoom: 15, duration: 1200, essential: true }), 1250);
        });
        await sleep(500);
        // Пан — на z16,5, где силуэт рисуется каждый кадр (а не на z15).
        map.jumpTo({ center: [37.554, 55.756], zoom: 16.5, pitch: 55, bearing: -25 });
        await sleep(1500);
        const pan = await measure(
          2500,
          () => undefined,
          () => map.panBy([2.6, 1.2], { duration: 0 }),
        );
        await sleep(300);
        return {
          renderer,
          zoom,
          pan,
          panStats: (window as unknown as MapWin).__silhouetteStats ?? null,
        };
      });

      const line = (name: string, stat: typeof stats.zoom) =>
        `[silhouette] ${name}: кадров ${stat.frames}, p50 ${stat.p50.toFixed(1)} мс, ` +
        `p95 ${stat.p95.toFixed(1)} мс, fps ${stat.fps.toFixed(1)}`;
      console.log(
        `[silhouette] рендерер: ${stats.renderer}${hardware ? "" : " (канал chromium недоступен — fallback)"}`,
      );
      console.log(line("зум 15↔17", stats.zoom));
      console.log(line("пан z16,5", stats.pan));
      console.log(
        `[silhouette] во время пана: силуэтов ${stats.panStats?.silhouettes}, ` +
          `кандидатов ${stats.panStats?.candidates}, рисование ${stats.panStats?.drawMs.toFixed(2)} мс`,
      );

      // Оверлей действительно работал в окне замера пана, а не был пуст.
      expect(stats.panStats?.silhouettes ?? 0, "силуэт рисовался во время пана").toBeGreaterThan(0);

      for (const [name, stat] of [
        ["зум 15↔17", stats.zoom],
        ["пан z16,5", stats.pan],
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
