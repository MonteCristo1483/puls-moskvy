// Единая точка адресации данных города для 2D и 3D.
// Абсолютный путь обязателен: страница продукта живёт в /v2/app/, и
// относительный «data/…» резолвится в /v2/app/data/… → 404.
// Значение = basePath из next.config.ts + /data/.
export const DATA_BASE = "/puls-moskvy/data/";
