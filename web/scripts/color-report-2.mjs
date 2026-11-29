#!/usr/bin/env node
// Числа приёмки второй итерации цвета (D/E/F) по пикселям кадров + gallery.html.
//
// 1) Палитры D/E/F читаются из `app/v3d/color-modes.ts` (единственный источник
//    токенов) и проверяются ДВАЖДЫ: как токен и как пиксель — шейдер множит
//    крышу на 1,215, поэтому «на кадре» светлее токена (норма ≥3,0:1 день).
// 2) По PNG 390×844 DPR2: доля каждой краски, бумаги, ink, кислоты, контраст к
//    фону кадра, ΔL* между соседними красками (по замеренным цветам, не токенам).
// 3) Пишет metrics.json и gallery.html рядом с кадрами.
//
// Классификация пикселя — по ближайшему ОЖИДАЕМОМУ цвету пикселя (токен ×
// множитель поверхности), а не по токену: иначе свет часа уводит пиксель.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readPng } from "./png-pixels.mjs";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SHOTS = join(WEB_ROOT, "shots", process.env.SHOT_DIR ?? "color-system-2026-11-30");
const SOURCE = join(WEB_ROOT, "app", "v3d", "color-modes.ts");
const PAPER = "#f2f1ec";
const ACID = "#d4ef4e";

/* ------------------------------------------------------------------ цвет */
const parseHex = (h) => [1, 3, 5].map((i) => parseInt(h.replace("#", "").slice(i - 1, i + 1), 16));
const toLin = (v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const toSrgb = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
const luminance = ([r, g, b]) => 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
const contrast = (a, b) => {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};
const lab = ([r, g, b]) => {
  const R = toLin(r), G = toLin(g), B = toLin(b);
  const X = R * 0.4124564 + G * 0.3575761 + B * 0.1804375;
  const Yv = R * 0.2126729 + G * 0.7151522 + B * 0.072175;
  const Z = R * 0.0193339 + G * 0.119192 + B * 0.9503041;
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t) / 116 + 16 / 116);
  const fx = f(X / 0.95047), fy = f(Yv), fz = f(Z / 1.08883);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
};
const dE = (a, b) => {
  const [l1, a1, b1] = lab(a);
  const [l2, a2, b2] = lab(b);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
};
const hex = (rgb) => "#" + rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
const NIGHT_K = 0.9;

/* --------------------------------------------------- чтение палитр из кода */

function readPalettes(modes) {
  const text = readFileSync(SOURCE, "utf8");
  const consts = {};
  for (const m of text.matchAll(
    /const (\w+) = \{ day: "(#[0-9a-f]{6})", night: "(#[0-9a-f]{6})" \};/g,
  )) {
    consts[m[1]] = { day: m[2], night: m[3] };
  }
  const out = {};
  for (const mode of modes) {
    const block = new RegExp(
      `const PALETTE_${mode.toUpperCase()}: Palette = \\{([\\s\\S]*?)\\n\\};`,
    ).exec(text)?.[1];
    if (!block) throw new Error(`нет палитры ${mode}`);
    const stepsRaw = block.slice(block.indexOf("steps: ["));
    const steps = [];
    for (const line of stepsRaw.split("\n")) {
      const key = /key: "([^"]+)"/.exec(line);
      const label = /label: "([^"]+)"/.exec(line);
      if (!key || !label) continue;
      const spread = /\.\.\.(\w+)/.exec(line);
      const day = /day: "(#[0-9a-f]{6})"/.exec(line);
      const night = /night: "(#[0-9a-f]{6})"/.exec(line);
      const tokens = spread
        ? consts[spread[1]]
        : day && night
          ? { day: day[1], night: night[1] }
          : null;
      if (!tokens) throw new Error(`ступень ${key[1]} без токенов`);
      steps.push({ key: key[1], label: label[1], ...tokens });
    }
    const surface = /surface: "(roof|wall|volume)"/.exec(block)?.[1] ?? "volume";
    const title = /title: "([^"]+)"/.exec(block)?.[1] ?? mode;
    const summary = /summary: "([^"]+)"/.exec(block)?.[1] ?? "";
    const legend = /legend:\s*\n?\s*"([^"]+)"/.exec(block)?.[1] ?? "";
    out[mode] = { mode, title, summary, legend, surface, steps };
  }
  return out;
}

/* ------------------------------------------- что выйдет на пикселях */

