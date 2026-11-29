import { chromium, test, expect, type Browser, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

// ── Приёмка P3.6b «Пульс Москвы» · погода оверлеем и HUD замера ──────────────
//
// Одна сцена, четыре состояния: ясно / дождь / снег / туман (canvas-оверлей
// `atmosphere/atmosphere-overlay.tsx`, уже существующий в v1 — в v2 он
// смонтирован через `v2/app/sky-v2.tsx`). Всё числом:
//   1. `?sky=off` (дефолт) — узла оверлея нет вовсе: кадр не меняется, 201
//      существующий тест не может покраснеть от погоды;
//   2. `?sky=clear` — оверлей смонтирован, но пуст (ленты ветра в v2 выключены):
//      закраска canvas ≤0,5 %;
//   3. дождь 5–25 % закраски, снег 10–35 %, туман ≥50 % (вуаль на весь кадр);
//   4. `?perf=1` — HUD в полосе 40 px: до жеста «—», после зума 15↔17 показывает
//      fps и p95 той же методикой, что приёмка (прогрев 400 мс, окно 2,5 с);
//      без флага узла HUD нет;
//   5. перф (только PERF=1, аппаратный GPU): зум и пан при дожде — p95 ≤33 мс,
//      fps ≥30;
//   6. кадры: clear / rain / snow / fog.
const WEB_ROOT = process.cwd();
const SHOTS_DIR = join(WEB_ROOT, "shots");

/** Пороги закраски canvas по состояниям — из замера 29.11 (см. отчёт блока). */
const INK = {
  clear: 0.5,
  rain: { min: 5, max: 25 },
  snow: { min: 10, max: 35 },
  fog: 50,
} as const;

type MapWin = {
  __map?: {
    loaded: () => boolean;
    areTilesLoaded: () => boolean;
    isMoving: () => boolean;
    easeTo: (o: unknown) => void;
    panBy: (delta: [number, number], options?: { duration: number }) => void;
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

/** Доля непрозрачных пикселей canvas погоды; `null` — узла нет. */
async function overlayInk(page: Page): Promise<number | null> {
  return page.evaluate(() => {
    const canvas = document.querySelector("[data-v2-sky] canvas") as HTMLCanvasElement | null;
    if (!canvas) return null;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let drawn = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 8) drawn += 1;
    return (drawn / (data.length / 4)) * 100;
  });
}

test.describe("погода оверлеем", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("1. ?sky=off (дефолт) и ?sky=clear: кадр не меняется, лент ветра нет", async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto("v2/app/");
    await waitForMap(page);
    const off = await overlayInk(page);
    console.log(`[sky] off: узел оверлея ${off === null ? "нет" : "есть"}`);
    expect(off, "без флага оверлея нет").toBeNull();

    await page.goto("v2/app/?sky=clear");
    await waitForMap(page);
    await page.waitForTimeout(1_500);
    const clear = await overlayInk(page);
    const kind = await page.getAttribute("[data-v2-sky]", "data-v2-sky");
    console.log(`[sky] clear: состояние ${kind}, закраска ${clear?.toFixed(2)} %`);
    expect(kind).toBe("clear");
    expect(clear, "canvas есть").not.toBeNull();
    expect(clear as number, "ленты ветра в v2 выключены").toBeLessThanOrEqual(INK.clear);
  });

  test("2. дождь, снег, туман: закраска и кадры", async ({ page }) => {
    test.setTimeout(300_000);
    mkdirSync(SHOTS_DIR, { recursive: true });
    for (const state of ["rain", "snow", "fog"] as const) {
      await page.goto(`v2/app/?sky=${state}`);
      await waitForMap(page);
      await page.waitForTimeout(2_200);
      const kind = await page.getAttribute("[data-v2-sky]", "data-v2-sky");
      const ink = await overlayInk(page);
      const file = join(SHOTS_DIR, `v2-weather-${state}.png`);
      await page.screenshot({ path: file });
      console.log(`[sky] ${state}: состояние ${kind}, закраска ${ink?.toFixed(2)} % → ${file}`);
      expect(kind).toBe(state);
      expect(ink, `${state}: оверлей нарисован`).not.toBeNull();
      const value = ink as number;
      if (state === "fog") {
        expect(value, "туман — вуаль на кадр").toBeGreaterThanOrEqual(INK.fog);
      } else {
        expect(value, `${state}: нижняя граница`).toBeGreaterThanOrEqual(INK[state].min);
        expect(value, `${state}: верхняя граница`).toBeLessThanOrEqual(INK[state].max);
      }
    }
  });
});

