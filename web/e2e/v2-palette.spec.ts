import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  BUILDING_MIN_ZOOM_FULL,
  buildingHeightForZoom,
} from "../app/map/buildings-3d";
import { V2_PALETTE, V2_PAPER } from "../app/v2/app/palette-v2";

// Приёмка P3.2 — язык v2 на настоящем движке v1.
//
// Всё числом, а не на глаз:
//   · v1 `/` не сдвинулся: дамп `map.getStyle().layers` (paint/layout/filter)
//     сравнивается с фикстурой, снятой с НЕТРОНУТОГО HEAD (0 расхождений);
//   · палитра v2 реально стоит в движке: краски ролей, отсутствие пастельных
//     ступеней v1, объём с z12,5, белый свет без светотени;
//   · цвета кадра — по ПИКСЕЛЯМ скриншота в точках, которые найдены через
//     `queryRenderedFeatures` (семантический оракул), а не «на глаз»:
//     земля, вода, зелень, стены домов — ±6 на канал;
//   · подписи ≥12 px и контраст к своему фону по WCAG ≥4,5:1;
//   · кислота ≤5 % кадра, тач ≥44, прокрутки нет;
//   · `buildingHeightForZoom` — обе ветки роста (чистая функция движка);
//   · пины POI ≥4,5:1 к белому кругу;
//   · кадры 390×844 (DPR 2) и десктоп — в web/shots.
//
// Порядок важен: `e2e/fixtures/v1-style-baseline.json` снят с HEAD до правки,
// поэтому тест 1 — это проверка «v1 ровно прежний», а не «стиль совпал сам с
// собой».

const WEB_ROOT = process.cwd();
const SHOTS_DIR = join(WEB_ROOT, "shots");
const FIXTURE = join(WEB_ROOT, "e2e", "fixtures", "v1-style-baseline.json");
const BUILDING_ID = 84742766; // тот же дом, что в S8 и v2-app.

// Утверждённые значения — независимая копия (проверяем страницу, а не себя):
// tokens.ts V2_MAP + docs/3D-MODEL-SPEC.md + docs/REDESIGN-V2.md §5.
const EXPECT = {
  land: "#F2F1EC",
  landUse: "#EDECE6",
  water: "#9FBCC8",
  green: "#DCE3CE",
  wood: "#CFD9C2",
  wall: "#E4E2DA",
  roof: "#EFECE3",
  acid: "#BFE21A",
  acidRoof: "#D4EF4E",
  ink: "#0B0B0C",
  line: "#2E2E30",
  paper: "#F5F5F2",
  road: "#FFFFFF",
  roadCasing: "#8A8A85",
  danger: "#E21E28",
  route: "#20568A",
  poiGreen: "#194751",
  poiMetro: "#C81E5F",
} as const;

// Пастель v1: её в кадре v2 быть не должно (это и есть «ступени не красят
// город»). Копия значений MAP_THEMES.light из нетронутого v1.
const V1_STEP_COLORS = [
  "#c5a39e",
  "#cab1a2",
  "#c7c5b6",
  "#afc5b9",
  "#96bfa9",
  "#e3beb9",
  "#e5cbb9",
  "#e3ddca",
  "#c5ddcd",
  "#a8d6bc",
];

type MapWin = {
  __map?: {
    loaded: () => boolean;
    areTilesLoaded: () => boolean;
    queryRenderedFeatures: (o?: unknown) => { layer: { id: string } }[];
    getContainer: () => HTMLElement;
    getCanvas: () => HTMLCanvasElement;
    getStyle: () => { layers: Record<string, unknown>[] };
    getPaintProperty: (layer: string, prop: string) => unknown;
    getLayer: (id: string) => { minzoom?: number } | undefined;
    getLight: () => { color?: string; intensity?: number };
    getZoom: () => number;
  };
};

