// src/engine/index.js (ریپو funda-radar-public-lab)
const activeModules = require("./registry");

const ENGINE_VERSION = "0.1.0";

function runEngine({ candles }) {
  const context = { fields: {} };
  const fragments = [];

  for (const mod of activeModules) {
    const frag = mod.analyze({ candles, context });
    fragments.push(frag);
    Object.assign(context.fields, frag.fields);
  }

  context.fields.current_price =
    candles && candles.length
      ? candles[candles.length - 1].c
      : null;

  return {
    engine_version: ENGINE_VERSION,
    fields: context.fields
  };
}

module.exports = { runEngine, ENGINE_VERSION };