test.describe("HUD замера fps", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("3. ?perf=1: до жеста «—», после зума 15↔17 — fps и p95", async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto("v2/app/");
    await waitForMap(page);
    expect(await page.locator("[data-v2-perf-hud]").count(), "без флага HUD нет").toBe(0);

    await page.goto("v2/app/?perf=1");
    await waitForMap(page);
    const idle = await page.evaluate(() => {
      const hud = document.querySelector("[data-v2-perf-hud]");
      return { state: hud?.getAttribute("data-v2-perf-state"), text: hud?.textContent ?? "" };
    });
    console.log(`[hud] до жеста: ${idle.state} · ${idle.text.replace(/\s+/g, " ").trim()}`);
    expect(idle.state).toBe("idle");

    await page.evaluate(async () => {
      const map = (window as unknown as MapWin).__map;
      map?.easeTo({ zoom: 17, duration: 1200, essential: true });
      await new Promise((resolve) => setTimeout(resolve, 1250));
      map?.easeTo({ zoom: 15, duration: 1200, essential: true });
    });
    await page.waitForFunction(
      () =>
        document.querySelector("[data-v2-perf-hud]")?.getAttribute("data-v2-perf-state") === "done",
      { timeout: 30_000 },
    );
    const done = await page.evaluate(() => {
      const hud = document.querySelector("[data-v2-perf-hud]");
      return {
        state: hud?.getAttribute("data-v2-perf-state"),
        text: hud?.textContent ?? "",
        fontSize: Number.parseFloat(
          getComputedStyle(hud?.querySelector(".v2app-perf__line") ?? hud!).fontSize,
        ),
      };
    });
    const text = done.text.replace(/\s+/g, " ").trim();
    console.log(`[hud] после зума: ${done.state} · ${text}, кегль ${done.fontSize} px`);
    expect(done.state).toBe("done");
    expect(text, "fps напечатан").toMatch(/fps\s+\d+[,.]\d/);
    expect(text, "p95 напечатан").toMatch(/p95\s+\d+[,.]\d\s*мс/);
    expect(text, "кадров ≥10").toMatch(/кадров\s+(\d+)/);
    const frames = Number(/кадров\s+(\d+)/.exec(text)?.[1] ?? 0);
    expect(frames, "окно замера набрало кадры").toBeGreaterThanOrEqual(10);
    // Числа не «0,0»: и fps, и p95 должны быть положительными.
    const fps = Number((/fps\s+(\d+[,.]\d)/.exec(text)?.[1] ?? "0").replace(",", "."));
    const p95 = Number((/p95\s+(\d+[,.]\d)/.exec(text)?.[1] ?? "0").replace(",", "."));
    expect(fps).toBeGreaterThan(0);
    expect(p95).toBeGreaterThan(0);
    expect(done.fontSize, "кегль HUD ≥12,5").toBeGreaterThanOrEqual(12.5);
  });

  test("3b. HUD без обрезки: две строки влезают в полосу 390 px", async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto("v2/app/?perf=1");
    await waitForMap(page);

    // Гоняем зум 15↔17 — HUD печатает полные числа (тот самый кадр со скриншота).
    await page.evaluate(async () => {
      const map = (window as unknown as MapWin).__map;
      map?.easeTo({ zoom: 17, duration: 1200, essential: true });
      await new Promise((resolve) => setTimeout(resolve, 1250));
      map?.easeTo({ zoom: 15, duration: 1200, essential: true });
    });
    await page.waitForFunction(
      () =>
        document.querySelector("[data-v2-perf-hud]")?.getAttribute("data-v2-perf-state") === "done",
      { timeout: 30_000 },
    );

    const box = await page.evaluate(() => {
      const hud = document.querySelector("[data-v2-perf-hud]") as HTMLElement | null;
      const bar = document.querySelector("[data-v2-bar]") as HTMLElement | null;
      if (!hud || !bar) throw new Error("HUD или полосы нет");
      const line = hud.querySelector(".v2app-perf__line") as HTMLElement | null;
      const note = hud.querySelector(".v2app-perf__note") as HTMLElement | null;
      const rect = hud.getBoundingClientRect();
      const barRect = bar.getBoundingClientRect();
      return {
        text: (hud.textContent ?? "").replace(/\s+/g, " ").trim(),
        scrollWidth: hud.scrollWidth,
        clientWidth: hud.clientWidth,
        right: Math.round(rect.right * 10) / 10,
        barRight: Math.round(barRect.right * 10) / 10,
        barHeight: Math.round(barRect.height * 10) / 10,
        line: line
          ? { scroll: line.scrollWidth, client: line.clientWidth, text: line.textContent ?? "" }
          : null,
        note: note
          ? { scroll: note.scrollWidth, client: note.clientWidth, text: note.textContent ?? "" }
          : null,
      };
    });
    console.log(
      `[hud] 390 px: «${box.text}» · HUD ${box.clientWidth}/${box.scrollWidth} px, ` +
        `край ${box.right} ≤ ${box.barRight}, полоса ${box.barHeight} px` +
        ` · строки ${JSON.stringify([box.line, box.note])}`,
    );

    // Само число не срезано: и «мс», и «кадров» на месте.
    expect(box.text, "fps и p95 в одной строке").toMatch(/fps\s+\d+[,.]\d\s*·\s*p95\s+\d+[,.]\d\s*мс/);
    expect(box.text, "худший и кадров во второй").toMatch(/худший\s+\d+\s*мс\s*·\s*кадров\s+\d+/);
    // И не вылезает за свою коробку/полосу.
    expect(box.scrollWidth, "HUD не шире своей коробки").toBeLessThanOrEqual(box.clientWidth + 1);
    expect(box.right, "правый край HUD внутри полосы").toBeLessThanOrEqual(box.barRight + 0.5);
    expect(box.barHeight, "служебная полоса 40 px").toBe(40);
    for (const part of [box.line, box.note]) {
      expect(part, "строка HUD есть").not.toBeNull();
      expect(part!.scroll, `«${part!.text}» не обрезана`).toBeLessThanOrEqual(part!.client + 1);
    }
  });
});

test.describe("перф", () => {
  test.skip(
    !process.env.PERF,
    "перф — только по PERF=1: CI-растеризатор (SwiftShader) не меряет приложение",
  );

  test("4. дождь: зум 15↔17 и пан — p95 ≤33 мс, fps ≥30 (GPU-Chromium)", async ({ baseURL }) => {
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
      await page.goto(new URL("v2/app/?sky=rain", baseURL).href);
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
        ): Promise<{ frames: number; p95: number; fps: number }> => {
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
        `[sky] ${name}: кадров ${stat.frames}, p95 ${stat.p95.toFixed(1)} мс, ` +
        `fps ${stat.fps.toFixed(1)}`;
      console.log(
        `[sky] рендерер: ${stats.renderer}${hardware ? "" : " (канал chromium недоступен — fallback)"}`,
      );
      console.log(line("дождь, зум 15↔17", stats.zoom));
      console.log(line("дождь, пан", stats.pan));

      for (const [name, stat] of [
        ["зум", stats.zoom],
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
