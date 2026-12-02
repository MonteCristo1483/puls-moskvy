import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";

// Приёмка дефекта docs/NOW.md:55 — «кнопка „Сейчас“ в 20:00 пустая, белый
// прямоугольник без текста».
//
// Кнопка стоит в служебном футере, а футер — «хром»: днём чёрный (вариант C),
// ночью бумажный (`data-scene-tone="dark"`). Замер — по computed цветам, оба
// состояния хрома и живой режим после нажатия. Тач-цель 44×44 не проверяем
// «на глаз»: height/width из getBoundingClientRect.

const SHOTS_DIR = join(process.cwd(), "shots", "now-button");
const MIN_CONTRAST = 4.5;

type Rgb = [number, number, number];

// --- WCAG 2.x: своя формула, проверка не зависит от страницы. --------------
function channel(value: number): number {
  const v = value / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function parseRgb(css: string): Rgb {
  const match = /rgba?\(([^)]+)\)/.exec(css);
  if (!match) throw new Error(`не rgb(): ${css}`);
  const parts = match[1].split(",").map((part) => Number.parseFloat(part.trim()));
  return [parts[0], parts[1], parts[2]];
}

function contrast(a: Rgb, b: Rgb): number {
  const la = 0.2126 * channel(a[0]) + 0.7152 * channel(a[1]) + 0.0722 * channel(a[2]);
  const lb = 0.2126 * channel(b[0]) + 0.7152 * channel(b[1]) + 0.0722 * channel(b[2]);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

type NowLook = {
  text: string;
  tone: string | null;
  pressed: string | null;
  color: string;
  background: string;
  borderColor: string;
  footerBackground: string;
  width: number;
  height: number;
};

/** Цвета и размеры кнопки «Сейчас» с ожиданием конца перехода хрома (240 мс). */
async function lookAtNow(page: Page): Promise<NowLook> {
  // Переход хрома — 240 мс; ждём, пока computed цвета перестанут меняться,
  // иначе замер попадает в середину перехода.
  let previous = "";
  for (let attempt = 0; attempt < 12; attempt += 1) {
    await page.waitForTimeout(120);
    const sample = await page.evaluate(() => {
      const button = document.querySelector<HTMLElement>("[data-v2-now]");
      if (!button) return "";
      const style = getComputedStyle(button);
      return `${style.color}|${style.backgroundColor}`;
    });
    if (sample && sample === previous) break;
    previous = sample;
  }
  return page.evaluate(() => {
    const button = document.querySelector<HTMLElement>("[data-v2-now]");
    if (!button) throw new Error("кнопка «Сейчас» не найдена");
    const footer = button.closest(".service-footer");
    const style = getComputedStyle(button);
    const box = button.getBoundingClientRect();
    return {
      text: (button.textContent ?? "").trim(),
      tone: document.querySelector(".v2app")?.getAttribute("data-scene-tone") ?? null,
      pressed: button.getAttribute("aria-pressed"),
      color: style.color,
      background: style.backgroundColor,
      borderColor: style.borderTopColor,
      footerBackground: footer ? getComputedStyle(footer).backgroundColor : "",
      width: box.width,
      height: box.height,
    };
  });
}

/**
 * Ставит время шкалой таймлайна: указатель в начало полосы, затем к нужному
 * часу (приём тот же, что в v2-scene3d-time.spec.ts:515). `+0.15` часа —
 * запас от границы: `applyClientX` округляет `Math.round(ratio × 24)`, и на
 * точной границе пиксель может уехать в соседний час.
 */
async function dragClockTo(page: Page, hour: number): Promise<void> {
  const slider = page.locator("[data-v2-timeline-slider]");
  const box = await slider.boundingBox();
  if (!box) throw new Error("шкала таймлайна не найдена");
  const y = box.y + box.height / 2;
  const target = box.x + (box.width * (hour + 0.15)) / 24;
  await page.mouse.move(box.x + 4, y);
  await page.mouse.down();
  await page.mouse.move(target, y, { steps: 6 });
  await page.mouse.up();
}

test.describe("v2 · кнопка «Сейчас»: текст, контраст, тач-цель", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("1. ?t=13:00: текст «Сейчас» читается, контраст ≥ 4,5:1", async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto("v2/app/?t=13:00");
    const now = page.locator("[data-v2-now]");
    await expect(now).toBeVisible();
    await expect(now).toHaveText("Сейчас");
    // 13:00 — дневная сцена: хром варианта C, шапка и футер чёрные.
    await expect(page.locator(".v2app")).toHaveAttribute("data-scene-tone", "light");

    const look = await lookAtNow(page);
    const ratio = contrast(parseRgb(look.color), parseRgb(look.background));
    console.log(
      `[now] 13:00 обычное: ${look.color} на ${look.background} — ${ratio.toFixed(2)}:1`,
    );
    expect(look.text, "подпись не изменилась").toBe("Сейчас");
    expect(look.pressed, "фиксированное время — кнопка не нажата").toBe("false");
    expect(ratio, "контраст текста в дневном хроме").toBeGreaterThanOrEqual(MIN_CONTRAST);
    // Текст обязан отличаться от фона кнопки, а не только от футера.
    expect(look.color, "цвет текста").not.toBe(look.background);

    mkdirSync(SHOTS_DIR, { recursive: true });
    await page.screenshot({ path: join(SHOTS_DIR, "now-13.png") });
    expect(statSync(join(SHOTS_DIR, "now-13.png")).size, "кадр 13:00").toBeGreaterThan(10_000);

    // 4-я комбинация протокола: нажатое состояние, вход из 13:00. Клик уводит
    // в живой режим, а он снимает `data-scene-tone` — хром снова дневной
    // (вариант C), поэтому нажатая кнопка здесь на чёрном футере.
    await now.click();
    await expect(page).not.toHaveURL(/[?&]t=/);
    const pressed = await lookAtNow(page);
    const pressedRatio = contrast(parseRgb(pressed.color), parseRgb(pressed.background));
    console.log(
      `[now] 13:00 нажатое: ${pressed.color} на ${pressed.background} — ${pressedRatio.toFixed(2)}:1`,
    );
    expect(pressedRatio, "контраст нажатой после 13:00").toBeGreaterThanOrEqual(
      MIN_CONTRAST,
    );
    expect(pressed.background, "нажатая без заливки: фон как у футера").toBe(
      pressed.footerBackground,
    );
  });

  test("2. ?t=20:00: текст «Сейчас» читается, контраст ≥ 4,5:1", async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto("v2/app/?t=20:00");
    const now = page.locator("[data-v2-now]");
    await expect(now).toBeVisible();
    await expect(now).toHaveText("Сейчас");
    // 20:00 — ночная сцена: хром инвертирован, футер бумажный.
    await expect(page.locator(".v2app")).toHaveAttribute("data-scene-tone", "dark");

    const look = await lookAtNow(page);
    const ratio = contrast(parseRgb(look.color), parseRgb(look.background));
    console.log(
      `[now] 20:00 обычное: ${look.color} на ${look.background} — ${ratio.toFixed(2)}:1`,
    );
    expect(look.text, "подпись не изменилась").toBe("Сейчас");
    expect(ratio, "контраст текста в ночном хроме").toBeGreaterThanOrEqual(MIN_CONTRAST);

    mkdirSync(SHOTS_DIR, { recursive: true });
    await page.screenshot({ path: join(SHOTS_DIR, "now-20.png") });
    expect(statSync(join(SHOTS_DIR, "now-20.png")).size, "кадр 20:00").toBeGreaterThan(10_000);
  });

  test("3. тач-цель: высота 44, ширина ≥ 44", async ({ page }) => {
    await page.goto("v2/app/?t=13:00");
    const now = page.locator("[data-v2-now]");
    await expect(now).toBeVisible();

    const look = await lookAtNow(page);
    console.log(`[now] размер: ${look.width.toFixed(1)}×${look.height.toFixed(1)} px`);
    expect(look.height, "высота кнопки").toBe(44);
    expect(look.width, "ширина кнопки").toBeGreaterThanOrEqual(44);
  });

  test("4. клик: ?t= уходит, кнопка нажата, контраст нажатого ≥ 4,5:1", async ({ page }) => {
    await page.goto("v2/app/?t=20:00");
    const now = page.locator("[data-v2-now]");
    await expect(now).toHaveAttribute("aria-pressed", "false");
    const before = await lookAtNow(page);

    await now.click();
    await expect(page).not.toHaveURL(/[?&]t=/);
    await expect(now).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("[data-v2-timeline]")).toHaveAttribute(
      "data-v2-timeline-mode",
      "live",
    );

    const after = await lookAtNow(page);
    const ratio = contrast(parseRgb(after.color), parseRgb(after.background));
    console.log(
      `[now] нажатое (живой режим): ${after.color} на ${after.background} — ${ratio.toFixed(2)}:1` +
        `; было ${before.background}`,
    );
    expect(after.text, "подпись не изменилась").toBe("Сейчас");
    expect(ratio, "контраст нажатой кнопки").toBeGreaterThanOrEqual(MIN_CONTRAST);
    // Состояние отличается не только цветом текста: заливка инвертирована —
    // нажатая кнопка «пустая» (фон = фон футера), обычная залита цветом хрома.
    expect(before.background, "обычная залита, не как футер").not.toBe(
      before.footerBackground,
    );
    expect(after.background, "нажатая без заливки: фон как у футера").toBe(
      after.footerBackground,
    );
    expect(after.borderColor, "рамка нажатой = цвет текста").toBe(after.color);

    mkdirSync(SHOTS_DIR, { recursive: true });
    await page.screenshot({ path: join(SHOTS_DIR, "now-pressed.png") });
  });

  // Дефект с прода: страница открыта днём (фиксированное время — то же
  // состояние, что после драга), время уводят в ночь, хром инвертируется, а
  // после возврата на день кнопка оставалась светлой плашкой без текста.
  // Проверяем именно обратный переход, а не только «день» и «ночь» по
  // отдельности: он и был сломан.
  test("5. день → ночь → день: после возврата текст «Сейчас» читается", async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto("v2/app/?t=10:14");
    const now = page.locator("[data-v2-now]");
    const app = page.locator(".v2app");
    const timeline = page.locator("[data-v2-timeline]");
    await expect(now).toBeVisible();
    await expect(now).toHaveText("Сейчас");
    // 10:14 днём — светлый хром, кнопка не нажата (фиксированное время).
    await expect(app).toHaveAttribute("data-scene-tone", "light");
    await expect(now).toHaveAttribute("aria-pressed", "false");
    const start = await lookAtNow(page);

    // Ночь: тянем шкалу на 02:00 — хром обязан стать ночным.
    await dragClockTo(page, 2);
    await expect(timeline).toHaveAttribute("data-v2-timeline-value", "02:00");
    await expect(app).toHaveAttribute("data-scene-tone", "dark");
    const night = await lookAtNow(page);
    const nightRatio = contrast(parseRgb(night.color), parseRgb(night.background));
    console.log(
      `[now] ночь (02:00): ${night.color} на ${night.background} — ${nightRatio.toFixed(2)}:1`,
    );
    expect(nightRatio, "контраст в ночном хроме").toBeGreaterThanOrEqual(MIN_CONTRAST);

    // День: возвращаем шкалу на 10:00 — тот самый обратный переход с прода.
    await dragClockTo(page, 10);
    await expect(timeline).toHaveAttribute("data-v2-timeline-value", "10:00");
    await expect(app).toHaveAttribute("data-scene-tone", "light");
    const look = await lookAtNow(page);
    const ratio = contrast(parseRgb(look.color), parseRgb(look.background));
    console.log(
      `[now] обратно в день (10:00): ${look.color} на ${look.background} — ${ratio.toFixed(2)}:1`,
    );
    expect(look.text, "подпись не изменилась").toBe("Сейчас");
    expect(look.pressed, "фиксированное время — кнопка не нажата").toBe("false");
    expect(look.color, "цвет текста не равен фону (не 1:1)").not.toBe(look.background);
    expect(ratio, "контраст после возврата в день").toBeGreaterThanOrEqual(MIN_CONTRAST);
    // Возврат — это ровно исходное состояние, а не «похожий» день.
    expect(look.color, "цвет текста как до ухода в ночь").toBe(start.color);
    expect(look.background, "заливка как до ухода в ночь").toBe(start.background);

    mkdirSync(SHOTS_DIR, { recursive: true });
    await page.screenshot({ path: join(SHOTS_DIR, "now-back-to-day.png") });
    expect(
      statSync(join(SHOTS_DIR, "now-back-to-day.png")).size,
      "кадр после возврата в день",
    ).toBeGreaterThan(10_000);
  });
});
