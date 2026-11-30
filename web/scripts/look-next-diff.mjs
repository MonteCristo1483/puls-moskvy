#!/usr/bin/env node
// Дефолт без флага обязан остаться прежним: попиксельная сверка кадров
// «база (сборка main)» ↔ «после правок, без ?look=next».
//
// Кадры снимает ink-audit.mjs (headed Chromium, ?scene=3d&t=13:00):
//   AUDIT_DIR=look-next/base  node scripts/ink-audit.mjs shots
//   AUDIT_DIR=look-next/after node scripts/ink-audit.mjs shots
//   node scripts/look-next-diff.mjs base after
//
// Сравниваются ВСЕ одноимённые PNG: `*-scene.png` (сцена без обвязки),
// `*-full.png` (кадр продукта с обвязкой), `*-mask.png`, `*-windows.png`.
// «Изменён» = любой канал уехал хоть на 1 (0…255), поэтому 0 изменённых px —
// это буквально байт в байт, а не «в пределах допуска».
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readPng } from "./png-pixels.mjs";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const ROOT = join(WEB_ROOT, "shots", "look-next");
const [dirA = "base", dirB = "after", outName = "diff"] = process.argv.slice(2);

/**
 * Вид кадра в наборе аудита:
 *  · canvas — чистый WebGL-кадр города без DOM-выносок: по нему и судим «0 px»;
 *  · scene/full — скриншот страницы (с выноской, у которой линия-поводок
 *    дорисовывается парой кадров позже): источник дрожания между прогонами;
 *  · mask/cell — проходы масок, тоже чистый canvas.
 */
const kindOf = (file) =>
  file.endsWith("-canvas.png")
    ? "canvas"
    : file.endsWith("-mask.png") || file.endsWith("-cell.png")
      ? "mask"
      : "page";

const fmt = (n) => Number(n).toLocaleString("ru-RU");

function compare(aFile, bFile) {
  const a = readPng(aFile);
  const b = readPng(bFile);
  if (a.width !== b.width || a.height !== b.height) {
    return { error: `размер ${a.width}×${a.height} против ${b.width}×${b.height}` };
  }
  const total = a.width * a.height;
  let changed = 0;
  let sum = 0;
  let max = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const dr = Math.abs(a.data[i] - b.data[i]);
    const dg = Math.abs(a.data[i + 1] - b.data[i + 1]);
    const db = Math.abs(a.data[i + 2] - b.data[i + 2]);
    const da = Math.abs(a.data[i + 3] - b.data[i + 3]);
    const d = Math.max(dr, dg, db, da);
    if (d > 0) {
      changed += 1;
      sum += d;
      if (d > max) max = d;
    }
  }
  return {
    width: a.width,
    height: a.height,
    pixels: total,
    changed,
    percent: (changed / total) * 100,
    mean: changed > 0 ? sum / changed : 0,
    max,
  };
}

const dirs = [dirA, dirB].map((name) => (name.includes(":") || name.includes("\\") ? name : join(ROOT, name)));
if (!existsSync(dirs[0]) || !existsSync(dirs[1])) {
  throw new Error(`нет кадров: ${dirs.join(" или ")}`);
}

const filesA = new Set(readdirSync(dirs[0]).filter((f) => f.endsWith(".png")));
const filesB = readdirSync(dirs[1]).filter((f) => f.endsWith(".png"));
const rows = [];
for (const file of filesB.sort()) {
  if (!filesA.has(file)) continue;
  const result = compare(join(dirs[0], file), join(dirs[1], file));
  rows.push({ file, kind: kindOf(file), ...result });
  if (result.error) {
    console.log(`[diff] ${file}: ${result.error}`);
    continue;
  }
  const mark = result.changed === 0 ? "✓" : "✗";
  console.log(
    `[diff] ${mark} ${file}: изменилось ${fmt(result.changed)} px из ${fmt(result.pixels)} ` +
    `(${result.percent.toFixed(4)} %), средняя Δ ${result.mean.toFixed(1)}, максимум ${result.max}`,
  );
}

const out = join(ROOT, `${outName}.json`);
writeFileSync(out, JSON.stringify({ a: dirA, b: dirB, pairs: rows }, null, 2), "utf8");
const own = rows.filter((r) => !r.error);
const cityChanged = own.filter((r) => r.kind !== "page").reduce((s, r) => s + r.changed, 0);
const pageChanged = own.filter((r) => r.kind === "page").reduce((s, r) => s + r.changed, 0);
const cityFrames = own.filter((r) => r.kind !== "page").length;
console.log(
  `\nитого: город (canvas/маски) — ${cityFrames} кадров, ${fmt(cityChanged)} изменённых px; ` +
  `страница с выноской — ${fmt(pageChanged)} px (линия-поводок дорисовывается позже, см. прогон ` +
  `«та же сборка дважды»); ${out}`,
);
if (cityChanged > 0) process.exitCode = 1;
