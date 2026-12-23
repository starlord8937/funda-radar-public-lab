// src/engines/ext-breakout.js (ریپو سیگنال)
// سه موتور شکست ۴ساعته، فقط لانگ + فیلتر روزانه (close روزانه بالای EMA50) | استاپ = 2×ATR20
export const BREAKOUT_ENGINES = {
  ext_keltner: { n: 20, atrN: 14, mult: 2 },
  ext_boll: { n: 20, sd: 2 },
  ext_longch: { n: 120, atrN: 120, mult: 3 }
};
// tp = اهداف بر حسب R | w = سهم خروج در هر هدف | be = بالا آوردن استاپ بعد از هدف | trail = استاپ شناور
export const BREAKOUT_VARIANTS = {
  base: {},
  tp3p: { tp: [1, 2, 3], w: [1 / 3, 1 / 3, 1 / 3], be: true },
  tp3n: { tp: [1, 2, 3], w: [1 / 3, 1 / 3, 1 / 3] },
  tp3h: { tp: [1, 2, 3], w: [0, 0, 1] },
  big: { tp: [2, 5, 10], w: [1 / 3, 1 / 3, 1 / 3] },
  mix: { tp: [2], w: [0.5], be: true },
  trail: { trail: { after: 2, atr: 3 } },
  // _f = ورود فقط روی کندل شکست، وقتی فیلتر روزانه از قبل تأیید است
  base_f: { fresh: true },
  mix_f: { tp: [2], w: [0.5], be: true, fresh: true },
  trail_f: { trail: { after: 2, atr: 3 }, fresh: true }
};
const STOP_N = 2;

function ema(a, p) { const k = 2 / (p + 1); let e = a[0]; return a.map((v, i) => (e = i ? v * k + e * (1 - k) : v)); }
function atr(b, p) {
  let e = 0;
  return b.map((x, i) => {
    const pc = i ? b[i - 1].c : x.o;
    const tr = i ? Math.max(x.h - x.l, Math.abs(x.h - pc), Math.abs(x.l - pc)) : x.h - x.l;
    e = i ? e + (tr - e) / p : tr;
    return i >= p - 1 ? e : null;
  });
}
function bands(id, bars) {
  const c = BREAKOUT_ENGINES[id], cl = bars.map((b) => b.c);
  if (c.sd) {
    const up = [], mid = [];
    for (let i = 0; i < cl.length; i++) {
      if (i < c.n - 1) { up.push(null); mid.push(null); continue; }
      const w = cl.slice(i - c.n + 1, i + 1), m = w.reduce((s, v) => s + v, 0) / c.n;
      const sd = Math.sqrt(w.reduce((s, v) => s + (v - m) ** 2, 0) / (c.n - 1));
      mid.push(m); up.push(m + c.sd * sd);
    }
    return { up, mid };
  }
  const mid = ema(cl, c.n), a = atr(bars, c.atrN);
  return { mid, up: mid.map((m, i) => (a[i] === null ? null : m + c.mult * a[i])) };
}

// on[i] = وضعیت لانگ در بسته‌شدن کندل i (بعد از فیلتر روزانه)
export function prepare(id, bars, daily) {
  const { up, mid } = bands(id, bars), de = ema(daily.map((d) => d.c), 50);
  const on = [], br = []; let pos = false, j = -1;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    while (j + 1 < daily.length && daily[j + 1].t + 86400000 <= b.t + 14400000) j++;
    if (pos && mid[i] !== null && b.c < mid[i]) pos = false;
    let fresh = false;
    if (!pos && up[i] !== null && b.c > up[i]) pos = fresh = true;
    br.push(fresh);
    on.push(pos && j >= 49 && daily[j].c > de[j]);
  }
  return { on, br, atr: atr(bars, 20) };
}
export const isEntry = (p, i, fresh) => i > 0 && p.on[i] && (fresh ? p.br[i] : !p.on[i - 1]) && p.atr[i] > 0;

// ورود = باز شدن کندل بعد از سیگنال؛ استاپ قبل از تارگت چک می‌شود؛ گپ با قیمت بازشدن
export function simulate(variant, i, bars, p, fee = 0.002) {
  const v = BREAKOUT_VARIANTS[variant], k = i + 1;
  if (!bars[k]) return null;
  const entry = bars[k].o, risk = STOP_N * p.atr[i];
  let stop = entry - risk, left = 1, r = 0, hits = 0, high = entry;
  const R = (px) => (px - entry) / risk;
  const done = (j, reason) => {
    const net = r - (fee * entry) / risk;
    return { exitIdx: j, reason, net_r: net, net_pct: (net * risk / entry) * 100, mfe_r: R(high), mfe_pct: (high / entry - 1) * 100, hits };
  };
  for (let j = k; j < bars.length; j++) {
    const b = bars[j];
    if (b.l <= stop) { r += left * R(j > k ? Math.min(stop, b.o) : stop); return done(j, "stop"); }
    high = Math.max(high, b.h);
    while (v.tp && hits < v.tp.length && b.h >= entry + risk * v.tp[hits]) {
      const share = v.w[hits];
      r += share * v.tp[hits]; left -= share; hits++;
      if (v.be) stop = Math.max(stop, hits === 1 ? entry : entry + risk * v.tp[hits - 2]);
    }
    if (left < 1e-9) return done(j, "tp");
    if (v.trail && R(high) >= v.trail.after && p.atr[j]) stop = Math.max(stop, high - v.trail.atr * p.atr[j]);
    if (!p.on[j]) {
      if (!bars[j + 1]) return null;
      r += left * R(bars[j + 1].o); return done(j + 1, "signal");
    }
  }
  return null; // هنوز باز
}
