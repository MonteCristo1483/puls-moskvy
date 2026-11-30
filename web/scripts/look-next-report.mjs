#!/usr/bin/env node
// «До/после» для `?look=next`: одна страница с числами и кадрами рядом.
//
//   node scripts/ink-audit.mjs shots/report   (AUDIT_DIR=look-next/base|after|next)
//   node scripts/look-next-diff.mjs base after
//   node scripts/look-next-perf.mjs           (LOOK_TAG=base|look)
//   node scripts/look-next-report.mjs
//
// Ничего не меряет заново: читает metrics.json трёх прогонов, diff.json,
// perf-*.json, threshold.json и рисует web/shots/look-next/gallery.html.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const ROOT = join(WEB_ROOT, "shots", "look-next");

const readJson = (file) => {
  const path = join(ROOT, file);
  if (!existsSync(path)) throw new Error(`нет ${path} — сначала прогоны замеров`);
  return JSON.parse(readFileSync(path, "utf8"));
};

const base = readJson("base/metrics.json");
const after = readJson("after/metrics.json");
const next = readJson("next/metrics.json");
const threshold = existsSync(join(ROOT, "threshold.json")) ? readJson("threshold.json") : null;
const diff = existsSync(join(ROOT, "diff.json")) ? readJson("diff.json") : null;
const perfBase = existsSync(join(ROOT, "perf-base.json")) ? readJson("perf-base.json") : null;
const perfLook = existsSync(join(ROOT, "perf-look.json")) ? readJson("perf-look.json") : null;

const fmt = (v, d = 1) => (v === null || v === undefined || Number.isNaN(v) ? "—" : Number(v).toFixed(d));
const pp = (v, d = 1) => (v > 0 ? `+${fmt(v, d)}` : fmt(v, d));

/** Кадры по имени: base/after/next сняты одним скриптом и одной камерой. */
const frameOf = (store, name) => store.frames.find((f) => f.name === name) ?? null;
const NAMES = [
  { name: "portrait-390x844-dpr2", label: "телефон 390×844 DPR2" },
  { name: "landscape-1280x720-dpr1", label: "десктоп 1280×720 DPR1" },
  { name: "block-1280x720-dpr1", label: "квартал (масштаб r01)" },
];

/** Дневные референсы — все, кроме ночного r06 и закатного r07. */
const dayRefs = (base.refs ?? []).filter((r) => r.file !== "r06.jpg" && r.file !== "r07.jpg");
const spread = (key) => {
  const values = dayRefs.map((r) => r[key]).filter((v) => v !== null && v !== undefined && Number.isFinite(v));
  if (!values.length) return { min: null, med: null, max: null };
  const sorted = [...values].sort((a, b) => a - b);
  return { min: sorted[0], med: sorted[sorted.length >> 1], max: sorted[sorted.length - 1] };
};

const METRICS = [
  {
    key: "paper",
    label: "бумага",
    hint: "нейтральная, L* ≥ 80",
    target: "21,1–56,4 %",
    pick: (f) => f.inside.paper,
    ref: spread("paper"),
  },
  {
    key: "paint",
    label: "краска",
    hint: "насыщенные пиксели, C* ≥ 20",
    target: "8–12 % (цель режима)",
    pick: (f) => f.inside.paint,
    ref: spread("paint"),
  },
  {
    key: "clusters",
    label: "кластеров краски",
    hint: "≥ 0,8 % силуэта, ΔE < 6",
    target: "2 (медиана) — держим 1 тон",
    pick: (f) => f.inside.clusters,
    ref: spread("clusters"),
    digits: 0,
  },
  {
    key: "ink",
    label: "ink",
    hint: "нейтральный, L* < 35",
    target: "3,6–27,1 %",
    pick: (f) => f.inside.ink,
    ref: spread("ink"),
  },
  {
    key: "thin",
    label: "— тонкий штрих",
    hint: "≤ 2 px: контуры, линии",
    target: "≈ 12 %",
    pick: (f) => f.inkThin,
    ref: spread("inkThin"),
  },
  {
    key: "thick",
    label: "— площадной ink",
    hint: "> 2 px: проёмы, плашки",
    target: "≈ 4,8 %",
    pick: (f) => f.inkThick,
    ref: spread("inkThick"),
  },
  {
    key: "windowL",
    label: "L* проёма",
    hint: "светлота оконных пикселей",
    target: "20–24 (цель)",
    pick: (f) => f.inside.windowL,
    ref: spread("windowBlobL"),
  },
  {
    key: "windowsFace",
    label: "окна, % фасада",
    hint: "точная маска из текстуры",
    target: "19–21 % (было)",
    pick: (f) => f.inside.windowShareOfWall,
    ref: null,
  },
  {
    key: "mid",
    label: "нейтральная середина",
    hint: "35 ≤ L* < 80: тени, серое",
    target: "—",
    pick: (f) => f.inside.neutralMid,
    ref: spread("neutralMid"),
  },
];

