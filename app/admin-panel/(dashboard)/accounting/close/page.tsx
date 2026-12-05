import type { Metadata } from "next";
import Link from "next/link";

import {
  addMonthItemAction,
  addMonthNoteAction,
  approveOverrunAction,
  askMonthQuestionAction,
  askOverrunAction,
  closeMonthAction,
  reopenMonthAction,
  reopenMonthItemAction,
  resolveMonthItemAction,
  resolveMonthQuestionAction,
  saveBalanceFactAction,
} from "@/app/actions/month-close";
import { getAccountingStartDate } from "@/lib/accounting";
import { NORMS_TEXT } from "@/lib/expense-norms";
import { formatKop } from "@/lib/money";
import { getClosedThrough, getMonthCloseData, isMonth, monthLabel, shiftMonth } from "@/lib/month-close";
import { prisma } from "@/lib/prisma";
import { requireOwner } from "@/lib/require-admin-panel";

export const metadata: Metadata = {
  title: "Закрытие месяца — админ",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

const cell: React.CSSProperties = { padding: "0.45rem 0.6rem", borderBottom: "1px solid var(--color-border)", verticalAlign: "top", textAlign: "left" };
const input: React.CSSProperties = { padding: "0.35rem 0.5rem", border: "1px solid var(--color-border)", borderRadius: "var(--radius-sm, 6px)", font: "inherit" };
const box: React.CSSProperties = { margin: "0 0 1.25rem", padding: "0.9rem 1rem", background: "var(--color-surface)", borderRadius: "var(--radius-md)", scrollMarginTop: "1rem" };
const muted: React.CSSProperties = { color: "var(--color-text-secondary)" };
const ok = "var(--color-success, #1a7f37)";
const bad = "var(--color-danger, #b00020)";
const warn = "#b26a00";
const btn: React.CSSProperties = { cursor: "pointer" };
const d = (s: string) => `${s.slice(8, 10)}.${s.slice(5, 7)}`;
const fmtAt = (x: Date) => x.toLocaleString("ru-RU", { timeZone: "Europe/Moscow", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

function Section({ id, n, title, count, good, hint, children }: { id?: string; n: string; title: string; count: number; good: string; hint?: string; children?: React.ReactNode }) {
  return (
    <section id={id} style={box}>
      <h2 style={{ fontSize: "var(--text-lg)", margin: 0 }}>
        {n}. {title} <span style={{ color: count ? warn : ok, fontSize: "var(--text-sm)", fontWeight: 600 }}>{count ? `— ${count}` : `— ✓ ${good}`}</span>
      </h2>
      {hint ? <p style={{ margin: "0.3rem 0 0.6rem", fontSize: "var(--text-sm)", ...muted }}>{hint}</p> : null}
      {count ? <div style={{ overflowX: "auto" }}>{children}</div> : null}
    </section>
  );
}

function Table({ head, children }: { head: string[]; children: React.ReactNode }) {
  return (
    <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "13px" }}>
      <thead>
        <tr>{head.map((h, i) => <th key={i} style={{ ...cell, fontWeight: 600 }}>{h}</th>)}</tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}

/** Список месяцев: статус и сколько осталось выяснить. */
async function MonthsIndex() {
  const start = (await getAccountingStartDate()) ?? new Date().toISOString().slice(0, 10);
  const closed = await getClosedThrough();
  const cur = new Date().toISOString().slice(0, 7);
  const months: string[] = [];
  for (let m = start.slice(0, 7); m <= cur; m = shiftMonth(m, 1)) months.push(m);
  months.reverse();
  const [qs, items] = await Promise.all([
    prisma.staffQuestion.groupBy({ by: ["month"], where: { month: { in: months }, status: { not: "closed" } }, _count: { _all: true } }),
    prisma.monthCloseItem.groupBy({ by: ["month"], where: { month: { in: months }, kind: "todo", status: "open" }, _count: { _all: true } }),
  ]);
  return (
    <>
      <p style={{ margin: "0 0 0.5rem", fontSize: "var(--text-sm)" }}>
        <Link href="/admin-panel/accounting">← К учёту</Link>
      </p>
      <h1 style={{ fontSize: "var(--text-2xl)", margin: "0 0 0.5rem" }}>Закрытие месяца</h1>
      <p style={{ margin: "0 0 1rem", fontSize: "var(--text-sm)", ...muted, maxWidth: "52rem" }}>
        По каждому месяцу — журнал закрытия: что нужно выяснить, кого спросили и что ответили, что сделали, и галочки готовности. Когда все галочки стоят, владелец получает обзор месяца и
        даёт команду закрыть. Закрытый месяц менять нельзя (только открыв его обратно с причиной).
      </p>
      <div style={box}>
        <Table head={["Месяц", "Статус", "Открытых вопросов", "Невыясненных пунктов", ""]}>
          {months.map((m) => {
            const isClosed = !!closed && closed.slice(0, 7) >= m;
            const q = qs.find((x) => x.month === m)?._count._all ?? 0;
            const t = items.find((x) => x.month === m)?._count._all ?? 0;
            const current = m === cur;
            return (
              <tr key={m}>
                <td style={{ ...cell, fontWeight: 600 }}>{monthLabel(m)}</td>
                <td style={{ ...cell, color: isClosed ? ok : current ? undefined : warn }}>{isClosed ? "✓ закрыт" : current ? "идёт" : "открыт — закрыть"}</td>
                <td style={{ ...cell, color: q ? warn : undefined }}>{q || "—"}</td>
                <td style={{ ...cell, color: t ? warn : undefined }}>{t || "—"}</td>
                <td style={cell}>
                  <Link href={`/admin-panel/accounting/close?m=${m}`}>открыть журнал ›</Link>
                </td>
              </tr>
            );
          })}
        </Table>
      </div>
    </>
  );
}

export default async function MonthClosePage({ searchParams }: { searchParams: Promise<{ m?: string; ok?: string; err?: string }> }) {
  await requireOwner();
  const sp = await searchParams;
  if (!isMonth(sp.m)) return <MonthsIndex />;
  const month = sp.m;
  const now = new Date();
  const [data, staff] = await Promise.all([
    getMonthCloseData(month, now),
    prisma.staffUser.findMany({ where: { active: true }, select: { id: true, name: true, telegramChatId: true }, orderBy: { name: "asc" } }),
  ]);
  const unapproved = data.overruns.filter((o) => !o.approvedBy);
  const notAsked = unapproved.filter((o) => !o.question);
  const todos = data.items.filter((i) => i.kind === "todo");
  const factFor = (accountId: string) => [...data.items].reverse().find((i) => i.kind === "balance" && i.accountId === accountId) ?? null;
  const reportQs = (r: string) => `/admin-panel/accounting/reports?${new URLSearchParams({ r, from: data.from, to: data.to }).toString()}`;
  const openQ = data.questions.filter((q) => q.status !== "closed");

  // журнал: всё, что происходило по закрытию месяца, по времени
  type Ev = { at: Date; who: string; text: string; color?: string };
  const log: Ev[] = [];
  for (const q of data.questions) {
    log.push({ at: q.createdAt, who: q.createdBy, text: `Вопрос №${q.number} → ${q.staffName}: ${q.text.split("\n")[0].slice(0, 140)}` });
    if (q.answeredAt && q.answer) log.push({ at: q.answeredAt, who: q.staffName, text: `Ответ на №${q.number}: «${q.answer.slice(0, 200)}»`, color: ok });
  }
  for (const i of data.items) {
    if (i.kind === "note") log.push({ at: i.createdAt, who: i.createdBy, text: i.title });
    else if (i.kind === "balance") log.push({ at: i.createdAt, who: i.createdBy, text: `${i.title}${i.details ? ` (${i.details})` : ""}${i.resolution ? ` — ${i.resolution}` : ""}` });
    else {
      log.push({ at: i.createdAt, who: i.createdBy, text: `Нужно выяснить: ${i.title}` });
      if (i.doneAt) log.push({ at: i.doneAt, who: i.doneBy ?? "", text: `✓ Выяснено: ${i.title}${i.resolution ? ` — ${i.resolution}` : ""}`, color: ok });
    }
  }
  for (const j of data.journal) log.push({ at: j.at, who: j.by, text: j.action === "close" ? `Месяц закрыт${j.note ? `: ${j.note}` : ""}` : `Месяц открыт обратно: ${j.note ?? ""}`, color: j.action === "close" ? ok : warn });
  log.sort((a, b) => b.at.getTime() - a.at.getTime());

  return (
    <>
      <p style={{ margin: "0 0 0.5rem", fontSize: "var(--text-sm)" }}>
        <Link href="/admin-panel/accounting/close">← Все месяцы</Link>
      </p>
      <div style={{ display: "flex", alignItems: "baseline", gap: "1rem", flexWrap: "wrap" }}>
        <h1 style={{ fontSize: "var(--text-2xl)", margin: 0 }}>Закрытие: {monthLabel(month)}</h1>
        <span style={{ fontSize: "var(--text-sm)" }}>
          <Link href={`/admin-panel/accounting/close?m=${shiftMonth(month, -1)}`}>← {monthLabel(shiftMonth(month, -1))}</Link>
          {" · "}
          <Link href={`/admin-panel/accounting/close?m=${shiftMonth(month, 1)}`}>{monthLabel(shiftMonth(month, 1))} →</Link>
        </span>
      </div>
      <p style={{ margin: "0.4rem 0 1rem", fontWeight: 600, color: data.isClosed ? ok : warn }}>
        {data.isClosed ? "Месяц закрыт: операции с датой в нём добавлять, менять и аннулировать нельзя." : "Месяц открыт."}{" "}
        <span style={{ fontWeight: 400, ...muted }}>
          Доходы {formatKop(data.money.incomeKop)} · расходы {formatKop(data.money.expenseKop)} · результат {formatKop(data.money.incomeKop - data.money.expenseKop)} (деньги, прошедшие
          через кассы; <Link href={reportQs("objects")}>отчёт по объектам</Link>)
        </span>
      </p>
      {sp.ok ? <p style={{ color: ok, fontWeight: 600 }}>{sp.ok}</p> : null}
      {sp.err ? <p style={{ color: bad, fontWeight: 600 }}>{sp.err}</p> : null}

      {/* Галочки готовности */}
      <section style={{ ...box, border: `2px solid ${data.ready ? ok : "var(--color-border)"}` }}>
        <h2 style={{ fontSize: "var(--text-lg)", margin: "0 0 0.5rem" }}>Готовность к закрытию</h2>
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "0.3rem" }}>
          {data.checklist.map((c) => (
            <li key={c.key}>
              <span style={{ color: c.ok ? ok : warn, fontWeight: 700, display: "inline-block", width: "1.4rem" }}>{c.ok ? "☑" : "☐"}</span>
              {c.label}
              {c.ok ? null : <span style={{ color: warn }}> — {c.detail}</span>}
            </li>
          ))}
        </ul>
        <p style={{ margin: "0.6rem 0 0", fontWeight: 600, color: data.ready ? ok : undefined }}>
          {data.ready
            ? "Всё выяснено — можно готовить обзор месяца владельцу и закрывать."
            : "Когда все галочки будут стоять — обзор месяца уходит владельцу, и по его команде месяц закрывается."}
        </p>
      </section>

      {/* Что выяснить */}
      <section id="todo" style={box}>
        <h2 style={{ fontSize: "var(--text-lg)", margin: "0 0 0.4rem" }}>
          Что нужно выяснить{" "}
          <span style={{ fontSize: "var(--text-sm)", color: todos.some((t) => t.status !== "done") ? warn : ok }}>
            {todos.filter((t) => t.status !== "done").length ? `— ${todos.filter((t) => t.status !== "done").length} открыто` : "— ✓ всё выяснено"}
          </span>
        </h2>
        {todos.length ? (
          <Table head={["", "Что выяснить", "Записал", "Что выяснили / сделали"]}>
            {todos.map((t) => (
              <tr key={t.id} style={t.status === "done" ? { opacity: 0.65 } : undefined}>
                <td style={{ ...cell, width: "1.5rem", color: t.status === "done" ? ok : warn, fontWeight: 700 }}>{t.status === "done" ? "☑" : "☐"}</td>
                <td style={{ ...cell, maxWidth: "30rem" }}>
                  <b>{t.title}</b>
                  {t.details ? <div style={{ whiteSpace: "pre-wrap", ...muted }}>{t.details}</div> : null}
                </td>
                <td style={{ ...cell, whiteSpace: "nowrap", ...muted }}>
                  {t.createdBy}
                  <div>{fmtAt(t.createdAt)}</div>
                </td>
                <td style={{ ...cell, minWidth: "16rem" }}>
                  {t.status === "done" ? (
                    <>
                      <span style={{ color: ok }}>{t.resolution ?? "выяснено"}</span>
                      <div style={muted}>
                        {t.doneBy}, {t.doneAt ? fmtAt(t.doneAt) : ""}{" "}
                        <form action={reopenMonthItemAction.bind(null, month, t.id)} style={{ display: "inline" }}>
                          <button type="submit" style={{ ...btn, background: "none", border: 0, padding: 0, textDecoration: "underline", color: "inherit" }}>снять галочку</button>
                        </form>
                      </div>
                    </>
                  ) : (
                    <form action={resolveMonthItemAction.bind(null, month, t.id)} style={{ display: "grid", gap: "0.3rem" }}>
                      <input name="resolution" placeholder="что выяснили / что сделали" style={input} />
                      <button type="submit" style={btn}>☑ Выяснено</button>
                    </form>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <p style={{ margin: "0 0 0.5rem", ...muted }}>Пунктов пока нет.</p>
        )}
        <details style={{ marginTop: "0.6rem" }}>
          <summary style={{ cursor: "pointer", fontWeight: 600 }}>+ Добавить пункт</summary>
          <form action={addMonthItemAction.bind(null, month)} style={{ display: "grid", gap: "0.4rem", marginTop: "0.5rem", maxWidth: "40rem" }}>
            <input name="title" required placeholder="Что нужно выяснить (коротко)" style={input} />
            <textarea name="details" rows={3} placeholder="Подробности: суммы, даты, номера" style={input} />
            <button type="submit" style={{ ...btn, justifySelf: "start" }}>Добавить</button>
          </form>
        </details>
      </section>

      {/* Вопросы сотрудникам */}
      <section id="questions" style={box}>
        <h2 style={{ fontSize: "var(--text-lg)", margin: "0 0 0.4rem" }}>
          Кого спросили и что ответили{" "}
          <span style={{ fontSize: "var(--text-sm)", color: openQ.length ? warn : ok }}>{openQ.length ? `— ${openQ.length} не разобрано` : "— ✓ всё разобрано"}</span>
        </h2>
        {data.otherOpenQuestions ? (
          <p style={{ margin: "0 0 0.5rem", fontSize: "var(--text-sm)", color: warn }}>
            Ещё {data.otherOpenQuestions} открытых вопросов без привязки к месяцу — <Link href="/admin-panel/bot">на странице «Бот»</Link>.
          </p>
        ) : null}
        {data.questions.length ? (
          <div style={{ overflowX: "auto" }}>
            <Table head={["№", "Кому", "Вопрос", "Ответ", "Что сделали"]}>
              {data.questions.map((q) => (
                <tr key={q.id} style={q.status === "closed" ? { opacity: 0.65 } : undefined}>
                  <td style={{ ...cell, whiteSpace: "nowrap" }}>
                    {q.number}
                    <div style={muted}>{fmtAt(q.createdAt)}</div>
                  </td>
                  <td style={cell}>
                    {q.staffName}
                    <div>
                      <Link href={`/admin-panel/bot?staff=${encodeURIComponent(q.staffName)}#chat`} style={{ fontSize: "12px" }}>переписка</Link>
                    </div>
                  </td>
                  <td style={{ ...cell, maxWidth: "26rem" }}>
                    {q.dealNumber ? <b>бронь №{q.dealNumber}: </b> : null}
                    <details>
                      <summary style={{ cursor: "pointer" }}>{q.text.split("\n")[0].slice(0, 120)}</summary>
                      <div style={{ whiteSpace: "pre-wrap", marginTop: "0.3rem" }}>{q.text}</div>
                    </details>
                  </td>
                  <td style={{ ...cell, maxWidth: "18rem", whiteSpace: "pre-wrap", color: q.answer ? undefined : warn }}>
                    {q.answer ?? "ждём ответа"}
                    {q.answeredAt ? <div style={muted}>{fmtAt(q.answeredAt)}</div> : null}
                  </td>
                  <td style={{ ...cell, minWidth: "14rem" }}>
                    {q.status === "closed" ? (
                      <span style={{ color: ok }}>☑ {q.resolution ?? "разобрано"}</span>
                    ) : (
                      <form action={resolveMonthQuestionAction.bind(null, month, q.id)} style={{ display: "grid", gap: "0.3rem" }}>
                        <input name="resolution" placeholder="что сделали по ответу" style={input} />
                        <button type="submit" style={btn}>☑ Разобрано</button>
                      </form>
                    )}
                  </td>
                </tr>
              ))}
            </Table>
          </div>
        ) : (
          <p style={{ margin: "0 0 0.5rem", ...muted }}>Вопросов по этому месяцу пока не задавали.</p>
        )}
        <details style={{ marginTop: "0.6rem" }}>
          <summary style={{ cursor: "pointer", fontWeight: 600 }}>+ Задать вопрос сотруднику (уйдёт в Telegram)</summary>
          <form action={askMonthQuestionAction.bind(null, month)} style={{ display: "grid", gap: "0.4rem", marginTop: "0.5rem", maxWidth: "40rem" }}>
            <select name="staffId" required defaultValue="" style={input}>
              <option value="" disabled>кому</option>
              {staff.map((s) => (
                <option key={s.id} value={s.id} disabled={!s.telegramChatId}>
                  {s.name}
                  {s.telegramChatId ? "" : " (нет Telegram)"}
                </option>
              ))}
            </select>
            <input name="deal" inputMode="numeric" placeholder="бронь № (необязательно)" style={input} />
            <textarea name="text" required rows={6} placeholder="Вопрос — подробно и понятно, с цифрами и датами" style={input} />
            <textarea name="options" rows={3} placeholder="Варианты ответа — по одному в строке (станут кнопками)" style={input} />
            <button type="submit" style={{ ...btn, justifySelf: "start" }}>Отправить</button>
          </form>
        </details>
      </section>

      <h2 style={{ fontSize: "var(--text-lg)", margin: "1.5rem 0 0.6rem" }}>Автоматические проверки</h2>

      <Section n="1" title="Расходы сверх нормы" count={unapproved.length} good="всё в норме или согласовано" hint={`Нормы: ${NORMS_TEXT}. Каждое превышение: вопрос тому, кто записал, — и согласование с пояснением.`}>
        {notAsked.length ? (
          <form action={askOverrunAction.bind(null, month, null)} style={{ margin: "0 0 0.6rem" }}>
            <button type="submit" style={btn}>Спросить через бота по всем без вопроса ({notAsked.length})</button>
          </form>
        ) : null}
        <Table head={["Операция", "Статья, объект, бронь", "Сумма / норма", "Кто записал", "Вопрос и ответ", "Согласование"]}>
          {unapproved.map((o) => (
            <tr key={o.id}>
              <td style={cell}>№{o.number}<div>{d(o.date)}</div></td>
              <td style={cell}>
                {o.category} · {o.assetName ?? "—"}
                {o.deal ? <div><Link href={`/admin-panel/accounting/deals/${o.deal.id}`}>бронь №{o.deal.number}</Link> {o.deal.guestName}</div> : null}
                {o.comment ? <div style={muted}>{o.comment}</div> : null}
              </td>
              <td style={{ ...cell, whiteSpace: "nowrap" }}>
                <b>{formatKop(o.amountKop)}</b>
                <div style={muted}>норма {formatKop(o.normKop)}</div>
              </td>
              <td style={cell}>{o.createdBy}</td>
              <td style={{ ...cell, maxWidth: "20rem" }}>
                {o.question ? (
                  <>
                    вопрос №{o.question.number}
                    <div style={{ whiteSpace: "pre-wrap", color: o.question.answer ? undefined : warn }}>{o.question.answer ?? "ждём ответа"}</div>
                  </>
                ) : (
                  <form action={askOverrunAction.bind(null, month, o.id)}>
                    <button type="submit" style={btn}>Спросить</button>
                  </form>
                )}
              </td>
              <td style={{ ...cell, minWidth: "13rem" }}>
                <form action={approveOverrunAction.bind(null, month, o.id)} style={{ display: "grid", gap: "0.3rem" }}>
                  <input name="note" placeholder="почему ок" style={input} />
                  <button type="submit" style={btn}>Согласовать</button>
                </form>
              </td>
            </tr>
          ))}
        </Table>
      </Section>

      <Section
        n="2"
        title="Заезды без уборки, выезды без стирки"
        count={data.checkouts.length}
        good="перед каждым заездом есть уборка, после каждого выезда — стирка"
        hint="Уборка относится к заезду, перед которым убирали; стирка — к выезду. Если расход записан без брони — он показан рядом: привяжите его к брони в журнале операций."
      >
        <Table head={["Бронь", "Объект", "Заезд – выезд", "Нет", "Похоже, это они (без привязки к брони)"]}>
          {data.checkouts.map((c) => (
            <tr key={c.dealId}>
              <td style={cell}><Link href={`/admin-panel/accounting/deals/${c.dealId}`}>№{c.number}</Link> {c.guestName}</td>
              <td style={cell}>{c.assetName}</td>
              <td style={{ ...cell, whiteSpace: "nowrap" }}>{d(c.startDate)} – {d(c.endDate)}</td>
              <td style={{ ...cell, color: warn }}>{[c.noCleaning ? "уборки перед заездом" : null, c.noLaundry ? "стирки после выезда" : null].filter(Boolean).join(", ")}</td>
              <td style={cell}>{c.nearby.length ? c.nearby.map((n) => `№${n.number} ${n.category} ${formatKop(n.amountKop)}`).join("; ") : "—"}</td>
            </tr>
          ))}
        </Table>
      </Section>

      <Section n="3" title="Не получены деньги, которые ждали до конца месяца" count={data.unpaid.length} good="все ожидаемые деньги в учёте" hint="Из «Ожидаем поступлений»: прихода в кассы нет. Либо деньги пришли и не записаны, либо гость/площадка должны.">
        <Table head={["Бронь", "Объект", "Ждали", "Сумма", "Откуда"]}>
          {data.unpaid.map((u) => (
            <tr key={`${u.dealId}-${u.date}`}>
              <td style={cell}><Link href={`/admin-panel/accounting/deals/${u.dealId}`}>№{u.number}</Link> {u.guestName}</td>
              <td style={cell}>{u.assetName}</td>
              <td style={cell}>{d(u.date)}</td>
              <td style={{ ...cell, whiteSpace: "nowrap" }}>{formatKop(u.amountKop)}</td>
              <td style={cell}>{u.note}</td>
            </tr>
          ))}
        </Table>
      </Section>

      <Section n="4" title="Операции с пометкой «проверить»" count={data.needsReview.length} good="таких нет" hint="Не попадают в отчёты, пока не разобраны.">
        <Table head={["№", "Дата", "Сумма", "Что проверить"]}>
          {data.needsReview.map((r) => (
            <tr key={r.number}>
              <td style={cell}>{r.number}</td>
              <td style={cell}>{d(r.date)}</td>
              <td style={cell}>{formatKop(r.amountKop)}</td>
              <td style={cell}>{r.reviewNote ?? "—"}</td>
            </tr>
          ))}
        </Table>
      </Section>

      {/* Сверка остатков */}
      <section id="balances" style={box}>
        <h2 style={{ fontSize: "var(--text-lg)", margin: 0 }}>5. Остатки касс на конец {d(data.to)}: сверка с фактом</h2>
        <p style={{ margin: "0.3rem 0 0.6rem", fontSize: "var(--text-sm)", ...muted }}>
          Наличные — пересчитать (спросить ответственного через бота), карты — по выписке, Гумистинская — по сальдо УНФ. Если факт не совпадает — напишите, почему (или исправьте операции).
        </p>
        <div style={{ overflowX: "auto" }}>
          <Table head={["Касса", "Ответственный", "По системе", "Факт", "Разница", "Записать факт"]}>
            {data.balances.map((b) => {
              const f = factFor(b.id);
              const diff = f?.factKop != null ? f.factKop - b.endKop : null;
              const good = f && (diff === 0 || !!f.resolution);
              return (
                <tr key={b.id}>
                  <td style={cell}>
                    <span style={{ color: good ? ok : warn, fontWeight: 700 }}>{good ? "☑ " : "☐ "}</span>
                    {b.name}
                  </td>
                  <td style={cell}>{b.responsible ?? "—"}</td>
                  <td style={{ ...cell, whiteSpace: "nowrap", fontWeight: 600 }}>{formatKop(b.endKop)}</td>
                  <td style={{ ...cell, whiteSpace: "nowrap" }}>
                    {f?.factKop != null ? formatKop(f.factKop) : "—"}
                    {f ? <div style={muted}>{[f.details, f.createdBy, fmtAt(f.createdAt)].filter(Boolean).join(", ")}</div> : null}
                  </td>
                  <td style={{ ...cell, whiteSpace: "nowrap", color: diff ? bad : ok }}>
                    {diff === null ? "—" : diff === 0 ? "сходится" : formatKop(diff)}
                    {f?.resolution ? <div style={{ ...muted, whiteSpace: "normal" }}>{f.resolution}</div> : null}
                  </td>
                  <td style={{ ...cell, minWidth: "15rem" }}>
                    <form action={saveBalanceFactAction.bind(null, month, b.id)} style={{ display: "grid", gap: "0.3rem" }}>
                      <input name="fact" inputMode="decimal" placeholder="факт, ₽" required style={input} />
                      <input name="source" placeholder="откуда: выписка / пересчёт / ответ Евы" style={input} />
                      <input name="note" placeholder="если не сходится — почему" style={input} />
                      <button type="submit" style={btn}>Записать</button>
                    </form>
                  </td>
                </tr>
              );
            })}
          </Table>
        </div>
      </section>

      {/* Журнал */}
      <section id="log" style={box}>
        <h2 style={{ fontSize: "var(--text-lg)", margin: "0 0 0.4rem" }}>Журнал: что делали по закрытию месяца</h2>
        <form action={addMonthNoteAction.bind(null, month)} style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap", margin: "0 0 0.7rem" }}>
          <input name="title" placeholder="Запись в журнал: что сделали или решили" style={{ ...input, flex: "1 1 24rem" }} />
          <button type="submit" style={btn}>Записать</button>
        </form>
        {log.length ? (
          <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "0.35rem", fontSize: "13px" }}>
            {log.map((e, i) => (
              <li key={i}>
                <span style={{ ...muted, display: "inline-block", minWidth: "7.5rem" }}>{fmtAt(e.at)}</span>
                <span style={{ ...muted, display: "inline-block", minWidth: "6rem" }}>{e.who}</span>
                <span style={{ color: e.color }}>{e.text}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p style={{ margin: 0, ...muted }}>Пока пусто.</p>
        )}
      </section>

      {/* Закрытие */}
      <section style={{ ...box, border: `2px solid ${data.ready ? ok : "var(--color-border)"}` }}>
        <h2 style={{ fontSize: "var(--text-lg)", margin: "0 0 0.4rem" }}>Закрыть месяц</h2>
        {data.canClose ? (
          <form action={closeMonthAction.bind(null, month)} style={{ display: "grid", gap: "0.5rem", maxWidth: "40rem" }}>
            <p style={{ margin: 0, fontSize: "var(--text-sm)", color: data.ready ? ok : warn }}>
              {data.ready
                ? "Все галочки стоят. Закрывайте после того, как владелец посмотрел обзор месяца."
                : "Не все галочки стоят — закрыть можно, нерешённое сохранится в журнале закрытия, но лучше сначала выяснить."}
            </p>
            <textarea name="note" rows={2} placeholder="Комментарий к закрытию" style={input} />
            <button
              type="submit"
              style={{ justifySelf: "start", padding: "0.6rem 1.2rem", borderRadius: "999px", border: 0, background: "var(--color-accent)", color: "#fff", fontWeight: 700, cursor: "pointer" }}
            >
              Закрыть {monthLabel(month)}
            </button>
          </form>
        ) : (
          <p style={{ margin: 0, fontSize: "var(--text-sm)", ...muted }}>{data.closeBlockReason}</p>
        )}
        {data.canReopen ? (
          <form action={reopenMonthAction.bind(null, month)} style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginTop: "0.9rem", alignItems: "center" }}>
            <input name="reason" required placeholder="Зачем открываете (обязательно)" style={{ ...input, minWidth: "22rem" }} />
            <button type="submit" style={btn}>Открыть месяц обратно</button>
          </form>
        ) : null}
      </section>
    </>
  );
}
