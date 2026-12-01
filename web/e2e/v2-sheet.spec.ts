import { test, expect, type Page } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

// ── Приёмка P3.4 «Пульс Москвы» · бумажный лист/рамка/кроп-марки/линейки ────
//
// Варианты кадра живут за URL-флагом `?sheet=off|marks|full` и сделаны ТОЛЬКО
// в DOM: ни одного нового GL-слоя и ни одного нового тайла. По умолчанию
// (`off`, в том числе без параметра) слоя нет в DOM — 0 элементов, продукт
// прежний. Всё числом:
//
//   1. `off` — слоя нет (0), канвас занимает сцену целиком;
//   2. `marks` — ровно 4 кроп-марки, плечо 20±1 px, толщина 1 px, отступ 12 px,
//      больше ничего; канвас не сдвинут;
//   3. `full` — поле 12 px, рамка 1 px #2E2E30, линейки (штрих 1 px через 48 px,
//      подписи 12 px каждые 3 штриха), метки A/B, плашка масштаба;
//   4. карта ресайзится: canvas height = 844 − полосы − поля (допуск 2 px),
//      док и таймлайн не сдвинуты, прокрутки нет; на 1440×900 поля те же;
//   5. клик в центр карты попадает в canvas (`elementFromPoint`), у линий и
//      плашек `pointer-events: none`;
//   6. в v1 `?sheet=marks` не рисует ничего;
//   7. норма кадра: кислота ≤5 %, контраст текста на бумаге ≥4,5:1, кегль ≥12,
//      свой JS маршрута ≤250 КБ gzip;
//   8. кадры: off/marks/full 390×844 (DPR 2), full на 1440×900 и с карточкой.
//
// Имена файлов и числа — ровно из задания блока P3.4.

const WEB_ROOT = process.cwd();
const SHOTS_DIR = join(WEB_ROOT, "shots");
const BUILDING_ID = 84742766; // тот же дом, что в v2-app / v2-ink / S8.

// Токены брифа — независимая копия: проверяем страницу, а не себя.
const TOKENS = {
  bg: "#0B0B0C",
  panel: "#121214",
  line: "#2E2E30",
  paper: "#F2F1EC",
  ink: "#0B0B0C",
  acid: "#C9E52E",
  sheetPaper: "#F2F1EC",
  sheetFrame: "#2E2E30",
  cropInk: "#0B0B0C",
} as const;

const FIELD_PX = 12; // поле листа в `full`
const CROP_ARM_PX = 20; // плечо кроп-марки
const TICK_STEP_PX = 48; // шаг штриха линейки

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

