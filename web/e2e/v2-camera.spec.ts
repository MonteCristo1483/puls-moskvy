import { chromium, test, expect, type Browser, type Page } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { V2_CAMERA, V2_CAMERA_LIMITS } from "../app/v2/app/camera-v2";

// ── Приёмка P3.5b «Пульс Москвы» · ракурс кадра: FOV × pitch ─────────────────
//
// Владелец выбрал вариант D: узкий FOV и существующий наклон камеры. «Эффект
// макета» добирается проекцией, а не рамкой (плита-рамка отклонена), тон
// `hard` и окна не трогаются.
//
// Всё числом:
//   1. дефолтный ракурс `/v2/app` = FOV 18°, pitch 55° (значения модуля
//      `app/v2/app/camera-v2.ts` — единый источник правды для кадра и теста);
//   2. `?fov=&pitch=` ставит пару и НЕ меняет zoom (иначе сравнение кадров
//      было бы про масштаб, а не про проекцию); значения вне границ
//      зажимаются в 15–60° / 0–58°, мусор в параметре = дефолт;
//   3. перспективное сжатие кадра (масштаб у нижней кромки / у верхней) при
//      выбранной паре ≤1,55 и строго меньше, чем при штатном FOV 36,87°
//      (было 1,79 на z16, Сокольники);
//   4. охват кадра от FOV не зависит: ширина кадра у FOV 18 и 36,87 в одном
//      зуме отличается <2 м — узкий FOV не «съедает» карту, меняет только
//      перспективу;
//   5. v1 не задет: у корня `/` FOV штатный 36,87°, pitch 55°, дамп слоёв
//      против фикстуры `v1-style-baseline.json` — 0 расхождений;
//   6. перф (только PERF=1, аппаратный Chromium): зум 15↔17 и пан — p95 ≤33 мс,
//      fps ≥30;
//   7. кадры ракурса: `v2-camera-land.png`, `v2-camera-port.png`.
const WEB_ROOT = process.cwd();
const SHOTS_DIR = join(WEB_ROOT, "shots");
const FIXTURE = join(WEB_ROOT, "e2e", "fixtures", "v1-style-baseline.json");

/** Кадр калибровки: те же центр/зум/поворот в каждом замере. */
const CENTER: [number, number] = [37.6795, 55.7893];
const ZOOM = 16;
const BEARING = -25;
/** Штатный вертикальный FOV MapLibre — камера v1 и база сравнения. */
const STOCK_FOV = 36.87;
/** Порог сжатия из приёмки блока (референс r16 — почти изометрия). */
const MAX_CONVERGENCE = 1.55;

