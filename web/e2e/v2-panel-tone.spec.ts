import { test, expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { waitForScene } from "./scene3d-common";

// Приёмка варианта B: тело панели (лист карточки дома) — «утопленная» бумага
// `--paper-sunk: #E8E6DE`, а не тот же --paper, что поле карты. Раньше лист
// сливался с полем (контраст 1,00:1), теперь стык читается: 1,105:1.
//
// Числами проверяем:
//   · computed background-color листа = rgb(232, 230, 222);
//   · контраст пикселя поля у стыка (mode по полосе кадра) к телу листа ≥ 1,09:1;
//   · контраст основного текста (адрес) к фону листа ≥ 4,5:1;
//   · верхняя граница — 1 px ink, не transparent (computed + пиксель).
//
// Карточка открывается тем же deep link, что в v2-scene3d-links.spec.ts
// (`?building=197778744`); `?t=13:00` фиксирует дневную сцену, иначе тон
// зависит от текущего времени суток и тело листа было бы ночным.

const DEEP_LINK_ID = 197778744;
const URL = `v2/app/?scene=3d&t=13:00&building=${DEEP_LINK_ID}`;

const SHOTS_DIR = join(process.cwd(), "shots", "panel-sunk");

/** Тело листа — вариант B владельца. */
const SHEET: [number, number, number] = [232, 230, 222];
const INK: [number, number, number] = [11, 11, 12];

// --- WCAG 2.x по каналам 0–255: своя формула, проверка не зависит от страницы.
function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(rgb: [number, number, number]): number {
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

function contrast(a: [number, number, number], b: [number, number, number]): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function rgb(value: string): [number, number, number] {
  const match = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!match) throw new Error(`не цвет: ${value}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function hex(rgbColor: [number, number, number]): string {
  return `#${rgbColor.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

type Band = {
  /** Самый частый цвет полосы (пиксельно, по data URL кадра). */
  mode: [number, number, number];
  /** Доля этого цвета в полосе, %. */
  share: number;
  /** Топ-5 цветов — для отчёта, если mode окажется не тем. */
  top: { rgb: [number, number, number]; share: number }[];
};

/**
 * Пиксельный замер кадра: mode цвета по горизонтальной полосе.
 * Полоса `[y0, y1)` задаётся в CSS-px и умножается на DPR внутри страницы.
 */
async function bandMode(
  page: Page,
  png: Buffer,
  y0: number,
  y1: number,
): Promise<Band> {
  return page.evaluate(
    async (payload: { b64: string; y0: number; y1: number }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${payload.b64}`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("canvas 2d недоступен");
      ctx.drawImage(img, 0, 0);
      const dpr = window.devicePixelRatio;
      const top = Math.max(0, Math.round(payload.y0 * dpr));
      const bottom = Math.min(canvas.height, Math.round(payload.y1 * dpr));
      const { data } = ctx.getImageData(0, top, canvas.width, bottom - top);
      const counts = new Map<string, number>();
      let total = 0;
      for (let i = 0; i < data.length; i += 4) {
        const key = `${data[i]},${data[i + 1]},${data[i + 2]}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
        total += 1;
      }
      const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
      const toRgb = (key: string): [number, number, number] => {
        const [r, g, b] = key.split(",").map(Number);
        return [r, g, b];
      };
      const [first] = sorted;
      if (!first) throw new Error("полоса кадра пустая");
      return {
        mode: toRgb(first[0]),
        share: (first[1] / total) * 100,
        top: sorted.slice(0, 5).map(([key, count]) => ({
          rgb: toRgb(key),
          share: (count / total) * 100,
        })),
      };
    },
    { b64: png.toString("base64"), y0, y1 },
  );
}

test.describe("v2 · тело панели: утопленная бумага и стык с полем", () => {
  // Кадр 390×844 при DPR 2 — как у приёмочных кадров v2-app.
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("1. фон листа, контраст к полю, текст и граница", async ({ page }) => {
    test.setTimeout(420_000);
    await page.goto(URL);
    const sheet = page.locator("#building-sheet");
    await expect(sheet, "карточка дома по deep link").toHaveAttribute(
      "data-sheet",
      "open",
      { timeout: 60_000 },
    );
    // Поле карты должно быть дорисовано: мерим кадр, а не пустой канвас.
    await waitForScene(page);
    await page.waitForTimeout(600);

    // Тон сцены при ?t=13:00 — дневной, иначе ночной лист остался бы --v2-paper.
    const tone = await page.locator(".v2app").getAttribute("data-scene-tone");
    console.log(`[panel-tone] data-scene-tone: ${tone}`);
    expect(tone, "дневная сцена").not.toBe("dark");

    // a) computed фон тела листа.
    const style = await sheet.evaluate((el) => {
      const cs = getComputedStyle(el as HTMLElement);
      return {
        bg: cs.backgroundColor,
        borderTopColor: cs.borderTopColor,
        borderTopWidth: cs.borderTopWidth,
        borderTopStyle: cs.borderTopStyle,
      };
    });
    console.log(
      `[panel-tone] лист: background ${style.bg}, border-top ` +
        `${style.borderTopWidth} ${style.borderTopStyle} ${style.borderTopColor}`,
    );
    expect(style.bg, "фон листа — --paper-sunk #E8E6DE").toBe("rgb(232, 230, 222)");

    // e) граница верхняя — 1 px ink, не transparent.
    expect(style.borderTopStyle, "border-top-style").toBe("solid");
    expect(style.borderTopWidth, "border-top-width").toBe("1px");
    expect(style.borderTopColor, "border-top-color — ink").toBe("rgb(11, 11, 12)");
    expect(style.borderTopColor, "граница не transparent").not.toBe("rgba(0, 0, 0, 0)");

    // d) основной текст карточки (адрес) — контраст к фону тела листа.
    const textStyle = await page.locator(".v2app-address").evaluate((el) => {
      const cs = getComputedStyle(el as HTMLElement);
      return { color: cs.color, size: cs.fontSize };
    });
    const textRatio = contrast(rgb(textStyle.color), SHEET);
    console.log(
      `[panel-tone] текст: ${textStyle.color} ${textStyle.size}, ` +
        `контраст к #E8E6DE ${textRatio.toFixed(2)}:1`,
    );
    expect(textRatio, "контраст текста к телу листа").toBeGreaterThanOrEqual(4.5);

    // c) пиксельно: поле карты у стыка против тела листа.
    const box = await sheet.boundingBox();
    expect(box, "лист в кадре").not.toBeNull();
    const top = box!.y;
    const png = await page.screenshot();

    // Поле: 6 CSS px над стыком, полоса на всю ширину (mode по кадру).
    const field = await bandMode(page, png, top - 6, top - 1);
    // Тело: 8–16 CSS px ниже стыка — полоса-бар без собственного фона.
    const body = await bandMode(page, png, top + 8, top + 16);
    // Граница: сама строка 1 px сразу под верхом листа.
    const border = await bandMode(page, png, top, top + 1);

    const fieldHex = hex(field.mode);
    const bodyHex = hex(body.mode);
    const borderHex = hex(border.mode);
    const edgeRatio = contrast(field.mode, body.mode);
    console.log(
      `[panel-tone] поле у стыка mode ${fieldHex} (${field.share.toFixed(1)} %), ` +
        `тело ${bodyHex} (${body.share.toFixed(1)} %), ` +
        `граница ${borderHex} (${border.share.toFixed(1)} %); ` +
        `контраст тела к полю ${edgeRatio.toFixed(3)}:1`,
    );
    console.log(
      `[panel-tone] топ поля: ${field.top
        .map((c) => `${hex(c.rgb)} ${c.share.toFixed(1)} %`)
        .join(", ")}`,
    );

    // Тело в кадре — тот же цвет, что в computed (пиксель, а не стиль).
    for (const [i, name] of ["R", "G", "B"].entries()) {
      expect(
        Math.abs(body.mode[i] - SHEET[i]),
        `пиксель тела ${name} = ${SHEET[i]}`,
      ).toBeLessThanOrEqual(2);
    }
    expect(edgeRatio, "контраст тела листа к полю карты").toBeGreaterThanOrEqual(1.09);
    // Граница видна: строка под верхом — ink, а не поле и не тело листа.
    for (const [i, name] of ["R", "G", "B"].entries()) {
      expect(
        Math.abs(border.mode[i] - INK[i]),
        `пиксель границы ${name} = ${INK[i]}`,
      ).toBeLessThanOrEqual(6);
    }

    // Кадр для владельца: 390×844 CSS при DPR 2.
    mkdirSync(SHOTS_DIR, { recursive: true });
    await page.screenshot({ path: join(SHOTS_DIR, "after.png") });
  });
});