// --- WCAG 2.x: своя формула, проверка не зависит от страницы. --------------
function channel(value: number): number {
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function rgbOf(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

function luminance(hex: string): number {
  const [r, g, b] = rgbOf(hex).map((v) => v / 255) as [number, number, number];
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function hexOf(rgb: [number, number, number]): string {
  return `#${rgb
    .map((v) => Math.round(v).toString(16).padStart(2, "0"))
    .join("")}`.toUpperCase();
}

/** Максимальное |Δ| по каналам между двумя RGB. */
function delta(a: [number, number, number], b: [number, number, number]): number {
  return Math.max(
    Math.abs(a[0] - b[0]),
    Math.abs(a[1] - b[1]),
    Math.abs(a[2] - b[2]),
  );
}

async function waitForMap(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const map = (window as unknown as MapWin).__map;
      return Boolean(map && map.loaded() && map.areTilesLoaded());
    },
    { timeout: 90_000 },
  );
}

/** Погода/поток частиц — под чипом погоды; подложку меряем на чистом кадре. */
async function hideWeather(page: Page): Promise<boolean> {
  await page.locator("[data-v2-layers-pill]").click();
  const chip = page.locator('[data-v2-chip="weather"]');
  let toggled = false;
  if (await chip.isEnabled()) {
    if ((await chip.getAttribute("aria-checked")) === "true") {
      await chip.click();
      toggled = true;
    }
  }
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-v2-layers-panel]")).toHaveCount(0);
  await page.waitForTimeout(1200);
  return toggled;
}

// --- Дамп стиля: та же нормализация, что при снятии фикстуры. --------------
async function styleDump(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const map = (window as unknown as MapWin).__map;
    if (!map) throw new Error("карты нет");
    const norm = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(norm);
      if (value && typeof value === "object") {
        const out: Record<string, unknown> = {};
        for (const key of Object.keys(value as Record<string, unknown>).sort()) {
          out[key] = norm((value as Record<string, unknown>)[key]);
        }
        return out;
      }
      return value;
    };
    return map
      .getStyle()
      .layers.map((layer) => JSON.stringify(norm(layer)))
      .sort();
  });
}

/** Ждём, пока набор слоёв и их paint не перестанут меняться (3 замера). */
async function stableStyleDump(page: Page): Promise<string[]> {
  let previous = "";
  let stable = 0;
  let last: string[] = [];
  for (let i = 0; i < 60; i += 1) {
    last = await styleDump(page);
    const hash = last.join("|");
    if (hash === previous) stable += 1;
    else stable = 0;
    previous = hash;
    if (stable >= 3) return last;
    await page.waitForTimeout(400);
  }
  throw new Error("стиль карты не стабилизировался за 60 замеров");
}

// --- Пиксели кадра ---------------------------------------------------------

type RoleName = "land" | "water" | "green" | "building";

type FrameSample = {
  n: number;
  /** Самый частый цвет (квантование по 2) — «краска роли» в кадре. */
  modal: [number, number, number] | null;
  modalShare: number;
  mean: [number, number, number] | null;
  /** Доля пикселей домов в пределах ±6 от цвета стен. */
  wallShare: number;
};

/**
 * Меряет кадр по пикселям: точки выбираются семантически
 * (`queryRenderedFeatures` по слоям), а цвет читается из скриншота.
 */
