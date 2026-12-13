import type { Metadata } from "next";
import Link from "next/link";

import { OWNER_DRAFTS } from "@/lib/owner-drafts";
import { requireOwner } from "@/lib/require-admin-panel";

export const metadata: Metadata = {
  title: "Черновики владельца — админ",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

const cell: React.CSSProperties = { padding: "0.45rem 0.7rem", borderBottom: "1px solid var(--color-border)", verticalAlign: "top" };
const head: React.CSSProperties = { ...cell, fontWeight: 600, textAlign: "left", background: "var(--color-surface)" };
const box: React.CSSProperties = {
  margin: "0 0 1.5rem",
  padding: "1rem 1.1rem",
  background: "var(--color-surface)",
  borderRadius: "var(--radius-md)",
  maxWidth: "40rem",
};

export default async function OwnerDraftsPage() {
  await requireOwner();

  return (
    <>
      <p style={{ margin: "0 0 0.5rem", fontSize: "var(--text-sm)" }}>
        <Link href="/admin-panel/accounting">← К остаткам и журналу</Link>
      </p>
      <h1 style={{ fontSize: "var(--text-2xl)", margin: "0 0 0.35rem" }}>Черновики владельца</h1>
      <p style={{ margin: "0 0 1.25rem", fontSize: "var(--text-sm)", color: "var(--color-text-secondary)", maxWidth: "40rem" }}>
        Только для роли «Владелец». Операторы эту страницу не видят. Черновики не влияют на расчёты, пока их не перенести в
        «Договорённости».
      </p>

      {OWNER_DRAFTS.map((d) => (
        <section key={d.id} style={box}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem 1rem", alignItems: "baseline", marginBottom: "0.5rem" }}>
            <h2 style={{ fontSize: "var(--text-lg)", margin: 0 }}>{d.title}</h2>
            <span style={{ fontSize: "var(--text-sm)", color: "var(--color-text-secondary)" }}>
              статус: {d.status} · сохранено {d.savedAt}
            </span>
          </div>
          <p style={{ margin: "0 0 0.75rem", fontSize: "var(--text-sm)", lineHeight: 1.45 }}>{d.intro}</p>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "var(--text-sm)" }}>
              <thead>
                <tr>
                  <th style={head}>За что</th>
                  <th style={head}>Ставка</th>
                  <th style={head}>Примечание</th>
                </tr>
              </thead>
              <tbody>
                {d.rates.map((r) => (
                  <tr key={r.what}>
                    <td style={{ ...cell, fontWeight: 600 }}>{r.what}</td>
                    <td style={{ ...cell, fontWeight: 600, whiteSpace: "nowrap" }}>{r.rate}</td>
                    <td style={{ ...cell, color: "var(--color-text-secondary)" }}>{r.note ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {d.footnotes?.length ? (
            <ul style={{ margin: "0.75rem 0 0", paddingLeft: "1.2rem", fontSize: "var(--text-sm)", color: "var(--color-text-secondary)", lineHeight: 1.45 }}>
              {d.footnotes.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          ) : null}
        </section>
      ))}
    </>
  );
}
