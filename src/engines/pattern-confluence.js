// src/engines/pattern-confluence.js (ریپو funda-radar-public-lab)
// موتور اول از ۳ موتور جدید: Pattern + Confluence
// هندسه‌ی الگو از buildPattern (کانال/مثلث/گوه روی ۱h)، تأییدیه از ماژول‌ها (S/R، OB، فیبو، ساختار بازار)
// حداقل ۲ تأییدیه + ۳ تارگت (خروج ۲۵٪/۲۵٪/۵۰٪ مثل ماژولار) + Net RR وزن‌دار

import { buildPattern, computeATR } from "../patterns/classic-patterns.js";

export const CONFLUENCE_ENGINE = "confluence_pattern";
export const MIN_CONFLUENCE_SCORE = 60;

const MIN_CONFIRMS = 2;
const MIN_NET_RR = 1.5;
const MIN_TP1_R = 0.6;
const MIN_TP_GAP_R = 0.4;
const FEE_PCT = 0.001;
const TP_FRACTIONS = [0.25, 0.25, 0.5];
const MIN_TOUCHES_CHANNEL = 3;
const MIN_TOUCHES_CONVERGING = 2;
const MIN_CANDLES = 20;
const NEAR_LINE_ATR = 0.75;
const BREAKOUT_CONFIRM_LOOKBACK = 3;
const BREAKOUT_MAX_CHASE_ATR = 1.0;
const SL_MIN_ATR = 0.9;
const SL_MAX_ATR = 2.8;
const SL_BASE_ATR = 1.2;
const SL_STRUCT_MIN_ATR = 0.5;
const TARGET_CAP_PCT = 0.08;
const LEVEL_DEDUP_PCT = 0.003;
const APEX_WARN = 0.7;
const APEX_DANGER = 0.85;
const FIB_KEYS = ["fib_382", "fib_5", "fib_618", "fib_786"];

const finiteNumber = (n) => Number.isFinite(Number(n)) ? Number(n) : null;
const aligned = (bias, dir) => (bias === "up" && dir === "long") || (bias === "down" && dir === "short");

// ---------- سطوح چندتایم‌فریمی (۱h/۴h/روزانه) ----------
function findConfirmations(f, top, bottom, direction) {
  const pad = (top - bottom) * 0.25;
  const lo = bottom - pad;
  const hi = top + pad;
  const notes = [];

  const srList = direction === "long" ? (f.support_levels || []) : (f.resistance_levels || []);
  if (srList.some((s) => (s.touches || 0) >= 2 && s.level >= lo && s.level <= hi)) notes.push("structure_level");

  const obHit = (f.order_blocks || []).some(
    (ob) => (direction === "long" ? ob.type === "bullish" : ob.type === "bearish") && ob.top >= lo && ob.bottom <= hi
  );
  if (obHit) notes.push("order_block");

  if (f.fib_levels && typeof f.fib_levels === "object") {
    const fibHit = FIB_KEYS.some((k) => {
      const v = Number(f.fib_levels[k]);
      return Number.isFinite(v) && v >= lo && v <= hi;
    });
    if (fibHit) notes.push("fibonacci");
  }

  if ((direction === "long" && f.bos === "bullish") || (direction === "short" && f.bos === "bearish")) {
    notes.push("market_structure");
  }

  return notes;
}

