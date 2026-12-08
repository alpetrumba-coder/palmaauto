import { Prisma } from "@prisma/client";

import { REFUND_CATEGORY } from "@/lib/accounting";
import { BONUS_PCT } from "@/lib/accounting-agreements";
import { formatKop } from "@/lib/money";
import { prisma } from "@/lib/prisma";

/**
 * Отчёты учёта. Во всех отчётах НЕ учитываются: аннулированные операции, операции с пометкой «проверить»
 * (до решения человека), служебные статьи «Служебное: …» (получение денег — это не доход), перемещения и сдачи в Рубин.
 * Перенесённая из старой истории (isImported) учитывается: отчёты строятся и по истории, и по новым операциям.
 */

export type Cell = string | { kop: number } | { pct: number | null };

export type ReportTable = {
  title: string;
  notes: string[];
  headers: string[];
  rows: Cell[][];
  /** Номера строк, выделяемых жирным (итоги). */
  bold: number[];
  /** Сколько операций «проверить» не вошло в отчёт за период. */
  excludedReview: number;
  /** Доп. таблицы (например разбивка премий по броням). */
  extra?: { title: string; headers: string[]; rows: Cell[][]; bold?: number[] }[];
};

export type ReportKind = "objects" | "months" | "owners" | "cash" | "bonus";

export const REPORT_TITLES: Record<ReportKind, string> = {
  objects: "Результаты по объектам",
  months: "Результаты по месяцам",
  owners: "Расчёт с собственником",
  cash: "Движение по кассам",
  bonus: "Премии сотрудников",
};

// ----------------------------------------------------------------------------- период

export type Period = { from: Date; to: Date; fromStr: string; toStr: string; label: string };

const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));

export function parsePeriod(sp: { from?: string; to?: string; preset?: string }, today = new Date()): Period {
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth();
  const valid = (s?: string) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? new Date(`${s}T00:00:00.000Z`) : null);
  const f = valid(sp.from);
  const t = valid(sp.to);
  if (f && t && f <= t) return { from: f, to: t, fromStr: iso(f), toStr: iso(t), label: `${iso(f)} — ${iso(t)}` };

  let from: Date, to: Date, label: string;
  switch (sp.preset) {
    case "cur":
      [from, to, label] = [utc(y, m, 1), utc(y, m + 1, 0), "этот месяц"];
      break;
    case "ytd":
      [from, to, label] = [utc(y, 0, 1), utc(y, m + 1, 0), "с начала года"];
      break;
    case "all":
      [from, to, label] = [utc(2024, 5, 1), utc(y, m + 1, 0), "за всё время"];
      break;
    default:
      [from, to, label] = [utc(y, m - 1, 1), utc(y, m, 0), "прошлый месяц"];
  }
  return { from, to, fromStr: iso(from), toStr: iso(to), label };
}

function monthsBetween(from: Date, to: Date): string[] {
  const out: string[] = [];
  let y = from.getUTCFullYear();
  let m = from.getUTCMonth();
  while (y < to.getUTCFullYear() || (y === to.getUTCFullYear() && m <= to.getUTCMonth())) {
    out.push(`${y}-${String(m + 1).padStart(2, "0")}`);
    m++;
    if (m > 11) [y, m] = [y + 1, 0];
  }
  return out;
}

/** Доля брони (заезд startDate, выезд endDate), прожитая в месяце "YYYY-MM": ночи в месяце / все ночи. Бронь меньше суток — целиком в месяц заезда. */
export function nightsShare(start: Date, end: Date, month: string): number {
  const DAY = 86_400_000;
  const [y, m] = month.split("-").map(Number);
  const mFrom = Date.UTC(y, m - 1, 1);
  const mTo = Date.UTC(y, m, 1);
  const total = Math.round((end.getTime() - start.getTime()) / DAY);
  if (total <= 0) return start.getTime() >= mFrom && start.getTime() < mTo ? 1 : 0;
  const inMonth = Math.round((Math.min(end.getTime(), mTo) - Math.max(start.getTime(), mFrom)) / DAY);
  return inMonth > 0 ? inMonth / total : 0;
}

// ----------------------------------------------------------------------------- данные

type Fact = { assetId: string | null; categoryId: string; month: string; type: "INCOME" | "EXPENSE"; kop: number };

