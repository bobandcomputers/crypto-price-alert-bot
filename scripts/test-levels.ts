/** سناریوی چندتایم‌فریم برای mergeLevelSeeds — اجرا: npx tsx scripts/test-levels.ts */
import { mergeLevelSeeds, type SrLevelSeed } from "../src/sr/core.ts";

// یک حمایت که 4h و 1d هر دو دیده‌اند (ادغام) + مقاومتِ 1hِ جدا + حمایتِ شکسته (نقشِ عملی مقاومت)
const seeds: SrLevelSeed[] = [
  { lower: 60000, upper: 60400, center: 60200, role: "support", score: 62, tf: "4h", reactions: 3 },
  { lower: 60100, upper: 61000, center: 60500, role: "support", score: 71, tf: "1d", reactions: 5 },
  { lower: 61100, upper: 61500, center: 61300, role: "resistance", score: 30, tf: "1h", reactions: 2 },
  // حمایتِ شکسته — موتور قبل از دانه‌کردن effectiveRole می‌گذارد؛ پس نقشِ عملی مقاومت می‌رسد
  { lower: 69000, upper: 69500, center: 69200, role: "resistance", score: 55, tf: "4h", reactions: 2 },
  { lower: 71000, upper: 71400, center: 71200, role: "resistance", score: 40, tf: "1h", reactions: 1 },
];

const out = mergeLevelSeeds(seeds);
for (const lv of out) {
  console.log(
    `level ${Math.round(lv.center)} [${Math.round(lv.lower)}-${Math.round(lv.upper)}] role=${lv.role} score=${lv.score} tf=${lv.tf} reactions=${lv.reactions} members=${lv.members}`
  );
}
console.log("count:", out.length);

// انتظارها
const at = (c: number) => out.find((lv) => Math.abs(lv.center - c) < 200);
const merged = at(60360); // مرکزِ وزنیِ عضوها — 1d قوی‌تر است، پس نزدیکِ 60465 ولی در محدوده
const resist = at(61300);
const broken = at(69200); // نقشِ عملی — از effectiveRole می‌آید
console.assert(merged && merged.role === "support" && merged.score === 71 && merged.tf === "1d", "merged support level OK");
console.assert(resist && resist.role === "resistance" && resist.members === 1, "1h resistance stayed separate OK");
console.assert(broken && broken.role === "resistance" && broken.members === 1, "broken-below support votes operational role OK");
console.assert(out.length === 4, "exactly 4 levels");
console.log("assertions done");