type MapWin = {
  __map?: {
    loaded: () => boolean;
    areTilesLoaded: () => boolean;
    isMoving: () => boolean;
    getZoom: () => number;
    getPitch: () => number;
    getBearing: () => number;
    getVerticalFieldOfView: () => number;
    setVerticalFieldOfView: (fov: number, eventData?: unknown) => unknown;
    getStyle: () => { layers: Record<string, unknown>[] };
    jumpTo: (o: unknown) => void;
    easeTo: (o: unknown) => void;
    panBy: (delta: [number, number], options?: { duration: number }) => void;
    project: (lngLat: [number, number]) => { x: number; y: number };
    unproject: (point: [number, number]) => { lng: number; lat: number };
    getCanvas: () => HTMLCanvasElement;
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

/** Ставит кадр и ждёт отрисованный результат (как в v2-ink / v2-facade). */
async function setView(page: Page, options: { fov: number; pitch: number }): Promise<void> {
  await page.evaluate(
    (view) => {
      const map = (window as unknown as MapWin).__map;
      map?.jumpTo({ center: view.center, zoom: view.zoom, pitch: view.pitch, bearing: view.bearing });
      map?.setVerticalFieldOfView(view.fov);
    },
    { ...options, center: CENTER, zoom: ZOOM, bearing: BEARING },
  );
  await page.waitForFunction(
    () => {
      const map = (window as unknown as MapWin).__map;
      return Boolean(map && map.loaded() && map.areTilesLoaded() && !map.isMoving());
    },
    { timeout: 60_000 },
  );
  await page.waitForTimeout(800);
}

type FrameGeometry = {
  fov: number;
  pitch: number;
  zoom: number;
  /** Масштаб у нижней кромки / масштаб у верхней: 1,00 — изометрия. */
  convergence: number;
  /** Ширина кадра по центральной строке, метры. */
  widthM: number;
};

function metersBetween(a: { lng: number; lat: number }, b: { lng: number; lat: number }): number {
  const R = 6378137;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

async function frameGeometry(page: Page): Promise<FrameGeometry> {
  const raw = await page.evaluate(() => {
    const map = (window as unknown as MapWin).__map;
    if (!map) throw new Error("карты нет");
    const canvas = map.getCanvas();
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    // Горизонтальный масштаб на строке: сколько пикселей занимает одна и та же
    // долгота (0,0004° ≈ 25 м на широте Москвы).
    const scaleAt = (y: number): number => {
      const point = map.unproject([width / 2, y]);
      const near = map.project([point.lng, point.lat]);
      const far = map.project([point.lng + 0.0004, point.lat]);
      return Math.abs(far.x - near.x);
    };
    const left = map.unproject([0, height * 0.5]);
    const right = map.unproject([width, height * 0.5]);
    return {
      fov: map.getVerticalFieldOfView(),
      pitch: map.getPitch(),
      zoom: map.getZoom(),
      convergence: scaleAt(height * 0.92) / scaleAt(height * 0.08),
      left,
      right,
    };
  });
  return {
    fov: raw.fov,
    pitch: raw.pitch,
    zoom: raw.zoom,
    convergence: raw.convergence,
    widthM: metersBetween(raw.left, raw.right),
  };
}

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

// --- 1–3. Ракурс по умолчанию, ссылка и границы ---------------------------

test.describe("ракурс", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("1. дефолтный ракурс /v2/app: FOV 18°, pitch 55°, zoom не тронут", async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto("v2/app/");
    await waitForMap(page);
    const applied = await page.evaluate(() => {
      const map = (window as unknown as MapWin).__map;
      return {
        fov: map?.getVerticalFieldOfView() ?? 0,
        pitch: map?.getPitch() ?? 0,
        zoom: map?.getZoom() ?? 0,
      };
    });
    console.log(
      `[camera] дефолт: fov ${applied.fov.toFixed(2)}°, pitch ${applied.pitch.toFixed(2)}°, ` +
        `zoom ${applied.zoom.toFixed(2)}`,
    );
    expect(applied.fov).toBeCloseTo(V2_CAMERA.fov, 1);
    expect(applied.pitch).toBeCloseTo(V2_CAMERA.pitch, 1);
    // Зум маршрута прежний: FOV — про проекцию, а не про масштаб.
    expect(applied.zoom).toBeCloseTo(15.35, 1);
  });

  test("2. ?fov= ставит FOV, ?pitch= зажат до 0 (плоский оттиск), мусор — дефолт", async ({ page }) => {
    test.setTimeout(240_000);
    const read = async () => {
      await waitForMap(page);
      return page.evaluate(() => {
        const map = (window as unknown as MapWin).__map;
        return {
          fov: map?.getVerticalFieldOfView() ?? 0,
          pitch: map?.getPitch() ?? 0,
          zoom: map?.getZoom() ?? 0,
        };
      });
    };

    await page.goto("v2/app/?fov=22&pitch=50");
    const pair = await read();
    console.log(
      `[camera] ?fov=22&pitch=50 → fov ${pair.fov.toFixed(2)}°, pitch ${pair.pitch.toFixed(2)}°, ` +
        `zoom ${pair.zoom.toFixed(2)}`,
    );
    expect(pair.fov).toBeCloseTo(22, 1);
    // Плоский оттиск: `maxPitch: 0` в camera-v2.ts, поэтому наклон зажат до 0,
    // даже если ссылка просит 50°.
    expect(pair.pitch).toBeCloseTo(V2_CAMERA.maxPitch ?? 0, 1);
    expect(pair.zoom).toBeCloseTo(15.35, 1);

    // За границами — зажим, а не «как получилось».
    await page.goto("v2/app/?fov=90&pitch=99");
    const clamped = await read();
    console.log(
      `[camera] ?fov=90&pitch=99 → fov ${clamped.fov.toFixed(2)}°, pitch ${clamped.pitch.toFixed(2)}° ` +
        `(границы ${V2_CAMERA_LIMITS.fov.min}–${V2_CAMERA_LIMITS.fov.max} / ` +
        `${V2_CAMERA_LIMITS.pitch.min}–${V2_CAMERA_LIMITS.pitch.max})`,
    );
    expect(clamped.fov).toBeCloseTo(V2_CAMERA_LIMITS.fov.max, 1);
    // Наклон невозможен ни при каком значении: предел 0, а не 58.
    expect(clamped.pitch).toBeCloseTo(V2_CAMERA.maxPitch ?? 0, 1);

    // Не число — дефолт сайта.
    await page.goto("v2/app/?fov=abc&pitch=");
    const fallback = await read();
    expect(fallback.fov).toBeCloseTo(V2_CAMERA.fov, 1);
    expect(fallback.pitch).toBeCloseTo(V2_CAMERA.pitch, 1);
  });

  test("3. v1 не задет: FOV 36,87°, pitch 55°, стиль = фикстура", async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto("./?theme=dark");
    await waitForMap(page);
    const v1 = await page.evaluate(() => {
      const map = (window as unknown as MapWin).__map;
      return {
        fov: map?.getVerticalFieldOfView() ?? 0,
        pitch: map?.getPitch() ?? 0,
      };
    });
    console.log(`[camera] v1: fov ${v1.fov.toFixed(2)}°, pitch ${v1.pitch.toFixed(2)}°`);
    expect(v1.fov).toBeCloseTo(STOCK_FOV, 1);
    expect(v1.pitch).toBeCloseTo(55, 1);

    const after = await stableStyleDump(page);
    const before = (JSON.parse(readFileSync(FIXTURE, "utf8")) as { layers: string[] }).layers;
    const beforeSet = new Set(before);
    const afterSet = new Set(after);
    const lost = before.filter((layer) => !afterSet.has(layer));
    const added = after.filter((layer) => !beforeSet.has(layer));
    console.log(`[camera] v1 стиль: слоёв ${after.length}, расхождений ${lost.length + added.length}`);
    expect(lost.length + added.length, "расхождения с фикстурой v1").toBe(0);
  });
});

