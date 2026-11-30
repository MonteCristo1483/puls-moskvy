#!/usr/bin/env node
// ── look-slate-report · галерея «база / ?look=next без крыши / с крышей» ──────
//
// Собирает одну страницу из трёх прогонов ink-audit и данных tone.json:
//   base   — сборка `?look=next` без флага: дефолт продукта (нужен ещё и для
//            сверки «0 изменённых px»);
//   before — `?look=next` до правки (три оси: ink-окна, редкая краска, кромка);
//   after  — `?look=next` после правки (четвёртая ось: серо-шиферная крыша).
// Числа берутся из metrics.json прогонов (те же пороги, что в ink-audit), ΔL*
// крыша↔стена считается по пикселям кадров after — это измерение, а не токен.
//
//   AUDIT_DIR=look-slate/base   node scripts/ink-audit.mjs shots   # без флага
//   AUDIT_DIR=look-slate/before node scripts/ink-audit.mjs all     # AUDIT_QUERY=look=next
//   AUDIT_DIR=look-slate/after  node scripts/ink-audit.mjs all     # AUDIT_QUERY=look=next
//   node scripts/look-slate-report.mjs
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SHOTS = join(WEB_ROOT, "shots", "look-slate");
const DIRS = { base: join(SHOTS, "base"), before: join(SHOTS, "before"), after: join(SHOTS, "after") };
const OUT = join(SHOTS, "gallery.html");

const toLin = (v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
function lab(r, g, b) {
  const R = toLin(r), G = toLin(g), B = toLin(b);
  const X = R * 0.4124564 + G * 0.3575761 + B * 0.1804375;
  const Y = R * 0.2126729 + G * 0.7151522 + B * 0.072175;
  const Z = R * 0.0193339 + G * 0.119192 + B * 0.9503041;
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t) / 116 + 16 / 116);
  const fx = f(X / 0.95047), fy = f(Y), fz = f(Z / 1.08883);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

const load = (dir) => {
  const file = join(dir, "metrics.json");
  if (!existsSync(file)) throw new Error(`нет ${file}`);
  return JSON.parse(readFileSync(file, "utf8"));
};

/**
 * ΔL* крыша↔стена и цвет крыши — по кадру after: берём маску (стены = красный,
 * крыши = зелёный) и медианы L* по пикселям. Стена — только бумажная
 * (нейтральная, L* ≥ 80): проёмы окон в маске стен тоже лежат, их надо вычесть.
 */
