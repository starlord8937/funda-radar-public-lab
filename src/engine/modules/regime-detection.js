// src/engine/modules/regime-detection.js (ریپو funda-radar-public-lab)

function ema(values, period) {
  if (values.length < period) return new Array(values.length).fill(null);
  const k = 2 / (period + 1);
  let emaPrev = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  const result = new Array(values.length).fill(null);
  result[period - 1] = emaPrev;
  for (let i = period; i < values.length; i++) {
    emaPrev = values[i] * k + emaPrev * (1 - k);
    result[i] = emaPrev;
  }
  return result;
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
  return recent.reduce((a, b) => a + b, 0) / recent.length;
}

function clamp(value, min = -1, max = 1) {
  return Math.max(min, Math.min(max, value));
}

// Same swing detection and structure classification as technical/src/engine/modules/trend.js.
function findSwings(candles, lookback = 2) {
  const swings = [];
  for (let i = lookback; i < candles.length - lookback; i++) {
    const c = candles[i];
    let isHigh = true;
    let isLow = true;
    for (let j = i - lookback; j <= i + lookback; j++) {
      if (j === i) continue;
      if (candles[j].h >= c.h) isHigh = false;
      if (candles[j].l <= c.l) isLow = false;
    }
    if (isHigh) swings.push({ type: "high", index: i, price: c.h });
    if (isLow) swings.push({ type: "low", index: i, price: c.l });
  }
  return swings;
}

function classifyStructure(swings) {
  const highs = swings.filter(s => s.type === "high").slice(-2);
  const lows = swings.filter(s => s.type === "low").slice(-2);

  if (highs.length < 2 || lows.length < 2) return "unknown";

  const higherHigh = highs[1].price > highs[0].price;
  const higherLow = lows[1].price > lows[0].price;
  const lowerHigh = highs[1].price < highs[0].price;
  const lowerLow = lows[1].price < lows[0].price;

  if (higherHigh && higherLow) return "HH_HL";
  if (lowerHigh && lowerLow) return "LH_LL";
  return "mixed";
}

function unknownResult(candles, structure = "unknown") {
  return {
    module: "regime-detection",
    fields: {
      regime: "unknown",
      market_score: null,
      regime_ema_diff_pct: null,
      regime_structure: structure,
      regime_price_pos: "unknown",
      volatility_level: "unknown"
    },
    confidence_contribution: 0,
    data_quality: "low"
  };
}

function analyze({ candles, context }) {
  if (!Array.isArray(candles) || candles.length < 50) {
    return unknownResult(candles);
  }

  const closes = candles.map(c => Number(c?.c));
  if (!closes.every(Number.isFinite)) return unknownResult(candles);

  const ema20Series = ema(closes, 20);
  const ema50Series = ema(closes, 50);
  const computedEma20 = ema20Series[ema20Series.length - 1];
  const computedEma50 = ema50Series[ema50Series.length - 1];

  const contextEma20 = Number(context?.fields?.ema20);
  const contextEma50 = Number(context?.fields?.ema50);
  const lastEma20 = context?.fields?.ema20 != null && Number.isFinite(contextEma20) && contextEma20 > 0
    ? contextEma20
    : computedEma20;
  const lastEma50 = context?.fields?.ema50 != null && Number.isFinite(contextEma50) && contextEma50 > 0
    ? contextEma50
    : computedEma50;

  const lastClose = closes[closes.length - 1];
  const avgPrice = closes.reduce((sum, value) => sum + value, 0) / closes.length;
  const refPrice = lastClose > 0 ? lastClose : avgPrice;
  if (!(refPrice > 0) || !Number.isFinite(lastEma20) || !Number.isFinite(lastEma50)) {
    return unknownResult(candles);
  }

  const contextStructure = context?.fields?.market_structure;
  const structure = ["HH_HL", "LH_LL", "mixed"].includes(contextStructure)
    ? contextStructure
    : classifyStructure(findSwings(candles));

  const emaDiff = (lastEma20 - lastEma50) / refPrice;
  const e = clamp(emaDiff / 0.02);
  const s = structure === "HH_HL" ? 1 : structure === "LH_LL" ? -1 : 0;

  let p;
  let regime_price_pos;
  if (lastClose > lastEma20 && lastClose > lastEma50) {
    p = 1;
    regime_price_pos = "above_both";
  } else if (lastClose < lastEma20 && lastClose < lastEma50) {
    p = -1;
    regime_price_pos = "below_both";
  } else if (lastClose > lastEma50) {
    p = 0.3;
    regime_price_pos = "between_above_ema50";
  } else {
    p = -0.3;
    regime_price_pos = "between_or_below_ema50";
  }

  const market_score = Math.round(100 * (0.3 * e + 0.5 * s + 0.2 * p));
  let regime = "range";
  if (market_score >= 60) regime = "strong_bull";
  else if (market_score >= 20) regime = "weak_bull";
  else if (market_score > -20) regime = "range";
  else if (market_score > -60) regime = "weak_bear";
  else regime = "strong_bear";

  const atrValue = atr(candles, 14);
  const atrPct = atrValue !== null ? atrValue / refPrice : null;
  let volatility_level = "unknown";
  if (atrPct !== null) {
    if (atrPct > 0.02) volatility_level = "high";
    else if (atrPct < 0.007) volatility_level = "low";
    else volatility_level = "medium";
  }

  return {
    module: "regime-detection",
    fields: {
      regime,
      market_score,
      regime_ema_diff_pct: emaDiff * 100,
      regime_structure: structure,
      regime_price_pos,
      volatility_level
    },
    confidence_contribution: 0.5,
    data_quality: candles.length >= 100 ? "high" : "medium"
  };
}

module.exports = { analyze };
