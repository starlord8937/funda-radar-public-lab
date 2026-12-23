// src/backtest/bt-data.js (ریپو سیگنال)
export const TF_MS = { "5m": 300000, "15m": 900000, "1h": 3600000, "4h": 14400000, "1d": 86400000 };

const BY_IV = { "5m": "5", "15m": "15", "1h": "60", "4h": "240", "1d": "D" };
const KC_IV = { "5m": "5min", "15m": "15min", "1h": "1hour", "4h": "4hour", "1d": "1day" };
const MX_IV = { "5m": "5m", "15m": "15m", "1h": "60m", "4h": "4h", "1d": "1d" };

const MAX_PAGES = 120; // 1000d of 15m candles needs about 97 pages at 1000 candles/page.
const bad = new Set();
const used = {};
const usedByTf = {};
export const srcUsed = () => ({ ...used });
export const srcUsedByTf = () => Object.fromEntries(
  Object.entries(usedByTf).map(([tf, sources]) => [tf, { ...sources }])
);
function markSource(name, tf) {
  used[name] = (used[name] || 0) + 1;
  if (!usedByTf[tf]) usedByTf[tf] = {};
  usedByTf[tf][name] = (usedByTf[tf][name] || 0) + 1;
}

function clean(out, from, to) {
  out.sort((a, b) => a.t - b.t);
  return out.filter((c, i) => (i === 0 || c.t !== out[i - 1].t) && c.t >= from && c.t <= to && [c.o, c.h, c.l, c.c].every(Number.isFinite));
}
const noSym = (m) => Object.assign(new Error(m), { code: "NOSYM" });

// Bybit: خروجی جدید به قدیم، از انتها به عقب صفحه‌بندی می‌شود
async function bybitRange(symbol, tf, from, to) {
  const out = [];
  let end = Math.floor(to);
  for (let g = 0; g < MAX_PAGES && end > from; g++) {
    const res = await fetch(`https://api.bybit.com/v5/market/kline?category=spot&symbol=${symbol}USDT&interval=${BY_IV[tf]}&start=${Math.floor(from)}&end=${end}&limit=1000`);
    if (!res.ok) throw new Error(`BYBIT ${symbol} ${tf} ${res.status}`);
    const j = await res.json();
    if (j.retCode !== 0) throw noSym(`BYBIT ${symbol} ${j.retMsg}`);
    const list = (j.result && j.result.list) || [];
    if (!list.length) break;
    for (const r of list) out.push({ t: Number(r[0]), o: Number(r[1]), h: Number(r[2]), l: Number(r[3]), c: Number(r[4]), v: Number(r[5]) });
    const oldest = Number(list[list.length - 1][0]);
    if (!(oldest > from)) break;
    end = oldest - 1;
  }
  return clean(out, from, to);
}

// KuCoin: ثانیه، ترتیب ستون‌ها [t, open, close, high, low, vol]، جدید به قدیم
async function kucoinRange(symbol, tf, from, to) {
  const out = [];
  const start = Math.floor(from / 1000);
  let end = Math.floor(to / 1000);
  for (let g = 0; g < MAX_PAGES && end > start; g++) {
    const res = await fetch(`https://api.kucoin.com/api/v1/market/candles?type=${KC_IV[tf]}&symbol=${symbol}-USDT&startAt=${start}&endAt=${end}`);
    if (!res.ok) throw new Error(`KUCOIN ${symbol} ${tf} ${res.status}`);
    const j = await res.json();
    if (j.code !== "200000") throw noSym(`KUCOIN ${symbol} ${j.code}`);
    const list = j.data || [];
    if (!list.length) break;
    for (const r of list) out.push({ t: Number(r[0]) * 1000, o: Number(r[1]), c: Number(r[2]), h: Number(r[3]), l: Number(r[4]), v: Number(r[5]) });
    const oldest = Number(list[list.length - 1][0]);
    if (!(oldest > start)) break;
    end = oldest - 1;
  }
  return clean(out, from, to);
}

// MEXC: آخرین پناه (تاریخچه‌ی ۱۵ و ۵ دقیقه‌اش کوتاه است)
async function mexcRange(symbol, tf, from, to) {
  const step = TF_MS[tf];
  const out = [];
  let start = Math.max(0, Math.floor(from));
  for (let g = 0; g < MAX_PAGES && start < to; g++) {
    const res = await fetch(`https://api.mexc.com/api/v3/klines?symbol=${symbol}USDT&interval=${MX_IV[tf]}&startTime=${start}&endTime=${Math.floor(to)}&limit=1000`);
    if (!res.ok) throw new Error(`MEXC ${symbol} ${tf} ${res.status}`);
    const rows = await res.json();
    if (!Array.isArray(rows) || !rows.length) break;
    for (const r of rows) out.push({ t: Number(r[0]), o: Number(r[1]), h: Number(r[2]), l: Number(r[3]), c: Number(r[4]), v: Number(r[5]) });
    const last = Number(rows[rows.length - 1][0]);
    if (!(last + step > start)) break;
    start = last + step;
  }
  return clean(out, from, to);
}

const PROVIDERS = [["bybit", bybitRange], ["kucoin", kucoinRange], ["mexc", mexcRange]];

// کندل‌های گذشته برای بازه‌ی [fromMs, toMs]؛ خروجی: [{t(ms, زمان باز شدن), o, h, l, c, v}]
export async function fetchRange(symbol, tf, fromMs, toMs) {
  let lastErr = null, best = null, bestName = null;
  const from = Math.max(0, Math.floor(fromMs)), to = Math.floor(toMs);
  const expected = Math.max(1, Math.floor((to - from) / TF_MS[tf]) + 1);
  const minAcceptable = Math.ceil(expected * 0.9);
  for (const [name, fn] of PROVIDERS) {
    if (bad.has(`${name}|${symbol}`)) continue;
    try {
      const out = await fn(symbol, tf, from, to);
      if (!best || out.length > best.length) { best = out; bestName = name; }
      // پاسخ موفق اما ناقص نباید مانع امتحان منبع بعدی شود.
      if (out.length >= minAcceptable) {
        markSource(name, tf);
        return out;
      }
    } catch (e) {
      if (e.code === "NOSYM") bad.add(`${name}|${symbol}`);
      lastErr = e;
    }
  }
  // اگر هیچ منبعی پوشش کافی نداشت، بهترین پاسخ را برمی‌گردانیم؛ مصرف‌کننده باید پوشش را کنترل کند.
  if (best) {
    markSource(bestName, tf);
    return best;
  }
  throw new Error(`NO_SOURCE ${symbol} ${tf}: ${lastErr ? lastErr.message : "?"}`);
}
