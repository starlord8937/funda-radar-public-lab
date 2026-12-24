// src/engine/modules/support-resistance.js (ریپو funda-radar-public-lab)

function finiteNumber(v) {
  return v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v);
}

// سوینگ واقعی: بالاترین سقف و پایین‌ترین کف کل بازه
function findLastSwing(candles) {
  if (!candles || candles.length < 10) return null;
  let swingLow = Infinity, swingHigh = -Infinity;
  let lowIdx = 0, highIdx = 0;
  for (let i = 0; i < candles.length; i++) {
    if (candles[i].l < swingLow) { swingLow = candles[i].l; lowIdx = i; }
    if (candles[i].h > swingHigh) { swingHigh = candles[i].h; highIdx = i; }
  }
  if (swingLow === Infinity || swingHigh === -Infinity) return null;
  return { low: swingLow, high: swingHigh, lowIdx, highIdx };
}

// نوع هر سطح فیبو فقط از موقعیتش نسبت به قیمت فعلی: زیر قیمت = حمایت، بالا = مقاومت
function getFibonacciLevels(swing, currentPrice) {
  if (!swing) return [];
  const range = swing.high - swing.low;
  if (range <= 0) return [];
  const isUptrend = swing.highIdx > swing.lowIdx;
  const levels = [0.236, 0.382, 0.5, 0.618, 0.786];
  const result = [];
  for (const lv of levels) {
    const price = isUptrend ? swing.high - range * lv : swing.low + range * lv;
    if (price > 0 && price < swing.high * 1.01 && price > swing.low * 0.99) {
      const distPct = Math.abs(price - currentPrice) / currentPrice;
      result.push({
        level: finiteNumber(price),
        fibLevel: lv,
        type: price < currentPrice ? 'support' : 'resistance',
        distance: distPct,
        score: 100 + (lv === 0.382 || lv === 0.618 ? 40 : 0) + (lv === 0.5 ? 20 : 0) + Math.max(0, (1 - distPct) * 80)
      });
    }
  }
  return result.sort((a, b) => b.score - a.score);
}

function findPivots(candles, lookback = 3) {
  const pivotHighs = [], pivotLows = [];
  for (let i = lookback; i < candles.length - lookback; i++) {
    const c = candles[i];
    let isHigh = true, isLow = true;
    let highStrength = 0, lowStrength = 0;
    for (let j = i - lookback; j <= i + lookback; j++) {
      if (j === i) continue;
      if (candles[j].h >= c.h) isHigh = false;
      else highStrength += c.h - candles[j].h;
      if (candles[j].l <= c.l) isLow = false;
      else lowStrength += candles[j].l - c.l;
    }
    const age = candles.length - 1 - i;
    if (isHigh) pivotHighs.push({ price: c.h, index: i, strength: highStrength, age });
    if (isLow) pivotLows.push({ price: c.l, index: i, strength: lowStrength, age });
  }
  return { pivotHighs, pivotLows };
}

function clusterPivots(pivots, tolerance) {
  if (!pivots.length) return [];
  const sorted = [...pivots].sort((a, b) => a.age - b.age);
  const used = new Array(sorted.length).fill(false);
  const clusters = [];
  for (let i = 0; i < sorted.length; i++) {
    if (used[i]) continue;
    const cluster = [sorted[i]];
    used[i] = true;
    for (let j = i + 1; j < sorted.length; j++) {
      if (used[j]) continue;
      if (cluster.some(p => Math.abs(p.price - sorted[j].price) <= tolerance)) {
        cluster.push(sorted[j]);
        used[j] = true;
      }
    }
    const level = finiteNumber(cluster.reduce((s, p) => s + p.price, 0) / cluster.length);
    const touches = cluster.length;
    const strength = cluster.reduce((s, p) => s + (p.strength || 0), 0);
    const age = Math.min(...cluster.map(p => p.age));
    clusters.push({ level, touches, strength, age });
  }
  return clusters;
}

