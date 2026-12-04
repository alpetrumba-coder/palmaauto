import type { Metadata } from "next";
import Link from "next/link";

import { askStaffQuestionAction, closeStaffQuestionAction, resendStaffQuestionAction } from "@/app/actions/bot-questions";
import { prisma } from "@/lib/prisma";
import { requireOwner } from "@/lib/require-admin-panel";

export const metadata: Metadata = {
  title: "Бот: вопросы и переписка — админ",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

const cell: React.CSSProperties = { padding: "0.5rem 0.6rem", borderBottom: "1px solid var(--color-border)", verticalAlign: "top", textAlign: "left" };
const input: React.CSSProperties = { padding: "0.45rem 0.6rem", border: "1px solid var(--color-border)", borderRadius: "var(--radius-sm, 6px)", font: "inherit", width: "100%" };
const fmt = (d: Date) => d.toLocaleString("ru-RU", { timeZone: "Europe/Moscow", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const STATUS: Record<string, { label: string; color: string }> = {
  open: { label: "ждём ответа", color: "var(--color-danger, #b00020)" },
  answered: { label: "ответ получен — разобрать", color: "#b26a00" },
  closed: { label: "разобрано", color: "var(--color-success, #1a7f37)" },
};

export default async function BotPage({ searchParams }: { searchParams: Promise<{ staff?: string; ok?: string; err?: string; all?: string }> }) {
  await requireOwner();
  const sp = await searchParams;
  const [staff, questions, chats] = await Promise.all([
    prisma.staffUser.findMany({ where: { active: true }, select: { id: true, name: true, telegramChatId: true }, orderBy: { name: "asc" } }),
    prisma.staffQuestion.findMany({ where: sp.all ? {} : { OR: [{ status: { not: "closed" } }, { createdAt: { gte: new Date(Date.now() - 14 * 86400000) } }] }, orderBy: { createdAt: "desc" }, take: 200 }),
    prisma.telegramLog.groupBy({ by: ["staffName"], _count: { _all: true }, _max: { at: true } }),
  ]);
  const log = await prisma.telegramLog.findMany({
    where: sp.staff ? { staffName: sp.staff } : {},
    orderBy: { at: "desc" },
    take: 300,
  });

  return (
    <>
      <h1 style={{ fontSize: "var(--text-2xl)", margin: 0 }}>Бот: вопросы и переписка</h1>
      <p style={{ margin: "0.5rem 0 1rem", fontSize: "var(--text-sm)", color: "var(--color-text-secondary)", maxWidth: "52rem" }}>
        Вопрос уходит сотруднику в Telegram от имени бота: с кнопками-вариантами, кнопкой «Ответить своими словами» (текст или голос) и «Не знаю».
        Ответ сохраняется здесь и сразу приходит владельцам в Telegram. Ниже — вся переписка с ботом: что писали сотрудники и что отвечал бот.
      </p>
      {sp.ok ? <p style={{ color: "var(--color-success, #1a7f37)", fontWeight: 600 }}>Вопрос №{sp.ok} отправлен.</p> : null}
      {sp.err ? <p style={{ color: "var(--color-danger, #b00020)", fontWeight: 600 }}>{sp.err}</p> : null}

      <details style={{ margin: "0 0 1.25rem", padding: "0.75rem 1rem", background: "var(--color-surface)", borderRadius: "var(--radius-md)", maxWidth: "52rem" }}>
        <summary style={{ cursor: "pointer", fontWeight: 700 }}>+ Задать вопрос сотруднику</summary>
        <form action={askStaffQuestionAction} style={{ display: "grid", gap: "0.6rem", marginTop: "0.75rem", fontSize: "var(--text-sm)" }}>
          <label>
            Кому
            <select name="staffId" style={input} required defaultValue="">
              <option value="" disabled>выберите сотрудника</option>
              {staff.map((s) => (
                <option key={s.id} value={s.id} disabled={!s.telegramChatId}>
                  {s.name}
                  {s.telegramChatId ? "" : " (нет Telegram)"}
                </option>
              ))}
            </select>
          </label>
          <label>
            Тема (необязательно)
            <input name="topic" style={input} placeholder="Закрытие ноября 2026" />
          </label>
          <label>
            Бронь № (необязательно)
            <input name="deal" style={input} inputMode="numeric" />
          </label>
          <label>
            Вопрос — подробно и понятно, с цифрами и датами
            <textarea name="text" required rows={8} style={input} />
          </label>
          <label>
            Варианты ответа — по одному в строке (станут кнопками; можно оставить пустым)
            <textarea name="options" rows={4} style={input} />
          </label>
          <button type="submit" style={{ justifySelf: "start", padding: "0.55rem 1.1rem", borderRadius: "999px", border: 0, background: "var(--color-accent)", color: "#fff", fontWeight: 700, cursor: "pointer" }}>
            Отправить в Telegram
          </button>
        </form>
      </details>

      <h2 style={{ fontSize: "var(--text-lg)", margin: "0 0 0.5rem" }}>
        Вопросы{" "}
        <Link href={sp.all ? "/admin-panel/bot" : "/admin-panel/bot?all=1"} style={{ fontSize: "var(--text-sm)", fontWeight: 400 }}>
          {sp.all ? "только актуальные" : "показать все"}
        </Link>
      </h2>
      {questions.length === 0 ? (
        <p style={{ color: "var(--color-text-secondary)" }}>Вопросов пока нет.</p>
      ) : (
        <div style={{ overflowX: "auto", marginBottom: "1.5rem" }}>
          <table style={{ width: "100%", minWidth: "56rem", borderCollapse: "collapse", fontSize: "13px" }}>
            <thead>
              <tr style={{ background: "var(--color-surface)" }}>
                {["№", "Когда", "Кому", "Вопрос", "Ответ", "Статус"].map((h) => (
                  <th key={h} style={{ ...cell, fontWeight: 600 }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {questions.map((q) => {
                const st = STATUS[q.status] ?? STATUS.open;
                return (
                  <tr key={q.id}>
                    <td style={cell}>{q.number}</td>
                    <td style={{ ...cell, whiteSpace: "nowrap" }}>{fmt(q.createdAt)}<div style={{ color: "var(--color-text-secondary)" }}>{q.createdBy}</div></td>
                    <td style={cell}>
                      {q.staffName}
                      <div>
                        <Link href={`/admin-panel/bot?staff=${encodeURIComponent(q.staffName)}#chat`} style={{ fontSize: "12px" }}>переписка</Link>
                      </div>
                    </td>
                    <td style={{ ...cell, maxWidth: "28rem" }}>
                      {q.topic ? <div style={{ fontWeight: 600 }}>{q.topic}{q.dealNumber ? ` · бронь №${q.dealNumber}` : ""}</div> : q.dealNumber ? <div style={{ fontWeight: 600 }}>бронь №{q.dealNumber}</div> : null}
                      <details>
                        <summary style={{ cursor: "pointer" }}>{q.text.split("\n")[0].slice(0, 140)}</summary>
                        <div style={{ whiteSpace: "pre-wrap", marginTop: "0.3rem" }}>{q.text}</div>
                        {Array.isArray(q.options) && q.options.length ? (
                          <ul style={{ margin: "0.3rem 0 0", paddingLeft: "1.1rem" }}>
                            {(q.options as string[]).map((o) => <li key={o}>{o}</li>)}
                          </ul>
                        ) : null}
                      </details>
                    </td>
                    <td style={{ ...cell, maxWidth: "22rem", whiteSpace: "pre-wrap" }}>
                      {q.answer ?? "—"}
                      {q.answeredAt ? <div style={{ color: "var(--color-text-secondary)" }}>{fmt(q.answeredAt)}</div> : null}
                      {q.resolution ? <div style={{ marginTop: "0.3rem", color: "var(--color-success, #1a7f37)" }}>Сделано: {q.resolution}</div> : null}
                    </td>
                    <td style={{ ...cell, minWidth: "12rem" }}>
                      <div style={{ color: st.color, fontWeight: 600 }}>{q.awaitingText ? "пишет ответ…" : st.label}</div>
                      {q.status !== "closed" ? (
                        <>
                          <form action={closeStaffQuestionAction.bind(null, q.id)} style={{ display: "grid", gap: "0.3rem", marginTop: "0.35rem" }}>
                            <input name="resolution" placeholder="что сделали" style={{ ...input, padding: "0.3rem 0.45rem" }} />
                            <button type="submit" style={{ cursor: "pointer" }}>Разобрано</button>
                          </form>
                          <form action={resendStaffQuestionAction.bind(null, q.id)} style={{ marginTop: "0.3rem" }}>
                            <button type="submit" style={{ cursor: "pointer" }}>Отправить ещё раз</button>
                          </form>
                        </>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <h2 id="chat" style={{ fontSize: "var(--text-lg)", margin: "0 0 0.5rem" }}>Переписка с ботом</h2>
      <p style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap", fontSize: "var(--text-sm)", margin: "0 0 0.75rem" }}>
        <Link href="/admin-panel/bot#chat" style={{ fontWeight: sp.staff ? 400 : 700 }}>все</Link>
        {chats
          .filter((c) => c.staffName)
          .map((c) => (
            <Link key={c.staffName} href={`/admin-panel/bot?staff=${encodeURIComponent(c.staffName!)}#chat`} style={{ fontWeight: sp.staff === c.staffName ? 700 : 400 }}>
              {c.staffName} ({c._count._all})
            </Link>
          ))}
      </p>
      {log.length === 0 ? (
        <p style={{ color: "var(--color-text-secondary)" }}>Переписка пишется с момента включения журнала — пока пусто.</p>
      ) : (
        <div style={{ display: "grid", gap: "0.35rem", maxWidth: "52rem" }}>
          {log.map((m) => {
            const mine = m.direction === "in";
            return (
              <div key={m.id} style={{ justifySelf: mine ? "end" : "start", maxWidth: "85%" }}>
                <div style={{ fontSize: "11px", color: "var(--color-text-secondary)", textAlign: mine ? "right" : "left" }}>
                  {fmt(m.at)} · {mine ? m.staffName ?? `чат ${m.chatId}` : `бот → ${m.staffName ?? `чат ${m.chatId}`}`}
                  {m.kind !== "text" ? ` · ${m.kind}` : ""}
                </div>
                <div
                  style={{
                    whiteSpace: "pre-wrap",
                    padding: "0.45rem 0.7rem",
                    borderRadius: "12px",
                    fontSize: "13px",
                    background: mine ? "rgba(0,136,204,0.12)" : "var(--color-surface)",
                    color: m.kind === "error" ? "var(--color-danger, #b00020)" : undefined,
                  }}
                >
                  {m.text}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
