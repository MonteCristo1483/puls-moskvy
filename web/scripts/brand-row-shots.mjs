#!/usr/bin/env node
// Кадры и замер «строка бренда» (вариант C): бренд-плашка 184×44 в одну линию
// с островом поиск/2D-3D, раскрытие погоды по нажатию.
//
// Продуктовый код не меняется: разметка и стили для кадра добавляются
// addStyleTag + DOM-инъекцией на загруженной странице /v2/app/?t=13:00.
// Старый остров 1 (телеметрия) на кадре скрыт — по решению владельца верх
// занимают только плашка бренда и остров 2.
//
// Запуск: node scripts/brand-row-shots.mjs
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(WEB_ROOT, "dist");
const ROOT = join(WEB_ROOT, ".shot-brand-row");
const SITE = join(ROOT, "puls-moskvy");
const PORT = Number(process.env.SHOT_PORT ?? 4213);
const BASE_URL = `http://127.0.0.1:${PORT}/puls-moskvy/`;
const TARGET_URL = `${BASE_URL}v2/app/?t=13:00`;
const OUT_DIR = join(WEB_ROOT, "shots", "brand-row");

// 390×844 DPR2 — экран владельца.
const VIEW = { width: 390, height: 844 };
const DPR = 2;

const INK = "#0B0B0C";
const PAPER = "#F0F0EE";
const PAPER_SUNK = "#E8E6DE";
const MUTED = "#636361";

const STATES_CSS = `
/* ── кадр «строка бренда»: только инъекция, исходники не трогаем ── */
.v2app-island--tl { display: none !important; }        /* верх свободен */

/* Остров 2: 44 px по внешней рамке (было 46 = 44 + 2). Кнопки остаются
   44×44 и лишь на 1 px выступают за контент-бокс — фон прозрачный. */
.v2app-island--tr {
  height: 44px !important;
  align-items: center !important;
}
.v2app-island--tr .v2app-search { height: 44px; align-self: center; }
.v2app-island--tr .v2app-search__toggle { height: 44px !important; }
.v2app-island--tr .v2app-scene { height: 44px; }

/* Плашка бренда: ink 184×44, рамка 1 px, бренд 13 px CAPS + маркер ▾. */
.br-plate {
  position: absolute;
  top: calc(8px + var(--island-inset));
  left: var(--island-inset);
  width: 184px;
  height: 44px;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 8px;
  /* Гаттер 8: при 10 «ПУЛЬС МОСКВЫ» 13 px не влезал в 184 px (перелив 3 px). */
  padding: 0 8px;
  border: 1px solid ${INK};
  background: ${INK};
  color: ${PAPER};
  font: 700 13px/1 var(--v2-display);
  letter-spacing: 0.04em;
  text-transform: uppercase;
  z-index: 21;
}
.br-plate__brand { flex: 1 1 auto; min-width: 0; white-space: nowrap; }
.br-plate__mark { flex: none; font: 400 12px/1 var(--v2-mono); }

/* Раскрытая панель: 184 px, под плашкой, бумага --paper-sunk. */
.br-panel {
  position: absolute;
  top: calc(8px + var(--island-inset) + 44px);
  left: var(--island-inset);
  width: 184px;
  box-sizing: border-box;
  display: none;
  padding: 10px 10px 12px;
  border: 1px solid ${INK};
  border-top: 0;
  background: ${PAPER_SUNK};
  color: ${INK};
  z-index: 21;
}
.br-panel[data-open="1"] { display: block; }
.br-panel__temp {
  display: block;
  font-family: var(--font-stencil);
  font-size: 36px;
  line-height: 0.9;
  letter-spacing: 0.015em;
  font-variant-numeric: tabular-nums;
  color: ${INK};
}
.br-panel__rows {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin-top: 8px;
}
.br-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font: 400 12px/1.2 var(--v2-mono);
  font-variant-numeric: tabular-nums;
}
.br-row__k { color: ${MUTED}; letter-spacing: 0.06em; }
.br-row__v { color: ${INK}; text-align: right; white-space: nowrap; }
`;

