#!/usr/bin/env node
// Кадры «строка бренда 2» (новая схема верха по решению владельца):
//   1. в строке сверху — только плашка «ПУЛЬС МОСКВЫ» (ink 290×44, бренд 13 CAPS)
//      и кнопка поиска 44×44 (бумага, рамка 1 px ink), зазор 8, низы на y=76;
//   2. по тапу на бренд под плашкой раскрывается панель ПОВЕРХ карты (184 px):
//      температура 36 Stencil + компактный 2D/3D, «ВЕТЕР / 0,8 М/С»,
//      три иконки осадков вместо слова («ОСАДКИ»), дата/время двумя колонками;
//   3. 2D/3D из верхней строки убран — живёт только в панели.
//
// Продуктовый код не меняется: разметка и стили для кадра добавляются
// addStyleTag + DOM-инъекцией на загруженной странице /v2/app/?t=13:00.
// Остров 1 (телеметрия) на кадре скрыт — верх занимают бренд и поиск.
//
// Запуск: node scripts/brand-row2-shots.mjs
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(WEB_ROOT, "dist");
const ROOT = join(WEB_ROOT, ".shot-brand-row2");
const SITE = join(ROOT, "puls-moskvy");
const PORT = Number(process.env.SHOT_PORT ?? 4214);
const BASE_URL = `http://127.0.0.1:${PORT}/puls-moskvy/`;
const TARGET_URL = `${BASE_URL}v2/app/?t=13:00`;
const OUT_DIR = join(WEB_ROOT, "shots", "brand-row2");
const MIRROR_DIR = join(WEB_ROOT, ".pages-test-serve-8809", "shots", "brand-row2");

// 390×844 DPR2 — экран владельца.
const VIEW = { width: 390, height: 844 };
const DPR = 2;

const INK = "#0B0B0C";
const PAPER = "#F2F1EC";
const PAPER_SUNK = "#E8E6DE";
const MUTED = "#636361";

// 342 = 390 − 2 × 24 (отступ островов); 290 = 342 − 44 (поиск) − 8 (зазор).
const PLATE_W = 290;
const PANEL_W = 184;

const STATES_CSS = `
/* ── кадр «строка бренда 2»: только инъекция, исходники не трогаем ── */
.v2app-island--tl { display: none !important; }        /* верх свободен */

/* Верх-право: остаётся только поиск 44×44 (бумага, рамка 1 px ink).
   Плашка острова рамку не рисует — её рисует сама кнопка, чтобы тач-цель
   и внешний размер совпадали (44 включая рамку). */
.v2app-island--tr {
  top: calc(8px + var(--island-inset));
  right: var(--island-inset);
  width: 44px;
  height: 44px;
  padding: 0;
  border: 0;
  background: transparent;
  gap: 0;
}
.v2app-island--tr .v2app-scene { display: none !important; }  /* 2D/3D — в панель */
.v2app-island--tr .v2app-search {
  width: 44px;
  min-width: 44px;
  height: 44px;
  justify-content: center;
}
.v2app-island--tr .v2app-search__toggle {
  width: 44px;
  height: 44px;
  border: 1px solid ${INK};
  background: ${PAPER};
  color: ${INK};
}

/* Плашка бренда: ink ${PLATE_W}×44, бренд 13 px CAPS, без маркера.
   Селектор .v2app .br2-plate — потому что правило .v2app button
   { font-family: inherit } специфичнее класса и съедало Unbounded
   (бренд наезжал на Martian Mono). */
.v2app .br2-plate {
  position: absolute;
  top: calc(8px + var(--island-inset));
  left: var(--island-inset);
  width: ${PLATE_W}px;
  height: 44px;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  padding: 0 12px;
  text-align: left;
  border: 1px solid ${INK};
  background: ${INK};
  color: ${PAPER};
  font: 700 13px/1 var(--v2-display);
  letter-spacing: 0.04em;
  text-transform: uppercase;
  z-index: 21;
}
.br2-plate__brand { flex: 1 1 auto; min-width: 0; white-space: nowrap; }

/* Раскрытая панель: ${PANEL_W} px, под плашкой (вплотную), бумага --paper-sunk. */
.br2-panel {
  position: absolute;
  top: calc(8px + var(--island-inset) + 44px);
  left: var(--island-inset);
  width: ${PANEL_W}px;
  box-sizing: border-box;
  display: none;
  padding: 10px 10px 12px;
  border: 1px solid ${INK};
  background: ${PAPER_SUNK};
  color: ${INK};
  z-index: 21;
}
.br2-panel[data-open="1"] { display: block; }

/* Строка 1: температура + компактный 2D/3D. Контейнер переключателя — 44 px
   (тач-зона по высоте), сам трек 72×34. */
.br2-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 44px;
}
.br2-temp {
  display: block;
  font-family: var(--font-stencil);
  font-size: 36px;
  line-height: 0.9;
  letter-spacing: 0.015em;
  font-variant-numeric: tabular-nums;
  color: ${INK};
  white-space: nowrap;
}
.br2-toggle { flex: none; height: 44px; display: flex; align-items: center; }
.br2-toggle__track {
  display: flex;
  width: 72px;
  height: 34px;
  padding: 2px;
  border: 1px solid ${INK};
  background: ${PAPER};
}
.br2-toggle__btn {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  background: transparent;
  color: ${MUTED};
  font: 400 12px/1 var(--v2-mono);
  letter-spacing: 0.04em;
}
.br2-toggle__btn[data-on="1"] { background: ${INK}; color: ${PAPER}; }

.br2-rows {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin-top: 8px;
}
.br2-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font: 400 12px/1.2 var(--v2-mono);
  font-variant-numeric: tabular-nums;
}
.br2-row__k { color: ${MUTED}; letter-spacing: 0.06em; }
.br2-row__v { color: ${INK}; text-align: right; white-space: nowrap; }

/* Осадки: три бейджа 22×22 (рамка 1 px, иконка 18). Активная — ink,
   неактивная — muted #636361 (60 % ink: 4,82:1 на бумаге; 40 % даёт 2,87:1,
   поэтому не 40 %). Зазор 8. */
.br2-precip {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
}
.br2-ico {
  flex: none;
  width: 22px;
  height: 22px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1px;
  border: 1px solid currentColor;
  background: transparent;
}
.br2-ico[data-on="1"] { color: ${INK}; }
.br2-ico[data-on="0"] { color: ${MUTED}; }
.br2-ico svg { display: block; }
`;

