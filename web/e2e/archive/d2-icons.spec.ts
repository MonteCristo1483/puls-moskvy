// АРХИВ: тесты страницы v1 на корне. Корень отдаёт v2 (03.12.2026). Не запускается, см. docs/DECISIONS.md.
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { ICON_PATHS, SERVICE_PATHS } from "../../app/icons";
import { MAP_THEMES } from "../../app/map/palette";
import {
  POI_CIRCLE,
  POI_GLYPH_LINE_WIDTH,
  POI_GLYPH_SCALE,
  POI_PIXEL_RATIO,
} from "../../app/map/poi-icon";

// D2: единые иконки POI. Проверяем числа, а не «на глаз»:
// 1) bbox каждого категорийного глифа — реальный SVG getBBox;
// 2) доля диаметра белого круга — по пикселям, отрисованным на настоящем
//    канвасе тем же Path2D, масштабом и lineWidth, что в poi-icon.ts;
// 3) толщина обводки — сумма альфы поперечного среза штриха (точнее
//    квантования) на DPR 1 и 2;
// 4) контраст иконки к белому кругу и капли к подложке — WCAG из MAP_THEMES;
// 5) ни одного inline-пути вне icons.ts (кроме оговорённого D1-файла).
//
// Тип POI -> ключ ICON_PATHS повторяет POI_TO_ICON: если появится новый тип,
// тест упадёт на отсутствии глифа, а не молча его пропустит.

const POI_ICONS: Record<string, keyof typeof ICON_PATHS> = {
  school: "school",
  kindergarten: "kindergarten",
  park: "park",
  subway_entrance: "subway_entrance",
  rail_platform: "rail_platform",
  shop: "shop",
};

const THEMES = ["light", "dark"] as const;
const POI_LAYERS = [
  "poi-metro",
  "poi-parks",
  "poi-schools",
  "poi-kindergartens",
  "poi-shops",
];

type Box = { x: number; y: number; width: number; height: number };

test("D2: bbox всех категорийных глифов — 16–20 unit из 24", async ({ page }) => {
  await page.setContent("<!doctype html><html><body></body></html>");
  const boxes = await page.evaluate((paths: Record<string, string>) => {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "24");
    svg.setAttribute("height", "24");
    document.body.append(svg);
    const out: Record<string, Box> = {};
    for (const [key, d] of Object.entries(paths)) {
      const path = document.createElementNS(ns, "path");
      path.setAttribute("d", d);
      svg.append(path);
      const box = path.getBBox();
      out[key] = { x: box.x, y: box.y, width: box.width, height: box.height };
      path.remove();
    }
    svg.remove();
    return out;
  }, ICON_PATHS as unknown as Record<string, string>);

  const keys = Object.keys(ICON_PATHS);
  // В наборе 11 категорий (10 из постановки + rail_platform), не меньше 10.
  expect(keys.length).toBeGreaterThanOrEqual(10);
  expect(Object.keys(boxes).sort()).toEqual(keys.sort());

  const facts: string[] = [];
  for (const key of keys) {
    const box = boxes[key];
    expect(box, `${key}: bbox измерен`).toBeTruthy();
    facts.push(
      `${key} ${box.width.toFixed(1)}×${box.height.toFixed(1)}`,
    );
    expect(box.width, `${key}: ширина bbox`).toBeGreaterThanOrEqual(16);
    expect(box.width, `${key}: ширина bbox`).toBeLessThanOrEqual(20);
    expect(box.height, `${key}: высота bbox`).toBeGreaterThanOrEqual(16);
    expect(box.height, `${key}: высота bbox`).toBeLessThanOrEqual(20);
    // Поля 2–4 unit: глиф не липнет к краю viewBox.
    expect(box.x, `${key}: левое поле`).toBeGreaterThanOrEqual(2);
    expect(box.y, `${key}: верхнее поле`).toBeGreaterThanOrEqual(2);
    expect(box.x + box.width, `${key}: правое поле`).toBeLessThanOrEqual(22);
    expect(box.y + box.height, `${key}: нижнее поле`).toBeLessThanOrEqual(22);
  }
  console.log(`D2 bbox: ${facts.join(", ")}`);
});

