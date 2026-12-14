/** تست سریعِ منطق دیتکتورها (بدون شبکه/دیتابیس): npx tsx scripts/test-detectors.ts */
import { evalPriceAlert } from "../src/detectors/price.ts";
import { evalMaAlert, evalMaBreakoutVolume } from "../src/detectors/ma.ts";
import { evalConsolidation } from "../src/detectors/consolidation.ts";
import { ma } from "../src/indicators/ma.ts";
import type { AlertRow, AlertParams } from "../src/db.ts";
import type { Kline } from "../src/market/kucoin.ts";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`  ✅ ${name}`); }
  else { failed++; console.error(`  ❌ ${name}`); }
}

function mkAlert(partial: Partial<AlertRow>, params: AlertParams = {}): AlertRow {
  return {
    id: 1, tg_id: 1, chat_id: 1, type: "price", symbol: "BTC",
    direction: "above", target: 1, target2: null, tf: "4h",
    params, group_tag: null, status: "active", created_at: "", fired_at: null,
    ...partial,
  };
}

const H = 3600_000;
function mkKlines(closes: number[], tfH = 4): Kline[] {
  return closes.map((c, i) => ({
    openTime: Date.now() - (closes.length - i) * tfH * H,
    open: c, high: c * 1.001, low: c * 0.999, close: c,
    closeTime: Date.now() - (closes.length - i - 1) * tfH * H - 1,
    volume: 1000,
  }));
}

console.log("— price alerts —");
check("above hit", evalPriceAlert(mkAlert({ direction: "above", target: 100 }), 101) !== null);
check("above not hit", evalPriceAlert(mkAlert({ direction: "above", target: 100 }), 99) === null);
check("below hit", evalPriceAlert(mkAlert({ direction: "below", target: 50 }), 49) !== null);
check("inside hit", evalPriceAlert(mkAlert({ direction: "inside", target: 10, target2: 20 }), 15) !== null);
check("inside miss", evalPriceAlert(mkAlert({ direction: "inside", target: 10, target2: 20 }), 25) === null);
check("outside hit", evalPriceAlert(mkAlert({ direction: "outside", target: 10, target2: 20 }), 25) !== null);

console.log("— MA alert —");
// قیمت زیر EMA50 و بعد بالای آن در کندلِ بسته‌شده
const rising: number[] = [];
for (let i = 0; i < 60; i++) rising.push(100 + Math.sin(i / 6) * 5); // نوسان حول ۱۰۰
const cross: Kline[] = mkKlines([...rising, 95, 103]); // قبلی زیر، آخر بسته‌شده بالا
const series = ma("ema", [...rising, 95, 103], 50);
const lastIdx = cross.length - 2; // آخرین کندل بسته‌شده (آخرِ زنده حذف می‌شود)
const maPrev = series[lastIdx]!;
const maLast = series[cross.length - 1]!;
// کندل بسته‌شده‌ی آخر: close=103؛ کندل قبلش 95
const MaAlert = mkAlert({ type: "ma", direction: "above" }, { maType: "sma", maPeriod: 10, confirm: 1 });
const maHit = evalMaAlert(MaAlert, cross);
{
  // with sma10: ma of last 10 of [rising..., 95] vs [..., 95, 103]
  const closes = [...rising, 95, 103];
  const ma10 = (end: number) => closes.slice(end - 10, end).reduce((a, b) => a + b, 0) / 10;
  const prevClose = closes[lastIdx];
  const lastClose = closes[cross.length - 1];
  const expect = prevClose <= ma10(lastIdx) && lastClose > ma10(cross.length - 1);
  check(`cross behavior (expect ${expect})`, (maHit !== null) === expect);
  console.log(`    prev=${prevClose} maPrev=${maPrev.toFixed(2)} last=${lastClose} maLast=${maLast.toFixed(2)} → hit=${maHit !== null}`);
}
check("no cross when already above twice", evalMaAlert(
  mkAlert({ type: "ma", direction: "above" }, { maType: "sma", maPeriod: 5, confirm: 1 }),
  mkKlines([...Array(20).fill(0).map((_, i) => 200 + i)]), // روند صعودی پایدار — کراس نیست
) === null);

