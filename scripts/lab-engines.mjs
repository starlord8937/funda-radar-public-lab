// scripts/lab-engines.mjs (ریپو funda-radar-public-lab)
import { BREAKOUT_BT } from "../src/backtest/bt-ext-breakout.js";
import { PATTERN_CONFLUENCE_BT } from "../src/backtest/bt-pattern-confluence.js";

export const ENGINES = { ...BREAKOUT_BT, pattern_confluence: PATTERN_CONFLUENCE_BT };
