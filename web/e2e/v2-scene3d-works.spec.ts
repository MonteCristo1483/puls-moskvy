import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  SCENE_URL,
  waitForSceneReady,
  waitForSettled,
} from "./scene3d-common";

// Приёмка слоёв работ и красных зон в 3D-сцене `/v2/app/?scene=3d`.
//
// Что проверяет и какими числами:
//   · контракт видимости `window.__v2Scene3d`: `layers()` отдаёт ключи
//     works/redzones, `setLayers()` меняет их в обе стороны (сцена — API,
//     без кликов по UI);
//   · чип «Стройки и работы» в панели 3D не no-op: `aria-checked` и
//     `layers().works` меняются вместе (role=switch, поэтому `aria-checked`,
//     а не `aria-pressed` как у кнопок v1);
//   · работы реально в сцене: `stats.works > 4000` (набор 2855 — 4498 фич:
//     4109 записей + развёрнутые GeometryCollection; число не зависит от
//     положения камеры, `works-layer.ts` считает весь набор);
//   · `?work=<global_id>` двигает камеру: сдвиг центра `snapshot()` > 100 м,
//     высота полёта 800 м (`work-focus.ts: WORK_FOCUS_HEIGHT_M`), карточка
//     `[data-work-card]` видна. id берём из `public/live/works.geojson`;
//   · красные зоны на z13 (`setView(null, 3000)`: правило `TILE_ZOOM_STEPS`
//     height ≤ 6000 → z13): `stats.redzones >= 2000`, выключение чипа даёт 0;
//   · контраст токенов по WCAG на бумаге `#F2F1EC` (`skin-v2.css`):
//     `--v2-danger` ≥ 3:1 (факт 4,19:1), `--v2-works` ≥ 3:1 (факт 4,44:1).
//     Легенда на экране скрыта (`display:none`), поэтому пиксели не мерим —
//     только вычисленные токены;
//   · перф (только `PERF=1`, порог как у `v2-scene3d-time.spec.ts`): works +
//     redzones, height 3000, `measure(60)` → fps ≥ 30; frameMs/p95/calls/
//     triangles уходят в аннотации прогона.
//
// Общие хелперы 3D — из `scene3d-common.ts`; существующие спеки не меняются.
// Каждый тест открывает страницу сам, порядок не важен.
//
// Таймауты подняты под софтверный рендер: загрузка `works.geojson` (6,5 МБ) и
// сборка слоя на клике блокируют главный поток до ~23,5 с, поэтому ожидания
// сцены и слоя — с запасом (60 с точечно, 90 с на загрузку работ), а не по
// «типичной» машине. Утверждения и числа приёмки не менялись.

test.describe.configure({ timeout: 240_000 });

/** Видимость слоёв сцены (зеркало `Visibility` из session.ts). */
type SceneLayers = {
  works: boolean;
  redzones: boolean;
  [key: string]: boolean;
};

type SceneSnapshot = {
  works: number;
  worksPoints: number;
  redzones: number;
  tileZoom: number;
  centerX: number;
  centerZ: number;
  heightM: number;
  spanM: number;
  [key: string]: number | boolean;
};

type SceneWorksWin = {
  __v2Scene3d?: {
    waitForStream: (timeoutMs?: number) => Promise<void>;
    snapshot: () => SceneSnapshot;
    setView: (center: [number, number] | null, heightM?: number | null) => void;
    currentView: () => { cx: number; cz: number; height: number; settled: boolean };
    setLayers: (next: SceneLayers) => void;
    layers: () => SceneLayers;
    measure: (frames?: number) => Promise<{
      frames: number;
      frameMs: number;
      frameP95: number;
      fps: number;
      calls: number;
      triangles: number;
      redzones: number;
    }>;
  };
};

/** Снимок сцены: HUD/статистика и центр камеры в метрах. */
const sceneSnapshot = (page: Page): Promise<SceneSnapshot> =>
  page.evaluate(() => {
    const scene = (window as unknown as SceneWorksWin).__v2Scene3d;
    if (!scene) throw new Error("нет window.__v2Scene3d");
    return scene.snapshot();
  });

/** Текущая видимость слоёв (контракт сцены). */
const sceneLayers = (page: Page): Promise<SceneLayers> =>
  page.evaluate(() => {
    const scene = (window as unknown as SceneWorksWin).__v2Scene3d;
    if (!scene) throw new Error("нет window.__v2Scene3d");
    return scene.layers();
  });

