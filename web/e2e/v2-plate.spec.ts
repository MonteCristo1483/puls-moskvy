import { test, expect, type Page } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

// ── Приёмка P3.5 «Пульс Москвы» · плита-основание (тёмный торец из r16) ─────
//
// Варианты кадра живут за URL-флагом `?plate=off|edge|plate` и сделаны ТОЛЬКО
// в DOM: ни одного нового GL-слоя и ни одного нового тайла. По умолчанию
// (`off`, в том числе без параметра) слоя нет в DOM — 0 элементов, продукт
// прежний. Всё числом:
//
//   1. `off` — слоя нет (0), канвас во всю сцену, контролы не сдвинуты;
//   2. `edge` — полоса 12±0,5 px по низу области карты, фон #0B0B0C, hazard
//      45° штрихом #F2671B через 10 px: ≥10 штрихов по пикселям кадра, доля
//      оранжевого в полосе, кронштейны 12×12 из линий 1 px #F5F5F2;
//      высота канваса = как в `off` (±1 px);
//   3. `plate` — полосы 12 px по 4 кромкам, 4 кронштейна, бумажная лип-линия
//      1 px по внутреннему контуру, карта не ресайзится;
//   4. ни один интерактив не перекрыт: поиск, пилюля «Слои · 4», «Сейчас»,
//      ползунок таймлайна — попарные пересечения bbox = 0, зазор ≥4 px; поиск
//      отодвинут ровно на 12 px, размеры 44 не изменились;
//   5. `pointer-events: none`: elementFromPoint в центре полосы = canvas карты,
//      клик по полосе не ломает страницу;
//   6. `?plate=plate&sheet=full` — линейки/подписи листа видны и не перекрыты
//      (плита на 18 px внутрь поля), карта того же размера, что и без плиты;
//   7. в v1 `?plate=plate` не рисует ничего (0 элементов);
//   8. норма кадра: тач ≥44, кегль ≥12, прокрутки нет, кислота ≤5 %, контраст
//      подписей ≥4,5:1, свой JS маршрута ≤250 КБ gzip;
//   9. карточка поверх плиты: закрытие не перекрыто, плита под листом;
//  10. кадры: off/edge/plate 390×844 (DPR 2), plate+sheet=full и десктоп.
//
// Имена файлов и числа — ровно из задания блока P3.5.

const WEB_ROOT = process.cwd();
const SHOTS_DIR = join(WEB_ROOT, "shots");
const BUILDING_ID = 84742766; // тот же дом, что в v2-app / v2-ink / S8.

// Токены брифа — независимая копия: проверяем страницу, а не себя.
const TOKENS = {
  bg: "#0B0B0C",
  panel: "#121214",
  paper: "#F5F5F2",
  acid: "#BFE21A",
  signal: "#F2671B",
} as const;

const BAND_PX = 12; // толщина полосы плиты
const BRACKET_PX = 12; // кронштейн 12×12
const HAZARD_PERIOD_PX = 10; // штрих через 10 px
const GUTTER_PX = 4; // зазор полосы до нижней кромки сцены (и до ползунка)
const FULL_INSET_PX = 18; // в sheet=full: поле 12 + засечка 6

type MapWin = {
  __map?: {
    loaded: () => boolean;
    areTilesLoaded: () => boolean;
    getCanvas: () => HTMLCanvasElement;
  };
};

type Box = { x: number; y: number; width: number; height: number };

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

/** `rgb(11, 11, 12)` → `#0B0B0C` (вычисленный стиль в тот же вид, что токен). */
function rgbToHex(value: string): string {
  const match = /rgba?\(([^)]+)\)/.exec(value);
  if (!match) return value.toUpperCase();
  const [r, g, b] = match[1]
    .split(",")
    .slice(0, 3)
    .map((part) => Number.parseInt(part.trim(), 10));
  return `#${[r, g, b]
    .map((part) => part.toString(16).padStart(2, "0"))
    .join("")}`.toUpperCase();
}

async function waitForMap(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const map = (window as unknown as MapWin).__map;
      return Boolean(map && map.loaded() && map.areTilesLoaded());
    },
    { timeout: 90_000 },
  );
}

/** Прямоугольники по селектору — одна геометрия на все проверки. */
async function boxes(page: Page, selector: string): Promise<Box[]> {
  return page.evaluate((sel) => {
    return Array.from(document.querySelectorAll(sel)).map((node) => {
      const rect = node.getBoundingClientRect();
      return {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
      };
    });
  }, selector);
}

/**
 * ЛИНИИ плиты, а не коробки: у лип-линии bbox — это весь внутренний контур,
 * поэтому её рамка раскладывается на четыре полоски по 1 px. Иначе пересечения
 * считались бы с пустотой внутри контура и «перекрывали» бы весь интерактив.
 */
