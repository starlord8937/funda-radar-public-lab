// src/patterns/classic-patterns.js (ریپو funda-radar-public-lab)
// تشخیص الگوهای کلاسیک (کانال/مثلث/گوه) روی ۱h + دو نوع سیگنال:
// bounce (LIMIT رو خط) و breakout (MARKET ادامه حرکت بعد شکست)
//
// تغییرات این نسخه:
// - کندل بسته‌نشده‌ی آخر حذف می‌شه
// - خط‌ها به سقف/کف‌های واقعی می‌چسبن (envelope)، نه میانگین
// - Touch = فتیله به خط بخوره و کلوز داخل الگو بمونه
// - چند کلوز پشت‌هم بیرون خط = یک شکست (episode)
// - direction_bias درست مقایسه می‌شه (قبلاً "up" با "long" مقایسه می‌شد)
// - خلاف جهت الگو جریمه‌ی امتیاز داره
// - باگ ناحیه‌ی confluence برای شورت رفع شد
// - فقط سطح‌های S/R واقعی (touch ≥ 2) confluence حساب می‌شن
// - خط ورود باید ۰ شکست و حداقل ۲ touch داشته باشه
// - اگه قیمت از خط رد شده، ورود MARKET روی قیمت واقعیه
// - NO_PATTERN حالا reason و debug داره (برای تنظیم فیلترها)
//
// تغییرات دسته چهارم (هرکدوم کلید روشن/خاموش جدا تو config.js داره):
// - PATTERN_ZIGZAG: برخورد روی swing واقعی؛ سقف و کف زیگزاگی‌اند (چند برخورد پشت‌هم به یک خط، بدون برگشت به خط مقابل = یک برخورد)؛
//   حداقل یک خط ۳ برخورد و خط دیگه حداقل ۲ برخورد
// - PATTERN_HTF_LEVELS: OB و سطوح S/R از ۱h/۴h/روزانه (نه ۱۵m)، و استاپ فیبو حذف
// - BREAKOUT_RETEST_ENTRY: ورود شکست روی ریتست خط شکسته‌شده (لیمیت)، نه بازار روی کلوز
// - PATTERN_BREAKOUT_TARGETS: تو گوه/مثلث، تارگت در جهت شکست = ارتفاع الگو از نقطه‌ی شکست
//
// تغییر موتور انفجاری: computeATR و buildPattern برای استفاده‌ی موتور سوم export شدن (منطق دست نخورده)

import { MANAGEMENT_FLAGS } from "../config.js";

const SWING_LOOKBACK = 3;
const MAX_SWINGS_USED = 5;
const MIN_SWINGS_PER_SIDE = 2;
const MIN_TOUCHES_ONE_SIDE = 2;          // قبلاً 3 — کم‌ریسک
const MIN_TOUCHES_STRONG = 3;
const MIN_TOUCHES_ENTRY_LINE = 2;
const MIN_TOUCHES_OTHER_LINE = 2;
const PATTERN_TARGET_CAP_PCT = 0.08;
const LEVEL_DEDUP_PCT = 0.003;
const MAX_BREAKS_PER_LINE = 1;
const MIN_PATTERN_WIDTH_CANDLES = 20;
const MAX_PATTERN_AGE_CANDLES = 60;      // قبلاً 45 — کم‌ریسک
const CONVERGENCE_WIDTH_RATIO = 0.85;
const FLAT_SLOPE_PCT = 0.0004;

const TOUCH_ZONE_ATR_MULT = 0.3;
const BREAK_BUFFER_ATR_MULT = 0.25;
const NEAR_LINE_ATR_MULT = 0.75;
const BREAKOUT_CONFIRM_LOOKBACK = 3;
const BREAKOUT_MAX_CHASE_ATR = 1.0;

// استاپ
const SL_MIN_ATR_MULT = 0.9;
const SL_MAX_ATR_MULT = 2.8;
const SL_ATR_BASE_MULT = 1.2;
const SL_STRUCTURE_MIN_DIST_ATR = 0.5;

// Apex
const APEX_WARN_RATIO = 0.7;
const APEX_DANGER_RATIO = 0.85;

// امتیاز
const MIN_SR_TOUCHES = 2;
const BIAS_ALIGNED_BONUS = 8;
const COUNTER_BIAS_PENALTY = 20;
const CHANNEL_COUNTER_PENALTY = 12;

const MIN_RR = 1.4;
const FEE_PCT = 0.001;
const BOUNCE_EXPIRY_HOURS = 8;

function finiteNumber(n) {
  return Number.isFinite(n) ? n : null;
}

