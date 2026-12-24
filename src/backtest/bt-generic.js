// src/backtest/bt-generic.js (ریپو funda-radar-public-lab)
// آداپتور مشترک بک‌تست موتورهای آزمایشی (جدول progress + summary، چانک ۲۱روزه، گزارش)
import { ASSETS } from "../config.js";
import { fetchRange, srcUsed, srcUsedByTf, TF_MS } from "./bt-data.js";

const DAY = 86400000;
const COLS = ["n_sig", "n_fill", "wins", "sum_r", "sum_net", "win_r", "loss_r", "sl_n", "tp_n", "partial_n", "exit_n", "timeout_n", "open_n", "skip_n", "risk_skip_n"];
const RISK = new Set(["risk_too_small", "risk_too_wide"]), SKIP = new Set(["no_entry_data", "invalid"]);

export function createBacktest(cfg) {
  const { prefix, tf, tfMs, title, notes = [], signals, simulate } = cfg, VARIANTS = cfg.variants || ["base"];
  const warmupMs = (cfg.warmupDays || 17) * DAY, chunkMs = (cfg.chunkDays || 21) * DAY, tailMs = (cfg.tailDays || 7) * DAY;
  const TP = `${prefix}_progress`, TS = `${prefix}_summary`;
  let ready = false;

  async function ensure(env) {
    if (ready) return;
    await env.DB.batch([
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS ${TP} (symbol TEXT PRIMARY KEY,start_ts INTEGER,end_ts INTEGER,split_ts INTEGER,next_ts INTEGER,done INTEGER DEFAULT 0,steps INTEGER DEFAULT 0,lock_until INTEGER DEFAULT 0,note TEXT,updated_at TEXT)`),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS ${TS} (symbol TEXT,variant TEXT,direction TEXT,part TEXT,${COLS.map((c) => `${c} REAL DEFAULT 0`).join(",")},PRIMARY KEY(symbol,variant,direction,part))`)
    ]);
    const columns = (await env.DB.prepare(`PRAGMA table_info(${TS})`).all()).results || [];
    if (!columns.some((column) => column.name === "exit_n")) {
      await env.DB.prepare(`ALTER TABLE ${TS} ADD COLUMN exit_n REAL DEFAULT 0`).run();
    }
    ready = true;
  }
  const bump = (map, key, patch) => {
    const row = map.get(key) || Object.fromEntries(COLS.map((c) => [c, 0]));
    for (const [k, v] of Object.entries(patch)) row[k] += v;
    map.set(key, row);
  };

  async function start(env, days = 365) {
    await ensure(env);
    const now = Date.now(), end = Math.floor((now - 2 * DAY) / tfMs) * tfMs;
    const nDays = Math.max(1, Math.min(1100, Number(days) || 365)), from = end - nDays * DAY;
    const split = Math.floor((from + (end - from) * 0.7) / tfMs) * tfMs;
    const stmts = [env.DB.prepare(`DELETE FROM ${TP}`), env.DB.prepare(`DELETE FROM ${TS}`)];
    for (const a of ASSETS) stmts.push(env.DB.prepare(`INSERT INTO ${TP}(symbol,start_ts,end_ts,split_ts,next_ts,done,steps,lock_until,note,updated_at) VALUES(?,?,?,?,?,0,0,0,NULL,datetime('now'))`).bind(a.symbol, from, end, split, from));
    await env.DB.batch(stmts);
    return { started: ASSETS.length, from: new Date(from).toISOString(), to: new Date(end).toISOString(), split: new Date(split).toISOString(), timeframe: tf };
  }

  async function chunk(env, only = null) {
    await ensure(env);
    const now = Date.now();
    const q = only
      ? env.DB.prepare(`SELECT * FROM ${TP} WHERE done=0 AND lock_until<? AND symbol=? ORDER BY symbol`).bind(now, only)
      : env.DB.prepare(`SELECT * FROM ${TP} WHERE done=0 AND lock_until<? ORDER BY symbol`).bind(now);
    for (const row of (await q.all()).results || []) {
      const claim = await env.DB.prepare(`UPDATE ${TP} SET lock_until=? WHERE symbol=? AND lock_until<? AND done=0`).bind(now + 90000, row.symbol, now).run();
      if (!claim.meta || claim.meta.changes !== 1) continue;
      try { return await processSymbol(env, row); }
      catch (err) {
        await env.DB.prepare(`UPDATE ${TP} SET lock_until=0,note=? WHERE symbol=?`).bind(String(err.message).slice(0, 220), row.symbol).run();
        return { symbol: row.symbol, error: err.message };
      }
    }
    return { idle: true };
  }

  async function processSymbol(env, row) {
    const t0 = Date.now(), cursor = Number(row.next_ts), spanEnd = Math.min(Number(row.end_ts), cursor + chunkMs);
    const timeframes = Array.isArray(cfg.timeframes) && cfg.timeframes.length ? [...new Set(cfg.timeframes)] : [tf];
    if (!timeframes.includes(tf)) timeframes.unshift(tf);
    const warmupByTf = cfg.warmupByTf || {};
    const sourcesBefore = srcUsedByTf();
    const fetchedRows = await Promise.all(timeframes.map(async (timeframe) => {
      const step = TF_MS[timeframe] || tfMs;
      const warm = Number.isFinite(Number(warmupByTf[timeframe])) ? Number(warmupByTf[timeframe]) * DAY : warmupMs;
      const data = await fetchRange(row.symbol, timeframe, Math.max(0, cursor - warm), Math.min(spanEnd + tailMs, Date.now() - step));
      return [timeframe, data.filter((b) => Number(b.t) + step <= Date.now())];
    }));
    const context = Object.fromEntries(fetchedRows);
    const sourcesAfter = srcUsedByTf();
    const sourcesByTf = {};
    for (const [timeframe, providers] of Object.entries(sourcesAfter)) {
      for (const [provider, count] of Object.entries(providers)) {
        const delta = count - Number(sourcesBefore[timeframe]?.[provider] || 0);
        if (delta > 0) {
          sourcesByTf[timeframe] = sourcesByTf[timeframe] || {};
          sourcesByTf[timeframe][provider] = delta;
        }
      }
    }
    const t1 = Date.now();
    const bars = context[tf] || [];
    const expected = Math.max(1, Math.floor((spanEnd - cursor) / tfMs));
    if (bars.length < 100) throw new Error(`INSUFFICIENT_${tf}_DATA ${row.symbol}: ${bars.length}`);
    const chunkBars = bars.filter((b) => b.t >= cursor && b.t < spanEnd);
    const sigs = signals(bars, cursor, spanEnd, { timeframes: context, tfMs: TF_MS, symbol: row.symbol }).filter((s) => s.time > cursor && s.time <= spanEnd);
    const agg = new Map();
    for (const s of sigs) {
      const key = `${s.variant || "base"}|${s.direction}${s.regime ? "@" + s.regime : ""}|${s.time < Number(row.split_ts) ? "A" : "B"}`;
      const out = simulate(s, bars, { timeframes: context, tfMs: TF_MS, symbol: row.symbol });
      if (RISK.has(out.status)) { bump(agg, key, { n_sig: 1, risk_skip_n: 1 }); continue; }
      if (SKIP.has(out.status)) { bump(agg, key, { n_sig: 1, skip_n: 1 }); continue; }
      if (out.status === "open") { bump(agg, key, { n_sig: 1, n_fill: 1, open_n: 1 }); continue; }
      const win = out.r > 0;
      bump(agg, key, {
        n_sig: 1, n_fill: 1, wins: win ? 1 : 0, sum_r: out.r, sum_net: out.net, win_r: win ? out.r : 0, loss_r: out.r < 0 ? out.r : 0,
        sl_n: out.status === "sl" ? 1 : 0, tp_n: out.status === "tp" ? 1 : 0, partial_n: out.status === "partial" ? 1 : 0, exit_n: out.status === "exit" ? 1 : 0, timeout_n: out.status === "timeout" ? 1 : 0
      });
    }
    const stmts = [];
    for (const [key, v] of agg) {
      const [variant, direction, part] = key.split("|");
      stmts.push(env.DB.prepare(`INSERT INTO ${TS}(symbol,variant,direction,part,${COLS.join(",")}) VALUES(?,?,?,?,${COLS.map(() => "?").join(",")}) ON CONFLICT(symbol,variant,direction,part) DO UPDATE SET ${COLS.map((c) => `${c}=${c}+excluded.${c}`).join(",")}`).bind(row.symbol, variant, direction, part, ...COLS.map((c) => v[c])));
    }
    const done = spanEnd >= Number(row.end_ts) ? 1 : 0;
    stmts.push(env.DB.prepare(`UPDATE ${TP} SET next_ts=?,done=?,steps=steps+?,lock_until=0,note=?,updated_at=datetime('now') WHERE symbol=?`).bind(spanEnd, done, chunkBars.length, chunkBars.length < expected * 0.85 ? `${tf}_coverage_below_85pct` : null, row.symbol));
    await env.DB.batch(stmts);
    const t2 = Date.now();
    return { symbol: row.symbol, steps: chunkBars.length, signals: sigs.length, upto: new Date(spanEnd).toISOString(), done: !!done, ms: t2 - t0, fetch_ms: t1 - t0, compute_ms: t2 - t1, candles: { ...Object.fromEntries(Object.entries(context).map(([k, v]) => [k, v.length])), chunk: chunkBars.length }, src: srcUsed(), sources_by_tf: sourcesByTf };
  }

  async function report(env) {
    await ensure(env);
    const rows = (await env.DB.prepare(`SELECT variant,direction,part,${COLS.map((c) => `SUM(${c}) AS ${c}`).join(",")} FROM ${TS} GROUP BY variant,direction,part ORDER BY variant,direction,part`).all()).results || [];
    const progress = (await env.DB.prepare(`SELECT symbol,next_ts,end_ts,done,note FROM ${TP} ORDER BY symbol`).all()).results || [];
    const f = (x) => (Number.isFinite(Number(x)) ? Number(x).toFixed(2) : "-");
    const lines = [title, ...notes, "A=first 70%; B=last 30%. Open positions excluded from closed-trade WR/avgR.", "", "Progress:"];
    for (const p of progress) lines.push(`${p.symbol}: ${p.done ? "done" : new Date(p.next_ts).toISOString().slice(0, 10)}${p.note ? " | " + p.note : ""}`);
    lines.push("", "Results:");
    const tagged = VARIANTS.length > 1;
    const fmt = (r) => {
      const closed = (Number(r.n_fill) || 0) - (Number(r.open_n) || 0);
      const pf = Number(r.loss_r) < 0 ? Number(r.win_r) / Math.abs(Number(r.loss_r)) : null;
      return `signals=${r.n_sig} closed=${closed}${closed < 30 ? "(low sample)" : ""} WR=${closed ? f(r.wins / closed * 100) : "-"}% avgR=${closed ? f(r.sum_r / closed) : "-"} avgNetR=${closed ? f(r.sum_net / closed) : "-"} netR=${f(r.sum_net)} PF=${pf == null ? "-" : f(pf)} SL=${r.sl_n} TP=${r.tp_n} PARTIAL=${r.partial_n} EXIT=${r.exit_n} TIME=${r.timeout_n} OPEN=${r.open_n} skipped=${r.skip_n} risk_skip=${r.risk_skip_n}`;
    };
    for (const r of rows) lines.push(`${tagged ? r.variant + " " : ""}${r.direction.replace("@", " | regime=")} ${r.part}: ${fmt(r)}`);
    if (rows.some((r) => String(r.direction).includes("@"))) {
      const tot = new Map();
      for (const r of rows) {
        const k = `${r.variant}|${String(r.direction).split("@")[0]}|${r.part}`, t = tot.get(k) || Object.fromEntries(COLS.map((c) => [c, 0]));
        for (const c of COLS) t[c] += Number(r[c]) || 0;
        tot.set(k, t);
      }
      lines.push("", "Totals (all regimes):");
      for (const [k, t] of [...tot].sort((x, y) => (x[0] < y[0] ? -1 : 1))) { const [v, d, p] = k.split("|"); lines.push(`${tagged ? v + " " : ""}${d} ${p}: ${fmt(t)}`); }
    }
    return lines.join("\n");
  }

  return { ALL_VARIANTS: VARIANTS, tables: [TP, TS], title, start, chunk, report };
}