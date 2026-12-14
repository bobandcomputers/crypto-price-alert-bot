/**
 * نمونه‌ی چارت را محلی می‌سازد — برای دیدن شکل رندر بدون دیپلوی:
 *   npm run sample:chart
 * خروجی: sample-chart.png در ریشه‌ی پروژه
 */
import { writeFileSync, readFileSync } from "node:fs";
import { Resvg, initWasm } from "@resvg/resvg-wasm";
import { buildCandleSvg, type ChartZoneOverlay } from "../src/market/chartSvg.ts";
import { ma } from "../src/indicators/ma.ts";
import { swingPivots, clusterPivots, wilderAtr, fillReactions, scoreZone, effectiveRole, mergeLevelSeeds, type SrLevelSeed, SR_PARAMS } from "../src/sr/core.ts";
import { priceEn } from "../src/format.ts";

// بارگذاری wasm و فونت برای محیط Node
const wasmBytes = readFileSync(new URL("../node_modules/@resvg/resvg-wasm/index_bg.wasm", import.meta.url));
const fontBytes = readFileSync(new URL("../assets/fonts/Vazirmatn.ttf", import.meta.url));
await initWasm(new Uint8Array(wasmBytes));

// کندل‌های الکی اما واقع‌گرایانه (۴h)
const now = Date.now();
const candle4h = 4 * 60 * 60 * 1000;
const candles = [];
let price = 62000;
for (let i = 300; i >= 0; i--) {
  const drift = Math.sin(i / 20) * 240 + (Math.random() - 0.5) * 160;
  const open = price;
  const close = open + drift;
  const high = Math.max(open, close) + Math.random() * 120;
  const low = Math.min(open, close) - Math.random() * 120;
  candles.push({
    openTime: now - i * candle4h,
    open,
    high,
    low,
    close,
    closeTime: now - (i - 1) * candle4h - 1,
    volume: 500 + Math.random() * 2500,
  });
  price = close;
}

const series = ma("ema", candles.map((k) => k.close), 50);
const drawn = candles.slice(-100);

// سطوحِ S/R — همان مسیرِ چارتِ /price: ادغامِ نواحیِ هم‌پوشان، رنگِ نقش، برچسبِ «S/R + قیمت»
const closed = candles.slice(0, -1); // ناتمام آخر حذف
const { atr } = wilderAtr(closed, 14);
const pivots = swingPivots(closed, SR_PARAMS);
const zones = clusterPivots(pivots, atr, SR_PARAMS, "BTC", "4h");
for (const z of zones) fillReactions(z, closed, atr, SR_PARAMS);
const seeds: SrLevelSeed[] = zones
  .filter((z) => z.lifecycle !== "invalidated")
  .map((z) => ({
    lower: z.lower,
    upper: z.upper,
    center: z.center,
    role: effectiveRole(z),
    score: scoreZone(z, 0).total,
    tf: "4h",
    reactions: z.reactions.length,
  }));
const levels = mergeLevelSeeds(seeds).sort((a, b) => b.score - a.score).slice(0, 8);
const overlays: ChartZoneOverlay[] = levels.map((lv, i) => ({
  lower: lv.lower,
  upper: lv.upper,
  kind: lv.role === "support" ? ("support" as const) : ("resistance" as const),
  focus: i < 2,
  label: `${lv.role === "support" ? "S" : "R"} ${priceEn(lv.center)}`,
}));

const svg = buildCandleSvg(drawn, {
  symbol: "BTCUSDT",
  interval: "4H",
  maSeries: series.slice(-100),
  maLabel: "EMA(50)",
  zones: overlays,
});

const resvg = new Resvg(svg, {
  font: { loadSystemFonts: false, defaultFontFamily: "Vazirmatn", fontBuffers: [new Uint8Array(fontBytes)] },
});
writeFileSync("sample-chart.png", resvg.render().asPng());
writeFileSync("sample-chart.svg", svg);
console.log(`saved sample-chart.png — zones: ${overlays.length} (${overlays.filter((z) => z.kind === "support").length} support / ${overlays.filter((z) => z.kind === "resistance").length} resistance)`);
