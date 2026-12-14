/** هر دو تحویل‌دهنده با resvg-wasm + فونت وزیرمتن — نسخه‌ی مخصوص Cloudflare Workers */
import { Resvg, initWasm } from "@resvg/resvg-wasm";
import vazirFont from "../../assets/fonts/Vazirmatn.ttf";
import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm";
import { buildCandleSvg, type ChartOptions } from "./chartSvg.ts";
import type { Kline } from "./kucoin.ts";

let wasmReady: Promise<void> | null = null;

function ensureWasm(): Promise<void> {
  wasmReady ??= initWasm(resvgWasm as unknown as Parameters<typeof initWasm>[0]);
  return wasmReady;
}

export async function renderCandleChart(candles: Kline[], opts: ChartOptions): Promise<Uint8Array<ArrayBuffer>> {
  await ensureWasm();
  const svg = buildCandleSvg(candles, opts);
  const resvg = new Resvg(svg, {
    fitTo: { mode: "original" },
    font: {
      loadSystemFonts: false,
      defaultFontFamily: "Vazirmatn",
      fontBuffers: [new Uint8Array(vazirFont)],
    },
  });
  return resvg.render().asPng() as Uint8Array<ArrayBuffer>;
}
