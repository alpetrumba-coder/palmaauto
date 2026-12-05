/**
 * Нормы расходов на гостя (решение владельца 05.12.2026). Всё, что дороже, — с объяснением и согласованием:
 * бот при записи предупреждает и просит написать причину, а перед закрытием месяца по каждому превышению
 * сотруднику, который записал расход, уходит вопрос «почему дороже» (страница «Закрытие месяца»).
 *  - плановая уборка: квартира (1–2 комнаты) — 2 000 ₽, дом — 2 500 ₽;
 *  - стирка белья: около 700 ₽ на один заезд.
 */
export const CLEANING_CATEGORY = "Уборка";
export const LAUNDRY_NORM_CATEGORY = "Стирка белья";

/** Объекты-дома: норма уборки выше. */
export const HOUSE_ASSETS = ["Дом на Эшерской"];

export const NORMS_KOP = { cleaningFlat: 200_000, cleaningHouse: 250_000, laundryPerStay: 70_000 };

/** Норма для статьи и объекта, коп.; null — для статьи нормы нет. */
export function expenseNormKop(categoryName: string | null | undefined, assetName: string | null | undefined): number | null {
  if (categoryName === CLEANING_CATEGORY) return assetName && HOUSE_ASSETS.includes(assetName) ? NORMS_KOP.cleaningHouse : NORMS_KOP.cleaningFlat;
  if (categoryName === LAUNDRY_NORM_CATEGORY) return NORMS_KOP.laundryPerStay;
  return null;
}

export function normLabel(categoryName: string, assetName: string | null | undefined): string {
  if (categoryName === CLEANING_CATEGORY) return assetName && HOUSE_ASSETS.includes(assetName) ? "плановая уборка дома" : "плановая уборка квартиры";
  return "стирка на один заезд";
}
