/**
 * Закрытие месяца (решение владельца 05.12.2026).
 * Перед закрытием на странице «Закрытие месяца» проверяем:
 *  1) расходы сверх нормы (уборка, стирка — lib/expense-norms.ts): каждому — вопрос сотруднику через бота и отметка «согласовано»;
 *  2) заезды месяца без уборки (уборка — к заезду, перед которым убирали) и выезды без стирки;
 *  3) деньги, которые должны были прийти до конца месяца, но их нет в учёте;
 *  4) открытые вопросы сотрудникам;
 *  5) операции «проверить»;
 *  6) остатки касс на конец месяца — сверяем с фактом (наличные пересчитать, карты — по выписке).
 * Закрытый месяц: операции с датой в нём нельзя добавить, изменить или аннулировать никому (триггер в базе по настройке
 * accounting.closedThrough). Исправить — владелец открывает месяц обратно с причиной (пишется в журнал), правит и закрывает снова.
 * Закрывать можно только по порядку: следующий месяц после последнего закрытого.
 */
import { getAccountingStartDate } from "@/lib/accounting";
import { getSetting } from "@/lib/app-settings";
import { CLEANING_CATEGORY, expenseNormKop, LAUNDRY_NORM_CATEGORY, normLabel } from "@/lib/expense-norms";
import { getExpectedReceipts, type ExpectedReceipt } from "@/lib/expected-receipts";
import { prisma } from "@/lib/prisma";

export const CLOSED_THROUGH_KEY = "accounting.closedThrough";
const DAY = 86400000;
const MONTHS = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"];
const MONTHS_GEN = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];

export const isMonth = (s: string | undefined | null): s is string => !!s && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

export function monthRange(month: string): { from: Date; to: Date; fromStr: string; toStr: string } {
  const [y, m] = month.split("-").map(Number);
  const from = new Date(Date.UTC(y, m - 1, 1));
  const to = new Date(Date.UTC(y, m, 0));
  return { from, to, fromStr: from.toISOString().slice(0, 10), toStr: to.toISOString().slice(0, 10) };
}

export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}

export function monthGenitive(month: string): string {
  const [, m] = month.split("-").map(Number);
  return MONTHS_GEN[m - 1];
}

export function shiftMonth(month: string, k: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + k, 1));
  return d.toISOString().slice(0, 7);
}

/** Последний день последнего закрытого месяца (YYYY-MM-DD) или null. */
export async function getClosedThrough(): Promise<string | null> {
  const v = await getSetting(CLOSED_THROUGH_KEY);
  return v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}

/** Понятная ошибка для формы и бота: дата в закрытом месяце. */
export async function closedMonthError(date: Date): Promise<string | null> {
  const closed = await getClosedThrough();
  if (!closed || date.toISOString().slice(0, 10) > closed) return null;
  const c = new Date(`${closed}T00:00:00Z`).toLocaleDateString("ru-RU", { timeZone: "UTC" });
  return `Месяц закрыт: операции по ${c} включительно добавлять и менять нельзя. Если нужно исправить — попросите владельца открыть месяц обратно.`;
}

export type CloseBalance = { id: string; name: string; responsible: string | null; openingKop: number; endKop: number };

