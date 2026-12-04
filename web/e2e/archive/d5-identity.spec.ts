// АРХИВ: тесты страницы v1 на корне. Корень отдаёт v2 (03.12.2026). Не запускается, см. docs/DECISIONS.md.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test, expect } from "@playwright/test";

// D5: айдентика «Пульса Москвы» — знак «Пульс» (вариант A: линия ЭКГ в
// скруглённом квадрате), PWA-манифест и заставка. Проверяем числа, а не
// «на глаз»: сигнатуры и размеры растров читаем из самих файлов (PNG — IHDR,
// JPEG — SOF), наличие знака — из DOM заставки, отсутствие наследия — grep-ом
// по исходникам.
//
// Старый зелёный замороженного проекта-предка — `#6a9d76` = rgb(106, 157, 118).
// Его не должно остаться ни в `web/app/**`, ни в `web/public/**`.

const WEB_ROOT = process.cwd();
const PUBLIC = join(WEB_ROOT, "public");
const APP = join(WEB_ROOT, "app");
const DESIGN = join(WEB_ROOT, "..", "design");

const OLD_GREEN = "6a9d76";
const OLD_GREEN_RGB = "rgb(106, 157, 118)";
const BRAND = "#1fbd68";
const SPLASH_LIGHT = "rgb(223, 232, 241)"; // #dfe8f1 — пастельная подложка диорамы
const MAX_SVG_BYTES = 4096;
const MAX_OG_BYTES = 300 * 1024;

/** PNG: сигнатура 89 50 4E 47; ширина и высота — big-endian в IHDR (16–23). */
function pngInfo(buffer: Buffer): { signature: boolean; width: number; height: number } {
  return {
    signature: buffer.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  };
}

/**
 * JPEG: сигнатура FF D8 FF, размеры — из первого SOF-маркера (C0–CF, кроме
 * C4/C8/CC: это не кадр, а таблицы и служебные сегменты).
 */
function jpegInfo(buffer: Buffer): {
  signature: boolean;
  width: number;
  height: number;
  sof: string;
} {
  const signature =
    buffer.length > 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff;
  let offset = 2;
  while (offset + 8 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buffer[offset + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const length = buffer.readUInt16BE(offset + 2);
    const isSof =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc;
    if (isSof) {
      return {
        signature,
        height: buffer.readUInt16BE(offset + 5),
        width: buffer.readUInt16BE(offset + 7),
        sof: `0x${marker.toString(16).toUpperCase()}`,
      };
    }
    offset += 2 + length;
  }
  throw new Error("og.jpg: SOF-маркер кадра не найден — файл не JPEG");
}

/** Текстовые исходники под `app/` и `public/` (данные .gz и бинарь не читаем). */
const TEXT_EXT = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".css",
  ".json",
  ".svg",
  ".html",
  ".md",
  ".webmanifest",
  ".map",
]);

function textFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      textFiles(full, out);
      continue;
    }
    const dot = entry.name.lastIndexOf(".");
    const ext = dot === -1 ? "" : entry.name.slice(dot).toLowerCase();
    if (TEXT_EXT.has(ext)) out.push(full);
  }
  return out;
}

type SplashSnapshot = {
  exists: boolean;
  theme: string;
  backgroundColor: string;
  svgCount: number;
  pathLength: number;
  width: number;
  height: number;
};

// Заставка отдаётся в SSR-разметке, а `data-theme` ставится скриптом темы
// через 20–250 мс после первого кадра. Снимок делаем MutationObserver'ом не в
// первый кадр, а в первый момент, когда тема уже применена и `.bg-splash` ещё
// в DOM: иначе измерили бы дефолтную светлую тему вместо темы пользователя.
const OBSERVE_SPLASH = `(() => {
  const capture = () => {
    if (window.__d5Splash) return;
    const splash = document.querySelector(".bg-splash");
    const theme = document.documentElement.dataset.theme;
    if (!splash || !theme) return;
    const style = getComputedStyle(splash);
    const box = splash.getBoundingClientRect();
    const paths = Array.from(splash.querySelectorAll("svg path"));
    window.__d5Splash = {
      exists: true,
      theme,
      backgroundColor: style.backgroundColor,
      svgCount: splash.querySelectorAll("svg").length,
      pathLength: paths.reduce(
        (max, path) => Math.max(max, (path.getAttribute("d") || "").length),
        0,
      ),
      width: Math.round(box.width),
      height: Math.round(box.height),
    };
  };
  new MutationObserver(capture).observe(document, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  capture();
})();`;

