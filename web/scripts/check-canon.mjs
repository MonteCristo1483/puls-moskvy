// Зеркало канона не должно разъезжаться молча. В шапке
// docs/design/CANON.md записан SHA-256 тела (текст после закрывающего
// `-->`, ведущие переводы строк отброшены), посчитанный по UTF-8 байтам
// как есть — так же, как при снятии зеркала.
// Гейт: сверить хеш тела с шапкой; если рядом лежит оригинал — сверить и с ним.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const mirrorPath = join(repoRoot, "docs", "design", "CANON.md");
// Оригинал есть только на машине владельца; на CI его нет — проверка молча пропускается.
const originalPath = "C:\\Users\\starg\\design-kit\\work\\pulse\\CANON.md";

// Хеш снят с LF-версии файла (так он лежит в git). На Windows с
// core.autocrlf=true рабочий файл получает CRLF — поэтому перед хешем
// переводы строк приводим к LF, иначе гейт ложно падал бы после клона.
const toLF = (text) => text.replace(/\r\n/g, "\n");
const sha256 = (text) => createHash("sha256").update(toLF(text), "utf8").digest("hex");

function fail(message) {
  console.error(message);
  process.exit(1);
}

function short(hash) {
  return `${hash.slice(0, 12)}…`;
}

const mirror = readFileSync(mirrorPath, "utf8");
const headerMatch = /^<!--([\s\S]*?)-->/.exec(mirror);
if (!headerMatch) {
  fail(
    [
      "canon:check: в docs/design/CANON.md нет шапки-комментария <!-- ... -->.",
      "Шапка обязательна: в ней версия, источник и SHA-256 тела.",
      "Верните шапку или восстановите зеркало из оригинала.",
    ].join("\n"),
  );
}

const header = headerMatch[1];
const hashMatch = /SHA-256:\s*([0-9a-fA-F]+)/.exec(header);
if (!hashMatch) {
  fail(
    [
      "canon:check: в шапке docs/design/CANON.md нет поля «SHA-256: …».",
      "Добавьте полный SHA-256 тела (текст после `-->`) в шапку.",
    ].join("\n"),
  );
}

const declared = hashMatch[1].toLowerCase();
const isFull = /^[0-9a-f]{64}$/.test(declared);
const body = mirror.slice(headerMatch[0].length).replace(/^[\r\n]+/, "");
const actual = sha256(body);

const problems = [];
if (isFull) {
  if (actual !== declared) {
    problems.push(`ожидалось ${declared}, получено ${actual}`);
  }
} else if (!actual.startsWith(declared)) {
  problems.push(
    `ожидался префикс ${declared}, получено ${actual} (сравнение по префиксу — слабее полного хеша)`,
  );
}

if (existsSync(originalPath)) {
  const original = readFileSync(originalPath, "utf8");
  const originalHash = sha256(original);
  if (originalHash !== actual) {
    problems.push(
      `тело не совпадает с оригиналом ${originalPath}: у оригинала ${originalHash}, у зеркала ${actual}`,
    );
  }
}

if (problems.length > 0) {
  fail(
    [
      "canon:check: зеркало канона разъехалось с шапкой.",
      `Файл: ${mirrorPath}`,
      ...problems.map((line) => `  ${line}`),
      "Что делать: обновите зеркало из оригинала (C:\\Users\\starg\\design-kit\\work\\pulse\\CANON.md)",
      "тем же PR и обновите SHA-256 в шапке. Не правьте хеш под устаревшее тело.",
    ].join("\n"),
  );
}

const version = /Версия:\s*([^\s|]+)/.exec(header);
console.log(
  `canon ok: docs/design/CANON.md, версия ${version ? version[1] : "?"}, ` +
    `sha256 ${short(actual)} (${isFull ? "полный" : "префикс"})`,
);
