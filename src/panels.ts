import { priceFa, priceEn, toFa, moveMark, pctShort, rtlFix } from "./format.ts";
import { fa, srRole } from "./texts/fa.ts";
import type { AlertRow } from "./db.ts";
import { priceTargetDescription, describeAlert } from "./alerts/rich.ts";
import { alertDesc } from "./texts/fa.ts";
import { USER_TIMEFRAMES } from "./defaults.ts";
import { CHART_THEME_LABELS, chartThemeLabel } from "./market/themes.ts";
import { buttonRows, QUICK_COINS, type Btn } from "./richbtn.ts";

/**
 * سازنده‌ی پنل‌های Rich — همه‌ی دکمه‌های داخل پیام با <tg-button-row>.
 * پنل‌های قابل‌ویرایش (واچ‌لیست/تنظیمات/مرکز کنترل) با editRich بازتاب داده می‌شوند.
 */

export { buttonRows, QUICK_COINS };
export type { Btn };

// ---------- بخش‌ها ----------

export function sectionPriceMd(): string {
  return (
    fa.panels.secPriceHeader + fa.sections.price + `\n\n` +
    buttonRows([[{ label: fa.panels.wizChartStartBtn, data: `wiz:chart`, style: "primary" }]]) + `\n\n` +
    buttonRows([QUICK_COINS.slice(0, 3).map((c) => ({ label: `📊 ${c}`, data: `chan:${c}` })), QUICK_COINS.slice(3).map((c) => ({ label: `📊 ${c}`, data: `chan:${c}` }))])
  );
}

export function sectionAlertMd(): string {
  return (
    fa.panels.secAlertHeader + fa.sections.alert + `\n\n` +
    buttonRows([[{ label: fa.panels.mafStartBtn, data: `wiz:palert`, style: "primary" }]]) + `\n\n` +
    buttonRows([
      [
        { label: fa.panels.qaUp("BTC"), data: `qa:pu:BTC`, style: "success" },
        { label: fa.panels.qaDn("BTC"), data: `qa:pd:BTC`, style: "danger" },
      ],
      [
        { label: fa.panels.qaUp("ETH"), data: `qa:pu:ETH`, style: "success" },
        { label: fa.panels.qaDn("ETH"), data: `qa:pd:ETH`, style: "danger" },
      ],
      [
        { label: fa.panels.qaUpSol, data: `qa:pu:SOL`, style: "success" },
        { label: fa.panels.qaUpWL, data: `qa:pu:WL` },
      ],
    ])
  );
}

/** وضعیتِ لحظه‌ایِ کانسولیدیشن برای پنلِ تثبیت — رصدِ خودکار + هشدارهای دستیِ در انتظار */
export interface ConsPanelStatus {
  /** کوین‌هایی که رصدِ خودکار همین حالا «در تثبیت» می‌بیند */
  auto: Array<{ symbol: string; tf: string; low: number; high: number }>;
  /** هشدارهای دستیِ تثبیت که هنوز فایر نشده‌اند */
  manual: string[];
  /** رصدِ خودکار برای این کاربر روشن است؟ */
  autoOn: boolean;
}

/** بلوکِ «وضعیتِ فعلی» — کدام کوین‌ها الان در تثبیت‌اند و کدام هشدار دستی منتظر است */
function consStatusBlock(status: ConsPanelStatus): string {
  const lines: string[] = [fa.panels.consStatusHead, ``];
  if (status.auto.length > 0) {
    lines.push(fa.panels.consAutoHead);
    for (const a of status.auto) {
      lines.push(fa.panels.consAutoRow(a.symbol, toFa(a.tf), priceFa(a.low), priceFa(a.high)));
    }
  } else {
    lines.push(status.autoOn ? fa.panels.consAutoEmpty : fa.panels.consAutoOff);
  }
  lines.push(status.manual.length > 0 ? fa.panels.consManualRow([...new Set(status.manual)].join(" · ")) : fa.panels.consManualEmpty);
  lines.push(``, fa.panels.consChipLegend);
  return lines.join("\n");
}