/** Остатки касс на конец дня toStr: начальный остаток + операции с даты начала учёта по toStr включительно. */
export async function balancesAt(toStr: string): Promise<CloseBalance[]> {
  const start = await getAccountingStartDate();
  const date = { ...(start ? { gte: new Date(`${start}T00:00:00Z`) } : {}), lte: new Date(`${toStr}T00:00:00Z`) };
  const [accounts, byAccount, transfersIn] = await Promise.all([
    prisma.cashAccount.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }] }),
    prisma.operation.groupBy({ by: ["accountId", "type"], where: { voidedAt: null, isImported: false, date }, _sum: { amountKop: true } }),
    prisma.operation.groupBy({ by: ["toAccountId"], where: { voidedAt: null, isImported: false, type: "TRANSFER", toAccountId: { not: null }, date }, _sum: { amountKop: true } }),
  ]);
  const sum = (id: string, t: string) => byAccount.find((r) => r.accountId === id && r.type === t)?._sum.amountKop ?? 0;
  return accounts
    .map((a) => ({
      id: a.id,
      name: a.name,
      responsible: a.responsible,
      active: a.active,
      openingKop: a.openingKop,
      endKop:
        a.openingKop + sum(a.id, "INCOME") - sum(a.id, "EXPENSE") - sum(a.id, "HANDOVER") - sum(a.id, "TRANSFER") + (transfersIn.find((r) => r.toAccountId === a.id)?._sum.amountKop ?? 0),
    }))
    .filter((a) => a.active || a.endKop !== 0)
    .map(({ active: _a, ...rest }) => rest);
}

export type Overrun = {
  id: string;
  number: number;
  date: string;
  amountKop: number;
  normKop: number;
  norm: string;
  category: string;
  assetName: string | null;
  deal: { id: string; number: number; guestName: string } | null;
  comment: string | null;
  createdBy: string;
  approvedBy: string | null;
  approvalNote: string | null;
  question: { number: number; status: string; answer: string | null } | null;
};

export type CheckoutGap = {
  dealId: string;
  number: number;
  guestName: string;
  assetName: string;
  startDate: string;
  endDate: string;
  /** Заезд в этом месяце, а уборки перед ним нет. */
  noCleaning: boolean;
  /** Выезд в этом месяце, а стирки нет. */
  noLaundry: boolean;
  /** Операции по объекту рядом с выездом без привязки к брони — возможно, это они. */
  nearby: { number: number; category: string; amountKop: number }[];
};

export type MonthQuestion = {
  id: string;
  number: number;
  createdAt: Date;
  createdBy: string;
  staffName: string;
  topic: string | null;
  dealNumber: number | null;
  text: string;
  status: string;
  answer: string | null;
  answeredAt: Date | null;
  resolution: string | null;
};

export type MonthItem = {
  id: string;
  kind: string;
  createdAt: Date;
  createdBy: string;
  title: string;
  details: string | null;
  status: string;
  resolution: string | null;
  doneBy: string | null;
  doneAt: Date | null;
  accountId: string | null;
  factKop: number | null;
};

export type MonthCloseData = {
  month: string;
  from: string;
  to: string;
  closedThrough: string | null;
  isClosed: boolean;
  /** Можно закрыть сейчас: месяц прошёл и он следующий после последнего закрытого. */
  canClose: boolean;
  closeBlockReason: string | null;
  canReopen: boolean;
  overruns: Overrun[];
  checkouts: CheckoutGap[];
  unpaid: ExpectedReceipt[];
  /** Вопросы сотрудникам по этому месяцу (все, включая разобранные) — журнал «кого спросили, кто ответил». */
  questions: MonthQuestion[];
  /** Открытые вопросы без привязки к месяцу (старые) — чтобы не потерялись. */
  otherOpenQuestions: number;
  /** Пункты «что выяснить», записи журнала и сверка остатков. */
  items: MonthItem[];
  /** Доходы и расходы месяца (как в отчёте «по объектам»). */
  money: { incomeKop: number; expenseKop: number };
  /** Чек-лист готовности: всё ok — месяц можно закрывать (после обзора владельцу). */
  checklist: { key: string; label: string; ok: boolean; detail: string }[];
  ready: boolean;
  needsReview: { number: number; date: string; amountKop: number; reviewNote: string | null }[];
  balances: CloseBalance[];
  journal: { month: string; action: string; at: Date; by: string; note: string | null }[];
};