function atrWinsorized(candles, period = 14, trim = 0.05) {
  if (candles.length <= period + 1) return null;
  const trueRanges = [];
  for (let i = 1; i < candles.length; i++) {
    trueRanges.push(Math.max(
      candles[i].h - candles[i].l,
      Math.abs(candles[i].h - candles[i - 1].c),
      Math.abs(candles[i].l - candles[i - 1].c)
    ));
  }
  const recent = trueRanges.slice(-period);
  if (!recent.length) return null;
  const sorted = [...recent].sort((a, b) => a - b);
  const lowerIdx = Math.floor(sorted.length * trim);
  const upperIdx = Math.floor(sorted.length * (1 - trim));
  const trimmed = sorted.slice(lowerIdx, upperIdx + 1);
  return trimmed.reduce((a, b) => a + b, 0) / trimmed.length;
}

function scoreCluster(c, currentPrice, vol) {
  const distPct = Math.abs(c.level - currentPrice) / currentPrice;
  let score = c.touches * 3.0 + (c.strength / (vol || currentPrice * 0.01)) * 0.4 - c.age * 0.12;
  if (distPct >= 0.015 && distPct <= 0.12) score += 2.5;
  else if (distPct > 0.12 && distPct <= 0.22) score += 0.8;
  else if (distPct < 0.01) score -= 2.5;
  else score -= 1.5;
  return score;
}

