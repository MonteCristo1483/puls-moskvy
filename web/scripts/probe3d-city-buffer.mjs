#!/usr/bin/env node
// Буфер нарезки: насколько точки выходят за extent и совпадают ли id в соседях.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { PMTiles } from "pmtiles";
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
class FileSource {
  constructor(path) { this.data = readFileSync(path); }
  getKey() { return "file"; }
  async getBytes(o, l) {
    const b = this.data.subarray(o, o + l);
    return { data: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) };
  }
}
const archive = new PMTiles(new FileSource(join(WEB_ROOT, "public", "data", "buildings.pmtiles")));
const z = 14, tx = 9907, ty = 5118;

function parse(t) {
  const vt = new VectorTile(new PbfReader(t.data));
  const layer = vt.layers.buildings;
  const out = [];
  for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i);
    if (f.type !== 3) continue;
    const rings = f.loadGeometry();
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const ring of rings) for (const p of ring) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
    out.push({ id: f.id, height: f.properties.height, rings, minX, maxX, minY, maxY, pts: rings[0].length });
  }
  return { extent: layer.extent, features: out };
}

const a = parse(await archive.getZxy(z, tx, ty));
const b = parse(await archive.getZxy(z, tx + 1, ty));
const ext = a.extent;
let minX = Infinity, maxX = -Infinity;
for (const f of a.features) { minX = Math.min(minX, f.minX); maxX = Math.max(maxX, f.maxX); }
console.log(`extent=${ext}, координаты x: ${minX}..${maxX}, буфер снизу=${-minX}, сверху=${maxX - ext}`);

// общие id слева/справа
const idsB = new Set(b.features.map((f) => f.id));
const shared = a.features.filter((f) => idsB.has(f.id));
console.log(`слева=${a.features.length}, справа=${b.features.length}, общих id=${shared.length}`);
if (shared[0]) {
  const left = shared[0];
  const right = b.features.find((f) => f.id === left.id);
  console.log(`пример id=${left.id}: слева x=${left.minX}..${left.maxX} pts=${left.pts}; справа x=${right.minX}..${right.maxX} pts=${right.pts}, h=${left.height}/${right.height}`);
}
// у общих: одна из копий выходит за extent (буферная), вторая внутри?
let inA = 0, inB = 0, both = 0;
for (const f of shared) {
  const right = b.features.find((g) => g.id === f.id);
  const aOutside = f.maxX > ext || f.minX < 0;
  const bOutside = right.maxX > ext || right.minX < 0;
  if (!aOutside && !bOutside) both++;
  else if (!aOutside) inA++;
  else if (!bOutside) inB++;
}
console.log(`из общих: целиком в A=${inA}, целиком в B=${inB}, в буфере обоих=${both}`);
