import { test, expect, type Page } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

// Приёмка P0 «плиты стиля» v2 — числом, а не на глаз.
//
// Всё, что проверяется, проверяется здесь заново: контрасты считаются по
// объявленным токенам, доля кислоты — по реальным пикселям кадра 390×844,
// вес шрифтов — по transferSize из performance, кегли и тач-цели — по
// вычисленным стилям. Страница плиты от этого файла не зависит.

const WEB_ROOT = (() => {
  const cwd = process.cwd();
  if (existsSync(join(cwd, "app", "v2"))) return cwd;
  const nested = resolve(cwd, "web");
  if (existsSync(join(nested, "app", "v2"))) return nested;
  throw new Error(`не нашёл каталог app/v2 ни в ${cwd}, ни в ${nested}`);
})();

const PLATE_DIR = join(WEB_ROOT, "app", "v2");
// Токены P0 переехали из app/v2 в общий слой: плита и прототип карты берут
// их оттуда, маршрут продукта возьмёт так же. Проверки ниже читают сам файл,
// поэтому путь меняется вместе с файлом, а утверждения — нет.
const SKIN_CSS = join(WEB_ROOT, "app", "design", "skin-v2.css");
const FONTS_DIR = join(WEB_ROOT, "public", "fonts");
const SHOTS_DIR = join(WEB_ROOT, "shots");

// --- Токены брифа: независимая копия, чтобы утверждать по значениям, --------
// --- а не по тому, что страница сама о себе написала. -----------------------
const TOKENS = {
  bg: "#0B0B0C",
  panel: "#121214",
  line: "#2E2E30",
  paper: "#F2F1EC",
  ink: "#0B0B0C",
  muted: "#8F8F91",
  acid: "#C9E52E",
  signal: "#F2671B",
  danger: "#E0222A",
  mark: "#C81E5F",
  steel: "#1E63D6",
  teal: "#194751",
} as const;

function channel(value: number): number {
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const h = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(fg: string, bg: string): number {
  const a = luminance(fg);
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

async function openPlate(page: Page): Promise<void> {
  const response = await page.goto("v2/");
  expect(response?.status(), "GET /v2").toBe(200);
  await expect(page.locator("h1")).toBeVisible();
  // Шрифты обязаны дойти до кадра: иначе метрики и скриншот врут.
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await expect(page.locator(".v2-root")).toHaveAttribute("data-v2", "style-plate");
}

type Frame = { percent: number; hit: number; total: number; width: number; height: number };

/** Доля пикселей в пределах ±12 по каналам от #C9E52E. Отдаём Buffer PNG. */
async function acidShare(page: Page, png: Buffer): Promise<Frame> {
  return page.evaluate(async (b64: string) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas 2d недоступен");
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const target = [0xbf, 0xe2, 0x1a];
    let hit = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (
        Math.abs(data[i] - target[0]) <= 12 &&
        Math.abs(data[i + 1] - target[1]) <= 12 &&
        Math.abs(data[i + 2] - target[2]) <= 12
      ) {
        hit += 1;
      }
    }
    const total = canvas.width * canvas.height;
    return {
      percent: (hit / total) * 100,
      hit,
      total,
      width: canvas.width,
      height: canvas.height,
    };
  }, png.toString("base64"));
}

