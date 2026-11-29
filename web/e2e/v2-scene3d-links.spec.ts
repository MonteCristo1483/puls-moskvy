import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import {
  SCENE_URL,
  hasMapLibre,
  waitForScene,
  type Scene3dWin,
} from "./scene3d-common";

// Приёмка поиска и deep link в 3D-режиме `/v2/app/?scene=3d`.
//
// Числами и адресами проверяем:
//   · поле поиска получает компактный индекс (data/index.json.gz) и отдаёт
//     подсказки; выбор из подсказки — переезд камеры на координаты дома
//     (|cx − metersAt(lon)| ≤ 30 м) и карточка с адресом ровно из подсказки;
//   · ?building=<id> открывает карточку за ≤ 20 с и остаётся в URL;
//     несуществующий id даёт [data-v2-deeplink-error];
//   · признак жилого — честный прокси по индексу: home для дома из индекса,
//     unknown для остальных, и слова «Нежилое» в DOM нет;
//   · MapLibre не создаётся ни в одном сценарии (window.__map отсутствует).
//
// Существующий v2-scene3d.spec.ts не трогаем: helper — в scene3d-common.ts.

const ORIGIN = { lon: 37.69255, lat: 55.79004 };
const M_PER_DEG_LAT = 110540;
const M_PER_DEG_LON = 111320 * Math.cos((ORIGIN.lat * Math.PI) / 180);

/** Долгота/широта → метры сцены (копия app/v3d/projection.ts:23). */
function metersAt(lon: number, lat: number): [number, number] {
  return [(lon - ORIGIN.lon) * M_PER_DEG_LON, -(lat - ORIGIN.lat) * M_PER_DEG_LAT];
}

type CompactIndex = {
  v: number;
  ids: number[];
  lon: number[];
  lat: number[];
  addr: (string | null)[];
};

let cachedIndex: CompactIndex | null = null;

/** Компактный индекс — тот же файл, что грузит продукт; нужен для ожиданий. */
function compactIndex(): CompactIndex {
  if (cachedIndex) return cachedIndex;
  const raw = gunzipSync(
    readFileSync(join(process.cwd(), "public", "data", "index.json.gz")),
  );
  cachedIndex = JSON.parse(raw.toString("utf8")) as CompactIndex;
  return cachedIndex;
}

/** Дом внутри плиты 5×5 км из индекса: Матросская Тишина, 16А. */
const DEEP_LINK_ID = 197778744;

type HitPoint = { x: number; y: number; id: number; address: string | null; index: number | null };

/**
 * Все дома, которые `pick()` честно находит в средней зоне кадра (сетка, не
 * «на глаз»). По id тест сам решает, кто из них вне компактного индекса.
 */
async function scanHits(page: Page): Promise<HitPoint[]> {
  return page.evaluate(() => {
    const scene = (window as unknown as Scene3dWin).__v2Scene3d;
    const canvas = document.querySelector("[data-v3d-canvas]") as HTMLElement | null;
    if (!scene || !canvas) return [];
    const rect = canvas.getBoundingClientRect();
    const out: { x: number; y: number; id: number; address: string | null; index: number | null }[] = [];
    const seen = new Set<number>();
    // Средняя зона: сверху поиск, снизу карточка, по краям легенда/док.
    for (let gy = 0.3; gy <= 0.62; gy += 0.025) {
      for (let gx = 0.16; gx <= 0.84; gx += 0.025) {
        const x = rect.left + rect.width * gx;
        const y = rect.top + rect.height * gy;
        const hit = scene.pick(x, y);
        if (!hit || seen.has(hit.id)) continue;
        seen.add(hit.id);
        out.push({ x, y, id: hit.id, address: hit.address, index: hit.index });
      }
    }
    return out;
  });
}

