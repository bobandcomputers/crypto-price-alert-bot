/**
 * فریم‌ورکِ ویزاردِ گام‌به‌گام — موتورِ مشترکِ همه‌ی سازنده‌های تعاملیِ ربات.
 * هر جریان (flow) چند گام دارد؛ هر گام هم دکمه دارد هم تایپِ آزاد.
 * وضعیت در KV (کلیدِ pending:{tgId}) می‌ماند و تنها یک ویزارد در هر لحظه فعال است.
 *
 * این ماژول عمداً وابسته به bot.ts نیست: ارسال با تزریقِ `send` انجام می‌شود و
 * ثبتِ نهاییِ هر جریان (ساختِ هشدار، فرستادنِ چارت و…) با هوک‌هایی که bot.ts
 * در WIZ_HOOKS ثبت می‌کند. فقط تعریفِ گام‌ها و پارسِ ورودی اینجاست.
 */
import type { Context } from "grammy";
import type { Env } from "./types.ts";
import { cacheGet, cachePut, getSettings } from "./db.ts";
import { resolveSymbol } from "./market/kucoin.ts";
import { parseMaTypePeriod } from "./parsers.ts";
import { DEFAULTS, isTf, USER_TIMEFRAMES } from "./defaults.ts";
import { toFa, priceFa } from "./format.ts";
import { fa } from "./texts/fa.ts";
import { buttonRows, QUICK_COINS, type Btn } from "./richbtn.ts";

export type WizCtx = Context & { env: Env };
export type WizSend = (md: string) => Promise<void>;
export interface WizCaller {
  env: Env;
  tgId: number;
}

export interface WizState {
  k: "wiz";
  flow: string;
  step: string;
  /** پاسخ‌های گام‌های قبلی */
  a: Record<string, string>;
}

export interface WizStepDef {
  /** عنوانِ کوتاهِ گام — اگر خارج از order باشد شماره‌اش را صریح بده */
  title: string;
  hint: string;
  /** شمارهٔ نمایشی؛ برای گام‌های فرعی مثل «ورودِ دستیِ دوره» که در order نیستند */
  n?: number;
  /** دکمه‌های گام — مقدارِ هر دکمه هم از همان parse می‌گذرد */
  rows?: (a: Record<string, string>) => Btn[][];
  /** تایپِ آزاد (و اعتبارسنجیِ دکمه) — value = کلیدِ پاسخ */
  parse: (c: WizCaller, text: string, a: Record<string, string>) => Promise<{ ok: true; value: string } | { ok: false; msg: string }>;
  /** کلیدِ ذخیرهٔ پاسخ در a */
  store: string;
  /** گامِ بعدی بر پایهٔ پاسخ — «done» یعنی هوکِ نهایی */
  next: (value: string, a: Record<string, string>) => string;
}

export interface WizFlowDef {
  title: string;
  /** ترتیبِ گام‌های اصلی برای «گامِ n از N» */
  order: string[];
  /** جمعِ گام‌های نمایشی — برای جریان‌های شاخه‌دار که order بلندتر از مسیرِ واقعی است */
  total?: number;
  steps: Record<string, WizStepDef>;
  /** خلاصهٔ انتخاب‌ها برای خطِ «تا این‌جا» */
  describe: (a: Record<string, string>) => string;
}

// ---------- سازنده‌های ردیفِ دکمه‌های مشترک ----------

const chipRows = (flow: string, step: string): Btn[][] => [
  QUICK_COINS.slice(0, 3).map((c) => ({ label: `📦 ${c}`, data: `wiz:${flow}:${step}:${c}` })),
  QUICK_COINS.slice(3).map((c) => ({ label: `📦 ${c}`, data: `wiz:${flow}:${step}:${c}` })),
];

const tfRows = (flow: string, step: string): Btn[][] => [
  USER_TIMEFRAMES.slice(0, 3).map((t) => ({ label: toFa(t), data: `wiz:${flow}:${step}:${t}` })),
  USER_TIMEFRAMES.slice(3).map((t) => ({ label: toFa(t), data: `wiz:${flow}:${step}:${t}` })),
];

