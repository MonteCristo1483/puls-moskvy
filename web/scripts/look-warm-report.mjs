#!/usr/bin/env node
// ── look-warm-report · галерея «как сейчас / как станет» + числа ───────────────
//
// Одна страница из четырёх прогонов ink-audit (одна и та же процедура, headed
// Chromium, ?scene=3d&t=13:00, камера квартала зафиксирована AUDIT_BLOCK_HEIGHT):
//   base           — сборка БЕЗ флага из отдельного worktree (main): дефолт
//                    продукта и эталон для сверки «0 изменённых px»;
//   before         — `?look=next` из той же сборки main: серо-шиферная крыша
//                    («как сейчас», то, что забраковал владелец);
//   after          — `?look=next` этой ветки: крыша = эпоха постройки, 4 тона;
//   default-after  — эта сборка без флага: обязана совпасть с base до пикселя;
//   slate-check    — `?look=slate` этой ветки: прошлый шифер, оставленный флагом
//                    (должен совпасть с before).
//
//   node scripts/look-warm-report.mjs
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SHOTS = join(WEB_ROOT, "shots", "warm-city");
const OUT = join(SHOTS, "gallery.html");

const load = (name, file = "metrics.json") => {
  const path = join(SHOTS, name, file);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
};
const loadJson = (name) => {
  const path = join(SHOTS, name);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
};

const store = {
  base: load("base"),
  before: load("before"),
  after: load("after"),
  defaultAfter: load("default-after"),
  slate: load("slate-check"),
  roofOnly: load("after-roof"),
};
const year = loadJson("year.json");
const tones = loadJson("tones.json");
const night = loadJson("night.json");
const perf = {
  "base-default": loadJson("perf-base-default.json"),
  "base-look": loadJson("perf-base-look.json"),
  "after-default": loadJson("perf-after-default.json"),
  "after-look": loadJson("perf-after-look.json"),
};
const diffDefault = loadJson("diff.json");
const diffSlate = loadJson("diff-slate.json");

if (!store.after || !store.base || !store.before) throw new Error("нет прогонов ink-audit: base / before / after");

const fmt = (v, d = 1) => (v === null || v === undefined || Number.isNaN(v) ? "—" : Number(v).toFixed(d));
const pp = (v) => (v > 0 ? `+${fmt(v)}` : fmt(v));
const spread = (rows, pick) => {
  const v = rows.map(pick).filter((x) => x !== null && x !== undefined && Number.isFinite(x)).sort((a, b) => a - b);
  return v.length ? { min: v[0], med: v[v.length >> 1], max: v[v.length - 1], n: v.length } : { min: null, med: null, max: null, n: 0 };
};
const refs = store.after.refs ?? [];
const dayRefs = refs.filter((r) => r.file !== "r06.jpg" && r.file !== "r07.jpg");
const pick = (st, name) => st?.frames?.find((f) => f.name === name);

const FRAMES = [
  { name: "portrait-390x844-dpr2", title: "Телефон · 390×844 DPR2", short: "телефон" },
  { name: "landscape-1280x720-dpr1", title: "Десктоп · 1280×720 DPR1", short: "десктоп" },
  { name: "block-1280x720-dpr1", title: "Квартал · 1280×720 DPR1 · 233 м", short: "квартал" },
];

const REF_FILES = ["r01.jpg", "r09.jpg", "r11.jpg", "r14.jpg"];
const refByFile = (file) => refs.find((r) => r.file === file);

/* ─────────────── строки таблицы метрик: дефолт / до / после / референсы ────── */
const METRICS = [
  { key: "paper", label: "бумага", hint: "нейтральная, L* ≥ 80", get: (i) => i.paper, ref: (r) => r.paper },
  { key: "paint", label: "краска", hint: "C* ≥ 20", get: (i) => i.paint, ref: (r) => r.paint },
  { key: "clusters", label: "кластеров краски ≥ 0,8 %", hint: "ΔE < 6 внутри кластера", get: (i) => i.clusters, ref: (r) => r.clusters, digits: 0 },
  { key: "ink", label: "ink", hint: "нейтральный, L* < 35", get: (i) => i.ink, ref: (r) => r.ink },
  { key: "windowL", label: "L* проёма", hint: "светлота окон", get: (i) => i.windowL, ref: (r) => r.windowBlobL },
];

