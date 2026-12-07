/**
 * Предоплаты через RealtyCalendar («Корзина» Авито, модуль бронирования сайта) — решение владельца 07.12.2026.
 * RC сам переводит их на привязанный счёт СБП (Карта Х) и пишет об этом в оповещениях (колокольчик):
 *  - «Предоплата 4000.0₽ по брони … поступила на счёт платёжной системы» — «2026-12-19 на привязанный счёт СБП будут переведены 4000.0₽ …»;
 *  - «Оплата 4000.0 руб. по бронированиям переведены на привязанный счёт СБП» — деньги ушли на Карту Х.
 * Раз в день (вместе со сверкой RC) система читает оповещения:
 *  - по каждому переводу, если по этой брони ещё нет такого прихода на Карту Х, записывает приход сама
 *    (дата — день перевода, sourceRef rc:payout:<id оповещения>) и сообщает Татьяне в Telegram;
 *  - ожидаемые переводы запоминает (настройка rc.pendingPayouts) — «Ожидаем поступлений» показывает их с точной датой.
 */
import { getAccountingStartDate } from "@/lib/accounting";
import { getSetting, setSetting } from "@/lib/app-settings";
import { PENDING_PAYOUTS_KEY, type PendingPayout } from "@/lib/rc-pending";
import { ensureCommissionPair } from "@/lib/deal-commission";
import { formatKop } from "@/lib/money";
import { buildOperationData } from "@/lib/operation-build";
import { rcFetchMessages, type RcMessage } from "@/lib/rc-client";
import { prisma } from "@/lib/prisma";
import { sendMessage } from "@/lib/telegram";

export const RC_PAYOUT_ACCOUNT = "Карта Х";
export const RC_PAYOUT_CREATED_BY = "RealtyCalendar (авто)";
/** Кому сообщать о записанных переводах (решение владельца 07.12). */
export const RC_PAYOUT_NOTIFY = "Татьяна";
const LAST_RUN_KEY = "rc.payouts.lastRun";


const toKop = (s: string) => Math.round(Number(s.replace(",", ".")) * 100);
const BANK_FEE_CATEGORY = "Банковская комиссия";
/** Комиссия платёжной системы RC за перевод на СБП, коп.: 3,5% + 40 ₽. */
export const rcPayoutFeeKop = (kop: number) => Math.round(kop * 0.035) + 4000;
const dmy = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;

/** Перевод состоялся: сумма из заголовка «Оплата 4000.0 руб. …». */
export function parseDone(m: RcMessage): { kop: number; date: string } | null {
  if (!/переведены на привязанный сч[её]т СБП/i.test(m.title)) return null;
  const a = m.title.match(/Оплата\s+([\d.,]+)\s*руб/i) ?? m.content.match(/предоплата\s+([\d.,]+)\s*₽/i);
  return a ? { kop: toKop(a[1]), date: m.created_at.slice(0, 10) } : null;
}

/** Перевод ожидается: «2026-12-19 на привязанный счёт СБП будут переведены 4000.0₽». */
export function parsePending(m: RcMessage): { kop: number; date: string } | null {
  const a = m.content.match(/(\d{4}-\d{2}-\d{2})\s+на привязанный сч[её]т СБП будут переведены\s+([\d.,]+)\s*₽/i);
  return a ? { date: a[1], kop: toKop(a[2]) } : null;
}

const INCOME_NAMES = {
  car: ["Доходы от сдачи машин в аренду посуточно"],
  long: ["Доходы от сдачи недвижимости в аренду долгосрочно"],
  short: ["Доходы от сдачи недвижимости в аренду посуточно"],
};

export type PayoutRunResult = { recorded: number[]; already: number; problems: string[]; pending: number };

