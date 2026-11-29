// Печатает упавшие e2e-тесты в stdout и в аннотации GitHub Actions.
// Зачем: логи Actions закрыты без токена, а аннотации check-run читаются публично.
// Запускается только при падении шага Smoke tests.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = join(process.cwd(), "test-results");
if (!existsSync(root)) {
  console.log("::warning title=e2e::test-results отсутствует — отчёта нет");
  process.exit(0);
}

let failed = 0;
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      walk(full);
      continue;
    }
    if (name !== "error-context.md") continue;
    const text = readFileSync(full, "utf8");
    const head = text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 8)
      .join(" | ")
      .replace(/[\r\n]+/g, " ")
      .slice(0, 500);
    failed += 1;
    console.log(`FAILED [${name}] ${head}`);
    console.log(`::error title=e2e ${name}::${head}`);
  }
};
walk(root);
if (failed === 0) console.log("::warning title=e2e::тесты упали, но error-context.md нет");
console.log(`упавших тестов: ${failed}`);
