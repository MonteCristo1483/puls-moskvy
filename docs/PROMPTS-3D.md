# ПРОМТЫ ДЛЯ НЕЙРОСЕТИ — «Пульс Москвы» в 3D, язык Marathon

Палитра соответствует канону v1.2 (`docs/design/CANON.md`); роли вне канона помечены.

Задача: увидеть, как может выглядеть **интерактивная модель Москвы** (не карта — объёмный макет города с погодой и данными) в языке индустриальной печатной маркировки.

Как пользоваться: берёшь **STYLE-блок** (он одинаковый) и добавляешь к нему **сцену**. Негативы — в конце, добавляй к каждому промту.
Формат: 3:2 для обзоров, 16:9 для key art, 9:16 для мобильных, 1:1 для материалов.
Текст: проси «abstract microtext» — нейросети ломают кириллицу; надписи мы наложим сами.

---

## STYLE (добавлять к каждой сцене)

> isometric architectural model of a city district, matte clay and painted-plastic materials, **flat pigment colours**, screen-print / risograph texture with a subtle halftone grain, **hard 1 px ink outlines on every edge**, no gradients, no glow, no reflections, single soft key light from above-left, soft contact shadow on a paper plane, generous margins like a product catalogue page;
> palette: источник — канон v1.2 (`docs/design/CANON.md`): charcoal `#0B0B0C`, paper `#F2F1EC`, acid lime `#C9E52E`, warning red `#E0222A`, steel blue `#1E63D6`, mid grey `#8A8D88`; продуктовые роли вне канона: bone `#F5F5F2` (роль вне канона), signal orange `#F2671B` (роль вне канона, ждёт решения владельца), pale water `#9FBCC8` (роль вне канона), pale green `#DCE3CE` (роль вне канона);
> black rectangular label plates with white condensed mono microtext (abstract, unreadable), hazard stripes at 45°, registration marks and thin technical callouts with dot ends;
> camera: high axonometric ~35–40°, no wide-angle distortion;
> render: crisp 4k product render, clean surfaces, no noise, no depth-of-field blur.

---

## 1. Обзор модели города
> whole city as one bounded architectural model on a paper base: ring roads, a river as a flat pale-teal inlay, districts as flat zones, low blocks of buildings at three heights, tiny black plates naming districts, one acid-lime marker with a callout line; the model sits inside a thin charcoal frame with hazard-striped corner tabs; catalogue-page composition, top-left key light.

## 2. Квартал крупным планом
> one residential block: courtyards, low fences, three building heights, a school with a playground, small tree canopies as flat green discs; floating black plates on thin stems with abstract mono microtext and distances; ink outlines emphasise every roof edge.

## 3. Стройка
> a construction site cut into the model: red hatch pattern on the ground, red 1 px outline around the site, two simplified cranes as flat shapes, stacked pallets, a hazard-striped barrier; neighbouring blocks in pale clay; warning-red callout plate with abstract spec rows.

## 4. Снег
> the same model covered in snow: white blanket on roofs and yards, small snow piles along kerbs, pale-blue flat shadows instead of grey, temperature plate in black with white mono digits, a few snowflakes as crisp white dots (not blurry bokeh), cold clean light.

## 5. Дождь
> model in rain: flat diagonal rain streaks as thin white lines, darker saturated ground, small puddles as flat pale-teal shapes with a single white line for the rim (no glossy reflections), black plate with precipitation value, sky not visible — the frame is the paper base.

## 6. Град
> model under hail: dense small white pellets on roofs and streets, a few larger hailstones as rounded hexagons, an orange warning plate with abstract hazard glyph, crisp hard light, everything still matte.

## 7. Туман
> model in fog: low soft veil hugging the buildings, distant blocks fading into paper-white, reduced contrast, one black plate reading as «FOG» in abstract mono, ink outlines softened but present; no volumetric light beams.