const renderPixel = (tokenHex, gain) => {
  const rgb = parseHex(tokenHex);
  return rgb.map((v) => Math.round(Math.min(255, Math.max(0, toSrgb(Math.min(1, toLin(v) * gain)) * 255))));
};

/** Множители шейдера: крыша 1,215; стена 0,82…1,14 (берём 1,0). */
const GAIN = { roof: 0.82 + 0.55 * 0.718, wall: 1.0 };

function paletteNumbers(palette) {
  const paper = parseHex(PAPER);
  const gain = GAIN[palette.surface === "wall" ? "wall" : "roof"];
  const day = palette.steps.map((step) => {
    const token = parseHex(step.day);
    const px = renderPixel(step.day, gain);
    return {
      key: step.key,
      label: step.label,
      token: step.day,
      pixel: hex(px),
      tokenContrast: contrast(token, paper),
      pixelContrast: contrast(px, paper),
      L: lab(px)[0],
    };
  });
  const night = palette.steps.map((step) => {
    const px = renderPixel(step.day, NIGHT_K);
    return { pixel: hex(px), contrast: contrast(px, paper), L: lab(px)[0] };
  });
  const dayDelta = day.slice(1).map((s, i) => Math.abs(s.L - day[i].L));
  const nightDelta = night.slice(1).map((s, i) => Math.abs(s.L - night[i].L));
  return {
    ...palette,
    day,
    night,
    dayDelta,
    nightDelta,
    dayMinContrast: Math.min(...day.map((d) => d.pixelContrast)),
    nightMinContrast: Math.min(...night.map((d) => d.contrast)),
    dayMinDelta: Math.min(...dayDelta),
    nightMinDelta: Math.min(...nightDelta),
  };
}

/* ------------------------------------------------------ замер по кадру */

function frameMetrics(file, palette, night) {
  const image = readPng(join(SHOTS, file));
  const { width, height, data } = image;
  const total = width * height;
  const paper = parseHex(PAPER);
  const gain = NIGHT_K * (night ? 1 : 1);
  // Ожидаемые цвета пикселя: день — свои множители, ночь — uNightPaint.
  const expected = palette.steps.map((step) => {
    if (night) return renderPixel(step.day, NIGHT_K);
    return renderPixel(step.day, GAIN[palette.surface === "wall" ? "wall" : "roof"]);
  });
  const tolerance = night ? 16 : palette.surface === "wall" ? 20 : 14;

  const sums = expected.map(() => ({ r: 0, g: 0, b: 0, n: 0, bins: new Map() }));
  let acid = 0, paperPx = 0, inkPx = 0;

  // Фон кадра — мода верхней полосы (лист днём, «небо» ночью у A/B/C).
  const bg = new Map();
  for (let y = Math.round(height * 0.06); y < Math.round(height * 0.16); y++) {
    for (let x = 0; x < width; x += 2) {
      const i = (y * width + x) * 4;
      const k = `${data[i] >> 3},${data[i + 1] >> 3},${data[i + 2] >> 3}`;
      const e = bg.get(k) ?? { r: 0, g: 0, b: 0, n: 0 };
      e.r += data[i]; e.g += data[i + 1]; e.b += data[i + 2]; e.n++;
      bg.set(k, e);
    }
  }
  const be = [...bg.values()].sort((a, b) => b.n - a.n)[0];
  const background = be ? [be.r / be.n, be.g / be.n, be.b / be.n] : paper;

  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const chroma = mx - mn;
    const luma = luminance([r, g, b]);
    // Краски — насыщенные (chroma ≥ 8): ink и бумага нейтральны, поэтому
    // «самая тёмная краска» не должна уезжать в ink только по яркости.
    if (chroma < 8) {
      if (luma < 0.45) inkPx++;
      else paperPx++;
      continue;
    }
    if (chroma >= 45) {
      const c = [r / 255, g / 255, b / 255];
      const M = Math.max(...c), m = Math.min(...c), d = M - m;
      let h = 0;
      if (d !== 0) {
        if (M === c[0]) h = ((c[1] - c[2]) / d) % 6;
        else if (M === c[1]) h = (c[2] - c[0]) / d + 2;
        else h = (c[0] - c[1]) / d + 4;
        h *= 60;
        if (h < 0) h += 360;
      }
      if (h >= 60 && h <= 100) { acid++; continue; }
    }
    let best = -1;
    let bestD = tolerance;
    for (let k = 0; k < expected.length; k++) {
      const d = dE([r, g, b], expected[k]);
      if (d < bestD) { bestD = d; best = k; }
    }
    if (best < 0) continue;
    const cell = sums[best];
    cell.r += r; cell.g += g; cell.b += b; cell.n++;
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const bin = cell.bins.get(key);
    if (bin) { bin.r += r; bin.g += g; bin.b += b; bin.n++; }
    else cell.bins.set(key, { r, g, b, n: 1 });
  }

  const classes = sums.map((cell, i) => {
    if (cell.n === 0) return null;
    const dominant = [...cell.bins.values()].sort((a, b) => b.n - a.n)[0];
    const rgb = [dominant.r / dominant.n, dominant.g / dominant.n, dominant.b / dominant.n];
    return {
      key: palette.steps[i].key,
      label: palette.steps[i].label,
      hex: hex(rgb),
      share: (cell.n / total) * 100,
      L: lab(rgb)[0],
      contrast: contrast(rgb, background),
      contrastPaper: contrast(rgb, paper),
    };
  }).filter(Boolean);

  const byL = [...classes].sort((a, b) => b.L - a.L);
  const deltas = byL.slice(1).map((c, i) => ({
    from: byL[i].key,
    to: c.key,
    dL: Math.abs(byL[i].L - c.L),
  }));

  return {
    file,
    classes,
    paints: classes.length,
    paintedShare: classes.reduce((s, c) => s + c.share, 0),
    minContrast: classes.length ? Math.min(...classes.map((c) => c.contrast)) : null,
    minContrastPaper: classes.length ? Math.min(...classes.map((c) => c.contrastPaper)) : null,
    deltas,
    minDelta: deltas.length ? Math.min(...deltas.map((d) => d.dL)) : null,
    acidShare: (acid / total) * 100,
    paperShare: (paperPx / total) * 100,
    inkShare: (inkPx / total) * 100,
    background: hex(background),
    backgroundContrast: classes.length
      ? Math.min(...classes.map((c) => contrast(parseHex(c.hex), background)))
      : null,
  };
}