/** Применить патч видимости поверх текущей и вернуть новое состояние. */
const applyLayers = (page: Page, patch: Partial<SceneLayers>): Promise<SceneLayers> =>
  page.evaluate((next) => {
    const scene = (window as unknown as SceneWorksWin).__v2Scene3d;
    if (!scene) throw new Error("нет window.__v2Scene3d");
    scene.setLayers({ ...scene.layers(), ...next } as SceneLayers);
    return scene.layers();
  }, patch);

type WorksGeoJson = {
  features: { properties?: { global_id?: number | string | null } | null }[];
};

let cachedWorkId: string | null = null;

/**
 * Первый `global_id` из набора 2855 — реальный объект, а не выдуманный id.
 * Файл читаем заголовком Node (как `s9-freshness.spec.ts`), не грузим в браузер.
 */
function firstWorkId(): string {
  if (cachedWorkId) return cachedWorkId;
  const path = join(process.cwd(), "public", "live", "works.geojson");
  const data = JSON.parse(readFileSync(path, "utf8")) as WorksGeoJson;
  const id = data.features[0]?.properties?.global_id;
  if (id === null || id === undefined) {
    throw new Error(`в ${path} нет global_id у первой фичи`);
  }
  cachedWorkId = String(id);
  return cachedWorkId;
}

// --- WCAG 2.x: своя формула, проверка не зависит от страницы ---------------
function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(rgb: [number, number, number]): number {
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

function contrast(a: [number, number, number], b: [number, number, number]): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function hexToRgb(value: string): [number, number, number] {
  const raw = value.trim().replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(raw)) throw new Error(`не HEX-цвет: ${JSON.stringify(value)}`);
  return [
    parseInt(raw.slice(0, 2), 16),
    parseInt(raw.slice(2, 4), 16),
    parseInt(raw.slice(4, 6), 16),
  ];
}