// ---------- استاپ: خط الگو + ATR + S/R + OB ----------
function resolveStop(f, atr, direction, entry, lineStop) {
  const cands = [];
  cands.push({ price: direction === "long" ? entry - atr * SL_BASE_ATR : entry + atr * SL_BASE_ATR, source: "atr", weight: 1 });
  if (lineStop !== null && Number.isFinite(lineStop)) cands.push({ price: lineStop, source: "pattern_line", weight: 2.5 });

  const srList = direction === "long" ? (f.support_levels || []) : (f.resistance_levels || []);
  for (const sr of srList) {
    const level = sr.level;
    if (direction === "long" ? level >= entry : level <= entry) continue;
    const dist = Math.abs(entry - level);
    if (dist < atr * SL_STRUCT_MIN_ATR || dist > atr * SL_MAX_ATR) continue;
    cands.push({ price: direction === "long" ? level - atr * 0.15 : level + atr * 0.15, source: "structure", weight: 2 });
  }

  for (const ob of f.order_blocks || []) {
    if (direction === "long" && ob.type !== "bullish") continue;
    if (direction === "short" && ob.type !== "bearish") continue;
    const level = direction === "long" ? ob.bottom : ob.top;
    if (direction === "long" ? level >= entry : level <= entry) continue;
    const dist = Math.abs(entry - level);
    if (dist < atr * SL_STRUCT_MIN_ATR || dist > atr * SL_MAX_ATR) continue;
    cands.push({ price: direction === "long" ? level - atr * 0.1 : level + atr * 0.1, source: "order_block", weight: 2 });
  }

  const minDist = atr * SL_MIN_ATR;
  const maxDist = atr * SL_MAX_ATR;
  const valid = cands.filter((c) => {
    const d = Math.abs(entry - c.price);
    return d >= minDist && d <= maxDist;
  });
  if (!valid.length) return null;

  const scored = valid.map((c) => {
    const dist = Math.abs(entry - c.price);
    let bonus = 0;
    for (const o of valid) {
      if (o !== c && Math.abs(o.price - c.price) <= atr * 0.4) bonus += o.weight * 0.5;
    }
    return { ...c, dist, score: c.weight + bonus - (dist / atr) * 0.3 };
  });
  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];

  return {
    price: best.price,
    source: best.source,
    distATR: best.dist / atr,
    allSources: valid.filter((v) => Math.abs(v.price - best.price) <= atr * 0.4).map((v) => v.source)
  };
}

// ---------- ۳ تارگت + Net RR وزن‌دار (۲۵٪/۲۵٪/۵۰٪) ----------
function evaluateTargets(direction, entry, sl, tps) {
  const risk = Math.abs(entry - sl);
  const sign = direction === "long" ? 1 : -1;
  const d = tps.map((t) => (t - entry) * sign);
  if (!(risk > 0) || !(d[0] > 0 && d[1] > d[0] && d[2] > d[1])) return { ok: false, why: "targets_order" };
  if (d[0] < risk * MIN_TP1_R) return { ok: false, why: "tp1_too_close" };
  if (d[1] - d[0] < risk * MIN_TP_GAP_R || d[2] - d[1] < risk * MIN_TP_GAP_R) return { ok: false, why: "tp_gap_small" };

  const weighted = (TP_FRACTIONS[0] * d[0] + TP_FRACTIONS[1] * d[1] + TP_FRACTIONS[2] * d[2]) / risk;
  const feeCost = (FEE_PCT * 2) / (risk / entry);
  return { ok: true, grossRR: d[2] / risk, netRR: weighted - feeCost };
}

function baseScore(kind, pattern, confirms, entryTouches, minTouches, direction) {
  let score = kind === "breakout" ? 58 : 50;
  score += Math.min(4, confirms.length) * 10;
  if (pattern.bothLinesClean) score += 12;
  score += Math.min(9, Math.max(0, entryTouches - minTouches) * 3);
  if (pattern.apexRatio >= APEX_DANGER) score -= 18;
  else if (pattern.apexRatio >= APEX_WARN) score -= 8;
  const bias = pattern.direction_bias;
  if (bias !== "neutral") {
    if (aligned(bias, direction)) score += 8;
    else score -= pattern.type === "channel" ? 12 : 20;
  }
  return Math.max(0, Math.min(100, score));
}