const metricsTable = (frame) => {
  const d = pick(store.base, frame.name)?.inside;
  const b = pick(store.before, frame.name)?.inside;
  const a = pick(store.after, frame.name)?.inside;
  const rows = METRICS.map((row) => {
    const all = spread(refs, row.ref);
    const day = spread(dayRefs, row.ref);
    const digits = row.digits ?? 1;
    return `<tr>
      <th>${row.label}<span class="hintline">${row.hint}</span></th>
      <td>${fmt(row.get(d), digits)}</td>
      <td>${fmt(row.get(b), digits)}</td>
      <td class="ours"><b>${fmt(row.get(a), digits)}</b></td>
      <td class="ref">${fmt(all.min, digits)} … <b>${fmt(all.med, digits)}</b> … ${fmt(all.max, digits)}</td>
      <td class="ref">${fmt(day.min, digits)} … <b>${fmt(day.med, digits)}</b> … ${fmt(day.max, digits)}</td>
    </tr>`;
  }).join("");
  return `<h3>${frame.title}</h3>
  <table>
    <thead><tr><th>метрика, % силуэта</th><th>дефолт</th><th>?look=next до</th><th>?look=next после</th><th>референсы 16<div class="hintline">мин / медиана / макс</div></th><th>дневные 14<div class="hintline">мин / медиана / макс</div></th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
};

/* ───────────────────────────── колонки кадров ─────────────────────────────── */
const capLine = (i) =>
  i ? `бумага <b>${fmt(i.paper)}</b> · краска <b>${fmt(i.paint)}</b> (${fmt(i.clusters, 0)} кл.) · ink ${fmt(i.ink)}` : "—";

const col = (dir, name, tag, note) => {
  const st = dir === "base" ? store.base : dir === "before" ? store.before : store.after;
  const i = pick(st, name)?.inside;
  return `<figure>
    <img src="${dir}/${name}-scene.png" alt="${tag} ${name}">
    <figcaption><b>${tag}</b><br>${note}<br>${capLine(i)}</figcaption>
  </figure>`;
};

const twoCols = (frame) => `<h2>${frame.title}</h2>
<div class="two">
  ${col("before", frame.name, "как сейчас · ?look=next с шифером", "серо-шиферная крыша непокрашенного дома + один терракотовый акцент")}
  ${col("after", frame.name, "как станет · крыша = эпоха", "4 тона по году постройки, дом без года — бумага")}
</div>`;

/* ─────────────────────── референсы: полоска для сравнения ──────────────────── */
const refStrip = REF_FILES.map((file) => {
  const r = refByFile(file);
  if (!r) return "";
  return `<figure>
    <img src="after/refs/${file.replace(/\.jpg$/, ".png")}" alt="${file}">
    <figcaption><b>${file}</b><br>краска ${fmt(r.paint)} · бумага ${fmt(r.paper)} · ink ${fmt(r.ink)}</figcaption>
  </figure>`;
}).join("");

/* ───────────────────────────── эпохи: дома и пиксели ──────────────────────── */
const epochTone = (key) =>
  tones?.frames?.find((f) => f.frame === "landscape-1280x720-dpr1")?.tones?.find((t) => t.key === key) ??
  tones?.frames?.[0]?.tones?.find((t) => t.key === key) ??
  null;
const withYear = year?.withYear?.houses ?? 0;

const epochRows = (year?.buckets ?? [])
  .filter((b) => b.key !== "none")
  .map((b) => {
    const t = epochTone(b.key);
    return `<tr>
      <th><span class="chip" style="background:${t?.pixel ?? "#ccc"}"></span>${b.label}<span class="hintline">${t?.token ?? "—"} → ${t?.pixel ?? "—"}</span></th>
      <td>${b.houses} шт</td>
      <td>${fmt(b.housesPct)} % всех</td>
      <td>${fmt(withYear ? (b.houses / withYear) * 100 : null)} % окрашенных</td>
      <td>${fmt(b.areaPct)} % площади</td>
      <td>${fmt(t?.share, 2)} % силуэта</td>
      <td>L* ${fmt(t?.L)} · C* ${fmt(t?.C)}</td>
    </tr>`;
  })
  .join("");
const noYearRow = `<tr>
  <th>года нет — бумага<span class="hintline">${year?.noYear?.houses ?? "—"} шт из ${year?.buildings ?? "—"}</span></th>
  <td>${year?.noYear?.houses ?? "—"} шт</td>
  <td>${fmt(year?.noYear?.housesPct)} % всех</td>
  <td class="muted">—</td>
  <td>${fmt(year?.noYear?.areaPct)} % площади</td>
  <td class="muted">—</td>
  <td class="muted">честно: года нет</td>
</tr>`;

/* ───────────────────────────── ночь: 4 тона ───────────────────────────────── */
const nightFrame = (name) => night?.frames?.find((f) => f.name === name);
/** Ближайший по светлоте сосед: норма «ΔL* между соседними ≥ 7». */
const nearestGap = (tones, t) => {
  const others = tones.filter((o) => o.key !== t.key && o.share >= 1 && o.L !== null);
  return others.length ? Math.min(...others.map((o) => Math.abs(o.L - t.L))) : null;
};
const nightRows = (fr) => {
  const shown = (fr?.tones ?? []).filter((t) => t.share >= 1 && t.L !== null);
  return (fr?.tones ?? [])
    .map((t) => {
      const weak = t.share < 1 || t.L === null;
      return `<tr${weak ? ' class="weak"' : ""}>
      <th><span class="chip" style="background:${t.pixel}"></span>${t.label}<span class="hintline">${t.token} → ночной пиксель ${t.pixel}</span></th>
      <td>${t.pixel}</td>
      <td>${fmt(t.L)}</td>
      <td>${fmt(t.C)}</td>
      <td>${weak ? "—" : fmt(nearestGap(shown, t))}</td>
      <td>${fmt(t.contrastPaper, 2)}:1</td>
    </tr>`;
    })
    .join("");
};

/* ───────────────────────────── перф ────────────────────────────────────────── */
const PERF_TAGS = ["base-default", "base-look", "after-default", "after-look"];
const perfTable = () => {
  const ids = ["h760", "h5000", "h30000", "h56000"];
  const labels = ["760 м", "5 000 м", "30 000 м", "56 000 м"];
  const body = ids.map((id, k) => {
    const cells = PERF_TAGS.map((tag) => {
      const v = perf[tag]?.views?.find((x) => x.id === id);
      return `<td>${v ? `${v.fps} fps · p95 ${v.p95} мс` : "—"}</td>`;
    }).join("");
    return `<tr><th>${labels[k]}</th>${cells}</tr>`;
  }).join("");
  const gpu = perf["after-look"]?.gpu ?? perf["base-look"]?.gpu ?? "—";
  return `<table>
    <thead><tr><th>высота кадра</th><th>база, без флага</th><th>база, ?look=next (шифер)</th><th>после, без флага</th><th>после, ?look=next (эпохи)</th></tr></thead>
    <tbody>${body}</tbody>
  </table>
  <p class="hint">Одна процедура: 90 кадров пана, headed Chromium, 1280×720 DPR1, GPU <code>${gpu}</code>. «60 fps / 16,8 мс» на этой машине не воспроизводится ни в базе, ни в ветке — сравнение apples-to-apples со своей сборкой базы.</p>`;
};

/* ───────────────────────────── 0 px ────────────────────────────────────────── */
const diffBlock = (diff, title, note) => {
  if (!diff) return "";
  const city = diff.pairs.filter((r) => r.city && !r.error);
  const changed = city.reduce((s, r) => s + r.changed, 0);
  return `<h3>${title}</h3>
  <p class="hint">${note}</p>
  <table><thead><tr><th>кадр</th><th>изменённых px</th><th>макс Δ</th></tr></thead><tbody>
  ${city.map((r) => `<tr><th>${r.file.replace("-canvas.png", "")}</th><td><b>${r.changed}</b> из ${r.pixels}</td><td>${r.max}</td></tr>`).join("")}
  </tbody></table>
  <p class="note"><b>${changed === 0 ? "0 изменённых px" : `${changed} изменённых px`}</b> — чистая сумма по canvas-кадрам двух вьюпортов.</p>`;
};

/* ───────────────────────────── сборка ─────────────────────────────────────── */
const perfReady = PERF_TAGS.some((t) => perf[t]);
const afterFirst = pick(store.after, "landscape-1280x720-dpr1")?.inside;
const beforeFirst = pick(store.before, "landscape-1280x720-dpr1")?.inside;

const html = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Тёплый город · ?look=next: крыша = эпоха · Пульс Москвы</title>
<style>
  :root { --paper:#F2F1EC; --ink:#0B0B0C; --rule:#c9c5ba; --muted:#3d3b36; }
  * { box-sizing:border-box; }
  body { margin:0; padding:26px 14px 72px; background:var(--paper); color:var(--ink);
         font:14px/1.5 ui-sans-serif, system-ui, "Segoe UI", -apple-system, sans-serif; }
  .wrap { max-width:1220px; margin:0 auto; }
  h1 { font-size:22px; margin:0 0 6px; }
  h2 { font-size:17px; margin:34px 0 8px; }
  h3 { font-size:15px; margin:22px 0 6px; }
  p.hint { margin:0 0 10px; max-width:1000px; color:var(--muted); }
  .two, .refs { display:grid; gap:12px; align-items:start; }
  .two { grid-template-columns:1fr 1fr; }
  .refs { grid-template-columns:repeat(4, 1fr); }
  figure { margin:0; }
  .two img, .refs img { width:100%; display:block; border:1px solid var(--rule); background:#e6e3db; }
  figcaption { font-size:12px; color:var(--muted); margin-top:6px; }
  table { border-collapse:collapse; width:100%; font-size:12.5px; margin:8px 0 0; }
  th, td { border-bottom:1px solid var(--rule); padding:6px 8px 6px 0; text-align:left; vertical-align:top; }
  th { font-weight:600; white-space:normal; }
  td { white-space:nowrap; font-variant-numeric:tabular-nums; }
  thead th { font-weight:600; }
  td.ours { background:#eae7df; }
  .ref { color:var(--muted); }
  .muted { color:#a9a49a; }
  .hintline { display:block; font-weight:400; color:var(--muted); font-size:11.5px; white-space:normal; }
  .chip { display:inline-block; width:14px; height:14px; border:1px solid rgba(0,0,0,.25); margin-right:6px; vertical-align:-2px; }
  .legend { display:flex; gap:18px; flex-wrap:wrap; margin:6px 0 0; }
  .legend span.item { font-size:13px; }
  .note { border-left:3px solid var(--ink); padding:8px 12px; margin:14px 0; background:#eae7df; }
  code { font-size:12px; }
  ul { margin:6px 0 0; padding-left:20px; } li { margin-bottom:5px; }
  @media (max-width:760px) { .two, .refs { grid-template-columns:1fr; } td, th { white-space:normal; } }
</style></head>
<body><div class="wrap">
<h1>Тёплый город: <code>?look=next</code> — цвет крыши по эпохе постройки</h1>
<p class="hint">Слева — <b>как сейчас</b>: <code>?look=next</code> с серо-шиферной крышей (то, что забраковал владелец: «стал серо красный»). Справа — <b>как станет</b>: шифер снят, крыша непокрашенного дома снова бумага, а цвет на крыше кодирует эпоху постройки — 4 разных тона. Кадры одной процедуры ink-audit (headed Chromium, <code>?scene=3d&amp;t=13:00</code>), обвязка продукта скрыта, камера квартала зафиксирована.</p>
<div class="legend">
  ${(year?.buckets ?? []).filter((b) => b.key !== "none").map((b) => {
    const t = epochTone(b.key);
    return `<span class="item"><span class="chip" style="background:${t?.pixel ?? "#ccc"}"></span><b>${b.label}</b> — ${b.houses} шт</span>`;
  }).join("")}
  <span class="item"><span class="chip" style="background:#F6F3EA"></span><b>года нет</b> — бумага (${year?.noYear?.houses ?? "—"} шт)</span>
