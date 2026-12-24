// src/engine/modules/liquidity.js (ریپو funda-radar-public-lab)

function finiteNumber(v) { return v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v); }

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

const CLUSTER_TOLERANCE = 0.0025;
const MAX_DISTANCE_PCT = 0.5;

function analyze({ candles }) {
  if (!candles || candles.length < 40) {
    return { module: "liquidity", fields: { liquidity_pools: [] }, confidence_contribution: 0, data_quality: "low" };
  }

  const swings = findSwings(candles, 2);
  const highs = swings.filter(s => s.type === "high");
  const lows = swings.filter(s => s.type === "low");
  const avgPrice = candles.reduce((s, c) => s + c.c, 0) / candles.length;
  const currentPrice = candles[candles.length - 1].c;

  function clusterSwings(points, poolType) {
    const pools = [];
    const used = new Array(points.length).fill(false);
    for (let i = 0; i < points.length; i++) {
      if (used[i]) continue;
      const cluster = [points[i]];
      used[i] = true;
      for (let j = i + 1; j < points.length; j++) {
        if (used[j]) continue;
        const closeToAny = cluster.some(p => Math.abs(p.price - points[j].price) / avgPrice <= CLUSTER_TOLERANCE);
        if (closeToAny) { cluster.push(points[j]); used[j] = true; }
      }
      if (cluster.length >= 2) {
        const level = poolType === "sell_side"
          ? Math.min(...cluster.map(p => p.price))
          : Math.max(...cluster.map(p => p.price));
        pools.push({
          type: poolType,
          level,
          touches: cluster.length,
          last_index: Math.max(...cluster.map(p => p.index)),
          swept: false
        });
      }
    }
    return pools;
  }

  const allPools = [...clusterSwings(highs, "buy_side"), ...clusterSwings(lows, "sell_side")];

  for (const pool of allPools) {
    for (let j = pool.last_index + 1; j < candles.length; j++) {
      const c = candles[j];
      if (pool.type === "buy_side" && c.h > pool.level && c.c < pool.level) { pool.swept = true; break; }
      if (pool.type === "sell_side" && c.l < pool.level && c.c > pool.level) { pool.swept = true; break; }
    }
  }

  const liquidity_pools = allPools
    .filter(p => p.touches >= 2)
    .filter(p => Math.abs(p.level - currentPrice) / currentPrice <= MAX_DISTANCE_PCT)
    .sort((a, b) => b.touches - a.touches)
    .slice(0, 6)
    .map(p => ({ type: p.type, level: finiteNumber(p.level), touches: p.touches, swept: p.swept }));

  return {
    module: "liquidity",
    fields: { liquidity_pools },
    confidence_contribution: liquidity_pools.length > 0 ? 0.5 : 0.2,
    data_quality: candles.length >= 100 ? "high" : "medium"
  };
}

module.exports = { analyze };