async function splashSnapshot(
  page: import("@playwright/test").Page,
  query: string,
): Promise<SplashSnapshot> {
  await page.addInitScript(OBSERVE_SPLASH);
  await page.goto(`./${query}`, { waitUntil: "commit" });
  await page.waitForFunction(
    () => Boolean((window as unknown as { __d5Splash?: SplashSnapshot }).__d5Splash),
    undefined,
    { timeout: 60_000, polling: 50 },
  );
  const snapshot = await page.evaluate(
    () => (window as unknown as { __d5Splash?: SplashSnapshot }).__d5Splash,
  );
  expect(snapshot, "заставка .bg-splash так и не появилась").toBeTruthy();
  return snapshot as SplashSnapshot;
}

test("D5: icon.svg — знак «Пульс», ≤ 4 КБ, viewBox 512 и цвет бренда", () => {
  const path = join(PUBLIC, "icon.svg");
  expect(existsSync(path), "нет public/icon.svg").toBe(true);
  const bytes = statSync(path).size;
  const svg = readFileSync(path, "utf8");

  expect(bytes, `icon.svg весит ${bytes} Б`).toBeLessThanOrEqual(MAX_SVG_BYTES);
  expect(svg).toContain('viewBox="0 0 512 512"');
  expect(svg).toContain(BRAND);
  // Линия ЭКГ, а не прежнее кольцо.
  expect(svg).toContain("M96 268h72l34-96 46 208 40-152 30 40h98");
  expect(svg).not.toContain(OLD_GREEN);
  console.log(`D5 icon.svg: ${bytes} Б, знак «Пульс», ${BRAND}`);
});

test("D5: растровые иконки — PNG-сигнатура и точные размеры 192/512/180", () => {
  const expected = [
    ["icon-192.png", 192],
    ["icon-512.png", 512],
    ["apple-touch-icon.png", 180],
  ] as const;

  const facts: string[] = [];
  for (const [name, size] of expected) {
    const path = join(PUBLIC, name);
    expect(existsSync(path), `нет public/${name}`).toBe(true);
    const buffer = readFileSync(path);
    const info = pngInfo(buffer);
    expect(info.signature, `${name}: сигнатура PNG 89 50 4E 47`).toBe(true);
    expect(info.width, `${name}: ширина`).toBe(size);
    expect(info.height, `${name}: высота`).toBe(size);
    facts.push(`${name} ${info.width}×${info.height} ${(buffer.length / 1024).toFixed(1)} КБ`);
  }
  console.log(`D5 иконки: ${facts.join("; ")}`);
});

test("D5: og.jpg — настоящий JPEG 1200×630 и ≤ 300 КБ", () => {
  const path = join(PUBLIC, "og.jpg");
  expect(existsSync(path), "нет public/og.jpg").toBe(true);
  const buffer = readFileSync(path);
  const info = jpegInfo(buffer);

  expect(info.signature, "og.jpg: сигнатура FF D8 FF").toBe(true);
  expect(info.width, "og.jpg: ширина").toBe(1200);
  expect(info.height, "og.jpg: высота").toBe(630);
  expect(buffer.length, `og.jpg весит ${(buffer.length / 1024).toFixed(1)} КБ`).toBeLessThanOrEqual(
    MAX_OG_BYTES,
  );
  console.log(
    `D5 og.jpg: ${info.width}×${info.height}, SOF ${info.sof}, ${(buffer.length / 1024).toFixed(1)} КБ`,
  );
});

