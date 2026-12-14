/** دکمه‌های Rich و کوین‌های سریع — برگِ سبکِ import تا فریم‌ورکِ ویزارد بدونِ چارت/فونت بارگذاری شود */
import { rtlFix } from "./format.ts";

export type Btn = { label: string; data: string; style?: "danger" | "success" | "primary" };

/** ساختن ردیف‌های دکمه داخل خودِ پیامِ Rich */
export function buttonRows(rows: Btn[][]): string {
  return rows
    .map(
      (row) =>
        `<tg-button-row align="center">\n` +
        row
          .map(
            (b) =>
              `<tg-button type="callback_data"${b.style ? ` style="${b.style}"` : ""} data="${b.data}">${rtlFix(
                b.label
              )}</tg-button>`
          )
          .join("\n") +
        `\n</tg-button-row>`
    )
    .join("\n\n");
}

export const QUICK_COINS = ["BTC", "ETH", "SOL", "XRP", "DOGE"];
