// src/engine/registry.js (ریپو funda-radar-public-lab)
const marketStructure = require("./modules/market-structure");
const regimeDetection = require("./modules/regime-detection");
const trendline = require("./modules/trendline");
const supportResistance = require("./modules/support-resistance");
const liquidity = require("./modules/liquidity");
const orderBlock = require("./modules/order-block");
const volumeIntelligence = require("./modules/volume-intelligence");
const fibonacci = require("./modules/fibonacci");

// ترتیب اجرا مهم است:
// - market-structure و regime-detection باید قبل از order-block باشند
// - fibonacci بهتر است بعد از support-resistance بیاید
module.exports = [
  marketStructure,
  regimeDetection,
  trendline,
  supportResistance,
  liquidity,
  orderBlock,
  volumeIntelligence,
  fibonacci
];
