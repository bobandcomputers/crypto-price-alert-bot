import { fa } from "./texts/fa.ts";

/**
 * فقط کیبورد فیزیکی اینجا می‌ماند؛ همه‌ی دکمه‌های inline داخل پیام‌های Rich
 * با <tg-button-row> ساخته می‌شوند (src/panels.ts).
 */
type ReplyKeyboardMarkup = {
  keyboard: { text: string }[][];
  resize_keyboard?: boolean;
  input_field_placeholder?: string;
};

export class Keys {
  /**
   * کیبورد فیزیکیِ اصلی — یک بار با /start فرستاده می‌شود.
   * عمداً is_persistent نداریم: در برخی نسخه‌های اندرویدِ تلگرام با کیبورد
   * دائمی، دکمه‌ی back پس از بستن کیبورد کار را محتمل می‌کند و کاربر از چت
   * بیرون نمی‌رود؛ حالتِ عادی این مسئله را حل می‌کند.
   */
  static physicalMain(): ReplyKeyboardMarkup {
    return {
      keyboard: [
        [{ text: fa.kb.myAlerts }, { text: fa.kb.qaPrice }],
        [{ text: fa.kb.qcons }, { text: fa.kb.qma }],
        [{ text: fa.kb.risk }, { text: fa.kb.lev }],
        [{ text: fa.kb.price }, { text: fa.kb.sr }],
        [{ text: fa.kb.scout }],
        [{ text: fa.kb.watchlist }, { text: fa.kb.settings }],
        [{ text: fa.kb.help }],
      ],
      resize_keyboard: true,
    };
  }
}