function analyze({ candles }) {
  if (!candles || candles.length < 30) {
    return {
      module: "support-resistance",
      fields: { support: null, resistance: null, support_levels: [], resistance_levels: [], at_new_highs: false, at_new_lows: false },
      confidence_contribution: 0,
      data_quality: "low"
    };
  }

  const currentPrice = candles[candles.length - 1].c;
  const { pivotHighs, pivotLows } = findPivots(candles, 3);
  const rawAtr = atrWinsorized(candles, 14, 0.05);
  const fallbackRange = candles.reduce((s, c) => s + (c.h - c.l), 0) / candles.length;
  const volatilityUnit = rawAtr || fallbackRange || currentPrice * 0.01;
  const effectiveVolatility = Math.min(volatilityUnit, currentPrice * 0.30);

  const highestHigh = Math.max(...candles.map(c => c.h));
  const lowestLow = Math.min(...candles.map(c => c.l));
  const at_new_highs = (highestHigh - currentPrice) / currentPrice < 0.015;
  const at_new_lows = (currentPrice - lowestLow) / currentPrice < 0.015;

  const isHighVol = (effectiveVolatility / currentPrice) > 0.035;
  const minTouches = isHighVol ? 1 : 2;
  const clusterTolerance = effectiveVolatility * (isHighVol ? 0.70 : 0.55);
  let minDistance = Math.max(effectiveVolatility * 0.85, currentPrice * 0.015);
  minDistance = Math.min(minDistance, currentPrice * 0.15);
  let maxDistance = Math.max(currentPrice * (isHighVol ? 0.30 : 0.25), currentPrice * 0.05);
  maxDistance = Math.min(maxDistance, currentPrice * 0.35);

  // سطوح تاریخی
  const histSupports = clusterPivots(pivotLows, clusterTolerance)
    .filter(c => c.touches >= minTouches && c.level < currentPrice - minDistance && c.level >= currentPrice - maxDistance)
    .map(c => ({ ...c, score: scoreCluster(c, currentPrice, effectiveVolatility), type: 'historical' }))
    .sort((a, b) => b.score - a.score);

  const histResistances = clusterPivots(pivotHighs, clusterTolerance)
    .filter(c => c.touches >= minTouches && c.level > currentPrice + minDistance && c.level <= currentPrice + maxDistance)
    .map(c => ({ ...c, score: scoreCluster(c, currentPrice, effectiveVolatility), type: 'historical' }))
    .sort((a, b) => b.score - a.score);

  // سطوح فیبوناچی
  const swing = findLastSwing(candles);
  const fibLevels = getFibonacciLevels(swing, currentPrice);
  const fibSupports = fibLevels.filter(f => f.type === 'support').map(f => ({ level: f.level, touches: 0, fibLevel: f.fibLevel, score: f.score, type: 'fib' }));
  const fibResistances = fibLevels.filter(f => f.type === 'resistance').map(f => ({ level: f.level, touches: 0, fibLevel: f.fibLevel, score: f.score, type: 'fib' }));

  // ترکیب و تطابق (فیبو + تاریخی نزدیک به هم = match)
  let finalSupports = [], finalResistances = [];

  for (const fib of fibSupports) {
    const match = histSupports.find(h => Math.abs(h.level - fib.level) / currentPrice < 0.005);
    if (match) {
      finalSupports.push({ level: finiteNumber((fib.level + match.level) / 2), touches: match.touches + 1, fibLevel: fib.fibLevel, score: fib.score + match.score + 100, isMatch: true, type: 'match' });
    } else {
      finalSupports.push({ ...fib, isMatch: false });
    }
  }
  const unmatchedHistSupports = histSupports.filter(h => !finalSupports.some(f => Math.abs(f.level - h.level) / currentPrice < 0.005));
  finalSupports.push(...unmatchedHistSupports.map(h => ({ ...h, isMatch: false })));

  for (const fib of fibResistances) {
    const match = histResistances.find(h => Math.abs(h.level - fib.level) / currentPrice < 0.005);
    if (match) {
      finalResistances.push({ level: finiteNumber((fib.level + match.level) / 2), touches: match.touches + 1, fibLevel: fib.fibLevel, score: fib.score + match.score + 100, isMatch: true, type: 'match' });
    } else {
      finalResistances.push({ ...fib, isMatch: false });
    }
  }
  const unmatchedHistResistances = histResistances.filter(h => !finalResistances.some(f => Math.abs(f.level - h.level) / currentPrice < 0.005));
  finalResistances.push(...unmatchedHistResistances.map(h => ({ ...h, isMatch: false })));

  finalSupports.sort((a, b) => (b.isMatch ? 1 : 0) - (a.isMatch ? 1 : 0) || b.score - a.score);
  finalResistances.sort((a, b) => (b.isMatch ? 1 : 0) - (a.isMatch ? 1 : 0) || b.score - a.score);

  // پامپ/دامپ شدید: دامنه‌ی کل بازه بیشتر از ۵۰٪ قیمت → فقط سطوح تاریخی نزدیک (زیر ۲۰٪) نگه داشته می‌شن
  // (قبلاً شرط روی ATR بود و عملاً هیچ‌وقت فعال نمی‌شد)
  const isExtremeMove = (highestHigh - lowestLow) / currentPrice > 0.5;
  if (isExtremeMove) {
    finalSupports = finalSupports.filter(s => s.type === 'fib' || s.type === 'match' || Math.abs(s.level - currentPrice) / currentPrice < 0.20);
    finalResistances = finalResistances.filter(r => r.type === 'fib' || r.type === 'match' || Math.abs(r.level - currentPrice) / currentPrice < 0.20);
  }

  // حذف سطوح تکراری (فاصله کمتر از ۰.۵٪)
  const uniqueSupports = [];
  for (const s of finalSupports) {
    if (!uniqueSupports.some(u => Math.abs(u.level - s.level) / currentPrice < 0.005)) uniqueSupports.push(s);
  }
  const uniqueResistances = [];
  for (const r of finalResistances) {
    if (!uniqueResistances.some(u => Math.abs(u.level - r.level) / currentPrice < 0.005)) uniqueResistances.push(r);
  }

  // Fallback نهایی
  if (!uniqueSupports.length) {
    const safeLow = Math.min(...candles.slice(-50).map(c => c.l));
    if (safeLow < currentPrice * 0.98 && safeLow > currentPrice * 0.70) {
      uniqueSupports.push({ level: finiteNumber(safeLow), touches: 1, score: 30, type: 'fallback', isMatch: false });
    }
  }
  if (!uniqueResistances.length) {
    const safeHigh = Math.max(...candles.slice(-50).map(c => c.h));
    if (safeHigh > currentPrice * 1.02 && safeHigh < currentPrice * 1.30) {
      uniqueResistances.push({ level: finiteNumber(safeHigh), touches: 1, score: 30, type: 'fallback', isMatch: false });
    }
  }

  const support_levels = uniqueSupports.slice(0, 5);
  const resistance_levels = uniqueResistances.slice(0, 5);
  const support = support_levels.length ? support_levels[0].level : null;
  const resistance = resistance_levels.length ? resistance_levels[0].level : null;

  return {
    module: "support-resistance",
    fields: { support, resistance, support_levels, resistance_levels, at_new_highs, at_new_lows },
    confidence_contribution: (support_levels.length + resistance_levels.length) > 0 ? 0.80 : 0.20,
    data_quality: candles.length >= 100 ? "high" : "medium"
  };
}

module.exports = { analyze };