## 8. Ночь
> the same model at night: charcoal paper base, buildings in dark clay, lit windows as small flat acid-lime and warm-white rectangles, street lights as lime dots with a one-pixel glow-free halo, one signal-orange plate; hazard stripes on the frame edge catch the light.

## 9. Закат (наш D4, вечер)
> model at dusk: warm amber rim light on the west facades, long flat ink shadows stretching east, sky-less paper base turning warm bone, buildings still matte, one acid-lime marker glowing subtly through the window grid; typography plates in black.

## 10. Поток воздуха над моделью
> the model seen from above with flat teal particle ribbons flowing over it: three long S-curved bands of tiny crisp dots, bright at the core with a soft halo, dissolving at the ends, following one wind direction; ribbons pass over roofs but never hide the buildings; black plate with wind speed in mono.

## 11. Ярлыки объектов
> model with floating museum-style labels: black rectangular plates hovering above specific buildings on thin vertical stems with small dot ends, each plate carrying abstract mono microtext and a number; one plate accented with acid lime; strong sense of an annotated physical exhibit.

## 12. Триптих времени (Было / Сейчас / Будет)
> three copies of the same model side by side on one paper sheet, separated by thin charcoal rules: left in cool morning light, centre in flat midday, right in warm dusk; each copy has a black plate with abstract mono time; identical geometry, different light — like a print catalogue comparing three states.

## 13. Key art / обложка
> dramatic three-quarter close-up of a single city block rising from a paper base, low camera 25°, one hero building with a hazard-striped scaffold band, acid-lime light strip along one edge, big flat charcoal typography blocks in the foreground (abstract Cyrillic-like shapes, no real letters), orange accent plate; poster composition with wide margins.

## 14. Даташит-каталог
> exploded axonometric of one district: layers separated vertically (ground, streets, buildings, weather layer, data layer), each layer on its own thin paper plane, connected by hairline leader lines with dot ends, spec-table block in the corner with abstract rows, hazard-striped tab at the top edge.

## 15. Телефон в руке
> hand holding a phone in a neutral grey studio, the screen shows the same isometric city model with black plates and acid accents; the phone is plain matte black with a 1 px outline, no reflections, no logos; the printed model sheet lies on the table beside it.

## 16. Материалы и детали
> material sample sheet: six square swatches on paper — matte clay facade, painted asphalt, pale water inlay, flat green canopy, hazard-striped plastic, brushed dark metal — each with a hairline frame and abstract mono caption; two of the swatches show 1 px ink outline in close-up to prove the drawing style.

## 17. Погодные состояния — квартет
> four small models of the same block in a 2×2 grid on one paper sheet: clear, rain, snow, fog; each separated by hairline rules, each with its own black plate; palette stays flat and restrained, only the ground and roofs change; this is a print comparison sheet, not four different illustrations.

## 18. Данные поверх модели
> the model with flat data graphics laid onto the paper base around it: thin charcoal bar charts, a small ring diagram, tick-mark rulers along the edges, abstract numbers in mono; nothing floats in the air except one lime marker; the feeling of an engineering report page.

---

## NEGATIVES (добавлять всегда)

> no neon glow, no cyberpunk, no holograms, no sci-fi UI, no lens flare, no bloom, no chrome or glass reflections, no gradient skies, no volumetric god rays, no bokeh, no pastel palette, no cartoon or toy plastic look, no rounded soft shadows, no photorealistic foliage, no legible words or logos, no watermark, no user interface of existing apps, no 3D text extrusion of real letters.

---

## Что смотреть в результате

1. **Читается ли город как макет**, а не как игрушка и не как игра.
2. **Держится ли «печать»** — контуры, плашки, hazard — при наличии объёма.
3. **Не съедает ли объём характер**: где 3D помогает (стройка, снег, ночь), а где мешает.
4. **Какие 2–3 кадра захочется повторить в продукте** — из них и будем делать стиль.