function makeResult(symbol, pattern, kind, direction, entry, sl, stop, tps, tgt, confirms, score, orderType, extra = {}, rules = {}) {
  const minConfirms = Number.isFinite(Number(rules.minConfirms)) ? Number(rules.minConfirms) : MIN_CONFIRMS;
  const minNetRR = Number.isFinite(Number(rules.minNetRR)) ? Number(rules.minNetRR) : MIN_NET_RR;
  const status = confirms.length < minConfirms
    ? "NO_TRADE_LOW_CONFLUENCE"
    : (tgt.ok && tgt.netRR >= minNetRR ? "SIGNAL" : "NO_TRADE_RR");

  const typeFa = {
    channel: "کانال",
    box: "باکس (کانال افقی)",
    ascending_triangle: "مثلث صعودی",
    descending_triangle: "مثلث نزولی",
    symmetric_triangle: "مثلث متقارن",
    rising_wedge: "گوه صعودی",
    falling_wedge: "گوه نزولی"
  }[pattern.type] || pattern.type;

  return {
    symbol,
    status,
    engine: CONFLUENCE_ENGINE,
    setup_mode: "modular",
    pattern_type: `confluence_${pattern.type}`,
    pattern_state: kind,
    zone_source: `pattern_${pattern.type}_${kind}`,
    timeframe: "1h",
    direction,
    order_type: orderType,
    initial_status: orderType === "MARKET" ? "ACTIVE" : "PENDING",
    entry,
    stop_loss: sl,
    stop_source: stop.source,
    stop_sources: stop.allSources,
    stop_dist_atr: finiteNumber(stop.distATR),
    tp1: tps[0],
    tp2: tps[1],
    tp3: tps[2],
    gross_rr: tgt.ok ? finiteNumber(tgt.grossRR) : null,
    net_rr: tgt.ok ? finiteNumber(tgt.netRR) : null,
    target_check: tgt.ok ? null : tgt.why,
    score,
    confluence: confirms.length,
    confluence_notes: confirms,
    apex_ratio: finiteNumber(pattern.apexRatio),
    line_stats: {
      upper_touches: pattern.upperStats.touches,
      upper_breaks: pattern.upperStats.breaks,
      lower_touches: pattern.lowerStats.touches,
      lower_breaks: pattern.lowerStats.breaks
    },
    pattern_fa: typeFa,
    ...extra
  };
}

// ---------- باکس: کانال بدون شیب (دو خط تخت)؛ buildPattern این حالت رو رد می‌کنه ----------
const BOX_WINDOW = 70, BOX_TOL_ATR = 0.6, BOX_MIN_TOUCHES = 3, BOX_MIN_H_ATR = 2.5, BOX_MAX_H_ATR = 14;

function rawSwings(candles, lb) {
  const highs = [], lows = [];
  for (let i = lb; i < candles.length - lb; i++) {
    let isH = true, isL = true;
    for (let j = i - lb; j <= i + lb; j++) {
      if (j === i) continue;
      if (candles[j].h >= candles[i].h) isH = false;
      if (candles[j].l <= candles[i].l) isL = false;
    }
    if (isH) highs.push({ index: i, price: candles[i].h });
    if (isL) lows.push({ index: i, price: candles[i].l });
  }
  return { highs, lows };
}

function bestCluster(list, tol, preferHigh) {
  let best = null;
  for (const a of list) {
    const members = list.filter((b) => Math.abs(b.price - a.price) <= tol);
    const level = members.reduce((sum, m) => sum + m.price, 0) / members.length;
    if (!best || members.length > best.count || (members.length === best.count && (preferHigh ? level > best.level : level < best.level))) {
      best = { count: members.length, level, members };
    }
  }
  return best;
}

function detectBox(candles, atr) {
  const n = candles.length;
  const start = Math.max(0, n - BOX_WINDOW);
  const win = candles.slice(start);
  const sw = rawSwings(win, 3);
  const tol = atr * BOX_TOL_ATR;
  const up = bestCluster(sw.highs, tol, true);
  const lo = bestCluster(sw.lows, tol, false);
  if (!up || !lo || up.count < BOX_MIN_TOUCHES || lo.count < BOX_MIN_TOUCHES) return null;

  const U = up.level, L = lo.level, h = U - L;
  if (h < atr * BOX_MIN_H_ATR || h > atr * BOX_MAX_H_ATR) return null;

  const first = Math.min(up.members[0].index, lo.members[0].index);
  const upBreaks = [], downBreaks = [];
  let upOut = false, downOut = false;
  for (let i = first; i < win.length; i++) {
    const c = win[i].c;
    const aboveNow = c > U + tol * 0.5, belowNow = c < L - tol * 0.5;
    if (aboveNow && !upOut) upBreaks.push(start + i);
    if (belowNow && !downOut) downBreaks.push(start + i);
    upOut = aboveNow;
    downOut = belowNow;
  }

  return {
    type: "box", direction_bias: "neutral", isConverging: false, apexRatio: 0,
    bothLinesClean: upBreaks.length + downBreaks.length === 0,
    lastCandleIndex: n - 1, firstIndex: start + first,
    upperValueNow: U, lowerValueNow: L, upperValueAt: () => U, lowerValueAt: () => L,
    upper: { valueAt: () => U }, lower: { valueAt: () => L },
    upperStats: { touches: up.count, breaks: upBreaks.length, breakIndices: upBreaks, currentlyBroken: upOut },
    lowerStats: { touches: lo.count, breaks: downBreaks.length, breakIndices: downBreaks, currentlyBroken: downOut }
  };
}

