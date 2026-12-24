// src/backtest/bt-pattern-confluence.js (ریپو funda-radar-public-lab)
import { runEngine } from "../engine/index.js";
import { evaluatePatternCandidates } from "../engines/pattern-confluence.js";
import { createBacktest } from "./bt-generic.js";
import { parseEnabled } from "./variants.js";

const H = 3600000;
const DAY = 86400000;
// Research variants only; P2 is a report-only historical baseline outside this code.
export const ALL_VARIANTS = ["P17", "P18", "P26", "P34", "P37", "P44", "P49", "P60", "P61", "P62", "P63", "P64", "P65", "P66", "P67", "P68", "P69", "P70", "P71", "P72", "P73", "P74", "P75", "P76", "P77", "P78", "P79", "P80", "P81", "P82", "P83"];

const P17_RULES = { breakout: { minNetRR: 1.25 } };
const P26_RULES = {
  pattern: { maxPatternAgeCandles: 90, maxBreaksPerLine: 2, minTouchesOneSide: 1, minTouchesOtherLine: 1 },
  breakout: { allowRepeatedBreaks: true, maxConfirmLookback: 5, minOppositeTouches: 1, maxChaseAtr: 1.5, minConfirms: 1, minNetRR: 1.25, requireBiasAlignment: false }
};
const P44_RULES = { timeframe: "15m", mode: "bounce", bounce: { minConfirms: 1 } };
const P49_RULES = { timeframe: "1h", mode: "bounce", bounce: { minEntryTouches: 2 } };
const regimeVariant = (base, field, regime, direction) => ({
  ...base,
  regimeFilter: { field, regime, direction: direction || null }
});
const VARIANT_RULES = {
  P17: P17_RULES,
  P18: { breakout: { requireBiasAlignment: false } },
  P26: P26_RULES,
  P34: { timeframe: "15m", breakout: { minConfirms: 1 } },
  P37: { timeframe: "4h", pattern: { minTouchesOneSide: 1, minTouchesOtherLine: 1 }, breakout: { minOppositeTouches: 1 } },
  P44: P44_RULES,
  P49: P49_RULES,

  P60: regimeVariant(P26_RULES, "market_score_1d", "bull", "long"),
  P61: regimeVariant(P26_RULES, "market_score_1d", "bear", "short"),
  P62: regimeVariant(P26_RULES, "market_score_1d", "range"),
  P63: regimeVariant(P44_RULES, "market_score_1d", "bull", "long"),
  P64: regimeVariant(P44_RULES, "market_score_1d", "bear", "short"),
  P65: regimeVariant(P44_RULES, "market_score_1d", "range"),
  P66: regimeVariant(P49_RULES, "market_score_1d", "bull", "long"),
  P67: regimeVariant(P49_RULES, "market_score_1d", "bear", "short"),
  P68: regimeVariant(P49_RULES, "market_score_1d", "range"),
  P69: regimeVariant(P17_RULES, "market_score_1d", "bull", "long"),
  P70: regimeVariant(P17_RULES, "market_score_1d", "bear", "short"),
  P71: regimeVariant(P17_RULES, "market_score_1d", "range"),

  P72: regimeVariant(P26_RULES, "market_score_4h", "bull", "long"),
  P73: regimeVariant(P26_RULES, "market_score_4h", "bear", "short"),
  P74: regimeVariant(P26_RULES, "market_score_4h", "range"),
  P75: regimeVariant(P44_RULES, "market_score_4h", "bull", "long"),
  P76: regimeVariant(P44_RULES, "market_score_4h", "bear", "short"),
  P77: regimeVariant(P44_RULES, "market_score_4h", "range"),
  P78: regimeVariant(P49_RULES, "market_score_4h", "bull", "long"),
  P79: regimeVariant(P49_RULES, "market_score_4h", "bear", "short"),
  P80: regimeVariant(P49_RULES, "market_score_4h", "range"),
  P81: regimeVariant(P17_RULES, "market_score_4h", "bull", "long"),
  P82: regimeVariant(P17_RULES, "market_score_4h", "bear", "short"),
  P83: regimeVariant(P17_RULES, "market_score_4h", "range")
};
const ENABLED_VARIANTS = (() => { try { return parseEnabled(process.env.BT_VARIANTS, ALL_VARIANTS); } catch { return new Set(ALL_VARIANTS); } })();
const FRACTIONS = [0.25, 0.25, 0.5];
const FEE_PCT = 0.001;
const MAX_HOLD_BARS = 168;
const LIMIT_EXPIRY_MS = 8 * H;