test("D2: глиф занимает 0,55–0,70 диаметра белого круга, разброс ≤0,10", async ({
  page,
}) => {
  await page.setContent("<!doctype html><html><body></body></html>");
  const measured = await page.evaluate(
    ({ paths, types, circle, scale, lineWidth, ratios }) => {
      type Item = { width: number; height: number; fraction: number };
      const out: Record<string, Record<string, Item>> = {};
      for (const [type, key] of Object.entries(types)) {
        out[type] = {};
        for (const ratio of ratios) {
          const size = 24 * ratio;
          const canvas = document.createElement("canvas");
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext("2d");
          if (!ctx) throw new Error("canvas 2d недоступен");
          ctx.scale(ratio, ratio);
          // Ровно та же трансформация, что в drawPoiGlyph (poi-icon.ts).
          ctx.save();
          ctx.translate(circle.x, circle.y);
          ctx.scale(scale, scale);
          ctx.translate(-12, -12);
          ctx.strokeStyle = "#000000";
          ctx.lineWidth = lineWidth;
          ctx.lineCap = "round";
          ctx.lineJoin = "round";
          ctx.stroke(new Path2D(paths[key]));
          ctx.restore();

          const data = ctx.getImageData(0, 0, size, size).data;
          let minX = size;
          let minY = size;
          let maxX = -1;
          let maxY = -1;
          for (let y = 0; y < size; y += 1) {
            for (let x = 0; x < size; x += 1) {
              // Порог 32/255 отсекает дальний antialias, но не сам штрих.
              if (data[(y * size + x) * 4 + 3] > 32) {
                if (x < minX) minX = x;
                if (y < minY) minY = y;
                if (x > maxX) maxX = x;
                if (y > maxY) maxY = y;
              }
            }
          }
          if (maxX < 0) throw new Error(`${type}: глиф не отрисовался`);
          const width = (maxX - minX + 1) / ratio;
          const height = (maxY - minY + 1) / ratio;
          out[type][String(ratio)] = {
            width,
            height,
            fraction: Math.max(width, height) / (circle.r * 2),
          };
        }
      }
      return out;
    },
    {
      paths: ICON_PATHS as unknown as Record<string, string>,
      types: POI_ICONS,
      circle: POI_CIRCLE,
      scale: POI_GLYPH_SCALE,
      lineWidth: POI_GLYPH_LINE_WIDTH,
      // 2 — реальный растр пина (POI_PIXEL_RATIO), 8 — тот же вектор с
      // суперсэмплингом: на 48 px шаг 0,5 px превращает разброс в шум.
      ratios: [POI_PIXEL_RATIO, POI_PIXEL_RATIO * 4],
    },
  );

  const actual = POI_PIXEL_RATIO;
  const precise = POI_PIXEL_RATIO * 4;
  const facts: string[] = [];
  const fractions: number[] = [];
  for (const type of Object.keys(POI_ICONS)) {
    const item = measured[type][String(precise)];
    expect(item, `${type}: измерение есть`).toBeTruthy();
    facts.push(
      `${type} ${item.width.toFixed(2)}×${item.height.toFixed(2)} px, ` +
        `${item.fraction.toFixed(3)}`,
    );
    expect(item.fraction, `${type}: доля диаметра`).toBeGreaterThanOrEqual(0.55);
    expect(item.fraction, `${type}: доля диаметра`).toBeLessThanOrEqual(0.7);
    // Реальный растр 2× тоже обязан уложиться в коридор.
    const raster = measured[type][String(actual)].fraction;
    expect(raster, `${type}: доля на растре ${actual}×`).toBeGreaterThanOrEqual(0.55);
    expect(raster, `${type}: доля на растре ${actual}×`).toBeLessThanOrEqual(0.7);
    fractions.push(item.fraction);
  }
  const spread = Math.max(...fractions) - Math.min(...fractions);
  expect(spread, "разброс доли между типами").toBeLessThanOrEqual(0.1);
  console.log(
    `D2 глиф: ${facts.join("; ")}; разброс ${spread.toFixed(3)} ` +
      `(растр ${actual}×: ${Object.keys(POI_ICONS)
        .map((type) => measured[type][String(actual)].fraction.toFixed(3))
        .join(" ")})`,
  );
});

