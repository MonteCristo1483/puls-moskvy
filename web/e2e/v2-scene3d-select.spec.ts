import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  SCENE_URL,
  hasMapLibre,
  waitForScene,
  waitForSettled,
  type Scene3dSelectWin,
} from "./scene3d-common";

// Приёмка блока «перелёт и подсветка выбранного дома» в 3D (`?scene=3d`).
//
// Проверяем числом и DOM:
//   1. поиск «матросская» → подсказка → клик: камера реально переехала
//      (|Δcx|+|Δcz| > 100 м), selection().id = id подсказки, карточка открыта;
//   2. подсветка видна числом: кислотных пикселей кадра > 200 при выбранном
//      доме и 0 после закрытия карточки (кадр не «подтекает»);
//   3. дефолт `?scene=3d` без выбора: кислотных пикселей 0;
//   4. `?sel=fill` даёт больше кислоты, чем `?sel=outline`, `?sel=marker` —
//      выноску с адресом в DOM (варианты действительно разные);
//   5. перелёт: от клика до стабилизации камеры 300–1200 мс (не телепорт);
//   6. кадры владельцу 390×844 DPR2 без HUD в `web/shots/p36i/` + галерея.
//
// Кислота — токен CANON #C9E52E (201, 229, 46): R>190, G>220, B<110. Пиксели считаем тем
// же способом, что существующие спеки: скриншот → base64 → Image + canvas 2d.
// Клип — средняя полоса кадра: выше она (карточка) и ниже поиск не попадают.
// Существующие спеки не меняются; общие типы/ожидания — в scene3d-common.ts.

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

const SHOTS_DIR = join(process.cwd(), "shots", "p36i");
/** Матросская Тишина, 16А — дом из компактного индекса (как в links-спеке). */
const DEEP_LINK_ID = 197778744;
/** Порог кислоты: токен CANON #C9E52E (201, 229, 46). */
const ACID = { r: 190, g: 220, b: 110 };
const SEARCH_QUERY = "матросская";

type Box = { x: number; y: number; width: number; height: number };

/** Рамка канваса сцены в CSS px страницы. */
async function canvasBox(page: Page): Promise<Box> {
  const box = await page.locator("[data-v3d-canvas]").boundingBox();
  expect(box, "канвас сцены не найден").not.toBeNull();
  return box as Box;
}

/**
 * Клип счёта кислоты: центральная полоса. Дом после переезда поднят над
 * карточкой (lift 30 % высоты), поэтому он здесь; поиск сверху, карточка
 * снизу — вне клипа, их кислотные элементы счёту не мешают.
 */
function selectionClip(box: Box): Box {
  return {
    x: Math.round(box.x + box.width * 0.18),
    y: Math.round(box.y + box.height * 0.08),
    width: Math.round(box.width * 0.64),
    height: Math.round(box.height * 0.22),
  };
}

/** Сколько пикселей клипа — кислота (R>190, G>220, B<110). */
async function countAcid(page: Page, clip: Box): Promise<number> {
  const png = await page.screenshot({ clip });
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
      let count = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > payload.r && data[i + 1] > payload.g && data[i + 2] < payload.b) {
          count += 1;
        }
      }
      return count;
    },
    { b64: png.toString("base64"), ...ACID },
  );
}

const view = (page: Page) =>
  page.evaluate(() => (window as unknown as Scene3dSelectWin).__v2Scene3d!.currentView());

const selection = (page: Page) =>
  page.evaluate(() => (window as unknown as Scene3dSelectWin).__v2Scene3d!.selection());

/** Карточка дома открыта (контракт оболочки v2). */
async function expectCardOpen(page: Page): Promise<void> {
  await expect(page.locator("#building-sheet")).toHaveAttribute("data-sheet", "open", {
    timeout: 20_000,
  });
}

/**
 * Поиск «матросская» → первая подсказка → клик → карточка + стабилизация.
 * Возвращает id и адрес подсказки.
 */