console.log("— consolidation —");
// 12h در 4h تایم‌فریم = 3 کندل بسته‌شده + 4 بافر → حداقل 7 کندل
const flat = mkKlines([
  ...Array(10).fill(0).map(() => 100),
  100.5, 100.2, 99.9, 100.1, 100.0, 100.3, 99.8, // پهنای < 1٪
]);
const consAlert4h12 = mkAlert({ type: "consolidation", tf: "4h" }, { rangePct: 4, minHours: 12 });
const consHit = evalConsolidation(consAlert4h12, flat, 100.2);
check("flat market detects", consHit !== null && consHit.widthPct < 4);
check("volatile market rejects", evalConsolidation(
  mkAlert({ type: "consolidation", tf: "4h" }, { rangePct: 4, minHours: 12 }),
  mkKlines([100, 110, 95, 108, 92, 105, 98]),
  100,
) === null);
check("price outside range rejects (fresh breakout)", evalConsolidation(consAlert4h12, flat, 120) === null);

console.log("— consolidation ATR —");
// عرضِ جعبه به‌جای درصد ثابت، مضربِ ATR (مقیاسِ خودِ نماد)
check("ATR: مضربِ بزرگ جعبهٔ رنج را تأیید می‌کند", evalConsolidation(
  mkAlert({ type: "consolidation", tf: "4h" }, { atrMult: 50, minHours: 12 }),
  flat, 100.2,
) !== null);
check("ATR: مضربِ کوچک رد می‌کند", evalConsolidation(
  mkAlert({ type: "consolidation", tf: "4h" }, { atrMult: 0.1, minHours: 12 }),
  flat, 100.2,
) === null);
// تطبیق با نوسانِ نماد: جعبهٔ ~۱۶٪ برای کوینِ پرنوسان «آرام» است (ATR بزرگ) —
// درصدِ ثابت ۴٪ رد می‌کند ولی ATRِ خودِ نماد می‌پذیرد؛ همین تفاوت، معنای حالتِ ATR است
{
  const volKs = mkKlines([100, 110, 95, 108, 92, 105, 98]);
  const pctRejected = evalConsolidation(mkAlert({ type: "consolidation", tf: "4h" }, { rangePct: 4, minHours: 12 }), volKs, 100) === null;
  const atrAccepted = evalConsolidation(mkAlert({ type: "consolidation", tf: "4h" }, { atrMult: 15, minHours: 12 }), volKs, 100) !== null;
  check("ATR: تطبیق با نوسانِ نماد — جایی که درصدِ ثابت رد می‌کند", pctRejected && atrAccepted);
}

console.log("— MA breakout with volume —");
// کندل‌ها با حجمِ دلخواه: ۳۰ کندلِ رِنج با حجمِ عادی + کندلِ شکست
function mkVolKlines(closes: number[], volumes: number[]): Kline[] {
  return closes.map((c, i) => ({
    openTime: Date.now() - (closes.length - i) * 4 * H,
    open: c, high: c * 1.002, low: c * 0.998, close: c,
    closeTime: Date.now() - (closes.length - i - 1) * 4 * H - 1,
    volume: volumes[i] ?? 1000,
  }));
}
const flatCloses = Array(40).fill(0).map((_, i) => 100 + Math.sin(i / 3) * 0.5);
const baseVols = Array(40).fill(0).map(() => 1000);
const volAlert = mkAlert({ type: "ma", direction: "any" }, { maType: "sma", maPeriod: 10, mode: "cross_volume", volMult: 2, volWindow: 20 });
// کراس به بالا با حجمِ ۵ برابر — کندلِ قبلِ شکست زیرِ SMA10 است
{
  const closes = [...flatCloses, 96, 104];
  const vols = [...baseVols, 1000, 5000];
  const hit = evalMaBreakoutVolume(volAlert, mkVolKlines(closes, vols));
  check("breakout up with 5× volume hits", hit !== null && hit.volRatio >= 1.5);
  if (hit) console.log(`    volRatio=${hit.volRatio} close=${hit.closePrice} ma=${hit.maValue.toFixed(2)}`);
  // همان کراس با حجمِ عادی — رد می‌شود
  const noVol = evalMaBreakoutVolume(volAlert, mkVolKlines(closes, baseVols));
  check("same cross with normal volume rejects", noVol === null);
}
// کراس به پایین با حجم — جهت مهم نیست
{
  const closes = [...flatCloses, 104, 95];
  const vols = [...baseVols, 1000, 4000];
  const hit = evalMaBreakoutVolume(volAlert, mkVolKlines(closes, vols));
  check("breakout down with 4× volume hits (any direction)", hit !== null && hit.volRatio >= 1.5);
}
// بدونِ کراس — فقط حجم بالا
{
  const closes = [...flatCloses, 104, 105]; // هر دو کندل بالای SMA10 — کراس تازه نیست
  const vols = [...baseVols, 1000, 8000];
  const hit = evalMaBreakoutVolume(volAlert, mkVolKlines(closes, vols));
  check("no fresh cross → no hit even with high volume", hit === null);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
