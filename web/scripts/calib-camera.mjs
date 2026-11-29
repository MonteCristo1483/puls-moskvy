#!/usr/bin/env node
// ── P3.5b · калибровка ракурса: кадры FOV × pitch ───────────────────────────
//
// Снимает один и тот же кадр (z16, Сокольники, bearing -25° — как в движке)
// при нескольких парах вертикального FOV и наклона камеры. Пары задаются
// списком ниже; FOV ставится публичным `map.setVerticalFieldOfView()`, pitch —
// `jumpTo()`. Это ровно те же точки API, что использует маршрут `/v2/app` из
// `?fov=&pitch=` (см. `app/v2/app/camera-v2.ts`), поэтому кадр скрипта совпадает
// с кадром сайта.
//
// Использование (из web/):
//   node scripts/calib-camera.mjs            # все пары, оба формата
//   node scripts/calib-camera.mjs --only b   # одна пара
//
// Кадры: web/shots/p35b/<pair>-<land|port>.png (gitignored).
// Сайт берётся из dist — сначала `npm run build`.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(WEB_ROOT, "dist");
const ROOT = join(WEB_ROOT, ".shot");
const SITE = join(ROOT, "puls-moskvy");
const SHOTS = join(WEB_ROOT, "shots", "p35b");
const PORT = Number(process.env.SHOT_PORT ?? 4199);
const BASE_URL = `http://127.0.0.1:${PORT}/puls-moskvy/`;
const ROUTE = `${BASE_URL}v2/app/`;

// Кадр калибровки: тот же центр и зум у всех пар — меняется только проекция.
// Центр — плотные кварталы Сокольников (Сокольнический Вал / Малая
// Оленья), а не Сокольнический круг: на круге парк, и объём домов на кадре
// не с чем сравнивать.
const CENTER = [37.6795, 55.7893];
const ZOOM = 16;
const BEARING = -25;

/** Пары из docs/NEXT.md (шаг 2); «a» — сегодняшний кадр. */
const VIEWS = [
  { key: "a", fov: 36.87, pitch: 45, note: "штатный FOV MapLibre" },
  { key: "b", fov: 28, pitch: 50, note: "средний телескоп" },
  { key: "c", fov: 22, pitch: 50, note: "узкий" },
  { key: "d", fov: 18, pitch: 55, note: "макетный, почти изометрия" },
];

// Телефон — родной формат продукта; ландшафт — чтобы кадр можно было
// положить рядом с референсом владельца (r16, 16:9).
const FORMATS = [
  { key: "land", width: 1280, height: 720, dpr: 1 },
  { key: "port", width: 390, height: 844, dpr: 2 },
];

const onlyArg = process.argv.indexOf("--only");
const only = onlyArg > -1 ? process.argv[onlyArg + 1] : null;
const views = only ? VIEWS.filter((view) => view.key === only) : VIEWS;
if (views.length === 0) {
  console.error(`нет пары "${only}"; есть: ${VIEWS.map((v) => v.key).join(", ")}`);
  process.exit(1);
}

// Чром первого экрана убираем из раскладки, а не прячем визуально: сцена
// должна занять весь кадр, иначе по краям остаются чёрные полосы и сравнивать
// перспективу нечестно. Раскладка `.v2app` — grid с явными строками
// (8/40/1fr/64/56), поэтому у пустых строк надо ещё и обнулить шаблон.
const HIDE_CHROME = `
  .v2app-hazard, .v2app-bar, .v2app-legend, .v2app-dock, .v2app-timeline,
  .v2app-search, .maplibregl-ctrl-top-right { display: none !important; }
  .v2app { grid-template-rows: minmax(0, 1fr) !important; }
  .v2app-stage { grid-row: 1 !important; }
`;

async function waitForServer() {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(BASE_URL)).ok) return;
    } catch {
      // сервер ещё стартует
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("сервер не поднялся");
}

if (!existsSync(join(DIST, "v2", "app", "index.html"))) {
  console.error("Нет web/dist/v2/app — сначала `npm run build`.");
  process.exit(1);
}

// dist содержит 634 МБ данных: копировать его на каждый прогон нельзя.
// Служебная папка .shot получает junction на dist — URL остаётся Pages-ный.
rmSync(SITE, { recursive: true, force: true });
mkdirSync(ROOT, { recursive: true });
try {
  symlinkSync(DIST, SITE, "junction");
} catch {
  const { cpSync } = await import("node:fs");
  cpSync(DIST, SITE, { recursive: true });
}
mkdirSync(SHOTS, { recursive: true });

