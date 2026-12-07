import { getSetting } from "@/lib/app-settings";

/** Ожидаемые переводы предоплат RealtyCalendar на СБП (заполняет lib/rc-payouts.ts при ежедневной сверке). */
export const PENDING_PAYOUTS_KEY = "rc.pendingPayouts";
export type PendingPayout = { rcId: number; date: string; kop: number };

export async function getPendingPayouts(): Promise<PendingPayout[]> {
  const raw = await getSetting(PENDING_PAYOUTS_KEY);
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as PendingPayout[];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