export function sectionConsMd(status?: ConsPanelStatus): string {
  const active = new Set((status?.auto ?? []).map((a) => a.symbol));
  const chip = (c: string) => (active.has(c) ? { label: `📦 ${c} 🟡`, data: `qcons:${c}`, style: "primary" as const } : { label: `📦 ${c}`, data: `qcons:${c}` });
  return (
    fa.panels.secConsHeader + fa.sections.consolidation + `\n\n` +
    (status ? consStatusBlock(status) + `\n\n` : "") +
    buttonRows([[{ label: fa.panels.mafStartBtn, data: `wiz:cons`, style: "primary" }]]) + `\n\n` +
    buttonRows([
      QUICK_COINS.slice(0, 3).map(chip),
      [...QUICK_COINS.slice(3, 5).map(chip), { label: fa.panels.qaConsWL, data: `qcons:WL` }],
    ])
  );
}

export function sectionMaMd(): string {
  return (
    fa.panels.secMaHeader + fa.sections.ma + `\n\n` +
    buttonRows([[{ label: fa.panels.mafStartBtn, data: `wiz:ma`, style: "primary" }]]) + `\n\n` +
    buttonRows([
      [
        { label: fa.panels.maUp("BTC"), data: `qma:up:BTC`, style: "success" },
        { label: fa.panels.maUp("ETH"), data: `qma:up:ETH`, style: "success" },
      ],
      [
        { label: fa.panels.maDn("SOL"), data: `qma:dn:SOL`, style: "danger" },
        { label: fa.panels.maDn("XRP"), data: `qma:dn:XRP`, style: "danger" },
      ],
      [{ label: fa.panels.maUpWL, data: `qma:up:WL` }, { label: fa.panels.maDnWL, data: `qma:dn:WL` }],
      [{ label: fa.panels.maTouch("BTC"), data: `qma:t:BTC`, style: "primary" }, { label: fa.panels.maTouchEth, data: `qma:t:ETH` }],
      [{ label: fa.panels.maTouchWL, data: `qma:t:WL` }],
    ])
  );
}

// ---------- هاب‌ها — دروازه‌های مرکزیِ ربات ----------

/** ناوبریِ یکنواختِ پایینِ پنل‌ها — «منوی اصلی» = هابِ مرکز */
export function navHomeMd(): string {
  return buttonRows([[{ label: `🏠 ${fa.kb.home}`, data: `hub:home` }]]);
}

/** هابِ مرکز — از «🏠 منوی اصلی» همه‌ی پنل‌ها باز می‌شود؛ هر بخش یک دکمه */
export function hubHomeMd(): string {
  return (
    fa.panels.hubTitle + `\n\n` +
    fa.panels.hubIntro + `\n\n` +
    buttonRows([
      [
        { label: fa.panels.hubBtnPrice, data: `hub:price` },
        { label: fa.panels.hubBtnMyAlerts, data: `hub:al` },
      ],
      [
        { label: fa.panels.hubBtnQa, data: `hub:al:price` },
        { label: fa.panels.hubBtnQcons, data: `hub:al:cons` },
      ],
      [
        { label: fa.panels.hubBtnQma, data: `hub:al:ma` },
        { label: fa.panels.hubBtnRisk, data: `wiz:risk` },
      ],
      [
        { label: fa.panels.hubBtnLev, data: `wiz:lev` },
        { label: fa.panels.hubBtnSr, data: `hub:sr` },
      ],
      [
        { label: fa.panels.hubBtnWl, data: `hub:wl` },
        { label: fa.panels.hubBtnScout, data: `hub:scout` },
      ],
      [{ label: fa.panels.hubBtnSet, data: `set:menu` }],
      [{ label: fa.panels.hubBtnHelp, data: `help:root` }],
    ])
  );
}

/** هابِ قیمت — نمادِ خام یا کوین‌های سریع */
export function hubPriceMd(): string {
  return (
    fa.panels.hubPriceTitle + `\n\n` +
    fa.panels.hubPriceIntro + `\n\n` +
    buttonRows([
      QUICK_COINS.slice(0, 3).map((c) => ({ label: `📊 ${c}`, data: `chan:${c}` })),
      QUICK_COINS.slice(3).map((c) => ({ label: `📊 ${c}`, data: `chan:${c}` })),
    ]) + `\n\n` +
    buttonRows([[{ label: fa.panels.wizChartStartBtn, data: `wiz:chart`, style: "primary" }]]) + `\n\n` +
    buttonRows([[{ label: fa.panels.btnPricesWl, data: `prices:all`, style: "primary" }]]) + `\n\n` +
    navHomeMd()
  );
}