const server = spawn(
  process.execPath,
  [join(WEB_ROOT, "scripts", "serve-test.mjs"), ROOT, String(PORT)],
  { cwd: WEB_ROOT, stdio: ["ignore", "inherit", "inherit"] },
);

let browser;
try {
  await waitForServer();
  browser = await chromium.launch({
    args: ["--ignore-gpu-blocklist", "--enable-gpu-rasterization"],
  });

  for (const format of FORMATS) {
    const context = await browser.newContext({
      viewport: { width: format.width, height: format.height },
      deviceScaleFactor: format.dpr,
    });
    const page = await context.newPage();
    await page.goto(ROUTE, { waitUntil: "networkidle" });
    await page.waitForFunction(
      () => {
        const map = window.__map;
        return Boolean(map && map.loaded() && map.areTilesLoaded());
      },
      { timeout: 90_000 },
    );
    await page.addStyleTag({ content: HIDE_CHROME });
    // Ждём, пока канвас займёт кадр целиком (карта слушает resize контейнера).
    await page
      .waitForFunction(
        (size) => {
          const canvas = document.querySelector("canvas.maplibregl-canvas");
          return Boolean(
            canvas &&
              canvas.clientWidth >= size.width - 2 &&
              canvas.clientHeight >= size.height - 2,
          );
        },
        { width: format.width, height: format.height },
        { timeout: 15_000 },
      )
      .catch(() => console.warn(`канвас не растянулся на ${format.key} — кадр с полосами`));
    // Первый кадр без прогрева тайлов — не сохраняем: он «пустой» по краям.
    await page.waitForTimeout(2_000);

    for (const view of views) {
      await page.evaluate(
        (options) => {
          const map = window.__map;
          map.jumpTo({
            center: options.center,
            zoom: options.zoom,
            pitch: options.pitch,
            bearing: options.bearing,
          });
          map.setVerticalFieldOfView(options.fov);
        },
        { ...view, center: CENTER, zoom: ZOOM, bearing: BEARING },
      );
      await page.waitForFunction(
        () => {
          const map = window.__map;
          return Boolean(map && map.loaded() && map.areTilesLoaded() && !map.isMoving());
        },
        { timeout: 60_000 },
      );
      await page.waitForTimeout(1_200);
      // Меряем УЖЕ отрисованный кадр: `queryRenderedFeatures` отдаёт фичи
      // последнего кадра, поэтому сразу после `jumpTo` он врёт.
      const applied = await page.evaluate(() => {
        const map = window.__map;
        const rendered = map
          .queryRenderedFeatures()
          .filter((feature) => feature.layer?.id === "buildings");
        // Перспективное сжатие кадра: во сколько раз горизонтальный масштаб у
        // нижней кромки больше, чем у верхней. 1,00 — изометрия (как на
        // референсе r16), 2,5+ — «широкий угол», город уезжает в точку.
        const canvas = map.getCanvas();
        const width = canvas.clientWidth;
        const height = canvas.clientHeight;
        const scaleAt = (y) => {
          const point = map.unproject([width / 2, y]);
          const near = map.project([point.lng, point.lat]);
          const far = map.project([point.lng + 0.0004, point.lat]);
          return Math.abs(far.x - near.x);
        };
        return {
          fov: map.getVerticalFieldOfView(),
          pitch: map.getPitch(),
          zoom: map.getZoom(),
          bearing: map.getBearing(),
          buildings: rendered.length,
          convergence: scaleAt(height * 0.92) / scaleAt(height * 0.08),
        };
      });
      const file = join(SHOTS, `${view.key}-${format.key}.png`);
      await page.screenshot({ path: file });
      console.log(
        `${view.key} ${format.key}: fov=${applied.fov} pitch=${applied.pitch} ` +
          `zoom=${applied.zoom.toFixed(2)} bearing=${applied.bearing} ` +
          `сжатие=${applied.convergence.toFixed(2)} ` +
          `дома в кадре=${applied.buildings} → ${file}`,
      );
    }
    await context.close();
  }
} finally {
  await browser?.close();
  server.kill();
  rmSync(SITE, { recursive: true, force: true });
}