export async function getMonthCloseData(month: string, today = new Date()): Promise<MonthCloseData> {
  const { from, to, fromStr, toStr } = monthRange(month);
  const closedThrough = await getClosedThrough();
  const isClosed = !!closedThrough && toStr <= closedThrough;
  const todayStr = today.toISOString().slice(0, 10);
  const nextToClose = closedThrough ? shiftMonth(closedThrough.slice(0, 7), 1) : null;
  let closeBlockReason: string | null = null;
  if (isClosed) closeBlockReason = "Месяц уже закрыт.";
  else if (toStr >= todayStr) closeBlockReason = "Месяц ещё не закончился.";
  else if (nextToClose && month !== nextToClose) closeBlockReason = `Закрывать по порядку: сначала ${monthLabel(nextToClose)}.`;
  const canReopen = isClosed && closedThrough === toStr;

  const dateIn = { gte: from, lte: to };
  const [normCats, cleaningCat, laundryCat] = await Promise.all([
    prisma.category.findMany({ where: { name: { in: [CLEANING_CATEGORY, LAUNDRY_NORM_CATEGORY] } }, select: { id: true } }),
    prisma.category.findFirst({ where: { name: CLEANING_CATEGORY }, select: { id: true } }),
    prisma.category.findFirst({ where: { name: LAUNDRY_NORM_CATEGORY }, select: { id: true } }),
  ]);

  // 1) сверх нормы
  const normOps = await prisma.operation.findMany({
    where: { voidedAt: null, type: "EXPENSE", date: dateIn, categoryId: { in: normCats.map((c) => c.id) } },
    include: { category: { select: { name: true } }, asset: { select: { name: true } }, deal: { select: { id: true, number: true, guestName: true } } },
    orderBy: [{ date: "asc" }, { number: "asc" }],
  });
  const over = normOps.filter((o) => {
    const n = expenseNormKop(o.category?.name, o.asset?.name);
    return n !== null && o.amountKop > n;
  });
  const qs = over.length
    ? await prisma.staffQuestion.findMany({ where: { operationId: { in: over.map((o) => o.id) } }, orderBy: { createdAt: "desc" } })
    : [];
  const overruns: Overrun[] = over.map((o) => {
    const q = qs.find((x) => x.operationId === o.id);
    return {
      id: o.id,
      number: o.number,
      date: o.date.toISOString().slice(0, 10),
      amountKop: o.amountKop,
      normKop: expenseNormKop(o.category?.name, o.asset?.name) ?? 0,
      norm: normLabel(o.category?.name ?? "", o.asset?.name),
      category: o.category?.name ?? "",
      assetName: o.asset?.name ?? null,
      deal: o.deal,
      comment: o.comment,
      createdBy: o.createdBy,
      approvedBy: o.approvedBy,
      approvalNote: o.approvalNote,
      question: q ? { number: q.number, status: q.status, answer: q.answer } : null,
    };
  });

  // 2) уборка — к заезду, перед которым убирали (решение владельца 05.12): заезды месяца без уборки;
  //    стирка — после выезда: выезды месяца без стирки. Квартиры, с даты начала учёта.
  const start = await getAccountingStartDate();
  const since = start && start > fromStr ? new Date(`${start}T00:00:00Z`) : from;
  const include = { asset: { select: { name: true } }, operations: { where: { voidedAt: null, type: "EXPENSE" as const }, select: { categoryId: true } } };
  const [arrivals, departures] = await Promise.all([
    prisma.deal.findMany({ where: { status: "ACTIVE", asset: { kind: "APARTMENT" }, startDate: { gte: since, lte: to } }, include }),
    prisma.deal.findMany({ where: { status: "ACTIVE", asset: { kind: "APARTMENT" }, endDate: { gte: since, lte: to } }, include }),
  ]);
  const has = (d: (typeof arrivals)[number], catId: string | undefined) => !!catId && d.operations.some((o) => o.categoryId === catId);
  const gaps = new Map<string, CheckoutGap & { _assetId: string; _start: Date; _end: Date }>();
  const add = (d: (typeof arrivals)[number], k: "noCleaning" | "noLaundry") => {
    const g =
      gaps.get(d.id) ??
      {
        dealId: d.id,
        number: d.number,
        guestName: d.guestName,
        assetName: d.asset.name,
        startDate: d.startDate.toISOString().slice(0, 10),
        endDate: d.endDate.toISOString().slice(0, 10),
        noCleaning: false,
        noLaundry: false,
        nearby: [],
        _assetId: d.assetId,
        _start: d.startDate,
        _end: d.endDate,
      };
    g[k] = true;
    gaps.set(d.id, g);
  };
  for (const d of arrivals) if (cleaningCat && !has(d, cleaningCat.id)) add(d, "noCleaning");
  for (const d of departures) if (laundryCat && !has(d, laundryCat.id)) add(d, "noLaundry");
  const checkouts: CheckoutGap[] = [];
  for (const g of [...gaps.values()].sort((x, y) => x.startDate.localeCompare(y.startDate) || x.number - y.number)) {
    // расходы по объекту без привязки к брони рядом с заездом (уборка) или выездом (стирка) — возможно, это они
    const windows = [
      ...(g.noCleaning && cleaningCat ? [{ categoryId: cleaningCat.id, date: { gte: new Date(g._start.getTime() - 3 * DAY), lte: g._start } }] : []),
      ...(g.noLaundry && laundryCat ? [{ categoryId: laundryCat.id, date: { gte: new Date(g._end.getTime() - DAY), lte: new Date(g._end.getTime() + 3 * DAY) } }] : []),
    ];
    const near = windows.length
      ? await prisma.operation.findMany({
          where: { voidedAt: null, type: "EXPENSE", dealId: null, assetId: g._assetId, OR: windows },
          select: { number: true, amountKop: true, category: { select: { name: true } } },
        })
      : [];
    const { _assetId: _a, _start: _s, _end: _e, ...rest } = g;
    checkouts.push({ ...rest, nearby: near.map((n) => ({ number: n.number, category: n.category?.name ?? "", amountKop: n.amountKop })) });
  }

  // 3) деньги, которые ждали до конца месяца, а их нет
  const unpaid = (await getExpectedReceipts(today)).filter((r) => r.date <= toStr);

  // 4) открытые вопросы, 5) «проверить», 6) остатки
  const [monthQs, otherOpen, items, review, balances, journal, money] = await Promise.all([
    prisma.staffQuestion.findMany({ where: { month }, orderBy: { number: "asc" } }),
    prisma.staffQuestion.count({ where: { month: null, status: { not: "closed" } } }),
    prisma.monthCloseItem.findMany({ where: { month }, orderBy: { createdAt: "asc" } }),
    prisma.operation.findMany({ where: { voidedAt: null, needsReview: true, date: dateIn }, select: { number: true, date: true, amountKop: true, reviewNote: true }, orderBy: { number: "asc" } }),
    balancesAt(toStr),
    prisma.monthClosing.findMany({ where: { month }, orderBy: { at: "desc" }, take: 30 }),
    prisma.operation.groupBy({
      by: ["type"],
      where: { voidedAt: null, needsReview: false, type: { in: ["INCOME", "EXPENSE"] }, date: dateIn, category: { name: { not: { startsWith: "Служебное:" } } } },
      _sum: { amountKop: true },
    }),
  ]);

  // сверка остатков: последняя запись факта по каждой кассе
  const factOf = (accountId: string) => [...items].reverse().find((i) => i.kind === "balance" && i.accountId === accountId) ?? null;
  const balanceChecked = balances.map((b) => ({ b, f: factOf(b.id) }));
  const balanceOk = balanceChecked.every(({ b, f }) => f && f.status === "done" && (f.factKop === b.endKop || !!f.resolution));
  const todos = items.filter((i) => i.kind === "todo");
  const openQ = monthQs.filter((q) => q.status !== "closed");
  const checklist = [
    { key: "norms", label: "Расходы сверх нормы согласованы", ok: overruns.every((o) => !!o.approvedBy), detail: `${overruns.filter((o) => !o.approvedBy).length} не согласовано` },
    { key: "cleaning", label: "Уборка перед заездами и стирка после выездов", ok: checkouts.length === 0, detail: `${checkouts.length} брон.` },
    { key: "unpaid", label: "Ожидаемые деньги получены или объяснены", ok: unpaid.length === 0, detail: `${unpaid.length} брон.` },
    { key: "review", label: "Нет операций «проверить»", ok: review.length === 0, detail: `${review.length} опер.` },
    { key: "questions", label: "Вопросы сотрудникам разобраны", ok: openQ.length === 0, detail: `${openQ.length} открыто` },
    { key: "todos", label: "Пункты «что выяснить» закрыты", ok: todos.every((t) => t.status === "done"), detail: `${todos.filter((t) => t.status !== "done").length} открыто` },
    { key: "balances", label: "Остатки касс сверены с фактом", ok: balanceOk, detail: `${balanceChecked.filter(({ b, f }) => !(f && f.status === "done" && (f.factKop === b.endKop || f.resolution))).length} касс не сверено` },
  ];

  return {
    month,
    from: fromStr,
    to: toStr,
    closedThrough,
    isClosed,
    canClose: !closeBlockReason,
    closeBlockReason,
    canReopen,
    overruns,
    checkouts,
    unpaid,
    questions: monthQs.map((q) => ({
      id: q.id,
      number: q.number,
      createdAt: q.createdAt,
      createdBy: q.createdBy,
      staffName: q.staffName,
      topic: q.topic,
      dealNumber: q.dealNumber,
      text: q.text,
      status: q.status,
      answer: q.answer,
      answeredAt: q.answeredAt,
      resolution: q.resolution,
    })),
    otherOpenQuestions: otherOpen,
    items: items.map((i) => ({ id: i.id, kind: i.kind, createdAt: i.createdAt, createdBy: i.createdBy, title: i.title, details: i.details, status: i.status, resolution: i.resolution, doneBy: i.doneBy, doneAt: i.doneAt, accountId: i.accountId, factKop: i.factKop })),
    money: { incomeKop: money.find((m) => m.type === "INCOME")?._sum.amountKop ?? 0, expenseKop: money.find((m) => m.type === "EXPENSE")?._sum.amountKop ?? 0 },
    checklist,
    ready: checklist.every((c) => c.ok),
    needsReview: review.map((r) => ({ number: r.number, date: r.date.toISOString().slice(0, 10), amountKop: r.amountKop, reviewNote: r.reviewNote })),
    balances,
    journal: journal.map((j) => ({ month: j.month, action: j.action, at: j.at, by: j.by, note: j.note })),
  };
}

