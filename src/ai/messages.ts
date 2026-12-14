import type { IdeaStatus, TradeIdea } from "../db.ts";
import { toFa } from "../format.ts";
import { fa } from "../texts/fa.ts";
import type { Env } from "../types.ts";
import { history, memory, planResult } from "./journal.ts";
import { PLAN_TTL, SETUPS, type Scenario, type Signal } from "./rules.ts";

const priceFa = new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 20, numberingSystem: "arabext" }).format;

function clock(at: number): string {
  return toFa(new Date(at).toISOString().slice(11, 16)) + " UTC";
}

function condition(s: Scenario): string {
  const direction = s.direction === "long" ? "بالای" : "زیر";
  return `بسته‌شدن کندل ${toFa(String(s.minutes))} دقیقه‌ای ${direction} ${priceFa(s.trigger)}`;
}

export function cardMessage(symbol: string, { plan, close }: Signal, entry: number, rr: number, at: number, expires: number) {
  return [
    fa.scout.cardTitle(symbol, plan.direction),
    `${SETUPS[plan.setup]} با ${condition(plan)}\nقیمت پایانی ${priceFa(close)} در ${clock(at)}`,
    fa.scout.cardRows(priceFa(entry), priceFa(plan.stop), priceFa(plan.t1),
      plan.t2 === null ? null : priceFa(plan.t2), `${toFa(rr.toFixed(2))}R`),
    `${toFa(plan.reason)}\nپایان پیگیری در ${clock(expires)}`,
  ].join("\n\n");
}

export function followMessage(idea: TradeIdea, next: IdeaStatus, close: number, at: number): string {
  const title = `**${idea.symbol}** · ${clock(at)} · قیمت پایانی ${priceFa(close)}`;
  const events: Partial<Record<IdeaStatus, string>> = {
    entered: "شرط ورود تأیید شد.",
    invalidated: "پیش از ورود، قیمت از حد ضرر گذشت. این سناریو لغو شد.",
    stopped: "کندل پنج‌دقیقه‌ای از حد ضرر گذشت. پیگیری تمام شد.",
    t1_hit: `هدف اول تأیید شد. طبق برنامه، نصف حجم رو ببند و حد ضرر رو به ${priceFa(idea.entry)} منتقل کن.`,
    completed: "قیمت به هدف نهایی رسید. پیگیری تمام شد.",
    t2_hit: "قیمت به هدف دوم رسید. پیگیری تمام شد.",
    breakeven: "بعد از هدف اول، قیمت به حد ضرر سربه‌سر برگشت. پیگیری تمام شد.",
  };
  return `${title}\n${events[next]}`;
}

const outcomes: Record<string, string> = {
  running: "در حال بررسی",
  armed: "در انتظار تأیید",
  rejected: "سناریو شرایط لازم رو نداشت",
  no_setup: "فعلاً موقعیتی پیدا نشد",
  data_error: "دادهٔ تازهٔ بازار در دسترس نبود",
  model_error: "تحلیل مدل انجام نشد",
  delivery_error: "خطا در ارسال پیام",
  missing_flow: "آمار سفارش‌های خرید و فروش هنوز کامل نیست",
  expired: "زمان سناریو تمام شد",
  invalidated: "سناریو پیش از ورود لغو شد",
  passed: "قیمت قبلاً از سطح عبور کرده",
  waiting: "هنوز کندل تأیید نداریم",
  tracking: "پیگیری کارت قبلی",
  volume: "حجم کافی نبود",
  range: "شکست محدوده تأیید نشد",
  flow: "جریان سفارش‌ها تأیید نکرد",
  trend: "روند چهارساعته و روزانه هم‌جهت نبود",
  moved: "قیمت از محدودهٔ ورود خارج شد",
  late: "فرصت ورود گذشت",
  reward_risk: "نسبت سود به ریسک کمتر از ۲ بود",
  stop_distance: "فاصلهٔ حد ضرر مناسب نبود",
  target_order: "ترتیب هدف‌ها درست نبود",
  already_crossed: "قیمت از سطح ورود یا حد ضرر گذشته بود",
  sent: "شرط ورود تأیید شد",
  suppressed: "کارت تکراری ارسال نشد",
};

async function symbolSummary(env: Env, symbol: string, now: number) {
  const rows = await history(env, symbol, now);
  const latest = rows.find(r => r.kind === "review");
  if (!latest) return `**${symbol}** · ${fa.scout.statusNone}`;
  const heading = (at: number, status: string) => `**${symbol}** · ${clock(at)} · ${outcomes[status]}`;
  const saved = memory(rows);
  if (!saved) return heading(latest.bar_at, latest.outcome);
  const { reviewedAt, analysis } = saved;
  const check = rows.find(r => r.kind === "check" && r.bar_at > reviewedAt);
  const result = analysis.scenarios.length ? planResult(rows, reviewedAt) : undefined;
  const expired = now >= reviewedAt + PLAN_TTL;
  const status = latest.outcome !== "armed" ? latest : result ??
    (expired ? { bar_at: reviewedAt + PLAN_TTL, outcome: "expired" } : check ?? latest);
  const lines = [heading(status.bar_at, status.outcome)];
  if (status.bar_at !== reviewedAt) lines.push(`آخرین تحلیل موفق در ${clock(reviewedAt)}`);
  lines.push(toFa(analysis.summary));
  if (latest.outcome === "rejected" && outcomes[analysis.rejected[0]]) lines.push(outcomes[analysis.rejected[0]]);
  if (result && result !== status) lines.push(`${clock(result.bar_at)} · ${outcomes[result.outcome]}`);
  if (check && check.outcome !== status.outcome && check.outcome !== result?.outcome) {
    lines.push(`${clock(check.bar_at)} · ${outcomes[check.outcome] ?? check.outcome}`);
  }
  if (!expired && !result && (!check || ["waiting", "running", "data_error", "missing_flow"].includes(check.outcome))) {
    for (const s of analysis.scenarios) {
      lines.push(`شرط ورود، ${condition(s)}\nحد لغو ${priceFa(s.stop)} · هدف اول ${priceFa(s.t1)}`);
    }
  }
  return lines.join("\n");
}

export async function scoutSummary(env: Env, symbols: string[]): Promise<string> {
  const now = Date.now();
  const text = await Promise.all(symbols.map(s => symbolSummary(env, s, now)));
  return text.join("\n\n");
}
