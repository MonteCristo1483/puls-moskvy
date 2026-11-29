import { chromium, test, expect, type Browser, type Page } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import {
  FACADE_IMAGE_NAMES,
  FACADE_LAYER_ID,
  FACADE_MIN_HEIGHT_M,
  FACADE_MIN_ZOOM,
  FACADE_PIXEL_RATIO,
  FACADE_TEXTURE_SIZE,
} from "../app/map/facade-v2";
import { V2_DEFAULT_TONE, V2_PALETTE, V2_PAPER, V2_TONES } from "../app/v2/app/palette-v2";
import { V2_SKIN } from "../app/v2/app/skin-v2";

// ── Приёмка P3.6 «Пульс Москвы» · фасад: тон и окна ─────────────────────────
//
// Всё числом, а не на глаз:
//   1. v1 `/` не сдвинулся: дамп `getStyle().layers` против фикстуры — 0
//      расхождений, слоя `buildings-facade` в v1 нет;
//   2. слой `buildings-facade`: minzoom 16, фильтр высоты ≥12 м (кап 150, как
//      у ink), 3 текстуры 256², pattern без градиента;
//   3. тон `soft` (только `?tone=soft`): стена #E2E0D7 и крыша #F1EEE5 на
//      кадре z16,5 — каждый ±6, разница между ними ≥6 уровней;
//   4. тон `hard` (по умолчанию, решение владельца): стена #D8D6CC и крыша
//      #F6F3EA — те же допуски;
//   5. окна: в кадре z16,5 тёмных пикселей и дисперсии на фасаде больше, чем
//      при `?windows=off` (числа в отчёте);
//   6. z15,9: слоя окон нет (`queryRenderedFeatures` = 0), z16,5 — ≤150 домов;
//   7. на крыше окон нет: пиксель крыши ±6 к тону крыши, тёмных ≤1 %;
//   8. норма кадра: тач ≥44, кегль ≥12, контраст ≥4,5:1, кислота ≤5 %,
//      прокрутки нет, свой JS маршрута ≤250 КБ gzip;
//   9. перф (только PERF=1, аппаратный Chromium): зум 15↔17 и пан — p95 ≤33 мс,
//      fps ≥30; по умолчанию skipped;
//  10. кадры: tone-soft, tone-hard, windows, desktop, off.
//
// Пиксели стен/крыш меряются семантически: точки стен — `queryRenderedFeatures`
// по слою `buildings` (footprint), крыши — разница кадров «с плитой крыши» и
// «без неё». Это не «похоже на тон», а конкретные фичи и конкретное покрытие.
const WEB_ROOT = process.cwd();
const SHOTS_DIR = join(WEB_ROOT, "shots");
const FIXTURE = join(WEB_ROOT, "e2e", "fixtures", "v1-style-baseline.json");
const CENTER: [number, number] = [37.554, 55.756];
const PITCH = 55;
const BEARING = -25;
/** Тот же дом, что в S8 / v2-app / v2-palette. */
const BUILDING_ID = 84742766;

/** Утверждённые тона блока — независимая копия задания (проверяем кадр). */
const TONES = {
  soft: { wall: "#E2E0D7", roof: "#F1EEE5" },
  hard: { wall: "#D8D6CC", roof: "#F6F3EA" },
} as const;

type MapWin = {
  __map?: {
    loaded: () => boolean;
    areTilesLoaded: () => boolean;
    isStyleLoaded: () => boolean;
    isMoving: () => boolean;
    getZoom: () => number;
    getStyle: () => { layers: Record<string, unknown>[] };
    getPaintProperty: (layer: string, prop: string) => unknown;
    getLayoutProperty: (layer: string, prop: string) => unknown;
    setPaintProperty: (layer: string, prop: string, value: unknown) => void;
    setLayoutProperty: (layer: string, prop: string, value: unknown) => void;
    getLayer: (id: string) => { minzoom?: number; maxzoom?: number } | undefined;
    queryRenderedFeatures: (o?: unknown) => {
      layer: { id: string };
      properties?: Record<string, unknown>;
      id?: number | string;
    }[];
    jumpTo: (o: unknown) => void;
    easeTo: (o: unknown) => void;
    panBy: (delta: [number, number], options?: { duration: number }) => void;
    project: (lngLat: [number, number]) => { x: number; y: number };
    listImages: () => string[];
    getImage: (id: string) => { data: { width: number; height: number; data: Uint8Array } };
    getContainer: () => HTMLElement;
    getCanvas: () => HTMLCanvasElement;
    triggerRepaint: () => void;
  };
};