/** Текст вопроса сотруднику о расходе сверх нормы. */
export function overrunQuestionText(o: Overrun, fmt: (kop: number) => string): { text: string; options: string[] } {
  const d = new Date(`${o.date}T00:00:00Z`).toLocaleDateString("ru-RU", { timeZone: "UTC" });
  const where = [o.assetName, o.deal ? `бронь №${o.deal.number} (${o.deal.guestName})` : null].filter(Boolean).join(", ");
  const text =
    `Вы записали расход: операция №${o.number} от ${d} — «${o.category}», ${where || "без объекта"}, ${fmt(o.amountKop)}.` +
    (o.comment ? `\nКомментарий в записи: «${o.comment}».` : "") +
    `\n\nНорма — ${fmt(o.normKop)} (${o.norm}). Здесь на ${fmt(o.amountKop - o.normKop)} больше.` +
    `\nПочему дороже? Нам нужно это понимать и согласовать перед закрытием месяца.`;
  const options =
    o.category === CLEANING_CATEGORY
      ? ["Генеральная уборка (не плановая)", "Были дополнительные работы — напишу какие", "Ошибка в сумме — нужно исправить"]
      : ["Стирка сразу за несколько заездов", "Много белья (долгое проживание / много гостей)", "Ошибка в сумме — нужно исправить"];
  return { text, options };
}
