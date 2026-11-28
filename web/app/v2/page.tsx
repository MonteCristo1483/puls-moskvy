import type { Metadata, Viewport } from "next";
import { preload } from "react-dom";
import { V2IconPlate, type V2Field, type V2IconKey } from "./icons";
import "../design/skin-v2.css";
import "./v2.css";

export const metadata: Metadata = {
  title: "PULS-MSK · V2 · STYLE PLATE",
  description:
    "Плита стиля v2 «Пульса Москвы»: палитра, шкала, иконки-плашки и приёмы индустриальной печатной маркировки.",
};

// Своя theme-color: у v1 в корневом layout зелёная, на плите она врёт.
export const viewport: Viewport = { themeColor: "#0B0B0C" };

// Прелоад — только для дисплейного начертания (Unbounded 700, кириллица:
// заголовок плиты стоит первым в первом кадре). Данные и пиксельный акцент
// грузятся обычным @font-face с font-display: swap.
const DISPLAY_PRELOAD = "/puls-moskvy/fonts/Unbounded-700-cyrillic.woff2";

/* ---------------------------------------------------------------------------
   Токены и WCAG. Числа на свотчах считаются здесь, на билде (страница
   статическая), а не глазами: плита должна показывать измеренный контраст.
   --------------------------------------------------------------------------- */
const TOKENS = {
  bg: "#0B0B0C",
  panel: "#121214",
  line: "#2E2E30",
  paper: "#F5F5F2",
  ink: "#0B0B0C",
  muted: "#8F8F91",
  acid: "#BFE21A",
  signal: "#F2671B",
  danger: "#E21E28",
  mark: "#C81E5F",
  steel: "#20568A",
  teal: "#194751",
} as const;

const toRgb = (hex: string): number[] => {
  const h = hex.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
};

// WCAG 2.x: относительная яркость канала.
const channel = (c: number) =>
  c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;

