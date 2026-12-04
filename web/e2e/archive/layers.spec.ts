// АРХИВ: тесты страницы v1 на корне. Корень отдаёт v2 (03.12.2026). Не запускается, см. docs/DECISIONS.md.
import { test, expect } from "@playwright/test";
import { mockFreshMeta } from "../live-meta";

// Слои: чип «Маршруты» — обычный чекбокс в label. Клик по видимому тексту
// переключает checked и обратно; остальные шесть чипов остаются на месте.
test("Слои: чип «Маршруты» переключает checked и обратно", async ({ page }) => {
  // S9: устаревшие факты скрывают чип работ — и тогда чекбоксов не 9.
  await mockFreshMeta(page);
  await page.goto("./");

  const routes = page.getByRole("checkbox", { name: "Маршруты" });
  await expect(routes).not.toBeChecked();

  await page.getByText("Маршруты", { exact: true }).click();
  await expect(routes).toBeChecked();

  await page.getByText("Маршруты", { exact: true }).click();
  await expect(routes).not.toBeChecked();

  await expect(page.getByRole("checkbox")).toHaveCount(9);
});
