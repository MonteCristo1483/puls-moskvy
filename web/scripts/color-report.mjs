#!/usr/bin/env node
// Числа приёмки по кадрам и по палитре (Node, без Python и внешних пакетов).
//
// 1) По палитре из `app/v3d/color-modes.ts` (единственный источник токенов):
//    контраст каждой ступени к бумаге, ΔL* между соседними ступенями.
// 2) По пикселям кадров 390×844 DPR2: ступени палитры, реально видимые в кадре
//    (классификация по направлению цвета — свет часа масштабирует токен, но не
//    меняет его оттенок), их контраст и ΔL*, % кислоты, доля бумаги и ink.
// 3) Пишет `metrics.json` и `gallery.html` рядом с кадрами.
//
// Контраст — WCAG 2.1 (sRGB → относительная яркость). Проверка метода:
// для #7a8ba7 на бумаге #F3F1EC выходит 3,06 — ровно как в документе §1.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readPng } from "./png-pixels.mjs";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SHOTS = join(WEB_ROOT, "shots", "color-2026-11-30");
const SOURCE = join(WEB_ROOT, "app", "v3d", "color-modes.ts");
const PAPER = "#F3F1EC";
const ACID = "#D4EF4E";

/* ------------------------------------------------------------------ цвет */

const parseHex = (hex) => {
  const value = hex.replace("#", "");
  return [
    parseInt(value.slice(0, 2), 16),
    parseInt(value.slice(2, 4), 16),
    parseInt(value.slice(4, 6), 16),
  ];
};

const toLinear = (v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

const luminance = ([r, g, b]) =>
  0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);

