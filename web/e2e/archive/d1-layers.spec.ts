// АРХИВ: тесты страницы v1 на корне. Корень отдаёт v2 (03.12.2026). Не запускается, см. docs/DECISIONS.md.
import { mkdirSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import { mockFreshMeta } from "../live-meta";

// D1: на телефоне колонка чипов сворачивается в пилюлю «Слои · N», которая
// раскрывает панель с тремя группами-аккордеонами. На десктопе колонка
// прежняя — это отдельная страховка в конце файла.
//
// Кадры для владельца (web/shots/ в .gitignore) снимаются здесь же, чтобы
// отчёт и скриншоты были из одного прогона: d1-collapsed.png и d1-open.png.

const MOBILE = { width: 390, height: 844 };
const PANEL = "[data-layers-panel]";
const PILL = "[data-layers-pill]";
const CHIP = "[data-layer-chip]";
const GROUP = "[data-layers-group]";
const GROUP_BODY = (key: string) => `[data-layers-group-body="${key}"]`;

type Box = { x: number; y: number; width: number; height: number };

async function gotoMobile(page: Page) {
  await mockFreshMeta(page);
  await page.goto("./");
  const pill = page.locator(PILL);
  await expect(pill).toBeVisible();
  return pill;
}

/** Пересечение двух прямоугольников: min(bottoms)-max(tops) и min(rights)-max(lefts). */
function overlap(panel: Box, other: Box) {
  const vertical =
    Math.min(panel.y + panel.height, other.y + other.height) -
    Math.max(panel.y, other.y);
  const horizontal =
    Math.min(panel.x + panel.width, other.x + other.width) -
    Math.max(panel.x, other.x);
  // Прямоугольники пересекаются, только если положительны обе оси.
  return { vertical, horizontal, amount: Math.min(vertical, horizontal) };
}

async function boxOf(page: Page, selector: string): Promise<Box> {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`нет габаритов у ${selector}`);
  return box;
}

/** Пять замеров контейнера подряд: морф должен дать ≥3 разных размера. */
async function sampleSizes(page: Page): Promise<string[]> {
  const sizes: string[] = [];
  for (let index = 0; index < 5; index += 1) {
    const box = await page.locator(PANEL).boundingBox();
    if (!box) throw new Error("панель исчезла во время морфа");
    sizes.push(`${Math.round(box.width)}×${Math.round(box.height)}`);
    if (index < 4) await page.waitForTimeout(70);
  }
  return sizes;
}

