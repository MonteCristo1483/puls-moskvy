// Снимки и замеры образца: node design/sheet-specimen/shoot.mjs
// Playwright ищется в node_modules репозитория: PLAYWRIGHT_IMPORT=путь-к-index.js
import { mkdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const base = process.env.SHEET_URL ?? "http://localhost:4312/";
const shots = resolve(here, "shots");

const load = async () => {
  const candidates = [
    process.env.PLAYWRIGHT_IMPORT,
    resolve(here, "../../web/node_modules/playwright/index.js"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      return await import(pathToFileURL(resolve(candidate)).href);
    } catch {
      /* следующий кандидат */
    }
  }
  return import("playwright");
};

const loaded = await load();
const chromium = loaded.chromium ?? loaded.default?.chromium;
if (!chromium) throw new Error("playwright не найден: задайте PLAYWRIGHT_IMPORT");

const VIEWPORTS = [
  { name: "mobile-390x844-dpr2", width: 390, height: 844, deviceScaleFactor: 2 },
  { name: "desktop-1280x720-dpr1", width: 1280, height: 720, deviceScaleFactor: 1 },
];

const CONTRAST = {
  paper: "#f5f5f2",
  ink: "#0b0b0c",
  line: "#2e2e30",
  acid: "#bfe21a",
  danger: "#e21e28",
};

const luminance = (hex) => {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const pair = (fg, bg) => {
  const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
  return Number(((a + 0.05) / (b + 0.05)).toFixed(2));
};

const contrastTable = [
  ["чернила на бумаге", CONTRAST.ink, CONTRAST.paper],
  ["линия на бумаге", CONTRAST.line, CONTRAST.paper],
  ["бумага на чернилах", CONTRAST.paper, CONTRAST.ink],
  ["кислота на чернилах", CONTRAST.acid, CONTRAST.ink],
  ["чернила на кислоте", CONTRAST.ink, CONTRAST.acid],
  ["кислота на бумаге", CONTRAST.acid, CONTRAST.paper],
  ["danger на бумаге", CONTRAST.danger, CONTRAST.paper],
  ["danger на чернилах", CONTRAST.danger, CONTRAST.ink],
].map(([name, fg, bg]) => ({ name, fg, bg, ratio: pair(fg, bg) }));

const measure = () => {
  const px = (value) => Number.parseFloat(value);
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const round = (v) => Math.round(v * 10) / 10;
    return {
      x: round(r.x), y: round(r.y), w: round(r.width), h: round(r.height),
      right: round(r.right), bottom: round(r.bottom),
    };
  };
  const q = (sel) => document.querySelector(sel);
  const all = (sel) => [...document.querySelectorAll(sel)];

  const field = px(getComputedStyle(q(".sheet")).getPropertyValue("--field"));
  const ruler = px(getComputedStyle(q(".sheet")).getPropertyValue("--ruler"));
  const tick = px(getComputedStyle(q(".sheet")).getPropertyValue("--tick"));
  const major = px(getComputedStyle(q(".sheet")).getPropertyValue("--major"));

  const texts = [];
  for (const el of document.querySelectorAll("body *")) {
    const hasText = [...el.childNodes].some(
      (n) => n.nodeType === 3 && n.textContent.trim().length > 0,
    );
    if (!hasText) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none") continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    texts.push({
      text: el.textContent.trim().slice(0, 28),
      size: px(cs.fontSize),
      color: cs.color,
      weight: cs.fontWeight,
      family: cs.fontFamily,
    });
  }

  const filterUsers = [];
  for (const el of document.querySelectorAll("body *")) {
    const cs = getComputedStyle(el);
    if (cs.filter !== "none") filterUsers.push(["filter", el.className]);
    if (cs.backdropFilter && cs.backdropFilter !== "none")
      filterUsers.push(["backdrop-filter", el.className]);
  }

  const blocks = [
    "board", "chart", "donut", "figures", "c1", "c2", "c3",
    "stamp", "notes", "edge", "dim", "scalebar", "chart2",
  ].map((name) => ({ name, el: q(`.${name}`), box: rect(q(`.${name}`)) }));

  const overlaps = [];
  for (let i = 0; i < blocks.length; i += 1) {
    for (let j = i + 1; j < blocks.length; j += 1) {
      const a = blocks[i].box;
      const b = blocks[j].box;
      if (!a || !b) continue;
      const w = Math.min(a.right, b.right) - Math.max(a.x, b.x);
      const h = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y);
      if (w > 1 && h > 1)
        overlaps.push({ pair: `${blocks[i].name}×${blocks[j].name}`, w: Math.round(w), h: Math.round(h) });
    }
  }

  const sheetRect = rect(q(".sheet"));
  const canvasRect = rect(q(".canvas"));
  const outsideCanvas = [];
  for (const el of document.querySelectorAll(".canvas > *")) {
    const r = rect(el);
    const cs = getComputedStyle(el);
    if (cs.display === "none") continue;
    if (r.x < canvasRect.x - 1 || r.right > canvasRect.right + 1 ||
        r.y < canvasRect.y - 1 || r.bottom > canvasRect.bottom + 1) {
      outsideCanvas.push({ cls: el.className, box: r });
    }
  }
  const clipped = [];
  for (const el of document.querySelectorAll(".canvas > *")) {
    const r = rect(el);
    const cs = getComputedStyle(el);
    if (cs.display === "none") continue;
    if (r.x < sheetRect.x - 0.5 || r.right > sheetRect.right + 0.5 ||
        r.y < sheetRect.y - 0.5 || r.bottom > sheetRect.bottom + 0.5) {
      clipped.push({ cls: el.className, box: r });
    }
  }

  const plateHeights = all(".plate").map((el) => Math.round(el.getBoundingClientRect().height));
  const leaderEnds = all(".lead").map((el) => {
    const plate = el.parentElement.querySelector(".plate");
    const pr = plate.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const matrix = new DOMMatrixReadOnly(cs.transform);
    const angle = Math.atan2(matrix.b, matrix.a);
    const len = Number.parseFloat(cs.width);
    const x = pr.left + el.offsetLeft + len * Math.cos(angle);
    const y = pr.top + el.offsetTop + len * Math.sin(angle);
    const hit = ["board", "chart", "donut"].filter((name) => {
      const r = q(`.${name}`).getBoundingClientRect();
      return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    });
    return { x: Math.round(x), y: Math.round(y), deg: Math.round((angle * 180) / Math.PI), hits: hit };
  });

  return {
    viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
    tokens: field ? {
      field, ruler, tickStep: tick, majorStep: major,
    } : null,
    frame: rect(q(".frame")),
    canvas: rect(q(".canvas")),
    rulerX: rect(q(".ruler--x")),
    rulerY: rect(q(".ruler--y")),
    rulerLabels: { x: all(".ruler--x .ruler__lab").length, y: all(".ruler--y .ruler__lab").length },
    plateHeights,
    stamp: rect(q(".stamp")),
    blocks: Object.fromEntries(blocks.map((b) => [b.name, b.box])),
    leaderEnds,
    minFontSize: texts.length ? Math.min(...texts.map((t) => t.size)) : null,
    smallTexts: texts.filter((t) => t.size < 12).map((t) => `${t.size}px «${t.text}»`),
    fontSizes: [...new Set(texts.map((t) => t.size))].sort((a, b) => a - b),
    overlaps,
    clipped,
    outsideCanvas,
    filterUsers,
    fontLoaded: document.fonts.check('400 12px "Martian Mono"', "Пульс"),
    usedFamilies: [...new Set(texts.map((t) => t.family))],
    scroll: {
      width: document.documentElement.scrollWidth,
      height: document.documentElement.scrollHeight,
      clientW: document.documentElement.clientWidth,
      clientH: document.documentElement.clientHeight,
    },
    cssVars: {
      paper: getComputedStyle(document.documentElement).getPropertyValue("--paper").trim(),
      ink: getComputedStyle(document.documentElement).getPropertyValue("--ink").trim(),
      line: getComputedStyle(document.documentElement).getPropertyValue("--line").trim(),
      acid: getComputedStyle(document.documentElement).getPropertyValue("--acid").trim(),
      danger: getComputedStyle(document.documentElement).getPropertyValue("--danger").trim(),
    },
  };
};

const browser = await chromium.launch();
const report = { url: base, contrast: contrastTable, shots: [] };

for (const vp of VIEWPORTS) {
  const context = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor: vp.deviceScaleFactor,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const external = [];
  page.on("request", (req) => {
    if (!req.url().startsWith(base.replace(/\/$/, ""))) external.push(req.url());
  });
  const failures = [];
  page.on("requestfailed", (req) => failures.push(req.url()));

  await page.goto(base, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(120);
  await mkdir(shots, { recursive: true });
  const file = `${vp.name}.png`;
  await page.screenshot({ path: resolve(shots, file) });
  const data = await page.evaluate(measure);

  report.shots.push({ ...vp, file: `shots/${file}`, external, failures, ...data });
  await context.close();
}

await browser.close();
await writeFile(resolve(here, "shots/report.json"), JSON.stringify(report, null, 2), "utf8");
console.log(JSON.stringify(report, null, 2));
