// src/backtest/variants.js (ریپو سیگنال)
// BT_VARIANTS: خالی یا all = همه | m0,LX = فقط همین‌ها | all,-LX = همه به‌جز LX
export function parseEnabled(raw, all) {
  const t = String(raw || "").split(",").map((x) => x.trim()).filter(Boolean);
  const bad = t.map((x) => x.replace(/^-/, "")).filter((x) => x !== "all" && !all.includes(x));
  if (bad.length) throw new Error(`variant ناشناخته: ${bad.join(",")} | مجاز: ${all.join(",")}`);
  const set = new Set(!t.length || t.includes("all") || t.every((x) => x[0] === "-") ? all : []);
  for (const x of t) {
    if (x === "all") continue;
    if (x[0] === "-") set.delete(x.slice(1)); else set.add(x);
  }
  return set;
}