</div>

${FRAMES.map(twoCols).join("\n")}

<h2>Референсы для сравнения</h2>
<p class="hint">Те же 16 кадров, по которым считается норма: белые стены и цветные крыши; краска 4,3–17,0 % силуэта (медиана 8,8), ink 3,6–80,4 %, бумага 21–56 %.</p>
<div class="refs">${refStrip}</div>

<h2>Числа внутри силуэта: дефолт / до / после / референсы</h2>
<p class="hint">Пороги замера одинаковые для обеих сторон: бумага — нейтральный (C* ≤ 12) L* ≥ 80; ink — нейтральный L* &lt; 35; краска — C* ≥ 20; кластеры склеены при ΔE &lt; 6 и считаются от 0,8 % площади силуэта. «Дефолт» — сборка базы без флага, «до» — <code>?look=next</code> базы (шифер), «после» — эта ветка.</p>
${FRAMES.map(metricsTable).join("\n")}

<h2>Кто в каком цвете: дома, площадь и пиксели</h2>
<p class="hint">Год постройки из тайла. Пороги абсолютные: 1917 / 1956 / 1992. Дома без года остаются бумагой — это не «плохой дом», а отсутствие данных. Пиксели — доля силуэта по кадру «десктоп» (каждый пиксель краски отнесён к ближайшему тону).</p>
<table>
  <thead><tr><th>эпоха (цвет крыши)</th><th>домов</th><th>% всех</th><th>% окрашенных</th><th>площадь застройки</th><th>% силуэта</th><th>на кадре</th></tr></thead>
  <tbody>${epochRows}${noYearRow}</tbody>