// ---------- ستاپ ۱: بانس از خط الگو ----------
function buildBounce(symbol, pattern, candles, atr, f, rules = {}) {
  const lastIndex = pattern.lastCandleIndex;
  const price = candles[lastIndex].c;
  const upperNow = pattern.upperValueNow;
  const lowerNow = pattern.lowerValueNow;
  const mid = (upperNow + lowerNow) / 2;
  const height = upperNow - lowerNow;

  if (pattern.upperStats.currentlyBroken || pattern.lowerStats.currentlyBroken) return null;

  const nearLower = Math.abs(price - lowerNow) <= atr * NEAR_LINE_ATR;
  const nearUpper = Math.abs(price - upperNow) <= atr * NEAR_LINE_ATR;
  if (nearLower === nearUpper) return null;

  const direction = nearLower ? "long" : "short";
  const bias = pattern.direction_bias;
  if (rules.requireBiasAlignment !== false && pattern.isConverging && bias !== "neutral" && !aligned(bias, direction)) return null;

  const entryStats = direction === "long" ? pattern.lowerStats : pattern.upperStats;
  const minTouches = (pattern.type === "channel" || pattern.type === "box") ? MIN_TOUCHES_CHANNEL : MIN_TOUCHES_CONVERGING;
  const minEntryTouches = Number.isFinite(Number(rules.minEntryTouches)) ? Number(rules.minEntryTouches) : minTouches;
  if (entryStats.breaks > 0 || entryStats.touches < minEntryTouches) return null;

  const entryLine = direction === "long" ? lowerNow : upperNow;
  const through = direction === "long" ? price <= entryLine : price >= entryLine;
  const entry = through ? price : entryLine;
  const sign = direction === "long" ? 1 : -1;
  const opp = direction === "long" ? upperNow : lowerNow;

  let tps;
  if (pattern.isConverging && aligned(bias, direction)) {
    const startH = pattern.upper.valueAt(pattern.firstIndex) - pattern.lower.valueAt(pattern.firstIndex);
    const ext = Math.min(startH, entry * TARGET_CAP_PCT);
    tps = [opp, opp + sign * ext * 0.6, opp + sign * ext];
  } else {
    const ext = Math.min(height * 0.5, entry * TARGET_CAP_PCT);
    tps = [mid, opp, opp + sign * ext];
  }

  const lineStop = entryLine - sign * atr * 0.5;
  const stop = resolveStop(f, atr, direction, entry, lineStop);
  if (!stop) return null;

  const tgt = evaluateTargets(direction, entry, stop.price, tps);
  const confirms = findConfirmations(f, entryLine + atr, entryLine - atr, direction);
  const score = baseScore("bounce", pattern, confirms, entryStats.touches, minTouches, direction);

  return makeResult(symbol, pattern, "bounce", direction, entry, stop.price, stop, tps, tgt, confirms, score, through ? "MARKET" : "LIMIT", {
    text_note: direction === "long" ? "لانگ از خط پایین الگو با تأییدیه" : "شورت از خط بالای الگو با تأییدیه"
  }, rules);
}