export function computeATR(candles, period = 14) {
  if (!candles || candles.length <= period) return null;
  const trs = candles.slice(1).map((c, i) => {
    const p = candles[i];
    return Math.max(c.h - c.l, Math.abs(c.h - p.c), Math.abs(c.l - p.c));
  });
  const recent = trs.slice(-period);
  return recent.length ? recent.reduce((a, b) => a + b, 0) / recent.length : null;
}

function findSwings(candles, lookback = SWING_LOOKBACK) {
  const highs = [];
  const lows = [];
  for (let i = lookback; i < candles.length - lookback; i++) {
    const c = candles[i];
    let isHigh = true, isLow = true;
    for (let j = i - lookback; j <= i + lookback; j++) {
      if (j === i) continue;
      if (candles[j].h >= c.h) isHigh = false;
      if (candles[j].l <= c.l) isLow = false;
    }
    if (isHigh) highs.push({ index: i, price: c.h });
    if (isLow) lows.push({ index: i, price: c.l });
  }
  return { highs, lows };
}

function buildZigzag(highs, lows) {
  const merged = [
    ...highs.map(h => ({ ...h, type: "high" })),
    ...lows.map(l => ({ ...l, type: "low" }))
  ].sort((a, b) => a.index - b.index);

  const zz = [];
  for (const p of merged) {
    const last = zz[zz.length - 1];
    if (last && last.type === p.type) {
      if ((p.type === "high" && p.price > last.price) || (p.type === "low" && p.price < last.price)) {
        zz[zz.length - 1] = p;
      }
    } else {
      zz.push(p);
    }
  }
  return zz;
}

function countAlternatingTouches(zigzag, upperFn, lowerFn, firstIndex, atrValue) {
  const touchZone = atrValue * TOUCH_ZONE_ATR_MULT;
  let upper = 0, lower = 0;
  let lastSide = null;
  for (const p of zigzag) {
    if (p.index < firstIndex) continue;
    let side = null;
    if (p.type === "high" && Math.abs(p.price - upperFn(p.index)) <= touchZone) side = "upper";
    if (p.type === "low" && Math.abs(p.price - lowerFn(p.index)) <= touchZone) side = "lower";
    if (!side || side === lastSide) continue;
    if (side === "upper") upper++; else lower++;
    lastSide = side;
  }
  return { upper, lower };
}