export async function syncRcPayouts(token?: string): Promise<PayoutRunResult> {
  const start = (await getAccountingStartDate()) ?? new Date(Date.now() - 45 * 86400000).toISOString().slice(0, 10);
  const since = new Date(Math.max(Date.parse(`${start}T00:00:00Z`), Date.now() - 60 * 86400000)).toISOString().slice(0, 10);
  const messages = await rcFetchMessages(since, token);
  const account = await prisma.cashAccount.findFirst({ where: { name: RC_PAYOUT_ACCOUNT }, select: { id: true } });
  if (!account) return { recorded: [], already: 0, problems: [`Нет кассы «${RC_PAYOUT_ACCOUNT}»`], pending: 0 };

  const res: PayoutRunResult = { recorded: [], already: 0, problems: [], pending: 0 };
  const done = new Set<string>(); // rcId:kop — перевод уже состоялся
  const notes: string[] = [];

  for (const m of [...messages].reverse()) {
    const p = parseDone(m);
    if (!p || !m.event?.id) continue;
    done.add(`${m.event.id}:${p.kop}`);
    if (p.date < start) continue;
    const ref = `rc:payout:${m.id}`;
    if (await prisma.operation.findFirst({ where: { sourceRef: ref }, select: { id: true } })) {
      res.already++;
      continue;
    }
    const deal = await prisma.deal.findFirst({
      where: { rcBookingId: m.event.id },
      select: { id: true, number: true, guestName: true, startDate: true, endDate: true, asset: { select: { name: true, kind: true } } },
    });
    if (!deal) {
      res.problems.push(`перевод ${formatKop(p.kop)} от ${dmy(p.date)} — бронь RC №${m.event.id} не найдена`);
      continue;
    }
    // уже записан руками (любой датой) — не дублируем
    const same = await prisma.operation.findFirst({ where: { dealId: deal.id, accountId: account.id, type: "INCOME", voidedAt: null, amountKop: p.kop }, select: { id: true } });
    if (same) {
      res.already++;
      continue;
    }
    const nights = Math.round((deal.endDate.getTime() - deal.startDate.getTime()) / 86400000);
    const names = deal.asset.kind === "CAR" ? INCOME_NAMES.car : nights >= 28 ? INCOME_NAMES.long : INCOME_NAMES.short;
    const cat = await prisma.category.findFirst({ where: { kind: "INCOME", name: { in: names } }, select: { id: true } });
    const built = await buildOperationData({
      date: p.date,
      type: "INCOME",
      amount: String(p.kop / 100),
      accountId: account.id,
      toAccountId: "",
      categoryId: cat?.id ?? "",
      assetId: "",
      dealId: deal.id,
      comment: `Предоплата через RealtyCalendar — переведена на СБП (Карта Х) ${dmy(p.date)}; записано автоматически по оповещению RC`,
    });
    if ("error" in built) {
      res.problems.push(`бронь №${deal.number}, ${formatKop(p.kop)} от ${dmy(p.date)}: ${built.error}`);
      continue;
    }
    const op = await prisma.operation.create({ data: { ...built.data, sourceRef: ref, createdBy: RC_PAYOUT_CREATED_BY } });
    await ensureCommissionPair(op.id).catch((e) => console.error("[rc-payouts] commission", e instanceof Error ? e.message : e));
    res.recorded.push(op.number);
    // комиссия платёжной системы RC за перевод: 3,5% + 40 ₽ (по выпискам Т-Банка: 13.11 3 200 → 3 048, 03.12 4 000 → 3 820)
    const feeKop = rcPayoutFeeKop(p.kop);
    const feeCat = await prisma.category.findFirst({ where: { name: BANK_FEE_CATEGORY }, select: { id: true } });
    let feeNo: number | null = null;
    if (feeCat && feeKop > 0) {
      const fee = await prisma.operation.create({
        data: {
          date: op.date,
          type: "EXPENSE",
          amountKop: feeKop,
          accountId: account.id,
          categoryId: feeCat.id,
          dealId: deal.id,
          assetId: op.assetId,
          sourceRef: `rc:payout-fee:${m.id}`,
          createdBy: RC_PAYOUT_CREATED_BY,
          comment: `Комиссия платёжной системы RealtyCalendar за перевод предоплаты ${formatKop(p.kop)} на СБП (3,5% + 40 ₽) — к операции №${op.number}`,
        },
      });
      feeNo = fee.number;
    }
    notes.push(
      `💳 RealtyCalendar перевёл на Карту Х (СБП) предоплату по брони №${deal.number} (${deal.asset.name}, ${deal.guestName}, ${dmy(deal.startDate.toISOString())}–${dmy(deal.endDate.toISOString())}), ${dmy(p.date)}:\n` +
        `оплата гостя ${formatKop(p.kop)}, комиссия платёжной системы ${formatKop(feeKop)}, на карту ${formatKop(p.kop - feeKop)}.\n` +
        `Записал: приход №${op.number}${feeNo ? `, комиссия №${feeNo}` : ""}. Повторно вносить не нужно. Если на карту пришло другое — напишите владельцу.`,
    );
  }

  // ожидаемые переводы (ещё не состоявшиеся)
  const pending: PendingPayout[] = [];
  for (const m of messages) {
    const p = parsePending(m);
    if (!p || !m.event?.id || done.has(`${m.event.id}:${p.kop}`)) continue;
    if (!pending.some((x) => x.rcId === m.event!.id && x.kop === p.kop)) pending.push({ rcId: m.event.id, date: p.date, kop: p.kop });
  }
  res.pending = pending.length;
  await setSetting(PENDING_PAYOUTS_KEY, JSON.stringify(pending), { by: "Система (RealtyCalendar)" });

  if (res.problems.length) notes.push(`⚠️ Переводы RealtyCalendar, которые не удалось записать:\n• ${res.problems.join("\n• ")}\nЗапишите вручную или напишите владельцу.`);
  if (notes.length) {
    const t = await prisma.staffUser.findFirst({ where: { name: RC_PAYOUT_NOTIFY, active: true, telegramChatId: { not: null } }, select: { telegramChatId: true } });
    if (t?.telegramChatId) for (const n of notes) await sendMessage(t.telegramChatId, n).catch((e) => console.error("[rc-payouts] notify", e instanceof Error ? e.message : e));
  }
  return res;
}

/** Раз в день после 08:00 МСК (не чаще чем раз в 20 часов). */
export async function syncRcPayoutsIfDue(): Promise<PayoutRunResult | null> {
  const now = new Date();
  if (now.getUTCHours() < 5) return null;
  const last = await getSetting(LAST_RUN_KEY);
  if (last && now.getTime() - Date.parse(last) < 20 * 3600_000) return null;
  await setSetting(LAST_RUN_KEY, now.toISOString(), { by: "Система (RealtyCalendar)" });
  return syncRcPayouts();
}
