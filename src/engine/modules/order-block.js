// src/engine/modules/order-block.js (ریپو funda-radar-public-lab)

function analyze({ candles, context }) {
  if (!candles || candles.length < 10) {
    return { module: "order-block", fields: { order_blocks: [] }, confidence_contribution: 0, data_quality: "low" };
  }

  const avgRange = candles.reduce((sum, c) => sum + (c.h - c.l), 0) / candles.length;
  const bos = context?.fields?.bos || null;
  const sweepDirection = context?.fields?.liquidity_sweep || null;
  const regime = context?.fields?.regime || "range";

  const rawBlocks = [];

  for (let i = 1; i < candles.length - 1; i++) {
    const candle = candles[i];
    const next = candles[i + 1];

    const candleRange = candle.h - candle.l;
    if (candleRange < avgRange * 0.5) continue;

    const isBearishCandle = candle.c < candle.o;
    const isBullishCandle = candle.c > candle.o;

    const nextBody = Math.abs(next.c - next.o);
    const nextRange = next.h - next.l;
    const nextIsStrongDisplacement =
      nextRange > 0 && nextBody / nextRange > 0.6 && nextRange > avgRange * 1.3;

    if (isBearishCandle && nextIsStrongDisplacement && next.c > next.o) {
      rawBlocks.push({
        type: "bullish", index: i, top: candle.h, bottom: candle.l, time: candle.t,
        hasFVG: next.l > candle.h, tested: false, mitigated: false
      });
    }

    if (isBullishCandle && nextIsStrongDisplacement && next.c < next.o) {
      rawBlocks.push({
        type: "bearish", index: i, top: candle.h, bottom: candle.l, time: candle.t,
        hasFVG: next.h < candle.l, tested: false, mitigated: false
      });
    }
  }

  for (const ob of rawBlocks) {
    for (let j = ob.index + 2; j < candles.length; j++) {
      const c = candles[j];
      if (ob.type === "bullish") {
        if (c.l <= ob.top && c.l >= ob.bottom) ob.tested = true;
        if (c.c < ob.bottom) { ob.mitigated = true; break; }
      } else {
        if (c.h >= ob.bottom && c.h <= ob.top) ob.tested = true;
        if (c.c > ob.top) { ob.mitigated = true; break; }
      }
    }
  }

  const validBlocks = rawBlocks
    .filter(ob => !ob.mitigated)
    .map(ob => {
      let confidence = 40;
      if (ob.hasFVG) confidence += 20;
      if (!ob.tested) confidence += 15;
      if (sweepDirection === (ob.type === "bullish" ? "down" : "up")) confidence += 15;
      if (
        (ob.type === "bullish" && (regime === "strong_bull" || regime === "weak_bull")) ||
        (ob.type === "bearish" && (regime === "strong_bear" || regime === "weak_bear"))
      ) confidence += 10;
      if (bos) confidence += 5;

      return {
        type: ob.type, top: ob.top, bottom: ob.bottom, time: ob.time,
        tested: ob.tested, has_fvg: ob.hasFVG, confidence: Math.min(100, confidence)
      };
    })
    .filter(ob => ob.confidence >= 55)
    .sort((a, b) => b.time - a.time)
    .slice(0, 5);

  return {
    module: "order-block",
    fields: { order_blocks: validBlocks },
    confidence_contribution: validBlocks.length > 0 ? 0.5 : 0.2,
    data_quality: candles.length >= 100 ? "high" : "medium"
  };
}

module.exports = { analyze };
