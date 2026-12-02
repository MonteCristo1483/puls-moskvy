import { test, expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

// Приёмка двух дефектов островов `/v2/app/` (390×844, DPR 2):
//
//   a) панель поиска 320×46 при открытом поле — внутри экрана, а не за левым
//      краем: x = 46, правый край 366 (было x = −59). Плюс горизонтальной
//      прокрутки нет.
//   b/c) подписи часов в таймлайне ≥ 4,5:1 к фону футера в обоих режимах:
//      день (чёрный хром #0B0B0C) и ночь (бумага #F2F1EC). До правки днём
//      было 3,27:1 (#636361) — ниже нормы 4,5:1 для 12 px.
//
// Контраст считается по computed-цветам страницы (не по константам брифа):
// Chrome отдаёт результат `color-mix()` как `color(srgb r g b)` с каналами 0–1,
// поэтому парсер понимает и его, и обычный `rgb()`.
//
// CSS: web/app/v2/app/app.css — `.v2app-search`, `.v2app-search__panel`,
// `.service-footer` (`--v2-muted`).

const VIEW = { width: 390, height: 844 } as const;
const SHOTS_DIR = join(process.cwd(), "shots", "islands-fix");

async function openApp(page: Page, time: string): Promise<void> {
  await page.goto(`v2/app/?t=${time}`);
  await expect(page.locator("[data-v2-search-toggle]")).toBeVisible();
  // Шрифт нужен для метрик и цвета: ждём его, а не фиксированный таймаут.
  await page.evaluate(() => document.fonts.ready);
}

/** Цвета считает страница, чтобы не зависеть от формата computed-строки. */
async function labelContrast(page: Page): Promise<{
  label: string;
  footer: string;
  ratio: number;
} | null> {
  return page.evaluate(() => {
    const rgb = (css: string): [number, number, number] => {
      const srgb = css.match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/);
      if (srgb) {
        return [
          Math.round(Number(srgb[1]) * 255),
          Math.round(Number(srgb[2]) * 255),
          Math.round(Number(srgb[3]) * 255),
        ];
      }
      const parts = css.match(/[\d.]+/g) ?? [];
      return [Number(parts[0]), Number(parts[1]), Number(parts[2])];
    };
    const channel = (value: number) => {
      const v = value / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (color: [number, number, number]) =>
      0.2126 * channel(color[0]) + 0.7152 * channel(color[1]) + 0.0722 * channel(color[2]);
    const ratio = (a: [number, number, number], b: [number, number, number]) => {
      const la = luminance(a);
      const lb = luminance(b);
      return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
    };

    const footer = document.querySelector<HTMLElement>(".service-footer");
    const label = document.querySelector<HTMLElement>(".v2app-timeline__label");
    if (!footer || !label) return null;
    const labelColor = getComputedStyle(label).color;
    const footerBg = getComputedStyle(footer).backgroundColor;
    return {
      label: labelColor,
      footer: footerBg,
      ratio: ratio(rgb(labelColor), rgb(footerBg)),
    };
  });
}

/** Цвет подписи и фон футера — для ожидания конца 240-мс перехода хрома. */
async function footerColors(
  page: Page,
): Promise<{ label: string; footer: string } | null> {
  return page.evaluate(() => {
    const footer = document.querySelector<HTMLElement>(".service-footer");
    const label = document.querySelector<HTMLElement>(".v2app-timeline__label");
    if (!footer || !label) return null;
    return {
      label: getComputedStyle(label).color,
      footer: getComputedStyle(footer).backgroundColor,
    };
  });
}

test.describe("v2 · острова: панель поиска и подписи часов", () => {
  test.use({ viewport: VIEW, deviceScaleFactor: 2 });

  test("a. панель поиска 320×46 целиком в 390 — x = 46, правый край 366", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await openApp(page, "13:00");

    await page.locator("[data-v2-search-toggle]").click();
    const panel = page.locator("[data-v2-search-panel]");
    await expect(panel, "панель поиска открылась").toBeVisible();

    const geo = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>("[data-v2-search-panel]");
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        x: r.x,
        y: r.y,
        width: r.width,
        height: r.height,
        right: r.right,
        bottom: r.bottom,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        scrollWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
      };
    });

    console.log(`[islands] панель: ${JSON.stringify(geo)}`);
    expect(geo, "панель найдена").not.toBeNull();
    if (!geo) return;

    // Панель внутри экрана: не режется `overflow: hidden` стадии.
    expect(geo.x, "левый край панели ≥ 24").toBeGreaterThanOrEqual(24);
    expect(geo.right, "правый край панели ≤ 366").toBeLessThanOrEqual(VIEW.width - 24);
    expect(geo.width, "ширина панели 320").toBeCloseTo(320, 0);
    expect(geo.height, "высота панели 46").toBeCloseTo(46, 0);
    // Box целиком внутри viewport (и по вертикали тоже).
    expect(geo.x, "box внутри viewport слева").toBeGreaterThanOrEqual(0);
    expect(geo.y, "box внутри viewport сверху").toBeGreaterThanOrEqual(0);
    expect(geo.right, "box внутри viewport справа").toBeLessThanOrEqual(geo.innerWidth);
    expect(geo.bottom, "box внутри viewport снизу").toBeLessThanOrEqual(geo.innerHeight);

    // Горизонтальной прокрутки нет.
    expect(geo.scrollWidth, "scrollWidth ≤ 390").toBeLessThanOrEqual(VIEW.width);
    expect(geo.bodyWidth, "body ≤ 390").toBeLessThanOrEqual(VIEW.width);

    mkdirSync(SHOTS_DIR, { recursive: true });
    await page.screenshot({ path: join(SHOTS_DIR, "search-open.png") });
  });

  test("b. подписи часов ≥ 4,5:1 к футеру днём", async ({ page }) => {
    test.setTimeout(180_000);
    await openApp(page, "13:00");

    const tone = await page.locator(".v2app").getAttribute("data-scene-tone");
    expect(tone, "?t=13:00 — дневная сцена").not.toBe("dark");
    // Хром переключается transition 240 мс (app.css, секция 9): в середине
    // перехода Chrome отдаёт промежуточный `oklab()`. Не спим вслепую — ждём
    // конечные токены дня: 62 % #F0F0EE + 38 % #0B0B0C на чернильном футере.
    await expect
      .poll(async () => (await footerColors(page))?.label, {
        timeout: 10_000,
        message: "подпись часов дошла до дневного токена",
      })
      .toBe("color(srgb 0.599922 0.599922 0.596549)");
    await expect
      .poll(async () => (await footerColors(page))?.footer, {
        timeout: 10_000,
        message: "фон футера — дневные чернила",
      })
      .toBe("rgb(11, 11, 12)");

    const measured = await labelContrast(page);
    console.log(`[islands] день: ${JSON.stringify(measured)}`);
    expect(measured, "подпись и футер найдены").not.toBeNull();
    if (!measured) return;

    expect(measured.ratio, "контраст подписи часов днём ≥ 4,5").toBeGreaterThanOrEqual(4.5);

    mkdirSync(SHOTS_DIR, { recursive: true });
    await page.locator(".service-footer").screenshot({
      path: join(SHOTS_DIR, "bottom-ticks.png"),
    });
  });

  test("c. подписи часов ≥ 4,5:1 к футеру ночью", async ({ page }) => {
    test.setTimeout(180_000);
    await openApp(page, "22:00");

    await expect(page.locator(".v2app"), "?t=22:00 — ночная сцена").toHaveAttribute(
      "data-scene-tone",
      "dark",
    );
    // Хром переключается transition 240 мс: ждём конечные токены ночи
    // (#3F3F3D на бумажном футере), а не спим вслепую.
    await expect
      .poll(async () => (await footerColors(page))?.label, {
        timeout: 10_000,
        message: "подпись часов дошла до ночного токена",
      })
      .toBe("rgb(63, 63, 61)");
    await expect
      .poll(async () => (await footerColors(page))?.footer, {
        timeout: 10_000,
        message: "фон футера — ночная бумага",
      })
      .toBe("rgb(242, 241, 236)");

    const measured = await labelContrast(page);
    console.log(`[islands] ночь: ${JSON.stringify(measured)}`);
    expect(measured, "подпись и футер найдены").not.toBeNull();
    if (!measured) return;

    expect(measured.ratio, "контраст подписи часов ночью ≥ 4,5").toBeGreaterThanOrEqual(4.5);
  });
});