const MA_PRESETS: Array<["ema" | "sma", number]> = [
  ["ema", 20], ["ema", 50], ["ema", 200],
  ["sma", 20], ["sma", 50], ["sma", 200],
];

const maRows = (flow: string, step: string): Btn[][] => [
  MA_PRESETS.slice(0, 3).map(([t, n]) => ({ label: `${t.toUpperCase()} ${toFa(String(n))}`, data: `wiz:${flow}:${step}:${t}:${n}` })),
  MA_PRESETS.slice(3).map(([t, n]) => ({ label: `${t.toUpperCase()} ${toFa(String(n))}`, data: `wiz:${flow}:${step}:${t}:${n}` })),
  [{ label: fa.panels.mafMaManualBtn, data: `wiz:${flow}:${step}:manual`, style: "primary" }],
];

// ---------- پارس‌های مشترک ----------

type ParseResult = Awaited<ReturnType<WizStepDef["parse"]>>;

const parseSymbol = async (c: WizCaller, t: string): Promise<ParseResult> => {
  const full = await resolveSymbol(c.env, t);
  return full ? { ok: true, value: full.replace(/USDT$/, "").toUpperCase() } : { ok: false, msg: fa.errors.unknownSymbol(t) };
};

const parseTf = async (_c: WizCaller, t: string): Promise<ParseResult> => {
  const tf = t.toLowerCase();
  return isTf(tf) ? { ok: true, value: tf } : { ok: false, msg: fa.errors.badTf(t) };
};

/** مقدارِ گامِ MA — هم شکلِ دکمه («ema:50») هم تایپِ آزاد («ema 50»/«ema50»/«EMA(50)») */
const parseMa = async (_c: WizCaller, t: string): Promise<ParseResult> => {
  const m = t.toLowerCase().match(/^(ema|sma):(\d{1,3})$/);
  if (m && Number(m[2]) >= 2 && Number(m[2]) <= 365) return { ok: true, value: `${m[1]}:${m[2]}` };
  const parsed = parseMaTypePeriod(t.split(/\s+/).filter(Boolean));
  if (parsed) return { ok: true, value: `${parsed.type}:${parsed.period}` };
  return { ok: false, msg: fa.panels.mafBadMa };
};

/** «دورهٔ دلخواه» — عددِ تنهاییعنی نوعِ پیش‌فرضِ تنظیمات؛ «ema 50» هم خوانده می‌شود */
const parseMaManual = async (c: WizCaller, t: string): Promise<ParseResult> => {
  const maForm = await parseMa(c, t);
  if (maForm.ok) return maForm;
  const n = Number(t);
  if (Number.isInteger(n) && n >= 2 && n <= 365) {
    const s = await getSettings(c.env, c.tgId);
    return { ok: true, value: `${s.ma_type}:${n}` };
  }
  return { ok: false, msg: fa.bot.maManualBad };
};

const parseNumIn = (t: string, min: number, max: number): number | null => {
  const n = Number(t);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};

// ---------- جریان‌ها ----------

const maFlow: WizFlowDef = {
  title: fa.panels.wizTitleMa,
  order: ["sym", "tf", "ma", "kind"],
  steps: {
    sym: {
      title: fa.panels.wizStepSym,
      hint: fa.panels.mafSymHint,
      rows: () => chipRows("ma", "sym"),
      parse: parseSymbol,
      store: "sym",
      next: () => "tf",
    },
    tf: {
      title: fa.panels.wizStepTf,
      hint: fa.panels.mafTfHint,
      rows: () => tfRows("ma", "tf"),
      parse: parseTf,
      store: "tf",
      next: () => "ma",
    },
    ma: {
      title: fa.panels.wizStepMa,
      hint: fa.panels.mafMaHint,
      rows: () => maRows("ma", "ma"),
      parse: parseMa,
      store: "ma",
      next: (v) => (v === "manual" ? "ma_manual" : "kind"),
    },
    ma_manual: {
      title: fa.panels.wizStepMa,
      n: 3,
      hint: fa.panels.wizMaManualHint,
      parse: parseMaManual,
      store: "ma",
      next: () => "kind",
    },
    kind: {
      title: fa.panels.wizStepKind,
      hint: fa.panels.mafKindHint,
      rows: () => [
        [
          { label: fa.panels.mafKindTouch, data: `wiz:ma:kind:touch`, style: "primary" },
          { label: fa.panels.mafKindVolx, data: `wiz:ma:kind:volx`, style: "primary" },
        ],
      ],
      parse: async (_c, t) => {
        if (["touch", fa.bot.maParse.touch, fa.bot.maParse.touchWord, "برخورد"].includes(t)) return { ok: true, value: "touch" };
        if (["volx", "volume", "breakout", "حجم", "بریک"].includes(t.toLowerCase())) return { ok: true, value: "volx" };
        return { ok: false, msg: fa.panels.mafBadKind };
      },
      store: "kind",
      next: () => "done",
    },
  },
  describe: (a) =>
    [a.sym, a.tf, a.ma && a.ma !== "manual" ? maDescribe(a.ma) : null].filter(Boolean).join(" · "),
};

