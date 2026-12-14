import { InputFile, type Api } from "grammy";
import { canUse } from "../access.ts";
import type { Env } from "../types.ts";
import { richPriceAlert, richConsolidationAlert, richMaAlert, richMaTouchAlert, richMaVolumeAlert, priceTargetDescription } from "./rich.ts";
import type { AlertRow } from "../db.ts";
import { priceFa, toFa, rtlFix } from "../format.ts";

/** ارسال هشدارها با تلاش Rich Message و برگشت به پیام معمولی */
export type Sender = (chatId: number, markdown: string, deadline?: number) => Promise<void>;

/** چکّه‌سازیِ درون‌خطی: همه‌ی نشانه‌های Rich Markdown/HTML — بدون دست‌زدن به متن */
function stripRichInline(s: string): string {
  return s
    .replace(/<tg-button-row[\s\S]*?<\/tg-button-row>/gi, "")
    .replace(/<\/?(u|ins|del|s|strike|sub|sup|mark|cite|tg-spoiler)[^>]*>/gi, "")
    .replace(/~~|\|\||==/g, "")
    .replace(/\[\^[A-Za-z0-9]+\]/g, "")
    .replace(/\*\*/g, "")
    .replace(/`/g, "");
}

/** متنِ ساده از Rich Markdown — پایان‌بندِ fallback: جدول خوانا، details نگه‌داشته‌شده، نشانگرها چکیده */
export function plainFromRich(md: string): string {
  const linesIn = md
    // بلوک‌های چندخطیِ نشانه‌گذاری (دکمه‌ها و کلاژهای رچ) پیش از پیمایشِ خط‌به‌خط حذف می‌شوند —
    // رجکسِ درون‌خطی نمی‌تواند مرزِ چندخطی را بپوشاند و تگ‌ها به‌صورتِ متن استخراج می‌شدند
    .replace(/<tg-button-row[\s\S]*?<\/tg-button-row>/gi, "")
    .replace(/<tg-collage[\s\S]*?<\/tg-collage>|<tg-slideshow[\s\S]*?<\/tg-slideshow>/gi, "")
    .split("\n");
  const out: string[] = [];
  const isTableRow = (l: string) => /^\s*\|.*\|\s*$/.test(l);

  let i = 0;
  while (i < linesIn.length) {
    const line = linesIn[i];

    // <details> — برچسبِ خلاصه و بدنه باقی می‌مانند؛ فقط خودِ تگ‌ها حذف می‌شوند
    if (/<details/i.test(line)) {
      const m = line.match(/<summary>([\s\S]*?)<\/summary>/i);
      if (m) out.push(`> ${stripRichInline(m[1]).trim()}:`);
      i++;
      continue;
    }
    if (/<\/details/i.test(line)) {
      out.push("");
      i++;
      continue;
    }
    if (/<summary>(.*?<\/summary>)?/i.test(line)) {
      const inner = line.replace(/<\/?details[^>]*>|<\/?summary>/gi, "").trim();
      if (inner) out.push(`> ${stripRichInline(inner)}:`);
      i++;
      continue;
    }

    // جدولِ مارک‌داون — به خط‌های «ستون: مقدار» تبدیل می‌شود تا در حالتِ ساده هم خوانا بماند
    if (isTableRow(line) && /^\s*\|[-:\s|]+\|\s*$/.test(linesIn[i + 1] ?? "")) {
      const headers = line.split("|").slice(1, -1).map((c) => stripRichInline(c).trim());
      i += 2; // سرجدول + جداکننده
      while (i < linesIn.length && isTableRow(linesIn[i])) {
        const cells = linesIn[i].split("|").slice(1, -1).map((c) => stripRichInline(c).trim());
        const pairs: string[] = [];
        for (let idx = 0; idx < cells.length; idx++) {
          if (cells[idx] && headers[idx]) pairs.push(`${headers[idx]}: ${cells[idx]}`);
          else if (cells[idx]) pairs.push(cells[idx]);
        }
        out.push(pairs.join(" · "));
        i++;
      }
      out.push("");
      continue;
    }

    // تصویرِ جاسازی‌شده → خطِ حذف‌شدنی (fallback زیر تصویر ندارد)
    if (/^\s*!\[[^\]]*\]\([^)]*\)\s*$/.test(line) || /^<tg-collage[\s\S]*<\/tg-collage>$/.test(line)) {
      i++;
      continue;
    }

    out.push(/^\s*[*_\s-]*$/.test(line) ? "" : stripRichInline(line.replace(/^#{1,6}\s*/, "")));
    i++;
  }
  return out
    .filter((l) => !/^\s*[-:|\s]*$/.test(l))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

type Chart = { png: Uint8Array<ArrayBuffer>; filename: string };

export function makeSender(api: Api, env: Env) {
  return async (chatId: number, markdown: string, deadline?: number, chart?: Chart) => {
    if (!await canUse(env, chatId)) throw new Error("access revoked");
    const left = deadline === undefined ? undefined : deadline - Date.now();
    if (left !== undefined && left <= 0) throw new Error("entry window closed");
    // grammY ships Node's signal type for its web build, which uses the native Worker signal.
    const signal = (left === undefined ? undefined : AbortSignal.timeout(left)) as Parameters<Api["sendMessage"]>[3];
    const text = rtlFix(markdown);
    try {
      await api.raw.sendRichMessage({
        chat_id: chatId,
        rich_message: {
          markdown: text, is_rtl: true,
          media: chart ? [{ id: "CHART", media: { type: "photo", media: new InputFile(chart.png, chart.filename) } }] : undefined,
        },
      }, signal);
    } catch (err) {
      if (!await canUse(env, chatId) || signal?.aborted || (deadline !== undefined && Date.now() >= deadline)) throw err;
      if (chart) {
        await api.sendPhoto(chatId, new InputFile(chart.png, chart.filename), { caption: plainFromRich(text), parse_mode: "HTML" }, signal);
      } else {
        await api.sendMessage(chatId, plainFromRich(text), undefined, signal);
      }
    }
  };
}

/** متن و ارسالِ دقیق هر نوع هشدار */
export async function dispatchAlert(
  env: Env,
  api: Api,
  alert: AlertRow,
  data: {
    price: number;
    low?: number;
    high?: number;
    widthPct?: number;
    maValue?: number;
    closePrice?: number;
    closeTime?: number;
    /** برای mode "cross_volume": نسبتِ حجمِ کندلِ شکست به میانگین */
    volRatio?: number;
    /** بایاسِ روندِ بلند: قیمت نسبت به SMA200 روزانه */
    bias?: "up" | "down" | null;
  }
): Promise<void> {
  const send = makeSender(api, env);
  let md: string;
  switch (alert.type) {
    case "price":
      md = richPriceAlert(alert, data.price, priceTargetDescription(alert));
      break;
    case "consolidation":
      md = richConsolidationAlert(
        alert,
        data.low ?? alert.target ?? 0,
        data.high ?? alert.target2 ?? 0,
        data.widthPct ?? 0,
        data.price
      );
      break;
    case "ma":
      md =
        alert.params.mode === "touch"
          ? richMaTouchAlert(alert, data.closePrice ?? data.price, data.maValue ?? 0, data.closeTime ?? Date.now())
          : alert.params.mode === "cross_volume"
            ? richMaVolumeAlert(
                alert,
                data.closePrice ?? data.price,
                data.maValue ?? 0,
                data.closeTime ?? Date.now(),
                data.volRatio ?? 0,
                data.bias
              )
            : richMaAlert(alert, data.closePrice ?? data.price, data.maValue ?? 0, data.closeTime ?? Date.now());
      break;
    default:
      return;
  }
  await send(alert.chat_id, md);
}

/** جمله‌ی هدف قیمت برای پیام‌های غیر rich (لیست هشدارها) */
export function alertShortDescription(alert: AlertRow): string {
  switch (alert.type) {
    case "price":
      return priceTargetDescription(alert);
    case "consolidation":
      return `تثبیت: عرض بازه ≤ ${priceFa(alert.params.rangePct ?? 4)}٪ به‌مدت ${toFa(String(alert.params.minHours ?? 12))} ساعت`;
    case "ma": {
      const maText = `${(alert.params.maType ?? "ema").toUpperCase()}(${alert.params.maPeriod ?? 200})`;
      return `${alert.direction === "below" ? "زیر" : "بالای"} ${maText} در ${toFa(alert.tf)}`;
    }
    default:
      return "—";
  }
}