/** Прямоугольники ключевых блоков сцены — одна геометрия на все проверки. */
async function geometry(page: Page) {
  return page.evaluate(() => {
    const box = (selector: string) => {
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
      stage: box(".v2app-stage"),
      canvas: box(".v2app-canvas"),
      glCanvas: box(".maplibregl-canvas"),
      hazard: box("[data-v2-hazard]"),
      bar: box("[data-v2-bar]"),
      dock: box("[data-v2-dock]"),
      timeline: box("[data-v2-timeline]"),
    };
  });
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

/** Пиксель кадра в CSS-координатах страницы — цветом `#RRGGBB`. */
async function pixelAt(
  page: Page,
  png: Buffer,
  x: number,
  y: number,
): Promise<string> {
  return page.evaluate(
    async (payload: { b64: string; x: number; y: number }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${payload.b64}`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("canvas 2d недоступен");
      ctx.drawImage(img, 0, 0);
      const ratio = canvas.width / window.innerWidth;
      const data = ctx.getImageData(
        Math.round(payload.x * ratio),
        Math.round(payload.y * ratio),
        1,
        1,
      ).data;
      return `#${[data[0], data[1], data[2]]
        .map((value) => value.toString(16).padStart(2, "0"))
        .join("")}`.toUpperCase();
    },
    { b64: png.toString("base64"), x, y },
  );
}

/** Высоты полос хрома: по ним считается ожидаемая высота карты. */
async function chromeBands(page: Page): Promise<number> {
  return page.evaluate(() => {
    const height = (selector: string): number => {
      const element = document.querySelector(selector);
      return element ? element.getBoundingClientRect().height : 0;
    };
    return (
      height("[data-v2-hazard]") +
      height("[data-v2-bar]") +
      height("[data-v2-timeline]") +
      height("[data-v2-dock]")
    );
  });
}

test.describe("v2 · бумажный лист (?sheet=off|marks|full)", () => {
  test("1. ?sheet=off: слоя нет в DOM (0 элементов), карта во всю сцену", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));

    // Явный `off` и полное отсутствие параметра — одно и то же.
    for (const url of ["v2/app/", "v2/app/?sheet=off"]) {
      await page.goto(url);
      await waitForMap(page);
      await expect(page.locator(".v2app-stage")).toHaveAttribute(
        "data-sheet-mode",
        "off",
      );
      await expect(page.locator("[data-v2-sheet-layer]")).toHaveCount(0);
      await expect(page.locator("[data-v2-sheet-layer], .v2app-paper")).toHaveCount(0);
      await expect(page.locator("[data-v2-crop]")).toHaveCount(0);
      await expect(page.locator("[data-v2-sheet-tick]")).toHaveCount(0);
      await expect(page.locator("[data-v2-sheet-frame]")).toHaveCount(0);

      const geometryNow = await geometry(page);
      const stage = geometryNow.stage as Box;
      const canvas = geometryNow.canvas as Box;
      console.log(
        `[sheet] ${url}: сцена ${stage.width}×${stage.height}, ` +
          `канвас ${canvas.width}×${canvas.height}`,
      );
      // Слой не отнимает у карты ни пикселя.
      expect(Math.abs(canvas.width - stage.width), "канвас, ширина").toBeLessThanOrEqual(1);
      expect(Math.abs(canvas.height - stage.height), "канвас, высота").toBeLessThanOrEqual(1);
    }
    expect(errors, "ошибки страницы").toEqual([]);
  });

  test("2. ?sheet=marks: 4 кроп-марки, плечо 20±1, толщина 1 px, отступ 12, ничего лишнего", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("v2/app/?sheet=marks");
    await expect(page.locator('[data-v2-sheet-layer="marks"]')).toBeVisible();
    await waitForMap(page);

    await expect(page.locator("[data-v2-crop]")).toHaveCount(4);
    const corners = await page
      .locator("[data-v2-crop]")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-v2-crop")));
    expect(corners.sort(), "углы кроп-марок").toEqual(["bl", "br", "tl", "tr"]);

    const arms = await page.evaluate(() =>
      Array.from(document.querySelectorAll("[data-v2-crop-arm]")).map((node) => {
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return {
          kind: node.getAttribute("data-v2-crop-arm"),
          width: rect.width,
          height: rect.height,
          color: style.backgroundColor,
          pointerEvents: style.pointerEvents,
        };
      }),
    );
    console.log(
      `[sheet] marks: марок 4, плеч ${arms.length}, ` +
        `пример ${arms.map((a) => `${a.kind} ${a.width}×${a.height}`).join(", ")}`,
    );
    expect(arms.length, "плечи кроп-марок").toBe(8);
    for (const arm of arms) {
      if (arm.kind === "h") {
        expect(Math.abs(arm.width - CROP_ARM_PX), "плечо (длина)").toBeLessThanOrEqual(1);
        expect(Math.abs(arm.height - 1), "плечо (толщина)").toBeLessThanOrEqual(0.5);
      } else {
        expect(Math.abs(arm.height - CROP_ARM_PX), "плечо (длина)").toBeLessThanOrEqual(1);
        expect(Math.abs(arm.width - 1), "плечо (толщина)").toBeLessThanOrEqual(0.5);
      }
      expect(rgbToHex(arm.color), "цвет кроп-марки").toBe(TOKENS.cropInk);
      expect(arm.pointerEvents, "плечо не перехватывает указатель").toBe("none");
    }

    // Внутренний отступ 12 px от кромки области карты — по верхней левой марке.
    const inset = await page.evaluate(() => {
      const stage = document.querySelector(".v2app-stage")!.getBoundingClientRect();
      const mark = document.querySelector('[data-v2-crop="tl"]')!.getBoundingClientRect();
      return { dx: mark.x - stage.x, dy: mark.y - stage.y };
    });
    console.log(`[sheet] marks: отступ марки ${inset.dx}/${inset.dy} px`);
    expect(Math.abs(inset.dx - FIELD_PX), "отступ марки по X").toBeLessThanOrEqual(1);
    expect(Math.abs(inset.dy - FIELD_PX), "отступ марки по Y").toBeLessThanOrEqual(1);

    // Ничего кроме марок: ни листа, ни линеек, ни плашек.
    await expect(page.locator("[data-v2-sheet-frame]")).toHaveCount(0);
    await expect(page.locator("[data-v2-sheet-ruler]")).toHaveCount(0);
    await expect(page.locator("[data-v2-sheet-tick]")).toHaveCount(0);
    await expect(page.locator("[data-v2-sheet-tag]")).toHaveCount(0);
    await expect(page.locator("[data-v2-sheet-scale]")).toHaveCount(0);

    // Карта не сдвинута: канвас по-прежнему во всю сцену.
    const geometryNow = await geometry(page);
    const stage = geometryNow.stage as Box;
    const canvas = geometryNow.canvas as Box;
    expect(Math.abs(canvas.width - stage.width), "канвас, ширина").toBeLessThanOrEqual(1);
    expect(Math.abs(canvas.height - stage.height), "канвас, высота").toBeLessThanOrEqual(1);
  });

  test("3. ?sheet=full: поле 12, рамка 1, линейки, метки A/B и плашка масштаба", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("v2/app/?sheet=full&t=19:00");
    await expect(page.locator('[data-v2-sheet-layer="full"]')).toBeVisible();
    await waitForMap(page);

    // Поле 12 px: канвас сдвинут от кромки сцены ровно на поле.
    const geometryNow = await geometry(page);
    const stage = geometryNow.stage as Box;
    const canvas = geometryNow.canvas as Box;
    console.log(
      `[sheet] full: сцена ${stage.width}×${stage.height}, ` +
        `канвас ${canvas.width}×${canvas.height}, ` +
        `поле ${canvas.x - stage.x}/${canvas.y - stage.y} px`,
    );
    expect(Math.abs(canvas.x - stage.x - FIELD_PX), "поле слева").toBeLessThanOrEqual(1);
    expect(Math.abs(canvas.y - stage.y - FIELD_PX), "поле сверху").toBeLessThanOrEqual(1);
    expect(Math.abs(stage.width - FIELD_PX * 2 - canvas.width), "поле справа").toBeLessThanOrEqual(1);
    expect(Math.abs(stage.height - FIELD_PX * 2 - canvas.height), "поле снизу").toBeLessThanOrEqual(1);

    // Поле — именно бумага #F2F1EC, а не просвет фона: и по стилю сцены,
    // и по НАСТОЯЩИМ пикселям кадра в верхней и левой полосе поля.
    await expect(page.locator(".v2app-stage")).toHaveCSS(
      "background-color",
      "rgb(242, 241, 236)",
    );
    const png = await page.screenshot();
    const bandTop = await pixelAt(page, png, 100, stage.y + 5);
    const bandLeft = await pixelAt(page, png, 5, stage.y + 100);
    console.log(`[sheet] поле: пиксели ${bandTop} (верх), ${bandLeft} (слева)`);
    for (const [name, value] of [
      ["верх", bandTop],
      ["слева", bandLeft],
    ] as const) {
      expect(rgbToHex(value), `поле ${name} — бумага`).toBe(TOKENS.sheetPaper);
    }

    // Рамка 1 px #2E2E30 по кромке поля.
    const frame = page.locator("[data-v2-sheet-frame]");
    await expect(frame).toHaveCount(1);
    await expect(frame).toHaveCSS("border-top-width", "1px");
    await expect(frame).toHaveCSS("border-top-color", "rgb(46, 46, 48)");
    const frameBox = await frame.boundingBox();
    expect(Math.abs((frameBox?.x ?? 0) - stage.x - FIELD_PX), "рамка, отступ").toBeLessThanOrEqual(1);

    // Линейки: ≥10 штрихов, шаг 48 px, подписи каждые 3 штриха кеглем 12 px.
    const ticks = page.locator("[data-v2-sheet-tick]");
    const tickCount = await ticks.count();
    const topTicks = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-v2-sheet-tick="top"]')).map(
        (node) => node.getBoundingClientRect().x,
      ),
    );
    const topLabels = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-v2-sheet-tick-label="top"]')).map(
        (node) => ({
          text: (node.textContent ?? "").trim(),
          x: node.getBoundingClientRect().x,
        }),
      ),
    );
    const verticalLabels = await page.evaluate(
      () => document.querySelectorAll('[data-v2-sheet-tick-label="left"]').length,
    );
    console.log(
      `[sheet] full: штрихов ${tickCount} (сверху ${topTicks.length}, ` +
        `слева ${await page.locator('[data-v2-sheet-tick="left"]').count()}), ` +
        `подписей сверху ${topLabels.length}, слева ${verticalLabels}`,
    );
    expect(tickCount, "штрихов линейки").toBeGreaterThanOrEqual(10);
    expect(topTicks.length, "штрихов по верхней кромке").toBeGreaterThanOrEqual(3);
    // Шаг штрихов — 48 px (проверяем соседние пары верхней линейки).
    for (let index = 1; index < Math.min(4, topTicks.length); index += 1) {
      const step = topTicks[index] - topTicks[index - 1];
      expect(Math.abs(step - TICK_STEP_PX), `шаг штриха №${index}`).toBeLessThanOrEqual(1);
    }
    // Подписи — на каждый третий штрих, кегль 12 px.
    expect(topLabels.length, "подписей по верхней кромке").toBeGreaterThanOrEqual(2);
    expect(verticalLabels, "подписей по левой кромке").toBeGreaterThanOrEqual(2);
    expect(topLabels.length, "подписи стоят не на каждом штрихе").toBeLessThan(topTicks.length);
    const labelFont = await page.evaluate(() =>
      Array.from(document.querySelectorAll("[data-v2-sheet-tick-label]")).map(
        (node) => Number.parseFloat(getComputedStyle(node).fontSize),
      ),
    );
    for (const size of labelFont) {
      expect(size, "кегль подписи линейки").toBeGreaterThanOrEqual(12);
    }
    for (const entry of topLabels) {
      expect(entry.text, "подпись линейки — число").toMatch(/^\d{3}$/);
    }

    // Метки «A»/«B» на бумажных плашках в двух углах.
    const tags = page.locator("[data-v2-sheet-tag]");
    await expect(tags).toHaveCount(2);
    const tagText = (await tags.allTextContents()).map((text) => text.trim()).sort();
    console.log(`[sheet] full: метки ${tagText.join("/")}`);
    expect(tagText, "метки листа").toEqual(["A", "B"]);
    await expect(tags.first()).toHaveCSS("font-size", "12px");
    await expect(tags.first()).toHaveCSS("background-color", "rgb(242, 241, 236)");
    await expect(tags.first()).toHaveCSS("color", "rgb(11, 11, 12)");

    // Плашка масштаба: моно 12 px, бумага/чернила, внизу слева.
    const scale = page.locator("[data-v2-sheet-scale]");
    await expect(scale).toHaveCount(1);
    await expect(scale).toHaveText("1:12 500 · Z 14,4");
    await expect(scale).toHaveCSS("font-size", "12px");
    await expect(scale).toHaveCSS("background-color", "rgb(242, 241, 236)");
    await expect(scale).toHaveCSS("color", "rgb(11, 11, 12)");
    const scaleBox = await scale.boundingBox();
    expect(scaleBox?.x, "плашка у левой кромки").toBeLessThan(stage.width / 2);
    expect(
      (scaleBox?.y ?? 0) + (scaleBox?.height ?? 0),
      "плашка над доком",
    ).toBeLessThanOrEqual(stage.y + stage.height);
    console.log(
      `[sheet] full: плашка ${Math.round(scaleBox?.width ?? 0)}×` +
        `${Math.round(scaleBox?.height ?? 0)} на (${Math.round(scaleBox?.x ?? 0)}, ` +
        `${Math.round(scaleBox?.y ?? 0)})`,
    );
  });

  test("4. карта ресайзится под поля; док и таймлайн не сдвинуты; прокрутки нет (390 и 1440)", async ({
    page,
  }) => {
    test.setTimeout(300_000);

    // 390×844: canvas = 844 − полосы − поля.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("v2/app/?sheet=full&t=19:00");
    await expect(page.locator('[data-v2-sheet-layer="full"]')).toBeVisible();
    await waitForMap(page);
    await expect
      .poll(async () => (await geometry(page)).canvas?.height ?? 0, { timeout: 30_000 })
      .toBeGreaterThan(0);

    // Блок 3: карта — весь экран, острова плавают поверх, полос хрома в
    // сцене нет. Вычитаем только поля листа.
    const bands = await chromeBands(page);
    const phone = await geometry(page);
    const expectedHeight = 844 - FIELD_PX * 2;
    console.log(
      `[sheet] 390×844: полосы ${bands} px, поле ${FIELD_PX * 2} px, ` +
        `ожидание ${expectedHeight} px, факт ${phone.canvas?.height.toFixed(1)} px ` +
        `(канвас ${phone.canvas?.width.toFixed(1)}×${phone.canvas?.height.toFixed(1)})`,
    );
    expect(Math.abs((phone.canvas?.height ?? 0) - expectedHeight), "канвас, высота").toBeLessThanOrEqual(2);
    expect(phone.canvas?.height ?? 0, "карта не ниже 560 px").toBeGreaterThanOrEqual(560);
    expect(phone.canvas?.width ?? 0, "карта на всю ширину минус поля").toBeCloseTo(390 - FIELD_PX * 2, 1);
    // GL-канвас MapLibre того же размера — ресайз дошёл до движка, а не только до div.
    expect(Math.abs((phone.glCanvas?.height ?? 0) - (phone.canvas?.height ?? 0)), "GL-канвас, высота").toBeLessThanOrEqual(1);
    expect(Math.abs((phone.glCanvas?.width ?? 0) - (phone.canvas?.width ?? 0)), "GL-канвас, ширина").toBeLessThanOrEqual(1);

    // Футер-остров (Блок 3): 118 px у нижнего края (bottom 16 px) — рамка 1 +
    // тики 8 + таймлайн 64 + строка 44 + рамка 1. Таймлайн — после рамки и тиков.
    // Не сдвинут листом: лист меняет только поля карты.
    console.log(
      `[sheet] 390×844: футер ${phone.dock?.height} px в y=${Math.round(phone.dock?.y ?? 0)}, ` +
        `таймлайн ${phone.timeline?.height} px в y=${Math.round(phone.timeline?.y ?? 0)}`,
    );
    expect(phone.dock?.height, "футер, высота").toBe(118);
    expect(phone.dock?.y, "футер, позиция").toBe(710);
    expect(phone.timeline?.height, "таймлайн, высота").toBe(64);
    expect(phone.timeline?.y, "таймлайн, позиция").toBe(719);

    // Без прокрутки и без обрезки: канвас целиком внутри сцены.
    const scroll = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      bodyHeight: document.body.scrollHeight,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    console.log(
      `[sheet] 390×844: документ ${scroll.scrollHeight}/${scroll.scrollWidth} px`,
    );
    expect(scroll.scrollHeight, "высота документа").toBeLessThanOrEqual(844);
    expect(scroll.bodyHeight, "высота body").toBeLessThanOrEqual(844);
    expect(scroll.scrollWidth, "ширина документа").toBeLessThanOrEqual(390);
    expect((phone.canvas?.x ?? 0) + (phone.canvas?.width ?? 0), "канвас справа").toBeLessThanOrEqual(390);

    // 1440×900: поля те же 12 px, карта 1416×708.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("v2/app/?sheet=full&t=19:00");
    await expect(page.locator('[data-v2-sheet-layer="full"]')).toBeVisible();
    await waitForMap(page);
    const desktop = await geometry(page);
    const desktopBands = await chromeBands(page);
    console.log(
      `[sheet] 1440×900: полосы ${desktopBands}, канвас ` +
        `${desktop.canvas?.width.toFixed(1)}×${desktop.canvas?.height.toFixed(1)}, ` +
        `поле ${(desktop.canvas?.x ?? 0) - (desktop.stage?.x ?? 0)}/` +
        `${(desktop.canvas?.y ?? 0) - (desktop.stage?.y ?? 0)} px`,
    );
    expect(Math.abs((desktop.canvas?.x ?? 0) - (desktop.stage?.x ?? 0) - FIELD_PX), "поле слева (1440)").toBeLessThanOrEqual(1);
    expect(Math.abs((desktop.canvas?.y ?? 0) - (desktop.stage?.y ?? 0) - FIELD_PX), "поле сверху (1440)").toBeLessThanOrEqual(1);
    expect(Math.abs((desktop.canvas?.height ?? 0) - (900 - FIELD_PX * 2)), "канвас, высота (1440)").toBeLessThanOrEqual(2);
    const desktopScroll = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    expect(desktopScroll.scrollHeight, "высота документа (1440)").toBeLessThanOrEqual(900);
    expect(desktopScroll.scrollWidth, "ширина документа (1440)").toBeLessThanOrEqual(1440);
  });

  test("5. клик в центр карты попадает в canvas карты; линии и плашки прозрачны для указателя", async ({
    page,
  }) => {
    test.setTimeout(240_000);

    for (const mode of ["marks", "full"] as const) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`v2/app/?sheet=${mode}&t=19:00`);
      await expect(page.locator(`[data-v2-sheet-layer="${mode}"]`)).toBeVisible();
      await waitForMap(page);

      // `pointer-events: none` у всего, что рисует слой (набор зависит от режима).
      const pointer = await page.evaluate(() => {
        const selectors = [
          "[data-v2-sheet-layer]",
          "[data-v2-crop]",
          "[data-v2-crop-arm]",
          "[data-v2-sheet-frame]",
          "[data-v2-sheet-ruler]",
          "[data-v2-sheet-tick]",
          "[data-v2-sheet-tick-label]",
          "[data-v2-sheet-tag]",
          "[data-v2-sheet-scale]",
        ];
        const result: { selector: string; value: string }[] = [];
        for (const selector of selectors) {
          const element = document.querySelector(selector);
          if (!element) continue;
          result.push({ selector, value: getComputedStyle(element).pointerEvents });
        }
        return result;
      });
      const expectedFound = mode === "full" ? 9 : 3;
      console.log(
        `[sheet] ${mode}: pointer-events проверено у ${pointer.length} элементов`,
      );
      expect(pointer.length, "элементов слоя для проверки").toBe(expectedFound);
      for (const { selector, value } of pointer) {
        expect(value, `pointer-events «${selector}»`).toBe("none");
      }

      // Центр карты отдаёт canvas карты, а не слой листа.
      const hit = await page.evaluate(() => {
        const stage = document.querySelector(".v2app-stage")!.getBoundingClientRect();
        const points = [
          [stage.x + stage.width / 2, stage.y + stage.height / 2],
          [stage.x + stage.width * 0.25, stage.y + stage.height * 0.6],
          [stage.x + stage.width * 0.75, stage.y + stage.height * 0.4],
        ];
        return points.map(([x, y]) => {
          const element = document.elementFromPoint(x, y);
          return {
            x: Math.round(x),
            y: Math.round(y),
            tag: element?.tagName ?? "нет",
            className: element instanceof HTMLElement ? element.className : "",
          };
        });
      });
      console.log(
        `[sheet] ${mode}: elementFromPoint ${hit
          .map((point) => `${point.x},${point.y}→${point.tag}.${point.className}`)
          .join("; ")}`,
      );
      for (const point of hit) {
        expect(point.tag, `в точке ${point.x},${point.y} — canvas`).toBe("CANVAS");
        expect(point.className, "canvas карты").toContain("maplibregl-canvas");
      }

      // Реальный клик по карте: карточка не открывается, ошибок нет.
      const errors: string[] = [];
      page.once("pageerror", (error) => errors.push(String(error)));
      const stage = (await geometry(page)).stage as Box;
      await page.mouse.click(stage.x + stage.width / 2, stage.y + stage.height / 2);
      await page.waitForTimeout(400);
      await expect(page.locator("#building-sheet")).toHaveAttribute("data-sheet", "closed");
      expect(errors, "ошибки после клика по карте").toEqual([]);
    }
  });

  test("6. в v1 /?sheet=marks не рисует ничего", async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("./?sheet=marks");
    // Ждём именно v1: карта движка поднялась, а слой листа так и не появился.
    await page.waitForSelector(".maplibregl-canvas", { timeout: 90_000 });
    await page.waitForTimeout(1200);

    const v1 = await page.evaluate(() => ({
      markers: document.querySelectorAll("[data-v2-sheet-layer]").length,
      crops: document.querySelectorAll("[data-v2-crop]").length,
      ticks: document.querySelectorAll("[data-v2-sheet-tick]").length,
      paper: document.querySelectorAll(".v2app-paper").length,
      sheetMode: document.querySelectorAll("[data-sheet-mode]").length,
    }));
    console.log(
      `[sheet] v1 ?sheet=marks: слой ${v1.markers}, марки ${v1.crops}, ` +
        `штрихи ${v1.ticks}, лист ${v1.paper}, data-sheet-mode ${v1.sheetMode}`,
    );
    expect(v1.markers, "слой листа в v1").toBe(0);
    expect(v1.crops, "кроп-марки в v1").toBe(0);
    expect(v1.ticks, "штрихи в v1").toBe(0);
    expect(v1.paper, "лист в v1").toBe(0);
    expect(v1.sheetMode, "атрибут режима листа в v1").toBe(0);
  });

  test("7. норма кадра: контраст на бумаге, кегль ≥12, кислота ≤5 %, JS ≤250 КБ", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("v2/app/?sheet=full&t=19:00");
    await expect(page.locator('[data-v2-sheet-layer="full"]')).toBeVisible();
    await waitForMap(page);

    // Кегль: у всего видимого текста, включая подписи линеек и плашки, ≥12 px.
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
    console.log(`[sheet] минимальный кегль: ${minFont} px`);
    expect(minFont, "минимальный кегль").toBeGreaterThanOrEqual(12);

    // Контраст: токены листа + вычисленный цвет плашки масштаба.
    const computed = await page.evaluate(() => {
      const scale = document.querySelector("[data-v2-sheet-scale]");
      if (!scale) return null;
      const style = getComputedStyle(scale);
      return { color: style.color, background: style.backgroundColor };
    });
    const pairs: [string, string, string][] = [
      ["чернила на бумаге", TOKENS.ink, TOKENS.sheetPaper],
      ["рамка на бумаге", TOKENS.sheetFrame, TOKENS.sheetPaper],
      ["текст плашки на её бумаге", rgbToHex(computed?.color ?? ""), rgbToHex(computed?.background ?? "")],
    ];
    let worst = Number.POSITIVE_INFINITY;
    for (const [name, fg, bg] of pairs) {
      const value = contrast(fg, bg);
      worst = Math.min(worst, value);
      console.log(`[sheet] контраст «${name}»: ${value.toFixed(2)}:1`);
      expect(value, `контраст «${name}»`).toBeGreaterThanOrEqual(4.5);
    }

    // Кислота ≤5 % кадра — по пикселям скриншота (слой её не добавляет).
    const png = await page.screenshot();
    const acid = await colorShare(page, png, TOKENS.acid);
    console.log(
      `[sheet] кислота: ${acid.toFixed(2)} %, худший контраст ${worst.toFixed(2)}:1`,
    );
    expect(acid, "доля кислоты").toBeLessThanOrEqual(5);

    // Свой JS маршрута — по собранному dist (как v2-app и v2-ink).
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
    const routeBytes = routeOnly.reduce((sum, src) => sum + sizeOf(src), 0);
    console.log(
      `[sheet] JS маршрута: ${(routeBytes / 1024).toFixed(1)} КБ gzip ` +
        `(${routeOnly.length} файлов)`,
    );
    expect(routeOnly.length, "свои чанки маршрута").toBeGreaterThan(0);
    expect(routeBytes, "свой JS ≤ 250 КБ gzip").toBeLessThanOrEqual(250 * 1024);
  });

  test.describe("кадры", () => {
    test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

    test("8. кадры v2-sheet-off/marks/full, full-desktop и full-card", async ({
      page,
    }) => {
      test.setTimeout(300_000);
      mkdirSync(SHOTS_DIR, { recursive: true });

      // off: продукт прежний.
      await page.goto("v2/app/?sheet=off&t=19:00");
      await waitForMap(page);
      await page.waitForTimeout(1500);
      await page.screenshot({ path: join(SHOTS_DIR, "v2-sheet-off.png") });

      // marks: только 4 кроп-марки по углам области карты.
      await page.goto("v2/app/?sheet=marks&t=19:00");
      await expect(page.locator('[data-v2-sheet-layer="marks"]')).toBeVisible();
      await waitForMap(page);
      await page.waitForTimeout(1500);
      await page.screenshot({ path: join(SHOTS_DIR, "v2-sheet-marks.png") });

      // full: поле, рамка, линейки, A/B, плашка масштаба.
      await page.goto("v2/app/?sheet=full&t=19:00");
      await expect(page.locator('[data-v2-sheet-layer="full"]')).toBeVisible();
      await waitForMap(page);
      await page.waitForTimeout(1800);
      await page.screenshot({ path: join(SHOTS_DIR, "v2-sheet-full.png") });

      // full с открытой карточкой: лист под листом 55 %.
      await page.goto(`v2/app/?sheet=full&t=19:00&building=${BUILDING_ID}`);
      await expect(page.locator("#building-sheet")).toHaveAttribute("data-sheet", "open", {
        timeout: 90_000,
      });
      await page.waitForTimeout(2200);
      await page.screenshot({ path: join(SHOTS_DIR, "v2-sheet-full-card.png") });

      // Десктоп 1440×900: поле то же (12 px), канвас 1416×708.
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("v2/app/?sheet=full&t=19:00");
      await expect(page.locator('[data-v2-sheet-layer="full"]')).toBeVisible();
      await waitForMap(page);
      await page.waitForTimeout(2200);
      await page.screenshot({ path: join(SHOTS_DIR, "v2-sheet-full-desktop.png") });

      for (const file of [
        "v2-sheet-off.png",
        "v2-sheet-marks.png",
        "v2-sheet-full.png",
        "v2-sheet-full-desktop.png",
        "v2-sheet-full-card.png",
      ]) {
        const path = join(SHOTS_DIR, file);
        expect(statSync(path).size, `${file} не пустой`).toBeGreaterThan(20_000);
      }
    });
  });
});