async function selectBySearch(page: Page): Promise<{ id: number; text: string }> {
  await page.locator("[data-v2-search-toggle]").click();
  await page.locator("[data-v2-search-input]").fill(SEARCH_QUERY);
  const suggestions = page.locator(
    '[data-v2-suggestion]:not([data-v2-suggestion="empty"])',
  );
  await expect(suggestions.first(), "подсказки поиска").toBeVisible({ timeout: 60_000 });
  const first = suggestions.first();
  const id = Number(await first.getAttribute("data-v2-suggestion"));
  const text = ((await first.locator(".v2app-search__address").textContent()) ?? "").trim();
  expect(Number.isInteger(id) && id > 0, "id подсказки").toBe(true);
  await first.click();
  await expectCardOpen(page);
  await waitForSettled(page);
  return { id, text };
}

test.describe("v2 · 3D — перелёт и подсветка выбранного дома", () => {
  test("1. поиск → подсказка → камера переехала и selection().id = id подсказки", async ({
    page,
  }) => {
    test.setTimeout(420_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });

    await page.goto(SCENE_URL);
    await waitForScene(page);
    const before = await view(page);

    const { id, text } = await selectBySearch(page);
    const after = await view(page);
    const moved = Math.abs(after.cx - before.cx) + Math.abs(after.cz - before.cz);
    console.log(
      `[scene3d-select] переезд ${moved.toFixed(0)} м: ` +
        `(${before.cx.toFixed(0)}, ${before.cz.toFixed(0)}) → ` +
        `(${after.cx.toFixed(0)}, ${after.cz.toFixed(0)}), H ${after.height.toFixed(0)} м`,
    );
    expect(moved, "камера переехала к дому, м").toBeGreaterThan(100);

    const picked = await selection(page);
    console.log(`[scene3d-select] selection: id ${picked.id}, режим ${picked.mode}`);
    expect(picked.id, "выбран дом из подсказки").toBe(id);
    expect(picked.mode, "подсветка по умолчанию — outline").toBe("outline");

    const address = ((await page.locator("[data-v2-card-address]").textContent()) ?? "").trim();
    expect(address, "адрес карточки = адрес подсказки").toBe(text);
    expect(await hasMapLibre(page), "MapLibre в 3D не создаётся").toBe(false);
    expect(errors, "ошибки в консоли страницы").toEqual([]);
  });

  test("2. подсветка видна числом: > 200 кислотных пикселей, после закрытия карточки 0", async ({
    page,
  }) => {
    test.setTimeout(420_000);
    await page.goto(`${SCENE_URL}&building=${DEEP_LINK_ID}`);
    await waitForScene(page);
    await expectCardOpen(page);
    await waitForSettled(page);

    const box = await canvasBox(page);
    const clip = selectionClip(box);
    const selected = await countAcid(page, clip);
    const picked = await selection(page);
    const address = ((await page.locator("[data-v2-card-address]").textContent()) ?? "").trim();
    console.log(
      `[scene3d-select] выбрано «${address}» (id ${picked.id}): кислотных пикселей ${selected}`,
    );
    expect(picked.id, "выбран дом deep link").toBe(DEEP_LINK_ID);
    expect(selected, "кислота выбранного дома в кадре").toBeGreaterThan(200);

    await page.locator("[data-v2-card-close]").click();
    await expect(page.locator("#building-sheet")).toHaveAttribute("data-sheet", "closed");
    await waitForSettled(page);
    const afterClose = await selection(page);
    const cleared = await countAcid(page, clip);
    console.log(
      `[scene3d-select] после закрытия карточки: selection id ${afterClose.id}, кислотных пикселей ${cleared}`,
    );
    expect(afterClose.id, "выбор сброшен").toBeNull();
    expect(cleared, "подсветка погашена полностью").toBe(0);
  });

  test("3. дефолт ?scene=3d без выбора: кислотных пикселей 0", async ({ page }) => {
    test.setTimeout(420_000);
    await page.goto(SCENE_URL);
    await waitForScene(page);
    await waitForSettled(page);
    const picked = await selection(page);
    expect(picked.id, "ничего не выбрано").toBeNull();
    const box = await canvasBox(page);
    const acid = await countAcid(page, selectionClip(box));
    console.log(`[scene3d-select] дефолтный кадр: кислотных пикселей ${acid}`);
    expect(acid, "подсветка не протекает в дефолтный вид").toBe(0);
  });

  test("4. варианты подсветки: fill > outline по кислоте, marker — выноска в DOM", async ({
    page,
  }) => {
    test.setTimeout(420_000);

    await page.goto(`${SCENE_URL}&building=${DEEP_LINK_ID}&sel=outline`);
    await waitForScene(page);
    await expectCardOpen(page);
    await waitForSettled(page);
    let box = await canvasBox(page);
    const outline = await countAcid(page, selectionClip(box));
    expect((await selection(page)).mode, "режим outline").toBe("outline");
    expect(outline, "контур виден").toBeGreaterThan(0);

    await page.goto(`${SCENE_URL}&building=${DEEP_LINK_ID}&sel=fill`);
    await waitForScene(page);
    await expectCardOpen(page);
    await waitForSettled(page);
    box = await canvasBox(page);
    const fill = await countAcid(page, selectionClip(box));
    expect((await selection(page)).mode, "режим fill").toBe("fill");
    console.log(
      `[scene3d-select] кислота: outline ${outline} px, fill ${fill} px, ` +
        `прибавка ${(fill - outline)} px`,
    );
    expect(fill, "заливка крыши даёт больше кислоты, чем контур").toBeGreaterThan(outline);

    await page.goto(`${SCENE_URL}&building=${DEEP_LINK_ID}&sel=marker`);
    await waitForScene(page);
    await expectCardOpen(page);
    await waitForSettled(page);
    expect((await selection(page)).mode, "режим marker").toBe("marker");
    const marker = page.locator("[data-v3d-sel-label]");
    await expect(marker, "выноска с адресом в DOM").toBeVisible({ timeout: 10_000 });
    const markerText = ((await marker.textContent()) ?? "").trim();
    const hit = await page.evaluate(
      (id) => (window as unknown as Scene3dSelectWin).__v2Scene3d!.building(id),
      DEEP_LINK_ID,
    );
    console.log(`[scene3d-select] выноска marker: «${markerText}»`);
    expect(markerText.length, "текст выноски").toBeGreaterThan(3);
    if (hit?.address) {
      expect(markerText, "выноска = адрес выбранного дома").toBe(hit.address);
    }
  });

  test("5. перелёт: от клика до стабилизации камеры 300–1200 мс", async ({ page }) => {
    test.setTimeout(420_000);
    await page.goto(SCENE_URL);
    await waitForScene(page);
    const before = await view(page);

    // Подсказки готовы — клик делаем ВНУТРИ страницы: Playwright actionability
    // (ожидание стабильности элемента) иначе попадёт в замер и «удлинит» перелёт.
    await page.locator("[data-v2-search-toggle]").click();
    await page.locator("[data-v2-search-input]").fill(SEARCH_QUERY);
    const suggestions = page.locator(
      '[data-v2-suggestion]:not([data-v2-suggestion="empty"])',
    );
    await expect(suggestions.first(), "подсказки поиска").toBeVisible({ timeout: 60_000 });

    const text = (
      (await suggestions.first().locator(".v2app-search__address").textContent()) ?? ""
    ).trim();
    const id = Number(await suggestions.first().getAttribute("data-v2-suggestion"));
    expect(Number.isInteger(id) && id > 0, "id подсказки").toBe(true);

    const flightMs = await page.evaluate(
      (suggestionId) =>
        new Promise<number>((resolve) => {
          const scene = (window as unknown as Scene3dSelectWin).__v2Scene3d!;
          const element = document.querySelector(
            `[data-v2-suggestion="${suggestionId}"]`,
          ) as HTMLElement | null;
          if (!element) {
            resolve(-1);
            return;
          }
          let sawFlight = false;
          const started = performance.now();
          const check = () => {
            const current = scene.currentView();
            if (!current.settled) sawFlight = true;
            if (sawFlight && current.settled) {
              resolve(performance.now() - started);
              return;
            }
            if (performance.now() - started > 15_000) {
              resolve(-1);
              return;
            }
            requestAnimationFrame(check);
          };
          element.click();
          requestAnimationFrame(check);
        }),
      id,
    );

    await expectCardOpen(page);
    await waitForSettled(page);
    const picked = await selection(page);
    const address = ((await page.locator("[data-v2-card-address]").textContent()) ?? "").trim();
    expect(address, "карточка дома из подсказки").toBe(text);
    expect(picked.id, "выбран дом из подсказки").toBe(id);

    const after = await view(page);
    const moved = Math.abs(after.cx - before.cx) + Math.abs(after.cz - before.cz);
    console.log(
      `[scene3d-select] перелёт ${Math.round(flightMs)} мс, камера прошла ${moved.toFixed(0)} м`,
    );
    expect(flightMs, "перелёт не телепорт").toBeGreaterThanOrEqual(300);
    expect(flightMs, "перелёт не слишком долгий").toBeLessThanOrEqual(1200);
    expect(moved, "камера действительно переехала").toBeGreaterThan(100);
  });

  test("6. кадры владельцу 390×844 DPR2 без HUD + галерея p36i", async ({ page }) => {
    test.setTimeout(420_000);
    mkdirSync(SHOTS_DIR, { recursive: true });
    const modes = ["outline", "fill", "marker"] as const;
    const shots: { mode: string; file: string }[] = [];
    for (const mode of modes) {
      await page.goto(`${SCENE_URL}&building=${DEEP_LINK_ID}&sel=${mode}`);
      await waitForScene(page);
      await expectCardOpen(page);
      await waitForSettled(page);
      const file = `sel-${mode}.png`;
      await page.screenshot({ path: join(SHOTS_DIR, file) });
      shots.push({ mode, file });
      const picked = await selection(page);
      expect(picked.mode, `режим ${mode}`).toBe(mode);
      console.log(`[scene3d-select] кадр ${file}: selection id ${picked.id}`);
    }

    const titles: Record<string, string> = {
      outline: "OUTLINE · контур пятна, крыши и вертикалей",
      fill: "FILL · полупрозрачная заливка крыши + контур",
      marker: "MARKER · контур + выноска с адресом",
    };
    const figures = shots
      .map(
        ({ mode, file }) => `    <figure>
      <a href="${file}"><img src="${file}" alt="${mode}" /></a>
      <figcaption><span class="mode">${titles[mode]}</span><br /><span class="note">?sel=${mode} · ${file}</span></figcaption>
    </figure>`,
      )
      .join("\n");
    writeFileSync(
      join(SHOTS_DIR, "gallery.html"),
      `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Пульс Москвы · подсветка выбранного дома (3D)</title>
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
  .mode { color: #d6f24a; font-weight: 700; }
  .note { color: #9a978f; }
</style>
</head>
<body>
  <h1>ПОДСВЕТКА ВЫБРАННОГО ДОМА · ?scene=3d</h1>
  <p class="hint">Кадры 390×844 DPR2, без HUD: дом из поиска/deep link подсвечен, карточка открыта. ?sel= — вариант подсветки.</p>
  <div class="grid">
${figures}
  </div>
</body>
</html>
`,
      "utf8",
    );
    console.log(`[scene3d-select] кадры: ${shots.map((shot) => shot.file).join(", ")} + gallery.html`);
  });
});