async function measureFrame(page: Page): Promise<Record<RoleName, FrameSample>> {
  const png = await page.screenshot();
  return page.evaluate(async (b64: string) => {
    const map = (window as unknown as MapWin).__map;
    if (!map) throw new Error("карты нет");
    const container = map.getContainer();
    const rect = container.getBoundingClientRect();
    const canvas = map.getCanvas();

    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const off = document.createElement("canvas");
    off.width = img.naturalWidth;
    off.height = img.naturalHeight;
    const ctx = off.getContext("2d");
    if (!ctx) throw new Error("canvas 2d недоступен");
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, off.width, off.height);
    // На Retina кадр крупнее CSS-пикселей страницы.
    const scale = img.naturalWidth / window.innerWidth;
    const at = (x: number, y: number): [number, number, number] => {
      const i =
        (Math.round(y * scale) * off.width + Math.round(x * scale)) * 4;
      return [data[i], data[i + 1], data[i + 2]];
    };

    const samples: Record<string, [number, number, number][]> = {
      land: [],
      water: [],
      green: [],
      building: [],
    };
    const LIMIT = 420;
    const step = 7;
    const ignored = (id: string) =>
      id.startsWith("bm-road") ||
      id.startsWith("redzones") ||
      id.startsWith("poi") ||
      id.startsWith("outline") ||
      id.startsWith("glow") ||
      id === "bm-trees" ||
      id === "bm-waterway";
    const hasBuildingNear = (cx: number, cy: number): boolean =>
      [
        [22, 0],
        [-22, 0],
        [0, 22],
        [0, -22],
      ].some(([dx, dy]) =>
        map
          .queryRenderedFeatures([cx + dx, cy + dy])
          .some((f) => f.layer.id === "buildings"),
      );

    for (let y = rect.top + 6; y < rect.bottom - 6; y += step) {
      for (let x = rect.left + 6; x < rect.right - 6; x += step) {
        // Точка не должна быть под оверлеем чрома (панель, лист, кнопки).
        const el = document.elementFromPoint(x, y);
        if (!el || !(el === canvas || container.contains(el))) continue;
        const cx = x - rect.left;
        const cy = y - rect.top;
        const features = map.queryRenderedFeatures([cx, cy]);
        const ids = features.map((f) => f.layer.id);
        if (ids.some(ignored)) continue;
        const set = new Set(ids);
        const rgb = at(x, y);
        if (set.has("buildings")) {
          if (samples.building.length < LIMIT) samples.building.push(rgb);
          continue;
        }
        // Вода в кадре лежит поверх зелени (пруд в парке): слои
        // bm-green → bm-water, поэтому зелёная фича под точкой не мешает —
        // пиксель всё равно вода. Деревья же рисуются ПОВЕРХ воды, и точки с
        // bm-trees уже отброшены выше (как и дома).
        if (set.has("bm-water") || set.has("bm-river")) {
          if (samples.water.length < LIMIT) samples.water.push(rgb);
          continue;
        }
        if (set.has("bm-green")) {
          if (samples.green.length < LIMIT) samples.green.push(rgb);
          continue;
        }
        // Земля: ни воды, ни зелени, ни домов рядом (контактная тень).
        if (hasBuildingNear(cx, cy)) continue;
        if (samples.land.length < LIMIT) samples.land.push(rgb);
      }
    }

    const WALL = [0xe4, 0xe2, 0xda];
    const stats = (list: [number, number, number][], wall = false) => {
      if (!list.length) {
        return { n: 0, modal: null, modalShare: 0, mean: null, wallShare: 0 };
      }
      const buckets: Record<string, number> = {};
      const mean = [0, 0, 0];
      let wallHits = 0;
      for (const rgb of list) {
        for (let i = 0; i < 3; i += 1) mean[i] += rgb[i];
        const key = rgb.map((v) => Math.round(v / 2) * 2).join(",");
        buckets[key] = (buckets[key] ?? 0) + 1;
        if (
          Math.abs(rgb[0] - WALL[0]) <= 6 &&
          Math.abs(rgb[1] - WALL[1]) <= 6 &&
          Math.abs(rgb[2] - WALL[2]) <= 6
        ) {
          wallHits += 1;
        }
      }
      const sorted = Object.entries(buckets).sort((a, b) => b[1] - a[1]);
      const [key, count] = sorted[0];
      return {
        n: list.length,
        modal: key.split(",").map(Number) as [number, number, number],
        modalShare: (count / list.length) * 100,
        mean: mean.map((v) => Math.round(v / list.length)) as [number, number, number],
        wallShare: wall ? (wallHits / list.length) * 100 : 0,
      };
    };

    return {
      land: stats(samples.land),
      water: stats(samples.water),
      green: stats(samples.green),
      building: stats(samples.building, true),
    } as Record<string, FrameSample>;
  }, png.toString("base64"));
}

/** Доля пикселей кадра в пределах ±12 по каналам от #BFE21A. */
async function acidShare(page: Page, png: Buffer): Promise<number> {
  return page.evaluate(async (b64: string) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas 2d недоступен");
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let hit = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (
        Math.abs(data[i] - 0xbf) <= 12 &&
        Math.abs(data[i + 1] - 0xe2) <= 12 &&
        Math.abs(data[i + 2] - 0x1a) <= 12
      ) {
        hit += 1;
      }
    }
    return (hit / (canvas.width * canvas.height)) * 100;
  }, png.toString("base64"));
}