const contrast = (a, b) => {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

const L_STAR = (rgb) => {
  const y = luminance(rgb);
  return y > 216 / 24389 ? 116 * Math.cbrt(y) - 16 : (24389 / 27) * y;
};

const hex = (rgb) =>
  "#" + rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");

/* --------------------------------------------------------------- палитра */

function readPalettes() {
  const text = readFileSync(SOURCE, "utf8");
  const palettes = {};
  for (const mode of ["a", "b", "c"]) {
    const block = new RegExp(
      `const PALETTE_${mode.toUpperCase()}: Palette = \\{([\\s\\S]*?)\\n\\};`,
    );
    const match = text.match(block);
    if (!match) throw new Error(`в color-modes.ts нет палитры ${mode}`);
    const steps = [
      ...match[1].matchAll(/day: "(#[0-9a-f]{6})", night: "(#[0-9a-f]{6})"/g),
    ].map((m) => ({ day: m[1], night: m[2] }));
    if (steps.length === 0) throw new Error(`палитра ${mode} без ступеней`);
    palettes[mode] = { steps, paperMiddle: /paperMiddle: true/.test(match[1]) };
  }
  return palettes;
}

function paletteMetrics(palettes) {
  const paper = parseHex(PAPER);
  const out = {};
  for (const [mode, palette] of Object.entries(palettes)) {
    const asDay = (list) =>
      list.map((step, i) => ({
        step: i + 1,
        hex: step,
        contrast: contrast(parseHex(step), paper),
        L: L_STAR(parseHex(step)),
      }));
    const day = asDay(palette.steps.map((s) => s.day));
    const night = asDay(palette.steps.map((s) => s.night));
    const delta = (list) =>
      list.slice(1).map((step, i) => ({
        from: list[i].step,
        to: step.step,
        dL: Math.abs(step.L - list[i].L),
      }));
    out[mode] = {
      steps: palette.steps.length,
      paperMiddle: palette.paperMiddle,
      day,
      night,
      dayDelta: delta(day),
      nightDelta: delta(night),
      dayMinContrast: Math.min(...day.map((s) => s.contrast)),
      nightMinContrast: Math.min(...night.map((s) => s.contrast)),
      dayMinDelta: Math.min(...delta(day).map((d) => d.dL)),
      nightMinDelta: Math.min(...delta(night).map((d) => d.dL)),
    };
  }
  return out;
}

/* ---------------------------------------------------------------- пиксели */

const ACID_TEST = (r, g, b) => r > 190 && g > 220 && b < 110;
/** Ступень узнаём по направлению цвета: свет масштабирует токен, не hue. */
const COS_MIN = 0.998;
const STEP_MIN_SHARE = 0.0005;
const INK_LUM = 0.02;

function unit([r, g, b]) {
  const len = Math.hypot(r, g, b) || 1;
  return [r / len, g / len, b / len];
}

function frameMetrics(file, mode, night = false) {
  const image = readPng(join(SHOTS, file));
  const { width, height, data } = image;
  const total = width * height;
  const palette = mode ? readPalettes()[mode] : null;
  const tokens = palette
    ? palette.steps.map((step, i) => ({
        step: i + 1,
        day: parseHex(step.day),
        night: parseHex(step.night),
        dayUnit: unit(parseHex(step.day)),
        nightUnit: unit(parseHex(step.night)),
      }))
    : [];

  const sums = tokens.map(() => ({ r: 0, g: 0, b: 0, count: 0, bins: new Map() }));
  let acid = 0;
  let paperPx = 0;
  let inkPx = 0;
  // Ночь: ступени различаются светлотой при одном тоне, а тёмное небо тоже
  // синевато — поэтому ночью ступень берём как сине-серый кластер (chroma и
  // b > r), а не по косинусу к токену (нейтральный тёмный косинус проходит).
  const nightBins = new Map();
  const paper = parseHex(PAPER);
  const paperAlt = parseHex("#F2F1EC");

  // Фон кадра — самый частый цвет верхней полосы под шапкой: днём лист, ночью
  // «чернильное небо». Ночью земля и небо того же тона, что тёмные ступени, —
  // такие пиксели из ступеней исключаем по близости к фону.
  const bgSums = new Map();
  for (let y = Math.round(height * 0.06); y < Math.round(height * 0.16); y++) {
    for (let x = 0; x < width; x += 2) {
      const i = (y * width + x) * 4;
      const key = `${data[i] >> 3},${data[i + 1] >> 3},${data[i + 2] >> 3}`;
      const entry = bgSums.get(key) ?? { r: 0, g: 0, b: 0, n: 0 };
      entry.r += data[i];
      entry.g += data[i + 1];
      entry.b += data[i + 2];
      entry.n++;
      bgSums.set(key, entry);
    }
  }
  const bgEntry = [...bgSums.values()].sort((a, b) => b.n - a.n)[0];
  const background = bgEntry
    ? [bgEntry.r / bgEntry.n, bgEntry.g / bgEntry.n, bgEntry.b / bgEntry.n]
    : null;

  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    if (ACID_TEST(r, g, b)) {
      acid++;
      continue;
    }
    // бумага: лист и «бумажные» дома — светлые нейтральные
    if (
      Math.abs(r - paper[0]) + Math.abs(g - paper[1]) + Math.abs(b - paper[2]) < 26 ||
      Math.abs(r - paperAlt[0]) + Math.abs(g - paperAlt[1]) + Math.abs(b - paperAlt[2]) < 26
    ) {
      paperPx++;
      continue;
    }
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    if (night) {
      // Ночью земля/небо и тёмные ступени одного тона: собираем синеватые
      // кластеры, а «землю» отсеиваем как самый частый кластер (= фон кадра).
      if (chroma >= 8 && b >= r + 6) {
        const key = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
        const cell = nightBins.get(key) ?? { r: 0, g: 0, b: 0, n: 0 };
        cell.r += r;
        cell.g += g;
        cell.b += b;
        cell.n++;
        nightBins.set(key, cell);
      } else if (luminance([r, g, b]) < INK_LUM) {
        inkPx++;
      }
      continue;
    }
    // Ступень ищем ДО чернил: тёмная ступень бывает темнее, чем ink-порог.
    let best = -1;
    const len = Math.hypot(r, g, b);
    if (tokens.length && len >= 24 && chroma >= 8) {
      const [ur, ug, ub] = [r / len, g / len, b / len];
      let bestCos = COS_MIN;
      for (let k = 0; k < tokens.length; k++) {
        for (const key of ["dayUnit", "nightUnit"]) {
          const token = tokens[k][key];
          const cos = ur * token[0] + ug * token[1] + ub * token[2];
          if (cos > bestCos) {
            bestCos = cos;
            best = k;
          }
        }
      }
    }
    if (best < 0) {
      if (luminance([r, g, b]) < INK_LUM) inkPx++;
      continue;
    }
    const cell = sums[best];
    cell.r += r;
    cell.g += g;
    cell.b += b;
    cell.count++;
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const bin = cell.bins.get(key);
    if (bin) {
      bin.r += r;
      bin.g += g;
      bin.b += b;
      bin.n++;
    } else {
      cell.bins.set(key, { r, g, b, n: 1 });
    }
  }

  /**
   * Ночная лестница. Порядок ступени — по светлоте (все ступени одного тона).
   * Земля ночью попадает в тот же тон и по цвету неотличима от третьей ступени:
   * её кластер (самый частый) из лестницы убираем и говорим об этом числом.
   */
  const nightLadder = () => {
    const list = [...nightBins.values()]
      .filter((bin) => bin.n / total >= 0.001)
      .map((bin) => ({ rgb: [bin.r / bin.n, bin.g / bin.n, bin.b / bin.n], n: bin.n }))
      .sort((a, b) => b.n - a.n);
    const merged = [];
    for (const item of list) {
      const target = merged.find(
        (cluster) => Math.hypot(...cluster.rgb.map((v, k) => v - item.rgb[k])) < 6,
      );
      if (target) {
        target.rgb = target.rgb.map(
          (v, k) => (v * target.n + item.rgb[k] * item.n) / (target.n + item.n),
        );
        target.n += item.n;
      } else {
        merged.push({ rgb: [...item.rgb], n: item.n });
      }
    }
    const sorted = merged.sort((a, b) => b.n - a.n);
    const ground = sorted[0];
    const steps = sorted
      .slice(1)
      .filter((cluster) => cluster.n / total >= STEP_MIN_SHARE)
      .sort((a, b) => L_STAR(b.rgb) - L_STAR(a.rgb))
      .map((cluster, index) => ({
        step: index + 1,
        count: cluster.n,
        share: cluster.n / total,
        mean: cluster.rgb,
        dominant: cluster.rgb,
      }));
    return {
      steps,
      groundShare: ground ? (ground.n / total) * 100 : null,
      groundHex: ground ? hex(ground.rgb) : null,
    };
  };

  const nightResult = night ? nightLadder() : null;

  const seen = (nightResult ? nightResult.steps : sums.map((sum, i) => {
      if (sum.count === 0) return null;
      const mean = [sum.r / sum.count, sum.g / sum.count, sum.b / sum.count];
      const dominant = [...sum.bins.values()].sort((a, b) => b.n - a.n)[0];
      return {
        step: i + 1,
        count: sum.count,
        share: sum.count / total,
        mean,
        dominant: [dominant.r / dominant.n, dominant.g / dominant.n, dominant.b / dominant.n],
      };
    })
      .filter((entry) => entry && entry.share >= STEP_MIN_SHARE))
    .map((entry) => ({
      step: entry.step,
      hex: hex(entry.mean),
      dominant: hex(entry.dominant),
      share: entry.share * 100,
      contrast: contrast(entry.mean, paper),
      contrastDominant: contrast(entry.dominant, paper),
      L: L_STAR(entry.dominant),
      LMean: L_STAR(entry.mean),
    }))
    .sort((a, b) => a.step - b.step);

  const byL = [...seen].sort((a, b) => b.L - a.L);
  const deltas = byL.slice(1).map((entry, i) => ({
    from: byL[i].dominant,
    to: entry.dominant,
    dL: Math.abs(byL[i].L - entry.L),
  }));
  const byMean = [...seen].sort((a, b) => b.LMean - a.LMean);
  const deltasMean = byMean.slice(1).map((entry, i) => ({
    from: byMean[i].hex,
    to: entry.hex,
    dL: Math.abs(byMean[i].LMean - entry.LMean),
  }));


  return {
    file,
    width,
    height,
    mode,
    stepsSeen: seen.length,
    steps: seen,
    // Две меры: средний цвет ступени (вместе с освещёнными стенами и тенью)
    // и доминирующий цвет (крыши — самая большая плоская площадь ступени).
    minContrast: seen.length ? Math.min(...seen.map((s) => s.contrast)) : null,
    maxContrast: seen.length ? Math.max(...seen.map((s) => s.contrast)) : null,
    minContrastDominant: seen.length
      ? Math.min(...seen.map((s) => s.contrastDominant))
      : null,
    deltas,
    deltasMean,
    minDelta: deltas.length ? Math.min(...deltas.map((d) => d.dL)) : null,
    minDeltaMean: deltasMean.length ? Math.min(...deltasMean.map((d) => d.dL)) : null,
    acidShare: (acid / total) * 100,
    paperShare: (paperPx / total) * 100,
    inkShare: (inkPx / total) * 100,
    background: background ? hex(background) : null,
    backgroundContrast:
      background && seen.length
        ? Math.min(...seen.map((s) => contrast(parseHex(s.hex), background)))
        : null,
  };
}