/* ------------------------------------------------------------ сборка */

const MODES = ["d", "e", "f"];
const palettes = readPalettes(MODES);
const numbers = Object.fromEntries(MODES.map((m) => [m, paletteNumbers(palettes[m])]));
const frames = JSON.parse(readFileSync(join(SHOTS, "frames.json"), "utf8"));

const results = frames.frames
  .filter((f) => f.name !== "default-day")
  .map((frame) => {
    const mode = /color=([def])/.exec(frame.query)?.[1];
    if (!mode) throw new Error(`кадр без ?color=: ${frame.name}`);
    const night = /ночь/.test(frame.note);
    return { ...frame, mode, night, metrics: frameMetrics(frame.file, palettes[mode], night) };
  });

const fmt = (v, d = 2) => (v === null || v === undefined ? "—" : v.toFixed(d));

writeFileSync(
  join(SHOTS, "metrics.json"),
  JSON.stringify({ paper: PAPER, acid: ACID, palettes: numbers, frames: results }, null, 2),
  "utf8",
);

console.log(`PAPER ${PAPER}`);
for (const mode of MODES) {
  const p = numbers[mode];
  console.log(`\nПАЛИТРА ${mode.toUpperCase()} — ${p.title} (${p.surface})`);
  console.log(`  легенда: ${p.legend}`);
  console.log(
    `  день: ${p.day.map((d) => `${d.label} ${d.token}→${d.pixel} L*${fmt(d.L, 1)} ${fmt(d.pixelContrast)}:1`).join(" · ")}`,
  );
  console.log(
    `  день: мин. контраст ${fmt(p.dayMinContrast)}:1 · ΔL* соседних ${p.dayDelta.map((d) => fmt(d, 1)).join("/")}`,
  );
  console.log(
    `  ночь: ${p.night.map((d, i) => `${p.day[i].label} ${d.pixel} L*${fmt(d.L, 1)} ${fmt(d.contrast)}:1`).join(" · ")}`,
  );
  console.log(
    `  ночь: мин. контраст ${fmt(p.nightMinContrast)}:1 · ΔL* соседних ${p.nightDelta.map((d) => fmt(d, 1)).join("/")}`,
  );
}
for (const f of results) {
  const m = f.metrics;
  console.log(
    `\n${f.name.padEnd(10)} красок ${m.paints} · под цветом ${fmt(m.paintedShare, 1)} % · бумага ${fmt(m.paperShare, 1)} % · ink ${fmt(m.inkShare, 1)} % · кислота ${fmt(m.acidShare, 2)} %`,
  );
  console.log(
    `  контраст к фону ${fmt(m.minContrast)}:1 (к бумаге ${fmt(m.minContrastPaper)}:1) · ΔL* ${fmt(m.minDelta, 1)} · фон ${m.background} · ${m.classes.map((c) => `${c.key} ${fmt(c.share, 1)}%`).join(" ")}`,
  );
}