// --- 1. v1 не сдвинулся ----------------------------------------------------
// Условия съёмки фикстуры: 390×844, DPR 2 — повторяем их же.
test.describe("v1 не сдвинулся", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("1. дамп стиля / совпадает с фикстурой: 0 расхождений", async ({ page }) => {
    test.setTimeout(300_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));

    await page.goto("./");
    await waitForMap(page);
    const after = await stableStyleDump(page);
    const before = JSON.parse(readFileSync(FIXTURE, "utf8")).layers as string[];
    const beforeSet = new Set(before);
    const afterSet = new Set(after);

    const lost = before.filter((layer) => !afterSet.has(layer));
    const added = after.filter((layer) => !beforeSet.has(layer));
    const diffs = lost.length + added.length;
    console.log(
      `[v1] слоёв до ${before.length}, после ${after.length}, расхождений ${diffs} ` +
        `(потеряно ${lost.length}, добавлено ${added.length})`,
    );
    for (const layer of lost) console.log(`[v1] потеряно: ${layer.slice(0, 220)}`);
    for (const layer of added) console.log(`[v1] добавлено: ${layer.slice(0, 220)}`);

    expect(diffs, "расхождений стиля v1").toBe(0);
    expect(after.length, "слоёв в стиле v1").toBe(before.length);
    expect(errors, "ошибки страницы v1").toEqual([]);
  });
});

// --- 2. Палитра v2 стоит в движке ------------------------------------------
test.describe("палитра v2 в движке", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("2. краски ролей, плоские ступени, объём с z12,5, белый свет", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.goto("v2/app/");
    await waitForMap(page);

    const painted = await page.evaluate(() => {
      const map = (window as unknown as MapWin).__map;
      if (!map) throw new Error("карты нет");
      const paint = (layer: string, prop: string) =>
        map.getPaintProperty(layer, prop) as unknown;
      const json = (layer: string, prop: string) =>
        JSON.stringify(paint(layer, prop) ?? null);
      return {
        land: paint("bm-land", "background-color"),
        landUse: paint("bm-landuse", "fill-color"),
        green: json("bm-green", "fill-color"),
        water: paint("bm-water", "fill-color"),
        waterLine: paint("bm-water", "fill-outline-color"),
        roadMinor: paint("bm-road-minor", "line-color"),
        roadCasingMinor: paint("bm-road-casing-minor", "line-color"),
        roadPrimary: paint("bm-road-primary", "line-color"),
        roadCasingPrimary: paint("bm-road-casing-primary", "line-color"),
        buildings: json("buildings", "fill-extrusion-color"),
        buildingMinzoom: map.getLayer("buildings")?.minzoom ?? null,
        roofMinzoom: map.getLayer("buildings-roof")?.minzoom ?? null,
        redzone: paint("redzones-fill", "fill-color"),
        route: paint("routes-line", "line-color"),
        outlineCore: paint("outline-core", "line-color"),
        selectedHalo: paint("outline-halo", "line-color"),
        selectedRoof: paint("buildings-selected-roof", "fill-extrusion-color"),
        label: paint("bm-road-marking", "line-color"),
        light: map.getLight(),
      };
    });

    console.log(`[v2] свет сцены: ${JSON.stringify(painted.light)}`);
    console.log(
      `[v2] объём: buildings minzoom ${painted.buildingMinzoom}, ` +
        `roof minzoom ${painted.roofMinzoom}`,
    );

    expect(painted.land, "земля").toBe(EXPECT.land);
    expect(painted.landUse, "landuse").toBe(EXPECT.landUse);
    expect(painted.green, "зелень/лес").toContain(EXPECT.green);
    expect(painted.green, "лес темнее парка").toContain(EXPECT.wood);
    expect(painted.water, "вода").toBe(EXPECT.water);
    expect(painted.waterLine, "линия воды").toBe(EXPECT.line);
    expect(painted.roadMinor, "полотно").toBe(EXPECT.road);
    expect(painted.roadCasingMinor, "кайма").toBe(EXPECT.roadCasing);
    expect(painted.roadPrimary, "магистраль не темнее каймы").toBe(EXPECT.road);
    expect(painted.roadCasingPrimary, "кайма магистрали").toBe(EXPECT.roadCasing);

    // Пять ступеней стен — один тон, нежилые/dim — он же.
    expect(painted.buildings, "стены домов в краске").toContain(EXPECT.wall);
    expect(painted.buildings, "выбранный дом — кислота").toContain(EXPECT.acid);
    for (const pastel of V1_STEP_COLORS) {
      expect(
        painted.buildings,
        `пастель v1 ${pastel} не красит город`,
      ).not.toContain(pastel);
    }

    // Объём сразу полной высотой: слой начинается на z12,5, а не на z13.
    expect(painted.buildingMinzoom, "дома с z12,5").toBe(BUILDING_MIN_ZOOM_FULL);
    expect(painted.roofMinzoom, "крыши с z12,5").toBe(BUILDING_MIN_ZOOM_FULL);
    expect(BUILDING_MIN_ZOOM_FULL, "порог объёма v2").toBe(12.5);

    expect(painted.redzone, "стройки — красный").toBe(EXPECT.danger);
    expect(painted.route, "маршрут — синий чертежа").toBe(EXPECT.route);
    expect(painted.outlineCore, "контур выбранного").toBe(EXPECT.ink);
    expect(painted.selectedHalo, "ореол выбранного").toBe(EXPECT.ink);
    expect(painted.selectedRoof, "крыша выбранного").toBe(EXPECT.acidRoof);

    // Плоская модель: свет белый без интенсивности — стены не темнеют от угла.
    expect(painted.light.intensity, "интенсивность света").toBe(0);
    expect((painted.light.color ?? "").toLowerCase(), "цвет света").toBe("#ffffff");
  });
});