/* --------------------------------------------------------------- сводка */

const palettes = readPalettes();
const pm = paletteMetrics(palettes);
const frames = JSON.parse(readFileSync(join(SHOTS, "frames.json"), "utf8"));

const results = frames.frames.map((frame) => {
  const mode = /color=([abc])/.exec(frame.query)?.[1] ?? null;
  const night = /ночь/.test(frame.note);
  return {
    name: frame.name,
    file: frame.file,
    grayFile: frame.grayFile,
    note: frame.note,
    query: frame.query,
    night,
    selection: frame.selection,
    mode,
    color: frameMetrics(frame.file, mode, night),
    gray: frameMetrics(frame.grayFile, null, night),
  };
});

writeFileSync(
  join(SHOTS, "metrics.json"),
  JSON.stringify({ paper: PAPER, acid: ACID, palettes: pm, frames: results, target: frames.target }, null, 2),
  "utf8",
);

/* ---------------------------------------------------------------- галерея */

const fmt = (value, digits = 2) => (value === null || value === undefined ? "—" : value.toFixed(digits));

function paletteTable(mode) {
  const palette = pm[mode];
  const rows = palette.day
    .map((step, i) => {
      const night = palette.night[i];
      const delta = palette.dayDelta[i];
      return `<tr><td>${step.step}</td><td><span class="chip" style="background:${step.hex}"></span>${step.hex}</td><td>${fmt(step.contrast)}:1</td><td>${fmt(step.L, 1)}</td><td>${delta ? fmt(delta.dL, 1) : "—"}</td><td><span class="chip" style="background:${night.hex}"></span>${night.hex}</td><td>${fmt(night.contrast)}:1</td></tr>`;
    })
    .join("");
  return `<table><thead><tr><th>ступень</th><th>день</th><th>контраст к бумаге</th><th>L*</th><th>ΔL* к след.</th><th>ночь</th><th>контраст</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function card(frame) {
  const c = frame.color;
  const palette = frame.mode ? pm[frame.mode] : null;
  const paletteRow = palette
    ? `<div class="line">палитра ${frame.mode.toUpperCase()}: ${palette.steps} ступ. · мин. контраст день ${fmt(palette.dayMinContrast)}:1 · ночь ${fmt(palette.nightMinContrast)}:1 · мин. ΔL* день ${fmt(palette.dayMinDelta, 1)} · ночь ${fmt(palette.nightMinDelta, 1)}</div>`
    : "";
  const steps = c.steps.length
    ? `<div class="line">ступени в кадре: ${c.steps.map((s) => `${s.step} — ${s.hex} (${fmt(s.share, 2)} %)`).join(" · ")}</div>`
    : "";
  return `<figure>
  <div class="pair">
    <img src="${frame.file}" alt="${frame.name}" />
    <img src="${frame.grayFile}" alt="${frame.name} серый" />
  </div>
  <figcaption>
    <div class="title">${frame.name} · ${frame.note}</div>
    <div class="line"><code>?${frame.query}</code></div>
    ${paletteRow}
    <div class="line">ступеней в кадре <b>${c.stepsSeen}</b> · контраст (крыши) ${fmt(c.minContrastDominant)}–${fmt(c.maxContrast)}:1 · контраст (среднее) ${fmt(c.minContrast)}:1 · ΔL* крыши ${fmt(c.minDelta, 1)} · ΔL* среднее ${fmt(c.minDeltaMean, 1)}</div>
    ${steps}
    <div class="line">кислота <b>${fmt(c.acidShare)} %</b> · бумага ${fmt(c.paperShare, 1)} % · ink ${fmt(c.inkShare, 1)} % · фон ${c.background} · контраст заливок к фону ${fmt(c.backgroundContrast)}:1</div>
  </figcaption>
</figure>`;
}

const html = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Цвет домов и выбор · 3D · 30.11.2026</title>
<style>
  :root { --paper:#F3F1EC; --ink:#0B0B0C; --rule:#c9c5ba; }
  * { box-sizing: border-box; }
  body { margin:0; padding:24px 16px 64px; background:var(--paper); color:var(--ink);
         font:14px/1.45 ui-sans-serif, system-ui, "Segoe UI", -apple-system, sans-serif; }
  h1 { font-size:20px; letter-spacing:.02em; margin:0 0 6px; }
  h2 { font-size:16px; margin:36px 0 10px; }
  .hint { margin:0 0 20px; max-width:860px; color:#3d3b36; }
  .grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(400px,1fr)); gap:28px; }
  figure { margin:0; }
  .pair { display:flex; gap:6px; }
  .pair img { width:50%; height:auto; border:1px solid var(--rule); display:block; }
  figcaption { margin-top:8px; font-size:12.5px; }
  .title { font-weight:600; margin-bottom:4px; }
  .line { color:#3d3b36; }
  table { border-collapse:collapse; margin:10px 0 0; font-size:12.5px; }
  th, td { border-bottom:1px solid var(--rule); padding:5px 9px 5px 0; text-align:left; }
  th { font-weight:600; }
  .chip { display:inline-block; width:12px; height:12px; border:1px solid var(--rule);
          margin-right:6px; vertical-align:-2px; }
  .wrap { max-width:1180px; margin:0 auto; }
  code { font-size:12px; }
</style>
</head>
<body><div class="wrap">
<h1>Цвет домов и подсветка выбора · 3D-сцена</h1>
<p class="hint">Кадры 390×844 DPR2 (<code>?scene=3d</code>), один ракурс — продуктовый вид, место — центр Москвы; день закреплён <code>t=13:00</code>, ночь — <code>t=22:00</code>. Карточка не открыта, HUD выключен. Слева — цвет, справа — та же сцена в градациях серого (проверка «не только цветом»). Контраст — WCAG 2.1 к бумаге ${PAPER}; ΔL* — CIE Lab по sRGB; ступени в кадре считаются по направлению цвета (свет часа масштабирует токен, но не меняет оттенок).</p>
<p class="hint">Дефолтный кадр (<code>?scene=3d</code> без <code>?color=</code>) сверен попиксельно до и после правки: <b>0 различающихся пикселей</b> из 1 316 640 — файлы <a href="verify/before.png">verify/before.png</a> и <a href="verify/after.png">verify/after.png</a>.</p>
<h2>Палитры (по токенам)</h2>
${["a", "b", "c"]
  .map(
    (mode) =>
      `<div class="line" style="margin-top:14px"><b>${mode.toUpperCase()}</b> — ${palettes[mode].steps.length} ступени${palettes[mode].paperMiddle ? ", середина бумагой" : ""}</div>${paletteTable(mode)}`,
  )
  .join("")}
<h2>Кадры</h2>
<div class="grid">${results.map(card).join("")}</div>
</div></body></html>`;

writeFileSync(join(SHOTS, "gallery.html"), html, "utf8");

/* ------------------------------------------------------------------ вывод */

for (const [mode, palette] of Object.entries(pm)) {
  console.log(`\nПАЛИТРА ${mode.toUpperCase()} — ${palette.steps} ступ.${palette.paperMiddle ? " (середина бумагой)" : ""}`);
  console.log(`  день: ${palette.day.map((s) => `${s.hex} ${fmt(s.contrast)}:1 L*${fmt(s.L, 1)}`).join(" · ")}`);
  console.log(`  ночь: ${palette.night.map((s) => `${s.hex} ${fmt(s.contrast)}:1 L*${fmt(s.L, 1)}`).join(" · ")}`);
  console.log(
    `  мин. контраст: день ${fmt(palette.dayMinContrast)}:1 / ночь ${fmt(palette.nightMinContrast)}:1; ` +
      `мин. ΔL*: день ${fmt(palette.dayMinDelta, 1)} / ночь ${fmt(palette.nightMinDelta, 1)}`,
  );
}

console.log("\nКАДРЫ (пиксели)");
for (const frame of results) {
  const c = frame.color;
  const steps = c.steps
    .map((s) => `${s.step}:${s.dominant}@${fmt(s.share, 2)}%(${fmt(s.contrastDominant)}:1)`)
    .join(" ");
  console.log(
    `${frame.name.padEnd(4)} ступеней ${c.stepsSeen} · контраст крыши ${fmt(c.minContrastDominant)}:1 · ` +
      `среднее ${fmt(c.minContrast)}:1 · ΔL* крыши ${fmt(c.minDelta, 1)} · ΔL* среднее ${fmt(c.minDeltaMean, 1)} · ` +
      `кислота ${fmt(c.acidShare)} % · бумага ${fmt(c.paperShare, 1)} % · ink ${fmt(c.inkShare, 1)} % · фон ${c.background}`,
  );
  console.log(`      ${steps}`);
}
console.log(`\n${SHOTS}`);
