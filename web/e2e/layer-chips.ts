import { expect, type Page } from "@playwright/test";

// Чипы панели слоёв: включение «Теней и пыли» без гонки с гидратацией.
//
// Клик по чекбоксу — единственный способ включить слой: у него нет URL-флага,
// и ждать «готовности приложения» по `window.__map` нельзя (карта появляется
// позже, а тесты про плашку её не требуют). Проблема в том, что prerender-
// разметка приходит раньше, чем React навесит обработчик: клик по такому
// чекбоксу переключает только DOM-состояние, а гидрация возвращает его назад —
// событие теряется. Это и давало флейк ~7,5 % на `--repeat-each=5`
// (`data-shadows-count=-1`, плашки `[data-shadows-pill]` нет, чип unchecked).
//
// Поэтому здесь нажимаем и ждём НАБЛЮДАЕМЫЙ эффект — плашку слоя, а не сам
// клик: плашку рисует только React-состояние, значит её появление/исчезновение
// доказывает, что клик дошёл. Если эффекта нет — повторяем клик (он либо попал
// в ещё не гидрированный узел, либо узел уже заменён мобильной панелью).
// Проверки в спеках остаются прежними: helper только доводит переключатель до
// нужного состояния, а числа/видимость проверяет тест.
const CHIP_INPUT = '[data-layer-chip="shadows"] input';
const PILL = "[data-shadows-pill]";

/**
 * Включить (`on = true`) или выключить «Тени и пыль» и дождаться, пока панель
 * действительно окажется в этом состоянии.
 */
export async function setShadows(page: Page, on: boolean): Promise<void> {
  const chip = page.locator(CHIP_INPUT);
  const pill = page.locator(PILL);
  await expect(chip).toBeAttached();

  await expect(async () => {
    if ((await pill.count()) !== (on ? 1 : 0)) {
      // `input.click()` — а не `locator.click()`: на телефоне чип лежит в
      // свёрнутой группе (скрыт), а клик по скрытому чекбоксу из DOM работает.
      await chip.evaluate((element) => (element as HTMLInputElement).click());
    }
    await expect(pill).toHaveCount(on ? 1 : 0, { timeout: 1_000 });
    await expect(chip).toBeChecked({ checked: on, timeout: 1_000 });
  }).toPass({
    timeout: 10_000,
    intervals: [100, 200, 400],
  });
}

/** Включить «Тени и пыль» — частый случай в спеках. */
export const toggleShadows = (page: Page) => setShadows(page, true);
