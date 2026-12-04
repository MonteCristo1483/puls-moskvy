import { test, expect, type Page } from "@playwright/test";

// Приёмка переключателя 2D / 3D (`/v2/app/`): после схемы владельца
// (кадры shots/brand-row2) тумблер переехал из верхней строки в панель
// телеметрии, поэтому сначала открываем панель тапом по плашке бренда.
//
// Проверяется числом, а не на глаз — смысл прежних проверок сохранён:
//   · геометрия: контейнер 72×44, трек 72×34, ячейка 33×28, кнопка ≥44 по
//     высоте (тач-цель), подпись 12 px, панель внутри 390 и не перекрывает
//     поиск, острова не перекрываются;
//   · контраст подписи: активная на ink-заливке и неактивная на бумаге
//     ≥ 4.5:1 — по фактическим computed-цветам страницы, не по константам;
//   · поведение: 3D по умолчанию, клик 2D → `?scene=2d` (перезагрузка),
//     клик 3D → `?scene=3d`;
//   · горизонтальной прокрутки нет.
//
// CSS: web/app/v2/app/app.css, секция «4a. Переключатель 2D / 3D — компактный».

const VIEW = { width: 390, height: 844 } as const;
const INSET = 24;

/** Открыть приложение и панель телеметрии: тумблер живёт только в ней. */
async function openPanel(page: Page): Promise<void> {
  await page.locator("[data-v2-brand-plate]").click();
  await expect(page.locator("[data-v2-scene-toggle]")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

async function openApp(page: Page): Promise<void> {
  await page.goto("v2/app/?t=19:00");
  await expect(page.locator("[data-v2-brand-plate]")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await openPanel(page);
}

test.describe("v2 · переключатель 2D/3D", () => {
  test.use({ viewport: VIEW, deviceScaleFactor: 2 });

  test("1. геометрия: контейнер 72×44, трек 72×34, кнопка ≥44, кегль 12", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await openApp(page);

    const geo = await page.evaluate(() => {
      const box = (selector: string) => {
        const el = document.querySelector(selector);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right };
      };
      const font = (selector: string) => {
        const el = document.querySelector(selector);
        return el ? Number.parseFloat(getComputedStyle(el).fontSize) : 0;
      };
      const shadows = Array.from(
        document.querySelectorAll<HTMLElement>("[data-v2-scene-toggle], [data-v2-scene-toggle] *"),
      ).map((el) => {
        const style = getComputedStyle(el);
        return {
          boxShadow: style.boxShadow,
          backdropFilter: style.backdropFilter,
          mixBlendMode: style.mixBlendMode,
        };
      });
      return {
        wrap: box("[data-v2-scene-wrap]"),
        track: box("[data-v2-scene-toggle]"),
        panel: box("[data-v2-telemetry-panel]"),
        search: box("[data-v2-search-toggle]"),
        cells: {
          two: box('[data-v2-scene="2d"]'),
          three: box('[data-v2-scene="3d"]'),
        },
        fonts: {
          two: font('[data-v2-scene="2d"]'),
          three: font('[data-v2-scene="3d"]'),
        },
        islands: {
          tl: box(".v2app-island--tl"),
          tr: box(".v2app-island--tr"),
          layers: box(".v2app-layers"),
          footer: box(".service-footer"),
        },
        shadows,
      };
    });

    console.log(`[toggle] контейнер: ${JSON.stringify(geo.wrap)}`);
    console.log(`[toggle] трек: ${JSON.stringify(geo.track)}`);
    console.log(`[toggle] панель: ${JSON.stringify(geo.panel)}`);
    console.log(`[toggle] поиск: ${JSON.stringify(geo.search)}`);
    console.log(`[toggle] ячейки: ${JSON.stringify(geo.cells)}`);
    console.log(`[toggle] кегль: ${JSON.stringify(geo.fonts)}`);
    console.log(`[toggle] острова: ${JSON.stringify(geo.islands)}`);

    const wrap = geo.wrap;
    const track = geo.track;
    expect(wrap, "контейнер найден").not.toBeNull();
    expect(track, "трек найден").not.toBeNull();
    if (!wrap || !track) return;

    // a) геометрия: контейнер — тач-зона 72×44, трек — 72×34.
    expect(wrap.width, "ширина контейнера 72").toBeCloseTo(72, 0);
    expect(wrap.height, "высота контейнера 44").toBeCloseTo(44, 0);
    expect(track.width, "ширина трека 72").toBeCloseTo(72, 0);
    expect(track.height, "высота трека 34").toBeCloseTo(34, 0);

    // Панель: 184 внутри 390, правый край левее поиска (x = 322).
    const panel = geo.panel;
    const search = geo.search;
    expect(panel, "панель найдена").not.toBeNull();
    expect(search, "кнопка поиска найдена").not.toBeNull();
    if (panel && search) {
      expect(panel.width, "ширина панели 184").toBeCloseTo(184, 0);
      expect(panel.right, "панель не перекрывает поиск").toBeLessThanOrEqual(search.x);
      expect(panel.right, "панель внутри 390").toBeLessThanOrEqual(VIEW.width);
    }

    // Кнопки: видимая ячейка 33×28, тач-цель — 44 по высоте.
    for (const [name, cell] of Object.entries(geo.cells)) {
      expect(cell, `ячейка «${name}» найдена`).not.toBeNull();
      if (!cell) continue;
      expect(cell.height, `ячейка «${name}» ≥ 44 по высоте (тач)`).toBeGreaterThanOrEqual(44);
      expect(cell.width, `ячейка «${name}» ≥ 33 по ширине`).toBeGreaterThanOrEqual(33);
    }
    for (const [name, size] of Object.entries(geo.fonts)) {
      expect(size, `кегль подписи «${name}» 12`).toBeCloseTo(12, 1);
    }

    // Острова: не перекрываются и влезают в 390.
    const { tl, tr, layers, footer } = geo.islands;
    expect(tl, "остров 1 найден").not.toBeNull();
    expect(tr, "остров 2 найден").not.toBeNull();
    expect(layers, "остров 3 найден").not.toBeNull();
    expect(footer, "остров 4 найден").not.toBeNull();
    if (tl && tr) {
      console.log(`[toggle] остров 1 → 2: зазор ${(tr.x - tl.right).toFixed(1)} px`);
      expect(tr.x - tl.right, "верхние острова не перекрываются").toBeGreaterThanOrEqual(4);
    }
    for (const [name, island] of Object.entries(geo.islands)) {
      if (!island) continue;
      expect(island.x, `остров «${name}» внутри 390 слева`).toBeGreaterThanOrEqual(0);
      expect(island.right, `остров «${name}» внутри 390 справа`).toBeLessThanOrEqual(VIEW.width);
    }
    expect(footer?.width ?? 0, "нижняя колонка 390 − 48").toBeCloseTo(VIEW.width - INSET * 2, 1);

    // Язык v2: без теней, блюра и blend.
    for (const style of geo.shadows) {
      expect(style.boxShadow === "none" || style.boxShadow === "", `тень: ${style.boxShadow}`).toBe(true);
      expect(style.backdropFilter === "none" || style.backdropFilter === "").toBe(true);
      expect(style.mixBlendMode === "normal" || style.mixBlendMode === "").toBe(true);
    }
  });

  test("2. контраст подписи ≥ 4.5:1 (активная и неактивная)", async ({ page }) => {
    test.setTimeout(180_000);
    await openApp(page);

    const measured = await page.evaluate(() => {
      const rgb = (css: string): [number, number, number] => {
        // Chrome отдаёт `color-mix()` как `color(srgb r g b)` с каналами 0–1 —
        // без этой ветки 0,405 читался бы как 0,405 из 255 и «контраст»
        // неактивной подписи выходил бы 18,5:1 вместо фактических 5,05:1.
        const srgb = css.match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/);
        if (srgb) {
          return [
            Number(srgb[1]) * 255,
            Number(srgb[2]) * 255,
            Number(srgb[3]) * 255,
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

      const track = document.querySelector<HTMLElement>("[data-v2-scene-toggle]");
      // Подписи берём по фактическому состоянию: дефолт — 3D, поэтому
      // фиксированный `[data-v2-scene="2d"]` был бы неактивной кнопкой, а её
      // `::before` (заливка только у нажатой) читалась бы как прозрачный фон.
      const active = document.querySelector<HTMLElement>('[data-v2-scene][aria-pressed="true"]');
      const idle = document.querySelector<HTMLElement>('[data-v2-scene][aria-pressed="false"]');
      if (!track || !active || !idle) return null;

      const fill = getComputedStyle(active, "::before").backgroundColor;
      const trackBg = getComputedStyle(track).backgroundColor;
      return {
        active: {
          label: getComputedStyle(active).color,
          background: fill,
          ratio: ratio(rgb(getComputedStyle(active).color), rgb(fill)),
        },
        idle: {
          label: getComputedStyle(idle).color,
          background: trackBg,
          ratio: ratio(rgb(getComputedStyle(idle).color), rgb(trackBg)),
        },
      };
    });

    console.log(`[toggle] контраст: ${JSON.stringify(measured)}`);
    expect(measured, "цвета тумблера прочитаны").not.toBeNull();
    if (!measured) return;

    expect(measured.active.ratio, "активная подпись на ink-заливке ≥ 4.5").toBeGreaterThanOrEqual(4.5);
    expect(measured.idle.ratio, "неактивная подпись на бумаге ≥ 4.5").toBeGreaterThanOrEqual(4.5);
  });

  test("3. поведение: 3D по умолчанию → клик 2D (?scene=2d) → клик 3D (?scene=3d)", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await openApp(page);

    // По умолчанию активна 3D.
    await expect(page.locator('[data-v2-scene="3d"]'), "3D активна по умолчанию").toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.locator('[data-v2-scene="2d"]'), "2D неактивна по умолчанию").toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(new URL(page.url()).searchParams.get("scene"), "scene в адресе пуст").toBeNull();

    // 2D: переключение — перезагрузка страницы с новым параметром.
    await Promise.all([
      page.waitForURL(/[?&]scene=2d\b/),
      page.locator('[data-v2-scene="2d"]').click(),
    ]);
    await expect(page.locator("[data-v2-brand-plate]")).toBeVisible();
    await openPanel(page);
    await expect(page.locator('[data-v2-scene="2d"]'), "после перезагрузки активна 2D").toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.locator('[data-v2-scene="3d"]'), "после перезагрузки 3D неактивна").toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(new URL(page.url()).searchParams.get("scene"), "scene = 2d").toBe("2d");
    expect(new URL(page.url()).searchParams.get("t"), "t сохранился").toBe("19:00");

    // 3D: обратно.
    await Promise.all([
      page.waitForURL(/[?&]scene=3d\b/),
      page.locator('[data-v2-scene="3d"]').click(),
    ]);
    await expect(page.locator("[data-v2-brand-plate]")).toBeVisible();
    await openPanel(page);
    await expect(page.locator('[data-v2-scene="3d"]'), "после перезагрузки активна 3D").toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.locator('[data-v2-scene="2d"]'), "после перезагрузки 2D неактивна").toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(new URL(page.url()).searchParams.get("scene"), "scene = 3d").toBe("3d");
  });

  test("4. без горизонтальной прокрутки", async ({ page }) => {
    test.setTimeout(180_000);
    await openApp(page);

    const sizes = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    console.log(`[toggle] прокрутка: ${JSON.stringify(sizes)}`);
    expect(sizes.scrollWidth, "ширина документа ≤ 390").toBeLessThanOrEqual(VIEW.width);
    expect(sizes.bodyWidth, "ширина body ≤ 390").toBeLessThanOrEqual(VIEW.width);
  });
});
