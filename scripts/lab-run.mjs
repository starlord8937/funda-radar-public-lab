// scripts/lab-run.mjs (ریپو سیگنال)
import Database from "better-sqlite3";
import { mkdirSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from "node:fs";
import { ENGINES } from "./lab-engines.mjs";
import { parseEnabled } from "../src/backtest/variants.js";

const norm = (x) => (typeof x === "boolean" ? +x : x === undefined ? null : x);
function mkEnv(db) {
  const wrap = (sql) => {
    let args = [];
    const st = {
      bind(...a) { args = a.map(norm); return st; },
      async run() { const r = db.prepare(sql).run(...args); return { success: true, meta: { changes: r.changes } }; },
      async first() { return db.prepare(sql).get(...args) || null; },
      async all() { return { results: db.prepare(sql).all(...args) }; },
      _run() { return db.prepare(sql).run(...args); }
    };
    return st;
  };
  return { LAB_CONTROL: true, BT_VARIANTS: process.env.BT_VARIANTS || "", BT_DIAG: process.env.BT_DIAG || "", DB: { prepare: wrap, batch: async (stmts) => { db.transaction(() => stmts.forEach((s) => s._run()))(); return []; } } };
}

async function run(E, name, sym, days, fixedNow) {
  const on = [...parseEnabled(process.env.BT_VARIANTS, E.variants)];
  const db = new Database(":memory:");
  const env = mkEnv(db);
  const real = Date.now;
  Date.now = () => fixedNow;
  let started;
  try { started = await E.start(env, days); } finally { Date.now = real; }
  console.log(JSON.stringify({ ...started, variants_on: on }));
  const chunks = [];
  let bad = 0;
  for (let i = 0; i < 400; i++) {
    const r = await E.chunk(env, sym);
    chunks.push(r);
    console.log(JSON.stringify({ i, symbol: r.symbol, steps: r.steps, upto: r.upto, ms: r.ms, fetch_ms: r.fetch_ms, compute_ms: r.compute_ms, candles: r.candles, done: r.done, idle: r.idle, error: r.error, skipped: r.skipped }));
    if (r.done || r.idle) break;
    if (r.error || r.skipped || !r.steps) { if (++bad >= 5) break; } else bad = 0;
  }
  const tables = Object.fromEntries(E.tables.map((t) => [t, db.prepare(`SELECT * FROM ${t} WHERE symbol = ?`).all(sym)]));
  mkdirSync("out", { recursive: true });
  writeFileSync(`out/${sym}.json`, JSON.stringify({ engine: name, symbol: sym, days, fixedNow, variants: on, tables, chunks }));
  const p = tables[E.tables[0]][0];
  if (!p || !p.done) { console.error("NOT DONE " + sym); process.exitCode = 1; }
}

async function merge(E, name) {
  const db = new Database(":memory:");
  const env = mkEnv(db);
  await E.chunk(env, "__none__");
  const parts = readdirSync("out").filter((f) => /^[A-Z0-9]+\.json$/.test(f)).sort().map((f) => JSON.parse(readFileSync(`out/${f}`, "utf8")));
  const ins = (t, r) => {
    const k = Object.keys(r);
    db.prepare(`INSERT OR REPLACE INTO ${t} (${k.join(",")}) VALUES (${k.map(() => "?").join(",")})`).run(...k.map((x) => norm(r[x])));
  };
  const tm = { chunks: 0, ms: 0, fetch_ms: 0, compute_ms: 0 };
  const src = {};
  for (const p of parts) {
    for (const [t, rows] of Object.entries(p.tables)) for (const r of rows) ins(t, r);
    for (const c of p.chunks) {
      if (!c.ms) continue;
      tm.chunks++; tm.ms += c.ms; tm.fetch_ms += c.fetch_ms || 0; tm.compute_ms += c.compute_ms || 0;
      for (const [tf, s] of Object.entries(c.sources_by_tf || {})) for (const [n, v] of Object.entries(s)) { src[tf] = src[tf] || {}; src[tf][n] = (src[tf][n] || 0) + v; }
    }
  }
  const on = new Set(parts[0] ? parts[0].variants : E.variants);
  const man = {
    engine: name, git_sha: process.env.GITHUB_SHA || null, run_id: process.env.GITHUB_RUN_ID || null, node: process.version,
    days: parts[0] && parts[0].days, window_now_ms: parts[0] && parts[0].fixedNow, variants_on: [...on],
    symbols: parts.map((p) => `${p.symbol}:${p.tables[E.tables[0]][0] && p.tables[E.tables[0]][0].done ? "done" : "NOT_DONE"}`),
    timing_ms: tm, sources_by_tf: src
  };
  let out = "MANIFEST\n" + JSON.stringify(man, null, 1) + "\n";
  for (const [title, text] of await E.sections(env, on)) out += `\n===== ${title} =====\n` + text;
  mkdirSync("out", { recursive: true });
  writeFileSync("out/report.txt", out);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, "```\n" + out.slice(0, 900000) + "\n```\n");
  console.log("report bytes:", out.length);
}

const [mode, name, sym, days, now] = process.argv.slice(2);
const E = ENGINES[name];
if (!E) { console.error(`موتور ناشناخته: ${name} | مجاز: ${Object.keys(ENGINES).join(",")}`); process.exit(1); }
(mode === "run" ? run(E, name, sym, Number(days) || E.days, Number(now) || Date.now()) : merge(E, name)).catch((e) => { console.error(e); process.exit(1); });