</table>
<p class="hint">Область счёта — окно камеры продукта 900×650 м вокруг (325, 240): ${year?.buildings ?? "—"} домов, ${year?.footprintKm2 ?? "—"} км² застройки. Скрипт: <code>scripts/look-warm-year.mjs</code>; пиксели: <code>scripts/look-warm-tones.mjs</code>.</p>

<div class="note"><b>Почему краска на объёме, а не только на крыше.</b> Дом с годом — 26 % домов и 23,9 % площади: крыша даёт 0,40 от площади пятна в пикселях силуэта, объём — 0,70. Замерено: <b>крыша только</b> — ${fmt(pick(store.roofOnly, "portrait-390x844-dpr2")?.inside.paint)} / ${fmt(pick(store.roofOnly, "landscape-1280x720-dpr1")?.inside.paint)} / ${fmt(pick(store.roofOnly, "block-1280x720-dpr1")?.inside.paint)} % силуэта (телефон / десктоп / квартал) — ниже цели 12–20 %; <b>объём</b> — ${fmt(pick(store.after, "portrait-390x844-dpr2")?.inside.paint)} / ${fmt(afterFirst?.paint)} / ${fmt(pick(store.after, "block-1280x720-dpr1")?.inside.paint)} %. Поэтому цвет лежит на крыше И на стене (как цветной дом на референсах), а не только на крыше. Переключается одной константой <code>LOOK_NEXT.surface</code> в <code>app/v3d/color-modes.ts</code>.</div>

