// src/engine/modules/volume-intelligence.js (ریپو funda-radar-public-lab)

function finiteNumber(v) {
  return v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v);
}

function analyze({ candles }) {
  if (!candles || candles.length < 21) {
    return {
      module: "volume-intelligence",
      fields: {
        obv_trend: "unknown",
        relative_volume: null,
        volume_spike: false
      },
      confidence_contribution: 0,
      data_quality: "low"
    };
  }

  let obv = 0;
  const obvSeries = [0];

  for (let i = 1; i < candles.length; i++) {
    if (candles[i].c > candles[i - 1].c) obv += candles[i].v || 0;
    else if (candles[i].c < candles[i - 1].c) obv -= candles[i].v || 0;
    obvSeries.push(obv);
  }

  const obvRecent = obvSeries.slice(-10);
  const obvTrendUp = obvRecent[obvRecent.length - 1] > obvRecent[0];
  const obvTrendDown = obvRecent[obvRecent.length - 1] < obvRecent[0];
  const obv_trend = obvTrendUp ? "rising" : (obvTrendDown ? "falling" : "flat");

  const lastVolume = candles[candles.length - 1].v || 0;
  const priorVolumes = candles.slice(-21, -1).map(c => c.v || 0);
  const avgVolume = priorVolumes.reduce((a, b) => a + b, 0) / (priorVolumes.length || 1);
  const relative_volume = avgVolume > 0 ? finiteNumber(lastVolume / avgVolume) : null;
  const volume_spike = relative_volume !== null && relative_volume >= 2;

  return {
    module: "volume-intelligence",
    fields: {
      obv_trend,
      relative_volume,
      volume_spike
    },
    confidence_contribution: relative_volume !== null ? 0.5 : 0.1,
    data_quality: candles.length >= 100 ? "high" : "medium"
  };
}

module.exports = { analyze };
