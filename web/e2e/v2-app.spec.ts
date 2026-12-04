import { test, expect, type Page } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

// Приёмка P3.1b — первого экрана v2 (структура A) на настоящем движке v1.
//
// Всё числом, а не на глаз:
//   · маршрут /v2/app/ отдаётся, чром совпадает с размерами A (8 / 40 / 44 /
//     56 / 64 / 55 %), карточка — лист 464 px с id="building-sheet";
//   · карта нарисовала тайлы: queryRenderedFeatures у настоящего MapLibre;
//   · поиск 44 → поле 44 + ≤3 подсказки по 44, выбор открывает карточку;
//   · слой «Маршруты» реально включает слои движка (не имитация);
//   · 390×844 без прокрутки, тач ≥44, кегль ≥12, контраст по WCAG, кислота
//     ≤5 % кадра, свой JS маршрута ≤250 КБ gzip;
//   · кадры 390×844 (DPR 2) и десктоп 1440×900 в web/shots.

const SHOTS_DIR = join(process.cwd(), "shots");
const WEB_ROOT = process.cwd();
const BUILDING_ID = 84742766; // дом из трёх районов — тот же, что в S8.

type MapWin = {
  __map?: {
    loaded: () => boolean;
    areTilesLoaded: () => boolean;
    queryRenderedFeatures: (o?: unknown) => unknown[];
    getLayer: (id: string) => unknown;
    getLayoutProperty: (id: string, prop: string) => unknown;
  };
};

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

// Токены брифа: независимая копия, чтобы проверять значения, а не страницу.
const TOKENS = {
  bg: "#0B0B0C",
  panel: "#121214",
  line: "#2E2E30",
  paper: "#F2F1EC",
  ink: "#0B0B0C",
  muted: "#8F8F91",
  acid: "#C9E52E",
} as const;

/** Ждём именно отрисованный кадр настоящей карты. */
async function waitForMap(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const map = (window as unknown as MapWin).__map;
      return Boolean(map && map.loaded() && map.areTilesLoaded());
    },
    { timeout: 90_000 },
  );
}

async function renderedCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const map = (window as unknown as MapWin).__map;
    if (!map) return 0;
    try {
      return map.queryRenderedFeatures().length;
    } catch {
      return 0;
    }
  });
}

/** Доля пикселей в пределах ±12 по каналам от #C9E52E (CANON). Отдаём Buffer PNG. */
async function acidShare(page: Page, png: Buffer): Promise<number> {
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
    let hit = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (
        Math.abs(data[i] - 0xc9) <= 12 &&
        Math.abs(data[i + 1] - 0xe5) <= 12 &&
        Math.abs(data[i + 2] - 0x2e) <= 12
      ) {
        hit += 1;
      }
    }
    return (hit / (canvas.width * canvas.height)) * 100;
  }, png.toString("base64"));
}

