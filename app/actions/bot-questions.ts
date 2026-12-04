"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { prisma } from "@/lib/prisma";
import { requireOwner } from "@/lib/require-admin-panel";
import { sendStaffQuestion } from "@/lib/staff-questions";

/** Задать вопрос сотруднику: сохраняется и сразу уходит ему в Telegram. */
export async function askStaffQuestionAction(formData: FormData): Promise<void> {
  const me = await requireOwner();
  const staffId = String(formData.get("staffId") ?? "");
  const text = String(formData.get("text") ?? "").trim();
  const topic = String(formData.get("topic") ?? "").trim() || null;
  const dealRaw = String(formData.get("deal") ?? "").replace(/\D/g, "");
  const options = String(formData.get("options") ?? "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 8);
  const staff = await prisma.staffUser.findUnique({ where: { id: staffId }, select: { id: true, name: true } });
  if (!staff || !text) redirect("/admin-panel/bot?err=" + encodeURIComponent("Выберите сотрудника и напишите вопрос."));
  const q = await prisma.staffQuestion.create({
    data: { createdBy: me.name, staffId: staff.id, staffName: staff.name, topic, dealNumber: dealRaw ? Number(dealRaw) : null, text, options: options.length ? options : undefined },
  });
  const err = await sendStaffQuestion(q.id);
  revalidatePath("/admin-panel/bot");
  redirect(`/admin-panel/bot?${err ? `err=${encodeURIComponent(err)}` : `ok=${q.number}`}`);
}

export async function resendStaffQuestionAction(id: string): Promise<void> {
  await requireOwner();
  const err = await sendStaffQuestion(id);
  revalidatePath("/admin-panel/bot");
  if (err) redirect("/admin-panel/bot?err=" + encodeURIComponent(err));
}

/** Пометить вопрос разобранным и записать, что сделали по ответу. */
export async function closeStaffQuestionAction(id: string, formData: FormData): Promise<void> {
  const me = await requireOwner();
  const resolution = String(formData.get("resolution") ?? "").trim();
  await prisma.staffQuestion.update({ where: { id }, data: { status: "closed", resolution: resolution ? `${resolution} (${me.name})` : `Разобрано (${me.name})`, awaitingText: false } });
  revalidatePath("/admin-panel/bot");
}
