import { test, expect, type Page } from "@playwright/test";

// Приёмка переключателя 2D / 3D (`/v2/app/`, остров 2, вариант C).
//
// Проверяется числом, а не на глаз:
//   · трек 96×44, правый край 390 − 24, зазор до поиска ≥ 4, ячейка 45×44,
//     кегль 13, острова не перекрываются и влезают в 390;
//   · контраст подписи: активная на пилюле и неактивная на треке ≥ 4.5:1 —
//     по фактическим computed-цветам страницы, не по константам брифа;
//   · поведение: 2D по умолчанию, клик 3D → `?scene=3d` (перезагрузка),
//     клик 2D → `?scene=2d`;
//   · горизонтальной прокрутки нет.
//
// CSS: web/app/v2/app/app.css, секция «4a. Переключатель 2D / 3D — вариант C».

const VIEW = { width: 390, height: 844 } as const;
const INSET = 24;

async function openApp(page: Page): Promise<void> {
  await page.goto("v2/app/?t=19:00");
  await expect(page.locator("[data-v2-scene-toggle]")).toBeVisible();
  // Шрифт нужен для кегля/метрик: ждём его, а не фиксированный таймаут.
  await page.evaluate(() => document.fonts.ready);
}

test.describe("v2 · переключатель 2D/3D", () => {
  test.use({ viewport: VIEW, deviceScaleFactor: 2 });

  test("1. геометрия: трек 96×44, правый край 366, зазор 8, ячейка 45×44, кегль 13", async ({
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
        track: box("[data-v2-scene-toggle]"),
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

    console.log(`[toggle] трек: ${JSON.stringify(geo.track)}`);
    console.log(`[toggle] поиск: ${JSON.stringify(geo.search)}`);
    console.log(`[toggle] ячейки: ${JSON.stringify(geo.cells)}`);
    console.log(`[toggle] кегль: ${JSON.stringify(geo.fonts)}`);
    console.log(`[toggle] острова: ${JSON.stringify(geo.islands)}`);

    const track = geo.track;
    expect(track, "трек найден").not.toBeNull();
    if (!track) return;

    // a) геометрия.
    expect(track.width, "ширина трека ≤ 96").toBeLessThanOrEqual(96);
    expect(track.height, "высота трека 44").toBeCloseTo(44, 1);
    // Правый край трека: рамка острова 1 px, поэтому допуск ±1 от 390 − 24.
    expect(Math.abs(track.right - (VIEW.width - INSET)), "правый край 390 − 24").toBeLessThanOrEqual(1);
    const search = geo.search;
    expect(search, "кнопка поиска найдена").not.toBeNull();
    if (search) {
      const gap = track.x - (search.x + search.width);
      console.log(`[toggle] зазор до поиска: ${gap.toFixed(1)} px`);
      expect(gap, "зазор до поиска ≥ 4").toBeGreaterThanOrEqual(4);
    }
    for (const [name, cell] of Object.entries(geo.cells)) {
      expect(cell, `ячейка «${name}» найдена`).not.toBeNull();
      if (!cell) continue;
      expect(cell.height, `ячейка «${name}» ≥ 44 по высоте`).toBeGreaterThanOrEqual(44);
      expect(cell.width, `ячейка «${name}» ≥ 44 по ширине`).toBeGreaterThanOrEqual(44);
    }
    for (const [name, size] of Object.entries(geo.fonts)) {
      expect(size, `кегль подписи «${name}» ≥ 12`).toBeGreaterThanOrEqual(12);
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
      const active = document.querySelector<HTMLElement>('[data-v2-scene="2d"]');
      const idle = document.querySelector<HTMLElement>('[data-v2-scene="3d"]');
      if (!track || !active || !idle) return null;

      const pill = getComputedStyle(active, "::before").backgroundColor;
      const trackBg = getComputedStyle(track).backgroundColor;
      return {
        active: {
          label: getComputedStyle(active).color,
          background: pill,
          ratio: ratio(rgb(getComputedStyle(active).color), rgb(pill)),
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

    expect(measured.active.ratio, "активная подпись на пилюле ≥ 4.5").toBeGreaterThanOrEqual(4.5);
    expect(measured.idle.ratio, "неактивная подпись на треке ≥ 4.5").toBeGreaterThanOrEqual(4.5);
  });

  test("3. поведение: 2D по умолчанию → клик 3D (?scene=3d) → клик 2D (?scene=2d)", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await openApp(page);

    const two = page.locator('[data-v2-scene="2d"]');
    const three = page.locator('[data-v2-scene="3d"]');

    // По умолчанию активна 2D.
    await expect(two, "2D активна по умолчанию").toHaveAttribute("aria-pressed", "true");
    await expect(three, "3D неактивна по умолчанию").toHaveAttribute("aria-pressed", "false");
    expect(new URL(page.url()).searchParams.get("scene"), "scene в адресе пуст").toBeNull();

    // 3D: переключение — перезагрузка страницы с новым параметром.
    await Promise.all([page.waitForURL(/[?&]scene=3d\b/), three.click()]);
    await expect(three, "после перезагрузки активна 3D").toHaveAttribute("aria-pressed", "true");
    await expect(two, "после перезагрузки 2D неактивна").toHaveAttribute("aria-pressed", "false");
    expect(new URL(page.url()).searchParams.get("scene"), "scene = 3d").toBe("3d");
    expect(new URL(page.url()).searchParams.get("t"), "t сохранился").toBe("19:00");

    // 2D: обратно.
    await Promise.all([page.waitForURL(/[?&]scene=2d\b/), two.click()]);
    await expect(two, "после перезагрузки активна 2D").toHaveAttribute("aria-pressed", "true");
    await expect(three, "после перезагрузки 3D неактивна").toHaveAttribute("aria-pressed", "false");
    expect(new URL(page.url()).searchParams.get("scene"), "scene = 2d").toBe("2d");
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