/* ------------------------------------------------------------ галерея */

const REFERENCE_TABLE = [
  ["краска = сущность, не градиент", "на кадре 1–5 красок: сталь 2,5–2,8 %, красный 0,4–1,3 %, оранжевый 2,3 %, кислота 0,2–2,3 %", "4 класса данных разными тонами (D/E/F), без шкалы яркости", "легенда в одну строку: «что к чему» без обучения"],
  ["бумага — 57–70 % кадра, ink 7–14 %", "контраст заливок 3,9–13,6:1 к бумаге", "стены/крыши бумагой, ink-кромка 1 px на каждом объёме", "объём читается без заливки всего города"],
  ["крыша — носитель цвета, стена — материал", "крыша L* 33–48, стена L* 80–95", "краска на крыше (D/E), стены бумага", "при pitch 55° видно именно крыши"],
  ["тень внутри тона ΔL* 2–4", "ΔL* 2–4 внутри кластера", "свет часа даёт тень, палитра — нет", "объём, а не плоская карта"],
  ["«дорогой» печатный край", "ink 7,4–14,5 % днём, 30,6 % ночью", "LineSegments 1 px (уже в сцене)", "диорама, а не заливка"],
  ["кислота — только акцент", "0,07–2,31 % площади", "selection + зелень, ≤5 %", "акцент не спорит с данными"],
  ["hazard-торец плиты", "оранжевый 2,07 % на листе свотчей", "плита с hazard уже есть", "«макет на столе»"],
  ["ночь: светлый лист, тёмная плита", "бумага 61 %, ink 30,6 %, дома L* 8–38", "ночной подъём краски крыши, лист не темнеет", "ночь без потери данных"],
];

const refTable = `<table><thead><tr><th>приём с референса</th><th>числа</th><th>как повторено</th><th>зачем пользователю</th></tr></thead><tbody>${REFERENCE_TABLE.map(
  (r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`,
).join("")}</tbody></table>`;

function legendTable(mode) {
  const p = numbers[mode];
  const rows = p.day
    .map(
      (d, i) => `<tr>
      <td><span class="chip" style="background:${d.pixel}"></span>${d.label}</td>
      <td><code>${d.token}</code> → ${d.pixel}</td>
      <td>L* ${fmt(d.L, 1)}</td>
      <td>${fmt(d.pixelContrast)}:1</td>
      <td>${i > 0 ? fmt(p.dayDelta[i - 1], 1) : "—"}</td>
      <td><span class="chip" style="background:${p.night[i].pixel}"></span>${fmt(p.night[i].contrast)}:1</td>
      <td>${i > 0 ? fmt(p.nightDelta[i - 1], 1) : "—"}</td>
    </tr>`,
    )
    .join("");
  return `<table class="legend"><thead><tr><th>класс</th><th>токен → пиксель</th><th>L*</th><th>контраст к бумаге</th><th>ΔL* к пред.</th><th>ночь</th><th>ΔL* ночь</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function card(f) {
  const m = f.metrics;
  return `<figure>
  <div class="pair">
    <img src="${f.file}" alt="${f.name}">
    <img src="${f.grayFile}" alt="${f.name} серый">
  </div>
  <figcaption>
    <div class="title">${f.name} · ${f.note}</div>
    <div class="line"><code>?${f.query}</code></div>
    <div class="line">красок <b>${m.paints}</b> · под цветом <b>${fmt(m.paintedShare, 1)} %</b> · бумага ${fmt(m.paperShare, 1)} % · ink ${fmt(m.inkShare, 1)} % · кислота <b>${fmt(m.acidShare, 2)} %</b></div>
    <div class="line">контраст к фону <b>${fmt(m.minContrast)}:1</b> · к бумаге ${fmt(m.minContrastPaper)}:1 · мин. ΔL* <b>${fmt(m.minDelta, 1)}</b> · фон ${m.background}</div>
    <div class="line">${m.classes.map((c) => `<span class="chip" style="background:${c.hex}"></span>${c.label} — ${fmt(c.share, 1)} %`).join(" · ")}</div>
  </figcaption>
</figure>`;
}