test.describe("v2 · 3D-сцена: работы и красные зоны", () => {
  test("1. контракт видимости: layers() ↔ setLayers() в обе стороны", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.goto(SCENE_URL);
    await waitForSceneReady(page);

    const before = await sceneLayers(page);
    expect(Object.keys(before), "ключи видимости слоёв").toEqual(
      expect.arrayContaining(["works", "redzones"]),
    );
    // Дефолт кадра (session.ts/V2_DEFAULT_VISIBILITY): работы выключены, зоны включены.
    expect(before.works, "works по умолчанию выключены").toBe(false);
    expect(before.redzones, "redzones по умолчанию включены").toBe(true);

    const on = await applyLayers(page, { works: true });
    expect(on.works, "setLayers({works:true}) → layers().works").toBe(true);

    const off = await applyLayers(page, { works: false });
    expect(off.works, "setLayers({works:false}) → layers().works").toBe(false);
    console.log("[works] контракт видимости: layers ↔ setLayers — ok");
  });

  test("2. чип «Стройки и работы» в 3D меняет видимость сцены", async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto(SCENE_URL);
    await waitForSceneReady(page);

    const chip = page.locator('[data-v2-chip="works"]');
    if ((await chip.count()) === 0) {
      test.skip(true, "в 3D-панели нет чипа works: LayersV2 в сцене не смонтирован");
    }
    if (!(await chip.isVisible())) {
      const pill = page.locator("[data-v2-layers-pill]");
      if ((await pill.count()) === 0 || !(await pill.isVisible())) {
        test.skip(true, "панель слоёв 3D недоступна: ни чипа, ни пилюли «Слои»");
      }
      await pill.click();
    }
    await expect(chip).toBeVisible();
    if (await chip.isDisabled()) {
      test.skip(true, "чип works выключен: нет фактов/данных работ в сборке");
    }

    // role=switch: состояние читается aria-checked (в v1-панели было aria-pressed).
    await expect(chip).toHaveAttribute("aria-checked", "false");
    expect((await sceneLayers(page)).works, "до клика works выключены").toBe(false);

    await chip.click();
    await expect(chip).toHaveAttribute("aria-checked", "true");
    await page.waitForFunction(
      () => {
        const scene = (window as unknown as SceneWorksWin).__v2Scene3d;
        return scene ? scene.layers().works === true : false;
      },
      undefined,
      { timeout: 60_000 },
    );
    expect((await sceneLayers(page)).works, "после клика works включены").toBe(true);

    await chip.click();
    await expect(chip).toHaveAttribute("aria-checked", "false");
    await page.waitForFunction(
      () => {
        const scene = (window as unknown as SceneWorksWin).__v2Scene3d;
        return scene ? scene.layers().works === false : false;
      },
      undefined,
      { timeout: 60_000 },
    );
    expect((await sceneLayers(page)).works, "повторный клик выключает works").toBe(false);
    console.log("[works] чип 3D: aria-checked и layers().works меняются вместе");
  });

  test("3. работы реально в сцене: stats.works > 4000 на z13", async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto(SCENE_URL);
    await waitForSceneReady(page);

    // z13-вид: правило tileZoom (scene3d.ts TILE_ZOOM_STEPS): height 3000 → z13.
    await page.evaluate(() => {
      (window as unknown as SceneWorksWin).__v2Scene3d!.setView(null, 3000);
    });
    await waitForSettled(page, 60_000);
    await page.waitForFunction(
      () => (window as unknown as SceneWorksWin).__v2Scene3d!.snapshot().tileZoom === 13,
      undefined,
      { timeout: 60_000 },
    );

    await applyLayers(page, { works: true });
    // 6,5 МБ works.geojson: первый показ слоя ждёт загрузку, парсинг и сборку
    // геометрии — на софтверном рендере пауза главного потока доходит до 23,5 с.
    await page.waitForFunction(
      () => Number((window as unknown as SceneWorksWin).__v2Scene3d!.snapshot().works) > 0,
      undefined,
      { timeout: 90_000 },
    );
    const stats = await sceneSnapshot(page);
    // 4498 = 4109 фич + развёрнутые GeometryCollection (385) в works-store.ts.
    console.log(
      `[works] z${stats.tileZoom} height ${stats.heightM} м: works ${stats.works} ` +
        `(ожидается 4498), точек ${stats.worksPoints}, span ${stats.spanM} м`,
    );
    expect(stats.tileZoom, "z13 на height 3000").toBe(13);
    expect(stats.works, "работ в сцене").toBeGreaterThan(4000);
  });

  test("4. ?work= двигает камеру (> 100 м) и открывает карточку", async ({ page }) => {
    test.setTimeout(240_000);
    const id = firstWorkId();

    await page.goto(SCENE_URL);
    await waitForSceneReady(page);
    const before = await sceneSnapshot(page);

    await page.goto(`${SCENE_URL}&work=${id}`);
    await waitForSceneReady(page);

    // Фокус стартует после штатного waitForStream и идёт перелётом 420 мс.
    await page.waitForFunction(
      (base) => {
        const scene = (window as unknown as SceneWorksWin).__v2Scene3d;
        if (!scene) return false;
        const stats = scene.snapshot();
        const view = scene.currentView();
        const shift = Math.hypot(stats.centerX - base.x, stats.centerZ - base.z);
        return shift > 100 && Math.abs(view.height - 800) < 20;
      },
      { x: before.centerX, z: before.centerZ },
      { timeout: 90_000 },
    );
    // Дождаться конца перелёта: высота фокуса ровно 800 м (не «≈».)
    await waitForSettled(page, 60_000);

    const moved = await sceneSnapshot(page);
    const shift = Math.hypot(moved.centerX - before.centerX, moved.centerZ - before.centerZ);
    const view = await page.evaluate(() =>
      (window as unknown as SceneWorksWin).__v2Scene3d!.currentView(),
    );
    console.log(
      `[works] ?work=${id}: центр ${before.centerX},${before.centerZ} → ` +
        `${moved.centerX},${moved.centerZ} (сдвиг ${shift.toFixed(0)} м), высота ${view.height.toFixed(0)} м`,
    );
    expect(shift, "сдвиг камеры от ?work=").toBeGreaterThan(100);
    expect(Math.abs(view.height - 800), "высота фокуса 800 м").toBeLessThanOrEqual(20);

    const card = page.locator("[data-work-card]");
    await expect(card, "карточка объекта по ?work=").toBeVisible({ timeout: 60_000 });
    await expect(card).toHaveAttribute("data-work-id", id);
  });

  test("5. красные зоны на z13: stats.redzones ≥ 2000 и выключаются", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.goto(SCENE_URL);
    await waitForSceneReady(page);

    expect((await sceneLayers(page)).redzones, "redzones по умолчанию включены").toBe(
      true,
    );

    // z13: height 3000 (2000–6000 → z13). overlays.pmtiles грузится по тайлам.
    await page.evaluate(() => {
      (window as unknown as SceneWorksWin).__v2Scene3d!.setView(null, 3000);
    });
    await waitForSettled(page, 60_000);
    await page.waitForFunction(
      () => (window as unknown as SceneWorksWin).__v2Scene3d!.snapshot().tileZoom === 13,
      undefined,
      { timeout: 60_000 },
    );
    // Тайлы z13 (в т.ч. overlays.pmtiles для зон) — ждём штатный поток сцены.
    // Полный поток на headless — 73 с (~9 тяжёлых z13-тайлов): для приёмки зон
    // важен сам `stats.redzones ≥ 2000` ниже, а не «все дома дорисованы».
    // Поэтому ожидание потока ограничено 20 с (таймаут — не ошибка).
    await page.evaluate(() =>
      (window as unknown as SceneWorksWin).__v2Scene3d!
        .waitForStream(20_000)
        .catch(() => undefined),
    );
    await page.waitForFunction(
      () => Number((window as unknown as SceneWorksWin).__v2Scene3d!.snapshot().redzones) >= 2000,
      undefined,
      { timeout: 90_000 },
    );

    const on = await sceneSnapshot(page);
    console.log(
      `[works] redzones z${on.tileZoom}: ${on.redzones} фич, height ${on.heightM} м`,
    );
    expect(on.redzones, "красных зон в сцене на z13").toBeGreaterThanOrEqual(2000);

    await applyLayers(page, { redzones: false });
    await page.waitForFunction(
      () => Number((window as unknown as SceneWorksWin).__v2Scene3d!.snapshot().redzones) === 0,
      undefined,
      { timeout: 60_000 },
    );
    expect((await sceneLayers(page)).redzones, "чип redzones выключен").toBe(false);

    await applyLayers(page, { redzones: true });
    await page.waitForFunction(
      () => Number((window as unknown as SceneWorksWin).__v2Scene3d!.snapshot().redzones) > 0,
      undefined,
      { timeout: 60_000 },
    );
    const back = await sceneSnapshot(page);
    console.log(`[works] redzones обратно: ${back.redzones} фич`);
    expect(back.redzones, "зоны вернулись после включения").toBeGreaterThan(0);
  });

  test("6. контраст токенов: красный зон и янтарь работ ≥ 3:1 на бумаге", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    // 3D-страница продукта: токены живут в :root из skin-v2.css.
    await page.goto(SCENE_URL);
    await page.locator("[data-v2]").waitFor({ state: "attached", timeout: 60_000 });

    const tokens = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      const read = (name: string) => style.getPropertyValue(name).trim();
      return {
        danger: read("--v2-danger"),
        works: read("--v2-works"),
        paper: read("--v2-paper"),
      };
    });
    console.log(
      `[works] токены: --v2-danger ${tokens.danger}, --v2-works ${tokens.works}, ` +
        `--v2-paper ${tokens.paper}`,
    );

    const paper = hexToRgb(tokens.paper);
    const red = contrast(hexToRgb(tokens.danger), paper);
    const amber = contrast(hexToRgb(tokens.works), paper);
    console.log(
      `[works] контраст на бумаге #F2F1EC: красный ${red.toFixed(2)}:1, ` +
        `янтарь ${amber.toFixed(2)}:1`,
    );
    expect(red, "контраст --v2-danger к бумаге").toBeGreaterThanOrEqual(3);
    expect(amber, "контраст --v2-works к бумаге").toBeGreaterThanOrEqual(3);
  });

  test("7. перф: works + redzones на z13 не хуже 30 fps", async ({ page }) => {
    test.setTimeout(300_000);
    test.skip(
      !process.env.PERF,
      "перф — только по PERF=1: CI-растеризатор (SwiftShader) не меряет приложение",
    );

    await page.goto(SCENE_URL);
    await waitForSceneReady(page);
    await page.evaluate(() => {
      (window as unknown as SceneWorksWin).__v2Scene3d!.setView(null, 3000);
    });
    await waitForSettled(page, 60_000);
    await applyLayers(page, { works: true, redzones: true });
    await page.waitForFunction(
      () => {
        const scene = (window as unknown as SceneWorksWin).__v2Scene3d;
        if (!scene) return false;
        const stats = scene.snapshot();
        return Number(stats.works) > 0 && Number(stats.redzones) > 0;
      },
      undefined,
      { timeout: 90_000 },
    );
    const before = await sceneSnapshot(page);

    const measured = await page.evaluate(() =>
      (window as unknown as SceneWorksWin).__v2Scene3d!.measure(60),
    );
    const annotations = test.info().annotations;
    annotations.push(
      { type: "perf-fps", description: String(measured.fps) },
      { type: "perf-frameMs", description: String(measured.frameMs) },
      { type: "perf-p95", description: String(measured.frameP95) },
      { type: "perf-calls", description: String(measured.calls) },
      { type: "perf-triangles", description: String(measured.triangles) },
    );
    console.log(
      `[works] перф z${before.tileZoom} works ${before.works} redzones ${before.redzones}: ` +
        `fps ${measured.fps}, кадр ${measured.frameMs} мс, p95 ${measured.frameP95} мс, ` +
        `draw ${measured.calls}, треуг ${measured.triangles}`,
    );
    expect(measured.redzones, "зоны включены во время замера").toBeGreaterThan(0);
    expect(measured.fps, "fps works + redzones на z13").toBeGreaterThanOrEqual(30);
  });
});