async function loadFacts(p: Period, assetId?: string): Promise<{ facts: Fact[]; excludedReview: number }> {
  const assetFilter = assetId ? Prisma.sql`AND o.asset_id = ${assetId}` : Prisma.empty;
  const rows = await prisma.$queryRaw<{ asset_id: string | null; category_id: string; m: string; t: string; s: bigint }[]>(Prisma.sql`
    SELECT o.asset_id, o.category_id, to_char(o.date, 'YYYY-MM') m, o.type::text t, SUM(o.amount_kop)::bigint s
    FROM operations o JOIN categories c ON c.id = o.category_id
    WHERE o.voided_at IS NULL AND NOT o.needs_review AND o.type IN ('INCOME', 'EXPENSE')
      AND o.date >= CAST(${p.fromStr} AS date) AND o.date <= CAST(${p.toStr} AS date) AND c.name NOT LIKE 'Служебное:%' ${assetFilter}
    GROUP BY 1, 2, 3, 4`);
  const excluded = await prisma.operation.count({
    where: { voidedAt: null, needsReview: true, type: { in: ["INCOME", "EXPENSE"] }, date: { gte: p.from, lte: p.to }, ...(assetId ? { assetId } : {}) },
  });
  return {
    facts: rows.map((r) => ({ assetId: r.asset_id, categoryId: r.category_id, month: r.m, type: r.t as Fact["type"], kop: Number(r.s) })),
    excludedReview: excluded,
  };
}

/** Склонение по числу: 1 операция, 2 операции, 5 операций. */
const plural = (n: number, one: string, few: string, many: string) => {
  const m10 = n % 10;
  const m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};

const reviewNote = (n: number) =>
  n > 0 ? [`Не вошло в отчёт: ${n} ${plural(n, "операция", "операции", "операций")} с пометкой «проверить» за этот период (журнал → «только проверить»).`] : [];

// ----------------------------------------------------------------------------- результаты (по объектам / по месяцам)