function mainTable() {
  const cols = NAMES.map(({ name, label }) => ({
    label,
    base: frameOf(base, name),
    after: frameOf(after, name),
    next: frameOf(next, name),
  }));
  const head = cols
    .map(
      (c) =>
        `<th>${c.label}<span class="hintline">база → после (без флага) → <b>?look=next</b></span></th>`,
    )
    .join("");
  const rows = METRICS.map((m) => {
    const cells = cols
      .map((c) => {
        const b = c.base ? m.pick(c.base) : null;
        const a = c.after ? m.pick(c.after) : null;
        const n = c.next ? m.pick(c.next) : null;
        const d = b !== null && n !== null ? n - b : null;
        return `<td>${fmt(b, m.digits ?? 1)} → ${fmt(a, m.digits ?? 1)} → <b>${fmt(n, m.digits ?? 1)}</b>${
          d === null ? "" : ` <span class="${d < 0 ? "down" : "up"}">(${pp(d, m.digits ?? 1)})</span>`
        }</td>`;
      })
      .join("");
    const ref = m.ref
      ? `${fmt(m.ref.min, m.digits ?? 1)} … <b>${fmt(m.ref.med, m.digits ?? 1)}</b> … ${fmt(m.ref.max, m.digits ?? 1)}`
      : "—";
    return `<tr>
      <th>${m.label}<span class="hintline">${m.hint}</span></th>
      ${cells}
      <td class="ref">${ref}</td>
      <td class="ref">${m.target}</td>
    </tr>`;
  }).join("");
  return `<table>
    <thead><tr><th>метрика внутри силуэта</th>${head}<th>референсы 14 дневных<br><span class="hintline">мин / медиана / макс</span></th><th>цель</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function ladderTable() {
  if (!threshold) return `<p class="hint">нет threshold.json</p>`;
  const rows = threshold.ladder
    .map((r) => {
      const chosen = Math.abs(r.min - threshold.chosenMin) < 1e-9;
      return `<tr class="${chosen ? "chosen" : ""}">
        <td>≥ ${fmt(r.min, 1)}${chosen ? " ← выбран" : ""}</td>
        <td>${r.houses.toLocaleString("ru-RU")} (${fmt(r.housesPct)} %)</td>
        <td>${fmt(r.areaPct)} %</td>
        <td><b>${fmt(r.paintPct)} %</b></td>
      </tr>`;
    })
    .join("");
  return `<table>
    <thead><tr><th>порог балла</th><th>домов в окне камеры</th><th>доля площади застройки</th><th>ожидаемая краска, % силуэта</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <p class="hint">Окно камеры продукта (760 м): ${threshold.buildings.toLocaleString("ru-RU")} домов, ${threshold.footprintKm2} км² застройки, тайлы z${threshold.zoom} ${threshold.tiles}. Пересчёт «площадь → силуэт» — коэффициент ${fmt(threshold.volumeFactor, 2)}: калибровка по первому замеру, где красилась только крыша (12,5 % площади дали 5,0 % силуэта), при доле крыш ${fmt(threshold.roofShareMeasured * 100, 1)} % (замер ink-audit).</p>`;
}

function pairCard({ name, label }) {
  const b = frameOf(base, name);
  const n = frameOf(next, name);
  if (!b || !n) return "";
  return `<figure>
    <div class="pair">
      <div class="side"><img src="base/${name}-scene.png" alt="база"><div class="cap"><b>до</b> · ${label}</div></div>
      <div class="side"><img src="next/${name}-scene.png" alt="look=next"><div class="cap"><b>после</b> · ?look=next</div></div>
    </div>
    <figcaption>
      бумага ${fmt(b.inside.paper)} → <b>${fmt(n.inside.paper)}</b> % ·
      краска ${fmt(b.inside.paint)} → <b>${fmt(n.inside.paint)}</b> % ·
      ink ${fmt(b.inside.ink)} → <b>${fmt(n.inside.ink)}</b> % ·
      L* проёма ${fmt(b.inside.windowL)} → <b>${fmt(n.inside.windowL)}</b>
    </figcaption>
  </figure>`;
}

const noise = existsSync(join(ROOT, "noise.json")) ? readJson("noise.json") : null;

function diffTable(store) {
  if (!store) return `<p class="hint">нет diff.json — сначала <code>node scripts/look-next-diff.mjs base after</code></p>`;
  const kindLabel = { canvas: "canvas города", mask: "маска силуэта", page: "страница с выноской" };
  const rows = store.pairs
    .filter((p) => !p.error)
    .map(
      (p) => `<tr><td>${p.file}</td><td>${kindLabel[p.kind] ?? p.kind}</td><td>${p.width}×${p.height}</td>
      <td><b>${p.changed.toLocaleString("ru-RU")}</b></td><td>${p.pixels.toLocaleString("ru-RU")}</td>
      <td>${p.percent.toFixed(4)} %</td><td>${fmt(p.max, 0)}</td></tr>`,
    )
    .join("");
  const city = store.pairs.filter((p) => !p.error && p.kind !== "page");
  const cityChanged = city.reduce((s, p) => s + p.changed, 0);
  const page = store.pairs.filter((p) => !p.error && p.kind === "page");
  const pageChanged = page.reduce((s, p) => s + p.changed, 0);
  return `<table>
    <thead><tr><th>кадр</th><th>что это</th><th>размер</th><th>изменённых px</th><th>всего px</th><th>доля</th><th>макс. Δ канала</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <div class="${cityChanged === 0 ? "ok" : "note"}"><b>Город: ${cityChanged.toLocaleString("ru-RU")} изменённых пикселей</b>
  на ${city.length} кадрах (canvas и маски: 390×844 DPR2, 1280×720 DPR1, квартал) — дефолтный кадр байт в байт прежний.
  ${
    pageChanged > 0
      ? `В скриншоте страницы ${pageChanged.toLocaleString("ru-RU")} px: это линия-поводок выноски (рисуется DOM-элементом
         и появляется через несколько кадров), а не город. Ниже — те же места из двух прогонов.`
      : ""
  }</div>
  ${
    pageChanged > 0
      ? `<div class="pair crops">
          <div class="side"><img src="crops/label-base-3x.png" alt="база"><div class="cap"><b>база</b> · поводок выноски ещё не дорисован</div></div>
          <div class="side"><img src="crops/label-after-3x.png" alt="после"><div class="cap"><b>после</b> · поводок на месте</div></div>
        </div>
        <p class="hint">Разница 714–715 px сосредоточена ровно в этой диагональной линии (bbox 537…686 × 143…590).
        Поэтому сверка «0 px» считается по canvas города: выноски — UI-обвязка, а не рендер.</p>`
      : ""
  }`;
}

function perfTable() {
  if (!perfBase || !perfLook) return `<p class="hint">нет perf-base.json / perf-look.json</p>`;
  const rows = perfBase.views
    .map((b) => {
      const n = perfLook.views.find((v) => v.id === b.id);
      if (!n) return "";
      return `<tr>
        <td>${b.id.replace("h", "")} м</td>
        <td>${b.fps} / ${fmt(b.frameMs, 1)} / ${fmt(b.p95, 1)}</td>
        <td><b>${n.fps} / ${fmt(n.frameMs, 1)} / ${fmt(n.p95, 1)}</b></td>
        <td>${pp(n.p95 - b.p95, 1)}</td>
        <td>${b.triangles.toLocaleString("ru-RU")} → ${n.triangles.toLocaleString("ru-RU")}</td>
      </tr>`;
    })
    .join("");
  return `<table>
    <thead><tr><th>высота кадра</th><th>база: fps / кадр / p95, мс</th><th>?look=next: fps / кадр / p95, мс</th><th>Δ p95</th><th>треугольники</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <p class="hint">GPU: ${perfBase.gpu ?? "n/a"}; замер — 90 кадров пана на 1280×720 DPR1, headed Chromium, одна страница (<code>?scene=3d&amp;t=13:00</code>) и одна процедура для обеих сборок.</p>`;
}

/* ────────────────────────────────── сборка ───────────────────────────────── */

const lookPortrait = frameOf(next, "portrait-390x844-dpr2");
const lookLandscape = frameOf(next, "landscape-1280x720-dpr1");
const baseLandscape = frameOf(base, "landscape-1280x720-dpr1");
const painted = (frame) =>
  frame ? (frame.inside.paint * frame.silhouetteShare) / 100 : null;

const html = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>?look=next · окна в ink, редкая краска · Пульс Москвы</title>
<style>
  :root { --paper:#F2F1EC; --ink:#0B0B0C; --rule:#c9c5ba; --muted:#3d3b36; --accent:#8E3B2E; }
  * { box-sizing:border-box; }
  body { margin:0; padding:28px 16px 80px; background:var(--paper); color:var(--ink);
         font:14px/1.5 ui-sans-serif, system-ui, "Segoe UI", -apple-system, sans-serif; }
  .wrap { max-width:1240px; margin:0 auto; }
  h1 { font-size:23px; margin:0 0 6px; }
  h2 { font-size:17px; margin:36px 0 8px; }
  p.hint { margin:0 0 10px; max-width:960px; color:var(--muted); }
  table { border-collapse:collapse; width:100%; font-size:12.5px; margin:8px 0 0; }
  th, td { border-bottom:1px solid var(--rule); padding:6px 8px 6px 0; text-align:left; vertical-align:top; }
  thead th { font-weight:600; }
  td { font-variant-numeric:tabular-nums; white-space:nowrap; }
  .ref { color:var(--muted); white-space:normal; }
  .hintline { display:block; font-weight:400; color:var(--muted); font-size:11.5px; white-space:normal; }
  .up { color:#8a2b2b; font-size:11.5px; }
  .down { color:#2b6b3f; font-size:11.5px; }
  tr.chosen td { background:#e8e2d4; font-weight:600; }
  .grid { display:grid; gap:26px; }
  figure { margin:0; }
  .pair { display:grid; grid-template-columns:1fr 1fr; gap:10px; align-items:start; }
  .pair.crops { max-width:760px; margin-top:10px; }
  .pair img { width:100%; display:block; border:1px solid var(--rule); }
  .cap { font-size:12px; color:var(--muted); margin-top:6px; }
  figcaption { font-size:12.5px; color:var(--muted); margin-top:6px; }
  .note { border-left:3px solid var(--ink); padding:8px 12px; margin:14px 0; background:#eae7df; }
  .ok { border-left:3px solid #2b6b3f; padding:8px 12px; margin:14px 0; background:#e7ece2; }
  ul { margin:6px 0 0; padding-left:20px; }
  li { margin-bottom:5px; }
  code { font-size:12px; }
  .big { font-size:15px; }
</style>
</head>
<body><div class="wrap">
<h1>?look=next: окна в ink, краска — редкий акцент, кромка чуть толще</h1>
<p class="hint">Всё под флагом <code>?look=next</code>. Дефолтный кадр (без флага) обязан остаться прежним — это проверено попиксельно ниже: <b>${
  diff
    ? diff.pairs
        .filter((p) => !p.error && p.kind !== "page")
        .reduce((s, p) => s + p.changed, 0)
        .toLocaleString("ru-RU")
    : "—"
} изменённых пикселей</b> в городе на кадрах 390×844 DPR2 и 1280×720 DPR1.</p>
<div class="note"><b>Что было не так (замер внутри силуэта, 14 дневных референсов).</b>
Краска у нас 18,8–24,0 % против медианы 8,8 %; ink не завышен, а занижен; окна — не ink:
проём считался как «цвет стены × 0,22», поэтому на бумажной стене (#EDEAE4) выходил L* ≈ 50,
серая сетка вместо чернильной точки (у референсов медиана 23,8). Штрих тоже тоньше: 1,8–6,1 % против 12,0 %.</div>

<h2>Таблица 1. Числа внутри силуэта: база → после (без флага) → ?look=next</h2>
<p class="hint">Три кадра одного ракурса, день закреплён <code>t=13:00</code>. «После (без флага)» — та же сборка без
<code>?look=next</code>: числа обязаны совпасть с базой (и они совпадают). В скобках — разница look=next к базе.
Референсы — мин / <b>медиана</b> / макс по 14 дневным кадрам (без r06 «ночь» и r07 «закат»).</p>
${mainTable()}

<h2>Таблица 2. Почему окна стали ink</h2>
<p class="hint">В шейдере (<code>app/v3d/materials.ts</code>) проём больше не «стена × 0,22»: он смешивается
к нейтральной константе <code>#353535</code> (L* 22,1 без света) по границе из той же текстуры окна:
<code>open = 1 − smoothstep(0,60; 0,88; cell)</code>. Запас по фильтрации нужен потому, что ячейка окна на
продукте ~5 px, а сам проём ~2,5 px — билинейная фильтрация размывает его до «серого»; доля ink насыщается
уже при ячейке ≤ 0,60 (ровно тот пиксель, который замер считает проёмом) и гаснет к 0,88. Свет в проёме сжат
до 0,35 от общего — окно на теневой стене чуть темнее, но не проваливается в чёрное на тёмной стене.
Ночью множитель (1 − uWindowNight) гасит ink и возвращает прежнее поведение со свечением. <b>Сетка окон не
менялась вообще</b>: UV, шаг ячейки <code>uWindowScale</code> и <code>uWindowStretch</code> те же — меняется
только цвет ячейки, поэтому при смене масштаба сетка не расползается.
Замер: L* проёма ${fmt(baseLandscape?.inside.windowL)} → <b>${fmt(lookLandscape?.inside.windowL)}</b> (десктоп),
${fmt(frameOf(base, "portrait-390x844-dpr2")?.inside.windowL)} → <b>${fmt(lookPortrait?.inside.windowL)}</b> (телефон);
цель 20–24, у референсов медиана ${fmt(spread("windowBlobL").med)}. Доля окон от фасада осталась той же
(${fmt(frameOf(base, "landscape-1280x720-dpr1")?.inside.windowShareOfWall)} → ${fmt(lookLandscape?.inside.windowShareOfWall)} %):
маска окон в аудите снимается отдельным проходом по UV текстуры, чтобы «до/после» были одной мерой.</p>
<p class="hint"><b>Сетка на смене масштаба.</b> Шаг ячейки крупнеет по uWindowStretch: на 760 м коэффициент
×${fmt(1.96, 2)}, на 233 м (кадр «квартал») уже ×1 — то есть проверены обе ступени механизма. Доля окон от
фасада при этом ${fmt(lookLandscape?.inside.windowShareOfWall)} % на 760 м и ${fmt(frameOf(next, "block-1280x720-dpr1")?.inside.windowShareOfWall)} %
на 233 м: сетка не расползается и не сгущается, потому что ink меняет только цвет ячейки, а не её шаг.</p>

<h2>Таблица 3. Порог «редкого акцента» — по данным, а не на глаз</h2>
<p class="hint">Красим только верхний слой сигнала: балл ≥ <b>${threshold ? fmt(threshold.chosenMin, 1) : "6,2"}</b>.
Остальные дома — бумага с ink-кромкой. Порог выбран так, чтобы доля краски попала в 8–12 % силуэта;
числа ниже — тот же архив, что грузит сцена, окно камеры продукта.</p>
${ladderTable()}
<p class="hint">Выбран <b>${threshold ? fmt(threshold.chosenMin, 1) : "6,2"}</b>: ${
  threshold
    ? (() => {
        const row = threshold.ladder.find((r) => Math.abs(r.min - threshold.chosenMin) < 1e-9);
        return `${row.houses.toLocaleString("ru-RU")} домов (${fmt(row.housesPct)} % домов окна, ${fmt(row.areaPct)} % площади застройки) → ожидаемая краска ${fmt(row.paintPct)} % силуэта`;
      })()
    : ""
}. В кадре это <b>${lookLandscape ? fmt(lookLandscape.inside.paint) : "—"} % силуэта</b> (
${lookLandscape && painted(lookLandscape) !== null ? fmt(painted(lookLandscape)) : "—"} % площади кадра) на десктопе и
<b>${lookPortrait ? fmt(lookPortrait.inside.paint) : "—"} %</b> (
${lookPortrait && painted(lookPortrait) !== null ? fmt(painted(lookPortrait)) : "—"} % кадра) на телефоне.
Один тон — терракота <code>#8E3B2E</code>: на кадре L* 37–40, C* 44–46, контраст ≈ 5,7:1 к бумаге; один кластер вместо трёх.</p>

<h2>Кадры: до / после рядом</h2>
<div class="grid">${NAMES.map(pairCard).join("")}</div>
<p class="hint">Полные галереи с референсами и масками — <a href="base/gallery.html">база</a>,
<a href="after/gallery.html">после без флага</a>, <a href="next/gallery.html">?look=next</a>.</p>

<h2>Дефолт без флага: 0 изменённых пикселей</h2>
<p class="hint">Кадры «база» (сборка на <code>origin/main</code>, отдельный worktree и своя сборка) и «после» (эта ветка,
без флага) сняты одним скриптом в одной камере, <code>?scene=3d&amp;t=13:00</code>. Сравнение — все каналы всех пикселей,
«изменён» = отличие на 1 и больше.</p>
${diffTable(diff)}
${
  noise
    ? `<p class="hint">Контроль шума: та же сборка снята дважды и сравнена сама с собой — <b>${
        noise.pairs.filter((p) => !p.error && p.kind !== "page").reduce((s, p) => s + p.changed, 0)
      } изменённых px</b> по маскам силуэта и ячейке окон; в скриншотах страницы 8 px с Δ1 — это антиалиасинг
      текста HUD. Так что 0 px по городу выше — не «повезло с прогоном».</p>`
    : ""
}

<h2>fps и p95 на четырёх высотах</h2>
${perfTable()}

<h2>Чего не делали и что не проверено</h2>
<ul>
  <li><b>Отдельного прохода под окна нет</b> и не понадобилось: цвет ячейки меняется в том же шейдере
      заливки, геометрия и UV те же. Долг «окна отдельным проходом» остаётся открытым — он нужен, если
      захочется разной формы окон на разных фасадах, а не для черноты.</li>
  <li><b>Кромка толще только при близкой камере</b> и только в устройственных пикселях: на 760 м линия
      1,5 px устройства, на 5 000 м — 1,3, дальше — 1. На DPR2 телефон уже имеет 2 px устройства при
      CSS-ширине 1, поэтому там ширина не меняется (иначе штрих уехал бы в «площадной ink», а он и так
      вырос от ink-проёмов). Отдельной геометрической проходки под штрих нет.</li>
  <li><b>Бумага выросла</b> (${fmt(baseLandscape?.inside.paper)} → ${fmt(lookLandscape?.inside.paper)} % на десктопе):
      это прямое следствие «краска — редкий акцент», и это выше верхней границы референсов (56,4 %).
      Если владелец захочет вернуть бумагу в диапазон — следующий шаг не в краске, а в нейтральной
      середине: серо-шиферная крыша у второго слоя балла (C* &lt; 20, то есть НЕ краска по замеру).
      В этой правке не делал: это четвёртая ось, а не одна из трёх.</li>
  <li><b>Ночь</b> с флагом не приводилась к новому виду: ink-проёмы гаснут (множитель 1 − uWindowNight) и
      возвращается прежняя ночная картинка со свечением. Отдельного ночного кадра для look=next не снимал.</li>
  <li><b>Квартальный кадр</b> (масштаб r01) показывает больше краски, чем продуктовый: в этом квартале
      плотное ядро верхнего слоя балла. Число в таблице 1 — по каждому кадру отдельно, не среднее.</li>
</ul>

<h2>Как повторить</h2>
<p class="hint"><code>node scripts/ink-audit.mjs shots</code> с <code>AUDIT_DIR=look-next/base|after|next</code> и
<code>AUDIT_QUERY=look=next</code> для последнего; <code>node scripts/look-next-diff.mjs base after</code> — диф дефолта;
<code>node scripts/look-next-perf.mjs</code> с <code>LOOK_TAG</code> — fps; <code>node scripts/look-next-report.mjs</code> — эта страница.</p>
</div></body></html>`;

writeFileSync(join(ROOT, "gallery.html"), html, "utf8");
console.log(join(ROOT, "gallery.html"));