const luminance = (hex: string) => {
  const [r, g, b] = toRgb(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
};

/** Контраст пары «текст / фон» по WCAG 2.x. */
const contrast = (fg: string, bg: string) => {
  const a = luminance(fg);
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

// INK совпадает с BG по значению (#0B0B0C), поэтому отдельной плашки у него
// нет: он показан парой на «бумаге» — 11 плашек, 12 токенов.
const SWATCHES: { key: string; hex: string; on: string; onHex: string }[] = [
  { key: "BG", hex: TOKENS.bg, on: "PAPER", onHex: TOKENS.paper },
  { key: "PANEL", hex: TOKENS.panel, on: "PAPER", onHex: TOKENS.paper },
  { key: "LINE", hex: TOKENS.line, on: "PAPER", onHex: TOKENS.paper },
  { key: "PAPER", hex: TOKENS.paper, on: "INK", onHex: TOKENS.ink },
  { key: "MUTED", hex: TOKENS.muted, on: "INK", onHex: TOKENS.ink },
  { key: "ACID", hex: TOKENS.acid, on: "INK", onHex: TOKENS.ink },
  { key: "SIGNAL", hex: TOKENS.signal, on: "INK", onHex: TOKENS.ink },
  { key: "DANGER", hex: TOKENS.danger, on: "PAPER", onHex: TOKENS.paper },
  { key: "MARK", hex: TOKENS.mark, on: "PAPER", onHex: TOKENS.paper },
  { key: "STEEL", hex: TOKENS.steel, on: "PAPER", onHex: TOKENS.paper },
  { key: "TEAL", hex: TOKENS.teal, on: "PAPER", onHex: TOKENS.paper },
];

// Шкала: 44 / 32 / 24 / 16 / 12. Дисплей — CAPS с трекингом −1…0 %,
// тело 16 px, микро 12 px. В каждой строке — Щ, Д, Ё, Ж и цифры.
const SCALE: { px: number; cls: string; font: string; text: string }[] = [
  { px: 44, cls: "v2-s44", font: "UNBOUNDED 700", text: "ЩЁТКА Д\u00A012" },
  { px: 32, cls: "v2-s32", font: "UNBOUNDED 700", text: "ЁМКОСТЬ 0,4\u00A0М³" },
  { px: 24, cls: "v2-s24", font: "UNBOUNDED 700", text: "Ж/Д 18:40 · ПУТЬ 3" },
  {
    px: 16,
    cls: "v2-s16",
    font: "MARTIAN MONO 400",
    text: "Щётка Д 12\u00A0· Ёмкость 0,4 м³\u00A0· Ж/Д 18:40",
  },
  {
    px: 12,
    cls: "v2-s12",
    font: "MARTIAN MONO 400",
    text: "Щ\u00A0· Д\u00A0· Ё\u00A0· Ж\u00A0· 0123456789\u00A0· 0,4 м³",
  },
];

const ICONS: { name: V2IconKey; field: V2Field; label: string }[] = [
  { name: "school", field: "acid", label: "ШКОЛА" },
  { name: "kindergarten", field: "ink", label: "САД" },
  { name: "park", field: "paper", label: "ПАРК" },
  { name: "shop", field: "ink", label: "МАГАЗИН" },
  { name: "subway_entrance", field: "steel", label: "МЕТРО" },
  { name: "works", field: "danger", label: "СТРОЙКИ" },
  { name: "redzones", field: "danger", label: "КРАСНЫЕ ЗОНЫ" },
  { name: "routes", field: "paper", label: "МАРШРУТЫ" },
];

const DANGER_PAPER = contrast(TOKENS.paper, TOKENS.danger).toFixed(1);

// Служебная строка: на 390 px Martian Mono не влезает в одну строку,
// поэтому «STYLE PLATE» держим вместе — перенос идёт по «·», а не по «PLATE».
const HEADER_META = "PULS-MSK · V2 · 28.11.2026 · STYLE\u00A0PLATE";

// Неразрывная связка «КОРП 2»: заголовок карточки рвётся по «·», а не по «2».
const CARD_TITLE = "ШКОЛА 1298 · КОРП\u00A02";

export default function V2StylePlatePage() {
  // Ровно один preload — дисплейное начертание (заголовок в первом кадре).
  preload(DISPLAY_PRELOAD, { as: "font", type: "font/woff2", crossOrigin: "anonymous" });

  return (
    <div className="v2-root" data-v2="style-plate">
      {/* 1. Шапка: hazard-полоса 45° (лайм/чёрный) 12 px + CAPS-заголовок. */}
      <header className="v2-head">
        <div className="v2-hazard" aria-hidden="true" />
        <div className="v2-wrap">
          <div className="v2-head__in">
            <div className="v2-head__top">
              <span className="v2-head__tag">STYLE PLATE · P0</span>
              <span className="v2-head__mark" aria-hidden="true">
                V2
              </span>
            </div>
            <h1 className="v2-h1">ПУЛЬС МОСКВЫ</h1>
            <p className="v2-head__sub">ВИЗУАЛЬНЫЙ ЯЗЫК · ПЕЧАТНАЯ МАРКИРОВКА</p>
            <p className="v2-head__meta">{HEADER_META}</p>
          </div>
        </div>
      </header>

      <main className="v2-wrap">
        {/* 2. Палитра: 11 плашек, HEX и посчитанный контраст к реальному фону. */}
        <section className="v2-sec" aria-labelledby="v2-pal">
          <span className="v2-tab">PAL-01</span>
          <div className="v2-sec__head">
            <h2 className="v2-h2" id="v2-pal">
              ПАЛИТРА
            </h2>
            <span className="v2-sec__code">11 SWATCH · INK = BG</span>
          </div>
          <div className="v2-pal">
            {SWATCHES.map((s) => (
              <div className="v2-sw" key={s.key} data-swatch={s.key.toLowerCase()}>
                <span
                  className="v2-sw__chip"
                  style={{ background: s.hex }}
                  aria-hidden="true"
                />
                <span className="v2-sw__txt">
                  <span className="v2-sw__name">{s.key}</span>
                  <span className="v2-sw__val">
                    {s.hex} · {contrast(s.onHex, s.hex).toFixed(1)}:1 · {s.on}
                  </span>
                </span>
              </div>
            ))}
          </div>
        </section>

        {/* 3. Типографика: шкала 44/32/24/16/12 + пиксельный акцент. */}
        <section className="v2-sec" aria-labelledby="v2-typ">
          <span className="v2-tab">TYP-02</span>
          <div className="v2-sec__head">
            <h2 className="v2-h2" id="v2-typ">
              ТИПОГРАФИКА
            </h2>
            <span className="v2-sec__code">44 / 32 / 24 / 16 / 12</span>
          </div>
          <div className="v2-scale">
            {SCALE.map((row) => (
              <div className="v2-row" key={row.px} data-px={row.px}>
                <span className="v2-row__tag">
                  {row.px} PX
                  <br />
                  {row.font}
                </span>
                <span className={row.cls}>{row.text}</span>
              </div>
            ))}
            <div className="v2-row" data-px="pixel">
              <span className="v2-row__tag">
                HANDJET 400
                <br />
                24 PX · АКЦЕНТ
              </span>
              <span className="v2-pixel">0123456789 · 0,4 · 18:40</span>
            </div>
          </div>
        </section>

        {/* 4. Иконки-плашки: 44×44, плоское поле, силуэт в 1–2 цвета. */}
        <section className="v2-sec" aria-labelledby="v2-ico">
          <span className="v2-tab">ICO-03</span>
          <div className="v2-sec__head">
            <h2 className="v2-h2" id="v2-ico">
              ИКОНКИ-ПЛАШКИ
            </h2>
            <span className="v2-sec__code">44 × 44 · 1–2 ЦВЕТА</span>
          </div>
          <div className="v2-icos">
            {ICONS.map((icon) => (
              <V2IconPlate
                key={icon.name}
                name={icon.name}
                field={icon.field}
                label={icon.label}
              />
            ))}
          </div>
        </section>

        {/* 6. Кнопки: кислота / бумага / опасность + disabled + focus-visible. */}
        <section className="v2-sec" aria-labelledby="v2-btn">
          <span className="v2-tab">BTN-04</span>
          <div className="v2-sec__head">
            <h2 className="v2-h2" id="v2-btn">
              КНОПКИ
            </h2>
            <span className="v2-sec__code">44 PX MIN · RING 2 PX</span>
          </div>
          <div className="v2-btns">
            <button className="v2-btn v2-btn--primary" type="button">
              ПРИМЕНИТЬ
            </button>
            <button className="v2-btn v2-btn--secondary" type="button">
              СБРОС
            </button>
            <button
              className="v2-btn v2-btn--danger"
              type="button"
              data-v2-danger=""
            >
              УДАЛИТЬ
            </button>
            <button className="v2-btn v2-btn--primary" type="button" disabled>
              НЕДОСТУПНО
            </button>
          </div>
          <p className="v2-note">
            DISABLED — без заливки, рамка 1 PX. FOCUS-VISIBLE — кольцо 2 PX
            кислотой. DANGER: PAPER на RED = {DANGER_PAPER}:1 — AA для текста
            берётся только на кегле ≥ 24 PX.
          </p>
        </section>

        {/* 7. Поле ввода: рамка 1 px, моно-placeholder, aria-label. */}
        <section className="v2-sec" aria-labelledby="v2-inp">
          <span className="v2-tab">INP-05</span>
          <div className="v2-sec__head">
            <h2 className="v2-h2" id="v2-inp">
              ПОЛЕ ВВОДА
            </h2>
            <span className="v2-sec__code">1 PX · MONO · 48 PX</span>
          </div>
          <label className="v2-field">
            <span className="v2-field__label">АДРЕС · СТАНЦИЯ</span>
            <input
              className="v2-input"
              type="text"
              name="v2-query"
              placeholder="ВВЕДИТЕ АДРЕС"
              aria-label="Поиск по адресу или станции метро"
            />
          </label>
        </section>

        {/* 8. Карточка-образец на бумаге: чёрный ярлык-таб, данные, микро-спека. */}
        <section className="v2-sec v2-sec--paper" aria-labelledby="v2-card">
          <span className="v2-tab">PRM-BG01</span>
          <div className="v2-sec__head">
            <h2 className="v2-h2" id="v2-card">
              КАРТОЧКА
            </h2>
            <span className="v2-sec__code">CRD-06</span>
          </div>
          <article className="v2-card">
            <div className="v2-card__head">
              <h3 className="v2-card__title">{CARD_TITLE}</h3>
              <span className="v2-flag">СНЕГ 1,2 ММ</span>
            </div>
            <dl className="v2-card__rows">
              <div className="v2-card__row">
                <dt>ПЛОЩАДЬ</dt>
                <dd>0,42 га</dd>
              </div>
              <div className="v2-card__row">
                <dt>ДО ЦЕНТРА</dt>
                <dd>1,8 км</dd>
              </div>
              <div className="v2-card__row">
                <dt>ПЕШКОМ</dt>
                <dd>14 мин</dd>
              </div>
              <div className="v2-card__row">
                <dt>КООРД</dt>
                <dd>55.7558 / 37.6173</dd>
              </div>
            </dl>
            <p className="v2-card__spec">SRC: OSM · ODBL · REV 28.11</p>
          </article>
        </section>

        {/* 9. Штриховка 45° — только фоном блока, без текста внутри. */}
        <section className="v2-sec" aria-labelledby="v2-dth">
          <span className="v2-tab">DTH-07</span>
          <div className="v2-sec__head">
            <h2 className="v2-h2" id="v2-dth">
              ШТРИХОВКА
            </h2>
            <span className="v2-sec__code">45° · 6 % · ФОН</span>
          </div>
          <div className="v2-hatch" aria-hidden="true" />
          <p className="v2-note v2-note--pad">
            ХАТЧ 45° / 1 PX HAIRLINE / OPACITY 0,06 — только фон блока, под
            текстом не используется.
          </p>
        </section>

        <footer className="v2-foot">
          <span>PULS-MSK · V2 · STYLE PLATE</span>
          <span>UNBOUNDED · MARTIAN MONO · HANDJET · SIL OFL</span>
        </footer>
      </main>
    </div>
  );
}