const palertFlow: WizFlowDef = {
  title: fa.panels.wizTitlePalert,
  // مسیرِ واقعیِ نمایشی: sym → kind → (val | lo→hi) — طولِ نمایشی ۴
  total: 4,
  order: ["sym", "kind", "val", "range_lo", "range_hi"],
  steps: {
    sym: {
      title: fa.panels.wizStepSym,
      hint: fa.panels.mafSymHint,
      rows: () => chipRows("palert", "sym"),
      parse: parseSymbol,
      store: "sym",
      next: () => "kind",
    },
    kind: {
      title: fa.panels.wizStepKind,
      hint: fa.panels.wizPalertKindHint,
      rows: () => [
        [
          { label: fa.panels.wizPalertUp, data: `wiz:palert:kind:above`, style: "success" },
          { label: fa.panels.wizPalertDown, data: `wiz:palert:kind:below`, style: "danger" },
        ],
        [
          { label: fa.panels.wizPalertRangeIn, data: `wiz:palert:kind:in`, style: "primary" },
          { label: fa.panels.wizPalertRangeOut, data: `wiz:palert:kind:out`, style: "primary" },
        ],
      ],
      parse: async (_c, t) => {
        const low = t.toLowerCase();
        if (["above", "up", "بالا", "بالای", "بالاتر"].includes(low)) return { ok: true, value: "above" };
        if (["below", "down", "پایین", "پایین‌تر"].includes(low)) return { ok: true, value: "below" };
        if (["in", "inside", "ورود", "ورود به بازه"].includes(low)) return { ok: true, value: "in" };
        if (["out", "outside", "خروج", "خروج از بازه"].includes(low)) return { ok: true, value: "out" };
        return { ok: false, msg: fa.panels.wizPalertDirBad };
      },
      store: "kind",
      next: (v) => (v === "in" || v === "out" ? "range_lo" : "val"),
    },
    val: {
      title: fa.panels.wizStepVal,
      hint: fa.panels.wizPalertValHint,
      rows: () => [
        [3, 5, 10].map((n) => ({ label: fa.panels.wizPctBtn(n), data: `wiz:palert:val:${n}%`, style: "primary" })),
      ],
      parse: async (_c, t) => {
        const pct = t.match(/^(\d+(?:\.\d+)?)\s*%?٪?$/);
        if (pct && /[%٪]/.test(t)) {
          const n = Number(pct[1]);
          return n >= 0.1 && n <= 95 ? { ok: true, value: `${n}%` } : { ok: false, msg: fa.panels.wizPalertValBad };
        }
        const abs = parseNumIn(t, 0.000001, Number.MAX_SAFE_INTEGER);
        if (abs) return { ok: true, value: String(abs) };
        return { ok: false, msg: fa.panels.wizPalertValBad };
      },
      store: "val",
      next: () => "done",
    },
    range_lo: {
      title: fa.panels.wizStepRangeLo,
      n: 3,
      hint: fa.panels.wizPalertRangeLoHint,
      parse: async (_c, t) => {
        const n = parseNumIn(t, 0.000001, Number.MAX_SAFE_INTEGER);
        return n ? { ok: true, value: String(n) } : { ok: false, msg: fa.panels.wizPalertValBad };
      },
      store: "lo",
      next: () => "range_hi",
    },
    range_hi: {
      title: fa.panels.wizStepRangeHi,
      n: 4,
      hint: fa.panels.wizPalertRangeHiHint,
      parse: async (_c, t) => {
        const n = parseNumIn(t, 0.000001, Number.MAX_SAFE_INTEGER);
        return n ? { ok: true, value: String(n) } : { ok: false, msg: fa.panels.wizPalertValBad };
      },
      store: "hi",
      next: () => "done",
    },
  },
  describe: (a) => {
    const kindLabel =
      a.kind === "above" ? fa.panels.wizPalertUp
      : a.kind === "below" ? fa.panels.wizPalertDown
      : a.kind === "in" ? fa.panels.wizPalertRangeIn
      : a.kind === "out" ? fa.panels.wizPalertRangeOut
      : null;
    const value =
      a.kind === "in" || a.kind === "out"
        ? a.lo && a.hi
          ? `${priceFa(Number(Math.min(Number(a.lo), Number(a.hi))))}–${priceFa(Number(Math.max(Number(a.lo), Number(a.hi))))}`
          : null
        : a.val;
    return [a.sym, kindLabel, value].filter(Boolean).join(" · ");
  },
};

