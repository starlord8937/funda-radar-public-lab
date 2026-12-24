// src/engine/modules/market-structure.js (ریپو funda-radar-public-lab)

function findSwings(candles, lookback = 2) {
  const swings = [];
  for (let i = lookback; i < candles.length - lookback; i++) {
    const c = candles[i];
    let isHigh = true, isLow = true;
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

const STRUCTURE_TOLERANCE = 0.0015;

function analyze({ candles }) {
  if (!candles || candles.length < 40) {
    return {
      module: "market-structure",
      fields: { bos: null, choch: false, mss: false, equal_highs: false, equal_lows: false, liquidity_sweep: null, liquidity_sweep_price: null },
      confidence_contribution: 0,
      data_quality: "low"
    };
  }

  const swings = findSwings(candles, 2);
  const highs = swings.filter(s => s.type === "high");
  const lows = swings.filter(s => s.type === "low");

  if (highs.length < 3 || lows.length < 3) {
    return {
      module: "market-structure",
      fields: { bos: null, choch: false, mss: false, equal_highs: false, equal_lows: false, liquidity_sweep: null, liquidity_sweep_price: null },
      confidence_contribution: 0.1,
      data_quality: "low"
    };
  }

  const lastHighs = highs.slice(-3);
  const lastLows = lows.slice(-3);
  const avgPrice = candles.reduce((s, c) => s + c.c, 0) / candles.length;

  const priorTrendUp = lastHighs[2].price > lastHighs[1].price && lastLows[2].price > lastLows[1].price;
  const priorTrendDown = lastHighs[2].price < lastHighs[1].price && lastLows[2].price < lastLows[1].price;

  const lastCandle = candles[candles.length - 1];
  const lastClose = lastCandle.c;
  const lastSwingHigh = lastHighs[lastHighs.length - 1].price;
  const lastSwingLow = lastLows[lastLows.length - 1].price;

  let bos = null;
  if (priorTrendUp && lastClose > lastSwingHigh) bos = "bullish";
  if (priorTrendDown && lastClose < lastSwingLow) bos = "bearish";

  let choch = false;
  if (priorTrendUp && lastClose < lastSwingLow) choch = true;
  if (priorTrendDown && lastClose > lastSwingHigh) choch = true;

  let mss = false;
  if (choch) {
    const bodyLow = Math.min(lastCandle.o, lastCandle.c);
    const bodyHigh = Math.max(lastCandle.o, lastCandle.c);
    if (priorTrendUp && bodyLow < lastSwingLow) mss = true;
    if (priorTrendDown && bodyHigh > lastSwingHigh) mss = true;
  }

  const h1 = lastHighs[lastHighs.length - 2].price;
  const h2 = lastHighs[lastHighs.length - 1].price;
  const equal_highs = Math.abs(h1 - h2) / avgPrice <= STRUCTURE_TOLERANCE;

  const l1 = lastLows[lastLows.length - 2].price;
  const l2 = lastLows[lastLows.length - 1].price;
  const equal_lows = Math.abs(l1 - l2) / avgPrice <= STRUCTURE_TOLERANCE;

  let liquidity_sweep = null;
  let liquidity_sweep_price = null; // سر سایه‌ی sweep (های یا لوی کندل) برای محاسبه‌ی استاپ
  if (lastCandle.h > lastSwingHigh && lastCandle.c < lastSwingHigh) {
    liquidity_sweep = "up";
    liquidity_sweep_price = lastCandle.h;
  }
  if (lastCandle.l < lastSwingLow && lastCandle.c > lastSwingLow) {
    liquidity_sweep = "down";
    liquidity_sweep_price = lastCandle.l;
  }

  return {
    module: "market-structure",
    fields: { bos, choch, mss, equal_highs, equal_lows, liquidity_sweep, liquidity_sweep_price },
    confidence_contribution: (bos || choch) ? 0.6 : 0.3,
    data_quality: candles.length >= 100 ? "high" : "medium"
  };
}

module.exports = { analyze };