/** بخشِ «هشدارهای من» — فقط مدیریتِ هشدارهای موجود، بدونِ سازنده‌های سریع */
export function myAlertsMd(alerts: AlertRow[]): string {
  return alertsPanelMd(alerts).md + `\n\n` + navHomeMd();
}

/** بخش‌های سازندهٔ سریع — هر کدام پنلِ مستقلِ خودشان */
export function quickPriceMd(): string {
  return sectionAlertMd() + `\n\n` + navHomeMd();
}

export function quickConsMd(status?: ConsPanelStatus): string {
  return sectionConsMd(status) + `\n\n` + navHomeMd();
}

export function quickMaMd(): string {
  return sectionMaMd() + `\n\n` + navHomeMd();
}

/** هابِ نواحی — نقشه + موقعیت برای نمادهای واچ‌لیست */
export function hubSrMd(symbols: string[]): string {
  const wizRow = buttonRows([[{ label: fa.panels.wizStartBtn, data: `wiz:sr`, style: "primary" }]]);
  if (symbols.length === 0) return fa.panels.hubSrTitle + `\n\n` + fa.panels.hubSrEmpty + `\n\n` + wizRow + `\n\n` + navHomeMd();
  const rows: Btn[][] = symbols.slice(0, 5).map((s) => [
    { label: fa.panels.btnMap(s), data: `srp:${s}` },
    { label: fa.panels.btnWhere, data: `where:${s}` },
  ]);
  return (
    fa.panels.hubSrTitle + `\n\n` +
    fa.panels.hubSrIntro + `\n\n` +
    wizRow + `\n\n` +
    buttonRows(rows) + `\n\n` +
    navHomeMd()
  );
}

// ---------- سیگنال اوتومات — پنلِ بخش ----------

/** پنلِ /scout — کلیدِ روشن/خاموش + فهرستِ کوین‌های خودِ بخش (مستقل از واچ‌لیست) */
export function scoutPanelMd(enabled: boolean, symbols: string[], lastScan?: string): string {
  const list = [...new Set(symbols.map((s) => s.toUpperCase()))];
  const status = enabled ? fa.scout.panelOn : fa.scout.panelOff;
  const body =
    list.length > 0
      ? list.map((s, i) => `${toFa(String(i + 1))}. **${s}**`).join("\n")
      : fa.scout.empty;
  const delRows: Btn[][] = [];
  for (let i = 0; i < list.length; i += 3) {
    delRows.push(list.slice(i, i + 3).map(s => ({ label: `❌ ${s}`, data: `scout:del:${s}`, style: "danger" })));
  }
  const addRows: Btn[][] = QUICK_COINS.filter((c) => !list.includes(c))
    .slice(0, 6)
    .map((c) => [{ label: `✅ ${c}`, data: `scout:add:${c}` }]);
  const toggle = [
    { label: enabled ? fa.scout.toggleOff : fa.scout.toggleOn, data: `scout:toggle`, style: "primary" as const },
  ];
  return (
    fa.scout.panelTitle + `\n\n` +
    fa.scout.panelIntro + `\n\n` +
    status + `\n` +
    (lastScan || body) + `\n\n` +
    fa.scout.panelFoot + `\n\n` +
    buttonRows([toggle, ...delRows, ...addRows]) + `\n\n` +
    navHomeMd()
  );
}

// ---------- «ما کجاییم؟» — پنلِ موقعیتِ قیمت ----------