function lastClosedIndex(rows, step, at) {
  let lo = 0, hi = rows.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (Number(rows[mid].t) + step <= at) { found = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  return found;
}

function fieldsFrom(rows, step, at, max = 200) {
  const end = lastClosedIndex(rows || [], step, at);
  if (end < 0) return {};
  const candles = rows.slice(Math.max(0, end - max + 1), end + 1);
  if (candles.length < 20) return {};
  try {
    const result = runEngine({ candles });
    return { ...(result.fields || {}), current_price: candles[candles.length - 1].c };
  } catch {
    return {};
  }
}

function mergeHtf(fields15, h1, h4, d1, price) {
  const sources = [d1, h4, h1, fields15];
  const pick = (side) => {
    const out = [];
    for (const src of sources) {
      for (const item of Array.isArray(src[side + "_levels"]) ? src[side + "_levels"] : []) {
        const level = Number(item && item.level);
        if (!Number.isFinite(level) || item.type === "fib") continue;
        if (side === "support" ? level >= price : level <= price) continue;
        if (!out.some((x) => Math.abs(x.level - level) / price < 0.003)) out.push({ ...item, level });
      }
    }
    return out.sort((a, b) => Math.abs(a.level - price) - Math.abs(b.level - price)).slice(0, 12);
  };
  const obSource = Array.isArray(h1.order_blocks) ? h1.order_blocks : (fields15.order_blocks || []);
  const order_blocks = obSource
    .map((ob) => ({ ...ob, top: Number(ob.top), bottom: Number(ob.bottom) }))
    .filter((ob) => Number.isFinite(ob.top) && Number.isFinite(ob.bottom))
    .filter((ob) => ob.type === "bullish" ? price >= ob.bottom : price <= ob.top);
  return {
    ...fields15,
    support_levels: pick("support"),
    resistance_levels: pick("resistance"),
    order_blocks
  };
}

const BOUNCE_VARIANTS = new Set(["P44", "P49", "P63", "P64", "P65", "P66", "P67", "P68", "P75", "P76", "P77", "P78", "P79", "P80"]);

function regimeAllowed(candidate, variant) {
  const filter = VARIANT_RULES[variant]?.regimeFilter;
  if (!filter) return true;
  const raw = candidate && candidate[filter.field];
  if (raw == null || raw === "") return false;
  const score = Number(raw);
  if (!Number.isFinite(score)) return false;
  if (filter.regime === "bull" && score < 20) return false;
  if (filter.regime === "bear" && score > -20) return false;
  if (filter.regime === "range" && Math.abs(score) >= 20) return false;
  if (filter.direction && candidate.direction !== filter.direction) return false;
  return true;
}

function candidateFor(variant, result) {
  if (BOUNCE_VARIANTS.has(variant)) {
    const bounce = result.bounces?.[variant];
    return bounce && bounce.status === "SIGNAL" && regimeAllowed(bounce, variant) ? bounce : null;
  }
  const breakout = result.breakouts?.[variant];
  return breakout && breakout.status === "SIGNAL" && regimeAllowed(breakout, variant) ? breakout : null;
}

function makeSignals(bars, cursor, spanEnd, context) {
  const tf = context.timeframes || {};
  const tfMs = context.tfMs || {};
  const timeframes = ["15m", "1h", "4h", "1d"];
  const groups = new Map();
  for (const variant of ALL_VARIANTS) {
    if (!ENABLED_VARIANTS.has(variant)) continue;
    const signalTf = VARIANT_RULES[variant]?.timeframe || "1h";
    if (!groups.has(signalTf)) groups.set(signalTf, []);
    groups.get(signalTf).push(variant);
  }

  const out = [];
  const lastSignalByVariant = new Map();
  const fieldCache = new Map();
  const cachedFields = (key, rows, step, at) => {
    const end = lastClosedIndex(rows || [], step, at);
    if (end < 0) return {};
    const candleTime = Number(rows[end].t);
    const cached = fieldCache.get(key);
    if (cached && cached.time === candleTime) return cached.fields;
    const fields = fieldsFrom(rows, step, at, 200);
    fieldCache.set(key, { time: candleTime, fields });
    return fields;
  };

  for (const [signalTf, variants] of groups) {
    if (!timeframes.includes(signalTf)) continue;
    const rows = tf[signalTf] || (signalTf === "1h" ? bars : []);
    const step = Number(tfMs[signalTf]) || ({ "15m": 900000, "1h": H, "4h": 4 * H, "1d": DAY }[signalTf]);
    if (!Array.isArray(rows) || rows.length < 40) continue;
    const rulesByVariant = Object.fromEntries(variants.map((variant) => [variant, VARIANT_RULES[variant] || {}]));

    for (let i = 0; i < rows.length; i++) {
      const candle = rows[i];
      const signalTime = Number(candle.t) + step;
      if (signalTime <= cursor || signalTime > spanEnd || i < 40) continue;
      const window = rows.slice(Math.max(0, i - 200), i + 1);
      const price = Number(candle.c);
      if (!(price > 0)) continue;

      const f15 = cachedFields("15m", tf["15m"] || [], 900000, signalTime);
      const f1 = cachedFields("1h", tf["1h"] || bars, H, signalTime);
      const f4 = cachedFields("4h", tf["4h"] || [], 4 * H, signalTime);
      const fd = cachedFields("1d", tf["1d"] || [], DAY, signalTime);
      const regimeSource = ({ "15m": f15, "1h": f1, "4h": f4, "1d": fd })[signalTf] || {};
      const fields = {
        ...mergeHtf(f15, f1, f4, fd, price),
        current_price: price,
        signal_regime: regimeSource.regime || "unknown",
        signal_market_score: regimeSource.market_score,
        regime_1d: fd.regime || "unknown",
        market_score_1d: fd.market_score,
        regime_4h: f4.regime || "unknown",
        market_score_4h: f4.market_score
      };
      const result = evaluatePatternCandidates(context.symbol, window, fields, rulesByVariant);
      if (result.status !== "OK") continue;

      for (const variant of variants) {
        const candidate = candidateFor(variant, result);
        if (!candidate || candidate.status !== "SIGNAL") continue;
        if (![candidate.entry, candidate.stop_loss, candidate.tp1, candidate.tp2, candidate.tp3].every((x) => Number.isFinite(Number(x)))) continue;
        const previous = lastSignalByVariant.get(variant);
        if (previous && signalTime - previous < 12 * H) continue;
        lastSignalByVariant.set(variant, signalTime);
        out.push({
          ...candidate,
          symbol: context.symbol,
          variant,
          timeframe: signalTf,
          time: signalTime,
          market_price_at_signal: price
        });
      }
    }
  }
  return out.sort((a, b) => a.time - b.time);
}
function simulatePattern(signal, bars, context = {}) {
  const candles = context.timeframes && context.timeframes["5m"] ? context.timeframes["5m"] : bars;
  const STEP = 300000;
  const originalEntry = Number(signal.entry), sl = Number(signal.stop_loss);
  const targets = [Number(signal.tp1), Number(signal.tp2), Number(signal.tp3)];
  const sign = signal.direction === "long" ? 1 : -1;
  const risk0 = Math.abs(originalEntry - sl);
  if (!(risk0 > 0) || !targets.every(Number.isFinite)) return { status: "invalid" };
  const marketAtSignal = Number(signal.market_price_at_signal);
  if (Number.isFinite(marketAtSignal) && marketAtSignal > 0) {
    const marketOrder = String(signal.order_type || "").toUpperCase() === "MARKET";
    const validGeometry = sign > 0
      ? sl < originalEntry && (marketOrder ? originalEntry <= marketAtSignal : originalEntry < marketAtSignal) && marketAtSignal < targets[0] && targets[0] < targets[1] && targets[1] <= targets[2]
      : targets[2] <= targets[1] && targets[1] < targets[0] && (marketOrder ? marketAtSignal <= originalEntry : marketAtSignal < originalEntry) && originalEntry < sl;
    if (!validGeometry) return { status: "invalid" };
  }

  const signalTf = signal.timeframe || "1h";
  const limitExpiryMs = ({ "15m": 6 * H, "1h": 12 * H, "4h": 24 * H, "1d": 48 * H })[signalTf] || LIMIT_EXPIRY_MS;
  const maxHoldMs = 72 * H;
  let fillIndex = -1, entry = originalEntry, entryTs = null, pendingFill = false;
  if (String(signal.order_type || "").toUpperCase() === "MARKET") {
    fillIndex = candles.findIndex((b) => Number(b.t) >= signal.time);
    if (fillIndex < 0) return { status: "open" };
    const first = candles[fillIndex];
    const firstTs = Number(first.t);
    if (firstTs - signal.time > 20 * 60000) return { status: "invalid" };
    const fill = Number(first.o) || Number(first.c);
    if (!(fill > 0) || Math.abs(fill - originalEntry) / risk0 > 0.2) return { status: "invalid" };
    if ((fill - sl) * sign <= 0 || (targets[0] - fill) * sign <= 0) return { status: "invalid" };
    entry = fill;
    entryTs = firstTs;
  } else {
    const expires = signal.time + limitExpiryMs;
    for (let i = 0; i < candles.length; i++) {
      const b = candles[i], t = Number(b.t);
      if (t < signal.time) continue;
      if (t - signal.time >= limitExpiryMs) break;
      const touched = sign > 0 ? Number(b.l) <= entry : Number(b.h) >= entry;
      if (touched) {
        fillIndex = i;
        entryTs = t;
        pendingFill = true;
        break;
      }
      const missed = sign > 0 ? Number(b.h) >= targets[2] : Number(b.l) <= targets[2];
      if (missed) return { status: "no_entry_data" };
    }
    if (fillIndex < 0) {
      const last = candles[candles.length - 1];
      return last && Number(last.t) < expires ? { status: "open" } : { status: "no_entry_data" };
    }
  }

  const risk = Math.abs(entry - sl);
  if (!(risk > 0) || (entry - sl) * sign <= 0 || (targets[0] - entry) * sign <= 0) return { status: "invalid" };
  let stop = sl, realizedR = 0, hits = 0;

  for (let i = fillIndex; i < candles.length; i++) {
    const b = candles[i];
    const t = Number(b.t);
    const stopHit = sign > 0 ? Number(b.l) <= stop : Number(b.h) >= stop;
    if (stopHit) {
      const remaining = 1 - FRACTIONS.slice(0, hits).reduce((sum, f) => sum + f, 0);
      realizedR += remaining * ((stop - entry) * sign / risk);
      const feeR = (2 * FEE_PCT * entry) / risk;
      return { status: hits ? "partial" : "sl", r: realizedR, net: realizedR - feeR };
    }

    // در کندل پرشدن Limit، تراکر واقعی تارگت‌ها را بررسی نمی‌کند.
    if (!(pendingFill && i === fillIndex)) {
      while (hits < 3) {
        const target = targets[hits];
        const targetHit = sign > 0 ? Number(b.h) >= target : Number(b.l) <= target;
        if (!targetHit) break;
        realizedR += FRACTIONS[hits] * ((target - entry) * sign / risk);
        hits++;
        stop = hits === 1 ? entry : hits === 2 ? targets[0] : targets[1];
        if (hits === 3) {
          const feeR = (2 * FEE_PCT * entry) / risk;
          return { status: "tp", r: realizedR, net: realizedR - feeR };
        }
      }
    }

    if (t + STEP - entryTs >= maxHoldMs) {
      const remaining = 1 - FRACTIONS.slice(0, hits).reduce((sum, f) => sum + f, 0);
      realizedR += remaining * ((Number(b.c) - entry) * sign / risk);
      const feeR = (2 * FEE_PCT * entry) / risk;
      return { status: "timeout", r: realizedR, net: realizedR - feeR };
    }
  }

  const last = candles[candles.length - 1];
  if (!last || Number(last.t) + STEP - entryTs < maxHoldMs) return { status: "open" };
  const remaining = 1 - FRACTIONS.slice(0, hits).reduce((sum, f) => sum + f, 0);
  realizedR += remaining * ((Number(last.c) - entry) * sign / risk);
  const feeR = (2 * FEE_PCT * entry) / risk;
  return { status: "timeout", r: realizedR, net: realizedR - feeR };
}

const BT = createBacktest({
  prefix: "btpc",
  tf: "1h",
  tfMs: H,
  title: "Pattern Confluence · Bounce / Rejection multi-timeframe experiment",
  notes: [
    "P17/P18/P26 کنترل‌های Breakout؛ P34/P37 کنترل‌های 15m/4h برای فراوانی و کیفیت.",
    "P60-P83 رژیم صعودی/نزولی/رنج از market_score روزانه و 4h؛ P17/P26/P44/P49 مبناهای مستقل.",
    "رژیم فقط از آخرین کندل بسته‌شده‌ی 1d/4h خوانده می‌شود؛ unknown به هیچ گروهی تخصیص نمی‌یابد.",
    "P44 و P49 کنترل‌های Bounce؛ P34 و P37 کنترل‌های Breakout در تایم‌فریم‌های پایین‌تر هستند.",
    "P0 و P2 در این آزمایشگاه تعریف یا اجرا نمی‌شوند؛ فقط داده تاریخی P2 در گزارش مقایسه می‌آید.",
    "تایم‌فریم سیگنال مستقل است؛ خروج‌ها با کندل 5m و حد نگهداری 72 ساعت شبیه‌سازی می‌شوند؛ مهلت Limit متناسب با تایم‌فریم است.",
    "تأییدیه‌ها با کندل‌های بسته‌شده 15m/1h/4h/1d و فقط تا زمان سیگنال ساخته می‌شوند؛ داده‌ی زنده/شواهد فعلی استفاده نمی‌شود.",
    "ورود Limit: 6h در 15m، 12h در 1h، 24h در 4h و 48h در 1d؛ ورود Market روی Open اولین کندل 5m با سقف لغزش 0.2R.",
    "خروج پلکانی ۲۵٪/۲۵٪/۵۰٪؛ استاپ پس از TP1 به BE و پس از TP2 به TP1 منتقل می‌شود؛ حداکثر عمر پوزیشن ۷۲ ساعت."
  ],
  variants: ALL_VARIANTS,
  timeframes: ["1h", "15m", "4h", "1d", "5m"],
  warmupByTf: { "1h": 15, "15m": 3, "4h": 40, "1d": 210, "5m": 3 },
  chunkDays: 90,
  tailDays: 4,
  signals: makeSignals,
  simulate: simulatePattern
});

const P2_HISTORICAL_REFERENCE = [
  "P2 historical baseline (reference only; NOT executable and NOT rerun)",
  "Source: run_id=51413638109 | commit=e07f848 | period=365d | assets=10 | simulation=5m Shadow Tracker",
  "closed=33 | win_rate=72.7% | average_net_R=+0.34R | total_net_R=+11.17R | PF=2.83",
  "training_net_R=+2.59R | validation_net_R=+8.58R"
].join("\\n");

export const PATTERN_CONFLUENCE_BT = {
  days: 1000,
  variants: ALL_VARIANTS,
  tables: BT.tables,
  title: BT.title,
  start: BT.start,
  chunk: BT.chunk,
  sections: async (env) => [[BT.title, (await BT.report(env)) + "\\n\\n===== HISTORICAL REFERENCE =====\\n" + P2_HISTORICAL_REFERENCE]]
};