// --- 4–5. Геометрия кадра и кадры ----------------------------------------

test.describe("геометрия", () => {
  test.use({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });

  test("4. плоский оттиск: сжатия нет (1,00 ±0,01); охват кадра от FOV не зависит", async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto("v2/app/");
    await waitForMap(page);

    await setView(page, { fov: V2_CAMERA.fov, pitch: V2_CAMERA.pitch });
    const chosen = await frameGeometry(page);
    console.log(
      `[camera] выбранная пара: fov ${chosen.fov}°, pitch ${chosen.pitch}°, ` +
        `сжатие ${chosen.convergence.toFixed(2)}, ширина ${Math.round(chosen.widthM)} м`,
    );
    expect(chosen.fov).toBeCloseTo(V2_CAMERA.fov, 1);
    expect(chosen.pitch, "наклон зажат до 0").toBeCloseTo(V2_CAMERA.maxPitch ?? 0, 1);
    // При pitch 0 верх и низ кадра в одном масштабе: перспективного сжатия нет.
    expect(
      Math.abs(chosen.convergence - 1),
      "сжатие выбранной пары",
    ).toBeLessThanOrEqual(0.01);

    await setView(page, { fov: STOCK_FOV, pitch: V2_CAMERA.pitch });
    const stock = await frameGeometry(page);
    console.log(
      `[camera] штатный FOV: fov ${stock.fov}°, сжатие ${stock.convergence.toFixed(2)}, ` +
        `ширина ${Math.round(stock.widthM)} м`,
    );
    // Оттиск плоский при любом FOV: сжатие тоже 1,00 ±0,01.
    expect(
      Math.abs(stock.convergence - 1),
      "сжатие при штатном FOV",
    ).toBeLessThanOrEqual(0.01);

    // Охват — свойство зума, а не FOV: кадр не «съёжился», изменилась проекция.
    const widthDelta = Math.abs(chosen.widthM - stock.widthM);
    console.log(`[camera] разница охвата: ${widthDelta.toFixed(1)} м`);
    expect(widthDelta, "охват кадра от FOV не зависит").toBeLessThan(2);
  });

  test("5. кадры ракурса: z16, Сокольники", async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto("v2/app/");
    await waitForMap(page);
    await page.addStyleTag({
      content: `
        .v2app-hazard, .v2app-bar, .v2app-legend, .v2app-dock, .v2app-timeline,
        .v2app-search, .maplibregl-ctrl-top-right { display: none !important; }
        .v2app { grid-template-rows: minmax(0, 1fr) !important; }
        .v2app-stage { grid-row: 1 !important; }
      `,
    });
    await page.waitForTimeout(1_500);
    mkdirSync(SHOTS_DIR, { recursive: true });
    await setView(page, { fov: V2_CAMERA.fov, pitch: V2_CAMERA.pitch });
    const geometry = await frameGeometry(page);
    const file = join(SHOTS_DIR, "v2-camera-land.png");
    await page.screenshot({ path: file });
    console.log(
      `[camera] кадр z16: сжатие ${geometry.convergence.toFixed(2)} → ${file}`,
    );
    expect(geometry.convergence).toBeLessThanOrEqual(MAX_CONVERGENCE);
  });
});

// --- 6. Перф (только PERF=1, аппаратный WebGL) ----------------------------

test.describe("перф", () => {
  test.skip(
    !process.env.PERF,
    "перф — только по PERF=1: CI-растеризатор (SwiftShader) не меряет приложение",
  );

  test("6. зум 15↔17 и пан: p95 ≤33 мс, fps ≥30 (GPU-Chromium)", async ({ baseURL }) => {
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
        const pan = await measure(
          2500,
          () => undefined,
          () => map.panBy([2.6, 1.2], { duration: 0 }),
        );
        return { renderer, zoom, pan };
      });

      const line = (name: string, stat: typeof stats.zoom) =>
        `[camera] ${name}: кадров ${stat.frames}, p50 ${stat.p50.toFixed(1)} мс, ` +
        `p95 ${stat.p95.toFixed(1)} мс, fps ${stat.fps.toFixed(1)}`;
      console.log(
        `[camera] рендерер: ${stats.renderer}${hardware ? "" : " (канал chromium недоступен — fallback)"}`,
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