test("D2: обводка после масштаба 1,8–2,0 px на DPR 1 и 2", async ({ browser }) => {
  const measured: Record<number, number> = {};
  for (const dpr of [1, 2]) {
    const context = await browser.newContext({ deviceScaleFactor: dpr });
    const page = await context.newPage();
    await page.setContent("<!doctype html><html><body></body></html>");
    const result = await page.evaluate(
      ({ scale, lineWidth, ratio }) => {
        const size = 24 * ratio;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("canvas 2d недоступен");
        ctx.scale(ratio, ratio);
        // Пробная вертикаль тем же масштабом и lineWidth, что у глифа:
        // её поперечный срез = эффективная толщина обводки.
        ctx.save();
        ctx.scale(scale, scale);
        ctx.strokeStyle = "#000000";
        ctx.lineWidth = lineWidth;
        ctx.lineCap = "butt";
        ctx.beginPath();
        ctx.moveTo(12, 4);
        ctx.lineTo(12, 20);
        ctx.stroke();
        ctx.restore();
        const data = ctx.getImageData(0, 0, size, size).data;
        // Поперечный срез вертикального штриха: максимальная сумма альфы по
        // строке (у вертикали все строки одинаковы, но так не зависит от
        // того, куда именно попал scale вокруг начала координат).
        let alpha = 0;
        for (let y = 0; y < size; y += 1) {
          let rowAlpha = 0;
          for (let x = 0; x < size; x += 1) {
            rowAlpha += data[(y * size + x) * 4 + 3];
          }
          if (rowAlpha > alpha) alpha = rowAlpha;
        }
        return {
          cssPx: alpha / 255 / ratio,
          devicePx: alpha / 255,
          dpr: window.devicePixelRatio,
        };
      },
      {
        scale: POI_GLYPH_SCALE,
        lineWidth: POI_GLYPH_LINE_WIDTH,
        ratio: POI_PIXEL_RATIO,
      },
    );
    expect(result.dpr, `DPR контекста ${dpr}`).toBe(dpr);
    measured[dpr] = result.cssPx;
    console.log(
      `D2 обводка DPR ${dpr}: ${result.devicePx.toFixed(3)} device px = ` +
        `${result.cssPx.toFixed(3)} CSS px`,
    );
    await context.close();
  }
  for (const dpr of [1, 2]) {
    expect(measured[dpr], `DPR ${dpr}: обводка`).toBeGreaterThanOrEqual(1.8);
    expect(measured[dpr], `DPR ${dpr}: обводка`).toBeLessThanOrEqual(2.0);
  }
});