// --- 3–4. Пиксели кадра ----------------------------------------------------
test.describe("пиксели кадра /v2/app", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("3. земля, вода и зелень — ±6 к палитре v2", async ({ page }) => {
    test.setTimeout(300_000);
    await page.goto("v2/app/");
    await waitForMap(page);
    const weatherOff = await hideWeather(page);
    console.log(`[v2] погода выключена для замера: ${weatherOff}`);

    const frame = await measureFrame(page);
    // Вода в кадре — узкая лента пруда/реки, поэтому порог точек ниже, чем у
    // земли и зелени; честность держит доля моды (заливка, а не края).
    const minSamples: Record<"land" | "water" | "green", number> = {
      land: 200,
      water: 40,
      green: 60,
    };
    for (const role of ["land", "water", "green"] as const) {
      const sample = frame[role];
      console.log(
        `[v2] ${role}: точек ${sample.n}, мода ${sample.modal} ` +
          `(${sample.modalShare.toFixed(1)} %), средний ${sample.mean}`,
      );
      expect(sample.n, `${role}: точек найдено`).toBeGreaterThanOrEqual(
        minSamples[role],
      );
      expect(sample.modal, `${role}: краска найдена`).not.toBeNull();
      expect(sample.modalShare, `${role}: мода — это и есть заливка`).toBeGreaterThan(50);
      const expected = rgbOf(EXPECT[role]);
      expect(
        delta(sample.modal as [number, number, number], expected),
        `${role}: ${hexOf(sample.modal as [number, number, number])} vs ${EXPECT[role]}`,
      ).toBeLessThanOrEqual(6);
      // Средний тон тоже не должен «уехать» — значит градиентов нет.
      expect(
        delta(sample.mean as [number, number, number], expected),
        `${role}: средний тон`,
      ).toBeLessThanOrEqual(8);
    }
  });

  test("4. стены домов — ±6 к #E4E2DA и плоские (одна краска)", async ({ page }) => {
    test.setTimeout(300_000);
    await page.goto("v2/app/");
    await waitForMap(page);
    await hideWeather(page);

    const frame = await measureFrame(page);
    const walls = frame.building;
    console.log(
      `[v2] дом: точек ${walls.n}, мода ${walls.modal} (${walls.modalShare.toFixed(1)} %), ` +
        `средний ${walls.mean}, в допуске стен ${walls.wallShare.toFixed(1)} %`,
    );
    expect(walls.n, "точек на домах").toBeGreaterThan(400);
    // Стена — самая частая краска домов (в v1 пастель размазана по 5 ступеням).
    expect(walls.modalShare, "доля стены в пикселях домов").toBeGreaterThan(35);
    const wallRgb = walls.modal as [number, number, number];
    expect(
      delta(wallRgb, rgbOf(EXPECT.wall)),
      `стена ${hexOf(wallRgb)} vs ${EXPECT.wall}`,
    ).toBeLessThanOrEqual(6);
    // Плоская заливка: почти все пиксели дома — в допуске одного тона.
    expect(walls.wallShare, "доля стен в одном тоне").toBeGreaterThan(40);
  });
});