/** WCAG-контраст двух rgb-строк. */
const CONTRAST_FN = `(fg, bg) => {
  const parse = (s) => (s.match(/[\\d.]+/g) || []).slice(0, 3).map(Number);
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const L = (arr) => 0.2126 * lin(arr[0]) + 0.7152 * lin(arr[1]) + 0.0722 * lin(arr[2]);
  const a = L(parse(fg)), b = L(parse(bg));
  const hi = Math.max(a, b), lo = Math.min(a, b);
  return Math.round((hi + 0.05) / (lo + 0.05) * 100) / 100;
}`;

async function waitForServer() {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(BASE_URL)).ok) return;
    } catch {
      // сервер ещё стартует
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("сервер не поднялся");
}

if (!existsSync(join(DIST, "index.html"))) {
  console.error("Нет web/dist — сначала `npm run build`.");
  process.exit(1);
}

rmSync(SITE, { recursive: true, force: true });
mkdirSync(ROOT, { recursive: true });
cpSync(DIST, SITE, { recursive: true });

const server = spawn(
  process.execPath,
  [join(WEB_ROOT, "scripts", "serve-test.mjs"), ROOT, String(PORT)],
  { cwd: WEB_ROOT, stdio: ["ignore", "inherit", "inherit"] },
);

let browser;
try {
  await waitForServer();
  browser = await chromium.launch({
    headless: true,
    args: ["--ignore-gpu-blocklist", "--enable-gpu-rasterization"],
  });
  const context = await browser.newContext({
    viewport: VIEW,
    deviceScaleFactor: DPR,
  });
  const page = await context.newPage();
  await page.goto(TARGET_URL, { waitUntil: "networkidle" });
  await page.waitForSelector("canvas.maplibregl-canvas", { timeout: 20_000 });
  await page.waitForTimeout(5_000);
  await page.evaluate(() => document.fonts.ready);

  // Температуру берём из уже отрисованной телеметрии (кадр не врёт по данным),
  // фолбэк — значение из решения владельца.
  const temp = await page.evaluate(() => {
    const node = document.querySelector("[data-v2-temp]");
    return node?.textContent?.trim() || "−4°";
  });

  await page.addStyleTag({ content: STATES_CSS });

  // DOM-инъекция: плашка + панель в сцену (позиции — от островных токенов).
  await page.evaluate(
    ({ temp }) => {
      const stage = document.querySelector(".v2app-stage");
      if (!stage) throw new Error("нет .v2app-stage");

      const plate = document.createElement("div");
      plate.className = "br-plate";
      plate.setAttribute("data-br-plate", "1");
      plate.innerHTML =
        '<span class="br-plate__brand">ПУЛЬС МОСКВЫ</span>' +
        '<span class="br-plate__mark" aria-hidden="true">▾</span>';

      const panel = document.createElement("div");
      panel.className = "br-panel";
      panel.setAttribute("data-br-panel", "1");
      const rows = [
        ["ВЕТЕР", "0,8 М/С"],
        ["ОСАДКИ", "БЕЗ ОСАДКОВ"],
        ["27.11", "19:22"],
      ];
      panel.innerHTML =
        `<span class="br-panel__temp stencil" data-br-temp="1">${temp}</span>` +
        '<div class="br-panel__rows">' +
        rows
          .map(
            ([k, v]) =>
              `<div class="br-row" data-br-row="1"><span class="br-row__k">${k}</span>` +
              `<span class="br-row__v">${v}</span></div>`,
          )
          .join("") +
        "</div>";

      stage.append(plate, panel);
    },
    { temp },
  );

  const measure = () =>
    page.evaluate(
      (contrastSrc) => {
        const contrast = eval(contrastSrc);
        const rect = (sel) => {
          const node = document.querySelector(sel);
          if (!node) return null;
          const r = node.getBoundingClientRect();
          return {
            x: Math.round(r.x * 100) / 100,
            y: Math.round(r.y * 100) / 100,
            w: Math.round(r.width * 100) / 100,
            h: Math.round(r.height * 100) / 100,
            top: Math.round(r.top * 100) / 100,
            bottom: Math.round(r.bottom * 100) / 100,
          };
        };
        const css = (sel, props) => {
          const node = document.querySelector(sel);
          if (!node) return null;
          const s = getComputedStyle(node);
          const out = {};
          for (const p of props) out[p] = s[p];
          return out;
        };
        const plate = rect("[data-br-plate]");
        const nav = rect(".v2app-island--tr");
        const panel = rect("[data-br-panel]");
        const toggle = rect(".v2app-search__toggle");
        const sceneBtn = rect(".v2app-scene__btn");

        const brandCss = css(".br-plate__brand", ["fontSize", "color", "fontFamily", "letterSpacing"]);
        const plateBg = css("[data-br-plate]", ["backgroundColor", "borderTopWidth", "borderTopColor"]);
        const keyCss = css(".br-row__k", ["fontSize", "color"]);
        const valCss = css(".br-row__v", ["fontSize", "color"]);
        const panelBg = css("[data-br-panel]", ["backgroundColor"]);
        const tempCss = css("[data-br-temp]", ["fontSize", "fontFamily", "lineHeight"]);

        const rows = [...document.querySelectorAll("[data-br-row]")].map((row) => {
          const k = row.querySelector(".br-row__k").getBoundingClientRect();
          const v = row.querySelector(".br-row__v").getBoundingClientRect();
          return {
            key: row.querySelector(".br-row__k").textContent,
            value: row.querySelector(".br-row__v").textContent,
            gap: Math.round((v.left - k.right) * 100) / 100,
            kx: Math.round(k.x * 100) / 100,
            vx: Math.round(v.right * 100) / 100,
          };
        });

        const doc = document.documentElement;
        const overflowX = Math.max(doc.scrollWidth, document.body.scrollWidth) - window.innerWidth;
        const overflowY = Math.max(doc.scrollHeight, document.body.scrollHeight) - window.innerHeight;

        const brandW = document.querySelector(".br-plate__brand");
        const brandOverflow = brandW ? brandW.scrollWidth - brandW.clientWidth : 0;

        return {
          plate,
          nav,
          panel,
          toggle,
          sceneBtn,
          gap: nav && plate ? Math.round((nav.x - (plate.x + plate.w)) * 100) / 100 : null,
          bottomDelta: plate && nav ? Math.round((plate.bottom - nav.bottom) * 100) / 100 : null,
          brandFontSize: brandCss?.fontSize ?? null,
          brandLetterSpacing: brandCss?.letterSpacing ?? null,
          brandColor: brandCss?.color ?? null,
          plateBg: plateBg?.backgroundColor ?? null,
          plateBorder: plateBg ? `${plateBg.borderTopWidth} ${plateBg.borderTopColor}` : null,
          keyFontSize: keyCss?.fontSize ?? null,
          valFontSize: valCss?.fontSize ?? null,
          keyColor: keyCss?.color ?? null,
          valColor: valCss?.color ?? null,
          panelBg: panelBg?.backgroundColor ?? null,
          tempFontSize: tempCss?.fontSize ?? null,
          tempFontFamily: (tempCss?.fontFamily ?? "").split(",")[0],
          tempLineHeight: tempCss?.lineHeight ?? null,
          contrastBrand: contrast(brandCss.color, plateBg.backgroundColor),
          contrastKey: contrast(keyCss.color, panelBg.backgroundColor),
          contrastValue: contrast(valCss.color, panelBg.backgroundColor),
          rows,
          overflowX,
          overflowY,
          brandOverflow,
        };
      },
      CONTRAST_FN,
    );

  mkdirSync(OUT_DIR, { recursive: true });

  // Состояние 1 — свёрнуто.
  await page.evaluate(() => {
    document.querySelector("[data-br-panel]").setAttribute("data-open", "0");
  });
  await page.waitForTimeout(150);
  const collapsed = await measure();
  await page.screenshot({ path: join(OUT_DIR, "collapsed.png") });
  await page.screenshot({
    path: join(OUT_DIR, "collapsed-top.png"),
    clip: { x: 0, y: 0, width: VIEW.width, height: 240 },
  });

  // Состояние 2 — раскрыто.
  await page.evaluate(() => {
    document.querySelector("[data-br-panel]").setAttribute("data-open", "1");
  });
  await page.waitForTimeout(150);
  const expanded = await measure();
  await page.screenshot({ path: join(OUT_DIR, "expanded.png") });
  await page.screenshot({
    path: join(OUT_DIR, "expanded-top.png"),
    clip: { x: 0, y: 0, width: VIEW.width, height: 240 },
  });

  const report = { view: VIEW, dpr: DPR, url: TARGET_URL, temp, collapsed, expanded };
  writeFileSync(join(OUT_DIR, "measure.json"), JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  server.kill();
  rmSync(SITE, { recursive: true, force: true });
}