/** پنلِ /where — وضعیتِ لحظه‌ای: داخلِ کدام منطقه و فاصله تا سدها */
export function wherePanelMd(res: WhereResult): string {
  const lines: string[] = [
    fa.panels.whereTitle(res.symbol),
    ``,
    fa.panels.wherePrice(priceFa(res.price)),
    ``,
    fa.panels.whereTableHead,
    `|:--|:--|:--|:--|`,
  ];
  for (const r of res.rows) {
    let status: string;
    if (r.inside) {
      const eff = effectiveRole(r.inside);
      const tag =
        r.inside.lifecycle === "pending_reversal"
          ? fa.panels.tagPending
          : r.inside.broken_dir
            ? fa.panels.tagBroken
            : "";
      status = fa.panels.whereInside(eff === "support" ? srRole.support : srRole.resistance, priceFa(r.inside.lower), priceFa(r.inside.upper), tag);
    } else if (r.supportBelow && r.resistanceAbove) {
      status = fa.panels.stBetween;
    } else if (r.resistanceAbove) {
      status = fa.panels.stNoSupport;
    } else if (r.supportBelow) {
      status = fa.panels.stNoResist;
    } else {
      status = fa.panels.stNone;
    }
    const sup = r.supportBelow
      ? fa.panels.whereSup(priceFa(r.supportBelow.upper), pctShort(r.suppBelowDistPct ?? 0))
      : "—";
    const resz = r.resistanceAbove
      ? fa.panels.whereRes(priceFa(r.resistanceAbove.lower), pctShort(r.resistAboveDistPct ?? 0))
      : "—";
    lines.push(`| ${toFa(r.tf)} | ${status} | ${sup} | ${resz} |`);
  }
  lines.push(
    ``,
    fa.panels.whereLegend,
    fa.panels.whereTagHelp,
    ``,
    fa.panels.whereFoot(res.symbol)
  );
  return (
    lines.join("\n") +
    `\n\n` +
    buttonRows([
      [{ label: fa.panels.btnChart(res.symbol), data: `chan:${res.symbol}` }],
      [{ label: fa.panels.btnMap(res.symbol), data: `srp:${res.symbol}` }],
      [{ label: fa.panels.btnColorGuide, data: `help:colors` }],
    ]) +
    `\n\n` +
    navHomeMd()
  );
}

// ---------- واچ‌لیست ----------

export function watchlistMd(listArg: string[]): string {
  // خودِ لیست هم ضدِ تکرار (دفاعی) — و پیشنهادها فقط کوین‌هایی که هنوز وارد نیستند
  const list = [...new Set(listArg.map((s) => s.toUpperCase()))];
  const suggestions = QUICK_COINS.filter((c) => !list.includes(c));
  const body =
    list.length > 0
      ? list.map((s, i) => fa.watchlist.item(i, s)).join("\n") + `\n\n` + fa.watchlist.tip
      : fa.watchlist.addTip;
  const delRows: Btn[][] =
    list.length > 0
      ? [
          list.slice(0, 3).map((s) => ({ label: `❌ ${s}`, data: `wl:del:${s}`, style: "danger" as const })),
          list
            .slice(3, 8)
            .concat(list.length > 8 ? ["…"] : [])
            .filter((s) => s !== "…")
            .map((s) => ({ label: `❌ ${s}`, data: `wl:del:${s}`, style: "danger" as const })),
        ].filter((r) => r.length > 0)
      : [];
  // پیشنهادِ افزودن فقط برای کوین‌هایی که در لیست نیستند — BTC که وارد شده دوباره پیشنهاد نمی‌شود
  const addRows: Btn[][] = suggestions.length
    ? [
        suggestions.slice(0, 3).map((c) => ({ label: `✅ ${c}`, data: `wl:add:${c}` })),
        suggestions.slice(3).map((c) => ({ label: `✅ ${c}`, data: `wl:add:${c}` })),
      ].filter((r) => r.length > 0)
    : [];
  return (
    fa.watchlist.title(list) + body + `\n\n` + buttonRows([...delRows, ...addRows]) + `\n\n` + navHomeMd()
  );
}

// ---------- موتورِ S/R — پنلِ نقشه‌ی حمایت/مقاومت ----------

import type { SrSymbolResult, WhereResult } from "./sr/engine.ts";
import { srLifecycleFa, SR_CATEGORIES, SR_TFS } from "./sr/engine.ts";
import { effectiveRole } from "./sr/core.ts";
import type { SrPrefs } from "./sr/state.ts";

