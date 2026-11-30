#!/usr/bin/env node
// Дефолт без флага обязан остаться прежним: попиксельная сверка «база» ↔ «после».
//
// Сравниваются `*-canvas.png` — чистый кадр города (WebGL) без DOM-обвязки, тот
// же, по которому считается «0 px» в предыдущих блоках. Страничные кадры
// (`*-scene.png`, `*-full.png`) содержат выноску с линией-поводком, которая
// дорисовывается парой кадров позже и даёт ~1,4 тыс. px дрожания между двумя
// прогонами ОДНОЙ сборки — поэтому для «0 px» они не годятся (см. галерею).
//
//   AUDIT_DIR=look-slate/base          node scripts/ink-audit.mjs all
//   AUDIT_DIR=look-slate/default-after node scripts/ink-audit.mjs all
//   node scripts/look-slate-diff.mjs base default-after
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readPng } from "./png-pixels.mjs";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const ROOT = join(WEB_ROOT, "shots", "look-slate");
const [dirA = "base", dirB = "default-after", outName = "diff"] = process.argv.slice(2);

function compare(aFile, bFile) {
  const a = readPng(aFile);
  const b = readPng(bFile);
  if (a.width !== b.width || a.height !== b.height) {
    return { error: `размер ${a.width}×${a.height} против ${b.width}×${b.height}` };
  }
  let changed = 0;
  let max = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const d = Math.max(
      Math.abs(a.data[i] - b.data[i]),
      Math.abs(a.data[i + 1] - b.data[i + 1]),
      Math.abs(a.data[i + 2] - b.data[i + 2]),
      Math.abs(a.data[i + 3] - b.data[i + 3]),
    );
    if (d > 0) {
      changed += 1;
      if (d > max) max = d;
    }
  }
  return { width: a.width, height: a.height, pixels: a.width * a.height, changed, percent: (changed / (a.width * a.height)) * 100, max };
}

const dirs = [dirA, dirB].map((name) => (name.includes(":") || name.includes("\\") ? name : join(ROOT, name)));
if (!existsSync(dirs[0]) || !existsSync(dirs[1])) throw new Error(`нет кадров: ${dirs.join(" или ")}`);

const filesA = new Set(readdirSync(dirs[0]).filter((f) => f.endsWith(".png")));
const rows = [];
for (const file of readdirSync(dirs[1]).filter((f) => f.endsWith(".png")).sort()) {
  if (!filesA.has(file)) continue;
  // Для «0 px» берём только чистый canvas; страничные кадры меряем справочно.
  const city = file.endsWith("-canvas.png") || file.endsWith("-mask.png") || file.endsWith("-cell.png");
  const result = compare(join(dirs[0], file), join(dirs[1], file));
  rows.push({ file, city, ...result });
  const mark = result.error ? "!" : result.changed === 0 ? "✓" : "✗";
  console.log(
    `[diff] ${mark} ${file}: ${result.error ?? `${result.changed} px из ${result.pixels} (${result.percent.toFixed(4)} %), макс Δ ${result.max}`}`,
  );
}

writeFileSync(join(ROOT, `${outName}.json`), JSON.stringify({ a: dirA, b: dirB, pairs: rows }, null, 2), "utf8");
const city = rows.filter((r) => r.city && !r.error);
const cityChanged = city.reduce((s, r) => s + r.changed, 0);
console.log(`\nитого город (canvas+маски): ${city.length} кадров, ${cityChanged} изменённых px; ${join(ROOT, `${outName}.json`)}`);
if (cityChanged > 0) process.exitCode = 1;