<h2>Ночь 22:00: 4 тона не превращаются в кашу</h2>
<p class="hint">Ночной пиксель краски считается, а не подбирается: шейдер выводит <code>toSrgb(токен × uNightPaint)</code>, <code>uNightPaint = 0,9</code>. Норма: ΔL* до ближайшего соседнего тона ≥ 7, контраст к бумаге ≥ 4,5:1. Строки с долей &lt; 1 % пикселей краски в кадре (тон есть, но его домов почти нет в этом вьюпорте) показаны без нормы.</p>
<div class="two">
  <figure><img src="night-landscape-1280x720-dpr1.png" alt="ночь 22:00"><figcaption><b>как станет · 22:00</b><br>1280×720 DPR1 · краска не гаснет вместе со стенами (лист тёмный, краска — слой данных)</figcaption></figure>
  <figure><img src="night-portrait-390x844-dpr2.png" alt="ночь 22:00 телефон"><figcaption><b>как станет · 22:00 · телефон</b><br>390×844 DPR2</figcaption></figure>
</div>
${(night?.frames ?? []).map((fr) => `<h3>${fr.name.replace("night-", "")}</h3>
<table>
  <thead><tr><th>эпоха</th><th>пиксель</th><th>L*</th><th>C*</th><th>ΔL* до соседнего</th><th>контраст к бумаге</th></tr></thead>
  <tbody>${nightRows(fr)}</tbody>
</table>
<p class="hint">Итог кадра: мин ΔL* <b>${fmt(fr.minDelta)}</b> (норма ≥ 7) · мин контраст к бумаге <b>${fmt(fr.minContrastPaper, 2)}:1</b> (норма ≥ 4,5) · ночная бумага в кадре ${fr.paperPixel} L* ${fmt(fr.paperL)}.</p>`).join("\n")}