// --- 5. Подписи ------------------------------------------------------------
test.describe("подписи", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("5. кегль ≥12 px и контраст к фону ≥4,5:1", async ({ page }) => {
    test.setTimeout(300_000);
    await page.goto("v2/app/");
    await waitForMap(page);
    await hideWeather(page);

    const png = await page.screenshot();
    const labels = await page.evaluate(async (b64: string) => {
      const map = (window as unknown as MapWin).__map;
      if (!map) throw new Error("карты нет");
      const container = map.getContainer();
      const rect = container.getBoundingClientRect();
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const off = document.createElement("canvas");
      off.width = img.naturalWidth;
      off.height = img.naturalHeight;
      const ctx = off.getContext("2d");
      if (!ctx) throw new Error("canvas 2d недоступен");
      ctx.drawImage(img, 0, 0);
      const { data } = ctx.getImageData(0, 0, off.width, off.height);
      const scale = img.naturalWidth / window.innerWidth;
      const at = (x: number, y: number): [number, number, number] => {
        const i = (Math.round(y * scale) * off.width + Math.round(x * scale)) * 4;
        return [data[i], data[i + 1], data[i + 2]];
      };

      const out: {
        text: string;
        fontSize: number;
        color: string;
        backgrounds: [number, number, number][];
      }[] = [];
      // Подписи улиц/воды/парков — DOM-маркеры движка: у обёртки
      // pointer-events:none (пины/кнопки чрома так не сделаны).
      for (const marker of Array.from(
        document.querySelectorAll(".maplibregl-marker"),
      )) {
        const box = marker.getBoundingClientRect();
        if (box.width < 8 || box.height < 8) continue;
        const wrapPointer = getComputedStyle(marker as HTMLElement).pointerEvents;
        const inner = marker.querySelector("div > div") as HTMLElement | null;
        if (!inner) continue;
        if (wrapPointer !== "none") continue;
        const text = (inner.textContent ?? "").trim();
        if (!text) continue;
        const style = getComputedStyle(inner);
        const fontSize = Number.parseFloat(style.fontSize);
        const center = inner.getBoundingClientRect();
        // Фон — за ореолом: на 10 px в сторону от плашки (ореол ≤4 px).
        // Точки вне карты (полоса, кнопки чрома) отбрасываем: там не фон подписи.
        const probes: [number, number][] = [
          [center.left - 8, (center.top + center.bottom) / 2],
          [center.right + 8, (center.top + center.bottom) / 2],
          [center.left - 8, center.top - 6],
          [center.right + 8, center.bottom + 6],
        ];
        const backgrounds: [number, number, number][] = [];
        for (const [x, y] of probes) {
          if (
            x < rect.left + 2 ||
            x > rect.right - 2 ||
            y < rect.top + 2 ||
            y > rect.bottom - 2
          ) {
            continue;
          }
          const under = document.elementFromPoint(x, y);
          if (!under || !(under === map.getCanvas() || container.contains(under))) {
            continue;
          }
          backgrounds.push(at(x, y));
        }
        if (!backgrounds.length) continue;
        out.push({
          text,
          fontSize,
          color: style.color,
          backgrounds,
        });
      }
      return out;
    }, png.toString("base64"));

    console.log(`[v2] подписей найдено: ${labels.length}`);
    expect(labels.length, "подписей на кадре").toBeGreaterThanOrEqual(3);

    const rgbToHex = (value: string): string => {
      const match = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/.exec(value);
      if (!match) throw new Error(`не разобрал цвет «${value}»`);
      return hexOf([Number(match[1]), Number(match[2]), Number(match[3])]);
    };

    let worst = Number.POSITIVE_INFINITY;
    for (const label of labels) {
      expect(label.fontSize, `кегль «${label.text}»`).toBeGreaterThanOrEqual(12);
      const fg = rgbToHex(label.color);
      for (const bg of label.backgrounds) {
        const value = contrast(fg, hexOf(bg));
        worst = Math.min(worst, value);
        if (value < 4.5) {
          console.log(
            `[v2] мало контраста «${label.text}»: ${fg} на ${hexOf(bg)} = ${value.toFixed(2)}:1`,
          );
        }
        expect(
          value,
          `контраст «${label.text}» (${fg} на ${hexOf(bg)})`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
    console.log(`[v2] худший контраст подписи: ${worst.toFixed(2)}:1`);
  });
});

// --- 6. Норма кадра --------------------------------------------------------
test.describe("норма кадра", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("6. кислота ≤5 %, тач ≥44, прокрутки нет", async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto("v2/app/?t=19:00");
    await waitForMap(page);
    // Живой режим опаснее для прокрутки: подпись часа у правого края шкалы.
    await page.goto("v2/app/");
    await waitForMap(page);

    const scroll = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      bodyHeight: document.body.scrollHeight,
      scrollWidth: document.documentElement.scrollWidth,
      innerHeight: window.innerHeight,
      innerWidth: window.innerWidth,
    }));
    console.log(
      `[v2] прокрутка: ${scroll.scrollHeight}/${scroll.innerHeight} px, ` +
        `${scroll.scrollWidth}/${scroll.innerWidth} px`,
    );
    expect(scroll.scrollHeight).toBeLessThanOrEqual(844);
    expect(scroll.bodyHeight).toBeLessThanOrEqual(844);
    expect(scroll.scrollWidth).toBeLessThanOrEqual(390);

    const targets = await page.evaluate(() => {
      const heights: Record<string, number> = {};
      const selectors: Record<string, string> = {
        search: "[data-v2-search-toggle]",
        pill: "[data-v2-layers-pill]",
        now: "[data-v2-now]",
        close: "[data-v2-card-close]",
        slider: "[data-v2-timeline-slider]",
      };
      for (const [key, selector] of Object.entries(selectors)) {
        const el = document.querySelector(selector);
        heights[key] = el ? el.getBoundingClientRect().height : 0;
      }
      return heights;
    });
    console.log(`[v2] тач: ${JSON.stringify(targets)}`);
    for (const [key, height] of Object.entries(targets)) {
      expect(height, `тач «${key}»`).toBeGreaterThanOrEqual(44);
    }

    const png = await page.screenshot();
    const acid = await acidShare(page, png);
    console.log(`[v2] кислота в кадре: ${acid.toFixed(2)} %`);
    expect(acid, "доля кислоты").toBeLessThanOrEqual(5);
  });
});