/** پنلِ ترجیحاتِ سیگنال‌های S/R — کلیدِ روشن/خاموش + انتخابِ دسته‌ها + تایم‌فریم‌های قوانینِ منطقه‌ای */
export function srPrefsPanelMd(p: SrPrefs): string {
  const on = (id: string) => p.types === "all" || p.types.includes(id);
  const tfOn = (tf: string) => p.tfs === "all" || p.tfs.includes(tf);
  const lines: string[] = [
    fa.panels.srSigTitle,
    p.enabled
      ? fa.panels.srSigOn
      : fa.panels.srSigOff,
    ``,
    fa.panels.srSigTableHead,
    `|:--|:--|`,
  ];
  for (const c of SR_CATEGORIES) {
    lines.push(`| ${c.label} | ${on(c.id) ? fa.panels.srOn : fa.panels.srOff} |`);
  }
  lines.push(``, fa.panels.srSigTfHead, ``, fa.panels.srSigTfTableHead, `|:--|:--|`);
  for (const tf of SR_TFS) {
    lines.push(`| ${toFa(tf)} | ${tfOn(tf) ? fa.panels.srOn : fa.panels.srOff} |`);
  }
  lines.push(
    ``,
    fa.panels.srSigFoot1,
    fa.panels.srSigFoot2
  );
  const catRows: Array<Array<{ label: string; data: string }>> = [];
  for (let i = 0; i < SR_CATEGORIES.length; i += 2) {
    catRows.push(
      SR_CATEGORIES.slice(i, i + 2).map((c) => ({
        label: on(c.id) ? fa.panels.catOn(c.label) : fa.panels.catOff(c.label),
        data: `set:src:${c.id}`,
      }))
    );
  }
  const tfRows: Array<Array<{ label: string; data: string }>> = [];
  for (let i = 0; i < SR_TFS.length; i += 2) {
    tfRows.push(
      [...SR_TFS].slice(i, i + 2).map((tf) => ({
        label: tfOn(tf) ? fa.panels.tfOn(toFa(tf)) : fa.panels.tfOff(toFa(tf)),
        data: `set:srtf:${tf}`,
      }))
    );
  }
  return (
    lines.join("\n") +
    `\n\n` +
    buttonRows([
      [{ label: p.enabled ? fa.panels.btnSrAllOff : fa.panels.btnSrAllOn, data: "set:sron", style: "primary" }],
      ...catRows,
      ...tfRows,
      [{ label: fa.panels.btnSrAll, data: `set:srall` }],
      [{ label: `${fa.settings.back}`, data: `set:menu` }],
    ])
  );
}

/** پنلِ کاملِ یک نماد: سقف‌های تاریخی + همه‌ی مناطقِ معتبر رتبه‌بندی‌شده */
export function srPanelMd(res: SrSymbolResult): string {
  const lin = (r: { t: number; price: number }) => `![t](tg://time?unix=${Math.floor(r.t / 1000)}&format=ih)`;
  const lines: string[] = [
    fa.panels.mapTitle(res.symbol),
    "",
    fa.panels.athTableHead,
    `|:------|------------:|--------:|`,
    fa.panels.athRow(priceFa(res.ath.price), lin(res.ath)),
    fa.panels.atlRow(priceFa(res.atl.price), lin(res.atl)),
  ];
  for (const tf of res.tfs) {
    const zs = [...tf.zones].sort((a, b) => b.score - a.score).slice(0, 6);
    if (zs.length === 0) continue;
    lines.push(``, fa.panels.tfBlockHead(toFa(tf.tf)), ``, fa.panels.zoneTableHead, `|:--|:----|--:|--:|:--|`);
    for (const z of zs) {
      lines.push(
        fa.panels.zoneRow(effectiveRole(z) === "support" ? fa.panels.zoneSupport : fa.panels.zoneResist, priceFa(z.lower), priceFa(z.upper), toFa(String(z.score)), toFa(String(z.reactions.length)), srLifecycleFa(z.lifecycle))
      );
    }
  }
  lines.push(
    ``,
    fa.panels.mapFoot
  );
  return lines.join("\n") + `\n\n` + buttonRows([
    [{ label: fa.panels.btnWhere, data: `where:${res.symbol}`, style: "primary" }],
    [{ label: fa.panels.btnChart(res.symbol), data: `chan:${res.symbol}` }],
    [{ label: fa.panels.btnWlAdd(res.symbol), data: `wl:add:${res.symbol}` }],
  ]) + `\n\n` + navHomeMd();
}

// ---------- مرکز کنترل هشدارها ----------