export async function buildResults(kind: "objects" | "months", p: Period, opts: { assetId?: string; alloc?: boolean } = {}): Promise<ReportTable> {
  const [{ facts, excludedReview }, cats, assets] = await Promise.all([
    loadFacts(p, opts.assetId),
    prisma.category.findMany({ select: { id: true, name: true, kind: true, nature: true, sortOrder: true } }),
    prisma.asset.findMany({ select: { id: true, name: true, kind: true, sortOrder: true } }),
  ]);
  const cat = new Map(cats.map((c) => [c.id, c]));
  const ast = new Map(assets.map((a) => [a.id, a]));
  const NONE = "_none";

  // колонки
  let colKeys: string[];
  let colLabel: (k: string) => string;
  const colOf = (f: Fact) => (kind === "objects" ? (f.assetId ?? NONE) : f.month);
  if (kind === "objects") {
    const used = new Set(facts.map((f) => f.assetId ?? NONE));
    colKeys = assets
      .filter((a) => used.has(a.id))
      .sort((a, b) => (a.kind === b.kind ? a.sortOrder - b.sortOrder : a.kind === "APARTMENT" ? -1 : 1))
      .map((a) => a.id);
    if (used.has(NONE)) colKeys.push(NONE);
    colLabel = (k) => (k === NONE ? "Без объекта (общие)" : (ast.get(k)?.name ?? k));
  } else {
    colKeys = monthsBetween(p.from, p.to);
    colLabel = (k) => k;
  }

  // матрица: категория -> колонка -> копейки (у расходов и доходов отдельные строки по категории)
  const m = new Map<string, Map<string, number>>();
  const add = (cid: string, col: string, kop: number) => {
    const row = m.get(cid) ?? new Map<string, number>();
    row.set(col, (row.get(col) ?? 0) + kop);
    m.set(cid, row);
  };
  for (const f of facts) add(f.categoryId, colOf(f), f.type === "EXPENSE" && cat.get(f.categoryId)?.kind === "INCOME" ? -f.kop : f.kop);

  // распределение общих расходов поровну между объектами с выручкой (по желанию)
  const notes: string[] = [];
  if (kind === "objects" && opts.alloc && colKeys.includes(NONE)) {
    const incomeCols = colKeys.filter((c) => c !== NONE && [...m.entries()].some(([cid, row]) => cat.get(cid)?.kind === "INCOME" && (row.get(c) ?? 0) > 0));
    if (incomeCols.length > 0) {
      for (const [cid, row] of m) {
        if (cat.get(cid)?.kind !== "EXPENSE") continue;
        const total = row.get(NONE) ?? 0;
        if (!total) continue;
        const base = Math.floor(total / incomeCols.length);
        let rest = total - base * incomeCols.length;
        for (const c of incomeCols) {
          row.set(c, (row.get(c) ?? 0) + base + (rest-- > 0 ? 1 : 0));
        }
        row.delete(NONE);
      }
      colKeys = colKeys.filter((c) => c !== NONE);
      notes.push(`Общие расходы («без объекта») распределены поровну между ${incomeCols.length} объектами с выручкой за период.`);
    } else {
      notes.push("В периоде нет объектов с выручкой — общие расходы не распределены.");
    }
  }

  const cols = [...colKeys];
  const rowKop = (cid: string, c: string) => m.get(cid)?.get(c) ?? 0;
  const sumRows = (ids: string[], c: string) => ids.reduce((s, id) => s + rowKop(id, c), 0);
  const present = [...m.keys()].map((id) => cat.get(id)).filter((c): c is NonNullable<typeof c> => !!c);
  const byOrder = (a: { sortOrder: number; name: string }, b: { sortOrder: number; name: string }) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, "ru");
  const refundId = cats.find((c) => c.name === REFUND_CATEGORY)?.id;
  const inc = present.filter((c) => c.kind === "INCOME").sort(byOrder);
  // возврат клиенту — не расход: показывается в доходах со знаком минус
  const expVar = present.filter((c) => c.kind === "EXPENSE" && c.nature === "VARIABLE" && c.id !== refundId).sort(byOrder);
  const expFix = present.filter((c) => c.kind === "EXPENSE" && c.nature === "FIXED" && c.id !== refundId).sort(byOrder);
  const refundOf = (col: string) => (refundId ? rowKop(refundId, col) : 0);

  const rows: Cell[][] = [];
  const bold: number[] = [];
  const line = (label: string, f: (c: string) => number, strong = false) => {
    const cells: Cell[] = cols.map((c) => ({ kop: f(c) }));
    cells.push({ kop: cols.reduce((s, c) => s + f(c), 0) });
    rows.push([label, ...cells]);
    if (strong) bold.push(rows.length - 1);
  };
  const section = (label: string) => {
    rows.push([label, ...cols.map(() => ""), ""]);
    bold.push(rows.length - 1);
  };

  section("Доходы");
  for (const c of inc) line(c.name, (col) => rowKop(c.id, col));
  const incIds = inc.map((c) => c.id);
  const incomeOf = (col: string) => sumRows(incIds, col) - refundOf(col);
  if (refundId && cols.some((c) => refundOf(c) !== 0)) line("Возвраты клиентам", (col) => -refundOf(col));
  line("Итого доходов", incomeOf, true);
  section("Расходы переменные (к заезду / аренде)");
  for (const c of expVar) line(c.name, (col) => rowKop(c.id, col));
  const varIds = expVar.map((c) => c.id);
  line("Итого переменных", (col) => sumRows(varIds, col), true);
  section("Расходы постоянные");
  for (const c of expFix) line(c.name, (col) => rowKop(c.id, col));
  const fixIds = expFix.map((c) => c.id);
  line("Итого постоянных", (col) => sumRows(fixIds, col), true);
  line("Всего расходов", (col) => sumRows([...varIds, ...fixIds], col), true);
  line("Результат (доходы − расходы)", (col) => incomeOf(col) - sumRows([...varIds, ...fixIds], col), true);
  const pcts: Cell[] = [...cols, "_total"].map((col) => {
    const i = col === "_total" ? cols.reduce((s, c) => s + incomeOf(c), 0) : incomeOf(col);
    const e = col === "_total" ? cols.reduce((s, c) => s + sumRows([...varIds, ...fixIds], c), 0) : sumRows([...varIds, ...fixIds], col);
    return { pct: i > 0 ? (e / i) * 100 : null };
  });
  rows.push(["Расходы, % от доходов", ...pcts]);

  // Выведено собственнику-компании: перемещения в «Кассу Рубина» за период (не расход — показываем под результатом)
  if (!opts.assetId) {
    const out = await prisma.$queryRaw<{ m: string; s: bigint }[]>(Prisma.sql`
      SELECT to_char(o.date, 'YYYY-MM') m, SUM(o.amount_kop)::bigint s
      FROM operations o JOIN cash_accounts a ON a.id = o.to_account_id
      WHERE o.voided_at IS NULL AND o.type = 'TRANSFER' AND a.name = ${OWNER_CASH_ACCOUNT}
        AND o.date >= CAST(${p.fromStr} AS date) AND o.date <= CAST(${p.toStr} AS date)
      GROUP BY 1`);
    const byMonth = new Map(out.map((r) => [r.m, Number(r.s)]));
    const total = [...byMonth.values()].reduce((s, v) => s + v, 0);
    if (total > 0) {
      const cells: Cell[] = cols.map((c) => (kind === "months" ? { kop: byMonth.get(c) ?? 0 } : ""));
      rows.push([`Выведено собственнику (перемещения в «${OWNER_CASH_ACCOUNT}»)`, ...cells, { kop: total }]);
      notes.push("«Выведено собственнику» — деньги, сданные собственнику-компании (перемещения в «Кассу Рубина»); это не расход и в результат не входит.");
    }
  }

  if (opts.assetId && ast.get(opts.assetId)) notes.unshift(`Только объект «${ast.get(opts.assetId)!.name}».`);
  return {
    title: `${REPORT_TITLES[kind]} · ${p.label}`,
    notes: [...notes, "Доходы и расходы по статьям. Результат = доходы − все расходы, включая выплаты собственнику.", ...reviewNote(excludedReview)],
    headers: ["Статья", ...cols.map(colLabel), "Итого"],
    rows,
    bold,
    excludedReview,
  };
}