test.describe("v2 · первый экран (app)", () => {
  test("1. /v2/app/ отдаётся, чром и размеры A на месте", async ({ page, baseURL }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      const text = message.text();
      const url = message.location().url ?? "";
      // Чужой хост (погода Open-Meteo) может ответить 503 — это внешняя
      // зависимость, и браузер пишет такую ошибку сам, без участия нашего кода.
      // Свои ресурсы (включая 500/503 от нашего сервера) и любые JS-исключения
      // по-прежнему валят тест: смысл проверки «нет ошибок нашей страницы»
      // сохранён, ослаблено только внешнее.
      const foreignResource =
        text.startsWith("Failed to load resource") &&
        url !== "" &&
        !url.startsWith(baseURL ?? "\u0000");
      if (foreignResource) return;
      errors.push(url ? `${text} [${url}]` : text);
    });

    await page.setViewportSize({ width: 390, height: 844 });
    const response = await page.goto("v2/app/?scene=2d");
    expect(response?.status(), "GET /v2/app/").toBe(200);
    await expect(page).toHaveTitle(/PULS-MSK · V2 · APP/);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      /noindex/,
    );

    // Жёлто-чёрная hazard-лента — 8 px по верхней кромке, под островами.
    await expect(page.locator("[data-v2-hazard]")).toHaveCSS("height", "8px");
    // Верхняя строка по схеме владельца: ink-плашка бренда 290×44 вместо
    // прежней полосы 40 px (схема — shots/brand-row2, тест 1 v2-telemetry-panel).
    const plate = await page.locator("[data-v2-brand-plate]").boundingBox();
    expect(plate?.width, "плашка бренда, ширина").toBe(290);
    expect(plate?.height, "плашка бренда, высота").toBe(44);
    // Блок 3: футер — остров 4 (тики 8 + таймлайн 64 + строка 44 + рамки).
    await expect(page.locator("[data-v2-dock]")).toHaveCSS("height", "118px");
    await expect(page.locator("[data-v2-timeline]")).toHaveCSS("height", "64px");

    // Поиск 44×44 справа сверху.
    const search = await page.locator("[data-v2-search-toggle]").boundingBox();
    expect(search?.width, "поиск, ширина").toBe(44);
    expect(search?.height, "поиск, высота").toBe(44);

    // Пилюля «Слои · 5» — 44 px (Блок 3: пять слоёв, инфраструктура — отдельно).
    await expect(page.locator("[data-v2-layers-pill]")).toContainText("Слои · 5");
    const pill = await page.locator("[data-v2-layers-pill]").boundingBox();
    expect(pill?.height, "пилюля, высота").toBe(44);

    // Бренд 14 px, лицензия — 12 px.
    await expect(page.locator(".v2app-brand")).toHaveCSS("font-size", "14px");
    await expect(page.locator(".v2app-license")).toHaveCSS("font-size", "12px");

    // Карточка-лист существует сразу (движок считает по ней padding flyTo).
    await expect(page.locator("#building-sheet")).toHaveCount(1);
    await expect(page.locator("#building-sheet")).toHaveAttribute(
      "data-sheet",
      "closed",
    );

    await waitForMap(page);
    expect(errors, "ошибки в консоли страницы").toEqual([]);
  });

  test("2. карта настоящая: тайлы и дома в кадре", async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("v2/app/?scene=2d");
    await waitForMap(page);
    await expect
      .poll(() => renderedCount(page), {
        timeout: 45_000,
        message: "карта не нарисовала ни одного объекта",
      })
      .toBeGreaterThan(50);
    const total = await renderedCount(page);
    const buildings = await page.evaluate(() => {
      const map = (window as unknown as MapWin).__map;
      if (!map) return 0;
      try {
        return map.queryRenderedFeatures({ layers: ["buildings"] }).length;
      } catch {
        return 0;
      }
    });
    console.log(`[v2app] в кадре объектов ${total}, домов ${buildings}`);
    expect(total, "объектов в кадре").toBeGreaterThan(50);
    expect(buildings, "домов в кадре").toBeGreaterThan(10);
  });

  test("3. поиск: 44 → 44 + ≤3 подсказки по 44, выбор открывает карточку", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("v2/app/?scene=2d");
    await waitForMap(page);

    await page.locator("[data-v2-search-toggle]").click();
    const field = page.locator(".v2app-search__field");
    await expect(field).toBeVisible();
    const fieldBox = await field.boundingBox();
    expect(fieldBox?.height, "поле поиска").toBe(44);

    await page.locator("[data-v2-search-input]").fill("улица");
    await expect
      .poll(() => page.locator("[data-v2-suggestion]").count(), {
        timeout: 45_000,
        message: "подсказки не появились",
      })
      .toBeGreaterThan(0);

    const suggestions = page.locator("[data-v2-suggestion]");
    const count = await suggestions.count();
    console.log(`[v2app] подсказок ${count}`);
    expect(count, "подсказок").toBeLessThanOrEqual(3);
    for (let i = 0; i < count; i += 1) {
      const suggestion = suggestions.nth(i);
      await expect(suggestion).toBeVisible();
      await expect(suggestion).toHaveCSS("height", "44px");
    }

    // Выбор подсказки — тот же путь, что клик по дому: карточка открывается.
    await suggestions.first().click();
    await expect(page.locator("#building-sheet")).toHaveAttribute(
      "data-sheet",
      "open",
      { timeout: 60_000 },
    );
    await expect(page).toHaveURL(/building=\d+/);
  });

  test("4. слои: 0 строк свёрнуто (телефон), 5 строк плоским списком, строки 44", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("v2/app/?scene=2d");
    await waitForMap(page);

    // Свёрнуто: ни одной видимой строки. Аккордеона больше нет (Блок 3).
    await expect(page.locator("[data-v2-chip]:visible")).toHaveCount(0);

    await page.locator("[data-v2-layers-pill]").click();
    const panel = page.locator("[data-v2-layers-panel]");
    await expect(panel).toBeVisible();

    // Пять строк: погода, стройки, инфраструктура, маршруты, тени.
    await expect(page.locator("[data-v2-chip]")).toHaveCount(5);
    for (const title of [
      "Погода и ветер",
      "Стройки и работы",
      "Инфраструктура",
      "Маршруты",
      "Тени и пыль",
    ]) {
      await expect(panel.getByRole("switch", { name: title })).toHaveCount(1);
    }

    // Строки — 44 px, включение настоящее: ключ «routes» гасит/зажигает
    // слои маршрутов в движке (engine.ts → applyVisibility).
    await expect(page.locator("[data-v2-chip]").first()).toHaveCSS("height", "44px");
    const routes = page.locator("[data-v2-chip='routes']");
    await expect(routes).toBeVisible();
    const routesBox = await routes.boundingBox();
    expect(routesBox?.height, "строка «Маршруты», высота").toBe(44);
    await expect(routes).toHaveAttribute("aria-checked", "false");

    await routes.click();
    await expect(routes).toHaveAttribute("aria-checked", "true");
    await page.waitForFunction(
      () => {
        const map = (window as unknown as MapWin).__map;
        if (!map || !map.getLayer("routes-line")) return false;
        return map.getLayoutProperty("routes-line", "visibility") === "visible";
      },
      { timeout: 20_000 },
    );

    // И обратно: выключение тоже доходит до движка.
    await routes.click();
    await expect(routes).toHaveAttribute("aria-checked", "false");
    await page.waitForFunction(
      () => {
        const map = (window as unknown as MapWin).__map;
        if (!map || !map.getLayer("routes-line")) return false;
        return map.getLayoutProperty("routes-line", "visibility") === "none";
      },
      { timeout: 20_000 },
    );
  });

  test("5. карточка: лист 55 % (464 px), id, таб и закрытие 44", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`v2/app/?building=${BUILDING_ID}`);
    await expect(page.locator("#building-sheet")).toHaveAttribute(
      "data-sheet",
      "open",
      { timeout: 90_000 },
    );

    const sheet = page.locator("#building-sheet");
    const box = await sheet.boundingBox();
    console.log(
      `[v2app] лист: ${Math.round(box?.width ?? 0)}×${Math.round(box?.height ?? 0)}`,
    );
    expect(box?.width, "лист, ширина").toBe(390);
    // 55 % от 844 = 464,2 px.
    expect(Math.abs((box?.height ?? 0) - 464)).toBeLessThanOrEqual(2);

    await expect(page.locator("[data-v2-card-tab]")).toHaveText("ОБЪЕКТ · РАБОТЫ");
    const closeBox = await page.locator("[data-v2-card-close]").boundingBox();
    expect(closeBox?.width, "закрытие, ширина").toBe(44);
    expect(closeBox?.height, "закрытие, высота").toBe(44);

    // Адрес — 24 px Unbounded, индекс окружения — 12 px.
    await expect(page.locator("[data-v2-card-address]")).toHaveCSS("font-size", "24px");
    await expect(page.locator("[data-v2-card-score]")).toHaveCSS("font-size", "12px");
    const address = (await page.locator("[data-v2-card-address]").textContent()) ?? "";
    expect(address.trim().length, "адрес в карточке").toBeGreaterThan(3);

    await page.locator("[data-v2-card-close]").click();
    await expect(page.locator("#building-sheet")).toHaveAttribute(
      "data-sheet",
      "closed",
    );
  });

  test("6. таймлайн: 64 px, 24 деления, метка 19:00 кислотой, клавиши и клик", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    // Таймлайн не зависит от сцены: явный 2D, иначе дефолтная 3D-сцена грузит
    // main thread и клик по «Сейчас» не укладывается в таймаут теста.
    await page.goto("v2/app/?scene=2d&t=19:00");
    await expect(page.locator("[data-v2-timeline]")).toHaveCSS("height", "64px");
    await expect(page.locator("[data-v2-tick]")).toHaveCount(24);
    // Подписи каждые 3 часа: 00…21, плюс «24» на правом краю.
    await expect(page.locator("[data-v2-label]")).toHaveCount(8);
    await expect(page.locator("[data-v2-label]").first()).toHaveCSS("font-size", "12px");

    // Метка 19:00 — кислота, на 19/24 шкалы.
    const track = await page.locator(".v2app-timeline__track").boundingBox();
    const thumb = await page.locator("[data-v2-thumb]").boundingBox();
    const center = (thumb?.x ?? 0) + (thumb?.width ?? 0) / 2 - (track?.x ?? 0);
    const expected = ((track?.width ?? 0) * 19) / 24;
    console.log(
      `[v2app] метка 19:00: ${center.toFixed(1)} px из ${expected.toFixed(1)}`,
    );
    expect(Math.abs(center - expected), "положение метки 19:00").toBeLessThanOrEqual(2);
    await expect(page.locator("[data-v2-thumb]")).toHaveCSS(
      "background-color",
      "rgb(201, 229, 46)",
    );
    await expect(page.locator("[data-v2-readout]")).toHaveText("19:00");

    // Клавиши: ←/→ — час, PageUp/PageDown — три, Home/End — края.
    const slider = page.locator("[data-v2-timeline-slider]");
    await slider.focus();
    await slider.press("ArrowRight");
    await expect(page).toHaveURL(/t=20:00/);
    await slider.press("PageDown");
    await expect(page).toHaveURL(/t=17:00/);
    await slider.press("End");
    await expect(page).toHaveURL(/t=23:00/);

    // Клик по левому краю шкалы — полночь.
    await slider.click({ position: { x: 4, y: 22 } });
    await expect(page).toHaveURL(/t=00:00/);

    // «Сейчас» убирает параметр и возвращает живой режим.
    await page.locator("[data-v2-now]").click();
    await expect(page).not.toHaveURL(/t=/);
    await expect(page.locator("[data-v2-timeline]")).toHaveAttribute(
      "data-v2-timeline-mode",
      "live",
    );
  });

  test("7. норма 390×844: без прокрутки, тач ≥44, кегль ≥12, контраст, кислота", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 390, height: 844 });
    // Живой режим (без ?t=) — самый опасный кадр для прокрутки: подпись часа
    // у правого края шкалы и текущее время.
    await page.goto("v2/app/?scene=2d");
    await waitForMap(page);

    // Никакой прокрутки: ни вертикальной, ни горизонтальной.
    const scroll = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      bodyHeight: document.body.scrollHeight,
      scrollWidth: document.documentElement.scrollWidth,
      innerHeight: window.innerHeight,
      innerWidth: window.innerWidth,
    }));
    console.log(
      `[v2app] прокрутка: ${scroll.scrollHeight}/${scroll.innerHeight} px по высоте, ${scroll.scrollWidth}/${scroll.innerWidth} px по ширине`,
    );
    expect(scroll.scrollHeight, "высота документа").toBeLessThanOrEqual(844);
    expect(scroll.bodyHeight, "высота body").toBeLessThanOrEqual(844);
    expect(scroll.scrollWidth, "ширина документа").toBeLessThanOrEqual(390);

    // Тач-цели: иконка поиска, пилюля, «Сейчас», закрытие, шкала, строки.
    const targets = await page.evaluate(() => {
      const heights: Record<string, number> = {};
      const selectors: Record<string, () => Element | null> = {
        search: () => document.querySelector("[data-v2-search-toggle]"),
        pill: () => document.querySelector("[data-v2-layers-pill]"),
        now: () => document.querySelector("[data-v2-now]"),
        close: () => document.querySelector("[data-v2-card-close]"),
        slider: () => document.querySelector("[data-v2-timeline-slider]"),
      };
      for (const [key, pick] of Object.entries(selectors)) {
        const el = pick();
        heights[key] = el ? el.getBoundingClientRect().height : 0;
      }
      return heights;
    });
    console.log(`[v2app] тач: ${JSON.stringify(targets)}`);
    for (const [key, height] of Object.entries(targets)) {
      expect(height, `тач «${key}»`).toBeGreaterThanOrEqual(44);
    }

    // Кегль: у всего видимого текста чрома не меньше 12 px.
    const minFont = await page.evaluate(() => {
      const root = document.querySelector(".v2app");
      if (!root) return 0;
      let min = Number.POSITIVE_INFINITY;
      for (const el of Array.from(root.querySelectorAll("*"))) {
        if (el.children.length > 0) continue; // листья: носители текста
        const text = (el.textContent ?? "").trim();
        if (!text) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        const size = Number.parseFloat(getComputedStyle(el).fontSize);
        if (Number.isFinite(size)) min = Math.min(min, size);
      }
      return min;
    });
    console.log(`[v2app] минимальный кегль: ${minFont} px`);
    expect(minFont, "минимальный кегль").toBeGreaterThanOrEqual(12);

    // Контраст по WCAG — по объявленным токенам, формулой.
    const pairs: [string, string, string][] = [
      ["текст на панели", TOKENS.paper, TOKENS.panel],
      ["вторичный на панели", TOKENS.muted, TOKENS.panel],
      ["вторичный на фоне", TOKENS.muted, TOKENS.bg],
      ["кислота на панели", TOKENS.acid, TOKENS.panel],
      ["чёрный на бумаге", TOKENS.ink, TOKENS.paper],
      ["бумага на чёрном", TOKENS.paper, TOKENS.bg],
    ];
    let worst = Number.POSITIVE_INFINITY;
    for (const [name, fg, bg] of pairs) {
      const value = contrast(fg, bg);
      worst = Math.min(worst, value);
      console.log(`[v2app] контраст «${name}»: ${value.toFixed(2)}:1`);
      expect(value, `контраст «${name}»`).toBeGreaterThanOrEqual(4.5);
    }

    // Кислота ≤ 5 % кадра — по пикселям скриншота.
    const png = await page.screenshot();
    const acid = await acidShare(page, png);
    console.log(
      `[v2app] кислота: ${acid.toFixed(2)} %, контраст минимум ${worst.toFixed(2)}:1`,
    );
    expect(acid, "доля кислоты").toBeLessThanOrEqual(5);
  });

  test("8. свой JS маршрута ≤250 КБ gzip", async () => {
    const html = readFileSync(join(WEB_ROOT, "dist", "v2", "app", "index.html"), "utf8");
    // База — страница без приложения: прототип /v2/map/ (делит с /v2/app/
    // 8 из 10 скриптов: фреймворк и MapLibre). Корень `/` базой быть перестал:
    // он теперь сам v2-app, и разница вырождалась в 0. `/r/` не годится — он
    // не грузит MapLibre, и в «свой JS» попадал бы весь движок (365,7 КБ).
    const baselineHtml = readFileSync(
      join(WEB_ROOT, "dist", "v2", "map", "index.html"),
      "utf8",
    );

    const scripts = (source: string): string[] =>
      Array.from(source.matchAll(/<script[^>]+src="([^"]+\.js)"/g))
        .map((match) => match[1].replace(/^\/puls-moskvy\//, ""))
        .filter((src) => !src.includes("_next/static/chunks/polyfills"));

    const own = scripts(html);
    const shared = new Set(scripts(baselineHtml));
    const routeOnly = own.filter((src) => !shared.has(src));

    const sizeOf = (file: string): number => {
      const path = join(WEB_ROOT, "dist", file);
      if (!existsSync(path)) return 0;
      return gzipSync(readFileSync(path)).length;
    };

    const routeBytes = routeOnly.reduce((sum, src) => sum + sizeOf(src), 0);
    const totalBytes = own.reduce((sum, src) => sum + sizeOf(src), 0);
    console.log(
      `[v2app] JS: чанки маршрута ${(routeBytes / 1024).toFixed(1)} КБ gzip ` +
        `(${routeOnly.length} файлов), весь JS страницы ${(totalBytes / 1024).toFixed(1)} КБ gzip ` +
        `(${own.length} файлов)`,
    );
    expect(routeOnly.length, "свои чанки маршрута").toBeGreaterThan(0);
    expect(routeBytes, "свой JS ≤ 250 КБ gzip").toBeLessThanOrEqual(250 * 1024);
  });

  test.describe("кадры", () => {
    test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

    test("9. кадры 390×844 (DPR 2) и десктоп 1440×900", async ({ page }) => {
      test.setTimeout(300_000);
      mkdirSync(SHOTS_DIR, { recursive: true });

      // default: 19:00 — час из кадра-референса A.
      await page.goto("v2/app/?scene=2d&t=19:00");
      await waitForMap(page);
      await page.waitForTimeout(1500);
      await page.screenshot({ path: join(SHOTS_DIR, "v2-app-default.png") });

      // layers: плоский список из пяти строк (телефон — после открытия пилюли).
      await page.locator("[data-v2-layers-pill]").click();
      await expect(page.locator("[data-v2-layers-panel]")).toBeVisible();
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(SHOTS_DIR, "v2-app-layers.png") });

      // search: поле 44 + подсказки по 44.
      await page.keyboard.press("Escape");
      await page.locator("[data-v2-search-toggle]").click();
      await page.locator("[data-v2-search-input]").fill("улица");
      await expect
        .poll(() => page.locator("[data-v2-suggestion]").count(), { timeout: 45_000 })
        .toBeGreaterThan(0);
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(SHOTS_DIR, "v2-app-search.png") });

      // card: лист 55 % с настоящим домом.
      await page.goto(`v2/app/?scene=2d&building=${BUILDING_ID}`);
      await expect(page.locator("#building-sheet")).toHaveAttribute(
        "data-sheet",
        "open",
        { timeout: 90_000 },
      );
      await page.waitForTimeout(2000);
      await page.screenshot({ path: join(SHOTS_DIR, "v2-app-card.png") });

      // Десктоп 1440×900: рельс слева, карточка 400 справа, таймлайн по низу.
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`v2/app/?scene=2d&t=19:00&building=${BUILDING_ID}`);
      await waitForMap(page);
      await expect(page.locator("#building-sheet")).toHaveAttribute(
        "data-sheet",
        "open",
        { timeout: 90_000 },
      );
      await page.waitForTimeout(2500);
      await page.screenshot({ path: join(SHOTS_DIR, "v2-app-desktop.png") });

      for (const file of [
        "v2-app-default.png",
        "v2-app-layers.png",
        "v2-app-search.png",
        "v2-app-card.png",
        "v2-app-desktop.png",
      ]) {
        const path = join(SHOTS_DIR, file);
        expect(statSync(path).size, `${file} не пустой`).toBeGreaterThan(20_000);
      }
    });
  });
});