function alertRowCells(a: AlertRow): string {
  switch (a.type) {
    case "ma":
      return a.params.mode === "touch"
        ? alertDesc.touchRow(`${(a.params.maType ?? "ema").toUpperCase()}(${toFa(String(a.params.maPeriod ?? 200))})`, toFa(a.tf))
        : describeAlert(a);
    default:
      return describeAlert(a);
  }
}

/** جدول + دکمه‌های یک گروه از هشدارها */
function alertsSectionMd(title: string, alerts: AlertRow[]): { md: string; ids: number[] } {
  if (alerts.length === 0) return { md: "", ids: [] };
  const groups: Btn[][] = [];
  let ids: number[] = [];
  const table = [
    fa.panels.alertsTableHead,
    `|:-----|:-----|:------|`,
    ...alerts.map((a) => `| **${a.symbol}** | ${alertRowCells(a)} | ${a.status === "paused" ? fa.alertsList.paused : fa.alertsList.active} |`),
  ].join("\n");
  ids = alerts.map((a) => a.id);
  for (const a of alerts) {
    groups.push([
      a.status === "paused"
        ? { label: fa.alertsList.resume, data: `act:resume:${a.id}`, style: "success" as const }
        : { label: fa.alertsList.pause, data: `act:pause:${a.id}` },
      { label: `${fa.alertsList.del} ${a.symbol}`, data: `act:del:${a.id}`, style: "danger" as const },
    ]);
  }
  return { md: `${title}\n\n${table}\n\n${buttonRows(groups)}`, ids };
}

export function alertsPanelMd(alerts: AlertRow[]): { md: string; trashTag: string | null } {
  const price = alerts.filter((a) => a.type === "price");
  const cons = alerts.filter((a) => a.type === "consolidation");
  const ma = alerts.filter((a) => a.type === "ma");
  const parts: string[] = [fa.alertsList.title];

  for (const [title, list] of [
    [fa.alertsList.secPrice, price],
    [fa.alertsList.secCons, cons],
    [fa.alertsList.secMa, ma],
  ] as Array<[string, AlertRow[]]>) {
    const sec = alertsSectionMd(title, list);
    if (sec.md) parts.push(sec.md);
  }
  if (parts.length === 1) return { md: fa.alertsList.empty, trashTag: null };

  const firstGroup = alerts.map((a) => a.group_tag).find(Boolean) ?? null;
  if (firstGroup) {
    parts.push(buttonRows([[{ label: fa.alertsList.groupTitle, data: `act:delg:${firstGroup}`, style: "danger" }]]));
  }
  parts.push(fa.alertsList.hint);
  return { md: parts.join("\n\n"), trashTag: firstGroup };
}

// ---------- قیمت واچ‌لیست ----------

export function pricesMd(rows: Array<{ sym: string; price: number; pct: number }>): string {
  const body = rows.length
    ? rows
        .map(
          (r) =>
            `| **${r.sym}** | \`${priceEn(r.price)}\` / ${priceFa(r.price)} | ${moveMark(r.pct)} ${pctShort(r.pct)} |`
        )
        .join("\n")
    : "";
  return (
    fa.rich.pricesTitle +
    `\n\n` + fa.panels.pricesTableHead +
    body +
    (rows.length ? "" : `\n\n${fa.rich.pricesEmpty}`)
  );
}

// ---------- تنظیمات ----------

export function settingsPanelMd(s: {
  tf: string;
  consolid_pct: number;
  consolid_hours: number;
  ma_type: string;
  ma_period: number;
  ma_tf: string;
  theme: string;
  sr_zones: number;
}): string {
  return (
    fa.settings.title(s) +
    `\n\n` +
    buttonRows([
      [
        { label: fa.panels.setRowTf(toFa(s.tf)), data: `set:tf` },
        { label: fa.panels.setRowConsWidth(priceFa(s.consolid_pct)), data: `set:crp` },
      ],
      [
        { label: fa.panels.setRowConsHours(priceFa(s.consolid_hours)), data: `set:cmin` },
        { label: fa.panels.setRowMaType(s.ma_type.toUpperCase()), data: `set:mat` },
      ],
      [
        { label: fa.panels.setRowMaPeriod(toFa(String(s.ma_period))), data: `set:map` },
        { label: fa.panels.setRowMaTf(toFa(s.ma_tf)), data: `set:mattf` },
      ],
      [
        { label: fa.panels.setRowTheme(chartThemeLabel(s.theme)), data: `set:theme` },
        { label: fa.panels.btnSrSignals, data: `set:srprefs` },
      ],
      [{ label: fa.panels.setRowSrZones(s.sr_zones ? fa.panels.onOff.on : fa.panels.onOff.off), data: `set:sz`, style: "primary" }],
      [{ label: fa.panels.btnAlertsCtl, data: `set:alerts`, style: "primary" }],
      [{ label: `🏠 ${fa.kb.home}`, data: `hub:home`, style: "primary" }],
    ])
  );
}