// ----------------------------------------------------------------------------- расчёт с собственником

export const OWNER_PAYOUT_CATEGORY = "Выплата собственнику (аренда помещений)";
/** Касса собственника-компании: сдача денег туда = «выведено собственнику». */
const OWNER_CASH_ACCOUNT = "Касса Гумистинская";
const COMMISSION_CATEGORY = "Комиссия агрегатора";

/** К выплате = доля × (доход − комиссия агрегатора). Фактические выплаты берутся из операций по статье выплаты собственнику. */
export async function buildOwners(p: Period): Promise<ReportTable> {
  const owned = await prisma.asset.findMany({ where: { ownerName: { not: null } }, select: { id: true, name: true, ownerName: true, ownerSharePct: true }, orderBy: { name: "asc" } });
  const months = monthsBetween(p.from, p.to);
  const headers = ["Объект", "Собственник", "Месяц", "Доход", "Комиссия агрегатора", "Нетто", "Доля, %", "К выплате", "Выплачено", "Разница (к выплате − выплачено)"];
  const rows: Cell[][] = [];
  const bold: number[] = [];
  let excluded = 0;
  for (const a of owned) {
    const { facts, excludedReview } = await loadFacts(p, a.id);
    excluded += excludedReview;
    const cats = await prisma.category.findMany({ where: { name: { in: [COMMISSION_CATEGORY, OWNER_PAYOUT_CATEGORY, REFUND_CATEGORY] } }, select: { id: true, name: true } });
    const commId = cats.find((c) => c.name === COMMISSION_CATEGORY)?.id;
    const refId = cats.find((c) => c.name === REFUND_CATEGORY)?.id;
    const payId = cats.find((c) => c.name === OWNER_PAYOUT_CATEGORY)?.id;
    let tI = 0, tC = 0, tD = 0, tP = 0;
    for (const mo of months) {
      const fm = facts.filter((f) => f.month === mo);
      const income =
        fm.filter((f) => f.type === "INCOME").reduce((s, f) => s + f.kop, 0) - fm.filter((f) => f.type === "EXPENSE" && f.categoryId === refId).reduce((s, f) => s + f.kop, 0);
      const comm = fm.filter((f) => f.categoryId === commId && f.type === "EXPENSE").reduce((s, f) => s + f.kop, 0);
      const paid = fm.filter((f) => f.categoryId === payId && f.type === "EXPENSE").reduce((s, f) => s + f.kop, 0);
      if (!income && !comm && !paid) continue;
      const net = income - comm;
      const due = Math.round((net * a.ownerSharePct) / 100);
      rows.push([a.name, a.ownerName ?? "", mo, { kop: income }, { kop: comm }, { kop: net }, String(a.ownerSharePct), { kop: due }, { kop: paid }, { kop: due - paid }]);
      tI += income; tC += comm; tD += due; tP += paid;
    }
    if (rows.length && rows[rows.length - 1][0] === a.name) {
      rows.push([`Итого: ${a.name}`, "", "", { kop: tI }, { kop: tC }, { kop: tI - tC }, "", { kop: tD }, { kop: tP }, { kop: tD - tP }]);
      bold.push(rows.length - 1);
    }
  }
  return {
    title: `${REPORT_TITLES.owners} · ${p.label}`,
    notes: [
      "К выплате = доля собственника × (доход − комиссия агрегатора). Положительная разница — выплатить ещё, отрицательная — выплачено больше расчётного.",
      "По истории разница ожидаема: в 2025 году выплата считалась как 70% от дохода без вычета комиссии, с 2026 — 65% от нетто.",
      ...(owned.length === 0 ? ["Нет объектов с внешним собственником (задаётся в «Справочники → Объекты»)."] : []),
      ...reviewNote(excluded),
    ],
    headers,
    rows,
    bold,
    excludedReview: excluded,
  };
}

// ----------------------------------------------------------------------------- движение по кассам