// ---------- ستاپ ۲: ریتست بعد از شکست الگو ----------
function buildBreakout(symbol, pattern, candles, atr, f, rules = {}) {
  const lastIndex = pattern.lastCandleIndex;
  const upperBreaks = pattern.upperStats.breakIndices;
  const lowerBreaks = pattern.lowerStats.breakIndices;
  const allowRepeatedBreaks = rules.allowRepeatedBreaks === true;
  const upperActive = upperBreaks.length > 0 && pattern.upperStats.currentlyBroken;
  const lowerActive = lowerBreaks.length > 0 && pattern.lowerStats.currentlyBroken;
  if (allowRepeatedBreaks) {
    if (upperActive === lowerActive || (upperBreaks.length && lowerBreaks.length)) return null;
  } else if (upperBreaks.length + lowerBreaks.length !== 1) {
    return null;
  }

  const isUpper = upperActive;
  const brokenStats = isUpper ? pattern.upperStats : pattern.lowerStats;
  const oppositeStats = isUpper ? pattern.lowerStats : pattern.upperStats;
  const breakIndex = (isUpper ? upperBreaks : lowerBreaks).slice(-1)[0];
  const direction = isUpper ? "long" : "short";
  const sign = isUpper ? 1 : -1;

  const maxConfirmLookback = Number.isFinite(Number(rules.maxConfirmLookback)) ? Number(rules.maxConfirmLookback) : BREAKOUT_CONFIRM_LOOKBACK;
  const minOppositeTouches = Number.isFinite(Number(rules.minOppositeTouches)) ? Number(rules.minOppositeTouches) : 2;
  const requireBiasAlignment = rules.requireBiasAlignment !== false;
  if (!brokenStats.currentlyBroken) return null;
  if (lastIndex - breakIndex > maxConfirmLookback) return null;
  if (oppositeStats.touches < minOppositeTouches) return null;
  if (requireBiasAlignment && pattern.direction_bias !== "neutral" && !aligned(pattern.direction_bias, direction)) return null;

  const price = candles[lastIndex].c;
  const lineNow = isUpper ? pattern.upperValueNow : pattern.lowerValueNow;
  const maxChaseAtr = Number.isFinite(Number(rules.maxChaseAtr)) ? Number(rules.maxChaseAtr) : BREAKOUT_MAX_CHASE_ATR;
  if (Math.abs(price - lineNow) > atr * maxChaseAtr) return null;

  const breakLevel = isUpper ? pattern.upperValueAt(breakIndex) : pattern.lowerValueAt(breakIndex);
  const patternHeight = pattern.upperValueAt(breakIndex) - pattern.lowerValueAt(breakIndex);
  if (!(patternHeight > 0)) return null;

  // ورود روی ریتست خط شکسته‌شده (لیمیت)
  const entry = lineNow;
  const move = Math.min(patternHeight, entry * TARGET_CAP_PCT);
  const tp3 = breakLevel + sign * move;
  const tps = [entry + (tp3 - entry) * 0.35, entry + (tp3 - entry) * 0.65, tp3];

  const lineStop = entry - sign * atr * 0.6;
  const stop = resolveStop(f, atr, direction, entry, lineStop);
  if (!stop) return null;

  const tgt = evaluateTargets(direction, entry, stop.price, tps);
  const confirms = findConfirmations(f, Math.max(breakLevel, entry) + atr, Math.min(breakLevel, entry) - atr, direction);
  const score = baseScore("breakout", pattern, confirms, oppositeStats.touches, 2, direction);

  return makeResult(symbol, pattern, "breakout", direction, entry, stop.price, stop, tps, tgt, confirms, score, "LIMIT", {
    text_note: direction === "long"
      ? "شکست الگو به بالا؛ ورود روی ریتست خط شکسته‌شده"
      : "شکست الگو به پایین؛ ورود روی ریتست خط شکسته‌شده",
    breakout_age_bars: lastIndex - breakIndex,
    breakout_chase_atr: Math.abs(price - lineNow) / atr
  }, rules);
}