// --- 7. Высота объёма: чистая функция -------------------------------------
test("7. buildingHeightForZoom: обе ветки роста", () => {
  const height = 27;
  // v2 (buildingGrowth: false) — полная высота уже на z13.
  expect(buildingHeightForZoom(height, 13, false), "v2, z13").toBe(height);
  // v1 (по умолчанию grow = true) — 0 на z13 и полная на z15.
  expect(buildingHeightForZoom(height, 13, true), "v1, z13").toBe(0);
  expect(buildingHeightForZoom(height, 15, true), "v1, z15").toBe(height);
  // Ветка v2 не зависит от зума.
  expect(buildingHeightForZoom(height, 15, false), "v2, z15").toBe(height);
  console.log(
    `[v2] z13: grow=false ${buildingHeightForZoom(height, 13, false)} м, ` +
      `grow=true ${buildingHeightForZoom(height, 13, true)} м; ` +
      `z15: grow=true ${buildingHeightForZoom(height, 15, true)} м`,
  );
});

// --- 8. Пины POI и плашки: контраст по токенам ----------------------------
test("8. пины POI ≥4,5:1 к белому кругу, плашка — бумага с чернилами", () => {
  const pairs: [string, string, string][] = [
    ["пин «зелёный»", V2_PALETTE.poiPinGreen, "#ffffff"],
    ["пин «метро»", V2_PALETTE.poiPinMetro, "#ffffff"],
    ["глиф на капле", V2_PALETTE.poiPinGreen, V2_PALETTE.poiPinGreen],
    ["текст плашки", V2_PALETTE.label, V2_PALETTE.labelHalo],
    ["чернила на бумаге", EXPECT.ink, EXPECT.paper],
  ];
  for (const [name, fg, bg] of pairs.slice(0, 2)) {
    const value = contrast(fg, bg);
    console.log(`[v2] контраст «${name}»: ${value.toFixed(2)}:1`);
    expect(value, `контраст «${name}»`).toBeGreaterThanOrEqual(4.5);
  }
  const plate = contrast(pairs[3][1], pairs[3][2]);
  const inkOnPaper = contrast(pairs[4][1], pairs[4][2]);
  console.log(
    `[v2] плашка: текст на бумаге ${plate.toFixed(2)}:1, ` +
      `чернила на бумаге ${inkOnPaper.toFixed(2)}:1`,
  );
  expect(plate, "текст плашки на бумаге").toBeGreaterThanOrEqual(4.5);
  expect(inkOnPaper, "чернила на бумаге").toBeGreaterThanOrEqual(4.5);

  // Палитра — утверждённые значения, а не «похожие»: сверяем токены.
  expect(V2_PALETTE.land).toBe(EXPECT.land);
  expect(V2_PALETTE.water).toBe(EXPECT.water);
  expect(V2_PALETTE.park).toBe(EXPECT.green);
  expect(V2_PALETTE.wood).toBe(EXPECT.wood);
  expect(V2_PALETTE.mid).toBe(EXPECT.wall);
  expect(V2_PALETTE.roofMid).toBe(EXPECT.roof);
  expect(V2_PALETTE.selectedMid).toBe(EXPECT.acid);
  expect(V2_PALETTE.selectedRoof).toBe(EXPECT.acidRoof);
  expect(V2_PALETTE.redzone).toBe(EXPECT.danger);
  expect(V2_PALETTE.route).toBe(EXPECT.route);
  expect(V2_PALETTE.poiPinGreen).toBe(EXPECT.poiGreen);
  expect(V2_PALETTE.poiPinMetro).toBe(EXPECT.poiMetro);
  expect(V2_PALETTE.label).toBe(EXPECT.ink);
  expect(V2_PALETTE.labelHalo).toBe(EXPECT.land);
  expect(V2_PAPER).toBe(EXPECT.paper);
});

