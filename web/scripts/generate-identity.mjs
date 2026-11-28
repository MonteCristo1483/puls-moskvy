#!/usr/bin/env node
// D5: айдентика «Пульса Москвы» — знак «Пульс» (вариант A: линия ЭКГ в
// скруглённом квадрате) из одного источника в растровые форматы.
//
//   node scripts/generate-identity.mjs
//
// Источник — `public/icon.svg` (512×512). Из него получаются:
//   public/icon-192.png         192×192
//   public/icon-512.png         512×512
//   public/apple-touch-icon.png 180×180
//   public/og.jpg               1200×630, настоящий JPEG (quality 88)
// Плюс кадры для отчёта (в git не идут, web/shots/ в .gitignore):
//   shots/d5-og-preview.png     как выглядит og.jpg
//   shots/d5-icon-sizes.png     знак в 16/32/64/192 рядом
//
// Скриншот, а не растеризатор: `page.screenshot` в точном viewport даёт
// ровно пиксельные размеры без пересчёта, а белый фон — это фон страницы
// (omitBackground не нужен и не должен включаться: прозрачность в PWA-иконке
// на Android превращается в чёрный квадрат).
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const PUBLIC = join(WEB_ROOT, "public");
const SHOTS = join(WEB_ROOT, "shots");

const ACCENT = "#1fbd68";
const SURFACE = "#dfe8f1";
const INK = "#1f2937";
const INK_SOFT = "#4b5c70";
const FONT =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

/** Знак как inline-SVG: масштабируется в любую сторону без потерь. */
function markSources(svg) {
  // Корневой <svg> из файла — вставляем как есть; размер задаёт CSS.
  return svg.replace(/<\?xml[^>]*\?>\s*/i, "").trim();
}

function iconPage(svg, size) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;width:${size}px;height:${size}px;background:#ffffff}
    svg{display:block;width:${size}px;height:${size}px}
  </style></head><body>${svg}</body></html>`;
}

function ogPage(svg) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box}
    html,body{margin:0;padding:0;width:1200px;height:630px;overflow:hidden}
    body{background:${SURFACE};font-family:${FONT};color:${INK};
         display:flex;align-items:center;gap:56px;padding:0 88px}
    .mark{width:232px;height:232px;flex:0 0 auto;filter:drop-shadow(0 18px 38px rgb(31 41 55 / 16%))}
    .mark svg{display:block;width:100%;height:100%}
    .text{min-width:0}
    h1{margin:0;font-size:76px;line-height:1.04;font-weight:700;letter-spacing:-1.6px;color:${INK}}
    p{margin:24px 0 0;font-size:30px;line-height:1.3;font-weight:500;color:${INK_SOFT}}
    .rule{margin-top:34px;width:132px;height:10px;border-radius:999px;background:${ACCENT}}
  </style></head><body>
    <div class="mark">${svg}</div>
    <div class="text">
      <h1>Пульс Москвы</h1>
      <p>что сейчас в городе — по открытым данным</p>
      <div class="rule"></div>
    </div>
  </body></html>`;
}

/** Кадр «знак в 16/32/64/192 рядом» — проверка читаемости мелких размеров.
 *  Подложка пастельная (#dfe8f1), иначе белая плашка знака не видна на белом. */
function sizesPage(svg, sizes) {
  const cells = sizes
    .map(
      (size) => `<figure><div class="box" style="width:${size}px;height:${size}px">${svg}</div>
        <figcaption>${size} px</figcaption></figure>`,
    )
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box}
    html,body{margin:0;padding:0;width:560px;height:320px;background:${SURFACE}}
    body{font-family:${FONT};display:flex;align-items:flex-end;gap:28px;padding:32px}
    figure{margin:0;display:flex;flex-direction:column;align-items:flex-start;gap:10px}
    .box{flex:0 0 auto}
    .box svg{display:block;width:100%;height:100%}
    figcaption{font-size:12px;line-height:1;color:${INK_SOFT};font-weight:600}
  </style></head><body>${cells}</body></html>`;
}

async function shoot(browser, { html, width, height, path, type = "png", quality }) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  await page.setContent(html, { waitUntil: "load" });
  mkdirSync(join(path, ".."), { recursive: true });
  await page.screenshot({ path, type, ...(quality ? { quality } : {}) });
  await context.close();
  return statSync(path).size;
}

async function main() {
  const svg = markSources(readFileSync(join(PUBLIC, "icon.svg"), "utf8"));
  const browser = await chromium.launch({ headless: true });
  const rows = [];
  try {
    for (const [name, size] of [
      ["icon-192.png", 192],
      ["icon-512.png", 512],
      ["apple-touch-icon.png", 180],
    ]) {
      const path = join(PUBLIC, name);
      const bytes = await shoot(browser, {
        html: iconPage(svg, size),
        width: size,
        height: size,
        path,
      });
      rows.push(`${name} ${size}×${size} ${(bytes / 1024).toFixed(1)} КБ`);
    }

    const ogPath = join(PUBLIC, "og.jpg");
    const ogBytes = await shoot(browser, {
      html: ogPage(svg),
      width: 1200,
      height: 630,
      path: ogPath,
      type: "jpeg",
      quality: 88,
    });
    rows.push(`og.jpg 1200×630 ${(ogBytes / 1024).toFixed(1)} КБ`);

    const ogData = readFileSync(ogPath).toString("base64");
    const preview = `<!doctype html><html><head><meta charset="utf-8"><style>
      html,body{margin:0;padding:0;background:#ffffff}
      img{display:block;width:1200px;height:630px}
    </style></head><body><img alt="og.jpg" src="data:image/jpeg;base64,${ogData}"></body></html>`;
    const previewBytes = await shoot(browser, {
      html: preview,
      width: 1200,
      height: 630,
      path: join(SHOTS, "d5-og-preview.png"),
    });
    rows.push(`shots/d5-og-preview.png ${(previewBytes / 1024).toFixed(1)} КБ`);

    const sizesBytes = await shoot(browser, {
      html: sizesPage(svg, [16, 32, 64, 192]),
      width: 560,
      height: 320,
      path: join(SHOTS, "d5-icon-sizes.png"),
    });
    rows.push(`shots/d5-icon-sizes.png ${(sizesBytes / 1024).toFixed(1)} КБ`);
  } finally {
    await browser.close();
  }
  writeFileSync(join(SHOTS, ".d5-identity.txt"), rows.join("\n") + "\n");
  for (const row of rows) console.log(row);
}

await main();