async function plateRects(page: Page): Promise<Box[]> {
  return page.evaluate(() => {
    const result: { x: number; y: number; width: number; height: number }[] = [];
    const push = (rect: DOMRect) => {
      result.push({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
    };
    for (const node of document.querySelectorAll(
      "[data-v2-plate-edge], [data-v2-plate-bracket]",
    )) {
      push(node.getBoundingClientRect());
    }
    const lip = document.querySelector("[data-v2-plate-lip]");
    if (lip) {
      const rect = lip.getBoundingClientRect();
      result.push({ x: rect.x, y: rect.y, width: rect.width, height: 1 });
      result.push({ x: rect.x, y: rect.y + rect.height - 1, width: rect.width, height: 1 });
      result.push({ x: rect.x, y: rect.y, width: 1, height: rect.height });
      result.push({ x: rect.x + rect.width - 1, y: rect.y, width: 1, height: rect.height });
    }
    return result;
  });
}

async function box(page: Page, selector: string): Promise<Box | null> {
  const list = await boxes(page, selector);
  return list[0] ?? null;
}

/** Площадь пересечения двух bbox (0 — не пересекаются). */
function overlapArea(a: Box, b: Box): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return Math.max(0, width) * Math.max(0, height);
}

/** Зазор между bbox: 0, если пересекаются; иначе евклидово расстояние. */
function gapBetween(a: Box, b: Box): number {
  const dx = Math.max(0, a.x - (b.x + b.width), b.x - (a.x + a.width));
  const dy = Math.max(0, a.y - (b.y + b.height), b.y - (a.y + a.height));
  if (dx > 0 && dy > 0) return Math.hypot(dx, dy);
  return Math.max(dx, dy);
}

/** Доля пикселей кадра в пределах ±12 по каналам от цвета. */
async function colorShare(page: Page, png: Buffer, hex: string): Promise<number> {
  return page.evaluate(
    async (payload: { b64: string; rgb: [number, number, number] }) => {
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
    },
    {
      b64: png.toString("base64"),
      rgb: [
        parseInt(hex.slice(1, 3), 16),
        parseInt(hex.slice(3, 5), 16),
        parseInt(hex.slice(5, 7), 16),
      ] as [number, number, number],
    },
  );
}

/**
 * Штрихи hazard по пикселям: снимок полосы → средняя строка → число оранжевых
 * прогонов (штрихов) + доля оранжевого во всей полосе. Считаем картинку, а не
 * `background-image`: так проверка видит реальный рендер на DPR 2.
 */
async function hazardRuns(
  page: Page,
  clip: Box,
): Promise<{ runs: number; share: number; width: number; height: number }> {
  const png = await page.screenshot({ clip });
  return page.evaluate(async (payload: { b64: string; hex: string }) => {
    const lum = (value: number) =>
      value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    void lum;
    const target = [
      parseInt(payload.hex.slice(1, 3), 16),
      parseInt(payload.hex.slice(3, 5), 16),
      parseInt(payload.hex.slice(5, 7), 16),
    ];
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
    const near = (offset: number) =>
      Math.abs(data[offset] - target[0]) <= 24 &&
      Math.abs(data[offset + 1] - target[1]) <= 24 &&
      Math.abs(data[offset + 2] - target[2]) <= 24;

    const row = Math.floor(canvas.height / 2);
    let runs = 0;
    let inRun = false;
    for (let x = 0; x < canvas.width; x += 1) {
      const offset = (row * canvas.width + x) * 4;
      const hit = near(offset);
      if (hit && !inRun) {
        runs += 1;
        inRun = true;
      } else if (!hit) {
        inRun = false;
      }
    }
    let hits = 0;
    for (let offset = 0; offset < data.length; offset += 4) {
      if (near(offset)) hits += 1;
    }
    return {
      runs,
      share: (hits / (canvas.width * canvas.height)) * 100,
      width: canvas.width,
      height: canvas.height,
    };
  }, { b64: png.toString("base64"), hex: TOKENS.signal });
}

/** Размеры PNG из IHDR: проверяем, что кадр действительно 390×844 при DPR 2. */
function pngSize(path: string): { width: number; height: number } {
  const buffer = readFileSync(path);
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/** Свои чанки маршрута /v2/app из собранного dist (gzip). */
function routeBytes(): { bytes: number; files: number } {
  const distHtml = join(WEB_ROOT, "dist", "v2", "app", "index.html");
  const baselineHtml = join(WEB_ROOT, "dist", "index.html");
  expect(existsSync(distHtml), "dist собран").toBe(true);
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
  return {
    bytes: routeOnly.reduce((sum, src) => sum + sizeOf(src), 0),
    files: routeOnly.length,
  };
}

test.describe("v2 · плита-основание (?plate=off|edge|plate)", () => {
  test("1. ?plate=off: слоя нет в DOM (0 элементов), карта и контролы прежние", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));

    // Явный `off` и полное отсутствие параметра — одно и то же.
    for (const url of ["v2/app/", "v2/app/?plate=off"]) {
      await page.goto(url);
      await waitForMap(page);
      await expect(page.locator(".v2app-stage")).toHaveAttribute(
        "data-plate-mode",
        "off",
      );
      await expect(page.locator("[data-v2-plate-layer]")).toHaveCount(0);
      for (const selector of [
        "[data-v2-plate-edge]",
        "[data-v2-plate-hazard]",
        "[data-v2-plate-bracket]",
        "[data-v2-plate-arm]",
        "[data-v2-plate-lip]",
        "[data-v2-plate-mat]",
      ]) {
        await expect(page.locator(selector), selector).toHaveCount(0);
      }

      const stage = (await box(page, ".v2app-stage")) as Box;
      const canvas = (await box(page, ".v2app-canvas")) as Box;
      console.log(
        `[plate] ${url}: сцена ${stage.width}×${stage.height}, ` +
          `канвас ${canvas.width}×${canvas.height}`,
      );
      expect(Math.abs(canvas.width - stage.width), "канвас, ширина").toBeLessThanOrEqual(1);
      expect(Math.abs(canvas.height - stage.height), "канвас, высота").toBeLessThanOrEqual(1);

      // Контролы стоят на месте: поиск в 12 px от кромок, размер 44.
      const toggle = (await box(page, "[data-v2-search-toggle]")) as Box;
      expect(toggle.x + toggle.width, "поиск, правый край").toBeCloseTo(390 - 12, 1);
      expect(toggle.y, "поиск, верх").toBeCloseTo(stage.y + 12, 1);
      expect(toggle.width, "поиск, ширина").toBe(44);
      expect(toggle.height, "поиск, высота").toBe(44);
    }
    expect(errors, "ошибки страницы").toEqual([]);
  });

  test("2. ?plate=edge: полоса 12 px, ≥10 hazard-штрихов #F2671B, канвас той же высоты", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 390, height: 844 });

    // Сначала `off` — с ним сравниваем габарит канваса.
    await page.goto("v2/app/?plate=off&t=19:00");
    await waitForMap(page);
    const offCanvas = (await box(page, ".v2app-canvas")) as Box;

    await page.goto("v2/app/?plate=edge&t=19:00");
    await expect(page.locator('[data-v2-plate-layer="edge"]')).toBeVisible();
    await waitForMap(page);
    await expect(page.locator(".v2app-stage")).toHaveAttribute(
      "data-plate-mode",
      "edge",
    );

    const stage = (await box(page, ".v2app-stage")) as Box;
    const canvas = (await box(page, ".v2app-canvas")) as Box;
    const band = (await box(page, '[data-v2-plate-edge="bottom"]')) as Box;
    const bandCount = await page.locator("[data-v2-plate-edge]").count();
    const hazardBand = await page.locator("[data-v2-plate-hazard]").count();
    const sideCount = await page
      .locator('[data-v2-plate-edge="top"], [data-v2-plate-edge="left"], [data-v2-plate-edge="right"]')
      .count();
    console.log(
      `[plate] edge: сцена ${stage.width}×${stage.height}, канвас ` +
        `${canvas.width}×${canvas.height} (off ${offCanvas.width}×${offCanvas.height}), ` +
        `полоса ${band.width}×${band.height} внизу на ${(stage.y + stage.height - (band.y + band.height)).toFixed(1)} px, ` +
        `граней ${bandCount}, hazard ${hazardBand}, боковых ${sideCount}`,
    );
    expect(bandCount, "граней в edge").toBe(1);
    expect(hazardBand, "hazard-грань").toBe(1);
    expect(sideCount, "боковых полос в edge нет").toBe(0);

    // Полоса: 12±0,5 px, во всю ширину области карты, в 4 px от её низа.
    expect(Math.abs(band.height - BAND_PX), "толщина полосы").toBeLessThanOrEqual(0.5);
    expect(Math.abs(band.width - stage.width), "полоса во всю ширину").toBeLessThanOrEqual(1);
    expect(Math.abs(band.x - stage.x), "полоса от левой кромки").toBeLessThanOrEqual(1);
    expect(
      Math.abs(stage.y + stage.height - (band.y + band.height) - GUTTER_PX),
      "зазор полосы до низа сцены",
    ).toBeLessThanOrEqual(0.5);

    // Фон #0B0B0C + hazard 45° из #F2671B с жёсткими стопами.
    const style = await page.evaluate(() => {
      const element = document.querySelector('[data-v2-plate-edge="bottom"]');
      if (!element) return null;
      const computed = getComputedStyle(element);
      return {
        background: computed.backgroundColor,
        image: computed.backgroundImage,
        pointerEvents: computed.pointerEvents,
      };
    });
    console.log(`[plate] edge: фон ${style?.background}, hazard ${style?.image}`);
    expect(rgbToHex(style?.background ?? ""), "фон полосы").toBe(TOKENS.bg);
    expect(style?.image ?? "", "hazard-полоса").toContain("repeating-linear-gradient");
    expect(style?.image ?? "", "угол hazard").toContain("45deg");
    expect(style?.image ?? "", "сигнальный #F2671B").toContain("rgb(242, 103, 27)");
    expect(style?.image ?? "", "чёрный #0B0B0C").toContain("rgb(11, 11, 12)");
    expect(style?.image ?? "", "период hazard").toContain(`${HAZARD_PERIOD_PX}px`);

    // Пиксели: штрихи и оранжевый — не по стилю, а по кадру.
    const hazard = await hazardRuns(page, band);
    console.log(
      `[plate] edge: штрихов ${hazard.runs}, оранжевого ${hazard.share.toFixed(1)} % ` +
        `полосы (${hazard.width}×${hazard.height} px кадра)`,
    );
    expect(hazard.runs, "штрихов hazard").toBeGreaterThanOrEqual(10);
    expect(hazard.share, "доля сигнального в полосе").toBeGreaterThanOrEqual(10);
    // Штрих #F2671B есть в пикселях всего кадра (полоса — 1,4 % кадра, из них
    // примерно половина сигнальная: 0,5–1 % всего кадра).
    const png = await page.screenshot();
    const signalShare = await colorShare(page, png, TOKENS.signal);
    console.log(`[plate] edge: сигнальный в кадре ${signalShare.toFixed(2)} %`);
    expect(signalShare, "сигнальный в кадре").toBeGreaterThanOrEqual(0.5);
    expect(signalShare, "сигнальный не заливает кадр").toBeLessThanOrEqual(5);

    // Кронштейны: только нижние два, 12×12, плечи 1 px #F5F5F2.
    const brackets = page.locator("[data-v2-plate-bracket]");
    await expect(brackets, "кронштейны edge").toHaveCount(2);
    const corners = (
      await page
        .locator("[data-v2-plate-bracket]")
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-v2-plate-bracket")))
    ).sort();
    expect(corners, "углы кронштейнов edge").toEqual(["bl", "br"]);
    const arms = await page.evaluate(() =>
      Array.from(document.querySelectorAll("[data-v2-plate-arm]")).map((node) => {
        const rect = node.getBoundingClientRect();
        return {
          kind: node.getAttribute("data-v2-plate-arm"),
          width: rect.width,
          height: rect.height,
          color: getComputedStyle(node).backgroundColor,
          pointerEvents: getComputedStyle(node).pointerEvents,
        };
      }),
    );
    expect(arms.length, "плечи кронштейнов").toBe(4);
    for (const arm of arms) {
      if (arm.kind === "h") {
        expect(Math.abs(arm.width - BRACKET_PX), "плечо (длина)").toBeLessThanOrEqual(1);
        expect(Math.abs(arm.height - 1), "плечо (толщина)").toBeLessThanOrEqual(0.5);
      } else {
        expect(Math.abs(arm.height - BRACKET_PX), "плечо (длина)").toBeLessThanOrEqual(1);
        expect(Math.abs(arm.width - 1), "плечо (толщина)").toBeLessThanOrEqual(0.5);
      }
      expect(rgbToHex(arm.color), "цвет кронштейна").toBe(TOKENS.paper);
      expect(arm.pointerEvents, "кронштейн без указателя").toBe("none");
    }

    // Канвас не изменился: плита — оверлей, а не ресайз.
    expect(Math.abs(canvas.height - offCanvas.height), "высота канваса vs off").toBeLessThanOrEqual(1);
    expect(Math.abs(canvas.width - offCanvas.width), "ширина канваса vs off").toBeLessThanOrEqual(1);
    expect(Math.abs(canvas.height - stage.height), "канвас = сцена").toBeLessThanOrEqual(1);

    // В edge нет лип-линии и нет полос по верхней/боковым кромкам.
    await expect(page.locator("[data-v2-plate-lip]")).toHaveCount(0);
  });

  test("3. ?plate=plate: полосы по 4 кромкам, 4 кронштейна, лип-линия 1 px, без ресайза", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 390, height: 844 });

    await page.goto("v2/app/?plate=off&t=19:00");
    await waitForMap(page);
    const offCanvas = (await box(page, ".v2app-canvas")) as Box;

    await page.goto("v2/app/?plate=plate&t=19:00");
    await expect(page.locator('[data-v2-plate-layer="plate"]')).toBeVisible();
    await waitForMap(page);

    const stage = (await box(page, ".v2app-stage")) as Box;
    const canvas = (await box(page, ".v2app-canvas")) as Box;
    const edges = await boxes(page, "[data-v2-plate-edge]");
    const top = (await box(page, '[data-v2-plate-edge="top"]')) as Box;
    const bottom = (await box(page, '[data-v2-plate-edge="bottom"]')) as Box;
    const left = (await box(page, '[data-v2-plate-edge="left"]')) as Box;
    const right = (await box(page, '[data-v2-plate-edge="right"]')) as Box;
    console.log(
      `[plate] plate: граней ${edges.length}; верх ${top.height} px, низ ${bottom.height} px, ` +
        `лево ${left.width} px, право ${right.width} px; канвас ` +
        `${canvas.width}×${canvas.height} (off ${offCanvas.width}×${offCanvas.height})`,
    );
    expect(edges.length, "граней плиты").toBe(4);
    expect(Math.abs(top.height - BAND_PX), "верх, толщина").toBeLessThanOrEqual(0.5);
    expect(Math.abs(bottom.height - BAND_PX), "низ, толщина").toBeLessThanOrEqual(0.5);
    expect(Math.abs(left.width - BAND_PX), "лево, толщина").toBeLessThanOrEqual(0.5);
    expect(Math.abs(right.width - BAND_PX), "право, толщина").toBeLessThanOrEqual(0.5);

    // Положение: верх/лево/право — по кромкам сцены, низ — в 4 px от низа.
    expect(Math.abs(top.y - stage.y), "верх по кромке").toBeLessThanOrEqual(0.5);
    expect(Math.abs(left.x - stage.x), "лево по кромке").toBeLessThanOrEqual(0.5);
    expect(Math.abs(right.x + right.width - (stage.x + stage.width)), "право по кромке").toBeLessThanOrEqual(0.5);
    expect(
      Math.abs(stage.y + stage.height - (bottom.y + bottom.height) - GUTTER_PX),
      "низ в 4 px от кромки",
    ).toBeLessThanOrEqual(0.5);
    expect(Math.abs(bottom.width - stage.width), "низ во всю ширину").toBeLessThanOrEqual(1);
    expect(Math.abs(top.width - stage.width), "верх во всю ширину").toBeLessThanOrEqual(1);

    // Боковые грани — только чёрный, без hazard.
    const sideStyles = await page.evaluate(() =>
      ["top", "left", "right"].map((edge) => {
        const element = document.querySelector(`[data-v2-plate-edge="${edge}"]`);
        const computed = getComputedStyle(element as Element);
        return {
          edge,
          background: computed.backgroundColor,
          image: computed.backgroundImage,
        };
      }),
    );
    for (const style of sideStyles) {
      expect(rgbToHex(style.background), `фон ${style.edge}`).toBe(TOKENS.bg);
      expect(style.image, `hazard на ${style.edge}`).toBe("none");
    }
    // Нижняя — hazard, как в edge.
    const bottomImage = await page.evaluate(() => {
      const element = document.querySelector('[data-v2-plate-edge="bottom"]');
      return element ? getComputedStyle(element).backgroundImage : "";
    });
    expect(bottomImage, "низ — hazard").toContain("repeating-linear-gradient");

    // 4 кронштейна по углам, 12×12.
    const brackets = await boxes(page, "[data-v2-plate-bracket]");
    const corners = (
      await page
        .locator("[data-v2-plate-bracket]")
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-v2-plate-bracket")))
    ).sort();
    console.log(`[plate] plate: кронштейнов ${brackets.length} (${corners.join("/")})`);
    expect(brackets.length, "кронштейнов").toBe(4);
    expect(corners, "углы кронштейнов").toEqual(["bl", "br", "tl", "tr"]);
    for (const bracket of brackets) {
      expect(Math.abs(bracket.width - BRACKET_PX), "кронштейн, ширина").toBeLessThanOrEqual(0.5);
      expect(Math.abs(bracket.height - BRACKET_PX), "кронштейн, высота").toBeLessThanOrEqual(0.5);
    }

    // Лип-линия: 1 px #F5F5F2 по внутреннему контуру, на последнем пикселе
    // чёрной полосы (иначе бумага на бумаге не видна).
    const lip = page.locator("[data-v2-plate-lip]");
    await expect(lip, "лип-линия").toHaveCount(1);
    await expect(lip).toHaveCSS("border-top-width", "1px");
    await expect(lip).toHaveCSS("border-bottom-width", "1px");
    await expect(lip).toHaveCSS("border-left-width", "1px");
    await expect(lip).toHaveCSS("border-right-width", "1px");
    await expect(lip).toHaveCSS("border-top-color", "rgb(245, 245, 242)");
    const lipBox = (await box(page, "[data-v2-plate-lip]")) as Box;
    console.log(
      `[plate] plate: лип-линия ${lipBox.width}×${lipBox.height} на ` +
        `(${(lipBox.x - stage.x).toFixed(1)}, ${(lipBox.y - stage.y).toFixed(1)}) от кромки`,
    );
    expect(Math.abs(lipBox.x - (stage.x + BAND_PX - 1)), "лип-линия, слева").toBeLessThanOrEqual(0.5);
    expect(Math.abs(lipBox.y - (stage.y + BAND_PX - 1)), "лип-линия, сверху").toBeLessThanOrEqual(0.5);
    expect(
      Math.abs(stage.y + stage.height - GUTTER_PX - BAND_PX + 1 - (lipBox.y + lipBox.height)),
      "лип-линия, снизу",
    ).toBeLessThanOrEqual(1);

    // Карта не ресайзится: ни высота, ни ширина, ни позиция.
    expect(Math.abs(canvas.height - offCanvas.height), "высота канваса vs off").toBeLessThanOrEqual(1);
    expect(Math.abs(canvas.width - offCanvas.width), "ширина канваса vs off").toBeLessThanOrEqual(1);
    expect(Math.abs(canvas.x - (await box(page, ".v2app-stage"))!.x), "канвас без сдвига").toBeLessThanOrEqual(1);
  });

  test("4. интерактив не перекрыт: поиск, пилюля, «Сейчас», ползунок — пересечений 0, зазор ≥4", async ({
    page,
  }) => {
    test.setTimeout(300_000);

    for (const width of [390, 1440] as const) {
      const height = width === 390 ? 844 : 900;
      await page.setViewportSize({ width, height });

      // База: где стоят контролы без плиты.
      await page.goto("v2/app/?plate=off&t=19:00");
      await waitForMap(page);
      const baseToggle = (await box(page, "[data-v2-search-toggle]")) as Box;

      for (const mode of ["edge", "plate"] as const) {
        await page.goto(`v2/app/?plate=${mode}&t=19:00`);
        await expect(page.locator(`[data-v2-plate-layer="${mode}"]`)).toBeVisible();
        await waitForMap(page);

        const controls = await page.evaluate(() => {
          const one = (selector: string) => {
            const element = document.querySelector(selector);
            if (!element) return null;
            const rect = element.getBoundingClientRect();
            return {
              x: rect.x,
              y: rect.y,
              width: rect.width,
              height: rect.height,
            };
          };
          return {
            search: one("[data-v2-search-toggle]"),
            pill: one("[data-v2-layers-pill]"),
            now: one("[data-v2-now]"),
            slider: one("[data-v2-timeline-slider]"),
          };
        });
        const plates = await plateRects(page);
        expect(plates.length, "элементов плиты").toBeGreaterThan(0);

        const named: [string, Box | null][] = [
          ["поиск", controls.search],
          ["«Слои · 4»", controls.pill],
          ["«Сейчас»", controls.now],
          ["ползунок таймлайна", controls.slider],
        ];
        for (const [name, control] of named) {
          expect(control, `${name} найден`).not.toBeNull();
          const rect = control as Box;
          let worstGap = Number.POSITIVE_INFINITY;
          let overlap = 0;
          for (const plate of plates) {
            overlap += overlapArea(rect, plate);
            worstGap = Math.min(worstGap, gapBetween(rect, plate));
          }
          console.log(
            `[plate] ${width}×${height} ${mode}: ${name} ` +
              `(${Math.round(rect.x)},${Math.round(rect.y)} ${Math.round(rect.width)}×` +
              `${Math.round(rect.height)}) — пересечение ${overlap.toFixed(1)} px², ` +
              `минимальный зазор ${worstGap.toFixed(1)} px`,
          );
          expect(overlap, `${name}: пересечение с плитой`).toBe(0);
          expect(worstGap, `${name}: зазор до плиты`).toBeGreaterThanOrEqual(4);
        }

        // Поиск отодвинут ровно на 12 px от кромки; размеры 44 не тронуты.
        const toggle = controls.search as Box;
        const shift = width === 390
          ? toggle.y - baseToggle.y
          : toggle.x - baseToggle.x;
        console.log(
          `[plate] ${width}×${height} ${mode}: поиск сдвинут на ${shift.toFixed(1)} px, ` +
            `размер ${toggle.width}×${toggle.height}`,
        );
        expect(shift, "сдвиг поиска внутрь").toBeCloseTo(12, 0);
        expect(toggle.width, "поиск, ширина").toBe(44);
        expect(toggle.height, "поиск, высота").toBe(44);
        // Пилюля и «Сейчас» — тач-цели 44.
        expect((controls.pill as Box).height, "пилюля, высота").toBe(44);
        expect((controls.pill as Box).width, "пилюля, ширина").toBeGreaterThanOrEqual(44);
        expect((controls.now as Box).height, "«Сейчас», высота").toBe(44);
        expect((controls.now as Box).width, "«Сейчас», ширина").toBeGreaterThanOrEqual(44);

        // Прокрутки нет ни по одной оси.
        const scroll = await page.evaluate(() => ({
          height: document.documentElement.scrollHeight,
          width: document.documentElement.scrollWidth,
        }));
        expect(scroll.height, "высота документа").toBeLessThanOrEqual(height);
        expect(scroll.width, "ширина документа").toBeLessThanOrEqual(width);
      }
    }
  });

  test("5. pointer-events: none — elementFromPoint в центре полосы = canvas карты", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 390, height: 844 });

    for (const mode of ["edge", "plate"] as const) {
      await page.goto(`v2/app/?plate=${mode}&t=19:00`);
      await expect(page.locator(`[data-v2-plate-layer="${mode}"]`)).toBeVisible();
      await waitForMap(page);

      const pointer = await page.evaluate(() => {
        const selectors = [
          "[data-v2-plate-layer]",
          "[data-v2-plate-edge]",
          "[data-v2-plate-bracket]",
          "[data-v2-plate-arm]",
          "[data-v2-plate-lip]",
          "[data-v2-plate-mat]",
        ];
        const result: { selector: string; value: string; count: number }[] = [];
        for (const selector of selectors) {
          const nodes = Array.from(document.querySelectorAll(selector));
          if (nodes.length === 0) continue;
          result.push({
            selector,
            value: getComputedStyle(nodes[0]).pointerEvents,
            count: nodes.length,
          });
        }
        return result;
      });
      console.log(
        `[plate] ${mode}: pointer-events ${pointer
          .map((entry) => `${entry.selector}×${entry.count}=${entry.value}`)
          .join(", ")}`,
      );
      expect(pointer.length, "элементов плиты для проверки").toBeGreaterThanOrEqual(4);
      for (const entry of pointer) {
        expect(entry.value, `pointer-events «${entry.selector}»`).toBe("none");
      }

      // Центры полос отдают canvas карты, а не плиту.
      const hit = await page.evaluate(() => {
        const stage = document.querySelector(".v2app-stage")!.getBoundingClientRect();
        const bands = Array.from(
          document.querySelectorAll("[data-v2-plate-edge]"),
        ).map((node) => {
          const rect = node.getBoundingClientRect();
          return { edge: node.getAttribute("data-v2-plate-edge"), rect };
        });
        return bands.map(({ edge, rect }) => {
          const x = rect.x + rect.width / 2;
          const y = rect.y + rect.height / 2;
          const element = document.elementFromPoint(x, y);
          return {
            edge,
            x: Math.round(x),
            y: Math.round(y),
            tag: element?.tagName ?? "нет",
            className: element instanceof HTMLElement ? element.className : "",
            insideStage:
              x >= stage.x && x <= stage.x + stage.width &&
              y >= stage.y && y <= stage.y + stage.height,
          };
        });
      });
      console.log(
        `[plate] ${mode}: elementFromPoint ${hit
          .map((point) => `${point.edge} ${point.x},${point.y}→${point.tag}`)
          .join("; ")}`,
      );
      expect(hit.length, "полос для пробы").toBeGreaterThanOrEqual(1);
      for (const point of hit) {
        expect(point.tag, `в центре полосы ${point.edge} — canvas`).toBe("CANVAS");
        expect(point.className, "canvas карты").toContain("maplibregl-canvas");
        expect(point.insideStage, "проба внутри сцены").toBe(true);
      }

      // Настоящий клик по полосе: страница не падает и не уходит в карточку.
      const errors: string[] = [];
      page.once("pageerror", (error) => errors.push(String(error)));
      const band = (await box(page, '[data-v2-plate-edge="bottom"]')) as Box;
      await page.mouse.click(band.x + band.width / 2, band.y + band.height / 2);
      await page.waitForTimeout(300);
      expect(errors, "ошибки после клика по полосе").toEqual([]);
    }
  });

  test("6. ?plate=plate&sheet=full: линейки и подписи листа видны и не перекрыты", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 390, height: 844 });

    // База: full без плиты — тот же размер карты.
    await page.goto("v2/app/?sheet=full&t=19:00");
    await expect(page.locator('[data-v2-sheet-layer="full"]')).toBeVisible();
    await waitForMap(page);
    const fullCanvas = (await box(page, ".v2app-canvas")) as Box;

    await page.goto("v2/app/?plate=plate&sheet=full&t=19:00");
    await expect(page.locator('[data-v2-plate-layer="plate"]')).toBeVisible();
    await expect(page.locator('[data-v2-sheet-layer="full"]')).toBeVisible();
    await waitForMap(page);

    const stage = (await box(page, ".v2app-stage")) as Box;
    const canvas = (await box(page, ".v2app-canvas")) as Box;
    console.log(
      `[plate] plate+full: канвас ${canvas.width}×${canvas.height} ` +
        `(full ${fullCanvas.width}×${fullCanvas.height})`,
    );
    // Плита не ресайзит карту и не отнимает у неё поле листа.
    expect(Math.abs(canvas.width - fullCanvas.width), "канвас, ширина vs full").toBeLessThanOrEqual(1);
    expect(Math.abs(canvas.height - fullCanvas.height), "канвас, высота vs full").toBeLessThanOrEqual(1);

    const top = (await box(page, '[data-v2-plate-edge="top"]')) as Box;
    const left = (await box(page, '[data-v2-plate-edge="left"]')) as Box;
    const bottom = (await box(page, '[data-v2-plate-edge="bottom"]')) as Box;
    console.log(
      `[plate] plate+full: отступ плиты ${(top.y - stage.y).toFixed(1)}/` +
        `${(left.x - stage.x).toFixed(1)} px, низ ${(stage.y + stage.height - (bottom.y + bottom.height)).toFixed(1)} px`,
    );
    expect(Math.abs(top.y - stage.y - FULL_INSET_PX), "плита внутри поля, сверху").toBeLessThanOrEqual(0.5);
    expect(Math.abs(left.x - stage.x - FULL_INSET_PX), "плита внутри поля, слева").toBeLessThanOrEqual(0.5);
    expect(
      Math.abs(stage.y + stage.height - (bottom.y + bottom.height) - FULL_INSET_PX),
      "плита внутри поля, снизу",
    ).toBeLessThanOrEqual(0.5);

    // Линейки и подписи: есть, 1 px, и ни одна полоса плиты их не пересекает.
    const tickCount = await page.locator("[data-v2-sheet-tick]").count();
    const labelCount = await page.locator("[data-v2-sheet-tick-label]").count();
    expect(tickCount, "штрихи линейки").toBeGreaterThanOrEqual(10);
    expect(labelCount, "подписи линейки").toBeGreaterThanOrEqual(2);

    const plateRectsAll = await plateRects(page);
    const rulerRects = [
      ...(await boxes(page, "[data-v2-sheet-tick]")),
      ...(await boxes(page, "[data-v2-sheet-tick-label]")),
    ];
    let overlaps = 0;
    let minGap = Number.POSITIVE_INFINITY;
    for (const ruler of rulerRects) {
      for (const plateRect of plateRectsAll) {
        overlaps += overlapArea(ruler, plateRect);
        minGap = Math.min(minGap, gapBetween(ruler, plateRect));
      }
    }
    console.log(
      `[plate] plate+full: засечек и подписей ${rulerRects.length}, пересечений с плитой ` +
        `${overlaps.toFixed(1)} px², минимальный зазор ${minGap.toFixed(1)} px`,
    );
    expect(overlaps, "пересечение линеек с плитой").toBe(0);
    expect(minGap, "зазор от линеек до плиты").toBeGreaterThanOrEqual(0);

    // Плашки листа (метки A/B и масштаб) тоже уведены внутрь контура: зазор
    // 4 px до полос, а сами они лежат в слое бумаги — выше плиты.
    const plateLabels = [
      ...(await boxes(page, "[data-v2-sheet-scale]")),
      ...(await boxes(page, "[data-v2-sheet-tag]")),
    ];
    let labelOverlaps = 0;
    let labelGap = Number.POSITIVE_INFINITY;
    for (const label of plateLabels) {
      for (const plateRect of plateRectsAll) {
        labelOverlaps += overlapArea(label, plateRect);
        labelGap = Math.min(labelGap, gapBetween(label, plateRect));
      }
    }
    console.log(
      `[plate] plate+full: плашек ${plateLabels.length}, пересечений ${labelOverlaps.toFixed(1)} px², ` +
        `минимальный зазор ${labelGap.toFixed(1)} px`,
    );
    expect(labelOverlaps, "пересечение плашек с плитой").toBe(0);
    expect(labelGap, "зазор от плашек до плиты").toBeGreaterThanOrEqual(4);

    // Плашки листа (метки A/B и масштаб) — бумага снаружи, плита под ними:
    // они видны, кегль 12 px, и лежат в слое бумаги (z выше плиты). Пробу
    // `elementFromPoint` тут не сделать: у бумаги `pointer-events: none` —
    // это и есть требование («плашки не ловят указатель»), поэтому порядок
    // проверяем по слою.
    const paperPlates = await page.evaluate(() => {
      const plateZ = Number(
        getComputedStyle(document.querySelector("[data-v2-plate-layer]") as Element).zIndex,
      );
      const paper = document.querySelector("[data-v2-sheet-layer]") as Element;
      const paperZ = Number(getComputedStyle(paper).zIndex);
      const sample = (element: Element | null) => {
        if (!element) return null;
        const rect = element.getBoundingClientRect();
        return {
          size: `${Math.round(rect.width)}×${Math.round(rect.height)}`,
          inPaper: paper.contains(element),
          background: getComputedStyle(element).backgroundColor,
          fontSize: getComputedStyle(element).fontSize,
        };
      };
      return {
        plateZ,
        paperZ,
        scale: sample(document.querySelector("[data-v2-sheet-scale]")),
        tags: Array.from(document.querySelectorAll("[data-v2-sheet-tag]")).map(sample),
      };
    });
    console.log(
      `[plate] plate+full: масштаб ${paperPlates.scale?.size} в слое бумаги ` +
        `${paperPlates.scale?.inPaper} (z ${paperPlates.paperZ} > ${paperPlates.plateZ}), ` +
        `метки ${paperPlates.tags.map((tag) => tag?.size).join("/")}`,
    );
    expect(paperPlates.paperZ, "бумага выше плиты").toBeGreaterThan(paperPlates.plateZ);
    expect(paperPlates.scale?.inPaper, "масштаб в слое бумаги").toBe(true);
    expect(paperPlates.scale?.background, "масштаб на бумаге").toBe("rgb(245, 245, 242)");
    for (const tag of paperPlates.tags) {
      expect(tag?.inPaper, "метка в слое бумаги").toBe(true);
      expect(tag?.background, "метка на бумаге").toBe("rgb(245, 245, 242)");
      expect(Number.parseFloat(tag?.fontSize ?? "0"), "кегль метки").toBeGreaterThanOrEqual(12);
    }

    // Порядок слоёв: плита (5) под бумагой листа (6).
    const z = await page.evaluate(() => {
      const plate = document.querySelector("[data-v2-plate-layer]");
      const paper = document.querySelector("[data-v2-sheet-layer]");
      return {
        plate: Number(getComputedStyle(plate as Element).zIndex),
        paper: Number(getComputedStyle(paper as Element).zIndex),
        pointer: getComputedStyle(paper as Element).pointerEvents,
      };
    });
    console.log(`[plate] plate+full: z плита ${z.plate}, бумага ${z.paper}, ${z.pointer}`);
    expect(z.plate, "z плиты").toBeLessThan(z.paper);
    expect(z.pointer, "бумага без указателя").toBe("none");

    // Поиск не задет: полосы на 18 px, поиск — на 42 px от кромки.
    const toggle = (await box(page, "[data-v2-search-toggle]")) as Box;
    const searchOverlap = plateRectsAll.reduce(
      (sum, plateRect) => sum + overlapArea(toggle, plateRect),
      0,
    );
    console.log(
      `[plate] plate+full: поиск на ${(toggle.y - stage.y).toFixed(1)} px от верха, ` +
        `пересечение ${searchOverlap.toFixed(1)} px²`,
    );
    expect(searchOverlap, "поиск поверх плиты").toBe(0);

    // Совместимость с `?sheet=marks`: 4 кроп-марки на месте, а плита встаёт
    // вплотную к низу (gutter 0) — иначе её полоса съедала бы плечи марок.
    await page.goto("v2/app/?plate=plate&sheet=marks&t=19:00");
    await expect(page.locator('[data-v2-plate-layer="plate"]')).toBeVisible();
    await waitForMap(page);
    await expect(page.locator("[data-v2-crop]")).toHaveCount(4);
    const marks = await boxes(page, "[data-v2-crop]");
    const marksPlate = await plateRects(page);
    let marksOverlap = 0;
    let marksGap = Number.POSITIVE_INFINITY;
    for (const crop of marks) {
      for (const rect of marksPlate) {
        marksOverlap += overlapArea(crop, rect);
        marksGap = Math.min(marksGap, gapBetween(crop, rect));
      }
    }
    const marksBand = (await box(page, '[data-v2-plate-edge="bottom"]')) as Box;
    const marksStage = (await box(page, ".v2app-stage")) as Box;
    const marksGutter =
      marksStage.y + marksStage.height - (marksBand.y + marksBand.height);
    console.log(
      `[plate] plate+marks: кроп-марок ${marks.length}, пересечений с плитой ` +
        `${marksOverlap.toFixed(1)} px², зазор ${marksGap.toFixed(1)} px, ` +
        `низ полосы в ${marksGutter.toFixed(1)} px от кромки`,
    );
    expect(marksOverlap, "марки не задеты плитой").toBe(0);
    expect(marksGap, "зазор марок до плиты").toBeGreaterThanOrEqual(0);
    expect(marksGutter, "в marks плита вплотную к кромке").toBeLessThanOrEqual(0.5);
  });

  test("7. в v1 /?plate=plate не рисует ничего", async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("./?plate=plate");
    // Ждём именно v1: карта движка поднялась, а плита так и не появилась.
    await page.waitForSelector(".maplibregl-canvas", { timeout: 90_000 });
    await page.waitForTimeout(1200);

    const v1 = await page.evaluate(() => ({
      layer: document.querySelectorAll("[data-v2-plate-layer]").length,
      edges: document.querySelectorAll("[data-v2-plate-edge]").length,
      brackets: document.querySelectorAll("[data-v2-plate-bracket]").length,
      lip: document.querySelectorAll("[data-v2-plate-lip]").length,
      mode: document.querySelectorAll("[data-plate-mode]").length,
    }));
    console.log(
      `[plate] v1 ?plate=plate: слой ${v1.layer}, грани ${v1.edges}, ` +
        `кронштейны ${v1.brackets}, лип ${v1.lip}, data-plate-mode ${v1.mode}`,
    );
    expect(v1.layer, "слой плиты в v1").toBe(0);
    expect(v1.edges, "грани плиты в v1").toBe(0);
    expect(v1.brackets, "кронштейны в v1").toBe(0);
    expect(v1.lip, "лип-линия в v1").toBe(0);
    expect(v1.mode, "атрибут режима плиты в v1").toBe(0);
  });

  test("8. норма кадра: тач 44, кегль ≥12, прокрутка 0, кислота ≤5 %, контраст ≥4,5:1, JS ≤250 КБ", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("v2/app/?plate=plate&sheet=full&t=19:00");
    await expect(page.locator('[data-v2-plate-layer="plate"]')).toBeVisible();
    await waitForMap(page);

    // Тач-цели: 44 px у всего, что нажимается (размеры плита не меняет).
    const targets = await page.evaluate(() =>
      [
        "[data-v2-search-toggle]",
        "[data-v2-layers-pill]",
        "[data-v2-now]",
        "[data-v2-card-close]",
      ].map((selector) => {
        const element = document.querySelector(selector);
        const rect = element?.getBoundingClientRect();
        return {
          selector,
          width: rect?.width ?? 0,
          height: rect?.height ?? 0,
        };
      }),
    );
    for (const target of targets) {
      console.log(
        `[plate] норма: ${target.selector} ${target.width}×${target.height}`,
      );
      expect(target.height, `${target.selector}, высота`).toBeGreaterThanOrEqual(44);
      expect(target.width, `${target.selector}, ширина`).toBeGreaterThanOrEqual(44);
    }

    // Кегль: у всего видимого текста ≥12 px.
    const minFont = await page.evaluate(() => {
      const root = document.querySelector(".v2app");
      if (!root) return 0;
      let min = Number.POSITIVE_INFINITY;
      for (const element of Array.from(root.querySelectorAll("*"))) {
        if (element.children.length > 0) continue;
        const text = (element.textContent ?? "").trim();
        if (!text) continue;
        const rect = element.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        const size = Number.parseFloat(getComputedStyle(element).fontSize);
        if (Number.isFinite(size)) min = Math.min(min, size);
      }
      return min;
    });
    console.log(`[plate] норма: минимальный кегль ${minFont} px`);
    expect(minFont, "минимальный кегль").toBeGreaterThanOrEqual(12);

    // Прокрутки нет.
    const scroll = await page.evaluate(() => ({
      height: document.documentElement.scrollHeight,
      width: document.documentElement.scrollWidth,
      bodyHeight: document.body.scrollHeight,
    }));
    console.log(
      `[plate] норма: документ ${scroll.height}×${scroll.width} (body ${scroll.bodyHeight})`,
    );
    expect(scroll.height, "высота документа").toBeLessThanOrEqual(844);
    expect(scroll.width, "ширина документа").toBeLessThanOrEqual(390);

    // Контраст: считаем по вычисленным стилям, а не по нашим константам.
    const styles = await page.evaluate(() => {
      const style = (selector: string) => {
        const element = document.querySelector(selector);
        if (!element) return null;
        const computed = getComputedStyle(element);
        // Фон текста хрома ищем у первого непрозрачного предка: у самой подписи
        // он прозрачный, а панель бара/дока меняет тон по `data-scene-tone`
        // (день — чернила, ночь — бумага), поэтому константа тут врёт.
        let node: Element | null = element;
        let background = "";
        while (node) {
          const bg = getComputedStyle(node).backgroundColor;
          const alpha = bg.startsWith("rgba(") ? Number.parseFloat(bg.slice(bg.lastIndexOf(",") + 1)) : 1;
          if (bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)" && alpha > 0) {
            background = bg;
            break;
          }
          node = node.parentElement;
        }
        return { color: computed.color, background };
      };
      const band = document.querySelector('[data-v2-plate-edge="bottom"]');
      const arm = document.querySelector("[data-v2-plate-arm]");
      const lip = document.querySelector("[data-v2-plate-lip]");
      const scale = document.querySelector("[data-v2-sheet-scale]");
      return {
        brand: style(".v2app-brand"),
        license: style(".v2app-license"),
        bandBg: band ? getComputedStyle(band).backgroundColor : "",
        armBg: arm ? getComputedStyle(arm).backgroundColor : "",
        lipBorder: lip ? getComputedStyle(lip).borderTopColor : "",
        scale: scale
          ? {
              color: getComputedStyle(scale).color,
              background: getComputedStyle(scale).backgroundColor,
            }
          : null,
      };
    });
    const pairs: [string, string, string][] = [
      ["кронштейн на полосе", rgbToHex(styles.armBg), rgbToHex(styles.bandBg)],
      ["лип-линия на полосе", rgbToHex(styles.lipBorder), rgbToHex(styles.bandBg)],
      // Текст хрома — против реального фона его панели (первый непрозрачный
      // предок). Раньше здесь стояла константа `TOKENS.panel #121214`, и ночью
      // (`?t=19:00`, бумажный хром) тест мерил 1,05:1 при реальных 17,40:1.
      ["марка на фоне хрома", rgbToHex(styles.brand?.color ?? ""), rgbToHex(styles.brand?.background ?? "")],
      ["лицензия на фоне хрома", rgbToHex(styles.license?.color ?? ""), rgbToHex(styles.license?.background ?? "")],
      ["масштаб на бумаге", rgbToHex(styles.scale?.color ?? ""), rgbToHex(styles.scale?.background ?? "")],
    ];
    let worst = Number.POSITIVE_INFINITY;
    for (const [name, fg, bg] of pairs) {
      if (fg === bg) continue;
      const value = contrast(fg, bg);
      worst = Math.min(worst, value);
      console.log(`[plate] контраст «${name}»: ${value.toFixed(2)}:1 (${fg} на ${bg})`);
      expect(value, `контраст «${name}»`).toBeGreaterThanOrEqual(4.5);
    }

    // Кислота ≤5 % кадра; сигнальный оранжевый — не кислота.
    const png = await page.screenshot();
    const acid = await colorShare(page, png, TOKENS.acid);
    const signal = await colorShare(page, png, TOKENS.signal);
    console.log(
      `[plate] норма: кислота ${acid.toFixed(2)} %, сигнальный ${signal.toFixed(2)} %, ` +
        `худший контраст ${worst.toFixed(2)}:1`,
    );
    expect(acid, "доля кислоты").toBeLessThanOrEqual(5);
    expect(signal, "доля сигнального").toBeLessThanOrEqual(5);

    // Свой JS маршрута.
    const route = routeBytes();
    console.log(
      `[plate] JS маршрута: ${(route.bytes / 1024).toFixed(1)} КБ gzip ` +
        `(${route.files} файлов)`,
    );
    expect(route.files, "свои чанки маршрута").toBeGreaterThan(0);
    expect(route.bytes, "свой JS ≤ 250 КБ gzip").toBeLessThanOrEqual(250 * 1024);
  });

  test("9. карточка поверх плиты: закрытие не перекрыто, полоса под листом", async ({
    page,
  }) => {
    test.setTimeout(300_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`v2/app/?plate=plate&t=19:00&building=${BUILDING_ID}`);
    await expect(page.locator('[data-v2-plate-layer="plate"]')).toBeVisible();
    await expect(page.locator("#building-sheet")).toHaveAttribute("data-sheet", "open", {
      timeout: 90_000,
    });
    await waitForMap(page);
    await page.waitForTimeout(2200);

    const z = await page.evaluate(() => {
      const plate = document.querySelector("[data-v2-plate-layer]");
      const card = document.querySelector("#building-sheet");
      return {
        plate: Number(getComputedStyle(plate as Element).zIndex),
        card: Number(getComputedStyle(card as Element).zIndex),
        platePointer: getComputedStyle(plate as Element).pointerEvents,
      };
    });
    console.log(
      `[plate] карточка: z плиты ${z.plate}, z листа ${z.card}, ${z.platePointer}`,
    );
    expect(z.plate, "плита под карточкой").toBeLessThan(z.card);

    // Закрытие карточки: 44, в центре кнопка, плита её не перекрывает.
    const close = (await box(page, "[data-v2-card-close]")) as Box;
    expect(close.width, "закрытие, ширина").toBe(44);
    expect(close.height, "закрытие, высота").toBe(44);
    const hit = await page.evaluate(() => {
      const button = document.querySelector("[data-v2-card-close]")!;
      const rect = button.getBoundingClientRect();
      const center = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      const card = document.querySelector("#building-sheet")!.getBoundingClientRect();
      const inside = document.elementFromPoint(card.x + card.width / 2, card.y + card.height / 2);
      return {
        center: center?.tagName ?? "нет",
        isButton: center === button || button.contains(center),
        insideTag: inside?.tagName ?? "нет",
        insideCard: button.closest("#building-sheet")?.contains(inside) ?? false,
      };
    });
    console.log(
      `[plate] карточка: клик в закрытие → ${hit.center} (${hit.isButton}), ` +
        `центр листа → ${hit.insideTag} (${hit.insideCard})`,
    );
    expect(hit.isButton, "закрытие ловит клик").toBe(true);
    expect(hit.insideCard, "центр карточки — её содержимое").toBe(true);

    // Ни одна полоса не нарисована поверх карточки: все элементы плиты ниже.
    const plateAboveCard = await page.evaluate(() => {
      const card = document.querySelector("#building-sheet")!;
      const rect = card.getBoundingClientRect();
      const points = [
        [rect.x + rect.width / 2, rect.y + rect.height / 2],
        [rect.x + 24, rect.y + 24],
        [rect.x + rect.width - 24, rect.y + 24],
        [rect.x + 24, rect.y + rect.height - 24],
      ];
      return points.map(([x, y]) => {
        const element = document.elementFromPoint(x, y);
        return {
          x: Math.round(x),
          y: Math.round(y),
          plate: Boolean(element?.closest("[data-v2-plate-layer]")),
          card: Boolean(element?.closest("#building-sheet")),
        };
      });
    });
    for (const point of plateAboveCard) {
      expect(point.plate, `плита в точке ${point.x},${point.y}`).toBe(false);
      expect(point.card, `карточка в точке ${point.x},${point.y}`).toBe(true);
    }
  });

  test.describe("кадры 390×844 DPR2", () => {
    test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

    test("10. кадры v2-plate-off/edge/plate и plate+sheet=full", async ({ page }) => {
      test.setTimeout(300_000);
      mkdirSync(SHOTS_DIR, { recursive: true });

      await page.goto("v2/app/?plate=off&t=19:00");
      await waitForMap(page);
      await page.waitForTimeout(1500);
      await page.screenshot({ path: join(SHOTS_DIR, "v2-plate-off.png") });

      await page.goto("v2/app/?plate=edge&t=19:00");
      await expect(page.locator('[data-v2-plate-layer="edge"]')).toBeVisible();
      await waitForMap(page);
      await page.waitForTimeout(1500);
      await page.screenshot({ path: join(SHOTS_DIR, "v2-plate-edge.png") });

      await page.goto("v2/app/?plate=plate&t=19:00");
      await expect(page.locator('[data-v2-plate-layer="plate"]')).toBeVisible();
      await waitForMap(page);
      await page.waitForTimeout(1500);
      await page.screenshot({ path: join(SHOTS_DIR, "v2-plate-plate.png") });

      // Плита + лист: бумага снаружи, плита внутри, линейки на бумаге.
      await page.goto("v2/app/?plate=plate&sheet=full&t=19:00");
      await expect(page.locator('[data-v2-plate-layer="plate"]')).toBeVisible();
      await expect(page.locator('[data-v2-sheet-layer="full"]')).toBeVisible();
      await waitForMap(page);
      await page.waitForTimeout(1800);
      await page.screenshot({ path: join(SHOTS_DIR, "v2-plate-plate-sheet.png") });

      for (const file of [
        "v2-plate-off.png",
        "v2-plate-edge.png",
        "v2-plate-plate.png",
        "v2-plate-plate-sheet.png",
      ]) {
        const path = join(SHOTS_DIR, file);
        expect(statSync(path).size, `${file} не пустой`).toBeGreaterThan(20_000);
        const size = pngSize(path);
        console.log(`[plate] кадр ${file}: ${size.width}×${size.height} px`);
        expect(size.width, `${file}, ширина`).toBe(780);
        expect(size.height, `${file}, высота`).toBe(1688);
      }
    });
  });

  test.describe("кадр 1440×900", () => {
    test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

    test("11. кадр v2-plate-plate-desktop", async ({ page }) => {
      test.setTimeout(300_000);
      mkdirSync(SHOTS_DIR, { recursive: true });

      await page.goto("v2/app/?plate=plate&t=19:00");
      await expect(page.locator('[data-v2-plate-layer="plate"]')).toBeVisible();
      await waitForMap(page);
      await page.waitForTimeout(2200);
      await page.screenshot({ path: join(SHOTS_DIR, "v2-plate-plate-desktop.png") });

      // Плита на десктопе: полосы те же 12 px, поиск в рельсе отодвинут.
      const stage = (await box(page, ".v2app-stage")) as Box;
      const top = (await box(page, '[data-v2-plate-edge="top"]')) as Box;
      const toggle = (await box(page, "[data-v2-search-toggle]")) as Box;
      const plateRectsAll = await plateRects(page);
      const overlap = plateRectsAll.reduce(
        (sum, rect) => sum + overlapArea(toggle, rect),
        0,
      );
      console.log(
        `[plate] десктоп: сцена ${stage.width}×${stage.height}, верх ${top.height} px, ` +
          `поиск на ${(toggle.x - stage.x).toFixed(1)}/${(toggle.y - stage.y).toFixed(1)} px, ` +
          `пересечение ${overlap.toFixed(1)} px²`,
      );
      expect(Math.abs(top.height - BAND_PX), "верх, толщина (1440)").toBeLessThanOrEqual(0.5);
      expect(toggle.x - stage.x, "поиск отодвинут на 24").toBeCloseTo(24, 0);
      expect(overlap, "поиск поверх плиты (1440)").toBe(0);

      const path = join(SHOTS_DIR, "v2-plate-plate-desktop.png");
      expect(statSync(path).size, "кадр не пустой").toBeGreaterThan(20_000);
      const size = pngSize(path);
      console.log(`[plate] кадр v2-plate-plate-desktop.png: ${size.width}×${size.height} px`);
      expect(size.width, "кадр, ширина").toBe(1440);
      expect(size.height, "кадр, высота").toBe(900);
    });
  });
});
