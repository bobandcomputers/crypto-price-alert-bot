import type { Composer, Context } from "grammy";
import { canUse, ownerId, setAccess, telegramId } from "./access.ts";
import { aiStatus } from "./ai/status.ts";
import { rtlFix } from "./format.ts";
import { Keys } from "./keyboards.ts";
import type { Env } from "./types.ts";

export const ownerCommands = [
  { command: "allow", description: "دادن دسترسی به یک کاربر" },
  { command: "allowed", description: "فهرست کاربران مجاز" },
  { command: "revoke", description: "قطع دسترسی و اعلان‌های یک کاربر" },
  { command: "aistatus", description: "وضعیت مدل‌ها، مصرف و سهمیهٔ تحلیل" },
];

const GRANT = 1, REVOKE = 2;
const cancel = "بازگشت به منوی اصلی";

async function change(ctx: Context, env: Env, target: number, grant: boolean) {
  const owner = ownerId(env);
  if (!target || target === owner) {
    await ctx.reply(target === owner ? "دسترسی صاحب ربات همیشه فعال است." : "شناسهٔ عددی تلگرام را بفرست. برای دیدن شناسه از /myid استفاده کن.",
      { reply_markup: Keys.physicalMain() });
    return;
  }
  await setAccess(env, ctx.from!.id, target, grant);
  const text = grant ? `کاربر ${target} دسترسی دارد. از او بخواه در گفت‌وگوی خصوصی با ربات /start را بفرستد.` :
    `دسترسی کاربر ${target} قطع شد. رصد و پیگیری کارت‌های او هم متوقف شد.`;
  await ctx.reply(rtlFix(text), { reply_markup: Keys.physicalMain() });
}

async function replyLines(ctx: Context, sections: string[]) {
  let page = "";
  for (const section of sections) {
    if (page && page.length + section.length > 3700) {
      await ctx.reply(rtlFix(page));
      page = "";
    }
    page += (page ? "\n\n" : "") + section;
  }
  if (page) await ctx.reply(rtlFix(page));
}

export function registerPrivate<C extends Context>(bot: Composer<C>, env: Env) {
  bot.use(async (ctx, next) => {
    if (!ctx.from || ctx.from.is_bot || ctx.chat?.type !== "private" || ctx.from.id !== ctx.chat.id ||
        (!ctx.message && !ctx.callbackQuery?.message)) return;
    await next();
  });

  bot.command("myid", async ctx => {
    await ctx.reply(`شناسهٔ تلگرام تو\n${ctx.from!.id}`);
  });

  bot.use(async (ctx, next) => {
    if (await canUse(env, ctx.from!.id)) return next();
    if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: "این ربات خصوصی است." });
    else if (ctx.hasCommand("start")) await ctx.reply("این ربات خصوصی است. با /myid شناسه‌ات را بگیر و برای صاحب ربات بفرست.");
  });

  const admin = bot.filter(ctx => ctx.from?.id === ownerId(env));
  admin.command(["allow", "revoke"], async ctx => {
    const grant = ctx.hasCommand("allow");
    if (ctx.match) return change(ctx, env, telegramId(ctx.match), grant);
    const action = grant ? "دادن دسترسی" : "قطع دسترسی";
    await ctx.reply(`برای ${action}، یک نفر را انتخاب کن یا شناسهٔ عددی او را بعد از دستور بفرست.`, {
      reply_markup: {
        keyboard: [[{ text: `انتخاب کاربر برای ${action}`, request_users: {
          request_id: grant ? GRANT : REVOKE, user_is_bot: false, max_quantity: 1,
        } }], [{ text: cancel }]],
        resize_keyboard: true, one_time_keyboard: true,
      },
    });
  });
  admin.hears(cancel, async ctx => { await ctx.reply("منوی اصلی", { reply_markup: Keys.physicalMain() }); });
  admin.on("message:users_shared", async ctx => {
    const { request_id, users } = ctx.message.users_shared;
    if ((request_id === GRANT || request_id === REVOKE) && users.length === 1) {
      await change(ctx, env, users[0].user_id, request_id === GRANT);
    }
  });
  admin.command("allowed", async ctx => {
    const { results } = await env.DB.prepare(`SELECT a.tg_id, u.username FROM bot_access a
      LEFT JOIN users u USING(tg_id) WHERE owner_id=?1 ORDER BY granted_at`)
      .bind(ownerId(env)).all<{ tg_id: number; username: string | null }>();
    await replyLines(ctx, [results.length ? "کاربران مجاز" : "فقط خودت به ربات دسترسی داری.",
      ...results.map(u => `${u.tg_id}${u.username ? ` @${u.username}` : ""}`)]);
  });
  admin.command("aistatus", async ctx => {
    await ctx.replyWithChatAction("typing").catch(() => {});
    const sections = await aiStatus(env).catch(() => ["وضعیت تحلیل در دسترس نیست. اتصال و جدول‌های D1 را بررسی کن."]);
    await replyLines(ctx, sections);
  });
  bot.command(ownerCommands.map(c => c.command), async ctx => { await ctx.reply("فقط صاحب ربات به این دستور دسترسی دارد."); });
  bot.on("message:users_shared", () => {});
}