export async function buildCash(p: Period, includeImported: boolean): Promise<ReportTable> {
  const imp = includeImported ? Prisma.empty : Prisma.sql`AND NOT o.is_imported`;
  const [accounts, rows, tin] = await Promise.all([
    prisma.cashAccount.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }] }),
    prisma.$queryRaw<{ a: string; t: string; s: bigint }[]>(Prisma.sql`
      SELECT o.account_id a, o.type::text t, SUM(o.amount_kop)::bigint s FROM operations o
      WHERE o.voided_at IS NULL AND o.date >= CAST(${p.fromStr} AS date) AND o.date <= CAST(${p.toStr} AS date) ${imp} GROUP BY 1, 2`),
    prisma.$queryRaw<{ a: string; s: bigint }[]>(Prisma.sql`
      SELECT o.to_account_id a, SUM(o.amount_kop)::bigint s FROM operations o
      WHERE o.voided_at IS NULL AND o.type = 'TRANSFER' AND o.to_account_id IS NOT NULL AND o.date >= CAST(${p.fromStr} AS date) AND o.date <= CAST(${p.toStr} AS date) ${imp} GROUP BY 1`),
  ]);
  const g = (a: string, t: string) => Number(rows.find((r) => r.a === a && r.t === t)?.s ?? 0);
  const out: Cell[][] = [];
  const tot = [0, 0, 0, 0, 0];
  for (const a of accounts) {
    const v = [g(a.id, "INCOME"), g(a.id, "EXPENSE"), g(a.id, "TRANSFER"), Number(tin.find((r) => r.a === a.id)?.s ?? 0), g(a.id, "HANDOVER")];
    if (v.every((x) => x === 0)) continue;
    out.push([a.name, ...v.map((kop) => ({ kop })), { kop: v[0] - v[1] - v[2] + v[3] - v[4] }]);
    v.forEach((x, i) => (tot[i] += x));
  }
  out.push(["Итого", ...tot.map((kop) => ({ kop })), { kop: tot[0] - tot[1] - tot[2] + tot[3] - tot[4] }]);
  return {
    title: `${REPORT_TITLES.cash} · ${p.label}`,
    notes: [
      includeImported
        ? "Включая перенесённую историю: кассы в ней определены по косвенным признакам, часть операций — в служебной кассе «Перенесённая история»."
        : "Только операции, внесённые в системе (перенесённая история не включена).",
      "Изменение = приходы − расходы − перемещено из + перемещено в − сдано в Рубин. Это движение за период, а не остаток.",
    ],
    headers: ["Касса", "Приходы", "Расходы", "Перемещено из кассы", "Перемещено в кассу", "Сдано в Рубин", "Изменение за период"],
    rows: out,
    bold: [out.length - 1],
    excludedReview: 0,
  };
}

// ----------------------------------------------------------------------------- премии сотрудников

const EXTRA_INCOME_CATEGORY = "Дополнительные доходы";
const DIRECT_CHANNEL = "Прямые бронирования";

/**
 * Комиссии сотрудников по таблице «Договорённости» (BONUS_PCT). Считаются по броням, месяц — по дате выезда.
 * Ева и Дима: квартиры 15% от нетто (+5% за прямую бронь, всего 20%), машины 10% от нетто, доп. доходы (трансфер) 5%.
 * Татьяна: 5% от брутто квартир и машин. Отменённые брони не считаются.
 * «Выплачено» — реальные расходы по статьям комиссий за месяц: без импорта и без записей «ТЕСТ …».
 */
/** С какого числа ночей бронь долгосрочная (как в графике оплат по месяцам). */
const LONG_STAY_NIGHTS = 31;