${perfReady ? `<h2>Перф: fps / p95 на 760 / 5 000 / 30 000 / 56 000 м</h2>${perfTable()}` : ""}

${diffDefault || diffSlate ? `<h2>Дефолт и прошлый флаг не сдвинулись</h2>
${diffBlock(diffDefault, "Дефолт без флага: сборка базы ↔ эта сборка", "Кадр города (canvas) при <code>?scene=3d&amp;t=13:00</code>, 390×844 DPR2 и 1280×720 DPR1.")}
${diffBlock(diffSlate, "Прошлый шифер под своим флагом: ?look=next базы ↔ ?look=slate этой сборки", "Один и тот же кадр <code>?look=next</code> до правки и <code>?look=slate</code> после — тон, порог и охват шифера не менялись.")}` : ""}

<h2>Как повторить</h2>
<ul>
  <li><code>cd web &amp;&amp; node scripts/copy-maplibre-worker.mjs &amp;&amp; npx next build --webpack &amp;&amp; node scripts/copy-404.mjs</code></li>
  <li>база (отдельный worktree main): <code>AUDIT_DIR=warm-city/base node scripts/ink-audit.mjs all</code>; <code>AUDIT_DIR=warm-city/before AUDIT_QUERY=look=next AUDIT_BLOCK_HEIGHT=233 node scripts/ink-audit.mjs all</code></li>
  <li>ветка: <code>AUDIT_DIR=warm-city/after AUDIT_QUERY=look=next AUDIT_BLOCK_HEIGHT=233 node scripts/ink-audit.mjs all</code>; <code>AUDIT_DIR=warm-city/default-after node scripts/ink-audit.mjs all</code>; <code>AUDIT_DIR=warm-city/slate-check AUDIT_QUERY=look=slate AUDIT_BLOCK_HEIGHT=233 node scripts/ink-audit.mjs all</code></li>
  <li><code>node scripts/look-warm-year.mjs</code> — дома и площадь по эпохам; <code>node scripts/look-warm-tones.mjs after</code> — пиксели по тонам</li>
  <li><code>node scripts/serve-test.mjs "&lt;abs web&gt;/.serve-warm" 8820</code>, затем <code>node scripts/look-warm-night.mjs</code> — ночной кадр</li>
  <li><code>LOOK_TAG=base-default node scripts/look-next-perf.mjs</code> и т.д. — fps/p95</li>
  <li><code>node scripts/look-warm-diff.mjs base default-after</code> и <code>… before slate-check slate</code> — 0 изменённых px</li>
  <li><code>node scripts/look-warm-report.mjs</code> — эта страница</li>
</ul>
<p class="hint">Механика цвета: <code>web/app/v3d/color-modes.ts</code> (<code>EPOCH_STEPS</code>, <code>paintForLookNext</code>), флаг вида — <code>web/app/v3d/scene3d.ts</code>. Шейдер и окна не менялись: цвет — только <code>aColor</code> вершин, ink-проёмы те же.</p>
</div></body></html>`;

writeFileSync(OUT, html, "utf8");
console.log(OUT);
for (const f of FRAMES) {
  const b = pick(store.before, f.name)?.inside;
  const a = pick(store.after, f.name)?.inside;
  const d = pick(store.base, f.name)?.inside;
  console.log(
    `${f.short}: бумага ${fmt(d?.paper)}/${fmt(b?.paper)}/${fmt(a?.paper)} · краска ${fmt(b?.paint)}→${fmt(a?.paint)} ` +
      `(${fmt(a?.clusters, 0)} кл.) · ink ${fmt(a?.ink)} · L* окна ${fmt(a?.windowL)}`,
  );
}
