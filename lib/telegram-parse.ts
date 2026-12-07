/**
 * Разбор фраз Telegram-бота («расход 500 стирка заезд 23 карта х»). Чистые функции без базы — их легко проверять.
 */

export type PCategory = { id: string; name: string; kind: "INCOME" | "EXPENSE"; aliases: string | null };
export type PAsset = { id: string; name: string; kind: "APARTMENT" | "CAR"; aliases: string | null };
export type PAccount = { id: string; name: string };

const norm = (s: string) => s.toLowerCase().replace(/ё/g, "е").replace(/[«»"',.;:!?()]/g, " ").replace(/\s+/g, " ").trim();
const words = (s: string) => norm(s).split(" ").filter((w) => w.length >= 2);
/** Сравнение по началу слова (5 букв), чтобы «стирку», «стирка», «стирки» совпадали. */
const stem = (w: string) => w.slice(0, Math.min(5, w.length));

/** Сумма: первое число во фразе (пробелы внутри числа допускаются: «15 000»). Возвращает рубли строкой и остаток фразы. */
export function parseAmount(text: string): { amount: string; rest: string } | null {
  const m = text.match(/(\d[\d\s]*(?:[.,]\d{1,2})?)/);
  if (!m || m.index === undefined) return null;
  const amount = m[1].replace(/\s/g, "").replace(",", ".");
  if (!(Number(amount) > 0)) return null;
  return { amount, rest: (text.slice(0, m.index) + " " + text.slice(m.index + m[0].length)).trim() };
}

/** Номер заезда/аренды: «заезд 23», «заезд №23», «аренда 5», «№23». */
export function parseDealNumber(text: string): number | null {
  const t = norm(text.replace(/№/g, " № "));
  const m = t.match(/(?:заезд[а-я]*|аренд[а-я]*|брон[а-я]*|№)\s*№?\s*(\d{1,6})/);
  if (m) return Number(m[1]);
  // «за 32 бронь», «по 32-й брони» — номер перед словом; только после предлога, чтобы «15000 бронь» не стало номером
  const r = t.match(REVERSE_DEAL);
  return r ? Number(r[2]) : null;
}

const REVERSE_DEAL = /(^|\s)(?:за|по|для|на|к)\s+№?\s*(\d{1,4})(?:-?[а-я]{1,2})?\s+(?:брон|заезд|аренд)[а-я]*/i;
// тот же шаблон для исходного текста (с регистром), чтобы вырезать упоминание
const REVERSE_DEAL_G = /(^|\s)(?:за|по|для|на|к)\s+№?\s*\d{1,4}(?:-?[а-яё]{1,2})?\s+(?:брон|заезд|аренд)[а-яё]*/gi;

/**
 * Несколько броней в одной фразе: «заезд 6 и 52», «брони 6 и 52 и 60». Разделитель — только «и»
 * (запятая — нет: «заезд 34, 1500» — это бронь и сумма). Возвращает номера и фразу без них.
 */
export function parseDealNumbers(text: string): { numbers: number[]; rest: string } {
  const m = text.match(/(?:заезд\S*|аренд\S*|брон\S*|№)\s*№?\s*(\d{1,6}(?:\s+и\s+№?\s*\d{1,6})*)/i);
  if (!m || m.index === undefined) return { numbers: [], rest: text };
  const numbers = [...new Set((m[1].match(/\d{1,6}/g) ?? []).map(Number))];
  return { numbers, rest: `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`.replace(/\s+/g, " ").trim() };
}

/** Убирает из фразы упоминание номера заезда, чтобы число не мешало поиску суммы. */
export function stripDealNumber(text: string): string {
  return text.replace(/(?:заезд\S*|аренд\S*|брон\S*|№)\s*№?\s*\d{1,6}/gi, " ").replace(REVERSE_DEAL_G, " ").replace(/\s+/g, " ").trim();
}

// \b и \w в JS не понимают кириллицу: буквы — [а-я] (ё уже заменена в norm), границы — пробел/начало/конец строки.
// Окончания любые: «касса ева», «в кассу евы», «из кассы Татьяны», «на карту икс».
const ACCOUNT_PATTERNS: { re: RegExp; name: string }[] = [
  { re: /касс[а-я]*\s+ев[а-я]*|налич[а-я]*|(?:^|\s)нал(?:\s|$)/, name: "Касса Ева" },
  { re: /касс[а-я]*\s+тат[а-я]*/, name: "Касса Татьяна" },
  // голосом «Х» распознаётся как «х», «хэ», «ха», «икс» или латинская x
  { re: /карт[а-я]*\s+(?:х|хэ|ха|хе|икс|x)(?:\s|$)|хаджарат[а-я]*/, name: "Карта Х" },
  { re: /амр[а-я]*/, name: "Карта Амра-Банк" },
  { re: /рубин[а-я]*|гумист[а-я]*(?![а-я])(?!\s*29)/, name: "Касса Гумистинская" }, // бывшая «Касса Рубина»; «Гумистинская 29» — адрес квартиры Полёт
  { re: /яндекс[а-я]*/, name: "Касса Яндекс Путешествия" },
  { re: /монет[а-я]*/, name: "Монета" },
];

/** Кассы, упомянутые во фразе, в порядке упоминания. */
export function findAccounts(text: string, accounts: PAccount[]): PAccount[] {
  const t = norm(text);
  const hits: { pos: number; acc: PAccount }[] = [];
  for (const p of ACCOUNT_PATTERNS) {
    const m = t.match(p.re);
    const acc = accounts.find((a) => a.name === p.name);
    if (m && m.index !== undefined && acc) hits.push({ pos: m.index, acc });
  }
  for (const a of accounts) {
    // точное название целым словом: «карта х» не должна найтись в «карта хорошая»
    const name = norm(a.name);
    const i = ` ${t} `.indexOf(` ${name} `);
    if (i >= 0 && !hits.some((h) => h.acc.id === a.id)) hits.push({ pos: i, acc: a });
  }
  return hits.sort((x, y) => x.pos - y.pos).map((h) => h.acc);
}

/** Убирает из фразы названия касс («касса Татьяна», «на карту Х») — для пояснения общего расхода. */
export function stripAccounts(text: string): string {
  let t = norm(text);
  for (const p of ACCOUNT_PATTERNS) t = t.replace(new RegExp(`(?:(?:из|с|со|в|на)\\s+)?(?:${p.re.source})`, "g"), " ");
  return t.replace(/\s+/g, " ").trim();
}

const MONTHS = ["январ", "феврал", "март", "апрел", "ма[йя]", "июн", "июл", "август", "сентябр", "октябр", "ноябр", "декабр"];

/**
 * Дата операции во фразе: «5 ноября», «05.11», «5.11.2026», «5 числа». Возвращает ISO-дату и фразу без даты,
 * чтобы число дня не стало суммой. Дата позже сегодняшней — значит прошлый год.
 */
export function parseOpDate(text: string, today: string): { date: string; rest: string } | null {
  const [ty, tm] = today.split("-").map(Number);
  const mk = (d: number, m: number, y?: number) => {
    if (d < 1 || d > 31 || m < 1 || m > 12) return null;
    let year = y ? (y < 100 ? 2000 + y : y) : ty;
    let iso = `${year}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (!y && iso > today) iso = `${(year -= 1)}-${iso.slice(5)}`;
    return iso;
  };
  const cut = (m: RegExpMatchArray) => `${text.slice(0, m.index)} ${text.slice((m.index ?? 0) + m[0].length)}`.replace(/\s+/g, " ").trim();
  const word = text.match(new RegExp(`(\\d{1,2})(?:-?го)?\\s+(${MONTHS.join("|")})[а-яё]*(?:\\s+(\\d{4}))?(?:\\s*г(?:ода|\\.)?)?`, "i"));
  if (word) {
    const m = MONTHS.findIndex((x) => new RegExp(`^${x}`, "i").test(word[2])) + 1;
    const iso = mk(Number(word[1]), m, word[3] ? Number(word[3]) : undefined);
    if (iso) return { date: iso, rest: cut(word) };
  }
  const dots = text.match(/(?:^|\s)(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?(?=\s|$|[,;])/);
  if (dots) {
    const iso = mk(Number(dots[1]), Number(dots[2]), dots[3] ? Number(dots[3]) : undefined);
    if (iso) return { date: iso, rest: cut(dots) };
  }
  const day = text.match(/(\d{1,2})(?:-?го)?\s+числа/i);
  if (day) {
    const iso = mk(Number(day[1]), tm);
    if (iso) return { date: iso, rest: cut(day) };
  }
  return null;
}

/** Синонимы разговорных слов → статья (по точному названию). carOnly/aptOnly — когда слово зависит от объекта. */
const CATEGORY_SYNONYMS: { words: string[]; name: string; car?: boolean; apt?: boolean }[] = [
  { words: ["стирка", "стирк", "прачечн", "белье"], name: "Стирка белья" },
  { words: ["уборк", "клининг"], name: "Уборка" },
  { words: ["бензин", "топлив", "заправк", "гсм", "солярк", "дизель"], name: "ГСМ" },
  { words: ["ремонт", "запчаст", "шиномонт", "мойка", "масло"], name: "Ремонт служебного автомобиля", car: true },
  { words: ["ремонт", "сантехн", "электрик", "починк"], name: "Мелкий ремонт", apt: true },
  { words: ["хоз", "моющ", "чистящ", "бытов", "химия", "порошок", "туалетн", "губк", "мусорн", "салфет"], name: "Хозяйственные расходы" },
  { words: ["посуд", "полотенц", "мбп", "лампочк"], name: "МБП (мелкие бытовые принадлежности)" },
  { words: ["развоз", "такси", "доставк", "трансп"], name: "Транспортные расходы (такси)" },
  { words: ["реклам", "продвиж", "авито"], name: "Реклама" },
  { words: ["связь", "телефон"], name: "Связь" },
  { words: ["интерн", "вайфа", "wifi"], name: "Интернет" },
  { words: ["коммун", "свет", "электричеств", "вода", "газ"], name: "Коммунальные платежи" },
  { words: ["возврат"], name: "Возврат клиенту" },
  { words: ["комисс"], name: "Банковская комиссия" },
  { words: ["канцтов", "бумаг", "картридж"], name: "Канцтовары и мелкая техника" },
  { words: ["чай", "кофе"], name: "Чай, вода, кофе" },
];

/**
 * Статья по фразе. Сначала полное название или его синоним из справочника (aliases), затем словарь разговорных слов.
 * assetKind помогает различить «ремонт» квартиры и машины. Несколько равных вариантов → null (бот переспросит).
 */
export function matchCategory(text: string, categories: PCategory[], kind: "INCOME" | "EXPENSE", assetKind?: "APARTMENT" | "CAR"): PCategory | null {
  const t = norm(text);
  const cats = categories.filter((c) => c.kind === kind);
  // 1) полное название или синоним из справочника
  const full = cats.filter((c) => [c.name, ...(c.aliases ?? "").split(/[\n;]/)].map(norm).some((n) => n.length >= 3 && t.includes(n)));
  if (full.length === 1) return full[0];
  // 2) словарь разговорных слов
  const ws = words(text).map(stem);
  const scored = new Map<string, number>();
  for (const syn of CATEGORY_SYNONYMS) {
    if (syn.car && assetKind !== "CAR") continue;
    if (syn.apt && assetKind === "CAR") continue;
    const cat = cats.find((c) => c.name === syn.name);
    if (!cat) continue;
    const hit = syn.words.some((w) => ws.some((x) => x === stem(w) || (w.length <= 3 && x === w)));
    if (hit) scored.set(cat.id, (scored.get(cat.id) ?? 0) + 2); // словарь весомее случайного совпадения со словом из названия
  }
  // 3) слова из названия статьи
  for (const c of cats) {
    const cw = words(c.name).filter((w) => w.length >= 4).map(stem);
    if (cw.some((w) => ws.includes(w))) scored.set(c.id, (scored.get(c.id) ?? 0) + 1);
  }
  const best = [...scored.entries()].sort((a, b) => b[1] - a[1]);
  if (best.length === 0) return full[0] ?? null;
  if (best.length > 1 && best[0][1] === best[1][1]) return null;
  return cats.find((c) => c.id === best[0][0]) ?? null;
}

/** Короткие имена машин, которые люди пишут в боте (в aliases в БД их может не быть). */
const ASSET_SYNONYMS: { words: string[]; name: string }[] = [
  { words: ["приус", "prius"], name: "Toyota Prius" },
  { words: ["ноте", "note"], name: "Nissan Note" },
  { words: ["естима", "эстима", "estima"], name: "Toyota Estima" },
  { words: ["краун", "crown"], name: "Toyota Crown" },
];

/** Объект по фразе: название / aliases из справочника, плюс короткие имена машин («приус»). */
export function matchAsset(text: string, assets: PAsset[]): PAsset | null {
  const t = ` ${norm(text)} `;
  const hits = assets.filter((a) => [a.name, ...(a.aliases ?? "").split(/[\n;]/)].map(norm).filter((n) => n.length >= 3).some((n) => t.includes(n)));
  if (hits.length === 0) {
    for (const syn of ASSET_SYNONYMS) {
      if (syn.words.some((w) => t.includes(` ${norm(w)} `))) {
        const a = assets.find((x) => x.name === syn.name);
        if (a) return a;
      }
    }
    // падежи и опечатки квартир: «матис», «в матисе», «классике», «мансарду» — по основе слова названия
    const words = t.trim().split(/\s+/);
    const byStem = assets.filter((a) => {
      if (a.kind !== "APARTMENT") return false;
      const stems = norm(a.name)
        .split(/\s+/)
        .filter((w) => w.length >= 4 && !["дом", "на"].includes(w))
        .map((w) => w.replace(/[аяеоиыуьй]+$/, "").replace(/(.)\1$/, "$1"))
        .filter((st) => st.length >= 4);
      return stems.some((st) => words.some((w) => w.startsWith(st)));
    });
    return byStem.length === 1 ? byStem[0] : null;
  }
  return hits.length === 1 ? hits[0] : (hits.sort((a, b) => b.name.length - a.name.length)[0] ?? null);
}
