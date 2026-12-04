/**
 * Журнал переписки с ботом (таблица telegram_log): пишется из lib/telegram.ts (исходящие) и
 * lib/telegram-bot.ts (входящие). Ошибки записи журнала никогда не мешают работе бота.
 */
import { prisma } from "@/lib/prisma";

const names = new Map<string, { name: string | null; at: number }>();

async function staffName(chatId: bigint): Promise<string | null> {
  const key = chatId.toString();
  const hit = names.get(key);
  if (hit && Date.now() - hit.at < 600_000) return hit.name;
  const s = await prisma.staffUser.findUnique({ where: { telegramChatId: chatId }, select: { name: true } });
  names.set(key, { name: s?.name ?? null, at: Date.now() });
  return s?.name ?? null;
}

export function logTelegram(e: { chatId: number | bigint; direction: "in" | "out"; kind: string; text: string; questionId?: string | null }): void {
  const chatId = BigInt(e.chatId);
  void (async () => {
    try {
      await prisma.telegramLog.create({
        data: { chatId, staffName: await staffName(chatId), direction: e.direction, kind: e.kind, text: e.text.slice(0, 8000), questionId: e.questionId ?? null },
      });
    } catch (err) {
      console.error("[telegram-log]", err instanceof Error ? err.message : err);
    }
  })();
}

/** Подпись нажатой кнопки по её callback_data (из клавиатуры сообщения). */
export function buttonLabel(markup: { inline_keyboard?: { text: string; callback_data?: string }[][] } | undefined, data: string): string {
  for (const row of markup?.inline_keyboard ?? []) for (const b of row) if (b.callback_data === data) return b.text;
  return data;
}
