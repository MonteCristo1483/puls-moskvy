import { test, expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

// Приёмка верха `/v2/app/` по утверждённой владельцем схеме
// (кадры `web/shots/brand-row2`, решение 02.12.2026):
//
//   a) свёрнуто — только ink-плашка «ПУЛЬС МОСКВЫ» 290×44 и поиск 44×44:
//      низы на одной линии, зазор 8, панели нет;
//   b) тап по плашке — панель 184×(≈141) вплотную под плашкой, поверх карты,
//      поиск не перекрыт; внутри температура 36 px, компактный 2D/3D 72×44
//      (тач ≥44), три бейджа осадков 22×22 с зазором 8, контраст активного и
//      неактивного бейджа ≥ 4,5:1;
//   c) тап вне плашки и панели — закрылась, фокус вернулся на плашку;
//      Escape — закрылась; горизонтальной прокрутки нет.
//
// Активная иконка берётся из режима кадра `?sky=rain` (тот же оверлей, что у
// карты): без этого кадр приёмки зависел бы от живой погоды за окном.
//
// CSS: web/app/v2/app/app.css — `.v2app-island--tl/--tr`,
// `.v2app-telemetry__panel`, `.v2app-scene`.

const VIEW = { width: 390, height: 844 } as const;
const INSET = 24;
const SHOTS_DIR = join(process.cwd(), "shots", "telemetry-final");

async function openApp(page: Page): Promise<void> {
  // t=13:00 — дневная сцена (панель на светлой бумаге), sky=rain — активная
  // капля осадков; остальные проверки от времени суток не зависят.
  await page.goto("v2/app/?t=13:00&sky=rain");
  await expect(page.locator("[data-v2-brand-plate]")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

/** Контраст по WCAG: цвета читаются со страницы, а не из констант брифа. */
const CONTRAST_FN = `(fg, bg) => {
  const parse = (s) => {
    const srgb = s.match(/color\\(srgb\\s+([\\d.]+)\\s+([\\d.]+)\\s+([\\d.]+)/);
    if (srgb) return [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255];
    return (s.match(/[\\d.]+/g) || []).slice(0, 3).map(Number);
  };
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const L = (arr) => 0.2126 * lin(arr[0]) + 0.7152 * lin(arr[1]) + 0.0722 * lin(arr[2]);
  const a = L(parse(fg)), b = L(parse(bg));
  const hi = Math.max(a, b), lo = Math.min(a, b);
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}`;

test.describe("v2 · бренд-плашка и панель телеметрии", () => {
  test.use({ viewport: VIEW, deviceScaleFactor: 2 });

  test("1. свёрнуто: плашка 290×44, поиск 44×44, низы равны, зазор 8, панели нет", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await openApp(page);

    const geo = await page.evaluate(() => {
      const box = (selector: string) => {
        const el = document.querySelector(selector);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const round = (v: number) => Math.round(v * 100) / 100;
        return {
          x: round(r.x),
          y: round(r.y),
          width: round(r.width),
          height: round(r.height),
          right: round(r.right),
          bottom: round(r.bottom),
        };
      };
      return {
        plate: box("[data-v2-brand-plate]"),
        search: box("[data-v2-search-toggle]"),
        panel: box("[data-v2-telemetry-panel]"),
        expanded: document
          .querySelector("[data-v2-brand-plate]")
          ?.getAttribute("aria-expanded"),
        scrollWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
      };
    });

    console.log(`[telemetry] свёрнуто: ${JSON.stringify(geo)}`);

    const { plate, search } = geo;
    expect(plate, "плашка найдена").not.toBeNull();
    expect(search, "поиск найден").not.toBeNull();
    if (!plate || !search) return;

    // a) плашка: ink 290×44 на островном отступе, низ y = 76 (8 hazard + 24 + 44).
    expect(plate.width, "ширина плашки 290").toBeCloseTo(290, 0);
    expect(plate.height, "высота плашки 44").toBeCloseTo(44, 0);
    expect(plate.x, "левый край плашки 24").toBeCloseTo(INSET, 0);
    expect(plate.right, "правый край плашки 314").toBeCloseTo(314, 0);
    expect(plate.bottom, "низ плашки 76").toBeCloseTo(76, 0);

    // Поиск: 44×44, низы совпадают, зазор 8.
    expect(search.width, "поиск 44 по ширине").toBeCloseTo(44, 0);
    expect(search.height, "поиск 44 по высоте").toBeCloseTo(44, 0);
    expect(search.right, "правый край поиска 366").toBeCloseTo(VIEW.width - INSET, 0);
    expect(Math.abs(search.bottom - plate.bottom), "низы плашки и поиска").toBeLessThanOrEqual(1);
    expect(search.x - plate.right, "зазор плашка ↔ поиск 8").toBeCloseTo(8, 0);

    // Панели нет.
    await expect(page.locator("[data-v2-telemetry-panel]"), "панель скрыта").toBeHidden();
    expect(geo.expanded, "aria-expanded=false").toBe("false");
    expect(geo.scrollWidth, "scrollWidth ≤ 390").toBeLessThanOrEqual(VIEW.width);
    expect(geo.bodyWidth, "body ≤ 390").toBeLessThanOrEqual(VIEW.width);
  });

  test("2. раскрыто: панель 184×≈141 под плашкой, поверх карты, числа и контраст", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await openApp(page);

    await page.locator("[data-v2-brand-plate]").click();
    const panel = page.locator("[data-v2-telemetry-panel]");
    await expect(panel, "панель открылась").toBeVisible();
    await expect(page.locator("[data-v2-brand-plate]"), "aria-expanded=true").toHaveAttribute(
      "aria-expanded",
      "true",
    );

    const geo = await page.evaluate((contrastSrc) => {
      const contrast = eval(contrastSrc);
      const box = (selector: string) => {
        const el = document.querySelector(selector);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const round = (v: number) => Math.round(v * 100) / 100;
        return {
          x: round(r.x),
          y: round(r.y),
          width: round(r.width),
          height: round(r.height),
          right: round(r.right),
          bottom: round(r.bottom),
        };
      };
      const css = (selector: string) => {
        const el = document.querySelector(selector);
        if (!el) return null;
        const s = getComputedStyle(el);
        return { fontSize: s.fontSize, fontFamily: s.fontFamily.split(",")[0], color: s.color };
      };

      const panelEl = document.querySelector<HTMLElement>("[data-v2-telemetry-panel]")!;
      const panelRect = panelEl.getBoundingClientRect();
      // Кто лежит в центре панели: сама панель или её потомок, но не canvas.
      const centerEl = document.elementFromPoint(
        panelRect.left + panelRect.width / 2,
        panelRect.top + panelRect.height / 2,
      );
      const panelBg = getComputedStyle(panelEl).backgroundColor;

      const badges = Array.from(
        document.querySelectorAll<HTMLElement>("[data-v2-precip]"),
      ).map((el) => {
        const r = el.getBoundingClientRect();
        const svg = el.querySelector("svg");
        return {
          key: el.getAttribute("data-v2-precip"),
          on: el.getAttribute("data-on"),
          width: Math.round(r.width * 100) / 100,
          height: Math.round(r.height * 100) / 100,
          x: r.x,
          icon: svg ? svg.getBoundingClientRect().width : 0,
          // Штрих задан на <svg> (stroke-width="2"), поэтому читаем его оттуда:
          // у пути атрибута нет, он наследует штрих от корня иконки.
          stroke: svg?.getAttribute("stroke-width") ?? null,
          color: getComputedStyle(el).color,
          contrast: contrast(getComputedStyle(el).color, panelBg),
        };
      });

      return {
        plate: box("[data-v2-brand-plate]"),
        panel: box("[data-v2-telemetry-panel]"),
        search: box("[data-v2-search-toggle]"),
        temp: box("[data-v2-temp]"),
        tempCss: css("[data-v2-temp]"),
        toggleWrap: box("[data-v2-scene-wrap]"),
        track: box("[data-v2-scene-toggle]"),
        sceneBtn: box('[data-v2-scene="2d"]'),
        sceneFont: css('[data-v2-scene="2d"]'),
        badges,
        badgeGaps: badges
          .slice(1)
          .map((b, i) => Math.round((b.x - (badges[i].x + badges[i].width)) * 100) / 100),
        panelBg,
        overMap: centerEl === panelEl || panelEl.contains(centerEl),
        scrollWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
      };
    }, CONTRAST_FN);

    console.log(`[telemetry] раскрыто: ${JSON.stringify(geo)}`);

    const { plate } = geo;
    const panelBox = geo.panel;
    expect(panelBox, "панель измерена").not.toBeNull();
    expect(plate, "плашка измерена").not.toBeNull();
    if (!panelBox || !plate) return;

    // b) панель: 184 вплотную под плашкой, поверх карты, поиск не перекрыт.
    expect(panelBox.width, "ширина панели 184").toBeCloseTo(184, 0);
    expect(panelBox.height, "высота панели ≈141").toBeGreaterThan(130);
    expect(panelBox.height, "высота панели ≈141").toBeLessThan(155);
    expect(panelBox.y, "верх панели = низ плашки").toBeCloseTo(plate.bottom, 0);
    expect(panelBox.x, "левый край панели = левый край плашки").toBeCloseTo(plate.x, 0);
    expect(geo.overMap, "панель поверх карты").toBe(true);
    expect(panelBox.right, "панель не перекрывает поиск").toBeLessThanOrEqual(geo.search?.x ?? 0);

    // Температура 36 px тем же Stencil, что табло.
    expect(geo.temp?.width ?? 0, "температура в кадре").toBeGreaterThan(0);
    expect(geo.tempCss?.fontSize, "кегль температуры 36").toBe("36px");
    expect(geo.tempCss?.fontFamily, "шрифт температуры — USSR Stencil").toContain("USSR Stencil");

    // Компактный 2D/3D: контейнер 72×44 (тач ≥44), трек 72×34, кегль 12.
    expect(geo.toggleWrap?.width ?? 0, "контейнер 2D/3D 72").toBeCloseTo(72, 0);
    expect(geo.toggleWrap?.height ?? 0, "контейнер 2D/3D 44 (тач)").toBeCloseTo(44, 0);
    expect(geo.track?.width ?? 0, "трек 72").toBeCloseTo(72, 0);
    expect(geo.track?.height ?? 0, "трек 34").toBeCloseTo(34, 0);
    expect(geo.sceneBtn?.height ?? 0, "кнопка 2D ≥ 44 по высоте").toBeGreaterThanOrEqual(44);
    expect(geo.sceneFont?.fontSize, "кегль переключателя 12").toBe("12px");

    // Осадки: три бейджа 22×22, иконка 18, штрих 2 в сетке 24 (=1,5 px), зазор 8.
    expect(geo.badges.length, "три иконки осадков").toBe(3);
    expect(
      geo.badges.map((b) => b.key),
      "порядок: капля, снежинка, пар",
    ).toEqual(["drop", "snow", "fog"]);
    for (const badge of geo.badges) {
      expect(badge.width, `бейдж «${badge.key}» 22 по ширине`).toBeCloseTo(22, 0);
      expect(badge.height, `бейдж «${badge.key}» 22 по высоте`).toBeCloseTo(22, 0);
      expect(badge.icon, `иконка «${badge.key}» 18`).toBeCloseTo(18, 0);
      expect(badge.stroke, `штрих «${badge.key}» 2 в сетке 24`).toBe("2");
    }
    expect(geo.badgeGaps, "зазор между бейджами 8").toEqual([8, 8]);

    // Активность по данным кадра: ?sky=rain → капля; остальные — неактивны.
    expect(
      geo.badges.find((b) => b.on === "1")?.key,
      "активная иконка — капля (дождь)",
    ).toBe("drop");
    // Контраст к телу панели: активная ink 15,74:1, неактивная 60 % ink 4,82:1.
    for (const badge of geo.badges) {
      expect(badge.contrast, `контраст «${badge.key}» ≥ 4,5`).toBeGreaterThanOrEqual(4.5);
    }

    // Прокрутки нет.
    expect(geo.scrollWidth, "scrollWidth ≤ 390").toBeLessThanOrEqual(VIEW.width);
    expect(geo.bodyWidth, "body ≤ 390").toBeLessThanOrEqual(VIEW.width);
  });

  test("3. тап вне панели и Escape закрывают, фокус возвращается на плашку", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await openApp(page);
    const plate = page.locator("[data-v2-brand-plate]");
    const panel = page.locator("[data-v2-telemetry-panel]");

    // Тап мимо: карта вне панели не блокируется — панель закрывается.
    await plate.click();
    await expect(panel).toBeVisible();
    await page.mouse.click(VIEW.width - 60, 520);
    await expect(panel, "тап вне панели закрыл её").toBeHidden();
    await expect(plate, "aria-expanded=false после тапа мимо").toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            document.activeElement?.hasAttribute("data-v2-brand-plate") ?? false,
          ),
        { message: "фокус на плашке после тапа мимо" },
      )
      .toBe(true);

    // Escape: открываем снова, закрываем клавишей, фокус — на плашке.
    await plate.click();
    await expect(panel).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel, "Escape закрыл панель").toBeHidden();
    await expect(plate, "aria-expanded=false после Escape").toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            document.activeElement?.hasAttribute("data-v2-brand-plate") ?? false,
          ),
        { message: "фокус на плашке после Escape" },
      )
      .toBe(true);
  });

  test("4. кадры свёрнуто / раскрыто", async ({ page }) => {
    test.setTimeout(180_000);
    await openApp(page);
    mkdirSync(SHOTS_DIR, { recursive: true });

    // Ждём живую погоду (запрос к Open-Meteo): иначе кадр честно покажет «—»
    // вместо температуры. Сеть недоступна — кадр всё равно снимаем.
    await page
      .waitForFunction(
        () => document.querySelector("[data-v2-temp]")?.textContent?.trim() !== "—",
        null,
        { timeout: 15_000 },
      )
      .catch(() => {});

    await page.screenshot({ path: join(SHOTS_DIR, "collapsed.png") });
    await page.locator("[data-v2-brand-plate]").click();
    await expect(page.locator("[data-v2-telemetry-panel]")).toBeVisible();
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(SHOTS_DIR, "expanded.png") });
  });
});