test.describe("v2 · 3D-поиск, deep link и признак жилого", () => {
  test("1. поиск «матросская» → подсказка → карточка и камера на доме", async ({
    page,
  }) => {
    test.setTimeout(420_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(SCENE_URL);
    await waitForScene(page);
    expect(await hasMapLibre(page), "MapLibre в 3D не создаётся").toBe(false);

    // Поле поиска: индекс грузится лениво по первому фокусу.
    await page.locator("[data-v2-search-toggle]").click();
    await page.locator("[data-v2-search-input]").fill("матросская");
    const suggestions = page.locator(
      '[data-v2-suggestion]:not([data-v2-suggestion="empty"])',
    );
    await expect(suggestions.first(), "подсказки без индекса").toBeVisible({
      timeout: 60_000,
    });
    const first = suggestions.first();
    const id = Number(await first.getAttribute("data-v2-suggestion"));
    const text = ((await first.locator(".v2app-search__address").textContent()) ?? "").trim();
    expect(Number.isInteger(id) && id > 0, "id подсказки").toBe(true);
    expect(text.length, "адрес подсказки").toBeGreaterThan(3);
    console.log(`[scene3d-links] подсказка: id ${id} «${text}»`);

    await first.click();
    await expect(page.locator("#building-sheet")).toHaveAttribute(
      "data-sheet",
      "open",
      { timeout: 20_000 },
    );
    const address = ((await page.locator("[data-v2-card-address]").textContent()) ?? "").trim();
    expect(address, "адрес карточки = текст подсказки").toBe(text);
    // Ссылка на выбранный дом теперь в самом URL — без перезагрузки.
    expect(page.url(), "?building= в URL после выбора").toContain(`building=${id}`);

    const index = compactIndex();
    const at = index.ids.indexOf(id);
    expect(at, "подсказка из компактного индекса").toBeGreaterThanOrEqual(0);
    const [expectedCx] = metersAt(index.lon[at], index.lat[at]);
    const view = await page.evaluate(() =>
      (window as unknown as Scene3dWin).__v2Scene3d!.currentView(),
    );
    const dx = Math.abs(view.cx - expectedCx);
    console.log(
      `[scene3d-links] камера cx ${view.cx.toFixed(1)} м, дом cx ${expectedCx.toFixed(1)} м, ` +
        `|Δ| ${dx.toFixed(1)} м, H ${view.height.toFixed(0)} м`,
    );
    expect(dx, "камера на координатах дома, м").toBeLessThanOrEqual(30);
    expect(view.height, "высота кадра, м").toBeGreaterThanOrEqual(400);
    expect(view.height, "высота кадра, м").toBeLessThanOrEqual(760);
    expect(await hasMapLibre(page), "MapLibre в 3D не создаётся").toBe(false);
  });

  test("2. deep link ?building=: дом внутри плиты и несуществующий id", async ({
    page,
  }) => {
    test.setTimeout(420_000);
    await page.setViewportSize({ width: 390, height: 844 });

    const started = Date.now();
    await page.goto(`${SCENE_URL}&building=${DEEP_LINK_ID}`);
    const sheet = page.locator("#building-sheet");
    await expect(sheet, "карточка по deep link").toHaveAttribute("data-sheet", "open", {
      timeout: 20_000,
    });
    const elapsedMs = Date.now() - started;
    const address = ((await page.locator("[data-v2-card-address]").textContent()) ?? "").trim();
    console.log(
      `[scene3d-links] deep link ${DEEP_LINK_ID}: карточка за ${elapsedMs} мс, «${address}»`,
    );
    expect(address.length, "адрес в карточке").toBeGreaterThan(3);
    expect(page.url(), "?building= остаётся в URL").toContain(
      `building=${DEEP_LINK_ID}`,
    );
    expect(await hasMapLibre(page), "MapLibre в 3D не создаётся").toBe(false);

    // Несуществующий дом: тот же текст ошибки, что у 2D-движка.
    await page.goto(`${SCENE_URL}&building=999`);
    const error = page.locator("[data-v2-deeplink-error]");
    await expect(error, "ошибка deep link").toBeVisible({ timeout: 90_000 });
    const errorText = ((await error.textContent()) ?? "").trim();
    console.log(`[scene3d-links] ?building=999 → «${errorText}»`);
    expect(errorText).toContain("Дом не найден");
    await expect(sheet, "карточка для несуществующего дома").toHaveAttribute(
      "data-sheet",
      "closed",
    );
    expect(await hasMapLibre(page), "MapLibre в 3D не создаётся").toBe(false);
  });

  test("3. признак жилого: home для дома из индекса, unknown вне индекса", async ({
    page,
  }) => {
    test.setTimeout(420_000);
    await page.setViewportSize({ width: 390, height: 844 });

    // home: дом из компактного индекса (deep link уже загрузил индекс).
    await page.goto(`${SCENE_URL}&building=${DEEP_LINK_ID}`);
    const sheet = page.locator("#building-sheet");
    await expect(sheet).toHaveAttribute("data-sheet", "open", { timeout: 20_000 });
    await expect(sheet, "дом из индекса").toHaveAttribute("data-v2-card-tenure", "home");
    await expect(page.locator("[data-v2-card-tenure-value]")).toContainText("жилой дом");
    const homeText = ((await sheet.textContent()) ?? "").replace(/\s+/g, " ");
    console.log(`[scene3d-links] home: «${homeText.slice(0, 120)}»`);
    expect(homeText, "в карточке нет «Нежилое»").not.toContain("Нежилое");

    // unknown: дом вне индекса — находим его тапом по сетке, не по подсказке.
    await page.goto(SCENE_URL);
    await waitForScene(page);
    const hits = await scanHits(page);
    const indexIds = new Set(compactIndex().ids);
    const outside = hits.filter((hit) => !indexIds.has(hit.id));
    console.log(
      `[scene3d-links] pick: домов в кадре ${hits.length}, вне индекса ${outside.length}`,
    );
    expect(outside.length, "в кадре есть дом вне индекса").toBeGreaterThan(0);
    const target = outside[0];
    await page.mouse.click(target.x, target.y);
    await expect(sheet).toHaveAttribute("data-sheet", "open", { timeout: 20_000 });
    await expect(sheet, "дом вне индекса").toHaveAttribute(
      "data-v2-card-tenure",
      "unknown",
    );
    await expect(page.locator("[data-v2-card-tenure-value]")).toContainText(
      "жилой/нежилой не указан",
    );
    console.log(
      `[scene3d-links] unknown: id ${target.id}, «${target.address ?? "адрес не указан"}», ` +
        `URL содержит building=${target.id}: ${page.url().includes(`building=${target.id}`)}`,
    );
    expect(page.url(), "?building= в URL после тапа").toContain(
      `building=${target.id}`,
    );
    const bodyText = await page.locator("body").innerText();
    expect(bodyText, "слова «Нежилое» в DOM нет").not.toContain("Нежилое");
    expect(await hasMapLibre(page), "MapLibre в 3D не создаётся").toBe(false);
  });
});
