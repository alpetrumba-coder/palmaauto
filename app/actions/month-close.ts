"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { setSetting } from "@/lib/app-settings";
import { formatKop, parseMoneyToKop } from "@/lib/money";
import { CLOSED_THROUGH_KEY, getMonthCloseData, isMonth, monthGenitive, monthLabel, monthRange, overrunQuestionText, shiftMonth, type Overrun } from "@/lib/month-close";
import { prisma } from "@/lib/prisma";
import { requireOwner } from "@/lib/require-admin-panel";
import { sendStaffQuestion } from "@/lib/staff-questions";

const page = (month: string, q: Record<string, string> = {}) => `/admin-panel/accounting/close?${new URLSearchParams({ m: month, ...q }).toString()}`;

function back(month: string, q: Record<string, string> = {}): never {
  revalidatePath("/admin-panel/accounting/close");
  redirect(page(month, q));
}

async function askOne(o: Overrun, month: string, by: string): Promise<string | null> {
  const staff = await prisma.staffUser.findFirst({ where: { name: o.createdBy, active: true }, select: { id: true, name: true, telegramChatId: true } });
  if (!staff?.telegramChatId) return `№${o.number}: записал(а) «${o.createdBy}» — такого сотрудника с Telegram нет, спросите сами.`;
  const { text, options } = overrunQuestionText(o, formatKop);
  const q = await prisma.staffQuestion.create({
    data: {
      createdBy: by,
      staffId: staff.id,
      staffName: staff.name,
      topic: `Закрытие ${monthGenitive(month)} · сверх нормы`,
      dealNumber: o.deal?.number ?? null,
      operationId: o.id,
      text,
      options,
    },
  });
  const err = await sendStaffQuestion(q.id);
  return err ? `№${o.number}: ${err}` : null;
}

/** Спросить сотрудника о расходе сверх нормы (одна операция или все без вопроса и без согласования). */
export async function askOverrunAction(month: string, opId: string | null): Promise<void> {
  const me = await requireOwner();
  if (!isMonth(month)) back(month);
  const data = await getMonthCloseData(month);
  const list = data.overruns.filter((o) => (opId ? o.id === opId : !o.question && !o.approvedBy));
  const errors: string[] = [];
  for (const o of list) {
    const e = await askOne(o, month, me.name);
    if (e) errors.push(e);
  }
  back(month, errors.length ? { err: errors.join(" · ") } : { ok: `Отправлено вопросов: ${list.length}` });
}

/** Согласовать расход сверх нормы (с пояснением). */
export async function approveOverrunAction(month: string, opId: string, formData: FormData): Promise<void> {
  const me = await requireOwner();
  const note = String(formData.get("note") ?? "").trim();
  await prisma.operation.update({ where: { id: opId }, data: { approvedBy: me.name, approvedAt: new Date(), approvalNote: note || null } });
  back(month);
}

/** Закрыть месяц: запрет операций по последний день месяца включительно, снимок остатков (система и факт) и проверок. */
export async function closeMonthAction(month: string, formData: FormData): Promise<void> {
  const me = await requireOwner();
  if (!isMonth(month)) back(month);
  const data = await getMonthCloseData(month);
  if (!data.canClose) back(month, { err: data.closeBlockReason ?? "Месяц закрыть нельзя." });
  const balances = data.balances.map((b) => {
    const raw = String(formData.get(`fact_${b.id}`) ?? "").trim();
    const factKop = raw ? parseMoneyToKop(raw) : null;
    return { name: b.name, systemKop: b.endKop, factKop };
  });
  const note = String(formData.get("note") ?? "").trim() || null;
  const snapshot = {
    balances,
    issues: {
      overrunsNotApproved: data.overruns.filter((o) => !o.approvedBy).map((o) => o.number),
      checkoutsWithoutCleaning: data.checkouts.filter((c) => c.noCleaning).map((c) => c.number),
      checkoutsWithoutLaundry: data.checkouts.filter((c) => c.noLaundry).map((c) => c.number),
      unpaid: data.unpaid.map((u) => ({ deal: u.number, kop: u.amountKop, date: u.date })),
      openQuestions: data.openQuestions.map((q) => q.number),
      needsReview: data.needsReview.map((r) => r.number),
    },
  };
  await prisma.monthClosing.create({ data: { month, action: "close", by: me.name, note, snapshot } });
  await setSetting(CLOSED_THROUGH_KEY, monthRange(month).toStr, { by: me.name });
  revalidatePath("/admin-panel/accounting");
  back(month, { ok: `Месяц ${monthLabel(month)} закрыт.` });
}

/** Открыть последний закрытый месяц обратно — только с причиной; граница сдвигается на предыдущий закрытый месяц. */
export async function reopenMonthAction(month: string, formData: FormData): Promise<void> {
  const me = await requireOwner();
  const reason = String(formData.get("reason") ?? "").trim();
  if (!reason) back(month, { err: "Напишите, зачем открываете месяц: это попадёт в журнал." });
  const data = await getMonthCloseData(month);
  if (!data.canReopen) back(month, { err: "Открыть можно только последний закрытый месяц." });
  await prisma.monthClosing.create({ data: { month, action: "reopen", by: me.name, note: reason } });
  // предыдущий месяц остаётся закрытым, если он был закрыт (последнее действие по нему — close)
  const prev = shiftMonth(month, -1);
  const last = await prisma.monthClosing.findFirst({ where: { month: prev }, orderBy: { at: "desc" } });
  if (last?.action === "close") await setSetting(CLOSED_THROUGH_KEY, monthRange(prev).toStr, { by: me.name });
  else await setSetting(CLOSED_THROUGH_KEY, "", { by: me.name });
  revalidatePath("/admin-panel/accounting");
  back(month, { ok: `Месяц ${monthLabel(month)} открыт: операции снова можно править. Не забудьте закрыть его снова.` });
}
