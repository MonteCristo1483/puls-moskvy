import { test, expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

// Приёмка P3.6c — 3D-сцена в продуктовом маршруте `/v2/app/?scene=3d`.
//
// Проверяем числом и кадром:
//   · с флагом в `.v2app-canvas` монтируется канвас сцены размером сцену, а
//     MapLibre не создаётся вовсе (нет `window.__map` и `.maplibregl-map`);
//   · `?debug=1` показывает HUD с fps и кадром (мс/p95);
//   · тап по дому открывает `#building-sheet` (`data-sheet="open"`) с адресом
//     из тайла; тап ищется публичным `pick(clientX, clientY)`, клик — настоящий;
//   · без флага — сцена 3D включена, а явный `?scene=2d` возвращает `window.__map`;
//   · драг и pinch работают внутри продукта, ищут дом и не ломают док/шкалу;
//   · кадры 390×844 DPR2 и 1280×720 DPR1 в `web/shots/p36g/` (без HUD).
//
// Сцена отдаёт наружу `window.__v2Scene3d` всегда, как движок `window.__map`:
// по нему e2e ждёт готовности и ищет точку тапа. HUD — только под `?debug=1`,
// поэтому кадры владельцу снимаются на чистом `?scene=3d`.

const SHOTS_DIR = join(process.cwd(), "shots", "p36g");
/** Чистый продукт: сцена + оболочка, без HUD. */
const SCENE_URL = "v2/app/?scene=3d";
/** Отладочный кадр: HUD с fps/кадром (только для numbers/приёмки). */
const SCENE_DEBUG_URL = "v2/app/?scene=3d&debug=1";

type SceneWin = {
  __v2Scene3d?: {
    ready: boolean;
    error?: string;
    waitForStream: (timeoutMs?: number) => Promise<void>;
    pick: (x: number, y: number) => {
      id: number;
      address: string | null;
      index: number | null;
      year: number | null;
      isHome: boolean | null;
    } | null;
    building: (id: number) => { id: number } | null;
    currentView: () => { cx: number; cz: number; height: number };
    setView: (center: [number, number] | null, heightM?: number | null) => void;
    snapshot: () => Record<string, number | boolean>;
    measure: (
      frames?: number,
      options?: { panX?: number; panZ?: number },
    ) => Promise<Record<string, number | boolean>>;
    tileTimings: () => Record<string, number>;
  };
  __map?: unknown;
  __probe3dCity?: unknown;
};

/** Среднее/p95 кадра после прогрева — окно в пане (методика пробы). */
async function measureFrames(
  page: Page,
  label: string,
  panX: number,
): Promise<Record<string, number>> {
  const measured = (await page.evaluate(
    (px) => (window as unknown as SceneWin).__v2Scene3d!.measure(30, { panX: px }),
    panX,
  )) as unknown as Record<string, number>;
  console.log(
    `[scene3d] ${label}: кадр ${measured.frameMs} мс, p95 ${measured.frameP95} мс, ` +
      `fps ${measured.fps}, render ${measured.renderMs} мс, draw calls ${measured.calls}, ` +
      `треуг ${measured.triangles}, дома ${measured.buildings}, тайлы ${measured.tiles}`,
  );
  return measured;
}

type TapPoint = { x: number; y: number; id: number; address: string };

/** Ждём сцену и полный поток тайлов: числа снимаем на спокойном кадре. */
async function waitForScene(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const scene = (window as unknown as SceneWin).__v2Scene3d;
      return Boolean(scene && (scene.ready || scene.error));
    },
    { timeout: 90_000 },
  );
  const error = await page.evaluate(
    () => (window as unknown as SceneWin).__v2Scene3d?.error ?? null,
  );
  expect(error, "сцена не поднялась").toBeNull();
  await page.evaluate(
    () => (window as unknown as SceneWin).__v2Scene3d?.waitForStream(120_000),
  );
  await page.waitForFunction(
    () => {
      const scene = (window as unknown as SceneWin).__v2Scene3d;
      if (!scene) return false;
      const stats = scene.snapshot();
      return Number(stats.buildings) > 0 && Number(stats.tiles) > 0;
    },
    { timeout: 60_000 },
  );
}

