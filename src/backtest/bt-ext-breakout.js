// src/backtest/bt-ext-breakout.js (ریپو سیگنال)
// بک‌تست ext_keltner / ext_boll / ext_longch با همه واریانت‌های خروج؛ هر ارز در یک مرحله
import { ASSETS } from "../config.js";
import { fetchRange, srcUsedByTf } from "./bt-data.js";
import { parseEnabled } from "./variants.js";
import { BREAKOUT_VARIANTS, prepare, isEntry, simulate } from "../engines/ext-breakout.js";

const DAY = 86400000, H4 = 14400000, ALL = Object.keys(BREAKOUT_VARIANTS);

function make(id, prefix) {
  const TP = `${prefix}_progress`, TT = `${prefix}_trades`;
  async function ensure(env) {
    await env.DB.batch([
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS ${TP} (symbol TEXT PRIMARY KEY, start_ts INTEGER, end_ts INTEGER, split_ts INTEGER, done INTEGER, note TEXT)`),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS ${TT} (symbol TEXT, variant TEXT, t INTEGER, xt INTEGER, part TEXT, net_r REAL, net_pct REAL, mfe_r REAL, mfe_pct REAL, hits INTEGER, reason TEXT, PRIMARY KEY(symbol, variant, t))`)
    ]);
  }
  async function start(env, days = 1000) {
    await ensure(env);
    const end = Math.floor((Date.now() - 2 * DAY) / H4) * H4;
    const from = end - Math.max(1, Math.min(1100, Number(days) || 1000)) * DAY;
    const split = Math.floor((from + (end - from) * 0.7) / H4) * H4;
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM ${TP}`), env.DB.prepare(`DELETE FROM ${TT}`),
      ...ASSETS.map((a) => env.DB.prepare(`INSERT INTO ${TP} VALUES (?,?,?,?,0,NULL)`).bind(a.symbol, from, end, split))
    ]);
    return { started: ASSETS.length, from: new Date(from).toISOString(), to: new Date(end).toISOString(), split: new Date(split).toISOString(), timeframe: "4h" };
  }
  async function chunk(env, only = null) {
    await ensure(env);
    const rows = (await env.DB.prepare(`SELECT * FROM ${TP} WHERE done = 0 ORDER BY symbol`).all()).results || [];
    const row = rows.find((x) => !only || x.symbol === only);
    if (!row) return { idle: true };
    const t0 = Date.now();
    try {
      const closed = (a, step) => a.filter((b) => b.t + step <= row.end_ts);
      const bars = closed(await fetchRange(row.symbol, "4h", row.start_ts - 120 * DAY, row.end_ts), H4);
      const daily = closed(await fetchRange(row.symbol, "1d", row.start_ts - 300 * DAY, row.end_ts), DAY);
      if (bars.length < 300 || daily.length < 60) throw new Error(`INSUFFICIENT_DATA ${row.symbol}: ${bars.length}/${daily.length}`);
      const p = prepare(id, bars, daily), stmts = [];
      for (const variant of parseEnabled(env.BT_VARIANTS, ALL)) {
        let busy = -1;
        for (let i = 1; i < bars.length - 1; i++) {
          if (i < busy || !isEntry(p, i, BREAKOUT_VARIANTS[variant].fresh) || bars[i + 1].t < row.start_ts) continue;
          const o = simulate(variant, i, bars, p);
          if (!o) { busy = bars.length; continue; }
          busy = o.exitIdx;
          const t = bars[i + 1].t;
          stmts.push(env.DB.prepare(`INSERT OR REPLACE INTO ${TT} VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
            .bind(row.symbol, variant, t, bars[o.exitIdx].t, t < row.split_ts ? "A" : "B", o.net_r, o.net_pct, o.mfe_r, o.mfe_pct, o.hits, o.reason));
        }
      }
      stmts.push(env.DB.prepare(`UPDATE ${TP} SET done = 1, note = ? WHERE symbol = ?`)
        .bind(`bars=${bars.length} from=${new Date(bars[0].t).toISOString().slice(0, 10)}`, row.symbol));
      await env.DB.batch(stmts);
      return { symbol: row.symbol, steps: bars.length, done: true, ms: Date.now() - t0, sources_by_tf: srcUsedByTf() };
    } catch (err) {
      return { symbol: row.symbol, error: err.message };
    }
  }
  async function report(env) {
    await ensure(env);
    const rows = (await env.DB.prepare(`SELECT * FROM ${TT} ORDER BY xt`).all()).results || [];
    const prog = (await env.DB.prepare(`SELECT * FROM ${TP} ORDER BY symbol`).all()).results || [];
    const f = (x) => (Number.isFinite(x) ? x.toFixed(2) : "-");
    const avg = (a, k) => a.reduce((s, x) => s + x[k], 0) / a.length;
    const pct = (a, fn) => Math.round((a.filter(fn).length / a.length) * 100) + "%";
    const out = [
      "4h long-only breakout + daily EMA50 filter | stop 2xATR20 | fee 0.20% round trip | one position per coin per variant",
      "R = net result / initial risk (after fee). A = first 70%, B = last 30%. Open trades excluded.", "",
      ...prog.map((p) => `${p.symbol}: ${p.done ? "done" : "NOT DONE"} ${p.note || ""}`), "",
      "== REAL RESULT (net) =="
    ];
    const names = ALL.filter((v) => rows.some((x) => x.variant === v));
    for (const v of names) {
      const a = rows.filter((x) => x.variant === v);
      let eq = 0, peak = 0, dd = 0, win = 0, loss = 0;
      for (const x of a) {
        eq += x.net_r; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq);
        if (x.net_r > 0) win += x.net_r; else loss -= x.net_r;
      }
      const A = a.filter((x) => x.part === "A"), B = a.filter((x) => x.part === "B");
      const sorted = a.map((x) => x.net_r).sort((x, y) => x - y).slice(0, Math.floor(a.length * 0.95));
      out.push(`${v}: n=${a.length} WR=${pct(a, (x) => x.net_r > 0)} avgR=${f(avg(a, "net_r"))} avg%=${f(avg(a, "net_pct"))} totalR=${f(eq)} PF=${f(win / loss)} maxDD=${f(dd)}R | A=${f(avg(A, "net_r"))}(${A.length}) B=${f(avg(B, "net_r"))}(${B.length}) | noTop5%=${f(sorted.reduce((s, x) => s + x, 0) / sorted.length)}`);
    }
    out.push("", "== PEAK REACHED (not profit) ==");
    for (const v of names) {
      const a = rows.filter((x) => x.variant === v);
      out.push(`${v}: reached +1R=${pct(a, (x) => x.mfe_r >= 1)} +2R=${pct(a, (x) => x.mfe_r >= 2)} +3R=${pct(a, (x) => x.mfe_r >= 3)} avgPeak%=${f(avg(a, "mfe_pct"))} | +1R then closed in loss=${pct(a, (x) => x.mfe_r >= 1 && x.net_r <= 0)}`);
    }
    out.push("", "== BY SYMBOL (total net R) ==");
    for (const v of names) out.push(`${v}: ` + ASSETS.map((s) => `${s.symbol}=${f(rows.filter((x) => x.variant === v && x.symbol === s.symbol).reduce((n, x) => n + x.net_r, 0))}`).join(" "));
    return out.join("\n");
  }
  return {
    days: 1000, variants: ALL, tables: [TP, TT], start, chunk,
    sections: async (env) => [[id, await report(env)]]
  };
}

export const BREAKOUT_BT = { ext_keltner: make("ext_keltner", "bkk"), ext_boll: make("ext_boll", "bkb"), ext_longch: make("ext_longch", "bkl") };