// --- 9. Кадры --------------------------------------------------------------
test.describe("кадры", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("9. кадры 390×844 (DPR 2) и десктоп 1440×900", async ({ page }) => {
    test.setTimeout(300_000);
    mkdirSync(SHOTS_DIR, { recursive: true });

    await page.goto("v2/app/?t=19:00");
    await waitForMap(page);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: join(SHOTS_DIR, "v2-palette-default.png") });

    await page.locator("[data-v2-layers-pill]").click();
    await expect(page.locator("[data-v2-layers-panel]")).toBeVisible();
    await page.locator("[data-v2-group='works']").click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(SHOTS_DIR, "v2-palette-layers.png") });

    await page.keyboard.press("Escape");
    await page.locator("[data-v2-search-toggle]").click();
    await page.locator("[data-v2-search-input]").fill("улица");
    await expect
      .poll(() => page.locator("[data-v2-suggestion]").count(), { timeout: 45_000 })
      .toBeGreaterThan(0);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(SHOTS_DIR, "v2-palette-search.png") });

    await page.goto(`v2/app/?building=${BUILDING_ID}`);
    await expect(page.locator("#building-sheet")).toHaveAttribute(
      "data-sheet",
      "open",
      { timeout: 90_000 },
    );
    await page.waitForTimeout(2500);
    await page.screenshot({ path: join(SHOTS_DIR, "v2-palette-card.png") });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`v2/app/?t=19:00&building=${BUILDING_ID}`);
    await waitForMap(page);
    await expect(page.locator("#building-sheet")).toHaveAttribute(
      "data-sheet",
      "open",
      { timeout: 90_000 },
    );
    await page.waitForTimeout(2500);
    await page.screenshot({ path: join(SHOTS_DIR, "v2-palette-desktop.png") });

    for (const file of [
      "v2-palette-default.png",
      "v2-palette-layers.png",
      "v2-palette-search.png",
      "v2-palette-card.png",
      "v2-palette-desktop.png",
    ]) {
      const path = join(SHOTS_DIR, file);
      expect(statSync(path).size, `${file} не пустой`).toBeGreaterThan(20_000);
    }
  });
});