export async function buildBonus(p: Period): Promise<ReportTable> {
  const [cats, deals, extra, paidRows, excludedReview, longPaid] = await Promise.all([
    prisma.category.findMany({ select: { id: true, name: true } }),
    prisma.deal.findMany({
      // бронь, у которой хоть одна ночь в периоде (комиссия — по прожитым ночам месяца, решение 08.12.2026)
      where: { status: "ACTIVE", rcMissingSince: null, startDate: { lte: p.to }, endDate: { gt: p.from } },
      select: {
        id: true,
        number: true,
        guestName: true,
        startDate: true,
        endDate: true,
        grossKop: true,
        commissionKop: true,
        monthlyKop: true,
        asset: { select: { kind: true, name: true } },
        channel: { select: { name: true } },
      },
      orderBy: [{ endDate: "asc" }, { number: "asc" }],
    }),
    // доп. доходы: месяц — по выезду брони, если операция к ней привязана, иначе по дате операции (без теста/импорта)
    prisma.$queryRaw<{ m: string; s: bigint }[]>(Prisma.sql`
      SELECT to_char(COALESCE(d.end_date, o.date), 'YYYY-MM') m, SUM(o.amount_kop)::bigint s
      FROM operations o JOIN categories c ON c.id = o.category_id LEFT JOIN deals d ON d.id = o.deal_id
      WHERE o.voided_at IS NULL AND NOT o.needs_review AND NOT o.is_imported
        AND (o.comment IS NULL OR o.comment NOT ILIKE 'ТЕСТ%')
        AND o.type = 'INCOME' AND c.name = ${EXTRA_INCOME_CATEGORY}
        AND COALESCE(d.end_date, o.date) >= CAST(${p.fromStr} AS date) AND COALESCE(d.end_date, o.date) <= CAST(${p.toStr} AS date)
      GROUP BY 1`),
    // выплаты комиссий: только живые записи, не импорт и не «ТЕСТ до перехода…»
    prisma.$queryRaw<{ m: string; category_id: string; s: bigint }[]>(Prisma.sql`
      SELECT to_char(o.date, 'YYYY-MM') m, o.category_id, SUM(o.amount_kop)::bigint s
      FROM operations o JOIN categories c ON c.id = o.category_id
      WHERE o.voided_at IS NULL AND NOT o.needs_review AND NOT o.is_imported
        AND (o.comment IS NULL OR o.comment NOT ILIKE 'ТЕСТ%')
        AND o.type = 'EXPENSE' AND c.name IN ('Комиссионные Ева и Дима', 'Комиссионные Татьяны')
        AND o.date >= CAST(${p.fromStr} AS date) AND o.date <= CAST(${p.toStr} AS date)
      GROUP BY 1, 2`),
    prisma.operation.count({
      where: { voidedAt: null, needsReview: true, type: { in: ["INCOME", "EXPENSE"] }, date: { gte: p.from, lte: p.to } },
    }),
    // долгосрочные брони (платёж в месяц или длиннее месяца): комиссия — с денег, фактически полученных в месяце (решение 08.12.2026);
    // депозит / аванс за последний месяц — не в месяц получения; тест и импорт не считаются
    prisma.$queryRaw<{ deal_id: string; m: string; s: bigint }[]>(Prisma.sql`
      SELECT o.deal_id, to_char(o.date, 'YYYY-MM') m, SUM(o.amount_kop)::bigint s
      FROM operations o JOIN deals d ON d.id = o.deal_id
      WHERE o.voided_at IS NULL AND NOT o.needs_review AND NOT o.is_imported AND o.type = 'INCOME'
        AND (o.comment IS NULL OR (o.comment NOT ILIKE 'ТЕСТ%' AND o.comment NOT ILIKE '%депозит%' AND o.comment NOT ILIKE '%аванс за последн%'))
        AND (d.monthly_kop IS NOT NULL OR d.end_date - d.start_date > ${LONG_STAY_NIGHTS})
        AND o.date >= CAST(${p.fromStr} AS date) AND o.date <= CAST(${p.toStr} AS date)
      GROUP BY 1, 2`),
  ]);
  const id = (n: string) => cats.find((c) => c.name === n)?.id;
  const paidEd = id("Комиссионные Ева и Дима");
  const paidTat = id("Комиссионные Татьяны");
  const pct = (kop: number, rate: number) => Math.round((kop * rate) / 100);

  const headers = [
    "Месяц (по прожитым ночам)",
    "Броней",
    "Нетто квартир",
    "из них прямые",
    "Нетто машин",
    "Доп. доходы",
    "Брутто",
    "Ева и Дима: начислено",
    "Ева и Дима: выплачено",
    "Татьяна: начислено",
    "Татьяна: выплачено",
  ];
  const rows: Cell[][] = [];
  const detailRows: Cell[][] = [];
  const t = new Array(10).fill(0) as number[];
  let tEd = 0;
  let tTat = 0;
  let tNet = 0;
  let tGross = 0;
  for (const mo of monthsBetween(p.from, p.to)) {
    // доля брони в месяце = ночи (сутки аренды) в этом месяце / все ночи брони; суммы брони берутся этой долей
    // долгосрочная — доля = полученное в месяце / сумма брони (то есть база = полученные деньги)
    // долгосрочная: задан «платёж в месяц» или длиннее месяца; месячная бронь (30 ночей, напр. Дом на Эшерской) — по ночам
    const isLong = (d: (typeof deals)[number]) => d.monthlyKop !== null || Math.round((d.endDate.getTime() - d.startDate.getTime()) / 86_400_000) > LONG_STAY_NIGHTS;
    const share = (d: (typeof deals)[number]) =>
      isLong(d) ? (d.grossKop > 0 ? Number(longPaid.find((r) => r.deal_id === d.id && r.m === mo)?.s ?? 0) / d.grossKop : 0) : nightsShare(d.startDate, d.endDate, mo);
    const dm = deals.filter((d) => share(d) > 0);
    const part = (d: (typeof dm)[number], kop: number) => kop * share(d);
    const net = (d: (typeof dm)[number]) => part(d, d.grossKop - d.commissionKop);
    const isDirect = (d: (typeof dm)[number]) => !d.channel || d.channel.name === DIRECT_CHANNEL;
    const apt = dm.filter((d) => d.asset.kind === "APARTMENT");
    const aptNet = Math.round(apt.reduce((s, d) => s + net(d), 0));
    const directNet = Math.round(apt.filter(isDirect).reduce((s, d) => s + net(d), 0));
    const carNet = Math.round(dm.filter((d) => d.asset.kind === "CAR").reduce((s, d) => s + net(d), 0));
    const gross = Math.round(dm.reduce((s, d) => s + part(d, d.grossKop), 0));
    const extraKop = Number(extra.find((x) => x.m === mo)?.s ?? 0);
    const ed = pct(aptNet, BONUS_PCT.evaDimaApt) + pct(directNet, BONUS_PCT.evaDimaDirectExtra) + pct(carNet, BONUS_PCT.evaDimaCar) + pct(extraKop, BONUS_PCT.evaDimaExtra);
    const tat = pct(gross, BONUS_PCT.tatyana);
    const paid = (cid?: string) => (cid ? Number(paidRows.find((r) => r.m === mo && r.category_id === cid)?.s ?? 0) : 0);
    const pe = paid(paidEd);
    const pt = paid(paidTat);
    if (!dm.length && !extraKop && !pe && !pt) continue;
    const vals = [dm.length, aptNet, directNet, carNet, extraKop, gross, ed, pe, tat, pt];
    vals.forEach((x, i) => (t[i] += x));
    rows.push([mo, String(dm.length), ...vals.slice(1).map((kop) => ({ kop }))]);

    for (const d of dm) {
      const sh = share(d);
      const n = Math.round(net(d));
      const g = Math.round(part(d, d.grossKop));
      const direct = d.asset.kind === "APARTMENT" && isDirect(d);
      const edDeal =
        d.asset.kind === "APARTMENT"
          ? pct(n, BONUS_PCT.evaDimaApt) + (direct ? pct(n, BONUS_PCT.evaDimaDirectExtra) : 0)
          : d.asset.kind === "CAR"
            ? pct(n, BONUS_PCT.evaDimaCar)
            : 0;
      const tatDeal = pct(g, BONUS_PCT.tatyana);
      tEd += edDeal;
      tTat += tatDeal;
      tNet += n;
      tGross += g;
      const nights = Math.round((d.endDate.getTime() - d.startDate.getTime()) / 86_400_000);
      const kind = d.asset.kind === "CAR" ? "авто" : isLong(d) ? "долгоср." : "кв.";
      const ch = d.channel?.name ?? "—";
      detailRows.push([
        mo,
        `№${d.number} ${d.guestName}`,
        `${d.asset.name} (${kind})`,
        ch + (direct ? " · прямая" : ""),
        `${d.startDate.toISOString().slice(0, 10)}…${d.endDate.toISOString().slice(0, 10)}`,
        isLong(d) ? "по оплатам" : `${Math.round(sh * nights)}/${nights || 1}`,
        { kop: n },
        { kop: g },
        { kop: edDeal },
        { kop: tatDeal },
      ]);
    }
    if (extraKop) {
      const edExtra = pct(extraKop, BONUS_PCT.evaDimaExtra);
      tEd += edExtra;
      tGross += extraKop;
      detailRows.push([mo, "Доп. доходы (трансфер и т.п.)", "—", "—", "—", "—", { kop: 0 }, { kop: extraKop }, { kop: edExtra }, { kop: 0 }]);
    }
  }
  rows.push(["Итого", String(t[0]), ...t.slice(1).map((kop) => ({ kop }))]);
  if (detailRows.length) {
    detailRows.push(["Итого", "", "", "", "", "", { kop: tNet }, { kop: tGross }, { kop: tEd }, { kop: tTat }]);
  }
  return {
    title: `${REPORT_TITLES.bonus} · ${p.label}`,
    notes: [
      `Ставки — вкладка «Договорённости». Ева и Дима: квартиры ${BONUS_PCT.evaDimaApt}% от нетто (прямая бронь +${BONUS_PCT.evaDimaDirectExtra}%, всего ${BONUS_PCT.evaDimaApt + BONUS_PCT.evaDimaDirectExtra}%), машины ${BONUS_PCT.evaDimaCar}% от нетто, доп. доходы (трансфер) ${BONUS_PCT.evaDimaExtra}%. Татьяна: ${BONUS_PCT.tatyana}% от брутто.`,
      "Комиссия — по фактически прожитому (решение 08.12.2026): бронь, которая переходит через границу месяца, делится по ночам (машины — по суткам аренды), в месяц идёт только доля его ночей. Долгосрочные (с платежом в месяц или длиннее месяца) — с денег, фактически полученных в месяце (депозит/аванс за последний месяц не считается). Тренировочные записи «ТЕСТ…» не учитываются. «Броней» — сколько броней прожито в месяце хотя бы одну ночь. Нетто = сумма брони − комиссия площадки. Отменённые и тестовые брони не считаются. Выплачивается после закрытия месяца.",
      "«Выплачено» — расходы по статьям «Комиссионные Ева и Дима» и «Комиссионные Татьяны» в этом месяце; импорт и записи «ТЕСТ …» не считаются.",
      "Брони заводятся в системе с 01.11.2026 — за более ранние месяцы начисление неполное.",
      ...reviewNote(excludedReview),
    ],
    headers,
    rows,
    bold: [rows.length - 1],
    excludedReview,
    extra: detailRows.length
      ? [
          {
            title: "Разбивка по броням",
            headers: ["Месяц", "Бронь", "Объект", "Канал", "Даты", "Доля в месяце", "Нетто в месяце", "Брутто в месяце", "Ева и Дима", "Татьяна"],
            rows: detailRows,
            bold: [detailRows.length - 1],
          },
        ]
      : undefined,
  };
}

