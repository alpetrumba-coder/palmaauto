"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { setSetting } from "@/lib/app-settings";
import { formatKop, parseMoneyToKop } from "@/lib/money";
import { CLOSED_THROUGH_KEY, getMonthCloseData, isMonth, monthGenitive, monthLabel, monthRange, overrunQuestionText, shiftMonth, type Overrun } from "@/lib/month-close";
import { prisma } from "@/lib/prisma";
import { requireOwner } from "@/lib/require-admin-panel";
import { sendStaffQuestion } from "@/lib/staff-questions";

const page = (month: string, q: Record<string, string> = {}, hash = "") =>
  `/admin-panel/accounting/close?${new URLSearchParams({ m: month, ...q }).toString()}${hash}`;

function back(month: string, q: Record<string, string> = {}, hash = ""): never {
  revalidatePath("/admin-panel/accounting/close");
  redirect(page(month, q, hash));
}

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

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
      month,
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
  const note = str(formData, "note");
  await prisma.operation.update({ where: { id: opId }, data: { approvedBy: me.name, approvedAt: new Date(), approvalNote: note || null } });
  back(month);
}

/** Вопрос сотруднику в рамках закрытия месяца: уходит в Telegram и попадает в журнал этого месяца. */
export async function askMonthQuestionAction(month: string, formData: FormData): Promise<void> {
  const me = await requireOwner();
  const staff = await prisma.staffUser.findUnique({ where: { id: str(formData, "staffId") }, select: { id: true, name: true } });
  const text = str(formData, "text");
  if (!staff || !text) back(month, { err: "Выберите сотрудника и напишите вопрос." }, "#questions");
  const dealRaw = str(formData, "deal").replace(/\D/g, "");
  const options = str(formData, "options")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 8);
  const q = await prisma.staffQuestion.create({
    data: {
      createdBy: me.name,
      staffId: staff.id,
      staffName: staff.name,
      topic: `Закрытие ${monthGenitive(month)}`,
      month,
      dealNumber: dealRaw ? Number(dealRaw) : null,
      text,
      options: options.length ? options : undefined,
    },
  });
  const err = await sendStaffQuestion(q.id);
  revalidatePath("/admin-panel/bot");
  back(month, err ? { err } : { ok: `Вопрос №${q.number} отправлен ${staff.name}.` }, "#questions");
}

/** Вопрос разобран: что сделали по ответу. */
export async function resolveMonthQuestionAction(month: string, id: string, formData: FormData): Promise<void> {
  const me = await requireOwner();
  const r = str(formData, "resolution");
  await prisma.staffQuestion.update({ where: { id }, data: { status: "closed", awaitingText: false, resolution: `${r || "Разобрано"} (${me.name})` } });
  revalidatePath("/admin-panel/bot");
  back(month, {}, "#questions");
}

/** Новый пункт «что выяснить». */
export async function addMonthItemAction(month: string, formData: FormData): Promise<void> {
  const me = await requireOwner();
  const title = str(formData, "title");
  if (!title) back(month, { err: "Напишите, что нужно выяснить." }, "#todo");
  await prisma.monthCloseItem.create({ data: { month, kind: "todo", createdBy: me.name, title, details: str(formData, "details") || null } });
  back(month, {}, "#todo");
}

/** Запись в журнал «что сделали» (без галочки). */
export async function addMonthNoteAction(month: string, formData: FormData): Promise<void> {
  const me = await requireOwner();
  const title = str(formData, "title");
  if (!title) back(month, {}, "#log");
  await prisma.monthCloseItem.create({ data: { month, kind: "note", createdBy: me.name, title, status: "done", doneBy: me.name, doneAt: new Date() } });
  back(month, {}, "#log");
}

/** Галочка «выяснено» у пункта — с тем, что выяснили/сделали. */
export async function resolveMonthItemAction(month: string, id: string, formData: FormData): Promise<void> {
  const me = await requireOwner();
  await prisma.monthCloseItem.update({ where: { id }, data: { status: "done", resolution: str(formData, "resolution") || null, doneBy: me.name, doneAt: new Date() } });
  back(month, {}, "#todo");
}

/** Снять галочку. */
export async function reopenMonthItemAction(month: string, id: string): Promise<void> {
  await requireOwner();
  await prisma.monthCloseItem.update({ where: { id }, data: { status: "open", doneBy: null, doneAt: null } });
  back(month, {}, "#todo");
}

/** Сверка остатка кассы: факт на конец месяца (и пояснение, если не совпадает). */
export async function saveBalanceFactAction(month: string, accountId: string, formData: FormData): Promise<void> {
  const me = await requireOwner();
  const factKop = parseMoneyToKop(str(formData, "fact"));
  if (factKop === null) back(month, { err: "Факт — число, например 162078 или 99592,34." }, "#balances");
  const acc = await prisma.cashAccount.findUnique({ where: { id: accountId }, select: { name: true } });
  const note = str(formData, "note");
  await prisma.monthCloseItem.create({
    data: {
      month,
      kind: "balance",
      createdBy: me.name,
      title: `Сверка: ${acc?.name ?? "касса"} — факт ${formatKop(factKop)}`,
      details: str(formData, "source") || null,
      accountId,
      factKop,
      status: "done",
      resolution: note || null,
      doneBy: me.name,
      doneAt: new Date(),
    },
  });
  back(month, {}, "#balances");
}

/** Закрыть месяц: запрет операций по последний день месяца включительно, снимок остатков (система и факт) и проверок. */
export async function closeMonthAction(month: string, formData: FormData): Promise<void> {
  const me = await requireOwner();
  if (!isMonth(month)) back(month);
  const data = await getMonthCloseData(month);
  if (!data.canClose) back(month, { err: data.closeBlockReason ?? "Месяц закрыть нельзя." });
  const facts = new Map<string, number | null>();
  for (const i of data.items) if (i.kind === "balance" && i.accountId) facts.set(i.accountId, i.factKop);
  const balances = data.balances.map((b) => ({ name: b.name, systemKop: b.endKop, factKop: facts.get(b.id) ?? null }));
  const note = str(formData, "note") || null;
  const snapshot = {
    balances,
    money: data.money,
    checklist: data.checklist,
    issues: {
      overrunsNotApproved: data.overruns.filter((o) => !o.approvedBy).map((o) => o.number),
      cleaningOrLaundryGaps: data.checkouts.map((c) => c.number),
      unpaid: data.unpaid.map((u) => ({ deal: u.number, kop: u.amountKop, date: u.date })),
      openQuestions: data.questions.filter((q) => q.status !== "closed").map((q) => q.number),
      openTodos: data.items.filter((i) => i.kind === "todo" && i.status !== "done").map((i) => i.title),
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
  const reason = str(formData, "reason");
  if (!reason) back(month, { err: "Напишите, зачем открываете месяц: это попадёт в журнал." });
  const data = await getMonthCloseData(month);
  if (!data.canReopen) back(month, { err: "Открыть можно только последний закрытый месяц." });
  await prisma.monthClosing.create({ data: { month, action: "reopen", by: me.name, note: reason } });
  const prev = shiftMonth(month, -1);
  const last = await prisma.monthClosing.findFirst({ where: { month: prev }, orderBy: { at: "desc" } });
  if (last?.action === "close") await setSetting(CLOSED_THROUGH_KEY, monthRange(prev).toStr, { by: me.name });
  else await setSetting(CLOSED_THROUGH_KEY, "", { by: me.name });
  revalidatePath("/admin-panel/accounting");
  back(month, { ok: `Месяц ${monthLabel(month)} открыт: операции снова можно править. Не забудьте закрыть его снова.` });
}