/** Относительная яркость sRGB по WCAG 2.x. */
function luminance(hex: string): number {
  const value = hex.replace("#", "");
  const channels = [0, 2, 4].map((offset) => {
    const channel = parseInt(value.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.03928
      ? channel / 12.92
      : Math.pow((channel + 0.055) / 1.055, 2.4);
  });
  return (
    0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
  );
}

function contrast(a: string, b: string): number {
  const first = luminance(a);
  const second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

test("D2: контраст иконки ≥4,5:1 к белому кругу, капли ≥3:1 к подложке", () => {
  const facts: string[] = [];
  for (const theme of THEMES) {
    const palette = MAP_THEMES[theme];
    const colors: [string, string][] = [
      ["green", palette.poiPinGreen],
      ["metro", palette.poiPinMetro],
    ];
    for (const [name, color] of colors) {
      const icon = contrast(color, "#ffffff");
      const pin = contrast(color, palette.land);
      facts.push(
        `${theme}/${name}: к белому ${icon.toFixed(2)}:1, к land ${pin.toFixed(2)}:1`,
      );
      expect(icon, `${theme}/${name}: иконка к белому кругу`).toBeGreaterThanOrEqual(4.5);
      expect(pin, `${theme}/${name}: капля к подложке`).toBeGreaterThanOrEqual(3);
    }
  }
  console.log(`D2 контраст: ${facts.join("; ")}`);
});

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

test("D2: inline-путей иконок вне icons.ts нет (кроме файла D1)", () => {
  const appDir = join(process.cwd(), "app");
  const iconsFile = join(appDir, "icons.ts");
  const jsxPath = /<path\b[^>]*?\bd=\{\s*["'`]([^"'`]*)/g;
  const attrPath = /\.setAttribute\(\s*["']d["']\s*,\s*["']([Mm][^"']*)/g;
  const literalPath = /<path\b[^>]*?\bd=["']([Mm][^"']*)["']/g;

  const offenders: { file: string; line: number; d: string }[] = [];
  for (const file of sourceFiles(appDir)) {
    if (file === iconsFile) continue; // тут и живёт геометрия
    const text = readFileSync(file, "utf8");
    for (const pattern of [jsxPath, attrPath, literalPath]) {
      for (const match of text.matchAll(pattern)) {
        const index = match.index ?? 0;
        offenders.push({
          file: relative(process.cwd(), file),
          line: text.slice(0, index).split("\n").length,
          d: match[1],
        });
      }
    }
  }

  // layers-panel.tsx по условию D1 не меняется ни на строку, поэтому шеврон
  // в нём остаётся inline. Всё остальное обязано жить в icons.ts.
  const outsideD1 = offenders.filter(
    (item) => !item.file.endsWith(`${sep}layers-panel.tsx`),
  );
  const facts = offenders.map((item) => `${item.file}:${item.line}`);
  console.log(
    `D2 inline-пути: вне icons.ts — ${facts.join(", ") || "нет"}; ` +
      `вне D1-исключения — ${outsideD1.length}`,
  );
  expect(outsideD1, JSON.stringify(outsideD1)).toEqual([]);
  expect(offenders, "оговорённый шеврон D1").toHaveLength(1);
});

type MapLike = {
  project: (lngLat: [number, number]) => { x: number; y: number };
  queryRenderedFeatures: (options: {
    layers: string[];
  }) => Array<{
    geometry?: { type?: string; coordinates?: unknown };
    properties?: Record<string, unknown> | null;
  }>;
};

/** Загрузка POI-символов: ждём уход заставки и хотя бы один отрисованный пин. */
async function waitForPoi(page: Page): Promise<void> {
  await expect(page.locator(".bg-splash")).toHaveCount(0, { timeout: 90_000 });
  await expect
    .poll(
      () =>
        page.evaluate((layers) => {
          const map = (window as unknown as { __map?: MapLike }).__map;
          if (!map) return 0;
          try {
            return map.queryRenderedFeatures({ layers }).length;
          } catch {
            return 0;
          }
        }, POI_LAYERS),
      { timeout: 90_000, intervals: [500, 1_000, 2_000] },
    )
    .toBeGreaterThan(0);
  await page.waitForTimeout(800);
}

/** Центры видимых пинов в CSS px — для кропа одного маркера. */
async function poiPoints(page: Page): Promise<{ x: number; y: number }[]> {
  return page.evaluate((layers) => {
    const map = (window as unknown as { __map?: MapLike }).__map;
    if (!map) return [];
    const points: { x: number; y: number }[] = [];
    for (const feature of map.queryRenderedFeatures({ layers })) {
      const geometry = feature.geometry;
      if (geometry?.type !== "Point" || !Array.isArray(geometry.coordinates)) continue;
      const [lon, lat] = geometry.coordinates as [number, number];
      const point = map.project([lon, lat]);
      if (point.x > 50 && point.x < 340 && point.y > 130 && point.y < 690) {
        points.push(point);
      }
    }
    return points;
  }, POI_LAYERS);
}

test.describe("D2: кадры POI", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("день и ночь 390×844 + кроп маркера", async ({ page }) => {
    test.setTimeout(240_000);
    mkdirSync("shots", { recursive: true });

    await page.goto("./?theme=light");
    await waitForPoi(page);
    await page.screenshot({ path: "shots/d2-poi-day.png" });

    const points = await poiPoints(page);
    expect(points.length, "видимые POI для кропа").toBeGreaterThan(0);
    const [point] = points;
    // Пин прижат низом к точке: кропаем 64×64 CSS px вокруг капли.
    const x = Math.max(0, Math.min(390 - 64, Math.round(point.x) - 32));
    const y = Math.max(0, Math.min(844 - 64, Math.round(point.y) - 44));
    await page.screenshot({
      path: "shots/d2-poi-zoom.png",
      clip: { x, y, width: 64, height: 64 },
    });

    await page.goto("./?theme=dark");
    await waitForPoi(page);
    await page.screenshot({ path: "shots/d2-poi-dark.png" });
  });
});