function fitLine(points) {
  if (points.length < 2) return null;
  const n = points.length;
  const sumX = points.reduce((s, p) => s + p.index, 0);
  const sumY = points.reduce((s, p) => s + p.price, 0);
  const sumXY = points.reduce((s, p) => s + p.index * p.price, 0);
  const sumXX = points.reduce((s, p) => s + p.index * p.index, 0);
  const denom = n * sumXX - sumX * sumX;
  if (denom === 0) return null;
  const slope = (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;
  return { slope, intercept, valueAt: x => slope * x + intercept };
}

function fitEnvelope(points, kind) {
  const base = fitLine(points);
  if (!base) return null;
  const slope = base.slope;
  const offsets = points.map(p => p.price - slope * p.index);
  offsets.sort((a, b) => kind === "upper" ? b - a : a - b);
  const top = offsets.slice(0, 2);
  const intercept = top.reduce((a, b) => a + b, 0) / top.length;
  return { slope, intercept, valueAt: x => slope * x + intercept };
}

function analyzeLine(lineFn, candles, firstIndex, lastIndex, atrValue, side) {
  const touchZone = atrValue * TOUCH_ZONE_ATR_MULT;
  const breakBuffer = atrValue * BREAK_BUFFER_ATR_MULT;
  let touches = 0;
  let lastTouchIndex = -10;
  const breakIndices = [];
  let inBreak = false;
  let lastBreakCandle = -1;

  for (let i = firstIndex + 1; i <= lastIndex; i++) {
    const c = candles[i];
    const lineVal = lineFn(i);

    const isBroken = side === "upper"
      ? c.c > lineVal + breakBuffer
      : c.c < lineVal - breakBuffer;

    if (isBroken) {
      if (!inBreak) {
        breakIndices.push(i);
        inBreak = true;
      }
      lastBreakCandle = i;
      continue;
    }
    inBreak = false;

    const extreme = side === "upper" ? c.h : c.l;
    const insideClose = side === "upper" ? c.c < lineVal : c.c > lineVal;
    if (insideClose && Math.abs(extreme - lineVal) <= touchZone && i - lastTouchIndex >= 3) {
      touches++;
      lastTouchIndex = i;
    }
  }

  return {
    touches,
    breaks: breakIndices.length,
    breakIndices,
    lastTouchIndex,
    currentlyBroken: lastBreakCandle === lastIndex
  };
}

function classifyPattern(upper, lower, firstIndex, lastIndex, avgPrice) {
  const startWidth = upper.valueAt(firstIndex) - lower.valueAt(firstIndex);
  const endWidth = upper.valueAt(lastIndex) - lower.valueAt(lastIndex);
  if (startWidth <= 0 || endWidth <= 0) return null;

  const widthRatio = endWidth / startWidth;
  const upperSlopePct = upper.slope / avgPrice;
  const lowerSlopePct = lower.slope / avgPrice;
  const upperFlat = Math.abs(upperSlopePct) < FLAT_SLOPE_PCT;
  const lowerFlat = Math.abs(lowerSlopePct) < FLAT_SLOPE_PCT;
  const upperRising = upperSlopePct > FLAT_SLOPE_PCT;
  const upperFalling = upperSlopePct < -FLAT_SLOPE_PCT;
  const lowerRising = lowerSlopePct > FLAT_SLOPE_PCT;
  const lowerFalling = lowerSlopePct < -FLAT_SLOPE_PCT;

  if (widthRatio >= CONVERGENCE_WIDTH_RATIO) {
    if (upperFlat && lowerFlat) return null;
    const dirBias = (upperSlopePct + lowerSlopePct) > 0 ? "up" : "down";
    return { type: "channel", direction_bias: dirBias, isConverging: false };
  }

  if (upperFlat && lowerRising) return { type: "ascending_triangle", direction_bias: "up", isConverging: true };
  if (lowerFlat && upperFalling) return { type: "descending_triangle", direction_bias: "down", isConverging: true };
  if (upperFalling && lowerRising) return { type: "symmetric_triangle", direction_bias: "neutral", isConverging: true };
  if (upperRising && lowerRising) return { type: "rising_wedge", direction_bias: "down", isConverging: true };
  if (upperFalling && lowerFalling) return { type: "falling_wedge", direction_bias: "up", isConverging: true };

  return null;
}

function describeShape(upper, lower, firstIndex, lastIndex, avgPrice) {
  const startWidth = upper.valueAt(firstIndex) - lower.valueAt(firstIndex);
  const endWidth = upper.valueAt(lastIndex) - lower.valueAt(lastIndex);
  return {
    start_width: finiteNumber(startWidth),
    end_width: finiteNumber(endWidth),
    width_ratio: startWidth > 0 ? finiteNumber(endWidth / startWidth, 3) : null,
    upper_slope_pct: finiteNumber(upper.slope / avgPrice, 6),
    lower_slope_pct: finiteNumber(lower.slope / avgPrice, 6)
  };
}

function computeApexRatio(upper, lower, firstIndex, lastIndex) {
  const slopeDiff = upper.slope - lower.slope;
  if (Math.abs(slopeDiff) < 1e-9) return 0;
  const apexIndex = (lower.intercept - upper.intercept) / slopeDiff;
  if (apexIndex <= lastIndex) return 1;
  const total = apexIndex - firstIndex;
  if (total <= 0) return 1;
  return (lastIndex - firstIndex) / total;
}

function isBiasAligned(bias, direction) {
  return (bias === "up" && direction === "long") || (bias === "down" && direction === "short");
}

function biasAdjustment(pattern, direction) {
  const bias = pattern.direction_bias;
  if (bias === "neutral") return 0;
  if (isBiasAligned(bias, direction)) return BIAS_ALIGNED_BONUS;
  return pattern.type === "channel" ? -CHANNEL_COUNTER_PENALTY : -COUNTER_BIAS_PENALTY;
}

function reject(reason, debug = null) {
  return { pattern: null, reason, debug };
}

export function buildPattern(candles, atrValue, options = {}) {
  const maxPatternAge = Number.isFinite(Number(options.maxPatternAgeCandles)) ? Number(options.maxPatternAgeCandles) : MAX_PATTERN_AGE_CANDLES;
  const maxBreaksPerLine = Number.isFinite(Number(options.maxBreaksPerLine)) ? Number(options.maxBreaksPerLine) : MAX_BREAKS_PER_LINE;
  const minTouchesOneSide = Number.isFinite(Number(options.minTouchesOneSide)) ? Number(options.minTouchesOneSide) : MIN_TOUCHES_ONE_SIDE;
  const minTouchesOtherLine = Number.isFinite(Number(options.minTouchesOtherLine)) ? Number(options.minTouchesOtherLine) : MIN_TOUCHES_OTHER_LINE;
  if (!candles || candles.length < MIN_PATTERN_WIDTH_CANDLES) return reject("few_candles");
  const rawSwings = findSwings(candles);
  const zigzag = MANAGEMENT_FLAGS.PATTERN_ZIGZAG ? buildZigzag(rawSwings.highs, rawSwings.lows) : null;
  const highs = zigzag ? zigzag.filter(p => p.type === "high") : rawSwings.highs;
  const lows = zigzag ? zigzag.filter(p => p.type === "low") : rawSwings.lows;
  if (highs.length < MIN_SWINGS_PER_SIDE || lows.length < MIN_SWINGS_PER_SIDE) {
    return reject("few_swings", { highs: highs.length, lows: lows.length });
  }

  const recentHighs = highs.slice(-MAX_SWINGS_USED);
  const recentLows = lows.slice(-MAX_SWINGS_USED);

  const lastSwingIndex = Math.max(
    recentHighs[recentHighs.length - 1].index,
    recentLows[recentLows.length - 1].index
  );
  const lastCandleIndex = candles.length - 1;
  if (lastCandleIndex - lastSwingIndex > maxPatternAge) {
    return reject("pattern_old", { age_candles: lastCandleIndex - lastSwingIndex });
  }

  const upper = fitEnvelope(recentHighs, "upper");
  const lower = fitEnvelope(recentLows, "lower");
  if (!upper || !lower) return reject("fit_failed");

  const firstIndex = Math.min(recentHighs[0].index, recentLows[0].index);
  const patternWidth = lastCandleIndex - firstIndex;
  if (patternWidth < MIN_PATTERN_WIDTH_CANDLES) {
    return reject("too_narrow", { width_candles: patternWidth });
  }

  const avgPrice = candles.reduce((s, c) => s + c.c, 0) / candles.length;
  const classification = classifyPattern(upper, lower, firstIndex, lastCandleIndex, avgPrice);
  if (!classification) {
    return reject("no_shape", describeShape(upper, lower, firstIndex, lastCandleIndex, avgPrice));
  }

  const upperStats = analyzeLine(upper.valueAt, candles, firstIndex, lastCandleIndex, atrValue, "upper");
  const lowerStats = analyzeLine(lower.valueAt, candles, firstIndex, lastCandleIndex, atrValue, "lower");

  if (zigzag) {
    const alt = countAlternatingTouches(zigzag, upper.valueAt, lower.valueAt, firstIndex, atrValue);
    upperStats.touches = alt.upper;
    lowerStats.touches = alt.lower;
  }

  const lineDebug = {
    pattern_type: classification.type,
    upper_touches: upperStats.touches,
    upper_breaks: upperStats.breaks,
    lower_touches: lowerStats.touches,
    lower_breaks: lowerStats.breaks
  };

  if (upperStats.breaks > maxBreaksPerLine || lowerStats.breaks > maxBreaksPerLine) return reject("too_many_breaks", lineDebug);

  const upperClean = upperStats.touches >= minTouchesOneSide && upperStats.breaks === 0;
  const lowerClean = lowerStats.touches >= minTouchesOneSide && lowerStats.breaks === 0;
  if (!upperClean && !lowerClean) return reject("no_clean_line", lineDebug);

  if (zigzag && (upperStats.touches < minTouchesOtherLine || lowerStats.touches < minTouchesOtherLine)) {
    return reject("weak_opposite_line", lineDebug);
  }

  const upperAcceptable = upperClean || upperStats.breaks <= maxBreaksPerLine;
  const lowerAcceptable = lowerClean || lowerStats.breaks <= maxBreaksPerLine;
  if (!upperAcceptable || !lowerAcceptable) return reject("other_line_broken", lineDebug);

  const apexRatio = classification.isConverging
    ? computeApexRatio(upper, lower, firstIndex, lastCandleIndex)
    : 0;

  const bothLinesClean =
    upperStats.touches >= MIN_TOUCHES_STRONG && upperStats.breaks === 0 &&
    lowerStats.touches >= MIN_TOUCHES_STRONG && lowerStats.breaks === 0;

  return {
    pattern: {
      ...classification,
      upper,
      lower,
      firstIndex,
      lastCandleIndex,
      upperValueNow: upper.valueAt(lastCandleIndex),
      lowerValueNow: lower.valueAt(lastCandleIndex),
      upperValueAt: x => upper.valueAt(x),
      lowerValueAt: x => lower.valueAt(x),
      upperStats,
      lowerStats,
      apexRatio,
      bothLinesClean
    },
    reason: null,
    debug: null
  };
}