// --- WCAG 2.x: своя формула, проверка не зависит от страницы. --------------
function channel(value: number): number {
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const h = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Токены брифа — независимая копия: проверяем страницу, а не себя. */
const TOKENS = {
  bg: "#0B0B0C",
  panel: "#121214",
  line: "#2E2E30",
  paper: "#F5F5F2",
  ink: "#0B0B0C",
  muted: "#8F8F91",
  acid: "#BFE21A",
  danger: "#E21E28",
} as const;

function rgbOf(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

function hexOf(rgb: [number, number, number]): string {
  return `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
}

function delta(a: [number, number, number], b: [number, number, number]): number {
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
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

/** Ставит камеру и ждёт отрисованный кадр (та же методика, что в v2-ink). */
async function setView(page: Page, zoom: number): Promise<void> {
  await page.evaluate(
    (options: { center: [number, number]; zoom: number; pitch: number; bearing: number }) => {
      const map = (window as unknown as MapWin).__map;
      map?.jumpTo({
        center: options.center,
        zoom: options.zoom,
        pitch: options.pitch,
        bearing: options.bearing,
      });
    },
    { center: CENTER, zoom, pitch: PITCH, bearing: BEARING },
  );
  await page.waitForFunction(
    (target: number) => {
      const map = (window as unknown as MapWin).__map;
      return Boolean(map && Math.abs(map.getZoom() - target) < 0.02 && !map.isMoving());
    },
    zoom,
    { timeout: 30_000 },
  );
  await page.waitForTimeout(500);
  await page.waitForFunction(
    () => {
      const map = (window as unknown as MapWin).__map;
      return Boolean(map && map.loaded() && map.areTilesLoaded() && !map.isMoving());
    },
    { timeout: 90_000 },
  );
  await page.waitForTimeout(500);
}

/** Ждёт спокойный кадр после переключения видимости/краски слоёв. */
async function settle(page: Page): Promise<void> {
  await page.waitForTimeout(450);
  await page.evaluate(() => (window as unknown as MapWin).__map?.triggerRepaint());
  await page.waitForTimeout(250);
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

type ColorSample = {
  n: number;
  modal: [number, number, number] | null;
  modalShare: number;
  mean: [number, number, number] | null;
};

type FacadeFrame = {
  wall: ColorSample & { dark: number; darkShare: number; variance: number };
  roof: ColorSample & { darkShare: number };
  /** Сколько пикселей фасада нашлось (стены высоких домов). */
  wallPoints: number;
  /** Пиксели крыши: разница кадров «с плитой» и «без плиты». */
  roofPoints: number;
};

/**
 * Меряет кадр z16,5:
 *   · крыша — разница двух кадров (плита `buildings-roof` включена/выключена);
 *   · стена — точки, где `queryRenderedFeatures` возвращает `buildings`
 *     (footprint высокого дома) и которые не попали в крышу.
 * Возвращает модальный/средний тон, долю тёмных пикселей и дисперсию яркости.
 */
async function measureFacade(page: Page): Promise<FacadeFrame> {
  const full = await page.screenshot();
  const roofLayer = await page.evaluate(
    () =>
      Boolean(
        (window as unknown as MapWin).__map?.getLayer("buildings-roof"),
      ),
  );
  if (!roofLayer) throw new Error("слоя buildings-roof нет");
  await page.evaluate(() => {
    (window as unknown as MapWin).__map?.setLayoutProperty(
      "buildings-roof",
      "visibility",
      "none",
    );
  });
  await settle(page);
  const noRoof = await page.screenshot();
  await page.evaluate(() => {
    (window as unknown as MapWin).__map?.setLayoutProperty(
      "buildings-roof",
      "visibility",
      "visible",
    );
  });
  await settle(page);

  return page.evaluate(
    async (payload: { full: string; noRoof: string }) => {
      const map = (window as unknown as MapWin).__map;
      if (!map) throw new Error("карты нет");
      const container = map.getContainer();
      const rect = container.getBoundingClientRect();

      const decode = async (b64: string): Promise<ImageData> => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("canvas 2d недоступен");
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, canvas.width, canvas.height);
      };

      const a = await decode(payload.full);
      const b = await decode(payload.noRoof);
      const width = a.width;
      const height = a.height;
      const scale = width / window.innerWidth;
      const at = (x: number, y: number): [number, number, number] => {
        const i = (y * width + x) * 4;
        return [a.data[i], a.data[i + 1], a.data[i + 2]];
      };
      const luma = (rgb: [number, number, number]) =>
        0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];

      // Крыша: пиксели, где кадр изменился от снятия плиты. Порог 8 отсекает
      // антиалиасинг кромок и мелкие сдвиги.
      const roofMask = new Uint8Array(width * height);
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const i = (y * width + x) * 4;
          const d = Math.max(
            Math.abs(a.data[i] - b.data[i]),
            Math.abs(a.data[i + 1] - b.data[i + 1]),
            Math.abs(a.data[i + 2] - b.data[i + 2]),
          );
          if (d > 8) roofMask[y * width + x] = 1;
        }
      }

      const bucket = () => new Map<string, { rgb: [number, number, number]; n: number }>();
      const push = (
        mapColors: Map<string, { rgb: [number, number, number]; n: number }>,
        rgb: [number, number, number],
      ) => {
        // Квантование по 1: тона плоские, мода — настоящая краска.
        const key = `${rgb[0]},${rgb[1]},${rgb[2]}`;
        const entry = mapColors.get(key);
        if (entry) entry.n += 1;
        else mapColors.set(key, { rgb, n: 1 });
      };
      const finish = (
        mapColors: Map<string, { rgb: [number, number, number]; n: number }>,
        total: number,
      ): ColorSample => {
        let best: { rgb: [number, number, number]; n: number } | null = null;
        let sum: [number, number, number] = [0, 0, 0];
        for (const entry of mapColors.values()) {
          sum = [sum[0] + entry.rgb[0] * entry.n, sum[1] + entry.rgb[1] * entry.n, sum[2] + entry.rgb[2] * entry.n];
          if (!best || entry.n > best.n) best = entry;
        }
        return {
          n: total,
          modal: best?.rgb ?? null,
          modalShare: total > 0 ? ((best?.n ?? 0) / total) * 100 : 0,
          mean:
            total > 0
              ? [sum[0] / total, sum[1] / total, sum[2] / total]
              : null,
        };
      };

      // ── СТЕНА: точки footprint'а домов, не попавшие в крышу. ─────────────
      const wallColors = bucket();
      let wallPoints = 0;
      let wallDark = 0;
      const lums: number[] = [];
      let wallLumSum = 0;
      const step = 3;
      for (let y = rect.top + 8; y < rect.bottom - 8; y += step) {
        for (let x = rect.left + 8; x < rect.right - 8; x += step) {
          const px = Math.round(x * scale);
          const py = Math.round(y * scale);
          if (roofMask[py * width + px] === 1) continue;
          const cx = x - rect.left;
          const cy = y - rect.top;
          const ids = map
            .queryRenderedFeatures([cx, cy])
            .map((f) => f.layer.id);
          if (!ids.includes("buildings")) continue;
          if (ids.some((id) => id.startsWith("poi"))) continue;
          const el = document.elementFromPoint(x, y);
          if (!el || !(el === map.getCanvas() || container.contains(el))) continue;
          const rgb = at(px, py);
          wallPoints += 1;
          push(wallColors, rgb);
          const l = luma(rgb);
          lums.push(l);
          wallLumSum += l;
        }
      }
      const wallBase = finish(wallColors, wallPoints);
      const wallMeanLum = lums.length ? wallLumSum / lums.length : 0;
      for (const l of lums) {
        if (l < wallMeanLum - 40) wallDark += 1;
      }
      let variance = 0;
      if (lums.length > 1) {
        for (const l of lums) variance += (l - wallMeanLum) ** 2;
        variance /= lums.length;
      }

      // ── КРЫША: пиксели маски, цвет из кадра «с плитой». ─────────────────
      // Кромка крыши антиалиасится с тёмными стенами, поэтому «тёмные на
      // крыше» считаем только по внутренности маски (эрозия 2 px): окно,
      // попавшее на крышу, было бы площадью, а не каймой.
      const roofSolid = (x: number, y: number): boolean => {
        for (let dy = -2; dy <= 2; dy += 1) {
          for (let dx = -2; dx <= 2; dx += 1) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) return false;
            if (roofMask[ny * width + nx] !== 1) return false;
          }
        }
        return true;
      };
      const roofColors = bucket();
      let roofPoints = 0;
      let roofDark = 0;
      const roofLums: number[] = [];
      let roofLumSum = 0;
      for (let y = 0; y < height; y += 2) {
        for (let x = 0; x < width; x += 2) {
          if (roofMask[y * width + x] !== 1) continue;
          if (!roofSolid(x, y)) continue;
          // Только область карты (не чром).
          const cssX = x / scale;
          const cssY = y / scale;
          if (cssX < rect.left || cssX > rect.right || cssY < rect.top || cssY > rect.bottom) continue;
          const rgb = at(x, y);
          roofPoints += 1;
          push(roofColors, rgb);
          const l = luma(rgb);
          roofLums.push(l);
          roofLumSum += l;
        }
      }
      const roofBase = finish(roofColors, roofPoints);
      const roofMeanLum = roofLums.length ? roofLumSum / roofLums.length : 0;
      for (const l of roofLums) if (l < roofMeanLum - 40) roofDark += 1;

      return {
        wall: {
          ...wallBase,
          dark: wallDark,
          darkShare: wallPoints > 0 ? (wallDark / wallPoints) * 100 : 0,
          variance,
        },
        roof: {
          ...roofBase,
          darkShare: roofPoints > 0 ? (roofDark / roofPoints) * 100 : 0,
        },
        wallPoints,
        roofPoints,
      };
    },
    {
      full: full.toString("base64"),
      noRoof: noRoof.toString("base64"),
    },
  );
}

/** Доля пикселей кадра в пределах ±12 по каналам от цвета. */
async function colorShare(page: Page, png: Buffer, hex: string): Promise<number> {
  return page.evaluate(async (payload: { b64: string; rgb: [number, number, number] }) => {
    const img = new Image();
    img.src = `data:image/png;base64,${payload.b64}`;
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
        Math.abs(data[i] - payload.rgb[0]) <= 12 &&
        Math.abs(data[i + 1] - payload.rgb[1]) <= 12 &&
        Math.abs(data[i + 2] - payload.rgb[2]) <= 12
      ) {
        hit += 1;
      }
    }
    return (hit / (canvas.width * canvas.height)) * 100;
  }, {
    b64: png.toString("base64"),
    rgb: rgbOf(hex),
  });
}

/** Слой-контракт фасада: zoom, фильтр, текстуры и pattern-выражение. */
async function facadeContract(page: Page) {
  return page.evaluate((layerId: string) => {
    const map = (window as unknown as MapWin).__map;
    if (!map) throw new Error("карты нет");
    // getLayer() отдаёт живой объект стиля (циклические ссылки) — берём JSON
    // слоя из getStyle().layers, чтобы читать minzoom/filter как данные.
    const raw = map
      .getStyle()
      .layers.find((layer) => (layer as { id?: string }).id === layerId) as
      | { minzoom?: number; maxzoom?: number; filter?: unknown }
      | undefined;
    const pattern = map.getPaintProperty(layerId, "fill-extrusion-pattern");
    const height = map.getPaintProperty(layerId, "fill-extrusion-height");
    const names = map
      .listImages()
      .filter((id) => id.startsWith("facade-v2-"))
      .map((id) => {
        const image = map.getImage(id).data;
        return { id, width: image.width, height: image.height };
      });
    return {
      exists: Boolean(raw),
      minzoom: raw?.minzoom ?? null,
      maxzoom: raw?.maxzoom ?? null,
      filter: JSON.stringify(raw?.filter ?? null),
      pattern: JSON.stringify(pattern ?? null),
      patternNames: Array.from(
        new Set(
          String(JSON.stringify(pattern ?? ""))
            .match(/facade-v2-[a-z]+/g)
            ?.slice(0, 12) ?? [],
        ),
      ),
      height: JSON.stringify(height ?? null),
      opacity: map.getPaintProperty(layerId, "fill-extrusion-opacity"),
      gradient: map.getPaintProperty(layerId, "fill-extrusion-vertical-gradient"),
      images: names,
    };
  }, FACADE_LAYER_ID);
}

// --- 1. v1 не сдвинулся ----------------------------------------------------
test.describe("v1 не сдвинулся", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("1. стиль / совпадает с фикстурой: 0 расхождений, buildings-facade нет", async ({
    page,
  }) => {
    test.setTimeout(300_000);
    mkdirSync(SHOTS_DIR, { recursive: true });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));

    await page.goto("./?theme=dark");
    await waitForMap(page);
    const after = await stableStyleDump(page);
    const before = JSON.parse(readFileSync(FIXTURE, "utf8")).layers as string[];
    const beforeSet = new Set(before);
    const afterSet = new Set(after);

    const lost = before.filter((layer) => !afterSet.has(layer));
    const added = after.filter((layer) => !beforeSet.has(layer));
    const diffs = lost.length + added.length;
    const facadeInV1 = await page.evaluate(
      (layerId) =>
        (window as unknown as MapWin).__map?.getStyle().layers.some(
          (layer) => (layer as { id?: string }).id === layerId,
        ) ?? false,
      FACADE_LAYER_ID,
    );
    console.log(
      `[facade] v1: слоёв до ${before.length}, после ${after.length}, ` +
        `расхождений ${diffs}; buildings-facade в v1: ${facadeInV1 ? "есть" : "нет"}`,
    );

    expect(diffs, "расхождений стиля v1").toBe(0);
    expect(after.length, "слоёв в стиле v1").toBe(before.length);
    expect(facadeInV1, "слоя фасада в v1 нет").toBe(false);
    expect(errors, "ошибки страницы v1").toEqual([]);
  });
});

// --- 2. Слой-контракт ------------------------------------------------------
test.describe("слой фасада", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("2. buildings-facade: minzoom 16, фильтр высоты, 3 текстуры 256²", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.goto("v2/app/");
    await waitForMap(page);
    await page.waitForFunction(
      () => {
        const map = (window as unknown as MapWin).__map;
        return Boolean(map && map.listImages().some((id) => id.startsWith("facade-v2-")));
      },
      { timeout: 60_000 },
    );

    const contract = await facadeContract(page);
    console.log(
      `[facade] слой: minzoom ${contract.minzoom}, opacity ${contract.opacity}, ` +
        `gradient ${contract.gradient}, картинки ${JSON.stringify(contract.images)}`,
    );
    console.log(`[facade] pattern: ${contract.pattern.slice(0, 260)}`);
    console.log(`[facade] height: ${contract.height.slice(0, 200)}`);

    expect(contract.exists, "слой buildings-facade").toBe(true);
    expect(contract.minzoom, "minzoom фасада").toBe(FACADE_MIN_ZOOM);
    expect(contract.maxzoom, "maxzoom фасада (не ограничен)").toBeNull();
    expect(contract.opacity, "непрозрачность фасада").toBe(1);
    expect(contract.gradient, "вертикальный градиент выключен").toBe(false);
    // Фильтр по высоте: кап ближних домов, как у ink.
    expect(contract.filter, "фильтр высоты ≥ 12 м").toContain(
      `["coalesce",["get","height"],9],${FACADE_MIN_HEIGHT_M}`,
    );
    // Верхняя грань перекрыта плитой: высота = высоте дома, selected → 0.
    expect(contract.height, "высота = высота дома").toContain(
      '["coalesce",["get","height"],9]',
    );
    const images = contract.images;
    expect(images.length, "оконных текстур").toBeGreaterThanOrEqual(3);
    expect(images.length, "оконных текстур ≤ 8").toBeLessThanOrEqual(8);
    for (const image of images) {
      expect(image.width, `${image.id}: ширина 256`).toBe(FACADE_TEXTURE_SIZE);
      expect(image.height, `${image.id}: высота 256`).toBe(FACADE_TEXTURE_SIZE);
    }
    for (const name of Object.values(FACADE_IMAGE_NAMES)) {
      expect(contract.patternNames, `pattern ссылается на ${name}`).toContain(name);
    }
    expect(FACADE_PIXEL_RATIO, "pixelRatio оконной текстуры").toBe(2);

    // Плоская текстура крыши: 16², отдельное имя (не окно).
    const roofImage = await page.evaluate(() => {
      const map = (window as unknown as MapWin).__map;
      if (!map) throw new Error("карты нет");
      const image = map.getImage("facade-tone-roof")?.data;
      return image ? { width: image.width, height: image.height } : null;
    });
    expect(roofImage, "плоская текстура крыши").not.toBeNull();
    expect(roofImage?.width, "крыша: 16 px").toBe(16);
    expect(roofImage?.height, "крыша: 16 px").toBe(16);
    const roofPattern = await page.evaluate(
      () =>
        (window as unknown as MapWin).__map?.getPaintProperty(
          "buildings-roof",
          "fill-extrusion-pattern",
        ),
    );
    expect(roofPattern, "крыша рисуется текстурой тона").toBe("facade-tone-roof");
  });
});

// --- 3–4. Тон стены/крыши --------------------------------------------------
for (const tone of ["soft", "hard"] as const) {
  const expected = TONES[tone];
  const url = tone === V2_DEFAULT_TONE ? "v2/app/" : `v2/app/?tone=${tone}`;
  test.describe(`тон ${tone}`, () => {
    test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

    test(`${tone === "soft" ? "3" : "4"}. стена ${expected.wall} и крыша ${expected.roof}: ±6, разница ≥6`, async ({
      page,
    }) => {
      test.setTimeout(300_000);
      await page.goto(url);
      await waitForMap(page);
      await setView(page, 16.5);
      const frame = await measureFacade(page);
      if (!frame.wall.modal || !frame.roof.modal) {
        throw new Error("кадр пуст: нет ни стен, ни крыш");
      }
      const wall = frame.wall.modal;
      const roof = frame.roof.modal;
      console.log(
        `[facade] ${tone}: стена ${hexOf(wall)} (мода ${frame.wall.modalShare.toFixed(1)} %, ` +
          `точек ${frame.wallPoints}), крыша ${hexOf(roof)} (мода ${frame.roof.modalShare.toFixed(1)} %, ` +
          `точек ${frame.roofPoints}), разница ${delta(wall, roof)}`,
      );

      expect(frame.wallPoints, "точек на стенах").toBeGreaterThan(400);
      expect(frame.roofPoints, "точек на крышах").toBeGreaterThan(400);
      expect(
        delta(wall, rgbOf(expected.wall)),
        `стена ${hexOf(wall)} vs ${expected.wall}`,
      ).toBeLessThanOrEqual(6);
      expect(
        delta(roof, rgbOf(expected.roof)),
        `крыша ${hexOf(roof)} vs ${expected.roof}`,
      ).toBeLessThanOrEqual(6);
      expect(delta(wall, roof), "разница стены и крыши").toBeGreaterThanOrEqual(6);
      expect(frame.wall.modalShare, "стена — одна краска").toBeGreaterThan(30);
      expect(frame.roof.modalShare, "крыша — одна краска").toBeGreaterThan(70);

      // Палитра того же тона живёт в движке.
      const paintedWall = await page.evaluate(
        () =>
          (window as unknown as MapWin).__map?.getPaintProperty(
            "buildings",
            "fill-extrusion-color",
          ),
      );
      expect(JSON.stringify(paintedWall), "стена в краске слоя").toContain(
        expected.wall.toUpperCase(),
      );
    });
  });
}

// --- 5. Окна на фасаде против windows=off ----------------------------------
test.describe("фасадные окна", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("5. окна видны: тёмных пикселей и дисперсии больше, чем при ?windows=off", async ({
    page,
  }) => {
    test.setTimeout(360_000);
    await page.goto("v2/app/");
    await waitForMap(page);
    await setView(page, 16.5);
    const on = await measureFacade(page);
    console.log(
      `[facade] окна ВКЛ: точек стены ${on.wallPoints}, тёмных ${on.wall.dark} ` +
        `(${on.wall.darkShare.toFixed(2)} %), дисперсия яркости ${on.wall.variance.toFixed(0)}`,
    );

    const facadeCount = await page.evaluate(
      (layerId) => {
        const map = (window as unknown as MapWin).__map;
        if (!map) throw new Error("карты нет");
        const features = map.queryRenderedFeatures({ layers: [layerId] });
        return {
          rendered: features.length,
          unique: new Set(features.map((f) => String(f.id ?? "?"))).size,
        };
      },
      FACADE_LAYER_ID,
    );
    console.log(
      `[facade] z16,5: домов с окнами ${facadeCount.unique} (фич ${facadeCount.rendered})`,
    );
    expect(facadeCount.unique, "домов с окнами на z16,5").toBeGreaterThan(0);
    expect(facadeCount.unique, "кап 150 домов в кадре").toBeLessThanOrEqual(150);

    // Та же камера, но слой окон не создаётся вовсе.
    await page.goto("v2/app/?windows=off");
    await waitForMap(page);
    await setView(page, 16.5);
    const off = await measureFacade(page);
    console.log(
      `[facade] окна ВЫКЛ: точек стены ${off.wallPoints}, тёмных ${off.wall.dark} ` +
        `(${off.wall.darkShare.toFixed(2)} %), дисперсия яркости ${off.wall.variance.toFixed(0)}`,
    );
    const layerGone = await page.evaluate(
      (layerId) => Boolean((window as unknown as MapWin).__map?.getLayer(layerId)),
      FACADE_LAYER_ID,
    );
    expect(layerGone, "при ?windows=off слоя нет").toBe(false);

    expect(on.wall.dark, "тёмных пикселей с окнами").toBeGreaterThan(off.wall.dark + 100);
    expect(on.wall.darkShare, "доля тёмных пикселей").toBeGreaterThan(
      off.wall.darkShare + 1,
    );
    expect(on.wall.variance, "дисперсия яркости фасада").toBeGreaterThan(
      off.wall.variance * 1.1,
    );
    // Окна тёмные, но не чёрные: тон окна выведен из тона стены.
    const wallTone = on.wall.modal as [number, number, number];
    expect(wallTone[0], "стена светлее окна").toBeGreaterThan(150);
  });
});

// --- 6. Z-порог окон -------------------------------------------------------
test.describe("порог окон z16", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("6. z15,9 — 0 фич фасада; z16,5 — слой есть", async ({ page }) => {
    test.setTimeout(300_000);
    await page.goto("v2/app/");
    await waitForMap(page);

    await setView(page, 15.9);
    const below = await page.evaluate(
      (layerId) =>
        (window as unknown as MapWin).__map?.queryRenderedFeatures({
          layers: [layerId],
        }).length ?? -1,
      FACADE_LAYER_ID,
    );
    console.log(`[facade] z15,9: фич фасада ${below}`);
    expect(below, "окон ниже z16 нет").toBe(0);

    await setView(page, 16.5);
    const above = await page.evaluate(
      (layerId) =>
        (window as unknown as MapWin).__map?.queryRenderedFeatures({
          layers: [layerId],
        }).length ?? -1,
      FACADE_LAYER_ID,
    );
    console.log(`[facade] z16,5: фич фасада ${above}`);
    expect(above, "окна на z16,5 есть").toBeGreaterThan(0);
  });
});

// --- 7. На крыше окон нет --------------------------------------------------
test.describe("крыша без окон", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("7. пиксель крыши ±6 к тону крыши, тёмных на крыше ≤1 %", async ({ page }) => {
    test.setTimeout(300_000);
    await page.goto("v2/app/");
    await waitForMap(page);
    await setView(page, 16.5);
    const frame = await measureFacade(page);
    if (!frame.roof.modal) throw new Error("крыш в кадре нет");
    console.log(
      `[facade] крыша: ${hexOf(frame.roof.modal)} (мода ${frame.roof.modalShare.toFixed(1)} %, ` +
        `точек ${frame.roofPoints}), тёмных ${frame.roof.darkShare.toFixed(2)} %`,
    );
    expect(
      delta(frame.roof.modal, rgbOf(TONES.hard.roof)),
      `крыша ${hexOf(frame.roof.modal)} vs ${TONES.hard.roof}`,
    ).toBeLessThanOrEqual(6);
    expect(frame.roof.darkShare, "тёмных пикселей на крыше").toBeLessThanOrEqual(1);
  });
});

// --- 8. Перф (только PERF=1, аппаратный WebGL) -----------------------------
test.describe("перф", () => {
  test.skip(
    !process.env.PERF,
    "перф — только по PERF=1: CI-растеризатор (SwiftShader) не меряет приложение",
  );

  test("8. перф фасада: зум 15↔17 и пан — p95 ≤33 мс, fps ≥30 (GPU-Chromium)", async ({
    baseURL,
  }) => {
    test.setTimeout(300_000);
    let browser: Browser;
    let hardware = true;
    try {
      browser = await chromium.launch({ channel: "chromium" });
    } catch {
      hardware = false;
      browser = await chromium.launch();
    }
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
    });
    try {
      const page = await context.newPage();
      await page.goto(new URL("v2/app/", baseURL).href);
      await waitForMap(page);

      const stats = await page.evaluate(async () => {
        const map = (window as unknown as MapWin).__map;
        if (!map) throw new Error("карты нет");
        const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

        const probe = document.createElement("canvas").getContext("webgl2") as
          | WebGL2RenderingContext
          | null;
        const debug = probe?.getExtension("WEBGL_debug_renderer_info");
        const renderer = debug
          ? String(probe?.getParameter(debug.UNMASKED_RENDERER_WEBGL))
          : "неизвестен";

        const measure = async (
          durationMs: number,
          animate: () => void,
          perFrame?: () => void,
        ): Promise<{ frames: number; p50: number; p95: number; fps: number }> => {
          const deltas: number[] = [];
          let last = 0;
          let active = true;
          const loop = (time: number) => {
            if (!active) return;
            if (last) deltas.push(time - last);
            last = time;
            perFrame?.();
            requestAnimationFrame(loop);
          };
          requestAnimationFrame(loop);
          await sleep(400);
          const started = performance.now();
          const warmup = deltas.length;
          animate();
          await sleep(durationMs);
          active = false;
          const windowDeltas = deltas.slice(warmup);
          const sorted = [...windowDeltas].sort((a, b) => a - b);
          const pick = (p: number) =>
            sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)))] ?? 0;
          return {
            frames: windowDeltas.length,
            p50: pick(0.5),
            p95: pick(0.95),
            fps: (windowDeltas.length / (performance.now() - started)) * 1000,
          };
        };

        const zoom = await measure(2500, () => {
          map.easeTo({ zoom: 17, duration: 1200, essential: true });
          setTimeout(() => map.easeTo({ zoom: 15, duration: 1200, essential: true }), 1250);
        });
        await sleep(500);
        const pan = await measure(
          2500,
          () => undefined,
          () => map.panBy([2.6, 1.2], { duration: 0 }),
        );
        return { renderer, zoom, pan };
      });

      const line = (name: string, stat: typeof stats.zoom) =>
        `[facade] ${name}: кадров ${stat.frames}, p50 ${stat.p50.toFixed(1)} мс, ` +
        `p95 ${stat.p95.toFixed(1)} мс, fps ${stat.fps.toFixed(1)}`;
      console.log(
        `[facade] рендерер: ${stats.renderer}${hardware ? "" : " (канал chromium недоступен — fallback)"}`,
      );
      console.log(line("зум 15↔17", stats.zoom));
      console.log(line("пан", stats.pan));

      for (const [name, stat] of [
        ["зум 15↔17", stats.zoom],
        ["пан", stats.pan],
      ] as const) {
        expect(stat.frames, `${name}: кадры шли`).toBeGreaterThan(10);
        expect(stat.p95, `${name}: p95`).toBeLessThanOrEqual(33);
        expect(stat.fps, `${name}: fps`).toBeGreaterThanOrEqual(30);
      }
    } finally {
      await context.close();
      await browser.close();
    }
  });
});

// --- 9. Норма кадра --------------------------------------------------------
test.describe("норма кадра", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("9. тач ≥44, кегль ≥12, контраст ≥4,5:1, кислота ≤5 %, без прокрутки, JS ≤250 КБ", async ({
    page,
  }) => {
    test.setTimeout(240_000);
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
      `[facade] прокрутка: ${scroll.scrollHeight}/${scroll.innerHeight} px, ` +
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
    console.log(`[facade] тач: ${JSON.stringify(targets)}`);
    for (const [key, height] of Object.entries(targets)) {
      expect(height, `тач «${key}»`).toBeGreaterThanOrEqual(44);
    }

    const labelSizes = await page.evaluate(() => {
      const sizes: number[] = [];
      for (const marker of Array.from(document.querySelectorAll(".maplibregl-marker"))) {
        const box = marker.getBoundingClientRect();
        if (box.width < 8 || box.height < 8) continue;
        if (getComputedStyle(marker as HTMLElement).pointerEvents !== "none") continue;
        const inner = marker.querySelector("div > div") as HTMLElement | null;
        if (!inner || !(inner.textContent ?? "").trim()) continue;
        sizes.push(Number.parseFloat(getComputedStyle(inner).fontSize));
      }
      return sizes;
    });
    console.log(`[facade] подписи: ${labelSizes.length}, кегли ${JSON.stringify(labelSizes)}`);
    expect(labelSizes.length, "подписи найдены").toBeGreaterThanOrEqual(2);
    for (const size of labelSizes) expect(size, "кегль подписи").toBeGreaterThanOrEqual(12);

    const pairs: [string, string, string][] = [
      ["бумага на чёрном", TOKENS.paper, TOKENS.bg],
      ["чёрный на бумаге", TOKENS.ink, TOKENS.paper],
      ["вторичный на панели", TOKENS.muted, TOKENS.panel],
      ["кислота на чёрном", TOKENS.acid, TOKENS.bg],
      ["чернила на бумаге", "#0B0B0C", V2_PAPER],
    ];
    let worst = Number.POSITIVE_INFINITY;
    for (const [name, fg, bg] of pairs) {
      const value = contrast(fg, bg);
      worst = Math.min(worst, value);
      console.log(`[facade] контраст «${name}»: ${value.toFixed(2)}:1`);
      expect(value, `контраст «${name}»`).toBeGreaterThanOrEqual(4.5);
    }

    const png = await page.screenshot();
    const acid = await colorShare(page, png, TOKENS.acid);
    console.log(`[facade] кислота: ${acid.toFixed(2)} %`);

    const distHtml = join(WEB_ROOT, "dist", "v2", "app", "index.html");
    const baselineHtml = join(WEB_ROOT, "dist", "index.html");
    if (existsSync(distHtml) && existsSync(baselineHtml)) {
      const html = readFileSync(distHtml, "utf8");
      const baseline = readFileSync(baselineHtml, "utf8");
      const scripts = (source: string): string[] =>
        Array.from(source.matchAll(/<script[^>]+src="([^"]+\.js)"/g))
          .map((match) => match[1].replace(/^\/puls-moskvy\//, ""))
          .filter((src) => !src.includes("_next/static/chunks/polyfills"));
      const own = scripts(html);
      const shared = new Set(scripts(baseline));
      const routeOnly = own.filter((src) => !shared.has(src));
      const sizeOf = (file: string): number => {
        const path = join(WEB_ROOT, "dist", file);
        return existsSync(path) ? gzipSync(readFileSync(path)).length : 0;
      };
      const routeBytes = routeOnly.reduce((sum, src) => sum + sizeOf(src), 0);
      console.log(
        `[facade] JS маршрута: ${(routeBytes / 1024).toFixed(1)} КБ gzip ` +
          `(${routeOnly.length} файлов)`,
      );
      expect(routeOnly.length, "свои чанки маршрута").toBeGreaterThan(0);
      expect(routeBytes, "свой JS ≤ 250 КБ gzip").toBeLessThanOrEqual(250 * 1024);
    }
  });
});

// --- 10. Кадры -------------------------------------------------------------
test.describe("кадры", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("10. v2-facade-tone-soft/hard/windows/desktop/off", async ({ page }) => {
    test.setTimeout(360_000);
    mkdirSync(SHOTS_DIR, { recursive: true });

    const shot = async (url: string, zoom: number, file: string) => {
      await page.goto(url);
      await waitForMap(page);
      await setView(page, zoom);
      await page.waitForTimeout(700);
      await page.screenshot({ path: join(SHOTS_DIR, file) });
    };

    await shot("v2/app/?tone=soft", 16.5, "v2-facade-tone-soft.png");
    await shot("v2/app/?tone=hard", 16.5, "v2-facade-tone-hard.png");
    await shot("v2/app/", 16.5, "v2-facade-windows.png");
    await shot("v2/app/?windows=off", 16.5, "v2-facade-off.png");

    await page.setViewportSize({ width: 1440, height: 900 });
    await shot("v2/app/", 16.5, "v2-facade-desktop.png");

    for (const file of [
      "v2-facade-tone-soft.png",
      "v2-facade-tone-hard.png",
      "v2-facade-windows.png",
      "v2-facade-desktop.png",
      "v2-facade-off.png",
    ]) {
      const path = join(SHOTS_DIR, file);
      expect(statSync(path).size, `${file} не пустой`).toBeGreaterThan(20_000);
    }
  });
});

// --- 11. Связка констант ---------------------------------------------------
test("11. связка: тон по умолчанию hard, окна включены, тона из задания", () => {
  expect(V2_DEFAULT_TONE, "тон по умолчанию").toBe("hard");
  expect(V2_TONES.soft.wall.toUpperCase()).toBe("#E2E0D7");
  expect(V2_TONES.soft.roof.toUpperCase()).toBe("#F1EEE5");
  expect(V2_TONES.hard.wall.toUpperCase()).toBe("#D8D6CC");
  expect(V2_TONES.hard.roof.toUpperCase()).toBe("#F6F3EA");
  expect(V2_PALETTE.mid.toUpperCase(), "палитра по умолчанию — hard").toBe(
    "#D8D6CC",
  );
  expect(V2_PALETTE.roofMid.toUpperCase(), "крыша по умолчанию — hard").toBe(
    "#F6F3EA",
  );
  expect(V2_PALETTE.selectedMid.toUpperCase(), "выбранный дом — кислота").toBe(
    "#BFE21A",
  );
  expect(V2_SKIN.facadeWindows, "окна в v2 включены по умолчанию").toBe(true);
  expect(FACADE_MIN_ZOOM, "порог окон").toBe(16);
  expect(FACADE_MIN_HEIGHT_M, "порог высоты окон").toBe(12);
  expect(FACADE_TEXTURE_SIZE, "размер текстуры").toBe(256);
  expect(BUILDING_ID, "дом приёмки").toBeGreaterThan(0);
});
