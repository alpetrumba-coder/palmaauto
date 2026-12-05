/**
 * Нормы расходов на гостя (решения владельца 05.12.2026, уборка уточнена с Евой 05.12). Всё, что дороже, — с объяснением
 * и согласованием: бот при записи предупреждает и просит написать причину, а перед закрытием месяца по каждому превышению
 * сотруднику, который записал расход, уходит вопрос «почему дороже» (страница «Закрытие месяца»).
 *  - плановая уборка: все квартиры — 2 000 ₽; Рио (Очамчира) и Полёт — 3 000 ₽; Дом на Эшерской — 3 500 ₽;
 *  - стирка белья: около 700 ₽ на один заезд.
 */
export const CLEANING_CATEGORY = "Уборка";
export const LAUNDRY_NORM_CATEGORY = "Стирка белья";

/** Плановая уборка по умолчанию (все квартиры), коп. */
export const CLEANING_DEFAULT_KOP = 200_000;
/** Объекты, где плановая уборка стоит иначе, коп. */
export const CLEANING_BY_ASSET_KOP: Record<string, number> = {
  Рио: 300_000,
  Полёт: 300_000,
  "Дом на Эшерской": 350_000,
};
export const LAUNDRY_PER_STAY_KOP = 70_000;

/** Норма для статьи и объекта, коп.; null — для статьи нормы нет. */
export function expenseNormKop(categoryName: string | null | undefined, assetName: string | null | undefined): number | null {
  if (categoryName === CLEANING_CATEGORY) return (assetName && CLEANING_BY_ASSET_KOP[assetName]) || CLEANING_DEFAULT_KOP;
  if (categoryName === LAUNDRY_NORM_CATEGORY) return LAUNDRY_PER_STAY_KOP;
  return null;
}

export function normLabel(categoryName: string, assetName: string | null | undefined): string {
  if (categoryName === CLEANING_CATEGORY) return assetName && CLEANING_BY_ASSET_KOP[assetName] ? `плановая уборка, ${assetName}` : "плановая уборка квартиры";
  return "стирка на один заезд";
}

/** Строка для правил и подсказок. */
export const NORMS_TEXT =
  "плановая уборка — все квартиры 2 000 ₽, Рио (Очамчира) и Полёт — 3 000 ₽, Дом на Эшерской — 3 500 ₽; стирка белья — около 700 ₽ на заезд";
