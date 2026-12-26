// scripts/export-candles.mjs (ریپو funda-radar-public-lab)
import { mkdirSync, writeFileSync } from "node:fs";
import { fetchRange, srcUsedByTf, TF_MS } from "../src/backtest/bt-data.js";

const SYMS = ["BTC", "ETH", "BNB", "XRP", "SOL", "TRX", "DOGE", "ADA", "GRAM", "ZEC"];
const TFS = ["1h", "4h", "1d"];
const DAYS = 1100;

mkdirSync("out", { recursive: true });
const index = { at: Date.now(), files: [], failed: [] };
for (const s of SYMS) {
  for (const tf of TFS) {
    try {
      const to = Math.floor(Date.now() / TF_MS[tf]) * TF_MS[tf] - 1;
      const rows = await fetchRange(s, tf, to - DAYS * 86400000, to);
      if (!rows.length) throw new Error("EMPTY");
      const c = rows.map((x) => [x.t, x.o, x.h, x.l, x.c, Math.round(x.v * 100) / 100]);
      writeFileSync(`out/${s}-${tf}.json`, JSON.stringify({ s, tf, c }));
      index.files.push({ s, tf, n: c.length, from: c[0][0], to: c[c.length - 1][0] });
      console.log("OK", s, tf, c.length);
    } catch (e) {
      index.failed.push({ s, tf, error: e.message });
      console.log("FAIL", s, tf, e.message);
    }
  }
}
index.sources = srcUsedByTf();
writeFileSync("out/index.json", JSON.stringify(index));
if (!index.files.length) process.exit(1);
