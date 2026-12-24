// src/engine/modules/fibonacci.js (ریپو funda-radar-public-lab)

function finiteNumber(v) { return v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v); }

// پیدا کردن سوینگ (بالاترین سقف و پایین‌ترین کف واقعی در کل بازه)
// قبلاً findSwings نیاز داشت ۲ کندل بعدی هم سوینگ رو تأیید کنن، که در یه پامپ در حال
// ادامه هیچ‌وقت اتفاق نمی‌افته و سقف واقعی رو نمی‌دید. حالا دقیقاً مثل TradingView مستقیم
// بالاترین سقف و پایین‌ترین کف رو پیدا می‌کنیم.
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

function analyze({ candles }) {
  if (!candles || candles.length < 30) {
    return { module: "fibonacci", fields: { fib_levels: null, fib_extensions: null, fib_direction: null }, confidence_contribution: 0, data_quality: "low" };
  }

  const swing = findLastSwing(candles);
  if (!swing || swing.high === swing.low) {
    return { module: "fibonacci", fields: { fib_levels: null, fib_extensions: null, fib_direction: null }, confidence_contribution: 0.1, data_quality: "low" };
  }

  const isUpMove = swing.highIdx > swing.lowIdx;
  const high = swing.high;
  const low = swing.low;
  const range = high - low;

  const retracementRatios = [0.236, 0.382, 0.5, 0.618, 0.786];
  const fib_levels = {};
  for (const r of retracementRatios) {
    const level = isUpMove ? high - range * r : low + range * r;
    fib_levels[`fib_${String(r).replace("0.", "")}`] = finiteNumber(level);
  }

  // هدف‌های اکستنشن — وقتی روند ادامه پیدا می‌کنه و مقاومت/حمایت تاریخی نداریم
  // (مثلاً وقتی قیمت در سقف یا کف تاریخی خودشه)
  const extensionRatios = [1.272, 1.618, 2.0];
  const fib_extensions = {};
  for (const r of extensionRatios) {
    const key = `ext_${String(r).replace(".", "")}`;
    fib_extensions[key] = isUpMove
      ? finiteNumber(high + range * (r - 1))
      : finiteNumber(low - range * (r - 1));
  }

  return {
    module: "fibonacci",
    fields: {
      fib_levels,
      fib_extensions,
      fib_direction: isUpMove ? "retracement_of_up_move" : "retracement_of_down_move"
    },
    confidence_contribution: 0.4,
    data_quality: candles.length >= 100 ? "high" : "medium"
  };
}

module.exports = { analyze };
