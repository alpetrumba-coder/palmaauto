"use server";

import { revalidatePath } from "next/cache";

import { buildDealData, type DealInput } from "@/lib/deal-build";
import { formatKop, parseMoneyToKop } from "@/lib/money";
import { prisma } from "@/lib/prisma";
import { requireAdminPanelSession, requireOwner } from "@/lib/require-admin-panel";

export type { DealInput };
export type DealResult = { ok: true; id: string } | { ok: false; error: string };

// Аренда машины живёт в брони сайта: правка здесь затёрлась бы при следующей синхронизации.
const SITE_BOOKING_ERROR = "Эта аренда создана из брони машины на сайте — меняйте или отменяйте саму бронь (Шахматка → Машины), карточка обновится сама.";

function revalidate(id?: string) {
  revalidatePath("/admin-panel/accounting");
  revalidatePath("/admin-panel/accounting/deals");
  if (id) revalidatePath(`/admin-panel/accounting/deals/${id}`);
}

export async function createDealAction(input: DealInput): Promise<DealResult> {
  const me = await requireAdminPanelSession();
  const asset = input.assetId ? await prisma.asset.findUnique({ where: { id: input.assetId }, select: { kind: true } }) : null;
  if (asset?.kind === "CAR") return { ok: false, error: "Аренду машины заводите бронью на шахматке «Машины» — карточка с номером появится сама." };
  const res = await buildDealData(input);
  if ("error" in res) return { ok: false, error: res.error };
  const deal = await prisma.deal.create({ data: { ...res.data, createdBy: me.name } });
  revalidate(deal.id);
  return { ok: true, id: deal.id };
}

export async function updateDealAction(id: string, input: DealInput): Promise<DealResult> {
  await requireAdminPanelSession();
  const existing = await prisma.deal.findUnique({ where: { id } });
  if (!existing) return { ok: false, error: "Заезд/аренда не найдены." };
  if (existing.status !== "ACTIVE") return { ok: false, error: existing.status === "TEST" ? "Тестовую бронь нельзя изменить." : "Отменённый нельзя изменить." };
  if (existing.siteBookingId) return { ok: false, error: SITE_BOOKING_ERROR };
  const res = await buildDealData(input, id);
  if ("error" in res) return { ok: false, error: res.error };
  await prisma.deal.update({ where: { id }, data: res.data });
  revalidate(id);
  return { ok: true, id };
}

/** Отмена заезда: запись и привязанные операции остаются (например, для возврата денег), но даты освобождаются. */
export async function cancelDealAction(id: string): Promise<DealResult> {
  await requireAdminPanelSession();
  const existing = await prisma.deal.findUnique({ where: { id } });
  if (!existing) return { ok: false, error: "Заезд/аренда не найдены." };
  if (existing.status !== "ACTIVE") return { ok: false, error: existing.status === "TEST" ? "Это тестовая бронь." : "Уже отменён." };
  if (existing.siteBookingId) return { ok: false, error: SITE_BOOKING_ERROR };
  await prisma.deal.update({ where: { id }, data: { status: "CANCELLED" } });
  revalidate(id);
  return { ok: true, id };
}

/** Долгосрочная бронь: фиксированный платёж в месяц (пусто — полные месяцы поровну). Форма на карточке брони. */
export async function setDealMonthlyAction(id: string, formData: FormData): Promise<void> {
  const me = await requireAdminPanelSession();
  const raw = String(formData.get("monthly") ?? "").trim();
  const kop = raw ? parseMoneyToKop(raw) : null;
  if (raw && (kop === null || kop <= 0)) return;
  const existing = await prisma.deal.findUnique({ where: { id }, select: { monthlyKop: true } });
  if (!existing || existing.monthlyKop === kop) return;
  await prisma.deal.update({ where: { id }, data: { monthlyKop: kop } });
  await prisma.dealChange.create({
    data: { dealId: id, source: "system", text: `Платёж в месяц: ${existing.monthlyKop ? formatKop(existing.monthlyKop) : "поровну"} → ${kop ? formatKop(kop) : "поровну"} (${me.name})` },
  });
  revalidate(id);
  revalidatePath("/admin-panel/accounting/expected");
}

/** Пометить бронь тестовой: остаётся в базе, но нигде не учитывается. Только владелец; операции по брони должны быть аннулированы. */
export async function markDealTestAction(id: string): Promise<void> {
  const me = await requireOwner();
  const deal = await prisma.deal.findUnique({ where: { id }, select: { status: true, siteBookingId: true, operations: { where: { voidedAt: null }, select: { id: true } } } });
  if (!deal || deal.status === "TEST" || deal.operations.length) return;
  await prisma.deal.update({ where: { id }, data: { status: "TEST" } });
  // бронь машины с сайта — тестовой помечается и сама бронь (не попадёт в отчёты сайта и синхронизацию)
  if (deal.siteBookingId) await prisma.booking.update({ where: { id: deal.siteBookingId }, data: { isTest: true } }).catch(() => undefined);
  await prisma.dealChange.create({ data: { dealId: id, source: "system", text: `Помечена тестовой (${me.name}): остаётся в базе, в учёте не участвует` } });
  revalidate(id);
}