/** Точка кадра, где pick() честно находит дом с адресом (сетка, не «на глаз»). */
async function findTapPoint(page: Page): Promise<TapPoint> {
  const point = await page.evaluate(() => {
    const scene = (window as unknown as SceneWin).__v2Scene3d;
    const canvas = document.querySelector("[data-v3d-canvas]");
    if (!scene || !canvas) return null;
    const rect = canvas.getBoundingClientRect();
    // Средняя зона кадра: поиск сверху, карточка снизу, HUD только сверху слева.
    for (let gy = 0.32; gy <= 0.6; gy += 0.035) {
      for (let gx = 0.18; gx <= 0.82; gx += 0.035) {
        const x = rect.left + rect.width * gx;
        const y = rect.top + rect.height * gy;
        const hit = scene.pick(x, y);
        if (hit && hit.address && hit.index !== null) {
          return { x, y, id: hit.id, address: hit.address };
        }
      }
    }
    return null;
  });
  expect(point, "pick не нашёл ни одного дома с адресом в кадре").not.toBeNull();
  return point as TapPoint;
}

const view = (page: Page) =>
  page.evaluate(() => (window as unknown as SceneWin).__v2Scene3d!.currentView());

test.describe("v2 · 3D-сцена в продукте (?scene=3d)", () => {
  test("1. с флагом: канвас сцены на весь stage, MapLibre не создан, без ошибок", async ({
    page,
  }) => {
    test.setTimeout(420_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(SCENE_DEBUG_URL);
    await waitForScene(page);

    // Канвас один и он — размером со сцену (и stage, и свой контейнер).
    const sizes = await page.evaluate(() => {
      const canvas = document.querySelector("[data-v3d-canvas]");
      const host = document.querySelector(".v2app-canvas");
      const stage = document.querySelector("[data-v2-map]")?.closest(".v2app-stage");
      if (!canvas || !host || !stage) return null;
      const c = canvas.getBoundingClientRect();
      const h = host.getBoundingClientRect();
      const s = stage.getBoundingClientRect();
      return {
        canvas: [c.width, c.height],
        host: [h.width, h.height],
        stage: [s.width, s.height],
        dpr: window.devicePixelRatio,
      };
    });
    expect(sizes, "нет узлов сцены/контейнера").not.toBeNull();
    const [cw, ch] = sizes!.canvas;
    const [hw, hh] = sizes!.host;
    console.log(
      `[scene3d] канвас ${cw}×${ch}, контейнер ${hw}×${hh}, stage ${sizes!.stage.join("×")}, DPR ${sizes!.dpr}`,
    );
    expect(Math.abs(cw - hw), "канвас по ширине контейнера").toBeLessThanOrEqual(1);
    expect(Math.abs(ch - hh), "канвас по высоте контейнера").toBeLessThanOrEqual(1);
    expect(cw).toBeGreaterThan(300);
    expect(ch).toBeGreaterThan(500);

    // MapLibre не создан вовсе — ни карты, ни класса движка на контейнере.
    const mapState = await page.evaluate(() => ({
      map: Boolean((window as unknown as SceneWin).__map),
      engineClass: document.querySelectorAll(".maplibregl-map").length,
      canvases: document.querySelectorAll(".v2app-canvas canvas").length,
    }));
    console.log(
      `[scene3d] MapLibre: __map=${mapState.map}, .maplibregl-map=${mapState.engineClass}, канвасов=${mapState.canvases}`,
    );
    expect(mapState.map, "MapLibre не должен создаваться").toBe(false);
    expect(mapState.engineClass, "класс движка на контейнере").toBe(0);
    expect(mapState.canvases, "канвас в контейнере").toBe(1);

    // HUD ?debug=1: fps и кадр (мс/p95) — в DOM, кегль не меньше 12.
    const hud = page.locator("[data-v3d-hud]");
    await expect(hud).toBeVisible();
    const hudText = (await hud.textContent()) ?? "";
    console.log(`[scene3d] HUD: ${hudText.replace(/\s+/g, " ").slice(0, 160)}`);
    expect(hudText).toMatch(/\d+ fps/);
    expect(hudText).toMatch(/кадр \d/);
    expect(hudText).toMatch(/p95/);
    await expect(hud).toHaveCSS("font-size", "12px");
    // Компактный HUD: 4 строки, чтобы не закрывать половину экрана.
    await expect(hud.locator(".v3d-hud__line")).toHaveCount(4);

    const stats = await page.evaluate(() => {
      const scene = (window as unknown as SceneWin).__v2Scene3d!;
      return { snapshot: scene.snapshot(), timings: scene.tileTimings() };
    });
    const s = stats.snapshot as Record<string, number>;
    console.log(
      `[scene3d] сцена: домов ${s.buildings}, тайлов ${s.tiles}, вызовов ${s.calls}, ` +
        `треуг ${s.triangles}, кадр ${s.frameMs} мс, p95 ${s.frameP95} мс, fps ${s.fps}, ` +
        `геометрий ${s.geometries}, буфер ${s.bufferMB} МБ`,
    );
    console.log(
      `[scene3d] тайлы: построено ${stats.timings.built}, запросов ${stats.timings.requests}+${stats.timings.baseRequests}, ` +
        `parse p50 ${stats.timings.parseP50} мс, build p50 ${stats.timings.buildP50} мс`,
    );
    expect(s.buildings, "домов в сцене").toBeGreaterThan(1000);
    // На 390×676 (stage без бара/дока/шкалы) в кадре 3–5 тайлов z14.
    expect(s.tiles, "тайлов в сцене").toBeGreaterThan(2);
    expect(s.calls, "draw calls").toBeGreaterThan(0);

    // Выноски — настоящий русский текст из DOM (проверка кодировки в браузере).
    const labels = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".city-label__plate"), (el) =>
        (el.textContent ?? "").trim(),
      ),
    );
    console.log(`[scene3d] выноски (textContent): ${JSON.stringify(labels)}`);
    expect(labels).toContain("Матросская Тишина");
    expect(labels).toContain("квартал");
    const plate = await page.evaluate(
      () => document.querySelector(".city-label__plate")?.textContent ?? "",
    );
    console.log(`[scene3d] textContent первой выноски: «${plate}»`);
    expect(plate, "первая выноска по-русски").toMatch(/^[А-ЯЁ][а-яё]/);

    // Замер после прогрева, 390×844: окно в пане (в headless — софтверный GL;
    // GPU-числа на 120 кадрах снимаются отдельным стендом и идут в отчёт).
    const phoneMeasure = await measureFrames(page, "390×844", 2);
    expect(phoneMeasure.frameMs, "кадр, мс").toBeGreaterThan(0);

    expect(errors, "ошибки в консоли страницы").toEqual([]);
  });

  test("2. тап по дому → id → #building-sheet открыт с адресом", async ({ page }) => {
    test.setTimeout(420_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(SCENE_URL);
    await waitForScene(page);

    const tap = await findTapPoint(page);    console.log(`[scene3d] тап ${Math.round(tap.x)}×${Math.round(tap.y)} → id ${tap.id} «${tap.address}»`);

    await expect(page.locator("#building-sheet")).toHaveAttribute("data-sheet", "closed");
    await page.mouse.click(tap.x, tap.y);
    await expect(page.locator("#building-sheet")).toHaveAttribute("data-sheet", "open", {
      timeout: 20_000,
    });
    const address = (await page.locator("[data-v2-card-address]").textContent()) ?? "";
    console.log(`[scene3d] карточка: «${address.trim()}»`);
    expect(address.trim().length, "адрес в карточке").toBeGreaterThan(3);
    // Карточка показывает именно выбранный дом, а не что-то рядом.
    expect(address.trim()).toBe(tap.address.trim());
    await expect(page.locator("[data-v2-card-score]")).toContainText("Индекс окружения");

    // Крестик закрывает карточку тем же движком выбора.
    await page.locator("[data-v2-card-close]").click();
    await expect(page.locator("#building-sheet")).toHaveAttribute("data-sheet", "closed");

    expect(errors, "ошибки в консоли страницы").toEqual([]);
  });

  test("3. без флага — сцена 3D, а ?scene=2d возвращает MapLibre", async ({ page }) => {
    test.setTimeout(420_000);
    await page.setViewportSize({ width: 390, height: 844 });

    // (а) Без параметра 3D — дефолт: есть сцена и её канвас, MapLibre не создан.
    await page.goto("v2/app/");
    await waitForScene(page);

    const sceneState = await page.evaluate(() => ({
      sceneCanvas: document.querySelectorAll("[data-v3d-canvas]").length,
      global: Boolean((window as unknown as SceneWin).__v2Scene3d),
      probeGlobal: Boolean((window as unknown as SceneWin).__probe3dCity),
      map: Boolean((window as unknown as SceneWin).__map),
      engineClass: document.querySelectorAll(".maplibregl-map").length,
    }));
    console.log(
      `[scene3d] без флага: сцена ${sceneState.sceneCanvas}, ` +
        `__v2Scene3d=${sceneState.global}, __map=${sceneState.map}, ` +
        `.maplibregl-map=${sceneState.engineClass}`,
    );
    expect(sceneState.sceneCanvas, "канвас сцены без флага").toBeGreaterThanOrEqual(1);
    expect(sceneState.global, "глобал сцены без флага").toBe(true);
    expect(sceneState.probeGlobal, "проба не должна грузиться в продукт").toBe(false);
    expect(sceneState.map, "MapLibre в 3D не создаётся").toBe(false);
    expect(sceneState.engineClass, "класс движка в 3D").toBe(0);

    // (б) Явный ?scene=2d — старый мир: сцены нет, MapLibre как был.
    await page.goto("v2/app/?scene=2d");
    await page.waitForFunction(
      () => {
        const map = (window as unknown as SceneWin).__map as
          | { loaded?: () => boolean }
          | undefined;
        return Boolean(map && map.loaded?.());
      },
      { timeout: 90_000 },
    );

    const mapState = await page.evaluate(() => ({
      sceneCanvas: document.querySelectorAll("[data-v3d-canvas]").length,
      sceneHud: document.querySelectorAll("[data-v3d-hud]").length,
      global: Boolean((window as unknown as SceneWin).__v2Scene3d),
      probeGlobal: Boolean((window as unknown as SceneWin).__probe3dCity),
      map: Boolean((window as unknown as SceneWin).__map),
      engineClass: document.querySelectorAll(".maplibregl-map").length,
      maplibreCanvas: document.querySelectorAll(".maplibregl-canvas").length,
      canvases: document.querySelectorAll(".v2app-canvas canvas").length,
    }));
    console.log(
      `[scene3d] ?scene=2d: сцена ${mapState.sceneCanvas}/${mapState.sceneHud}, ` +
        `__v2Scene3d=${mapState.global}, __map=${mapState.map}, canvases=${mapState.canvases}, ` +
        `maplibre-canvas=${mapState.maplibreCanvas}`,
    );
    expect(mapState.sceneCanvas, "узлы сцены в 2D").toBe(0);
    expect(mapState.sceneHud, "HUD сцены в 2D").toBe(0);
    expect(mapState.global, "глобал сцены в 2D").toBe(false);
    expect(mapState.probeGlobal, "проба не должна грузиться в продукт").toBe(false);
    expect(mapState.map, "MapLibre в 2D").toBe(true);
    expect(mapState.engineClass, "класс движка в 2D").toBe(1);
    // MapLibre держит в контейнере свои канвасы (основной и служебный), но ни
    // один из них не помечен как канвас сцены — это и есть «сцены нет».
    expect(mapState.canvases, "канвасы MapLibre").toBeGreaterThanOrEqual(1);
    expect(mapState.maplibreCanvas, "канвас движка").toBeGreaterThanOrEqual(1);
  });

  test("4. драг и pinch работают в продукте, док и шкала не ломаются", async ({ page }) => {
    test.setTimeout(420_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(SCENE_URL);
    await waitForScene(page);

    const box = await page.locator("[data-v3d-canvas]").boundingBox();    expect(box).not.toBeNull();
    const cx = box!.x + box!.width / 2;
    const cy = box!.y + box!.height * 0.4;

    // Драг одним указателем: центр кадра уезжает, карточка не открывается.
    const before = await view(page);
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 90, cy + 20, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(250);
    const afterDrag = await view(page);
    const moved = Math.hypot(afterDrag.cx - before.cx, afterDrag.cz - before.cz);
    console.log(
      `[scene3d] драг: центр ${Math.round(before.cx)},${Math.round(before.cz)} → ` +
        `${Math.round(afterDrag.cx)},${Math.round(afterDrag.cz)} (${moved.toFixed(0)} м)`,
    );
    expect(moved, "драг не сдвинул камеру").toBeGreaterThan(20);
    await expect(page.locator("#building-sheet")).toHaveAttribute("data-sheet", "closed");

    // Pinch двумя пальцами через CDP: раздвигаем — высота кадра падает (зум).
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setTouchEmulationEnabled", {
      enabled: true,
      maxTouchPoints: 2,
    });
    const beforePinch = await view(page);
    const points = (distance: number) => [
      { x: cx - distance, y: cy, id: 1, radiusX: 4, radiusY: 4, force: 1 },
      { x: cx + distance, y: cy, id: 2, radiusX: 4, radiusY: 4, force: 1 },
    ];
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points(60) });
    for (const distance of [80, 110, 140, 170, 200]) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: points(distance) });
      await page.waitForTimeout(40);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(250);
    const afterPinch = await view(page);
    console.log(
      `[scene3d] pinch: H ${beforePinch.height.toFixed(0)} → ${afterPinch.height.toFixed(0)} м`,
    );
    expect(
      afterPinch.height,
      "pinch не изменил высоту кадра (пальцы шире → ближе)",
    ).toBeLessThan(beforePinch.height * 0.92);
    // Pinch — не тап: карточка не должна открыться от жеста.
    await expect(page.locator("#building-sheet")).toHaveAttribute("data-sheet", "closed");

    // Оболочка жива: размеры дока/шкалы те же, шкала отвечает на клик.
    // Блок 3: футер-остров 118 px (был док 56 px) — геометрия та же, что в v2-app.
    await expect(page.locator("[data-v2-dock]")).toHaveCSS("height", "118px");
    await expect(page.locator("[data-v2-timeline]")).toHaveCSS("height", "64px");
    const slider = page.locator("[data-v2-timeline-slider]");
    const sliderBox = await slider.boundingBox();
    expect(sliderBox).not.toBeNull();
    await slider.click({
      position: { x: Math.max(2, sliderBox!.width - 3), y: Math.min(20, sliderBox!.height / 2) },
    });
    await expect(page).toHaveURL(/t=2[23]:\d{2}/);

    const scroll = await page.evaluate(() => ({
      height: document.documentElement.scrollHeight,
      width: document.documentElement.scrollWidth,
    }));
    console.log(`[scene3d] после жестов документ ${scroll.height}×${scroll.width} px`);
    expect(scroll.height, "прокрутка по высоте").toBeLessThanOrEqual(844);
    expect(scroll.width, "прокрутка по ширине").toBeLessThanOrEqual(390);
  });

  test.describe("кадры", () => {
    test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

    test("5. телефон 390×844 DPR2: scene3d-phone, scene3d-pick, scene3d-debug", async ({
      page,
    }) => {
      test.setTimeout(420_000);
      mkdirSync(SHOTS_DIR, { recursive: true });

      // 1) Координаты тапа — на отладочной странице, публичным pick().
      await page.goto(`${SCENE_DEBUG_URL}&t=19:00`);
      await waitForScene(page);
      const tap = await findTapPoint(page);

      // 2) Кадр владельцу — чистый продукт без HUD.
      await page.goto(`${SCENE_URL}&t=19:00`);
      await waitForScene(page);
      await expect(page.locator("[data-v3d-hud]")).toHaveCount(0);
      await page.waitForTimeout(1200);
      await page.screenshot({ path: join(SHOTS_DIR, "scene3d-phone.png") });

      // Тап по тем же координатам: вид детерминирован, камера та же.
      await page.mouse.click(tap.x, tap.y);
      await expect(page.locator("#building-sheet")).toHaveAttribute("data-sheet", "open", {
        timeout: 20_000,
      });
      await page.waitForTimeout(700);
      await page.screenshot({ path: join(SHOTS_DIR, "scene3d-pick.png") });
      console.log(
        `[scene3d] кадры: scene3d-phone.png, scene3d-pick.png (id ${tap.id})`,
      );
    });
  });

  test.describe("кадры · десктоп", () => {
    test.use({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });

    test("6. десктоп 1280×720 DPR1: scene3d-desktop + числа кадра", async ({ page }) => {
      test.setTimeout(420_000);
      mkdirSync(SHOTS_DIR, { recursive: true });

      await page.goto(`${SCENE_URL}&t=19:00`);
      await waitForScene(page);
      await expect(page.locator("[data-v3d-hud]")).toHaveCount(0);
      // Замер после прогрева: 120 кадров в пане, 1280×720.
      const m = await measureFrames(page, "1280×720", 4);
      expect(m.calls, "draw calls").toBeGreaterThan(0);
      expect(m.triangles, "треугольники").toBeGreaterThan(10_000);
      expect(m.frameMs, "кадр, мс").toBeGreaterThan(0);

      await page.waitForTimeout(400);
      await page.screenshot({ path: join(SHOTS_DIR, "scene3d-desktop.png") });
      console.log("[scene3d] кадр: scene3d-desktop.png");
    });
  });
});