// ---------- کنترلِ هشدارها — کلیدِ هر نوعِ پیام ----------

import type { NotifyPrefs } from "./notify.ts";

/** پنلِ «🔔 کنترل هشدارها» — کلیدِ روشن/خاموشِ هر نوعِ پیام */
export function alertControlsPanelMd(p: NotifyPrefs, srEnabled: boolean): string {
  const state = (on: boolean) => (on ? `🟢 ${fa.panels.onOff.on}` : `⚪ ${fa.panels.onOff.off}`);
  const rows: Btn[][] = (["price", "cons", "maCross", "maTouch", "maVol", "consEnter", "consBreak", "wyAccum", "wyDist", "pattern"] as const).map((key) => [
    { label: `${fa.panels.ctlRows[key]}: ${state(p[key])}`, data: `set:np:${key}`, style: p[key] ? "primary" as const : undefined },
  ]);
  rows.push([
    { label: `${fa.panels.ctlRows.sr}: ${state(srEnabled)}`, data: `set:srmaster`, style: srEnabled ? "primary" as const : undefined },
  ]);
  rows.push([
    { label: fa.panels.ctlSrDetail, data: `set:srprefs` },
  ]);
  rows.push([
    { label: `⚙️ ${fa.kb.settings}`, data: `set:menu`, style: "primary" },
  ]);
  return fa.panels.ctlTitle + `\n\n` + fa.panels.ctlIntro + `\n\n` + buttonRows(rows) + `\n\n` + navHomeMd();
}

export function settingsPickerMd(key: string): string | null {
  type Opt = { label: string; val: string };
  let opts: Opt[] = [];
  let q = "";
  switch (key) {
    case "tf":
      opts = USER_TIMEFRAMES.map((t) => ({ label: toFa(t), val: t }));
      q = fa.settings.pickTf;
      break;
    case "mattf":
      opts = USER_TIMEFRAMES.map((t) => ({ label: toFa(t), val: t }));
      q = fa.settings.pickMaTf;
      break;
    case "crp":
      opts = [2, 3, 4, 5, 7, 10].map((n) => ({ label: fa.panels.optPct(priceFa(n)), val: String(n) }));
      q = fa.settings.pickConsolidPct;
      break;
    case "cmin":
      opts = [6, 8, 12, 24, 36, 48].map((n) => ({ label: fa.panels.optHours(priceFa(n)), val: String(n) }));
      q = fa.settings.pickConsolidHours;
      break;
    case "mat":
      opts = [
        { label: fa.panels.maTypeEma, val: "ema" },
        { label: fa.panels.maTypeSma, val: "sma" },
      ];
      q = fa.settings.pickMaType;
      break;
    case "map":
      opts = [20, 33, 50, 66, 100, 200, 365].map((n) => ({ label: toFa(String(n)), val: String(n) }));
      q = fa.settings.pickMaPeriod;
      break;
    case "theme":
      opts = (["dark", "night", "light"] as const).map((id) => ({ label: CHART_THEME_LABELS[id], val: id }));
      q = fa.settings.pickTheme;
      break;
    default:
      return null;
  }
  const rows: Btn[][] = [];
  for (let i = 0; i < opts.length; i += 3) rows.push(opts.slice(i, i + 3).map((o) => ({ label: o.label, data: `setv:${key}:${o.val}` })));
  if (key === "map") rows.push([{ label: fa.panels.btnMaManual, data: `set:maIn`, style: "primary" }]);
  rows.push([{ label: fa.settings.back, data: `set:menu`, style: "primary" }]);
  return q + `\n\n` + buttonRows(rows);
}
