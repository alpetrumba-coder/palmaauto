import type { Metadata } from "next";
import Link from "next/link";

import { approveOverrunAction, askOverrunAction, closeMonthAction, reopenMonthAction } from "@/app/actions/month-close";
import { NORMS_TEXT } from "@/lib/expense-norms";
import { formatKop } from "@/lib/money";
import { getMonthCloseData, isMonth, monthLabel, shiftMonth } from "@/lib/month-close";
import { requireOwner } from "@/lib/require-admin-panel";

export const metadata: Metadata = {
  title: "Закрытие месяца — админ",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

const cell: React.CSSProperties = { padding: "0.45rem 0.6rem", borderBottom: "1px solid var(--color-border)", verticalAlign: "top", textAlign: "left" };
const input: React.CSSProperties = { padding: "0.35rem 0.5rem", border: "1px solid var(--color-border)", borderRadius: "var(--radius-sm, 6px)", font: "inherit" };
const box: React.CSSProperties = { margin: "0 0 1.25rem", padding: "0.9rem 1rem", background: "var(--color-surface)", borderRadius: "var(--radius-md)" };
const ok = "var(--color-success, #1a7f37)";
const bad = "var(--color-danger, #b00020)";
const warn = "#b26a00";
const d = (s: string) => `${s.slice(8, 10)}.${s.slice(5, 7)}`;
const fmtAt = (x: Date) => x.toLocaleString("ru-RU", { timeZone: "Europe/Moscow", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

function Section({ n, title, count, good, hint, children }: { n: number; title: string; count: number; good: string; hint?: string; children?: React.ReactNode }) {
  return (
    <section style={box}>
      <h2 style={{ fontSize: "var(--text-lg)", margin: 0 }}>
        {n}. {title}{" "}
        <span style={{ color: count ? warn : ok, fontSize: "var(--text-sm)", fontWeight: 600 }}>{count ? `— ${count}` : `— ✓ ${good}`}</span>
      </h2>
      {hint ? <p style={{ margin: "0.3rem 0 0.6rem", fontSize: "var(--text-sm)", color: "var(--color-text-secondary)" }}>{hint}</p> : null}
      {count ? <div style={{ overflowX: "auto" }}>{children}</div> : null}
    </section>
  );
}

function Table({ head, children }: { head: string[]; children: React.ReactNode }) {
  return (
    <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "13px" }}>
      <thead>
        <tr>{head.map((h) => <th key={h} style={{ ...cell, fontWeight: 600 }}>{h}</th>)}</tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}

export default async function MonthClosePage({ searchParams }: { searchParams: Promise<{ m?: string; ok?: string; err?: string }> }) {
  await requireOwner();
  const sp = await searchParams;
  const now = new Date();
  const prevMonth = shiftMonth(now.toISOString().slice(0, 7), -1);
  const month = isMonth(sp.m) ? sp.m : prevMonth;
  const data = await getMonthCloseData(month, now);
  const unapproved = data.overruns.filter((o) => !o.approvedBy);
  const notAsked = unapproved.filter((o) => !o.question);
  const totalEnd = data.balances.reduce((s, b) => s + b.endKop, 0);
  const reportQs = (r: string) => `/admin-panel/accounting/reports?${new URLSearchParams({ r, from: data.from, to: data.to }).toString()}`;

  return (
    <>
      <p style={{ margin: "0 0 0.5rem", fontSize: "var(--text-sm)" }}>
        <Link href="/admin-panel/accounting">← К остаткам и журналу</Link>
      </p>
      <div style={{ display: "flex", alignItems: "baseline", gap: "1rem", flexWrap: "wrap" }}>
        <h1 style={{ fontSize: "var(--text-2xl)", margin: 0 }}>Закрытие месяца: {monthLabel(month)}</h1>
        <span style={{ fontSize: "var(--text-sm)" }}>
          <Link href={`/admin-panel/accounting/close?m=${shiftMonth(month, -1)}`}>← {monthLabel(shiftMonth(month, -1))}</Link>
          {" · "}
          <Link href={`/admin-panel/accounting/close?m=${shiftMonth(month, 1)}`}>{monthLabel(shiftMonth(month, 1))} →</Link>
        </span>
      </div>
      <p style={{ margin: "0.4rem 0 1rem", fontWeight: 600, color: data.isClosed ? ok : warn }}>
        {data.isClosed ? "Месяц закрыт: операции с датой в нём добавлять, менять и аннулировать нельзя." : "Месяц открыт."}
        {data.closedThrough ? <span style={{ fontWeight: 400, color: "var(--color-text-secondary)" }}> Закрыто по {new Date(`${data.closedThrough}T00:00:00Z`).toLocaleDateString("ru-RU", { timeZone: "UTC" })} включительно.</span> : null}
      </p>
      <p style={{ margin: "0 0 1rem", fontSize: "var(--text-sm)", color: "var(--color-text-secondary)", maxWidth: "56rem" }}>
        Порядок: разобрать пункты 1–5 (спросить сотрудников через бота, дождаться ответов, согласовать или исправить), сверить остатки касс с фактом (пункт 6), посмотреть
        отчёт за месяц и нажать «Закрыть месяц». После закрытия цифры месяца не меняются; если нужно исправить — «Открыть месяц обратно» с причиной (пишется в журнал).
      </p>
      {sp.ok ? <p style={{ color: ok, fontWeight: 600 }}>{sp.ok}</p> : null}
      {sp.err ? <p style={{ color: bad, fontWeight: 600 }}>{sp.err}</p> : null}

      <Section
        n={1}
        title="Расходы сверх нормы"
        count={unapproved.length}
        good="всё в норме или согласовано"
        hint={`Нормы: ${NORMS_TEXT}. Каждое превышение: вопрос тому, кто записал, — и согласование с пояснением.`}
      >
        {notAsked.length ? (
          <form action={askOverrunAction.bind(null, month, null)} style={{ margin: "0 0 0.6rem" }}>
            <button type="submit" style={{ cursor: "pointer" }}>Спросить через бота по всем без вопроса ({notAsked.length})</button>
          </form>
        ) : null}
        <Table head={["Операция", "Статья, объект, бронь", "Сумма / норма", "Кто записал", "Вопрос и ответ", "Согласование"]}>
          {data.overruns.map((o) => (
            <tr key={o.id} style={o.approvedBy ? { opacity: 0.6 } : undefined}>
              <td style={cell}>№{o.number}<div>{d(o.date)}</div></td>
              <td style={cell}>
                {o.category} · {o.assetName ?? "—"}
                {o.deal ? <div><Link href={`/admin-panel/accounting/deals/${o.deal.id}`}>бронь №{o.deal.number}</Link> {o.deal.guestName}</div> : null}
                {o.comment ? <div style={{ color: "var(--color-text-secondary)" }}>{o.comment}</div> : null}
              </td>
              <td style={{ ...cell, whiteSpace: "nowrap" }}>
                <b>{formatKop(o.amountKop)}</b>
                <div style={{ color: "var(--color-text-secondary)" }}>норма {formatKop(o.normKop)}</div>
              </td>
              <td style={cell}>{o.createdBy}</td>
              <td style={{ ...cell, maxWidth: "20rem" }}>
                {o.question ? (
                  <>
                    <Link href="/admin-panel/bot">вопрос №{o.question.number}</Link>
                    <div style={{ whiteSpace: "pre-wrap", color: o.question.answer ? undefined : warn }}>{o.question.answer ?? "ждём ответа"}</div>
                  </>
                ) : (
                  <form action={askOverrunAction.bind(null, month, o.id)}>
                    <button type="submit" style={{ cursor: "pointer" }}>Спросить</button>
                  </form>
                )}
              </td>
              <td style={{ ...cell, minWidth: "13rem" }}>
                {o.approvedBy ? (
                  <span style={{ color: ok }}>✓ {o.approvedBy}{o.approvalNote ? `: ${o.approvalNote}` : ""}</span>
                ) : (
                  <form action={approveOverrunAction.bind(null, month, o.id)} style={{ display: "grid", gap: "0.3rem" }}>
                    <input name="note" placeholder="почему ок (генеральная, доп. работы…)" style={input} />
                    <button type="submit" style={{ cursor: "pointer" }}>Согласовать</button>
                  </form>
                )}
              </td>
            </tr>
          ))}
        </Table>
      </Section>

      <Section
        n={2}
        title="Заезды без уборки, выезды без стирки"
        count={data.checkouts.length}
        good="перед каждым заездом есть уборка, после каждого выезда — стирка"
        hint="Уборка относится к заезду, перед которым убирали; стирка — к выезду. Квартиры, заезд или выезд в этом месяце, нет расхода, привязанного к брони. Если расход записан без брони — он показан рядом: привяжите его к брони в журнале."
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

      <Section
        n={3}
        title="Не получены деньги, которые ждали до конца месяца"
        count={data.unpaid.length}
        good="все ожидаемые деньги в учёте"
        hint="Из «Ожидаем поступлений»: дата ожидания — в этом месяце или раньше, а прихода в кассы нет. Либо деньги пришли и не записаны, либо гость/площадка должны."
      >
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

      <Section n={4} title="Открытые вопросы сотрудникам" count={data.openQuestions.length} good="все вопросы разобраны" hint="Ответ получен — сделайте, что нужно, и отметьте «Разобрано» на странице «Бот».">
        <Table head={["№", "Кому", "Вопрос", "Ответ"]}>
          {data.openQuestions.map((q) => (
            <tr key={q.number}>
              <td style={cell}><Link href="/admin-panel/bot">{q.number}</Link></td>
              <td style={cell}>{q.staffName}</td>
              <td style={{ ...cell, maxWidth: "30rem" }}>{q.topic ? <b>{q.topic}: </b> : null}{q.text.split("\n")[0].slice(0, 160)}</td>
              <td style={{ ...cell, color: q.answer ? undefined : warn }}>{q.answer ?? "ждём ответа"}</td>
            </tr>
          ))}
        </Table>
      </Section>

      <Section n={5} title="Операции с пометкой «проверить»" count={data.needsReview.length} good="таких нет" hint="Не попадают в отчёты, пока не разобраны.">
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

      <section style={box}>
        <h2 style={{ fontSize: "var(--text-lg)", margin: 0 }}>6. Остатки касс на конец {d(data.to)} и отчёт</h2>
        <p style={{ margin: "0.3rem 0 0.6rem", fontSize: "var(--text-sm)", color: "var(--color-text-secondary)" }}>
          Наличные — пересчитать (спросить ответственного через бота), карты — по выписке на конец дня, Гумистинская — по сальдо УНФ. Факт впишите в форму закрытия ниже — он сохранится в журнале закрытия.
          {" "}Отчёты за месяц: <Link href={reportQs("objects")}>по объектам</Link> · <Link href={reportQs("owners")}>собственники</Link> · <Link href={reportQs("cash")}>кассы</Link> ·{" "}
          <Link href={reportQs("bonus")}>премии</Link>.
        </p>
        <form action={closeMonthAction.bind(null, month)}>
          <Table head={["Касса", "Ответственный", "Остаток по системе", "Факт (если сверили)"]}>
            {data.balances.map((b) => (
              <tr key={b.id}>
                <td style={cell}>{b.name}</td>
                <td style={cell}>{b.responsible ?? "—"}</td>
                <td style={{ ...cell, whiteSpace: "nowrap", fontWeight: 600 }}>{formatKop(b.endKop)}</td>
                <td style={cell}>
                  <input name={`fact_${b.id}`} inputMode="decimal" placeholder="—" style={{ ...input, width: "9rem" }} disabled={!data.canClose} />
                </td>
              </tr>
            ))}
            <tr>
              <td style={{ ...cell, fontWeight: 700 }}>Итого</td>
              <td style={cell} />
              <td style={{ ...cell, fontWeight: 700, whiteSpace: "nowrap" }}>{formatKop(totalEnd)}</td>
              <td style={cell} />
            </tr>
          </Table>
          {data.canClose ? (
            <div style={{ display: "grid", gap: "0.5rem", marginTop: "0.9rem", maxWidth: "40rem" }}>
              <label style={{ fontSize: "var(--text-sm)" }}>
                Комментарий к закрытию (что осталось нерешённым и почему закрываем)
                <textarea name="note" rows={3} style={{ ...input, width: "100%" }} />
              </label>
              <button
                type="submit"
                style={{ justifySelf: "start", padding: "0.6rem 1.2rem", borderRadius: "999px", border: 0, background: "var(--color-accent)", color: "#fff", fontWeight: 700, cursor: "pointer" }}
              >
                Закрыть {monthLabel(month)}
              </button>
              {unapproved.length + data.checkouts.length + data.unpaid.length + data.openQuestions.length + data.needsReview.length > 0 ? (
                <span style={{ fontSize: "var(--text-sm)", color: warn }}>
                  Есть неразобранные пункты — закрыть можно, они сохранятся в журнале закрытия, но лучше сначала разобрать.
                </span>
              ) : null}
            </div>
          ) : (
            <p style={{ margin: "0.7rem 0 0", fontSize: "var(--text-sm)", color: "var(--color-text-secondary)" }}>{data.closeBlockReason}</p>
          )}
        </form>
        {data.canReopen ? (
          <form action={reopenMonthAction.bind(null, month)} style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginTop: "0.9rem", alignItems: "center" }}>
            <input name="reason" required placeholder="Зачем открываете (обязательно)" style={{ ...input, minWidth: "22rem" }} />
            <button type="submit" style={{ cursor: "pointer" }}>Открыть месяц обратно</button>
          </form>
        ) : null}
      </section>

      <section style={box}>
        <h2 style={{ fontSize: "var(--text-lg)", margin: "0 0 0.4rem" }}>Журнал закрытий</h2>
        {data.journal.length === 0 ? (
          <p style={{ margin: 0, color: "var(--color-text-secondary)" }}>Пока ни один месяц не закрывали.</p>
        ) : (
          <Table head={["Когда", "Месяц", "Действие", "Кто", "Комментарий / причина"]}>
            {data.journal.map((j, i) => (
              <tr key={i}>
                <td style={cell}>{fmtAt(j.at)}</td>
                <td style={cell}><Link href={`/admin-panel/accounting/close?m=${j.month}`}>{monthLabel(j.month)}</Link></td>
                <td style={{ ...cell, color: j.action === "close" ? ok : warn }}>{j.action === "close" ? "закрыт" : "открыт обратно"}</td>
                <td style={cell}>{j.by}</td>
                <td style={cell}>{j.note ?? "—"}</td>
              </tr>
            ))}
          </Table>
        )}
      </section>
    </>
  );
}