const consFlow: WizFlowDef = {
  title: fa.panels.wizTitleCons,
  order: ["sym", "pct", "hours"],
  steps: {
    sym: {
      title: fa.panels.wizStepSym,
      hint: fa.panels.mafSymHint,
      rows: () => chipRows("cons", "sym"),
      parse: parseSymbol,
      store: "sym",
      next: () => "pct",
    },
    pct: {
      title: fa.panels.wizStepPct,
      hint: fa.panels.wizConsPctHint,
      rows: () => [
        [2, 3, 4].map((n) => ({ label: fa.panels.optPct(toFa(String(n))), data: `wiz:cons:pct:${n}` })),
        [5, 7, 10].map((n) => ({ label: fa.panels.optPct(toFa(String(n))), data: `wiz:cons:pct:${n}` })),
        [{ label: fa.panels.wizConsAtrBtn, data: `wiz:cons:pct:atr:2`, style: "primary" }],
      ],
      parse: async (_c, t) => {
        // حالتِ ATR — عرضِ جعبه به‌جای درصد، مضربِ ATR همان تایم‌فریم (مقیاسِ خودِ نماد)
        const atr = t.toLowerCase().match(/^atr:(\d+(?:\.\d+)?)$/);
        if (atr) {
          const m = Number(atr[1]);
          return m >= 0.5 && m <= 10 ? { ok: true, value: `atr:${m}` } : { ok: false, msg: fa.panels.wizConsPctBad };
        }
        const n = parseNumIn(t, 0.5, 50);
        return n ? { ok: true, value: String(n) } : { ok: false, msg: fa.panels.wizConsPctBad };
      },
      store: "pct",
      next: () => "hours",
    },
    hours: {
      title: fa.panels.wizStepHours,
      hint: fa.panels.wizConsHoursHint,
      rows: () => [
        [6, 8, 12].map((n) => ({ label: fa.panels.optHours(toFa(String(n))), data: `wiz:cons:hours:${n}` })),
        [24, 48, 72].map((n) => ({ label: fa.panels.optHours(toFa(String(n))), data: `wiz:cons:hours:${n}` })),
      ],
      parse: async (_c, t) => {
        const n = parseNumIn(t, 1, 336);
        return n ? { ok: true, value: String(n) } : { ok: false, msg: fa.panels.wizConsHoursBad };
      },
      store: "hours",
      next: () => "done",
    },
  },
  describe: (a) => [
    a.sym,
    a.pct ? (a.pct.startsWith("atr:") ? `≤ ${toFa(a.pct.slice(4))}×ATR` : `≤ ${toFa(a.pct)}٪`) : null,
    a.hours ? `≥ ${toFa(a.hours)} ساعت` : null,
  ].filter(Boolean).join(" · "),
};