test.describe("D1: мобильная панель слоёв", () => {
  test.use({ viewport: MOBILE });

  test("свёрнуто: 0 видимых чипов, пилюля ≤180×48, счётчик включённых", async ({
    page,
  }) => {
    const pill = await gotoMobile(page);

    await expect(page.locator(CHIP + ":visible")).toHaveCount(0);
    await expect(pill).toHaveAttribute("aria-expanded", "false");
    const box = await pill.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeLessThanOrEqual(180);
    expect(box!.height).toBeLessThanOrEqual(48);
    // По умолчанию включены 6 слоёв (погода + 5 городских), как в макете.
    await expect(pill).toContainText("Слои · 6");

    mkdirSync("shots", { recursive: true });
    await page.screenshot({ path: "shots/d1-collapsed.png" });
  });

  test("тап: раскрыта ровно одна группа и виден хотя бы один чип", async ({
    page,
  }) => {
    const pill = await gotoMobile(page);
    await pill.click();

    await expect(page.locator(PANEL)).toHaveAttribute("data-state", "open");
    await expect(page.locator(GROUP + '[aria-expanded="true"]')).toHaveCount(1);
    const visible = await page.locator(CHIP + ":visible").count();
    expect(visible).toBeGreaterThanOrEqual(1);
    await expect(pill).toHaveAttribute("aria-expanded", "true");

    // Кадр открытой панели — после окончания морфа.
    await page.waitForTimeout(400);
    await page.screenshot({ path: "shots/d1-open.png" });
  });

  test("аккордеон: вторая группа закрывает первую, её тело скрыто", async ({
    page,
  }) => {
    const pill = await gotoMobile(page);
    await pill.click();
    await expect(page.locator(GROUP + '[aria-expanded="true"]')).toHaveCount(1);
    const first = await page
      .locator(GROUP + '[aria-expanded="true"]')
      .getAttribute("data-layers-group");
    if (!first) throw new Error("первая группа не раскрылась");

    await page.locator(GROUP + '[data-layers-group="city"]').click();

    await expect(page.locator(GROUP + '[aria-expanded="true"]')).toHaveCount(1);
    await expect(
      page.locator(GROUP + '[data-layers-group="city"]'),
    ).toHaveAttribute("aria-expanded", "true");
    if (first !== "city") {
      await expect(page.locator(GROUP_BODY(first))).toBeHidden();
    }
    await expect(page.locator(GROUP_BODY("city"))).toBeVisible();

    // Повторный тап по заголовку закрывает группу: открытых — ноль.
    await page.locator(GROUP + '[data-layers-group="city"]').click();
    await expect(page.locator(GROUP + '[aria-expanded="true"]')).toHaveCount(0);
    await expect(page.locator(CHIP + ":visible")).toHaveCount(0);
  });

  test("в раскрытом виде панель не пересекает поиск, слайдер и атрибуцию", async ({
    page,
  }) => {
    const pill = await gotoMobile(page);
    await pill.click();
    await page.waitForTimeout(400);

    const panel = await boxOf(page, PANEL);
    const targets = {
      поиск: "input[aria-label='Поиск дома по адресу']",
      слайдер: '[role="slider"]',
      "плашка атрибуции": '[data-attribution-plate="1"]',
      "футер атрибуции": '[data-attribution-footer="1"]',
    } as const;

    for (const [label, selector] of Object.entries(targets)) {
      await expect(page.locator(selector).first()).toBeVisible();
      const other = await boxOf(page, selector);
      const { vertical, horizontal, amount } = overlap(panel, other);
      expect(
        amount,
        `${label}: вертикаль ${vertical.toFixed(1)}, горизонталь ${horizontal.toFixed(1)}`,
      ).toBeLessThanOrEqual(0);
    }
  });

  test("морф геометрией: ≥3 разных размера за 400 мс, финал стабилен", async ({
    page,
  }) => {
    const pill = await gotoMobile(page);
    // Замер внутри страницы: сбор по кадрам сразу после тапа. Внешние вызовы
    // boxOf() — это round-trip на каждое измерение, за 300 мс анимация успевает
    // закончиться, и тест видит только финальный размер (так и падало: все
    // пять замеров «300×212»). Сбор начинается сразу после тапа, поэтому
    // попадает в окно перехода.
    await pill.click();
    const sizes = await page.evaluate(async () => {
      const element = document.querySelector('[data-layers-panel="1"]');
      const sizes: string[] = [];
      if (!element) return sizes;
      const startedAt = performance.now();
      await new Promise<void>((resolve) => {
        const step = () => {
          const rect = element.getBoundingClientRect();
          sizes.push(
            `${Math.round(rect.width)}x${Math.round(rect.height)}`,
          );
          if (performance.now() - startedAt < 400) requestAnimationFrame(step);
          else resolve();
        };
        requestAnimationFrame(step);
      });
      return sizes;
    });
    expect(
      new Set(sizes).size,
      `размеры: ${sizes.join(", ")}`,
    ).toBeGreaterThanOrEqual(3);

    await page.waitForTimeout(200);
    const finalFirst = await boxOf(page, PANEL);
    await page.waitForTimeout(120);
    const finalSecond = await boxOf(page, PANEL);
    expect(Math.round(finalFirst.width)).toBe(Math.round(finalSecond.width));
    expect(Math.round(finalFirst.height)).toBe(Math.round(finalSecond.height));
  });

  test("prefers-reduced-motion: reduce — раскрытие без промежуточных размеров", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const pill = await gotoMobile(page);
    await pill.click();
    await page.waitForTimeout(50);
    const sizes = await sampleSizes(page);
    expect(
      new Set(sizes).size,
      `размеры: ${sizes.join(", ")}`,
    ).toBeLessThanOrEqual(1);
  });

  test("закрытие: повторный тап, Escape и клик вне панели; фокус на пилюле", async ({
    page,
  }) => {
    const pill = await gotoMobile(page);

    // Повторный тап по пилюле.
    await pill.click();
    await expect(page.locator(PANEL)).toHaveAttribute("data-state", "open");
    await pill.click();
    await expect(page.locator(PANEL)).toHaveAttribute("data-state", "closed");
    await expect(pill).toBeFocused();

    // Escape.
    await pill.click();
    await expect(page.locator(PANEL)).toHaveAttribute("data-state", "open");
    await page.keyboard.press("Escape");
    await expect(page.locator(PANEL)).toHaveAttribute("data-state", "closed");
    await expect(pill).toBeFocused();

    // Клик вне панели — по пустому месту карты.
    await pill.click();
    await expect(page.locator(PANEL)).toHaveAttribute("data-state", "open");
    await page.mouse.click(360, 620);
    await expect(page.locator(PANEL)).toHaveAttribute("data-state", "closed");
    await expect(pill).toBeFocused();
  });
});

test("D1: десктоп 1280×720 — прежняя колонка из 10 чипов, пилюли нет", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await mockFreshMeta(page);
  await page.goto("./");

  await expect(page.locator(PILL)).toHaveCount(0);
  await expect(page.locator(PANEL)).toHaveCount(0);
  await expect(page.locator(CHIP + ":visible")).toHaveCount(10);
});