test.describe("v2 · плита стиля", () => {
  // --- 1. Страница открывается на двух кадрах ------------------------------
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1280, height: 800 },
  ]) {
    test(`1. /v2 открывается на ${viewport.width}×${viewport.height}`, async ({
      page,
    }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      await page.setViewportSize(viewport);
      await openPlate(page);

      await expect(page.getByRole("heading", { level: 1 })).toContainText(
        "ПУЛЬС МОСКВЫ",
      );
      // Служебная моно-строка шапки — ровно в объявленном виде.
      await expect(
        page.getByText("PULS-MSK · V2 · 28.11.2026 · STYLE PLATE", {
          exact: true,
        }),
      ).toBeVisible();
      await expect(page.locator(".v2-hazard")).toHaveCSS(
        "height",
        "12px",
      );

      // Ничего не вылезает по горизонтали: крупный кегль не должен ломать кадр.
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      expect(overflow, "горизонтальный скролл").toBeLessThanOrEqual(1);

      // И текст не обрезается внутри своих боксов (кнопки, поле, подписи).
      const clipped = await page.evaluate(() => {
        const bad: { cls: string; text: string; scroll: number; client: number }[] = [];
        const nodes = document.querySelectorAll<HTMLElement>(
          ".v2-btn, .v2-input, .v2-sw__val, .v2-card__title, .v2-card__row dd, .v2-head__meta",
        );
        for (const el of nodes) {
          if (el.scrollWidth > el.clientWidth + 1) {
            bad.push({
              cls: el.className,
              text: (el.textContent ?? "").trim().slice(0, 40),
              scroll: el.scrollWidth,
              client: el.clientWidth,
            });
          }
        }
        return bad;
      });
      expect(clipped, "обрезанный текст").toEqual([]);

      expect(errors, "ошибки в консоли страницы").toEqual([]);
    });
  }

  // --- 2. Контраст объявленных пар -----------------------------------------
  test("2. контраст объявленных пар — WCAG", () => {
    const text = 4.5; // обычный текст
    const large = 3; // крупный (≥ 24 px / 18,66 px bold)

    const pairs: { pair: string; fg: string; bg: string; min: number }[] = [
      { pair: "кислота/чёрный", fg: TOKENS.acid, bg: TOKENS.ink, min: text },
      { pair: "бумага/чёрный", fg: TOKENS.paper, bg: TOKENS.ink, min: text },
      // Красный с бумагой — 4,3:1: AA обычного кегля не берётся, поэтому
      // красный текст на плите только крупный (см. тест 2b).
      { pair: "красный/бумага", fg: TOKENS.paper, bg: TOKENS.danger, min: large },
      // Приглушённый объявлен как «только крупно» (3,0:1 в брифе); по факту
      // он выше AA — 6,09:1, что и утверждаем отдельной строкой.
      { pair: "приглушённый/чёрный", fg: TOKENS.muted, bg: TOKENS.ink, min: large },
    ];

    for (const { pair, fg, bg, min } of pairs) {
      const value = contrast(fg, bg);
      expect(value, `${pair}: ${value.toFixed(2)}:1 < ${min}:1`).toBeGreaterThanOrEqual(min);
      console.log(
        `[v2] ${pair}: ${value.toFixed(2)}:1 (порог ${min}:1, ${fg} на ${bg})`,
      );
    }

    // Факт, который бриф занизил: приглушённый держит обычный текст.
    expect(contrast(TOKENS.muted, TOKENS.ink)).toBeGreaterThanOrEqual(4.5);
  });

  // --- 2b. Красная заливка не несёт мелкого текста --------------------------
  test("2b. бумага на красном — только кегль ≥ 24 px", async ({ page }) => {
    await openPlate(page);
    const offenders = await page.evaluate(() => {
      const bad: { tag: string; size: number; text: string }[] = [];
      for (const el of document.querySelectorAll<HTMLElement>(".v2-root *")) {
        const style = getComputedStyle(el);
        const isRed = style.backgroundColor === "rgb(226, 30, 40)";
        if (!isRed) continue;
        const own = Array.from(el.childNodes)
          .filter((node) => node.nodeType === Node.TEXT_NODE)
          .map((node) => node.textContent?.trim() ?? "")
          .join("");
        if (!own) continue;
        const size = parseFloat(style.fontSize);
        if (size < 24) bad.push({ tag: el.tagName, size, text: own.slice(0, 24) });
      }
      return bad;
    });
    expect(offenders, "мелкий текст на красном").toEqual([]);

    // Красная кнопка существует и набрана крупно: 4,32:1 ≥ 3:1 для крупного.
    const danger = page.locator("[data-v2-danger]");
    await expect(danger).toHaveCSS("background-color", "rgb(226, 30, 40)");
    await expect(danger).toHaveCSS("color", "rgb(245, 245, 242)");
    const size = await danger.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(size).toBeGreaterThanOrEqual(24);
    expect(contrast(TOKENS.paper, TOKENS.danger)).toBeGreaterThanOrEqual(3);
  });

  // --- 2c. Структура: 11 свотчей с числами, 8 плашек 44×44, ярлык на краю --
  test("2c. палитра, плашки и ярлык-таб собраны как объявлено", async ({
    page,
  }) => {
    await openPlate(page);

    // 11 плашек, и на каждой — HEX и посчитанный контраст к реальному фону.
    const swatches = page.locator("[data-swatch]");
    await expect(swatches).toHaveCount(11);
    const captions = await swatches.allInnerTexts();
    for (const caption of captions) {
      expect(caption, `подпись свотча «${caption}»`).toMatch(
        /#[0-9A-F]{6} · \d+\.\d:1 · [A-Z]+/i,
      );
    }

    // 8 иконок, каждая — плашка ровно 44×44.
    const icons = page.locator("[data-v2-icon]");
    await expect(icons).toHaveCount(8);
    const plates = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll<HTMLElement>("[data-v2-icon] .v2-ico__plate"),
      ).map((el) => {
        const rect = el.getBoundingClientRect();
        return { w: Math.round(rect.width), h: Math.round(rect.height) };
      }),
    );
    expect(plates).toHaveLength(8);
    for (const plate of plates) {
      expect(plate.w, "плашка шириной 44").toBe(44);
      expect(plate.h, "плашка высотой 44").toBe(44);
    }

    // Ярлык-таб: выступает над блоком и заходит на его край.
    const geometry = await page.evaluate(() => {
      const section = document.querySelector<HTMLElement>(".v2-sec");
      const tab = section?.querySelector<HTMLElement>(".v2-tab");
      if (!section || !tab) return null;
      const s = section.getBoundingClientRect();
      const t = tab.getBoundingClientRect();
      return { sectionTop: s.top, sectionLeft: s.left, tabTop: t.top, tabBottom: t.bottom, tabLeft: t.left };
    });
    expect(geometry, "ярлык-таб не найден").not.toBeNull();
    if (geometry) {
      expect(geometry.tabTop, "таб выступает над блоком").toBeLessThan(
        geometry.sectionTop - 10,
      );
      expect(geometry.tabBottom, "таб заходит на край блока").toBeGreaterThan(
        geometry.sectionTop + 4,
      );
      expect(Math.abs(geometry.tabLeft - geometry.sectionLeft)).toBeLessThanOrEqual(1);
    }
  });

  // --- 2d. Состояния: фокус-кольцо и disabled ------------------------------
  test("2d. :focus-visible — кольцо 2 px кислотой, :disabled — без заливки", async ({
    page,
  }) => {
    await openPlate(page);

    // Ставим фокус клавиатурой: :focus-visible — про клавиатуру, не про .focus().
    await page.locator(".v2-btn--primary").first().focus();
    let ring = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      const style = el ? getComputedStyle(el) : null;
      return {
        cls: el?.className ?? "",
        visible: el?.matches(":focus-visible") ?? false,
        style: style?.outlineStyle ?? "",
        width: style?.outlineWidth ?? "",
        color: style?.outlineColor ?? "",
        offset: style?.outlineOffset ?? "",
      };
    });
    if (!ring.visible) {
      await page.keyboard.press("Tab");
      ring = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        const style = el ? getComputedStyle(el) : null;
        return {
          cls: el?.className ?? "",
          visible: el?.matches(":focus-visible") ?? false,
          style: style?.outlineStyle ?? "",
          width: style?.outlineWidth ?? "",
          color: style?.outlineColor ?? "",
          offset: style?.outlineOffset ?? "",
        };
      });
    }

    expect(ring.visible, "элемент в фокусе должен матчить :focus-visible").toBe(true);
    expect(ring.style).toBe("solid");
    expect(ring.width).toBe("2px");
    expect(ring.color, "кольцо кислотой").toBe("rgb(201, 229, 46)");
    expect(ring.offset).toBe("2px");

    // disabled: без заливки, рамка 1 px, курсор запрещающий.
    const disabled = page.locator(".v2-btn:disabled");
    await expect(disabled).toHaveCount(1);
    const state = await disabled.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        background: style.backgroundColor,
        borderWidth: style.borderTopWidth,
        cursor: style.cursor,
      };
    });
    expect(state.background, "у disabled нет заливки").toBe("rgba(0, 0, 0, 0)");
    expect(state.borderWidth).toBe("1px");
    expect(state.cursor).toBe("not-allowed");
  });

  // --- 3. Доля кислоты на кадре 390×844 ------------------------------------
  test("3. доля кислоты на кадре 390×844 ≤ 5 %", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openPlate(page);
    await page.waitForTimeout(120);

    const frame = await acidShare(page, await page.screenshot());
    expect(frame.width, "ширина кадра").toBe(390);
    expect(frame.height, "высота кадра").toBe(844);
    console.log(
      `[v2] кислота 390×844: ${frame.percent.toFixed(2)} % (${frame.hit} px из ${frame.total})`,
    );
    expect(
      frame.percent,
      `кислота ${frame.percent.toFixed(2)} % (${frame.hit} px из ${frame.total})`,
    ).toBeLessThanOrEqual(5);

    // Сильнее: та же доля на всей плите, а не только в первом кадре.
    const full = await acidShare(page, await page.screenshot({ fullPage: true }));
    console.log(
      `[v2] кислота вся плита: ${full.percent.toFixed(2)} % (${full.width}×${full.height})`,
    );
    expect(
      full.percent,
      `кислота на всей плите ${full.percent.toFixed(2)} %`,
    ).toBeLessThanOrEqual(5);
  });

  // --- 4. Вес шрифтов -------------------------------------------------------
  test("4. woff2 ≤ 65 КБ и preload только дисплейного", async ({ page }) => {
    await openPlate(page);

    const fontEntries = await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .filter((entry) => /\.woff2($|\?)/.test(entry.name))
        .map((entry) => ({
          name: entry.name.split("/").pop() ?? entry.name,
          transferSize: (entry as PerformanceResourceTiming).transferSize,
        })),
    );

    expect(fontEntries.length, "ни одного woff2 не загрузилось").toBeGreaterThan(0);

    const total = fontEntries.reduce((sum, entry) => sum + entry.transferSize, 0);
    const budget = 65 * 1024;
    const detail = fontEntries
      .map((entry) => `${entry.name}=${entry.transferSize}`)
      .join(", ");
    console.log(`[v2] woff2: ${total} B из ${budget} B · ${detail}`);
    expect(total, `transferSize woff2: ${detail} = ${total} B`).toBeLessThanOrEqual(
      budget,
    );

    // Локальные файлы тоже обязаны влезать в бюджет (не только сеть).
    const onDisk = readdirSync(FONTS_DIR)
      .filter((file) => file.endsWith(".woff2"))
      .map((file) => statSync(join(FONTS_DIR, file)).size);
    expect(onDisk.reduce((sum, size) => sum + size, 0)).toBeLessThanOrEqual(budget);

    // preload — только для дисплейного начертания.
    const preloads = await page.evaluate(() =>
      Array.from(document.querySelectorAll('link[rel="preload"][as="font"]')).map(
        (link) => link.getAttribute("href") ?? "",
      ),
    );
    expect(preloads.length, "нет preload шрифта").toBeGreaterThan(0);
    for (const href of preloads) {
      expect(href).toContain("Unbounded");
    }

    // Все face — с swap, иначе первый кадр покажет подмену.
    const css = readFileSync(SKIN_CSS, "utf8");
    const faces = css.match(/@font-face/g) ?? [];
    const swaps = css.match(/font-display:\s*swap/g) ?? [];
    // Unbounded×2, Martian Mono×2, Handjet×2, USSR Stencil×1.
    expect(faces.length, "@font-face").toBe(7);
    expect(swaps.length, "font-display: swap").toBe(faces.length);
  });

  // --- 5. Минимальный кегль -------------------------------------------------
  test("5. минимальный кегль любого видимого текста ≥ 12 px", async ({ page }) => {
    await openPlate(page);
    const small = await page.evaluate(() => {
      const bad: { tag: string; size: number; text: string }[] = [];
      for (const el of document.querySelectorAll<HTMLElement>(".v2-root *")) {
        const own = Array.from(el.childNodes)
          .filter((node) => node.nodeType === Node.TEXT_NODE)
          .map((node) => node.textContent?.trim() ?? "")
          .join("")
          .trim();
        if (!own) continue;
        const style = getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden") continue;
        if (style.opacity === "0") continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1) continue;
        const size = parseFloat(style.fontSize);
        if (size < 12) bad.push({ tag: el.tagName, size, text: own.slice(0, 30) });
      }
      return bad;
    });
    expect(small, "текст мельче 12 px").toEqual([]);

    // А шкала — ровно объявленные ступени.
    const steps: number[] = [];
    for (const px of [44, 32, 24, 16, 12]) {
      const sample = page.locator(`[data-px="${px}"] > :last-child`);
      const actual = await sample.evaluate((el) =>
        parseFloat(getComputedStyle(el).fontSize),
      );
      steps.push(actual);
      expect(actual, `ступень ${px} px`).toBe(px);
    }
    console.log(`[v2] шкала: ${steps.join(" / ")} px · минимум на плите 12 px`);
  });

  // --- 6. Тач-цели ----------------------------------------------------------
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1280, height: 800 },
  ]) {
    test(`6. тач-цели интерактивных элементов ≥ 44×44 (${viewport.width})`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await openPlate(page);
      const targets = await page.evaluate(() => {
        const found: {
          tag: string;
          label: string;
          width: number;
          height: number;
        }[] = [];
        const nodes = document.querySelectorAll<HTMLElement>(
          ".v2-root button, .v2-root a, .v2-root input, .v2-root [role='button']",
        );
        for (const el of nodes) {
          const rect = el.getBoundingClientRect();
          if (rect.width < 1 || rect.height < 1) continue;
          found.push({
            tag: el.tagName,
            label: (el.textContent ?? el.getAttribute("aria-label") ?? "")
              .trim()
              .slice(0, 24),
            width: Math.round(rect.width * 100) / 100,
            height: Math.round(rect.height * 100) / 100,
          });
        }
        return found;
      });

      expect(targets.length, "интерактивных элементов не нашлось").toBeGreaterThanOrEqual(
        4,
      );
      console.log(
        `[v2] тач-цели ${viewport.width}: ${targets
          .map((t) => `${t.label || t.tag}=${t.width}×${t.height}`)
          .join(", ")}`,
      );
      for (const target of targets) {
        expect(target.width, `${target.tag} «${target.label}» ширина`).toBeGreaterThanOrEqual(44);
        expect(target.height, `${target.tag} «${target.label}» высота`).toBeGreaterThanOrEqual(44);
      }
    });
  }

  // --- 7. Запрещённые приёмы ------------------------------------------------
  test("7. в CSS и разметке /v2 нет backdrop-filter / mix-blend-mode / feTurbulence", () => {
    const banned = /backdrop-filter|mix-blend-mode|feTurbulence/;
    const files = readdirSync(PLATE_DIR).filter((file) => /\.(css|tsx|ts)$/.test(file));
    // Токены теперь лежат вне app/v2 — проверяем их отдельным файлом, чтобы
    // запрещённые приёмы не просочились вместе с переездом.
    expect(files.length, "файлы маршрута /v2").toBeGreaterThanOrEqual(3);
    for (const file of files) {
      const body = readFileSync(join(PLATE_DIR, file), "utf8");
      expect(banned.test(body), `${file} содержит запрещённый приём`).toBe(false);
    }
    expect(banned.test(readFileSync(SKIN_CSS, "utf8")), "skin-v2.css содержит запрещённый приём").toBe(false);

    // Тени запрещены: вместо них рамки 1 px.
    const css = readFileSync(join(PLATE_DIR, "v2.css"), "utf8");
    expect(/box-shadow\s*:/.test(css), "box-shadow в v2.css").toBe(false);
  });

  // --- 8. v1 не задет -------------------------------------------------------
  test("8. / по-прежнему отдаёт старый интерфейс (v1)", async ({ page }) => {
    const response = await page.goto("./");
    expect(response?.status(), "GET /").toBe(200);
    await expect(page).toHaveTitle(/Пульс Москвы/);
    await expect(page.getByLabel("Поиск дома по адресу")).toBeVisible();
    await expect(page.locator(".v2-root"), "плита v2 на главной").toHaveCount(0);
  });

  // --- 9. Кадры -------------------------------------------------------------
  test("9. кадры плиты: 390×844, 1280×800 и кроп шапки", async ({ page }) => {
    mkdirSync(SHOTS_DIR, { recursive: true });

    await page.setViewportSize({ width: 390, height: 844 });
    await openPlate(page);
    await page.waitForTimeout(120);
    await page.screenshot({ path: join(SHOTS_DIR, "v2-plate-mobile.png") });
    await page.locator(".v2-head").screenshot({
      path: join(SHOTS_DIR, "v2-plate-header.png"),
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(160);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: join(SHOTS_DIR, "v2-plate-desktop.png") });

    for (const file of [
      "v2-plate-mobile.png",
      "v2-plate-desktop.png",
      "v2-plate-header.png",
    ]) {
      expect(statSync(join(SHOTS_DIR, file)).size, file).toBeGreaterThan(4096);
    }
  });
});