test("D5: манифест — theme_color #1fbd68 и maskable-иконки 192/512", () => {
  const manifest = JSON.parse(readFileSync(join(PUBLIC, "manifest.json"), "utf8"));
  expect(manifest.theme_color).toBe(BRAND);
  // Остальное не сломано.
  expect(manifest.name).toBe("Пульс Москвы");
  expect(manifest.short_name).toBe("Пульс");
  expect(manifest.start_url).toContain("/puls-moskvy/");
  expect(manifest.display).toBe("standalone");
  expect(manifest.background_color).toBeTruthy();

  const icons = Array.isArray(manifest.icons) ? manifest.icons : [];
  for (const size of ["192x192", "512x512"]) {
    const icon = icons.find(
      (item: { sizes?: string; purpose?: string }) =>
        item.sizes === size && (item.purpose ?? "").includes("maskable"),
    );
    expect(icon, `иконка ${size} с purpose maskable`).toBeTruthy();
    expect(icon.type, `тип иконки ${size}`).toBe("image/png");
    expect(icon.src).toContain(size === "192x192" ? "icon-192.png" : "icon-512.png");
  }
  const svgIcon = icons.find((item: { sizes?: string }) => item.sizes === "any");
  expect(svgIcon, "иконка sizes: any (SVG)").toBeTruthy();
  expect(svgIcon.src).toContain("icon.svg");
  expect(svgIcon.type).toBe("image/svg+xml");

  console.log(
    `D5 манифест: theme_color ${manifest.theme_color}, иконок ${icons.length}, maskable 192/512`,
  );
});

test("D5: старого зелёного нет в app/ и public/; в design/ нет .png с JPEG", () => {
  const offenders: string[] = [];
  for (const file of [...textFiles(APP), ...textFiles(PUBLIC)]) {
    if (readFileSync(file, "utf8").toLowerCase().includes(OLD_GREEN)) {
      offenders.push(relative(WEB_ROOT, file));
    }
  }
  expect(offenders, `«${OLD_GREEN}» остался в: ${offenders.join(", ")}`).toEqual([]);

  if (existsSync(DESIGN)) {
    const mislabeled = readdirSync(DESIGN, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".png"))
      .filter((entry) => {
        const head = readFileSync(join(DESIGN, entry.name)).subarray(0, 3);
        return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
      })
      .map((entry) => entry.name);
    expect(mislabeled, `.png с JPEG-сигнатурой: ${mislabeled.join(", ")}`).toEqual([]);
  }
  console.log(`D5 наследие: «${OLD_GREEN}» — 0 вхождений, .png с JPEG — 0 файлов`);
});

test("D5: страница отдаёт icon.svg, manifest.json — 200 JSON, заставка светлая", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const snapshot = await splashSnapshot(page, "?theme=light");

  // Ссылки в HTML.
  const iconLink = page.locator('link[rel="icon"]').first();
  await expect(iconLink).toHaveAttribute("href", /icon\.svg/);
  const manifestLink = page.locator('link[rel="manifest"]').first();
  await expect(manifestLink).toHaveAttribute("href", /manifest\.json/);

  // Манифест по сети: 200 и валидный JSON.
  const response = await page.request.get(
    new URL("manifest.json", page.url()).toString(),
  );
  expect(response.status(), "GET /puls-moskvy/manifest.json").toBe(200);
  const manifest = await response.json();
  expect(manifest.theme_color).toBe(BRAND);

  // Заставка: элемент есть, фон — не старый зелёный, внутри — знак.
  expect(snapshot.exists).toBe(true);
  expect(snapshot.theme).toBe("light");
  expect(snapshot.backgroundColor).not.toBe(OLD_GREEN_RGB);
  expect(snapshot.backgroundColor, "светлая тема: #dfe8f1").toBe(SPLASH_LIGHT);
  expect(snapshot.svgCount, "svg внутри заставки").toBeGreaterThan(0);
  expect(snapshot.pathLength, "длина d знака").toBeGreaterThan(20);
  expect(snapshot.width).toBe(390);
  expect(snapshot.height).toBe(844);
  console.log(
    `D5 заставка: фон ${snapshot.backgroundColor}, svg ${snapshot.svgCount}, path.d ${snapshot.pathLength} символов, ${snapshot.width}×${snapshot.height}`,
  );
});

test("D5: в тёмной теме фон заставки берётся из токена, а не из литерала", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const snapshot = await splashSnapshot(page, "?theme=dark");

  expect(snapshot.theme).toBe("dark");
  expect(snapshot.backgroundColor).not.toBe(OLD_GREEN_RGB);
  expect(snapshot.backgroundColor).not.toBe(SPLASH_LIGHT);
  const [r, g, b] = snapshot.backgroundColor
    .replace(/[^\d,]/g, "")
    .split(",")
    .map(Number);
  expect(r + g + b, `тёмный фон: ${snapshot.backgroundColor}`).toBeLessThan(150);
  expect(snapshot.pathLength).toBeGreaterThan(20);
  console.log(`D5 заставка (тёмная): фон ${snapshot.backgroundColor}`);
});
