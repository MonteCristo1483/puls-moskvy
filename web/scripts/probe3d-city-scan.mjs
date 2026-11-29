#!/usr/bin/env node
// Скан buildings.pmtiles: зумы архива, число домов в тайлах вокруг центра.
// Нужен, чтобы выбрать камеру/зум для пробы Фазы 1 (≥5 000 домов, ≥8 тайлов).
//
//   node scripts/probe3d-city-scan.mjs [lat] [lon]
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { PMTiles } from "pmtiles";
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const ARCHIVE = join(WEB_ROOT, "public", "data", "buildings.pmtiles");

/** PMTiles-класс в Node берёт FileSource; проще отдать source вручную. */
class FileSource {
  constructor(path) {
    this.data = readFileSync(path);
  }
  getKey() {
    return "file";
  }
  async getBytes(offset, length) {
    const buf = this.data.subarray(offset, offset + length);
    return { data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
  }
}

const lat = Number(process.argv[2] ?? 55.79004);
const lon = Number(process.argv[3] ?? 37.69255);

const archive = new PMTiles(new FileSource(ARCHIVE));
const header = await archive.getHeader();
console.log(
  `архив: z${header.minZoom}..z${header.maxZoom}, tileType=${header.tileType}, ` +
    `центр=${header.centerLon.toFixed(4)},${header.centerLat.toFixed(4)} z${header.centerZoom}`,
);

const lonToX = (z, l) => Math.floor(((l + 180) / 360) * 2 ** z);
const latToY = (z, l) => {
  const r = (l * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
};

function tileCenters(z, x, y) {
  const n = 2 ** z;
  const lon0 = (x / n) * 360 - 180;
  const lat1 = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  const lat0 = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) * 180) / Math.PI;
  const mPerLon = 111320 * Math.cos((((lat0 + lat1) / 2) * Math.PI) / 180);
  const w = (360 / n) * mPerLon;
  const h = ((lat0 - lat1) * 110540);
  return { w, h };
}

for (const z of [10, 11, 12, 13, 14, 15, 16]) {
  const cx = lonToX(z, lon);
  const cy = latToY(z, lat);
  const { w, h } = tileCenters(z, cx, cy);
  let houses = 0;
  let tiles = 0;
  let bytes = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const t = await archive.getZxy(z, cx + dx, cy + dy);
      if (!t) continue;
      tiles++;
      bytes += t.data.byteLength;
      const vt = new VectorTile(new PbfReader(t.data));
      const layer = vt.layers.buildings;
      if (!layer) continue;
      for (let i = 0; i < layer.length; i++) {
        const f = layer.feature(i);
        if (f.type !== 3) continue;
        const hgt = Number(f.properties.height);
        if (hgt > 0 || f.properties.height === undefined) houses++;
      }
    }
  }
  console.log(
    `z${z}: тайл ${Math.round(w)}×${Math.round(h)} м, 3×3 тайлов=${tiles}, домов=${houses}, ` +
      `KB=${Math.round(bytes / 1024)}`,
  );
}
