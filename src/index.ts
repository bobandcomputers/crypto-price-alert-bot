import type { Env } from "./types.ts";
import { ownerId } from "./access.ts";
import { initBot } from "./bot.ts";
import { runSrTick, srSnapshot, renderSrPanelChart } from "./sr/engine.ts";
import { runConsTick } from "./cons/engine.ts";
import { runWyTick, wyDebugState } from "./wy/engine.ts";
import { runPatternTick, ptDebugState } from "./patterns/engine.ts";
import { pendingEvents } from "./sr/state.ts";
import { registerCommandDescriptions } from "./bot_meta.ts";
import { runScan } from "./scan.ts";
import { runScoutTick } from "./ai/engine.ts";
import { resolveSymbol, tickerPrice, klines, stats24h } from "./market/kucoin.ts";
import { renderCandleChart } from "./market/chart.ts";
import { ma as computeMa } from "./indicators/ma.ts";
import { DEFAULTS } from "./defaults.ts";
import { activeAlertsAll, claimAlertFire } from "./db.ts";
import { evalPriceAlert } from "./detectors/price.ts";
import { dispatchAlert } from "./alerts/dispatch.ts";
import { Api } from "grammy";

const WEBHOOK_PATH_DEFAULT = "/webhook";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    // سلامت
    if (path === "/healthz") return new Response("ok");
    if (!env.WEBHOOK_SECRET?.trim()) return new Response("unconfigured", { status: 503 });
    const webhookPath = env.WEBHOOK_PATH || WEBHOOK_PATH_DEFAULT;

    // عیب‌یابی منبع داده: GET /debug/symbol?symbol=BTC&tf=4h&key=SECRET
    if (path === "/debug/symbol") {
      if (url.searchParams.get("key") !== env.WEBHOOK_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      const q = url.searchParams.get("symbol") ?? "BTC";
      const tf = url.searchParams.get("tf") ?? "4h";
      const out: Record<string, unknown> = {};
      try {
        const sym = await resolveSymbol(env, q);
        out.resolved = sym;
        if (sym) {
          out.price = await tickerPrice(env, sym);
          const ks = await klines(env, sym, tf, 210);
          out.klines = { count: ks.length, last: ks[ks.length - 1] };
          if (url.searchParams.get("full") === "1") {
            try {
              out.stats = await stats24h(env, sym);
            } catch (err) {
              out.statsError = err instanceof Error ? err.message : String(err);
            }
            try {
              const drawn = ks.slice(-DEFAULTS.chart.candles);
              const maSeries = computeMa("ema", ks.map((k) => k.close), 200).slice(-DEFAULTS.chart.candles);
              const png = await renderCandleChart(drawn, {
                symbol: `${sym}/USDT`,
                interval: tf.toUpperCase(),
                maSeries,
                maLabel: "EMA(200)",
              });
              out.render = { ok: true, bytes: png.byteLength };
            } catch (err) {
              out.renderError = err instanceof Error ? `${err.message}` : String(err);
            }
          }
        }
      } catch (err) {
        out.error = err instanceof Error ? err.message : String(err);
      }
      return new Response(JSON.stringify(out, null, 2), {
        headers: { "content-type": "application/json" },
      });
    }

    // پیش‌نمایشِ چارتِ ناحیه‌ها: GET /debug/srchart?sym=BTC&key=SECRET — PNG
    if (path === "/debug/srchart") {
      if (url.searchParams.get("key") !== env.WEBHOOK_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      const q = (url.searchParams.get("sym") ?? "BTC").toUpperCase();
      const snap = await srSnapshot(env, q);
      if (!snap) return new Response(`no data for ${q}`, { status: 404 });
      const png = await renderSrPanelChart(env, snap).catch(() => null);
      if (!png) return new Response("render failed (text-only fallback)", { status: 502 });
      return new Response(png as unknown as BodyInit, {
        headers: { "content-type": "image/png", "cache-control": "no-store" },
      });
    }
    // عیب‌یابیِ موتورِ S/R: GET /debug/sr?sym=BTC&key=SECRET — تحلیلِ تازه + مناطقِ رتبه‌دار
    if (path === "/debug/sr") {
      if (url.searchParams.get("key") !== env.WEBHOOK_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      const q = (url.searchParams.get("sym") ?? "BTC").toUpperCase();
      const out: Record<string, unknown> = {};
      try {
        const snap = await srSnapshot(env, q);
        if (!snap) {
          out.error = `no data for ${q}`;
        } else {
          out.symbol = snap.symbol;
          out.ath = snap.ath;
          out.atl = snap.atl;
          out.coverage = new Date(snap.coverage).toISOString().slice(0, 10);
          out.zones = snap.tfs.map((t) => ({
            tf: t.tf,
            atr: Math.round(t.atr * 100) / 100,
            earliest: t.earliest,
            zones: t.zones
              .slice()
              .sort((a, b) => b.score - a.score)
              .map((z) => ({
                id: z.zone_id,
                role: z.role,
                lower: Math.round(z.lower * 100) / 100,
                upper: Math.round(z.upper * 100) / 100,
                score: z.score,
                reactions: z.reactions.length,
                lifecycle: z.lifecycle,
                prior_role: z.prior_role,
                broken_dir: z.broken_dir,
              })),
          }));
          const srP = await pendingEvents(env, 6);
          out.pending = srP.map((p) => p.k);
        }
      } catch (err) {
        out.error = err instanceof Error ? err.message : String(err);
      }
      return new Response(JSON.stringify(out, null, 2), {
        headers: { "content-type": "application/json" },
      });
    }

    // عیب‌یابیِ موتورِ فازبندیِ حجمی: GET /debug/wy?sym=BTC&key=SECRET — وضعیتِ جعبه/فاز در هر تایم‌فریم
    if (path === "/debug/wy") {
      if (url.searchParams.get("key") !== env.WEBHOOK_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      const q = (url.searchParams.get("sym") ?? "BTC").toUpperCase();
      const out = await wyDebugState(env, q).catch((err: unknown) => ({
        error: err instanceof Error ? err.message : String(err),
      }));
      return new Response(JSON.stringify(out, null, 2), {
        headers: { "content-type": "application/json" },
      });
    }

    // عیب‌یابیِ موتورِ الگوهای کندل: GET /debug/patterns?sym=BTC&key=SECRET — نشانگرِ پردازش در هر تایم‌فریم
    if (path === "/debug/patterns") {
      if (url.searchParams.get("key") !== env.WEBHOOK_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      const q = (url.searchParams.get("sym") ?? "BTC").toUpperCase();
      const out = await ptDebugState(env, q).catch((err: unknown) => ({
        error: err instanceof Error ? err.message : String(err),
      }));
      return new Response(JSON.stringify(out, null, 2), {
        headers: { "content-type": "application/json" },
      });
    }

    // عیب‌یابی موتور هشدار: GET /debug/scan?key=SECRET — اسکن یک‌باره با جزئیات
    if (path === "/debug/scan") {
      if (url.searchParams.get("key") !== env.WEBHOOK_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      if (env.LEGACY_MUTED === "1") return Response.json({ muted: true });
      const out: Record<string, unknown> = {};
      const steps: string[] = [];
      try {
        const alerts = await activeAlertsAll(env);
        steps.push(`alerts found: ${alerts.length}`);
        out.alerts = alerts.map((a) => ({ id: a.id, type: a.type, sym: a.symbol, dir: a.direction, t: a.target }));
        const symbols = [...new Set(alerts.map((a) => a.symbol))];
        for (const sym of symbols) {
          try {
            const price = await tickerPrice(env, sym);
            steps.push(`${sym} price=${price}`);
            out[`${sym}_price`] = price;
            out[`${sym}_hits`] = alerts
              .filter((a) => a.symbol === sym && a.type === "price")
              .map((a) => ({ id: a.id, hit: !!evalPriceAlert(a, price) }));
          } catch (err) {
            steps.push(`${sym} price FAILED: ${err instanceof Error ? err.message : err}`);
          }
        }
        const firstPriceHit = alerts.find((a) => a.type === "price" && a.symbol in (out as object) && evalPriceAlert(a, out[`${a.symbol}_price`] as number));
        if (firstPriceHit) {
          steps.push(`claiming alert ${firstPriceHit.id}...`);
          const claimed = await claimAlertFire(env, firstPriceHit.id);
          out.fire_test = claimed ? {
            claimed,
            notify: await dispatchAlert(env, new Api(env.BOT_TOKEN), firstPriceHit, {
              price: out[`${firstPriceHit.symbol}_price`] as number,
            })
              .then(() => "sent")
              .catch((e: unknown) => `FAILED: ${e instanceof Error ? e.message : e}`),
          } : { claimed };
        } else {
          steps.push("no price alert currently triggered");
        }
      } catch (err) {
        out.fatal = err instanceof Error ? err.message : String(err);
      }
      out.steps = steps;
      return new Response(JSON.stringify(out, null, 2), { headers: { "content-type": "application/json" } });
    }

    // اجرای واقعیِ موتور کرون: GET /debug/runcron?key=SECRET
    if (path === "/debug/runcron") {
      if (url.searchParams.get("key") !== env.WEBHOOK_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      if (env.LEGACY_MUTED === "1") return Response.json({ muted: true });
      try {
        const summary = await runScan(env);
        return new Response(JSON.stringify(summary, null, 2), {
          headers: { "content-type": "application/json" },
        });
      } catch (err) {
        return new Response(
          JSON.stringify({ fatal: err instanceof Error ? err.message : String(err) }, null, 2),
          { status: 500, headers: { "content-type": "application/json" } }
        );
      }
    }

    // یک تیکِ کانسولیدیشنِ خودکار: GET /debug/constick?key=SECRET
    if (path === "/debug/constick") {
      if (url.searchParams.get("key") !== env.WEBHOOK_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      if (env.LEGACY_MUTED === "1") return Response.json({ muted: true });
      try {
        await runConsTick(env);
        return new Response(JSON.stringify({ ok: true }, null, 2), {
          headers: { "content-type": "application/json" },
        });
      } catch (err) {
        return new Response(
          JSON.stringify({ fatal: err instanceof Error ? err.message : String(err) }, null, 2),
          { status: 500, headers: { "content-type": "application/json" } }
        );
      }
    }

    // ثبت وب‌هوک: GET /init?key=WEBHOOK_SECRET
    if (path === "/init") {
      if (url.searchParams.get("key") !== env.WEBHOOK_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      const hook = `https://${url.host}${webhookPath}`;
      const res = await fetch(
        `https://api.telegram.org/bot${env.BOT_TOKEN}/setWebhook`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            url: hook,
            secret_token: env.WEBHOOK_SECRET,
            allowed_updates: ["message", "callback_query"],
            drop_pending_updates: true,
          }),
        }
      );
      const bot = await initBot(env);
      // ثبت فهرست دستورها برای منوی «/» — بی‌درنگ و بدون اتکا به آپدیت بعدی
      await registerCommandDescriptions(bot, env).catch((e) =>
        console.error("setMyCommands failed:", e instanceof Error ? e.message : e)
      );
      return new Response(await res.text(), { status: res.status });
    }

    // آپدیت‌های تلگرام — مسیر وب‌هوک (root یا مسیر اختصاصی)
    if (request.method === "POST" && (path === webhookPath || path === "/")) {
      const secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
      if (secret !== env.WEBHOOK_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      const update = (await request.json()) as Record<string, unknown>;
      ctx.waitUntil(handleUpdate(env, update));
      return new Response("ok");
    }

    return new Response("not found", { status: 404 });
  },

  scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext) {
    if (!ownerId(env)) return;
    ctx.waitUntil(runScoutTick(env, event.scheduledTime).catch((err) => console.error("scout tick failed:", err)));
    if (env.LEGACY_MUTED === "1") return;
    ctx.waitUntil(runScan(env).catch((err) => console.error("scan failed:", err)));
    ctx.waitUntil(runSrTick(env).catch((err) => console.error("sr tick failed:", err)));
    ctx.waitUntil(runConsTick(env).catch((err) => console.error("cons tick failed:", err)));
    ctx.waitUntil(runWyTick(env).catch((err) => console.error("wy tick failed:", err)));
    ctx.waitUntil(runPatternTick(env).catch((err) => console.error("pt tick failed:", err)));
  },
};

let commandsRegistered = false;

async function handleUpdate(env: Env, update: Record<string, unknown>): Promise<void> {
  try {
    const bot = await initBot(env);
    if (!commandsRegistered) {
      commandsRegistered = true;
      // توضیح دستورها فقط یک‌بار در حیات isolate
      await registerCommandDescriptions(bot, env).catch((e) =>
        console.error("setMyCommands failed:", e instanceof Error ? e.message : e)
      );
    }
    await bot.handleUpdate(update as never);
  } catch (err) {
    console.error("update handling failed:", err instanceof Error ? err.message : err);
  }
}
