#!/usr/bin/env node
/**
 * Очередь работы в общей папке C:\cursor\palmaauto (Александр, Анастасия, Кирилл и их Claude).
 * Правила — docs/ОЧЕРЕДЬ.md. Замок — файл .work-lock.json (не в git).
 *
 *   node scripts/work-lock.cjs status                 — кто сейчас работает
 *   node scripts/work-lock.cjs take "Имя" "что делаю" — занять очередь (если свободно или замок старше 3 ч)
 *   node scripts/work-lock.cjs release "Имя"          — освободить после push
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const FILE = path.join(__dirname, "..", ".work-lock.json");
const STALE_MS = 3 * 3600 * 1000;

const read = () => {
  try { return JSON.parse(fs.readFileSync(FILE, "utf8")); } catch { return null; }
};
const fmt = (l) => `${l.who} (${l.user}) с ${new Date(l.since).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" })} МСК: ${l.what}`;
const [cmd, who, ...rest] = process.argv.slice(2);
const lock = read();
const stale = lock && Date.now() - Date.parse(lock.since) > STALE_MS;

if (cmd === "status" || !cmd) {
  console.log(lock ? `ЗАНЯТО${stale ? " (замок старше 3 ч — можно забрать)" : ""}: ${fmt(lock)}` : "СВОБОДНО");
  process.exit(0);
}
if (cmd === "take") {
  if (!who) { console.error("Укажите имя: take \"Анастасия\" \"что делаю\""); process.exit(2); }
  if (lock && lock.who !== who && !stale) { console.error(`ЗАНЯТО: ${fmt(lock)}\nПодождите, пока освободят (release), или договоритесь.`); process.exit(1); }
  const l = { who, user: os.userInfo().username, what: rest.join(" ") || "—", since: new Date().toISOString() };
  fs.writeFileSync(FILE, JSON.stringify(l, null, 2));
  console.log(`Очередь ваша: ${fmt(l)}`);
  process.exit(0);
}
if (cmd === "release") {
  if (lock && who && lock.who !== who && !stale) { console.error(`Замок не ваш: ${fmt(lock)}`); process.exit(1); }
  try { fs.unlinkSync(FILE); } catch {}
  console.log("СВОБОДНО");
  process.exit(0);
}
console.error("Команды: status | take \"Имя\" \"что делаю\" | release \"Имя\"");
process.exit(2);