/** Три иконки осадков: капля, снежинка, пар/туман. Геометрия — в сетке 24,
 *  как icons.tsx; stroke 2 при выводе 18 px = 1,5 px на экране (как лупа). */
const ICONS = {
  drop:
    '<path d="M12 3.2c-4.6 5.3-6.9 8.5-6.9 11.1a6.9 6.9 0 1 0 13.8 0c0-2.6-2.3-5.8-6.9-11.1Z" ' +
    'fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter"/>',
  snow:
    '<path d="M12 3.2v17.6M4.4 7.6l15.2 8.8M19.6 7.6 4.4 16.4" ' +
    'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter"/>',
  fog:
    '<path d="M3.8 7.6q2.6-2.4 5.2 0t5.2 0 5.2 0M3.8 12q2.6-2.4 5.2 0t5.2 0 5.2 0M3.8 16.4q2.6-2.4 5.2 0t5.2 0 5.2 0" ' +
    'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter"/>',
};

const glyph = (name) =>
  `<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICONS[name]}</svg>`;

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
  const stencilReady = await page.evaluate(() =>
    document.fonts.check('36px "USSR Stencil"'),
  );

  await page.addStyleTag({ content: STATES_CSS });

  // DOM-инъекция: плашка + панель в сцену (позиции — от островных токенов).
  await page.evaluate(
    ({ temp, icons }) => {
      const stage = document.querySelector(".v2app-stage");
      if (!stage) throw new Error("нет .v2app-stage");

      const plate = document.createElement("button");
      plate.type = "button";
      plate.className = "br2-plate";
      plate.setAttribute("data-br2-plate", "1");
      plate.setAttribute("aria-expanded", "false");
      plate.innerHTML =
        '<span class="br2-plate__brand">ПУЛЬС МОСКВЫ</span>';

      const panel = document.createElement("div");
      panel.className = "br2-panel";
      panel.setAttribute("data-br2-panel", "1");
      panel.setAttribute("data-open", "0");
      panel.innerHTML =
        '<div class="br2-head" data-br2-head="1">' +
        `<span class="br2-temp stencil" data-br2-temp="1">${temp}</span>` +
        '<div class="br2-toggle" data-br2-toggle="1">' +
        '<div class="br2-toggle__track" role="group" aria-label="Режим сцены">' +
        '<button type="button" class="br2-toggle__btn" data-on="1">2D</button>' +
        '<button type="button" class="br2-toggle__btn" data-on="0">3D</button>' +
        "</div></div></div>" +
        '<div class="br2-rows">' +
        '<div class="br2-row" data-br2-row="wind">' +
        '<span class="br2-row__k">ВЕТЕР</span>' +
        '<span class="br2-row__v">0,8 М/С</span></div>' +
        '<div class="br2-row br2-precip" data-br2-row="precip">' +
        `<span class="br2-ico" data-br2-ico="drop" data-on="1" aria-hidden="true">${icons.drop}</span>` +
        `<span class="br2-ico" data-br2-ico="snow" data-on="0" aria-hidden="true">${icons.snow}</span>` +
        `<span class="br2-ico" data-br2-ico="fog" data-on="0" aria-hidden="true">${icons.fog}</span>` +
        "</div>" +
        '<div class="br2-row" data-br2-row="stamp">' +
        '<span class="br2-row__k" data-br2-date="1">27.11</span>' +
        '<span class="br2-row__v" data-br2-time="1">19:22</span></div>' +
        "</div>";

      // Закрытие по тапу вовне (для кадра не проверяется): pointerdown вне
      // plate+panel. В продуктовом коде — document pointerdown в capture,
      // как у поля поиска (search-v2.tsx), плюс Escape.
      stage.append(plate, panel);
    },
    { temp, icons: { drop: glyph("drop"), snow: glyph("snow"), fog: glyph("fog") } },
  );

  const measure = () =>
    page.evaluate(
      (contrastSrc) => {
        const contrast = eval(contrastSrc);
        const rect = (sel) => {
          const node = document.querySelector(sel);
          if (!node) return null;
          const r = node.getBoundingClientRect();
          const round = (v) => Math.round(v * 100) / 100;
          return {
            x: round(r.x),
            y: round(r.y),
            w: round(r.width),
            h: round(r.height),
            top: round(r.top),
            bottom: round(r.bottom),
            right: round(r.right),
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
        const gapX = (a, b) => (a && b ? Math.round((b.x - a.right) * 100) / 100 : null);

        const plate = rect("[data-br2-plate]");
        const search = rect(".v2app-search__toggle");
        const panel = rect("[data-br2-panel]");
        const tempEl = rect("[data-br2-temp]");
        const head = rect("[data-br2-head]");
        const track = rect(".br2-toggle__track");
        const toggleWrap = rect("[data-br2-toggle]");
        const sceneBtn = rect(".br2-toggle__btn");
        const ico = [...document.querySelectorAll("[data-br2-ico]")].map((node) => {
          const r = node.getBoundingClientRect();
          const svg = node.querySelector("svg");
          const sr = svg.getBoundingClientRect();
          const path = svg.querySelector("path");
          return {
            name: node.getAttribute("data-br2-ico"),
            on: node.getAttribute("data-on"),
            x: Math.round(r.x * 100) / 100,
            w: Math.round(r.width * 100) / 100,
            h: Math.round(r.height * 100) / 100,
            icon: Math.round(sr.width * 100) / 100,
            stroke: path.getAttribute("stroke-width"),
            color: getComputedStyle(node).color,
          };
        });

        const brandCss = css(".br2-plate__brand", [
          "fontSize",
          "color",
          "fontFamily",
          "letterSpacing",
          "fontWeight",
        ]);
        const plateCss = css("[data-br2-plate]", [
          "backgroundColor",
          "borderTopWidth",
          "borderTopColor",
          "paddingLeft",
        ]);
        const searchCss = css(".v2app-search__toggle", [
          "backgroundColor",
          "borderTopWidth",
          "borderTopColor",
        ]);
        const keyCss = css('[data-br2-row="wind"] .br2-row__k', ["fontSize", "color"]);
        const valCss = css('[data-br2-row="wind"] .br2-row__v', ["fontSize", "color"]);
        const stampK = css('[data-br2-row="stamp"] .br2-row__k', ["fontSize", "color"]);
        const stampV = css('[data-br2-row="stamp"] .br2-row__v', ["fontSize", "color"]);
        const panelCss = css("[data-br2-panel]", ["backgroundColor"]);
        const tempCss = css("[data-br2-temp]", [
          "fontSize",
          "fontFamily",
          "lineHeight",
          "color",
        ]);
        const toggleCss = css(".br2-toggle__btn", ["fontSize", "letterSpacing"]);
        const trackCss = css(".br2-toggle__track", ["borderTopWidth", "borderTopColor"]);

        // 40 % ink на бумаге — для ответа «почему не 40 %».
        const mixOnPaper = (pct) => {
          const fg = [11, 11, 12];
          const bg = [232, 230, 222];
          const t = pct / 100;
          return `rgb(${fg.map((c, i) => Math.round(c * t + bg[i] * (1 - t))).join(",")})`;
        };

        const brandW = document.querySelector(".br2-plate__brand");
        const brandOverflow = brandW ? brandW.scrollWidth - brandW.clientWidth : 0;
        const headOverflow = document.querySelector("[data-br2-head]");
        const headOverflowPx = headOverflow
          ? headOverflow.scrollWidth - headOverflow.clientWidth
          : 0;
        const panelEl = document.querySelector("[data-br2-panel]");
        const panelOverflow = panelEl ? panelEl.scrollWidth - panelEl.clientWidth : 0;

        const doc = document.documentElement;
        const overflowX = Math.max(doc.scrollWidth, document.body.scrollWidth) - window.innerWidth;
        const overflowY = Math.max(doc.scrollHeight, document.body.scrollHeight) - window.innerHeight;

        const muted = mixOnPaper(60);
        const muted40 = mixOnPaper(40);

        return {
          plate,
          search,
          panel,
          head,
          toggleWrap,
          track,
          sceneBtn,
          tempEl,
          gapPlateSearch: gapX(plate, search),
          bottomDelta:
            plate && search ? Math.round((plate.bottom - search.bottom) * 100) / 100 : null,
          gapPanelSearch: gapX(panel, search),
          panelUnderPlate:
            plate && panel ? Math.round((panel.top - plate.bottom) * 100) / 100 : null,
          brandFontSize: brandCss?.fontSize ?? null,
          brandFontWeight: brandCss?.fontWeight ?? null,
          brandLetterSpacing: brandCss?.letterSpacing ?? null,
          brandFontFamily: (brandCss?.fontFamily ?? "").split(",")[0],
          brandColor: brandCss?.color ?? null,
          plateBg: plateCss?.backgroundColor ?? null,
          plateBorder: plateCss ? `${plateCss.borderTopWidth} ${plateCss.borderTopColor}` : null,
          searchBg: searchCss?.backgroundColor ?? null,
          searchBorder: searchCss
            ? `${searchCss.borderTopWidth} ${searchCss.borderTopColor}`
            : null,
          keyFontSize: keyCss?.fontSize ?? null,
          valFontSize: valCss?.fontSize ?? null,
          keyColor: keyCss?.color ?? null,
          valColor: valCss?.color ?? null,
          stampKFontSize: stampK?.fontSize ?? null,
          stampVFontSize: stampV?.fontSize ?? null,
          stampKColor: stampK?.color ?? null,
          stampVColor: stampV?.color ?? null,
          panelBg: panelCss?.backgroundColor ?? null,
          tempFontSize: tempCss?.fontSize ?? null,
          tempFontFamily: (tempCss?.fontFamily ?? "").split(",")[0],
          tempLineHeight: tempCss?.lineHeight ?? null,
          tempColor: tempCss?.color ?? null,
          toggleFontSize: toggleCss?.fontSize ?? null,
          toggleLetterSpacing: toggleCss?.letterSpacing ?? null,
          trackBorder: trackCss
            ? `${trackCss.borderTopWidth} ${trackCss.borderTopColor}`
            : null,
          icons: ico,
          iconGaps: ico.slice(1).map((it, i) => Math.round((it.x - (ico[i].x + ico[i].w)) * 100) / 100),
          contrastBrand: contrast(brandCss.color, plateCss.backgroundColor),
          contrastKey: contrast(keyCss.color, panelCss.backgroundColor),
          contrastValue: contrast(valCss.color, panelCss.backgroundColor),
          contrastStampK: contrast(stampK.color, panelCss.backgroundColor),
          contrastStampV: contrast(stampV.color, panelCss.backgroundColor),
          contrastIconOn: contrast(ico[0].color, panelCss.backgroundColor),
          contrastIconOff: contrast(ico[1].color, panelCss.backgroundColor),
          contrastMuted60: contrast(muted, panelCss.backgroundColor),
          contrastMuted40: contrast(muted40, panelCss.backgroundColor),
          muted60: muted,
          muted40,
          brandOverflow,
          headOverflowPx,
          panelOverflow,
          overflowX,
          overflowY,
        };
      },
      CONTRAST_FN,
    );

  mkdirSync(OUT_DIR, { recursive: true });

  // Состояние 1 — свёрнуто.
  await page.evaluate(() => {
    document.querySelector("[data-br2-panel]").setAttribute("data-open", "0");
    document.querySelector("[data-br2-plate]").setAttribute("aria-expanded", "false");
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
    document.querySelector("[data-br2-panel]").setAttribute("data-open", "1");
    document.querySelector("[data-br2-plate]").setAttribute("aria-expanded", "true");
  });
  await page.waitForTimeout(150);
  const expanded = await measure();
  await page.screenshot({ path: join(OUT_DIR, "expanded.png") });
  await page.screenshot({
    path: join(OUT_DIR, "expanded-top.png"),
    clip: { x: 0, y: 0, width: VIEW.width, height: 240 },
  });

  const report = {
    view: VIEW,
    dpr: DPR,
    url: TARGET_URL,
    temp,
    stencilReady,
    collapsed,
    expanded,
  };
  writeFileSync(join(OUT_DIR, "measure.json"), JSON.stringify(report, null, 2), "utf8");

  // ── галерея ────────────────────────────────────────────────────────────
  const ok = (flag) => (flag ? "ok" : "warn");
  const row = (label, value, flag) =>
    `  <tr><td>${label}</td><td class="${flag ? ok(flag) : ""}">${value}</td></tr>`;
  const html = `<!doctype html>
<html lang="ru">
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Строка бренда 2 · 390×844 DPR2 · /v2/app/?t=13:00</title>
<style>
  :root { --ink:#0B0B0C; --paper:#F2F1EC; --sunk:#E8E6DE; --muted:#636361; }
  * { box-sizing: border-box; }
  body { margin:0; padding:12px; background:var(--paper); color:var(--ink);
    font:14px/1.35 "Martian Mono", ui-monospace, monospace; }
  h1 { font-size:14px; letter-spacing:.08em; text-transform:uppercase; margin:0 0 8px; }
  h2 { font-size:12px; letter-spacing:.1em; text-transform:uppercase; margin:14px 0 6px; }
  figure { margin:0 0 14px; }
  img { width:100%; max-width:390px; display:block; border:1px solid var(--ink); }
  figcaption { font-size:11px; color:var(--muted); margin-top:4px; }
  table { border-collapse:collapse; font-size:11px; width:100%; max-width:390px; background:var(--sunk); }
  td, th { border:1px solid var(--ink); padding:3px 6px; text-align:left; vertical-align:top; }
  th { background:var(--ink); color:var(--sunk); font-weight:400; }
  .ok { color:#1a6b2a; } .warn { color:#8a4b00; }
  .links { font-size:11px; word-break:break-all; }
  .note { font-size:11px; }
</style>
<h1>Строка бренда 2 — новая схема верха</h1>
<p class="links">./v2/app/?t=13:00 · 390×844 · DPR 2 · кадр = addStyleTag + DOM-инъекция; продуктовый код не менялся</p>

<h2>Состояние 1 — свёрнуто</h2>
<figure>
  <a href="./collapsed.png"><img src="./collapsed.png" alt="свёрнуто: плашка бренда 290×44 и поиск 44×44" /></a>
  <figcaption>плашка ${collapsed.plate.w}×${collapsed.plate.h} + поиск ${collapsed.search.w}×${collapsed.search.h}, зазор ${collapsed.gapPlateSearch}, низы на y=${collapsed.plate.bottom} / ${collapsed.search.bottom}.</figcaption>
</figure>
<figure>
  <a href="./collapsed-top.png"><img src="./collapsed-top.png" alt="кроп верха, свёрнуто" /></a>
  <figcaption>кроп верха, свёрнуто (240 px)</figcaption>
</figure>

<h2>Состояние 2 — раскрыто</h2>
<figure>
  <a href="./expanded.png"><img src="./expanded.png" alt="раскрыто: панель под плашкой бренда" /></a>
  <figcaption>панель ${expanded.panel.w}×${expanded.panel.h} под плашкой (зазор ${expanded.panelUnderPlate}), поиск не перекрыт (зазор ${expanded.gapPanelSearch}).</figcaption>
</figure>
<figure>
  <a href="./expanded-top.png"><img src="./expanded-top.png" alt="кроп верха, раскрыто" /></a>
  <figcaption>кроп верха, раскрыто (240 px)</figcaption>
</figure>

<h2>Замеры</h2>
<table>
<tr><th>Параметр</th><th>Значение</th></tr>
${row("плашка бренда", `${collapsed.plate.w}×${collapsed.plate.h}, верх y=${collapsed.plate.top}, низ y=${collapsed.plate.bottom}`, collapsed.plate.h === 44)}
${row("поиск", `${collapsed.search.w}×${collapsed.search.h}, низ y=${collapsed.search.bottom}`, collapsed.search.w === 44 && collapsed.search.h === 44)}
${row("совпадение низов", `${collapsed.bottomDelta} px`, collapsed.bottomDelta === 0)}
${row("зазор плашка ↔ поиск", `${collapsed.gapPlateSearch} px`, collapsed.gapPlateSearch === 8)}
${row("панель", `${expanded.panel.w}×${expanded.panel.h}, верх y=${expanded.panel.top}, низ y=${expanded.panel.bottom}`, expanded.panel.w === 184)}
${row("панель ↔ поиск", `${expanded.gapPanelSearch} px по X, перекрытия нет`, (expanded.gapPanelSearch ?? 0) > 0)}
${row("контраст бренда к ink", `${expanded.contrastBrand}:1 (${expanded.brandColor} на ${expanded.plateBg})`, expanded.contrastBrand >= 4.5)}
${row("контраст ключа «ВЕТЕР»", `${expanded.contrastKey}:1 (${expanded.keyColor} на ${expanded.panelBg})`, expanded.contrastKey >= 4.5)}
${row("контраст значения «0,8 М/С»", `${expanded.contrastValue}:1`, expanded.contrastValue >= 4.5)}
${row("контраст даты / времени", `${expanded.contrastStampK}:1 / ${expanded.contrastStampV}:1`, expanded.contrastStampK >= 4.5)}
${row("иконка активна (ink)", `${expanded.contrastIconOn}:1`, expanded.contrastIconOn >= 4.5)}
${row("иконка неактивна (muted)", `${expanded.contrastIconOff}:1 (${expanded.muted60} = 60 % ink)`, expanded.contrastIconOff >= 4.5)}
${row("40 % ink — не выбрано", `${expanded.contrastMuted40}:1 (${expanded.muted40}) — ниже 4,5, поэтому 60 %`, false)}
${row("кегли", `бренд ${expanded.brandFontSize} ${expanded.brandFontWeight} · температура ${expanded.tempFontSize} ${expanded.tempFontFamily} · ключ/значение ${expanded.keyFontSize} · переключатель ${expanded.toggleFontSize}`, true)}
${row("тач поиска", `${collapsed.search.w}×${collapsed.search.h}`, true)}
${row("тач компактного 2D/3D", `контейнер ${expanded.toggleWrap.w}×${expanded.toggleWrap.h} · трек ${expanded.track.w}×${expanded.track.h} · кнопка ${expanded.sceneBtn.w}×${expanded.sceneBtn.h}`, expanded.toggleWrap.h >= 44)}
${row("иконки осадков", `бейдж ${expanded.icons[0].w}×${expanded.icons[0].h} · иконка ${expanded.icons[0].icon} · stroke ${expanded.icons[0].stroke} в сетке 24`, expanded.icons[0].w === 22)}
${row("зазор между иконками", `${expanded.iconGaps.join(" / ")} px`, expanded.iconGaps.every((g) => g === 8))}
${row("прокрутка", `${expanded.overflowX} по X, ${expanded.overflowY} по Y; переполнение бренда ${expanded.brandOverflow}, строки ${expanded.headOverflowPx}, панели ${expanded.panelOverflow}`, expanded.overflowX === 0 && expanded.overflowY === 0 && expanded.headOverflowPx === 0)}
</table>
<p class="note">Иконки: капля — силуэт (fill+stroke), снежинка и пар — линии (fill none, stroke 2 в сетке 24 = 1,5 px при 18). Состояния в кадре: капля активна (ink), снежинка и пар неактивны (muted #636361). Бейдж 22×22 = иконка 18 + рамка 1 + поле 1.</p>
<p class="note">Закрытие: тап по бренду — toggle; pointerdown вне плашки и панели — закрыть; Escape — закрыть; фокус возвращается на плашку. Панель — оверлей над картой (z-index выше островов), карта под ней не блокируется вне её рамки.</p>
</html>
`;
  writeFileSync(join(OUT_DIR, "index.html"), html, "utf8");

  rmSync(MIRROR_DIR, { recursive: true, force: true });
  mkdirSync(MIRROR_DIR, { recursive: true });
  cpSync(OUT_DIR, MIRROR_DIR, { recursive: true });

  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  server.kill();
  rmSync(SITE, { recursive: true, force: true });
}