const chartFlow: WizFlowDef = {
  title: fa.panels.wizTitleChart,
  order: ["sym", "tf"],
  steps: {
    sym: {
      title: fa.panels.wizStepSym,
      hint: fa.panels.mafSymHint,
      rows: () => chipRows("chart", "sym"),
      parse: parseSymbol,
      store: "sym",
      next: () => "tf",
    },
    tf: {
      title: fa.panels.wizStepTf,
      hint: fa.panels.wizChartTfHint,
      rows: () => [...tfRows("chart", "tf"), [{ label: fa.panels.wizChartTfDefault, data: `wiz:chart:tf:default`, style: "primary" }]],
      parse: async (_c, t) => {
        if (t.toLowerCase() === "default" || t.includes("پیش")) return { ok: true, value: "default" };
        return parseTf(_c, t);
      },
      store: "tf",
      next: () => "done",
    },
  },
  describe: (a) => [a.sym, a.tf ? (a.tf === "default" ? fa.panels.wizChartTfDefault : toFa(a.tf)) : null].filter(Boolean).join(" · "),
};

const srFlow: WizFlowDef = {
  title: fa.panels.wizTitleSr,
  order: ["sym", "view"],
  steps: {
    sym: {
      title: fa.panels.wizStepSym,
      hint: fa.panels.mafSymHint,
      rows: () => chipRows("sr", "sym"),
      parse: parseSymbol,
      store: "sym",
      next: () => "view",
    },
    view: {
      title: fa.panels.wizStepView,
      hint: fa.panels.wizSrViewHint,
      rows: () => [
        [
          { label: fa.panels.wizSrViewMap, data: `wiz:sr:view:srp`, style: "primary" },
          { label: fa.panels.wizSrViewWhere, data: `wiz:sr:view:where` },
        ],
      ],
      parse: async (_c, t) => {
        const low = t.toLowerCase();
        if (["srp", "map", "نقشه", "نقشهٔ کامل"].includes(low)) return { ok: true, value: "srp" };
        if (["where", "موقعیت", "کجا"].includes(low)) return { ok: true, value: "where" };
        return { ok: false, msg: fa.panels.wizSrViewBad };
      },
      store: "view",
      next: () => "done",
    },
  },
  describe: (a) => [a.sym, a.view === "srp" ? fa.panels.wizSrViewMap : a.view === "where" ? fa.panels.wizSrViewWhere : null].filter(Boolean).join(" · "),
};

const riskFlow: WizFlowDef = {
  title: fa.panels.wizTitleRisk,
  order: ["sym", "dist", "risk"],
  steps: {
    sym: {
      title: fa.panels.wizStepSym,
      hint: fa.panels.mafSymHint,
      rows: () => chipRows("risk", "sym"),
      parse: parseSymbol,
      store: "sym",
      next: () => "dist",
    },
    dist: {
      title: fa.panels.wizStepDist,
      hint: fa.panels.wizRiskDistHint,
      rows: () => [
        [0.5, 1, 2].map((n) => ({ label: `${toFa(String(n))}٪`, data: `wiz:risk:dist:${n}%`, style: "primary" as const })),
        [3, 5].map((n) => ({ label: `${toFa(String(n))}٪`, data: `wiz:risk:dist:${n}%`, style: "primary" as const })),
      ],
      parse: async (_c, t) => {
        const pct = t.match(/^(\d+(?:\.\d+)?)\s*%?٪?$/);
        if (pct && /[%٪]/.test(t)) {
          const n = Number(pct[1]);
          return n > 0 && n <= 50 ? { ok: true, value: `${n}%` } : { ok: false, msg: fa.panels.wizRiskDistBad };
        }
        const abs = parseNumIn(t, 0.00000001, Number.MAX_SAFE_INTEGER);
        return abs ? { ok: true, value: String(abs) } : { ok: false, msg: fa.panels.wizRiskDistBad };
      },
      store: "dist",
      next: () => "risk",
    },
    risk: {
      title: fa.panels.wizStepRisk,
      hint: fa.panels.wizRiskHint,
      rows: () => [
        [10, 25].map((n) => ({ label: `${toFa(String(n))} USDT`, data: `wiz:risk:risk:${n}`, style: "primary" as const })),
        [50, 100].map((n) => ({ label: `${toFa(String(n))} USDT`, data: `wiz:risk:risk:${n}`, style: "primary" as const })),
      ],
      parse: async (_c, t) => {
        const n = parseNumIn(t, 0.01, 1_000_000_000);
        return n ? { ok: true, value: String(n) } : { ok: false, msg: fa.panels.wizRiskBad };
      },
      store: "risk",
      next: () => "done",
    },
  },
  describe: (a) => [a.sym, a.dist, a.risk ? `${toFa(a.risk)} USDT` : null].filter(Boolean).join(" · "),
};