function buildShadowPatternCandidate(base, pattern, candles, atr, f) {
  if (!base || !base.direction) return null;
  const liveReferencePrice = Number(f.current_price);
  const market = Number.isFinite(liveReferencePrice) && liveReferencePrice > 0 ? liveReferencePrice : Number(candles[candles.length - 1]?.c);
  if (!Number.isFinite(market) || market <= 0) return null;
  const long = base.direction === "long";
  const sign = long ? 1 : -1;
  const height = pattern.upperValueNow - pattern.lowerValueNow;
  if (!(height > 0)) return null;
  const raw = [base.entry, long ? pattern.lowerValueNow : pattern.upperValueNow];
  const levels = long ? (f.support_levels || []) : (f.resistance_levels || []);
  for (const x of levels) raw.push(Number(x && x.level));
  for (const ob of f.order_blocks || []) {
    if (ob.type !== (long ? "bullish" : "bearish")) continue;
    raw.push(Number(ob.top), Number(ob.bottom));
  }
  const entries = [...new Set(raw.map(Number).filter((v) => Number.isFinite(v) && v > 0 && (long ? v < market : v > market)))];
  entries.sort((a, b) => long ? b - a : a - b);
  for (const entry of entries) {
    const lineStop = entry - sign * atr * 0.5;
    const stop = resolveStop(f, atr, base.direction, entry, lineStop);
    if (!stop) continue;
    const risk = Math.abs(entry - stop.price);
    const tp3 = Number(base.tp3);
    const path = (tp3 - entry) * sign;
    if (!(risk > 0) || !(path > 0) || path > entry * TARGET_CAP_PCT) continue;
    const tps = [entry + sign * path * 0.35, entry + sign * path * 0.65, tp3];
    if (long ? !(market < tps[0]) : !(market > tps[0])) continue;
    const tgt = evaluateTargets(base.direction, entry, stop.price, tps);
    if (!tgt.ok || tgt.netRR < MIN_NET_RR) continue;
    const riskAtr = risk / atr;
    if (riskAtr < SL_MIN_ATR || riskAtr > SL_MAX_ATR) continue;
    return {
      ...base,
      status: "NO_TRADE_SHADOW_ENTRY_REPLACED",
      order_type: "LIMIT", initial_status: "PENDING",
      entry, stop_loss: stop.price, stop_source: stop.source, stop_sources: stop.allSources,
      stop_dist_atr: finiteNumber(riskAtr), tp1: tps[0], tp2: tps[1], tp3: tps[2],
      gross_rr: finiteNumber(tgt.grossRR), net_rr: finiteNumber(tgt.netRR), target_check: null,
      market_price_at_signal: market, shadow_original_entry: base.entry, shadow_entry_replaced: entry !== base.entry,
      shadow_entry_source: "pattern_structure_level"
    };
  }
  return null;
}

// ---------- API خالص برای بک‌تست: فقط داده‌های در دسترس در زمان سیگنال ----------
export function evaluatePatternCandidates(symbol, candles, fields, rulesByVariant = {}) {
  if (!Array.isArray(candles) || candles.length < MIN_CANDLES) return { status: "NO_PATTERN_DATA" };
  const atr = computeATR(candles, 14);
  if (!atr) return { status: "NO_PATTERN_ATR" };

  const patterns = new Map();
  const breakouts = {};
  const bounces = {};
  const enrich = (candidate, pattern, rules = {}, sourceFields = fields) => candidate ? {
    ...candidate,
    timeframe: rules.timeframe || "1h",
    signal_regime: sourceFields.signal_regime || "unknown",
    signal_market_score: finiteNumber(sourceFields.signal_market_score),
    regime_1d: sourceFields.regime_1d || "unknown",
    market_score_1d: finiteNumber(sourceFields.market_score_1d),
    regime_4h: sourceFields.regime_4h || "unknown",
    market_score_4h: finiteNumber(sourceFields.market_score_4h),
    direction_bias: pattern.direction_bias,
    both_lines_clean: !!pattern.bothLinesClean,
    pattern_apex_ratio: finiteNumber(pattern.apexRatio)
  } : null;

  for (const [variant, rules] of Object.entries(rulesByVariant || {})) {
    const patternOptions = rules.pattern || {};
    const patternKey = JSON.stringify(patternOptions);
    let pattern = patterns.get(patternKey);
    if (pattern === undefined) {
      const built = buildPattern(candles, atr, patternOptions);
      pattern = built.pattern;
      if (!pattern && built.reason === "no_shape") pattern = detectBox(candles, atr);
      patterns.set(patternKey, pattern || null);
    }
    if (!pattern) {
      breakouts[variant] = null;
      continue;
    }
    if (rules.mode === "bounce") {
      bounces[variant] = enrich(buildBounce(symbol, pattern, candles, atr, fields, rules.bounce || {}), pattern, rules, fields);
      breakouts[variant] = null;
    } else {
      breakouts[variant] = enrich(buildBreakout(symbol, pattern, candles, atr, fields, rules.breakout || {}), pattern, rules, fields);
      bounces[variant] = null;
    }
  }

  const basePattern = [...patterns.values()].find(Boolean);
  if (!basePattern) return { status: "NO_PATTERN", breakouts, reason: "no_pattern" };
  const bounce = buildBounce(symbol, basePattern, candles, atr, fields);
  return {
    status: "OK",
    pattern_type: basePattern.type,
    atr,
    breakouts,
    bounces,
    bounce: enrich(bounce, basePattern, {}, fields)
  };
}