/**
 * Комиссия площадки (решение владельца 04.12.2026, «способ 2»): чтобы видеть, сколько отдаём агрегаторам, комиссия
 * записывается операциями. Сотрудник записывает только реальные деньги, которые пришли от гостя или площадки;
 * система сама добавляет в ту же кассу пару:
 *   приход — часть оплаты гостя, которую удержала площадка (в кассу не поступала),
 *   расход «Комиссия агрегатора» — та же сумма.
 * Остаток кассы от пары не меняется, а приходы по брони = сумма брони, расходы показывают комиссию.
 */
import { COMMISSION_CATEGORY } from "@/lib/accounting";
import { prisma } from "@/lib/prisma";

export const COMMISSION_PAIR_BY = "Система (комиссия площадки)";

/** После прихода по брони: добавить недостающую комиссию парой операций. Возвращает сумму комиссии (коп.) или 0. */
export async function ensureCommissionPair(opId: string): Promise<number> {
  const op = await prisma.operation.findUnique({
    where: { id: opId },
    select: { id: true, number: true, type: true, dealId: true, accountId: true, date: true, categoryId: true, assetId: true, voidedAt: true, createdBy: true },
  });
  if (!op || op.type !== "INCOME" || !op.dealId || op.voidedAt || op.createdBy === COMMISSION_PAIR_BY) return 0;
  const [deal, cat] = await Promise.all([
    prisma.deal.findUnique({ where: { id: op.dealId }, select: { number: true, commissionKop: true, assetId: true, channel: { select: { name: true } } } }),
    prisma.category.findFirst({ where: { name: COMMISSION_CATEGORY }, select: { id: true } }),
  ]);
  if (!deal || !cat || deal.commissionKop <= 0) return 0;
  const recorded = await prisma.operation.aggregate({ where: { dealId: op.dealId, voidedAt: null, type: "EXPENSE", categoryId: cat.id }, _sum: { amountKop: true } });
  const need = deal.commissionKop - (recorded._sum.amountKop ?? 0);
  if (need <= 0) return 0;
  const platform = deal.channel?.name ?? "площадка";
  const common = { date: op.date, accountId: op.accountId, dealId: op.dealId, assetId: op.assetId ?? deal.assetId, amountKop: need, createdBy: COMMISSION_PAIR_BY };
  await prisma.$transaction([
    prisma.operation.create({
      data: {
        ...common,
        type: "INCOME",
        categoryId: op.categoryId,
        comment: `Часть оплаты гостя, которую удержала ${platform} как комиссию — в кассу не поступала, записана для учёта комиссии (к операции №${op.number})`,
      },
    }),
    prisma.operation.create({
      data: { ...common, type: "EXPENSE", categoryId: cat.id, comment: `Комиссия ${platform} по брони №${deal.number} (к операции №${op.number})` },
    }),
  ]);
  return need;
}
