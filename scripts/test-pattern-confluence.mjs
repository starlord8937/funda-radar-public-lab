// scripts/test-pattern-confluence.mjs (ریپو funda-radar-public-lab)
import { runEngine } from "../src/engine/index.js";
import { evaluatePatternCandidates } from "../src/engines/pattern-confluence.js";
import { PATTERN_CONFLUENCE_BT } from "../src/backtest/bt-pattern-confluence.js";

if (PATTERN_CONFLUENCE_BT.variants.includes("P2")) {
  throw new Error("P2 must remain a historical report-only baseline");
}
if (!PATTERN_CONFLUENCE_BT.tables?.length || typeof PATTERN_CONFLUENCE_BT.start !== "function" ||
    typeof PATTERN_CONFLUENCE_BT.chunk !== "function" || typeof PATTERN_CONFLUENCE_BT.sections !== "function") {
  throw new Error("Pattern Confluence does not satisfy the public lab runner contract");
}

const candles = Array.from({ length: 260 }, (_, i) => {
  const mid = 100 + i * 0.035 + Math.sin(i / 8) * 2 + Math.sin(i / 2.7) * 0.35;
  const o = mid + Math.sin(i * 1.3) * 0.18;
  const c = mid + Math.sin(i * 1.3 + 0.8) * 0.18;
  const spread = 0.35 + Math.abs(Math.sin(i / 3)) * 0.3;
  return { t: i * 3600000, o, h: Math.max(o, c) + spread, l: Math.min(o, c) - spread, c, v: 100 + (i % 11) * 3 };
});
const engine = runEngine({ candles });
if (!engine || !engine.fields || !Number.isFinite(engine.fields.current_price)) {
  throw new Error("Research feature engine returned invalid fields");
}
const rules = Object.fromEntries(PATTERN_CONFLUENCE_BT.variants.map((variant) => [variant, {}]));
const result = evaluatePatternCandidates("BTC", candles, { ...engine.fields, current_price: candles.at(-1).c }, rules);
if (!result || !["OK", "NO_PATTERN"].includes(result.status)) {
  throw new Error(`Unexpected Pattern Confluence result: ${result?.status || "empty"}`);
}
console.log(JSON.stringify({ smoke: "passed", variants: PATTERN_CONFLUENCE_BT.variants.length, pattern_status: result.status }));