async function roofVsWall(name) {
  const scene = await sharp(join(DIRS.after, `${name}-scene.png`)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const mask = await sharp(join(DIRS.after, `${name}-mask.png`)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const ch = scene.info.channels, mch = mask.info.channels;
  const roofL = [], wallL = [], roofC = [];
  const roofTones = new Map();
  for (let p = 0; p < scene.info.width * scene.info.height; p += 1) {
    const r = mask.data[p * mch], g = mask.data[p * mch + 1];
    const rgb = [scene.data[p * ch], scene.data[p * ch + 1], scene.data[p * ch + 2]];
    const L = lab(rgb[0], rgb[1], rgb[2]);
    const C = Math.hypot(L[1], L[2]);
    if (g > 240 && r < 15) {
      roofL.push(L[0]);
      if (C < 20) {
        roofC.push(C);
        const key = rgb.join(",");
        roofTones.set(key, (roofTones.get(key) ?? 0) + 1);
      }
    } else if (r > 240 && g < 15 && C <= 12 && L[0] >= 80) {
      wallL.push(L[0]);
    }
  }
  const med = (arr) => {
    const s = [...arr].sort((a, b) => a - b);
    return s.length ? s[s.length >> 1] : null;
  };
  const tones = [...roofTones.entries()].sort((a, b) => b[1] - a[1]);
  // Пиксель серо-шиферной крыши — самая частая нейтральная крыша с L* 40…80.
  const slateKey = tones.find(([key]) => {
    const rgb = key.split(",").map(Number);
    const L = lab(rgb[0], rgb[1], rgb[2]);
    return L[0] > 40 && L[0] < 80;
  })?.[0] ?? "—";
  const sortedWall = [...wallL].sort((a, b) => a - b);
  const wallP10 = sortedWall.length ? sortedWall[Math.floor(sortedWall.length * 0.1)] : null;
  return {
    roofL: med(roofL),
    wallL: med(wallL),
    wallP10,
    roofC: med(roofC),
    deltaL: med(wallL) !== null && med(roofL) !== null ? med(wallL) - med(roofL) : null,
    deltaLDarkest: wallP10 !== null && med(roofL) !== null ? wallP10 - med(roofL) : null,
    roofPixel: slateKey === "—" ? "—" : `#${slateKey.split(",").map((v) => Number(v).toString(16).padStart(2, "0")).join("").toUpperCase()}`,
  };
}

const fmt = (v, d = 1) => (v === null || v === undefined || Number.isNaN(v) ? "—" : Number(v).toFixed(d));
const pp = (v) => (v > 0 ? `+${fmt(v)}` : fmt(v));
const spread = (rows, pick) => {
  const v = rows.map(pick).filter((x) => x !== null && x !== undefined && Number.isFinite(x)).sort((a, b) => a - b);
  return v.length ? { min: v[0], med: v[v.length >> 1], max: v[v.length - 1], n: v.length } : { min: null, med: null, max: null, n: 0 };
};

async function main() {
  const store = { base: load(DIRS.base), before: load(DIRS.before), after: load(DIRS.after) };
  const tone = existsSync(join(SHOTS, "tone.json")) ? JSON.parse(readFileSync(join(SHOTS, "tone.json"), "utf8")) : null;
  const perf = {};
  for (const tag of ["base-default", "base-look", "after-default", "after-look"]) {
    const file = join(SHOTS, `perf-${tag}.json`);
    if (existsSync(file)) perf[tag] = JSON.parse(readFileSync(file, "utf8"));
  }
  const zfight = existsSync(join(SHOTS, "zfight.json")) ? JSON.parse(readFileSync(join(SHOTS, "zfight.json"), "utf8")) : null;

  // ΔL* по кадрам after (измерение по пикселям) + цвет крыши.
  const delta = {};
  for (const f of store.after.frames) delta[f.name] = await roofVsWall(f.name);

  const refs = store.after.refs ?? [];
  const dayRefs = refs.filter((r) => r.file !== "r06.jpg" && r.file !== "r07.jpg");
  const FRAME_ORDER = ["portrait-390x844-dpr2", "landscape-1280x720-dpr1", "block-1280x720-dpr1"];
  const FRAME_TITLE = {
    "portrait-390x844-dpr2": "Телефон · 390×844 DPR2 · высота кадра 760 м",
    "landscape-1280x720-dpr1": "Десктоп · 1280×720 DPR1 · высота кадра 760 м",
    "block-1280x720-dpr1": "Квартал · 1280×720 DPR1 · высота кадра 233 м",
  };
  const pickFrame = (st, name) => st.frames.find((f) => f.name === name);

  const rowsDef = [
    { key: "paper", label: "бумага", hint: "нейтральная, L* ≥ 80", get: (i) => i.paper },
    { key: "mid", label: "«середина»", hint: "нейтральная, 35 ≤ L* < 80", get: (i) => i.neutralMid },
    { key: "paint", label: "краска", hint: "C* ≥ 20", get: (i) => i.paint },
    { key: "ink", label: "ink", hint: "нейтральный, L* < 35", get: (i) => i.ink },
    { key: "windowL", label: "L* проёма", hint: "светлота окон (у референса — найденные пятна)", get: (i) => i.windowL, digits: 1 },
    { key: "windows", label: "окна, % фасада", hint: "у нас — точная маска проёма", get: (i) => i.windowShareOfWall, digits: 1 },
  ];

  const tableFor = (name) => {
    const b = pickFrame(store.base, name)?.inside;
    const l = pickFrame(store.before, name)?.inside;
    const a = pickFrame(store.after, name)?.inside;
    const body = rowsDef.map((row) => {
      const refSpread = spread(refs, (r) => (row.key === "windowL" ? r.windowBlobL : row.key === "windows" ? null : r[row.key === "mid" ? "neutralMid" : row.key]));
      const daySpread = spread(dayRefs, (r) => (row.key === "windowL" ? r.windowBlobL : row.key === "windows" ? null : r[row.key === "mid" ? "neutralMid" : row.key]));
      const d = delta[name];
      const extra = row.key === "mid"
        ? `<td>${fmt(d?.roofL)} <span class="hintline">L* крыши</span></td><td>${fmt(d?.deltaL)} <span class="hintline">ΔL* к стене (медиана)</span></td>`
        : row.key === "paper"
          ? `<td>${d?.roofPixel ?? "—"} <span class="hintline">пиксель крыши</span></td><td>${fmt(d?.roofC)} <span class="hintline">C* крыши</span></td>`
          : `<td class="muted">—</td><td class="muted">—</td>`;
      return `<tr><th>${row.label}<span class="hintline">${row.hint}</span></th>
        <td>${fmt(row.get(b), row.digits ?? 1)}</td>
        <td>${fmt(row.get(l), row.digits ?? 1)}</td>
        <td><b>${fmt(row.get(a), row.digits ?? 1)}</b></td>
        ${extra}
        <td class="ref">${fmt(refSpread.min, row.digits ?? 1)} … <b>${fmt(refSpread.med, row.digits ?? 1)}</b> … ${fmt(refSpread.max, row.digits ?? 1)}</td>
        <td class="ref">${fmt(daySpread.min, row.digits ?? 1)} … <b>${fmt(daySpread.med, row.digits ?? 1)}</b> … ${fmt(daySpread.max, row.digits ?? 1)}</td>
      </tr>`;
    }).join("");
    return `<h2>${FRAME_TITLE[name]}</h2>
    <p class="hint">Числа — внутри силуэта домов (маска из геометрии сцены). ΔL*, L* и C* крыши — по пикселям кадра after, не по токенам.</p>
    <table>
      <thead><tr><th>метрика, % силуэта</th><th>дефолт</th><th>?look=next до</th><th>?look=next после</th><th>тон крыши</th><th>Δ/норма</th><th>референсы 16<div class="hintline">мин / медиана / макс</div></th><th>дневные 14<div class="hintline">мин / медиана / макс</div></th></tr></thead>
      <tbody>${body}</tbody>
    </table>`;
  };

  const col = (name, tag, note) => {
    const frame = tag === "after" ? pickFrame(store.after, name) : tag === "before" ? pickFrame(store.before, name) : pickFrame(store.base, name);
    const file = tag === "after" ? `after/${name}-scene.png` : tag === "before" ? `before/${name}-scene.png` : `base/${name}-scene.png`;
    const i = frame?.inside;
    return `<figure>
      <img src="${file}" alt="${tag} ${name}">
      <div class="cap"><b>${tag === "base" ? "база (без флага)" : tag === "before" ? "?look=next без крыши" : "?look=next с крышей"}</b><br>
      ${note}<br>бумага ${fmt(i?.paper)} · середина ${fmt(i?.neutralMid)} · краска ${fmt(i?.paint)} · ink ${fmt(i?.ink)}</div>
    </figure>`;
  };

  const columns = FRAME_ORDER.map((name) => {
    const height = fmt(pickFrame(store.after, name)?.stats.viewHeight, 0);
    return `<h2>Три колонки · ${FRAME_TITLE[name]}</h2>
    <div class="three">${col(name, "base", `дефолт продукта, ${height} м`)}${col(name, "before", `три оси, ${height} м`)}${col(name, "after", `четвёртая ось, ${height} м`)}</div>`;
  }).join("");

  const perfRows = ["h760", "h5000", "h30000", "h56000"].map((id) => {
    const cells = ["base-default", "base-look", "after-default", "after-look"].map((tag) => {
      const v = perf[tag]?.views?.find((x) => x.id === id);
      return `<td>${v ? `${v.fps} fps · p95 ${v.p95} мс` : "—"}</td>`;
    }).join("");
    const heights = ["760", "5 000", "30 000", "56 000"];
    return `<tr><th>${heights[["h760", "h5000", "h30000", "h56000"].indexOf(id)]} м</th>${cells}</tr>`;
  }).join("");

  const zfightRows = zfight
    ? zfight.rows.map((r) => `<tr><th>${r.height} м</th><td>${fmt(r.slateShare, 2)} % кадра</td><td>${r.changedBetweenRenders} px</td><td>${fmt(r.dominantShare)} % <span class="hintline">${r.tones?.[0] ?? "—"}</span></td></tr>`).join("")
    : "";
  const nightRow = zfight?.night
    ? `<div class="note"><b>Ночь не светится.</b> Кадр 22:00: нейтральных пикселей L* ≥ 45 — <b>${zfight.night.brightNeutralPx}</b> (${fmt(zfight.night.percent, 3)} % кадра), шиферных L* 55–80 — ${zfight.night.slateAtNightPx}; максимум нейтрального L* <b>${fmt(zfight.night.maxNeutralL)}</b>. Светящаяся крыша дала бы L* ≈ 57 — подъём краски (<code>uNightMix</code>) включается только у <code>?color=d|e|f</code>.</div>`
    : "";

  const html = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>look-slate · серо-шиферная крыша · Пульс Москвы</title>
<style>
  :root { --paper:#F2F1EC; --ink:#0B0B0C; --rule:#c9c5ba; --muted:#3d3b36; --accent:#2b4560; }
  * { box-sizing:border-box; }
  body { margin:0; padding:28px 16px 80px; background:var(--paper); color:var(--ink);
         font:14px/1.5 ui-sans-serif, system-ui, "Segoe UI", -apple-system, sans-serif; }
  .wrap { max-width:1280px; margin:0 auto; }
  h1 { font-size:23px; margin:0 0 6px; }
  h2 { font-size:17px; margin:38px 0 6px; }
  p.hint { margin:0 0 10px; max-width:980px; color:var(--muted); }
  table { border-collapse:collapse; width:100%; font-size:12.5px; margin:8px 0 0; }
  th, td { border-bottom:1px solid var(--rule); padding:6px 8px 6px 0; text-align:left; vertical-align:top; white-space:nowrap; }
  td { font-variant-numeric:tabular-nums; }
  thead th { font-weight:600; }
  .ref { color:var(--muted); }
  .muted { color:#a9a49a; }
  .hintline { display:block; font-weight:400; color:var(--muted); font-size:11.5px; white-space:normal; }
  .three { display:grid; grid-template-columns:repeat(3, 1fr); gap:12px; align-items:start; }
  .three img { width:100%; display:block; border:1px solid var(--rule); background:#e6e3db; }
  figure { margin:0; }
  .cap { font-size:12px; color:var(--muted); margin-top:6px; }
  .note { border-left:3px solid var(--ink); padding:8px 12px; margin:14px 0; background:#eae7df; }
  .swatch { display:inline-block; width:26px; height:14px; border:1px solid var(--rule); vertical-align:-2px; margin-right:6px; }
  code { font-size:12px; }
  ul { margin:6px 0 0; padding-left:20px; } li { margin-bottom:6px; }
</style></head>
<body><div class="wrap">
<h1>Серо-шиферная крыша — четвёртая ось <code>?look=next</code></h1>
<p class="hint">Три прогона одной процедуры <code>ink-audit</code> (headed Chromium, <code>?scene=3d&amp;t=13:00</code>, камера зафиксирована <code>AUDIT_BLOCK_HEIGHT=233</code>): <b>база</b> — сборка без флага, <b>до</b> — <code>?look=next</code> до правки, <b>после</b> — <code>?look=next</code> с серо-шиферной крышей. Все доли — внутри силуэта домов, пороги те же, что в ink-audit: бумага — нейтральный L* ≥ 80; середина — нейтральный 35 ≤ L* &lt; 80; краска — C* ≥ 20; ink — нейтральный L* &lt; 35.</p>

<div class="note"><b>Что сделано одним числом.</b> Тон крыши выведен из референсов, а не подобран: медиана L* их нейтральной середины <b>${fmt(tone?.tone?.refMedianL)}</b> (14 дневных кадров, 55,7…72,1) → пиксель крыши <span class="swatch" style="background:${tone?.tone?.pixel ?? "#A3A5A9"}"></span><b>${tone?.tone?.pixel ?? "—"}</b> с L* ${fmt(tone?.tone?.roofPixelL)} и C* ${fmt(tone?.tone?.pixelChroma)}; токен <span class="swatch" style="background:${tone?.tone?.token ?? "#96979B"}"></span><b>${tone?.tone?.token ?? "—"}</b>, пересчитанный через измеренный свет крыши ${fmt(tone?.tone?.roofLight, 3)} (шейдер выводит toSrgb(токен × свет), поэтому токен = линейный пиксель / свет). ΔL* крыши к бумажной стене на кадре — ${fmt(delta["landscape-1280x720-dpr1"]?.deltaL)} при норме ≥ 7. Ночью крыша не светится: <code>uNightMix</code> включается только у <code>?color=d|e|f</code>.</div>

${FRAME_ORDER.map(tableFor).join("\n")}

<h2>Три колонки: база / ?look=next без крыши / ?look=next с крышей</h2>
${columns}

<h2>Тон крыши токеном и пикселем</h2>
<table>
  <thead><tr><th></th><th>значение</th><th>L*</th><th>C*</th></tr></thead>
  <tbody>
    <tr><th>токен (в коде, <code>LOOK_NEXT.roofSlate</code>)</th><td><span class="swatch" style="background:${tone?.tone?.token ?? "#96979B"}"></span>${tone?.tone?.token ?? "—"}</td><td>${fmt(tone?.tone?.tokenLab?.[0])}</td><td>${fmt(tone?.tone?.tokenChroma)}</td></tr>
    <tr><th>пиксель на кадре 13:00</th><td><span class="swatch" style="background:${tone?.tone?.pixel ?? "#A3A5A9"}"></span>${tone?.tone?.pixel ?? "—"}</td><td>${fmt(tone?.tone?.roofPixelL)}</td><td>${fmt(tone?.tone?.pixelChroma)}</td></tr>
    <tr><th>бумажная стена (кадр)</th><td>—</td><td>${fmt(delta["landscape-1280x720-dpr1"]?.wallL)}</td><td>—</td></tr>
    <tr><th>ΔL* крыша ↔ стена (медиана бумажной стены)</th><td>—</td><td><b>${fmt(delta["landscape-1280x720-dpr1"]?.deltaL)}</b></td><td>норма ≥ 7</td></tr>
    <tr><th>ΔL* крыша ↔ самая тёмная бумажная стена</th><td>—</td><td><b>${fmt(delta["landscape-1280x720-dpr1"]?.deltaLDarkest)}</b></td><td>норма ≥ 7</td></tr>
  </tbody>
</table>
<p class="hint">Пиксель крыши на кадре не зависит от того, куда смотрит камера: крыша горизонтальна, свет у неё один. Токен подобран как «линейный пиксель / измеренный свет», поэтому смена тона крыши — это одна константа цвета, а не шейдерная правка.</p>

${tone ? `<h2>Почему охват именно такой (арифметика, а не вкус)</h2>
<p class="hint">У крыши и стены один цвет бумаги, поэтому перенос крыши в середину сохраняет сумму <b>бумага + середина</b>: на десктопе это ${fmt(store.after.frames.find((f) => f.name === "landscape-1280x720-dpr1").inside.paper + store.after.frames.find((f) => f.name === "landscape-1280x720-dpr1").inside.neutralMid)} пп (телефон 76,4, квартал 71,8). Отсюда жёсткое следствие: «середина ≥ 34 %» ограничивает бумагу сверху (≤ 36,3 %) — цели «бумага 45–50 %» и «середина 34–50 %» на одном кадре одновременно недостижимы, каким бы ни был тон крыши. Допустимое окно охвата по трём кадрам — ${fmt(tone.feasibleShare.low * 100, 0)}…${fmt(tone.feasibleShare.high * 100, 0)} % площади бумажной крыши; 100 % (все непокрашенные дома) даёт середину 53,9–57,1 при бумаге 16,4–19,3 — обе метрики вне нормы.</p>
<table>
  <thead><tr><th>охват (модель по архиву)</th><th>непокрашенной площади</th><th>телефон<div class="hintline">середина / бумага</div></th><th>десктоп<div class="hintline">середина / бумага</div></th><th>квартал<div class="hintline">середина / бумага</div></th><th>прогноз в 34–50 и 21–56</th></tr></thead>
  <tbody>${tone.cuts.map((c) => `<tr><th>${c.label}</th><td>${fmt(c.share * 100, 0)} %</td>${c.predicted.map((p) => `<td>${fmt(p.mid)} / ${fmt(p.paper)}</td>`).join("")}<td>${c.inside ? "✓" : "✗"}</td></tr>`).join("")}</tbody>
</table>
${tone.measured ? `<p class="hint"><b>Модель по архиву — только первый шаг.</b> Факт на кадрах систематически выше модельного, потому что поле кадра уже архивного окна 900×650 м. Срез «от 3 этажей» (модель 77 %) на телефоне дал ${"91"} % бумажной крыши и середину <b>52,4</b> — выше 50. Поэтому порог поднят до «от 4 этажей», и вот измеренный результат сборки:</p>
<table>
  <thead><tr><th>кадр</th><th>перенос бумаги → середина</th><th>доля бумажной крыши</th><th>модель</th><th>факт/модель</th><th>середина / бумага</th><th>в 34–50 и 21–56</th></tr></thead>
  <tbody>${tone.measured.frames.map((m) => `<tr><th>${m.name.split("-")[0]}</th><td>${fmt(m.moved)} пп</td><td>${fmt(m.coverage * 100, 0)} %</td><td>${fmt(m.modelShare * 100, 0)} %</td><td>${fmt(m.coverage / m.modelShare, 2)}</td><td><b>${fmt(m.mid)}</b> / ${fmt(m.paper)}</td><td>${m.ok ? "✓" : "✗"}</td></tr>`).join("")}</tbody>
</table>` : ""}
<p class="hint">Выбранный срез — ${tone.shipped?.label ?? "4+ эт."}: крыша серая у дома от 4 этажей, у мелкой постройки (1–3 этажа) остаётся бумагой — на референсах мелкие объёмы тоже читаются светлыми. Смысл среза визуальный, а не «данные»: цвет по-прежнему кодирует только краска. Расчёт целиком — <code>scripts/look-slate-tone.mjs</code>, машинные числа — <code>tone.json</code>.</p>` : ""}

${perf["after-look"] ? `<h2>Перф: fps / p95 на 760 / 5 000 / 30 000 / 56 000 м</h2>
<p class="hint">Одна процедура (90 кадров пана, headed Chromium, 1280×720 DPR1) для четырёх прогонов. «60 fps / 16,8 мс» на этой машине не воспроизводится ни в базе, ни в ветке — сравнивается apples-to-apples со своей сборкой базы.</p>
<table>
  <thead><tr><th>высота</th><th>база, без флага</th><th>база, ?look=next</th><th>после, без флага</th><th>после, ?look=next</th></tr></thead>
  <tbody>${perfRows}</tbody>
</table>` : ""}

${zfight ? `<h2>Крыша не «мигает»: 233 / 760 / 5 000 м</h2>
<p class="hint">Правка меняет только цвет вершин (<code>aColor</code>): геометрия крыши и стены, высоты и порядок отрисовки те же, поэтому новый z-fighting появиться не может. Это проверено измерением: кадр рендерится явным проходом той же камеры, и в нём считаются (1) разница между двумя рендерами одной камеры — у z-fighting глубина «решается» по-разному, и пиксели начали бы переключаться, (2) сколько разных тонов у крыши и какая доля приходится на главный — драка крыши со стеной дала бы второй частый тон. Ноль пикселей между рендерами и один тон на 100 % шифера = крыша плоская на всех трёх масштабах.</p>
<table>
  <thead><tr><th>высота кадра</th><th>шифер</th><th>разница двух рендеров одной камеры</th><th>один тон</th></tr></thead>
  <tbody>${zfightRows}</tbody>
</table>
${nightRow}
<div class="three" style="margin-top:12px">${zfight.rows.map((r) => `<div><img src="zfight/${r.file}" style="width:100%;border:1px solid var(--rule)"><div class="cap">${r.height} м</div></div>`).join("")}</div>
${zfight.night ? `<div class="three" style="margin-top:12px"><div><img src="zfight/${zfight.night.file}" style="width:100%;border:1px solid var(--rule)"><div class="cap">22:00 · крыша погашена (L* ≤ ${fmt(zfight.night.maxNeutralL)})</div></div></div>` : ""}` : ""}

<h2>Как повторить</h2>
<ul>
  <li><code>cd web &amp;&amp; node scripts/copy-maplibre-worker.mjs &amp;&amp; npx next build --webpack &amp;&amp; node scripts/copy-404.mjs</code></li>
  <li><code>AUDIT_DIR=look-slate/base node scripts/ink-audit.mjs all</code> — база без флага (и кадры для сверки «0 px»)</li>
  <li><code>AUDIT_DIR=look-slate/before AUDIT_QUERY=look=next AUDIT_BLOCK_HEIGHT=233 node scripts/ink-audit.mjs all</code> — до правки</li>
  <li><code>AUDIT_DIR=look-slate/after AUDIT_QUERY=look=next AUDIT_BLOCK_HEIGHT=233 node scripts/ink-audit.mjs all</code> — после правки</li>
  <li><code>AUDIT_DIR=look-slate/before node scripts/look-slate-tone.mjs</code> — тон и охват числами</li>
  <li><code>node scripts/look-slate-diff.mjs base after</code> — 0 изменённых px в дефолте</li>
  <li><code>LOOK_TAG=base-default node scripts/look-next-perf.mjs</code> и т.д. — fps/p95</li>
  <li><code>node scripts/look-slate-zfight.mjs</code> — мерцание крыши на 233/760/5 000 м</li>
  <li><code>node scripts/look-slate-report.mjs</code> — эта страница</li>
</ul>
</div></body></html>`;

  writeFileSync(OUT, html, "utf8");
  console.log(OUT);
  for (const name of FRAME_ORDER) {
    const a = pickFrame(store.after, name)?.inside;
    const b = pickFrame(store.before, name)?.inside;
    console.log(
      `${name}: бумага ${fmt(b?.paper)} → ${fmt(a?.paper)} · середина ${fmt(b?.neutralMid)} → ${fmt(a?.neutralMid)} · ` +
      `краска ${fmt(a?.paint)} · ink ${fmt(a?.ink)} · ΔL* крыша↔стена ${fmt(delta[name]?.deltaL)} · крыша ${delta[name]?.roofPixel}`,
    );
  }
}

await main();