const levFlow: WizFlowDef = {
  title: fa.panels.wizTitleLev,
  // حجم به تتر است — ارز در محاسبه نقشی ندارد؛ فقط حجم و مارجین
  order: ["size", "margin"],
  steps: {
    size: {
      title: fa.panels.wizStepSize,
      hint: fa.panels.wizLevSizeHint,
      parse: async (_c, t) => {
        const n = parseNumIn(t, 0.01, 1_000_000_000);
        return n ? { ok: true, value: String(n) } : { ok: false, msg: fa.panels.wizLevSizeBad };
      },
      store: "size",
      next: () => "margin",
    },
    margin: {
      title: fa.panels.wizStepMargin,
      hint: fa.panels.wizLevMarginHint,
      rows: () => [
        [100, 250].map((n) => ({ label: `${toFa(String(n))} USDT`, data: `wiz:lev:margin:${n}`, style: "primary" as const })),
        [500, 1000].map((n) => ({ label: `${toFa(String(n))} USDT`, data: `wiz:lev:margin:${n}`, style: "primary" as const })),
      ],
      parse: async (_c, t) => {
        const n = parseNumIn(t, 0.01, 1_000_000_000);
        return n ? { ok: true, value: String(n) } : { ok: false, msg: fa.panels.wizLevMarginBad };
      },
      store: "margin",
      next: () => "done",
    },
  },
  describe: (a) => [a.size ? `${toFa(a.size)} USDT` : null, a.margin ? `${toFa(a.margin)} USDT` : null].filter(Boolean).join(" · "),
};

export const WIZ_FLOWS: Record<string, WizFlowDef> = {
  ma: maFlow,
  palert: palertFlow,
  cons: consFlow,
  chart: chartFlow,
  sr: srFlow,
  risk: riskFlow,
  lev: levFlow,
};

/** ثبتِ ثبتِ نهاییِ هر جریان — bot.ts در زمانِ register پرش می‌کند */
export const WIZ_HOOKS: Record<string, (c: WizCtx, a: Record<string, string>) => Promise<void>> = {};

export function wizIsFlow(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(WIZ_FLOWS, id);
}

const maDescribe = (ma: string): string => {
  const [type, period] = ma.split(":");
  return `${(type ?? "ema").toUpperCase()}(${toFa(String(period ?? DEFAULTS.settings.ma_period))})`;
};

// ---------- رندرِ گام ----------

const wizProgressLine = (flow: WizFlowDef, a: Record<string, string>): string => {
  const line = flow.describe(a);
  return line ? fa.panels.mafProgress(line) : "";
};

export function wizStepMd(st: WizState): string {
  const flow = WIZ_FLOWS[st.flow];
  const def = flow?.steps[st.step];
  if (!flow || !def) return fa.bot.expired;
  const n = def.n ?? Math.max(1, flow.order.indexOf(st.step) + 1);
  // تیتر با عنوانِ خودِ جریان — نه یک ابزارِ مشخص؛ هر ویزارد باید اسمِ فیچرِ خودش را داشته باشد
  const parts: string[] = [fa.panels.wizStepHead(flow.title, n, flow.total ?? flow.order.length, def.title)];
  const prog = wizProgressLine(flow, st.a);
  if (prog) parts.push(prog);
  parts.push(def.hint);
  if (def.rows) {
    parts.push(buttonRows(def.rows(st.a)));
  }
  parts.push(buttonRows([[{ label: fa.panels.mafCancelBtn, data: `wiz:cancel`, style: "danger" }]]));
  return parts.join("\n\n");
}