// ----------------------------------------------------------------------------- единая точка входа и вывод

export async function buildReport(
  kind: ReportKind,
  p: Period,
  opts: { assetId?: string; alloc?: boolean; includeImported?: boolean } = {},
): Promise<ReportTable> {
  switch (kind) {
    case "objects":
    case "months":
      return buildResults(kind, p, opts);
    case "owners":
      return buildOwners(p);
    case "cash":
      return buildCash(p, opts.includeImported ?? false);
    case "bonus":
      return buildBonus(p);
  }
}

export function isReportKind(v: string | undefined): v is ReportKind {
  return !!v && v in REPORT_TITLES;
}

export function cellText(c: Cell): string {
  if (typeof c === "string") return c;
  if ("kop" in c) return formatKop(c.kop);
  return c.pct === null ? "—" : `${c.pct.toFixed(0)}%`;
}

const kopOf = (c: Cell) => (typeof c === "object" && c && "kop" in c ? c.kop : 0);

/** Текст расчёта премий для Telegram (прошлый месяц по умолчанию — parsePeriod). */
export async function formatBonusForBot(p?: Period): Promise<string> {
  const period = p ?? parsePeriod({});
  const table = await buildBonus(period);
  const lines: string[] = [`Премии сотрудников · ${period.label}`, ""];
  for (const row of table.rows) {
    const month = cellText(row[0]);
    const deals = cellText(row[1]);
    const edAcc = kopOf(row[7]);
    const edPaid = kopOf(row[8]);
    const tatAcc = kopOf(row[9]);
    const tatPaid = kopOf(row[10]);
    if (month === "Итого" && table.rows.length > 2) {
      lines.push("");
    }
    lines.push(
      `${month === "Итого" ? "Итого" : month} · броней ${deals}`,
      `Нетто квартир ${cellText(row[2])} (прямые ${cellText(row[3])}) · машины ${cellText(row[4])} · доп. ${cellText(row[5])} · брутто ${cellText(row[6])}`,
      `Ева и Дима: начислено ${formatKop(edAcc)}, выплачено ${formatKop(edPaid)}, к выплате ${formatKop(edAcc - edPaid)}`,
      `Татьяна: начислено ${formatKop(tatAcc)}, выплачено ${formatKop(tatPaid)}, к выплате ${formatKop(tatAcc - tatPaid)}`,
      "",
    );
  }
  const detail = table.extra?.[0];
  if (detail?.rows.length) {
    lines.push("По броням:", "");
    for (const r of detail.rows) {
      if (cellText(r[0]) === "Итого") {
        lines.push(`Итого: Ева и Дима ${cellText(r[8])}, Татьяна ${cellText(r[9])}`);
        continue;
      }
      lines.push(
        `${cellText(r[1])} · ${cellText(r[2])} · ${cellText(r[3])}`,
        `  ${cellText(r[4])} · доля ${cellText(r[5])} · нетто ${cellText(r[6])} · брутто ${cellText(r[7])}`,
        `  Ева+Дима ${cellText(r[8])} · Татьяна ${cellText(r[9])}`,
        "",
      );
    }
  }
  lines.push("По прожитым ночам месяца. Тест и импорт в «выплачено» не входят.");
  return lines.filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n").trim();
}

/** CSV для Excel: разделитель «;», запятая в дробях, BOM, суммы числами без пробелов. */
export function toCsv(t: ReportTable): string {
  const esc = (s: string) => (/[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const num = (c: Cell) => (typeof c === "string" ? c : "kop" in c ? (c.kop / 100).toFixed(2).replace(".", ",") : c.pct === null ? "" : c.pct.toFixed(1).replace(".", ","));
  const block = (title: string, headers: string[], rows: Cell[][]) => [[title], [], headers, ...rows.map((r) => r.map(num)), []];
  const lines = [[t.title], ...t.notes.map((n) => [n]), [], t.headers, ...t.rows.map((r) => r.map(num)), []];
  for (const x of t.extra ?? []) lines.push(...block(x.title, x.headers, x.rows));
  return "﻿" + lines.map((l) => l.map(esc).join(";")).join("\r\n") + "\r\n";
}