const html = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Цвет домов D/E/F · 3D · 30.11.2026</title>
<style>
  :root { --paper:#F2F1EC; --ink:#0B0B0C; --rule:#c9c5ba; --muted:#3d3b36; }
  * { box-sizing:border-box; }
  body { margin:0; padding:28px 16px 72px; background:var(--paper); color:var(--ink);
         font:14px/1.5 ui-sans-serif, system-ui, "Segoe UI", -apple-system, sans-serif; }
  .wrap { max-width:1080px; margin:0 auto; }
  h1 { font-size:22px; margin:0 0 8px; letter-spacing:.01em; }
  h2 { font-size:17px; margin:40px 0 8px; }
  h3 { font-size:15px; margin:22px 0 6px; }
  p.hint { margin:0 0 10px; max-width:880px; color:var(--muted); }
  .grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(360px,1fr)); gap:30px; }
  figure { margin:0; }
  .pair { display:flex; gap:6px; }
  .pair img { width:50%; border:1px solid var(--rule); display:block; height:auto; }
  figcaption { margin-top:8px; font-size:12.5px; }
  .title { font-weight:600; margin-bottom:4px; font-size:13.5px; }
  .line { color:var(--muted); }
  table { border-collapse:collapse; margin:10px 0 0; font-size:12.5px; width:100%; }
  th, td { border-bottom:1px solid var(--rule); padding:6px 8px 6px 0; text-align:left; vertical-align:top; }
  th { font-weight:600; }
  .legend td { white-space:nowrap; }
  .chip { display:inline-block; width:13px; height:13px; border:1px solid rgba(0,0,0,.25);
          margin-right:6px; vertical-align:-2px; }
  code { font-size:12px; }
  .note { border-left:3px solid var(--ink); padding:8px 12px; margin:14px 0; background:#eae7df; }
</style>
</head>
<body><div class="wrap">
<h1>Цвет домов · вторая итерация: D / E / F</h1>
<p class="hint">Кадры 390×844 DPR2 (<code>?scene=3d</code>), один ракурс и место; день закреплён <code>t=13:00</code>, ночь — <code>t=22:00</code>; HUD выключен, карточка закрыта. Слева цвет, справа та же сцена в градациях серого (проверка «не только цветом»). Контраст — WCAG 2.1 к фону кадра и к бумаге ${PAPER}; ΔL* — CIE Lab по пикселям кадра.</p>
<p class="hint">Норма приёмки: контраст заливки ≥3,0:1 днём и ≥4,5:1 ночью · ΔL* соседних красок ≥7 · красок ≤5 + бумага + ink · кислота ≤5 %.</p>

<h2>Что взято с референсов</h2>
<p class="hint">15 кадров разобраны по пикселям (sharp): доля площади каждой краски, L*, контраст к бумаге, ink, кислота, слои L* внутри кластера. Ниже — приёмы, которые повторены в D/E/F, и числа, на которых они стоят.</p>
${refTable}

<div class="note"><b>Главный вывод разбора:</b> на референсах краска занимает 10–25 % кадра, бумага 57–70 %, ink 7–30 %;
цвет живёт на КРЫШЕ (L* 33–48), стены — материал (L* 80–95); внутри одного тона тень даёт ΔL* 2–4, а не 8.
Поэтому вторая итерация не заливает город одним тоном, а кладёт ≤4 краски на крышу или стену и оставляет бумагу.</div>

<h2>Палитры</h2>
${MODES.map(
  (mode) => `<h3>${numbers[mode].title} — ${numbers[mode].summary}</h3>
  <p class="hint">${numbers[mode].legend}</p>
  ${legendTable(mode)}`,
).join("")}

<h2>Кадры</h2>
<div class="grid">${results.map(card).join("")}</div>

<h2>Как повторить</h2>
<p class="hint"><code>node scripts/color-shots-2.mjs</code> — кадры; <code>node scripts/color-report-2.mjs</code> — числа и эта страница.
Дефолтный кадр (<code>?scene=3d</code> без <code>?color=</code>) сверен попиксельно: см. <code>verify/</code>.</p>
</div></body></html>`;

writeFileSync(join(SHOTS, "gallery.html"), html, "utf8");
console.log(`\n${join(SHOTS, "gallery.html")}`);
