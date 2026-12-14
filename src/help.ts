import { buttonRows, type Btn } from "./panels.ts";
import { fa, helpTopicTexts } from "./texts/fa.ts";

/**
 * پنل‌های راهنما — آینه‌ی مستندات docs/USAGE.fa.md
 * هر بخش سه چیز را توضیح می‌دهد: چه‌کاری انجام می‌دهد، چطور از آن درست استفاده کنی،
 * و معامله‌گرهای باتجربه چطور از آن استفاده می‌کنند.
 */

export interface HelpTopic {
  id: string;
  label: string;
  oneLiner: string;
}

export const HELP_TOPICS: HelpTopic[] = [
  { id: "price", label: "💰 قیمت و نمودار", oneLiner: "دیدن قیمت، نمودار کندلی و MA" },
  { id: "alert", label: "🔔 هشدار قیمت", oneLiner: "بهت خبر می‌ده قیمت به عدد یا بازه‌ای که انتخاب کردی برسه" },
  { id: "cons", label: "📦 تثبیت قیمت", oneLiner: "بازه‌های کم‌نوسان رو بر اساس عرض و مدت پیدا می‌کنه" },
  { id: "ma", label: "📈 میانگین متحرک", oneLiner: "هشدار تماس یا عبور از MA، با بررسی حجم یا بدون اون" },
  { id: "sr", label: "🧭 حمایت و مقاومت", oneLiner: "نمایش ناحیه‌ها و هشدار رویدادهای تأییدشده" },
  { id: "colors", label: "🎨 رنگ‌های نقشه", oneLiner: "معنی رنگ‌ها و نوشته‌های جدول \`/where\`" },
  { id: "wl", label: "📋 واچ‌لیست", oneLiner: "مدیریت کوین‌هایی که دنبال می‌کنی و دیدن قیمتشون" },
  { id: "set", label: "⚙️ تنظیمات", oneLiner: "انتخاب تایم‌فریم، MA و شرایط تثبیت" },
];

const navRows: Btn[][] = [[{ label: "📚 راهنما", data: "help:root" }, { label: "🏠 منوی اصلی", data: "hub:home" }]];

export function helpRootMd(): string {
  const lines: string[] = [
    `# 📚 راهنمای ربات`,
    ``,
    `اینجا می‌تونی ببینی هر بخش چه‌کار می‌کنه و چطور ازش استفاده کنی.`,
    ``,
    `**🚀 شروع سریع:**`,
    `1. یکی دو کوین به واچ‌لیستت اضافه کن: \`/watchlist BTC\``,
    `2. از ⚙️ تنظیمات، تایم‌فریم و نوع میانگین متحرک (MA) رو انتخاب کن.`,
    `3. برای همون کوین هشدار بساز: 🔔 قیمت (\`/alert\`)، 📦 تثبیت (\`/consolidation\`) یا 📈 میانگین متحرک (\`/ma\`).`,
    `4. برای دیدن حمایت و مقاومت بنویس \`/sr BTC\`. نوع هشدارها و تایم‌فریم‌ها رو از ⚙️ تنظیمات و بخش 🔔 S/R عوض کن.`,
    ``,
    fa.latency.heading,
    ``,
    `<details><summary>${fa.latency.summary}</summary>`,
    ``,
    ...fa.latency.body,
    ``,
    fa.latency.note,
    ``,
    `</details>`,
    ``,
    `> هشدار فقط بهت می‌گه شرطی برقرار شده؛ خودش پیشنهاد خرید یا فروش نیست. قبل از تصمیم، شرایط بازار و برنامهٔ معاملاتی‌ات رو بررسی کن.`,
    ``,
    `| بخش | یک خط |`,
    `|:--|:--|`,
  ];
  for (const t of HELP_TOPICS) lines.push(`| ${t.label} | ${t.oneLiner} |`);
  lines.push(
    ``,
    buttonRows([
      HELP_TOPICS.slice(0, 2).map((t) => ({ label: t.label, data: `help:${t.id}` })),
      HELP_TOPICS.slice(2, 4).map((t) => ({ label: t.label, data: `help:${t.id}` })),
      HELP_TOPICS.slice(4, 6).map((t) => ({ label: t.label, data: `help:${t.id}` })),
      [...HELP_TOPICS.slice(6).map((t) => ({ label: t.label, data: `help:${t.id}` }))],
      navRows[0],
    ])
  );
  return lines.join("\n");
}

export function helpTopicMd(id: string): string {
  const body = helpTopicTexts[id] ?? "";
  return `${body}\n\n${buttonRows(navRows)}`;
}

/** متن هر بخش — برداشت‌شده از docs/USAGE.fa.md */
