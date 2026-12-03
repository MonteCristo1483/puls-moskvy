#!/usr/bin/env node
// Числа по кадрам clair/clair2: доля кислоты, доля тёмных масс, контраст.
// Пиксели — png-pixels.mjs (без внешних зависимостей).
// Кислота #C9E52E с допуском ±12 на канал; тёмная масса — WCAG-яркость < 0.2.
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readPng } from "./png-pixels.mjs";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SHOTS = join(WEB_ROOT, "shots");

const ACID = [201, 229, 46];
const TOL = 12;
const PAPER = [0xf2, 0xf1, 0xec];
const WALL_CLAIR = [0x2e, 0x2e, 0x30];
const WALL_CLAIR2 = [0xd6, 0xd3, 0xca];
const CONTOUR = [0x1a, 0x19, 0x17];

const toLin = (v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]) => 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
const contrast = (a, b) => {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
};
const hex = (rgb) => "#" + rgb.map((v) => v.toString(16).toUpperCase().padStart(2, "0")).join("");

function scan(file) {
  const { data } = readPng(join(SHOTS, file));
  const total = data.length / 4;
  let acid = 0;
  let dark = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    if (Math.abs(r - ACID[0]) <= TOL && Math.abs(g - ACID[1]) <= TOL && Math.abs(b - ACID[2]) <= TOL) {
      acid++;
    }
    if (luminance([r, g, b]) < 0.2) dark++;
  }
  return { file, total, acidShare: (acid / total) * 100, darkShare: (dark / total) * 100 };
}

for (const file of [
  "palette-3-clair.png",
  "palette-5-clair2.png",
  "palette-4-clair-selected.png",
]) {
  const r = scan(file);
  console.log(
    `${file}: кислота ${r.acidShare.toFixed(2)} %, тёмная масса ${r.darkShare.toFixed(2)} % (${r.total} px)`,
  );
}
console.log(`тёмные массы clair2 отдельно: см. строку выше`);
console.log(
  `контраст стена↔бумага ${hex(PAPER)}: clair ${hex(WALL_CLAIR)} = ${contrast(WALL_CLAIR, PAPER).toFixed(2)}:1; ` +
    `clair2 ${hex(WALL_CLAIR2)} = ${contrast(WALL_CLAIR2, PAPER).toFixed(2)}:1`,
);
console.log(
  `контраст контур ${hex(CONTOUR)} ↔ стена clair ${hex(WALL_CLAIR)} = ${contrast(CONTOUR, WALL_CLAIR).toFixed(2)}:1`,
);
