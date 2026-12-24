// src/engine/modules/trendline.js (ریپو funda-radar-public-lab)

function finiteNumber(v) {
  return v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v);
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function findPivots(candles, lookback) {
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
    if (isHigh) highs.push({ x: i, y: c.h });
    if (isLow) lows.push({ x: i, y: c.l });
  }
  return { highs, lows };
}

function linearFit(points) {
  const n = points.length;
  if (n < 2) return null;
  const sumX = points.reduce((s, p) => s + p.x, 0);
  const sumY = points.reduce((s, p) => s + p.y, 0);
  const sumXY = points.reduce((s, p) => s + p.x * p.y, 0);
  const sumXX = points.reduce((s, p) => s + p.x * p.x, 0);
  const denom = n * sumXX - sumX * sumX;
  if (denom === 0) return null;
  const slope = (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;
  return { slope, intercept };
}

function atr(candles, period = 14) {
  if (candles.length <= period) return null;
  const trueRanges = [];
  for (let i = 1; i < candles.length; i++) {
    const highLow = candles[i].h - candles[i].l;
    const highClose = Math.abs(candles[i].h - candles[i - 1].c);
    const lowClose = Math.abs(candles[i].l - candles[i - 1].c);
    trueRanges.push(Math.max(highLow, highClose, lowClose));
  }
  const recent = trueRanges.slice(-period);
  return recent.length ? recent.reduce((a, b) => a + b, 0) / recent.length : null;
}

const PIVOT_LOOKBACK = 5;
const POOL_SIZE = 40;
const TOUCH_TOLERANCE_ATR_MULT = 0.3;
const BREAK_MARGIN_ATR_MULT = 0.25;
const MIN_BREAK_MARGIN_PCT = 0.001;
const MIN_TOUCHES = 2;
const MAX_LINES_PER_DIRECTION = 2;
const MIN_LAST_TOUCH_GAP = 2;
const MAX_DISTANCE_ATR_UNBROKEN = 8;
const BROKEN_LINE_MAX_DISTANCE_ATR = 8;
const TESTING_LINE_MAX_AGE = 60;
const RECENT_BREAKOUT_MAX_AGE = 5;

function getBreakMargin(predicted, atrValue) {
  const atrMargin = atrValue ? atrValue * BREAK_MARGIN_ATR_MULT : 0;
  const pctMargin = Math.abs(predicted) * MIN_BREAK_MARGIN_PCT;
  return Math.max(atrMargin, pctMargin);
}

function isDirectionValid(line, direction) {
  if (direction === "support" && line.slope < 0) return false;
  if (direction === "resistance" && line.slope > 0) return false;
  return true;
}

function countTouches(pivots, line, fromX, tolerance) {
  const touching = [];
  for (const p of pivots) {
    if (p.x < fromX) continue;
    const predicted = line.slope * p.x + line.intercept;
    if (Math.abs(p.y - predicted) <= tolerance) touching.push(p);
  }
  return touching;
}

// چند بار قیمت (بر اساس Close) خط رو رد کرده + ایندکس اولین بار + اینکه الان هنوز اون‌طرف خطه
function countBreakouts(candles, line, direction, fromIndex, toIndex, atrValue) {
  let breakouts = 0;
  let currentlyBroken = false;
  let firstBreakoutIndex = null;
  for (let i = fromIndex; i <= toIndex; i++) {
    const predicted = line.slope * i + line.intercept;
    const margin = getBreakMargin(predicted, atrValue);
    const price = candles[i].c;
    const isBroken = direction === "support"
      ? price < predicted - margin
      : price > predicted + margin;
    if (isBroken && !currentlyBroken) {
      breakouts++;
      if (firstBreakoutIndex === null) firstBreakoutIndex = i;
      currentlyBroken = true;
    } else if (!isBroken) {
      currentlyBroken = false;
    }
  }
  return { breakouts, firstBreakoutIndex, currentlyBroken };
}

function isBrokenLineStillValid(distanceAtr) {
  return distanceAtr <= BROKEN_LINE_MAX_DISTANCE_ATR;
}

function calculateConvergence(line, lastIndex, currentPrice, horizon) {
  const currentLevel = line.slope * lastIndex + line.intercept;
  const futureLevel = line.slope * (lastIndex + horizon) + line.intercept;
  const currentDistance = Math.abs(currentLevel - currentPrice);
  const futureDistance = Math.abs(futureLevel - currentPrice);
  if (currentDistance === 0) {
    return { currentDistance, futureDistance, approachRate: 1, converging: true };
  }
  const approachRate = clamp((currentDistance - futureDistance) / currentDistance, -1, 1);
  return { currentDistance, futureDistance, approachRate, converging: futureDistance < currentDistance };
}

function scoreCandidate(candidate, candles, lastIndex) {
  const maxSpan = Math.max(candles.length - 1, 1);
  const touchScore = clamp(candidate.touches / 5, 0, 1);
  const distanceAtr = candidate.atrValue > 0 ? candidate.distanceNow / candidate.atrValue : 999;
  const distanceScore = 1 / (1 + distanceAtr);
  const convergenceScore = clamp(Math.max(candidate.approachRate || 0, 0), 0, 1);
  const spanScore = clamp(candidate.span / Math.min(maxSpan, 60), 0, 1);
  const age = lastIndex - candidate.lastTouchIndex;
  const recencyScore = Math.exp(-age / 40);
  return (distanceScore * 0.30) + (convergenceScore * 0.25) + (touchScore * 0.25)
    + (spanScore * 0.12) + (recencyScore * 0.08);
}

// ارزیابی یک جفت Pivot: fit، Re-fit روی همه‌ی Touchها، تشخیص Breakout و وضعیت (confirmed / broken_retest / رد)
function evaluatePair(p1, p2, direction, pivots, candles, lastIndex, touchTolerance, atrValue) {
  let line = linearFit([p1, p2]);
  if (!line || !isDirectionValid(line, direction)) return null;

  const fromX = Math.min(p1.x, p2.x);
  let touching = countTouches(pivots, line, fromX, touchTolerance);
  if (touching.length < MIN_TOUCHES) return null;

  for (let pass = 0; pass < 2; pass++) {
    const refit = linearFit(touching);
    if (!refit || !isDirectionValid(refit, direction)) break;
    line = refit;
    touching = countTouches(pivots, line, fromX, touchTolerance);
    if (touching.length < MIN_TOUCHES) return null;
  }

  const startIndex = Math.min(...touching.map(p => p.x));
  const lastTouchIndex = Math.max(...touching.map(p => p.x));

  if (touching.length <= 2 && lastIndex - lastTouchIndex < MIN_LAST_TOUCH_GAP) return null;

  const { breakouts, firstBreakoutIndex, currentlyBroken } =
    countBreakouts(candles, line, direction, lastTouchIndex, lastIndex, atrValue);

  const valueNow = line.slope * lastIndex + line.intercept;
  const currentPrice = candles[lastIndex].c;
  const distanceNow = Math.abs(valueNow - currentPrice);
  const distanceAtr = atrValue > 0 ? distanceNow / atrValue : Infinity;

  const base = {
    line, touches: touching.length, span: lastTouchIndex - startIndex,
    startIndex, lastTouchIndex, breakouts, firstBreakoutIndex,
    distanceNow, atrValue
  };

  // فقط وقتی قیمتِ فعلی واقعاً اون‌طرف خطه broken_retest می‌شه؛ شکست کاذبِ برگشته مثل خط تأییدشده رفتار می‌کنه
  if (breakouts > 0 && currentlyBroken) {
    if (!isBrokenLineStillValid(distanceAtr)) return null;
    return { ...base, active: true, state: "broken_retest", approachRate: 0, converging: false };
  }

  if (atrValue && distanceNow > MAX_DISTANCE_ATR_UNBROKEN * atrValue) return null;

  const conv = calculateConvergence(line, lastIndex, currentPrice, 20);

  return {
    ...base, active: true, state: "confirmed",
    approachRate: conv.approachRate, converging: conv.converging
  };
}

function buildLineResult(c, direction, candles) {
  const lastIndex = candles.length - 1;
  const startPrice = finiteNumber(c.line.slope * c.startIndex + c.line.intercept);
  const endPrice = finiteNumber(c.line.slope * lastIndex + c.line.intercept);
  return {
    type: direction,
    state: c.state,
    style: c.state === "broken_retest" ? "dashed" : "solid",
    startTime: candles[c.startIndex].t,
    startPrice,
    endTime: candles[lastIndex].t,
    endPrice,
    slope: finiteNumber(c.line.slope),
    pivot_count: c.touches,
    value_now: endPrice,
    breakouts: c.breakouts,
    span: c.span,
    distance_now: finiteNumber(c.distanceNow),
    convergence: finiteNumber(c.approachRate)
  };
}

// خط تستی: آخرین Pivot معتبر -> قیمت فعلی (تک‌Anchor، تأییدنشده)
function buildTestingLine(pivots, direction, candles, atrValue) {
  if (!pivots.length) return null;
  const lastIndex = candles.length - 1;
  const currentPrice = candles[lastIndex].c;

  let anchor = null;
  for (let i = pivots.length - 1; i >= 0; i--) {
    if (lastIndex - pivots[i].x <= TESTING_LINE_MAX_AGE) {
      anchor = pivots[i];
      break;
    }
  }
  if (!anchor || anchor.x >= lastIndex) return null;

  const slope = (currentPrice - anchor.y) / (lastIndex - anchor.x);
  const intercept = anchor.y - slope * anchor.x;
  const line = { slope, intercept };

  if (!isDirectionValid(line, direction)) return null;

  const minimumMove = atrValue ? atrValue * 0.25 : Math.abs(currentPrice) * 0.001;
  if (Math.abs(currentPrice - anchor.y) < minimumMove) return null;

  return {
    type: direction,
    state: "testing",
    style: "dashed",
    startTime: candles[anchor.x].t,
    startPrice: finiteNumber(anchor.y),
    endTime: candles[lastIndex].t,
    endPrice: finiteNumber(currentPrice),
    slope: finiteNumber(slope),
    pivot_count: 1,
    confirmed: false
  };
}

function buildCandidates(pivots, direction, candles, atrValue) {
  const lastIndex = candles.length - 1;
  const pool = pivots.slice(-POOL_SIZE);
  if (pool.length < 2) return [];

  const fallbackUnit = candles.reduce((s, c) => s + (c.h - c.l), 0) / candles.length;
  const effectiveAtr = atrValue || fallbackUnit || candles[lastIndex].c * 0.005;
  const touchTolerance = effectiveAtr * TOUCH_TOLERANCE_ATR_MULT;

  const candidates = [];
  for (let i = 0; i < pool.length; i++) {
    for (let j = i + 1; j < pool.length; j++) {
      const result = evaluatePair(
        pool[i], pool[j], direction, pivots, candles, lastIndex, touchTolerance, effectiveAtr
      );
      if (result) {
        result.score = scoreCandidate(result, candles, lastIndex);
        candidates.push(result);
      }
    }
  }
  return candidates;
}

function pickBestLines(candidates, direction, candles) {
  if (!candidates.length) return [];
  const lastIndex = candles.length - 1;
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  const chosen = [];

  for (const cand of sorted) {
    if (chosen.length >= MAX_LINES_PER_DIRECTION) break;
    const isDuplicate = chosen.some(c => {
      const levelA = c.line.slope * lastIndex + c.line.intercept;
      const levelB = cand.line.slope * lastIndex + cand.line.intercept;
      const refLevel = Math.abs(levelB) || 1;
      return (Math.abs(levelA - levelB) / refLevel) * 100 < 0.5;
    });
    if (!isDuplicate) chosen.push(cand);
  }
  return chosen.map(c => buildLineResult(c, direction, candles));
}

function pickBreakoutSignal(candidates, direction, candles, atrValue) {
  const lastIndex = candles.length - 1;
  const recentBreaks = candidates.filter(
    c => c.breakouts === 1 && c.firstBreakoutIndex !== null
      && (lastIndex - c.firstBreakoutIndex) <= RECENT_BREAKOUT_MAX_AGE
  );
  if (!recentBreaks.length) return null;

  const best = recentBreaks.sort((a, b) => b.score - a.score)[0];
  const predicted = best.line.slope * lastIndex + best.line.intercept;
  const margin = getBreakMargin(predicted, atrValue);
  const currentPrice = candles[lastIndex].c;

  if (direction === "resistance" && currentPrice > predicted + margin) return "bullish_break";
  if (direction === "support" && currentPrice < predicted - margin) return "bearish_break";
  return null;
}

function analyze({ candles }) {
  if (!candles || candles.length < 25) {
    return {
      module: "trendline",
      fields: {
        trendline_support: null, trendline_resistance: null,
        trendline_supports: [], trendline_resistances: [],
        trendline_testing_support: null, trendline_testing_resistance: null,
        trendline_testing_signal: null, trendline_breakout: null
      },
      confidence_contribution: 0,
      data_quality: "low"
    };
  }

  const { highs, lows } = findPivots(candles, PIVOT_LOOKBACK);
  const atrValue = atr(candles, 14);

  const supportCandidates = buildCandidates(lows, "support", candles, atrValue);
  const resistanceCandidates = buildCandidates(highs, "resistance", candles, atrValue);

  const supports = pickBestLines(supportCandidates.filter(c => c.active), "support", candles);
  const resistances = pickBestLines(resistanceCandidates.filter(c => c.active), "resistance", candles);

  const support = supports[0] || null;
  const resistance = resistances[0] || null;

  const testingSupport = buildTestingLine(lows, "support", candles, atrValue);
  const testingResistance = buildTestingLine(highs, "resistance", candles, atrValue);

  let trendlineTestingSignal = null;
  if (testingSupport && !testingResistance) trendlineTestingSignal = "bullish_structure";
  else if (testingResistance && !testingSupport) trendlineTestingSignal = "bearish_structure";

  const bullishBreak = pickBreakoutSignal(resistanceCandidates, "resistance", candles, atrValue);
  const bearishBreak = pickBreakoutSignal(supportCandidates, "support", candles, atrValue);
  const trendline_breakout = bullishBreak || bearishBreak || null;

  const strongLine = (support && support.pivot_count >= 3) || (resistance && resistance.pivot_count >= 3);

  let confidenceContribution = 0;
  if (trendline_breakout) confidenceContribution = 0.7;
  else if (support || resistance) confidenceContribution = strongLine ? 0.6 : 0.35;
  else if (trendlineTestingSignal) confidenceContribution = 0.25;

  return {
    module: "trendline",
    fields: {
      trendline_support: support,
      trendline_resistance: resistance,
      trendline_supports: supports,
      trendline_resistances: resistances,
      trendline_testing_support: testingSupport,
      trendline_testing_resistance: testingResistance,
      trendline_testing_signal: trendlineTestingSignal,
      trendline_breakout
    },
    confidence_contribution: confidenceContribution,
    data_quality: candles.length >= 100 ? "high" : "medium"
  };
}

module.exports = { analyze };