// ---------- موتورِ حالت ----------

const PENDING_TTL = 900;

export async function wizLoad(c: WizCaller): Promise<WizState | null> {
  const p = await cacheGet<WizState | { k: "ma_flow"; step: string; sym?: string; tf?: string }>(c.env, `pending:${c.tgId}`);
  if (!p) return null;
  // سازگاریِ کوتاه با وضعیتِ ویزاردِ MAی پیش از فریم‌ورک (TTL کوتاه، فقط چند دقیقه)
  if (p.k === "ma_flow") {
    const a: Record<string, string> = {};
    if (p.sym) a.sym = p.sym;
    if (p.tf) a.tf = p.tf;
    return { k: "wiz", flow: "ma", step: p.step, a };
  }
  return p.k === "wiz" ? p : null;
}

async function wizSave(c: WizCaller, st: WizState): Promise<void> {
  await cachePut(c.env, `pending:${c.tgId}`, st, PENDING_TTL);
}

export async function wizClear(c: WizCaller): Promise<void> {
  await cachePut(c.env, `pending:${c.tgId}`, null, 1);
}

/** شروعِ جریان — گامِ اول پرسیده می‌شود */
export async function wizStart(c: WizCaller, flowId: string, send: WizSend): Promise<void> {
  const flow = WIZ_FLOWS[flowId];
  if (!flow) return void (await send(fa.bot.expired));
  const st: WizState = { k: "wiz", flow: flowId, step: flow.order[0]!, a: {} };
  await wizSave(c, st);
  await send(wizStepMd(st));
}

async function wizAsk(c: WizCaller, st: WizState, send: WizSend): Promise<void> {
  await wizSave(c, st);
  await send(wizStepMd(st));
}

/** ثبتِ پاسخ (از دکمه یا تایپِ تأییدشده) و رفتن به گامِ بعد — یا اجرای هوکِ نهایی */
async function wizProceed(c: WizCaller & { ctx?: WizCtx }, st: WizState, step: string, value: string, send: WizSend): Promise<void> {
  const flow = WIZ_FLOWS[st.flow];
  const def = flow?.steps[step];
  if (!flow || !def) return void (await send(fa.bot.expired));
  const a = { ...st.a, [def.store]: value };
  const next = def.next(value, a);
  if (next === "done") {
    await wizClear(c);
    const hook = WIZ_HOOKS[st.flow];
    if (hook && c.ctx) await hook(c.ctx, a);
    return;
  }
  await wizAsk(c, { ...st, step: next, a }, send);
}

/** پاسخِ دکمه — مقدارِ دکمه هم از همان parse می‌گذرد تا اعتبارسنجی یکسان بماند */
export async function wizAnswer(c: WizCaller & { ctx?: WizCtx }, st: WizState, step: string, value: string, send: WizSend): Promise<void> {
  const def = WIZ_FLOWS[st.flow]?.steps[step];
  if (!def) return void (await send(fa.bot.expired));
  const parsed = await def.parse({ env: c.env, tgId: c.tgId }, value, st.a);
  if (!parsed.ok) return void (await send(parsed.msg));
  await wizProceed(c, st, step, parsed.value, send);
}

/** تایپِ آزاد در گامِ فعلی */
export async function wizText(c: WizCaller & { ctx?: WizCtx }, st: WizState, text: string, send: WizSend): Promise<void> {
  const def = WIZ_FLOWS[st.flow]?.steps[st.step];
  if (!def) return void (await send(fa.bot.expired));
  const parsed = await def.parse({ env: c.env, tgId: c.tgId }, text.trim(), st.a);
  if (!parsed.ok) return void (await send(parsed.msg));
  await wizProceed(c, st, st.step, parsed.value, send);
}

export async function wizCancel(c: WizCaller, send: WizSend): Promise<void> {
  await wizClear(c);
  await send(fa.panels.mafCanceled);
}
