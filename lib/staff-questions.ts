/**
 * Вопросы сотрудникам через Telegram-бота. Владелец (или Claude по поручению владельца) задаёт вопрос на странице
 * «Бот: вопросы и переписка» — бот присылает его сотруднику с кнопками-вариантами, кнопкой «Ответить своими словами»
 * и «Не знаю». Ответ (кнопка, текст или голос) сохраняется в вопросе и сразу пересылается владельцам.
 * Вся переписка видна в журнале (lib/telegram-log.ts).
 */
import { prisma } from "@/lib/prisma";
import { answerCallbackQuery, editMessageText, sendMessage, type InlineButton } from "@/lib/telegram";

export type QuestionOptions = string[];

const optionsOf = (o: unknown): QuestionOptions => (Array.isArray(o) ? o.filter((x): x is string => typeof x === "string") : []);

function questionText(q: { number: number; topic: string | null; text: string; createdBy: string }, options: QuestionOptions): string {
  let t = `❓ Вопрос №${q.number}${q.topic ? ` · ${q.topic}` : ""}\nот ${q.createdBy}\n\n${q.text}\n`;
  if (options.length) t += `\nЕсли подходит один из вариантов — нажмите его кнопку.`;
  t += `\nЕсли нет — нажмите «✍️ Ответить своими словами» и напишите или наговорите голосом, как было.`;
  return t;
}

/** Отправить вопрос сотруднику. Возвращает текст ошибки или null. */
export async function sendStaffQuestion(questionId: string): Promise<string | null> {
  const q = await prisma.staffQuestion.findUnique({ where: { id: questionId } });
  if (!q) return "Вопрос не найден.";
  const staff = await prisma.staffUser.findUnique({ where: { id: q.staffId }, select: { telegramChatId: true, active: true, name: true } });
  if (!staff?.telegramChatId || !staff.active) return `У сотрудника ${q.staffName} не привязан Telegram.`;
  const options = optionsOf(q.options);
  const buttons: InlineButton[][] = options.map((o, i) => [{ text: o.slice(0, 60), callback_data: `q:o:${q.id}:${i}` }]);
  buttons.push([{ text: "✍️ Ответить своими словами", callback_data: `q:t:${q.id}` }]);
  buttons.push([{ text: "🤷 Не знаю / уточню позже", callback_data: `q:u:${q.id}` }]);
  try {
    const r = await sendMessage(staff.telegramChatId, questionText(q, options), buttons, { questionId: q.id });
    await prisma.staffQuestion.update({ where: { id: q.id }, data: { tgMessageId: r.message_id } });
    return null;
  } catch (e) {
    return `Telegram не принял сообщение: ${e instanceof Error ? e.message : String(e)}`;
  }
}

async function notifyOwners(q: { id: string; number: number; staffId: string; staffName: string; text: string }, answer: string) {
  const owners = await prisma.staffUser.findMany({ where: { role: "OWNER", active: true, telegramChatId: { not: null }, id: { not: q.staffId } }, select: { telegramChatId: true } });
  const short = q.text.length > 300 ? `${q.text.slice(0, 300)}…` : q.text;
  for (const o of owners) {
    if (!o.telegramChatId) continue;
    await sendMessage(o.telegramChatId, `💬 ${q.staffName} ответил(а) на вопрос №${q.number}:\n«${answer}»\n\nВопрос был:\n${short}`, undefined, { questionId: q.id }).catch((e) =>
      console.error("[staff-questions] notify", e instanceof Error ? e.message : e),
    );
  }
}

async function saveAnswer(q: { id: string; number: number; staffId: string; staffName: string; text: string }, answer: string, status = "answered") {
  await prisma.staffQuestion.update({ where: { id: q.id }, data: { answer, answeredAt: new Date(), status, awaitingText: false } });
  await notifyOwners(q, answer);
}

/** Кнопки вопроса: q:o:<id>:<i> — вариант, q:t:<id> — ответить своими словами, q:u:<id> — не знаю. */
export async function handleQuestionCallback(chatId: number, messageId: number, cbId: string, action: string, id: string, value: string | undefined) {
  const q = await prisma.staffQuestion.findUnique({ where: { id } });
  const staff = await prisma.staffUser.findUnique({ where: { telegramChatId: BigInt(chatId) }, select: { id: true } });
  if (!q || !staff || staff.id !== q.staffId) {
    await answerCallbackQuery(cbId, "Вопрос не найден.");
    return;
  }
  if (q.status !== "open" && action !== "t") {
    await answerCallbackQuery(cbId, "На этот вопрос уже есть ответ, спасибо!");
    return;
  }
  if (action === "o") {
    const opt = optionsOf(q.options)[Number(value)];
    if (!opt) {
      await answerCallbackQuery(cbId);
      return;
    }
    await answerCallbackQuery(cbId, "Спасибо!");
    await editMessageText(chatId, messageId, `${questionText(q, [])}\n\n✅ Ваш ответ: ${opt}`).catch(() => undefined);
    await saveAnswer(q, opt);
    await sendMessage(chatId, `Спасибо, ответ на вопрос №${q.number} записан: «${opt}». Если хотите что-то добавить — нажмите «✍️ Ответить своими словами» под вопросом.`, undefined, { questionId: q.id });
    return;
  }
  if (action === "t") {
    await prisma.staffQuestion.update({ where: { id: q.id }, data: { awaitingText: true } });
    await answerCallbackQuery(cbId);
    await sendMessage(chatId, `Напишите ответ на вопрос №${q.number} одним сообщением — текстом или голосовым. Это сообщение не будет записано как операция.`, undefined, { questionId: q.id });
    return;
  }
  if (action === "u") {
    await answerCallbackQuery(cbId, "Хорошо");
    await editMessageText(chatId, messageId, `${questionText(q, [])}\n\n🤷 Ваш ответ: не знаю / уточню позже`).catch(() => undefined);
    await saveAnswer(q, "Не знаю / уточню позже", "open");
    await sendMessage(chatId, `Хорошо. Когда узнаете — ответьте на вопрос №${q.number}: нажмите «✍️ Ответить своими словами» под ним.`, undefined, { questionId: q.id });
  }
}

/**
 * Текст (или распознанный голос) как ответ на вопрос: если сотрудник нажал «Ответить своими словами»
 * или ответил (reply) на сообщение с вопросом. true — сообщение было ответом и дальше не разбирается.
 */
export async function tryAnswerQuestion(chatId: number, text: string, replyToMessageId?: number): Promise<boolean> {
  const staff = await prisma.staffUser.findUnique({ where: { telegramChatId: BigInt(chatId) }, select: { id: true } });
  if (!staff) return false;
  const q =
    (replyToMessageId ? await prisma.staffQuestion.findFirst({ where: { staffId: staff.id, tgMessageId: replyToMessageId } }) : null) ??
    (await prisma.staffQuestion.findFirst({ where: { staffId: staff.id, awaitingText: true }, orderBy: { createdAt: "desc" } }));
  if (!q) return false;
  const answer = q.answer && q.answer !== "Не знаю / уточню позже" ? `${q.answer}\n+ ${text}` : text;
  await saveAnswer(q, answer);
  await sendMessage(chatId, `Спасибо, ответ на вопрос №${q.number} записан:\n«${text}»`, undefined, { questionId: q.id });
  return true;
}
