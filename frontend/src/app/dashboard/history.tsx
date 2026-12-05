/* Panels that need history: Cost of living, Spending bridge and Money flow.
   All sums stay in integers or decimal strings; numbers are for coordinates only. */
import { useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent, ReactNode } from "react";
import { api } from "../../lib/api";
import { analyzeSpending, transactionAmount } from "../../lib/spendingAnalysis";
import type { SpendingAnalysis } from "../../lib/spendingAnalysis";
import type { Category, Report, Transaction } from "../../lib/types";
import { Scrub, axisLabels, monthsBetween, RangeControl, useRange } from "../design/timeline";
import type { Span } from "../design/timeline";
import { addDays, bitcoinFor, btc, cents, daysBetween, fromCents, longMonth, monthName, monthYear, plural, shortDate, shortMonthYear, usd, usdWhole } from "../lib/format";
import type { Lens } from "../lib/session";
import { measureText, useFontsReady } from "../lib/measureText";
import { useSize } from "../lib/useSize";
import { Frame, NO_LAYOUT, niceTicks, shift } from "./charts";
import { PART_GAP, layoutFlow } from "./flowLayout";
import type { FlowPlaced } from "./flowLayout";
import { Collecting, Panel } from "./panels";
import type { DashboardData } from "./types";

export interface Period {
  period: string;
  usd: string | null;
  bitcoin: string | null;
  missing_bitcoin: number;
}
export interface SpendingData {
  transactions: Transaction[];
  categories: Category[];
  report: Report | null;
  /** Full months only, oldest first. */
  periods: Period[];
  error: string;
  reload: () => void;
}

export const lastDay = (month: string) => {
  const [year, number] = month.split("-").map(Number);
  return `${month}-${String(new Date(year, number, 0).getDate()).padStart(2, "0")}`;
};

/** Everything the history panels and the Spending screen read, in three requests. */
export function useSpendingData(data: DashboardData | null): SpendingData {
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [report, setReport] = useState<Report | null>(null);
  const [periods, setPeriods] = useState<Period[]>([]);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const month = data?.month,
    first = data?.first_entry_date ?? null;
  useEffect(() => {
    if (!month) return;
    let alive = true;
    const previous = shift(month, -1);
    // The first full month is the one the ledger started in only if it started on the 1st.
    const start = first && (first.endsWith("-01") ? first.slice(0, 7) : shift(first.slice(0, 7), 1));
    (async () => {
      try {
        // Until two full months exist, Cost of living reads every day on record, so the rows start at the first entry.
        const young = first && (!start || start >= previous) && first < `${previous}-01`;
        const [rows, cats, monthReport] = await Promise.all([
          api<Transaction[]>(`/transactions?start=${young ? first : `${previous}-01`}`),
          api<Category[]>("/categories"),
          api<Report>(`/reports?month=${month}&months=1&denomination=USD`),
        ]);
        if (!alive) return;
        setTransactions(rows);
        setCategories(cats);
        setReport(monthReport);
        if (start && start <= previous) {
          // Every full month on record, as sums only: the panel chooses its own span from these.
          const history = await api<{ periods: Period[] }>(`/spending-history?start=${start}-01&end=${lastDay(previous)}&interval=month&summary=true`);
          if (alive) setPeriods(history.periods);
        } else setPeriods([]);
        setError("");
      } catch (e) {
        if (alive) setError((e as Error).message);
      }
    })();
    return () => {
      alive = false;
    };
  }, [month, first, tick, data?.bills.paid_this_month.count]);
  return { transactions, categories, report, periods, error, reload: () => setTick((n) => n + 1) };
}

const signed = (percent: number) => `${percent >= 0 ? "+" : "−"}${Math.abs(percent).toFixed(1)}%`;

/** Round dollar amounts for gridlines on a proportional scale. Tries even steps first (every $100, every $500)
    and, for a range of doublings, the 1-2-5 amounts that sit evenly on such a scale; keeps whichever set
    gives the most lines without crowding them. */
export function dollarTicks(lo: number, hi: number, y: (dollars: number) => number, gap = 22) {
  const sets: number[][] = [];
  const first = Math.floor(Math.log10(lo)),
    last = Math.ceil(Math.log10(hi));
  for (let power = first - 2; power <= last; power += 1)
    for (const step of [1, 2, 2.5, 5].map((m) => m * 10 ** power)) {
      const from = Math.ceil(lo / step),
        to = Math.floor(hi / step);
      if (!Number.isInteger(step) || to < from || to - from > 12) continue;
      sets.push(Array.from({ length: to - from + 1 }, (_, k) => (from + k) * step));
    }
  for (const mantissas of [[1, 2, 5], [1, 3], [1]]) {
    const set: number[] = [];
    for (let power = first; power <= last; power += 1) for (const m of mantissas) if (m * 10 ** power >= lo && m * 10 ** power <= hi) set.push(m * 10 ** power);
    sets.push(set);
  }
  const fits = (set: number[]) => set.every((value, i) => i === 0 || Math.abs(y(set[i - 1]) - y(value)) >= gap);
  return sets.filter((set) => set.length && fits(set)).reduce<number[]>((best, set) => (set.length > best.length ? set : best), []);
}

/** Bitcoin beside a dollar gridline, short and to two figures (₿8.3M): the line sits where the dollars are round,
    so the bitcoin there is not, and the tags give the exact amounts. */
export function roundBitcoin(value: number) {
  const short = (scaled: number, suffix: string) => `₿${Number(scaled.toPrecision(2)).toLocaleString("en-US")}${suffix}`;
  if (value >= 1e9) return short(value / 1e9, "B");
  if (value >= 1e6) return short(value / 1e6, "M");
  if (value >= 1e4) return short(value / 1e3, "k");
  return btc(String(Math.round(value)));
}
const dollarsWhole = (value: number) => usdWhole(value.toFixed(2));
// Chart figures are 10px B612; a generous width per character keeps tags and gutters from clipping.
const textWidth = (text: string, bold = false) => text.length * (bold ? 6.5 : 6.1);

type Line = "usd" | "btc";

/** The same monthly cost of living in both units: dollars against the left side, bitcoin against the right.
    Both lines start at the first full month of the span shown, on one proportional scale, so they can be compared. */
export function CostOfLivingPanel({
  className,
  data,
  periods,
  rows,
  onWhy,
  span,
}: {
  className?: string;
  data: DashboardData;
  periods: Period[];
  /** Recent entries, read day by day until two full months exist. */
  rows?: Transaction[];
  onWhy: () => void;
  /** The span to open on, where the history can fill it. Without one: everything, up to five years. */
  span?: Span;
}) {
  // One entry per calendar month, so that a year is the same width wherever it falls. A month with no row spent nothing.
  const calendar = useMemo(() => {
    if (!periods.length) return [];
    const known = new Map(periods.map((period) => [period.period, period]));
    return monthsBetween(periods[0].period, periods[periods.length - 1].period).map((month) => known.get(month) ?? { period: month, usd: "0.00", bitcoin: "0", missing_bitcoin: 0 });
  }, [periods]);
  const range = useRange(calendar.length, span);
  const [at, setAt] = useState<number | null>(null);
  // The line under the pointer, or the side of the chart it is over.
  const [focus, setFocus] = useState<Line | null>(null);
  const drawn = useRef<{ W: number; at: (line: Line, i: number) => number | null } | null>(null);
  const name = "Cost of living",
    plain = "the same life, priced two ways";
  const spent = (p: Period) => p.usd !== null && cents(p.usd) > 0n;
  const priced = (p: Period) => spent(p) && p.bitcoin !== null && p.missing_bitcoin === 0;
  if (calendar.filter(spent).length < 2 || calendar.filter(priced).length < 2)
    return <EarlyCost className={className} data={data} rows={rows ?? []} onWhy={onWhy} unpriced={calendar.filter(spent).length >= 2} />;
  const control = <RangeControl label={name} range={range} months={calendar.map((p) => p.period)} />;
  const shown = calendar.slice(range.start, range.end);
  // The span starts at its first month that is priced in both units; every month after it is compared with that one.
  const base = shown.find(priced);
  const months = base ? shown.slice(shown.indexOf(base)) : [];
  const last = [...months].reverse().find(spent),
    lastPriced = [...months].reverse().find(priced);
  if (!base || !last || !lastPriced || last === base || lastPriced === base)
    return (
      <Panel className={className} name={name} plain={plain} link={{ label: "Why", onClick: onWhy }}>
        {control}
        <div className="sub">These months do not have two with spending and saved bitcoin prices, so there is nothing to compare. Choose a longer span.</div>
      </Panel>
    );
  const n = months.length;
  const baseUsd = Number(base.usd),
    baseBtc = Number(base.bitcoin);
  // Each month as a share of the first, ×100. The drawing works in these; the sides turn them back into amounts.
  const indexUsd = months.map((p) => (spent(p) ? (Number(p.usd) / baseUsd) * 100 : null));
  const indexBtc = months.map((p) => (priced(p) ? (Number(p.bitcoin) / baseBtc) * 100 : null));
  const lastAt = months.indexOf(last),
    lastPricedAt = months.indexOf(lastPriced);
  const dollars = indexUsd[lastAt]! - 100;
  const bitcoin = indexBtc[lastPricedAt]! - 100;
  const partial = months.filter((p) => spent(p) && !priced(p)).length;
  const active = at === null ? null : months[Math.min(at, n - 1)];
  const since = shortMonthYear(base.period);
  const reading = (index: number) => {
    const p = months[index];
    return `${monthYear(p.period)}: ${spent(p) ? `${usd(p.usd)} in dollars` : "nothing spent"}${spent(p) ? `, ${priced(p) ? `${btc(p.bitcoin)} in bitcoin` : "no saved bitcoin price"}` : ""}`;
  };
  const inDollars = active ?? last,
    inBitcoin = active ?? lastPriced;
  const all = [...indexUsd, ...indexBtc].filter((v): v is number => v !== null);
  const low = Math.min(...all),
    high = Math.max(...all);
  // Each side is as wide as its longest figure, in a tag with room around it.
  const usdTexts = months.filter(spent).map((p) => usdWhole(p.usd));
  const btcTexts = months.filter(priced).map((p) => btc(p.bitcoin));
  const gutter = (texts: string[]) => Math.ceil(Math.max(...texts.map((text) => textWidth(text, true)))) + 14;
  const pad = { l: Math.max(52, gutter(usdTexts)), r: Math.max(52, gutter(btcTexts)), t: 26, b: 20 };
  const pick = (event: PointerEvent<HTMLDivElement>) => {
    const svg = event.currentTarget.querySelector("svg");
    if (!svg || !drawn.current) return;
    const box = svg.getBoundingClientRect();
    const px = event.clientX - box.left,
      py = event.clientY - box.top;
    if (px < pad.l) return setFocus("usd");
    if (px > box.width - pad.r) return setFocus("btc");
    // Where each line crosses the pointer's column, between the months either side of it.
    const along = ((px - pad.l) / Math.max(1, box.width - pad.l - pad.r)) * (n - 1);
    const height = (line: Line) => {
      const [a, b] = [drawn.current!.at(line, Math.floor(along)), drawn.current!.at(line, Math.ceil(along))];
      if (a === null || b === null) return a ?? b;
      return a + (b - a) * (along - Math.floor(along));
    };
    const distance = (line: Line) => {
      const y = height(line);
      return y === null ? Infinity : Math.abs(y - py);
    };
    const [usdGap, btcGap] = [distance("usd"), distance("btc")];
    setFocus(Math.min(usdGap, btcGap) > 14 ? null : usdGap <= btcGap ? "usd" : "btc");
  };
  const fade = (line: Line) => (focus !== null && focus !== line ? 0.3 : 1);
  return (
    <Panel className={className} name={name} plain={plain} link={{ label: "Why", onClick: onWhy }}>
      <div className="lead">
        {range.later ? (
          <>
            From {monthYear(base.period)} to {monthYear(last.period)}, the cost of a month of your life changed
          </>
        ) : (
          <>Since {monthYear(base.period)}, a month of your life costs</>
        )}{" "}
        <b className="num">{signed(dollars)}</b> in dollars and <b className="num btc">{signed(bitcoin)}</b> in bitcoin.
      </div>
      {control}
      <Scrub
        label={`Cost of living by month, ${monthYear(base.period)} to ${monthYear(last.period)}. Arrow keys read each month.`}
        count={n}
        at={at === null ? null : Math.min(at, n - 1)}
        onAt={(index) => {
          setAt(index);
          if (index === null) setFocus(null);
        }}
        text={reading}
        left={pad.l}
        right={pad.r}
        style={{ flex: 1, minHeight: 190 }}
      >
        <div style={{ display: "contents" }} onPointerMove={pick}>
          <Frame
            style={{ flex: 1, minHeight: 190 }}
            label={`Monthly cost of living from ${monthYear(base.period)} to ${monthYear(last.period)}, dollars on the left and bitcoin on the right, both starting at ${monthYear(base.period)}'s cost: dollars ${usd(base.usd)} to ${usd(last.usd)} (${signed(dollars)}), bitcoin ${btc(base.bitcoin)} to ${btc(lastPriced.bitcoin)} (${signed(bitcoin)}).`}
          >
            {(W, H) => {
              // A proportional scale: doubling and halving are the same distance from the start, so a fall reads as large as a rise.
              const room = Math.max(1.05, (high / low) ** 0.07);
              const bottom = Math.log(low / room),
                top = Math.log(high * room);
              const x = (i: number) => pad.l + (n > 1 ? i / (n - 1) : 0) * (W - pad.l - pad.r);
              const y = (v: number) => pad.t + (1 - (Math.log(v) - bottom) / (top - bottom)) * (H - pad.t - pad.b);
              const indexes = { usd: indexUsd, btc: indexBtc };
              drawn.current = { W, at: (line, i) => (indexes[line][i] == null ? null : y(indexes[line][i]!)) };
              const line = (values: (number | null)[]) => {
                let pen = false;
                return values
                  .map((v, i) => {
                    if (v === null) {
                      pen = false;
                      return "";
                    }
                    const segment = `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
                    pen = true;
                    return segment;
                  })
                  .join("");
              };
              // With a dot on every month a long span turns to beads; then only a month with no neighbour needs one to be seen.
              const dots = (values: (number | null)[]) => values.map((v, i) => v !== null && (n <= 13 || ((values[i - 1] ?? null) === null && (values[i + 1] ?? null) === null)));
              const usdDots = dots(indexUsd),
                btcDots = dots(indexBtc);
              const labels = axisLabels(
                months.map((p) => p.period),
                x,
                { right: W - pad.r + 4 },
              );
              // Gridlines at round dollars; the bitcoin beside each is the same share of the first month's bitcoin.
              const start = y(100);
              const toIndex = (amount: number) => (amount / baseUsd) * 100;
              const grid = dollarTicks((Math.exp(bottom) * baseUsd) / 100, (Math.exp(top) * baseUsd) / 100, (amount) => y(toIndex(amount)))
                .map((amount) => ({ amount, at: y(toIndex(amount)) }));
              const mark = at === null ? null : Math.min(at, n - 1);
              // The tags on each side: the month under the marker, or the latest month each line reaches.
              const tags = (
                [
                  { key: "usd", index: mark ?? lastAt, text: (p: Period) => (spent(p) ? usdWhole(p.usd) : null), fill: "var(--usd)" },
                  { key: "btc", index: mark ?? lastPricedAt, text: (p: Period) => (priced(p) ? btc(p.bitcoin) : null), fill: "var(--btc)" },
                ] as const
              ).flatMap((tag) => {
                const text = tag.text(months[tag.index]),
                  value = indexes[tag.key][tag.index];
                if (text === null || value === null) return [];
                const width = textWidth(text, true) + 8;
                return [{ ...tag, text, width, at: Math.max(pad.t - 4, Math.min(H - pad.b, y(value))), left: tag.key === "usd" ? pad.l - 4 - width : W - pad.r + 4 }];
              });
              const tagAt = (key: Line) => tags.find((tag) => tag.key === key)?.at;
              const clear = (key: Line, height: number) => {
                const taken = tagAt(key);
                return taken === undefined || Math.abs(taken - height) >= 12;
              };
              const ease = { transition: "opacity 0.15s ease, stroke-width 0.15s ease" };
              return (
                <>
                  {/* A round amount right by the start keeps its figures but gives way to the dashed line. */}
                  {grid.filter((tick) => Math.abs(tick.at - start) >= 9).map((tick) => (
                    <line key={tick.amount} x1={pad.l} x2={W - pad.r} y1={tick.at} y2={tick.at} stroke="var(--hairline)" />
                  ))}
                  <line x1={pad.l} x2={W - pad.r} y1={start} y2={start} stroke="var(--bezel)" strokeDasharray="3 4" />
                  {grid.map((tick) => (
                    <g key={tick.amount}>
                      {clear("usd", tick.at) && (
                        <text x={pad.l - 6} y={tick.at + 3.5} textAnchor="end" style={{ fill: "var(--usd)", opacity: fade("usd"), ...ease }}>
                          {dollarsWhole(tick.amount)}
                        </text>
                      )}
                      {clear("btc", tick.at) && (
                        <text x={W - pad.r + 6} y={tick.at + 3.5} style={{ fill: "var(--btc)", opacity: fade("btc"), ...ease }}>
                          {roundBitcoin((tick.amount / baseUsd) * baseBtc)}
                        </text>
                      )}
                    </g>
                  ))}
                  {months.map((p, i) => p.period.endsWith("-01") && i > 0 && <line key={p.period} x1={x(i)} x2={x(i)} y1={pad.t - 6} y2={H - pad.b + 12} stroke="var(--hairline)" />)}
                  {labels.map((label) => (
                    <text key={label.index} x={label.x} y={H - 4} textAnchor={label.anchor} className={label.year ? "lbl" : undefined}>
                      {label.text}
                    </text>
                  ))}
                  <path d={line(indexUsd)} fill="none" stroke="var(--usd)" strokeWidth={focus === "usd" ? 3 : 2} strokeLinejoin="round" style={{ opacity: fade("usd"), ...ease }} />
                  <path d={line(indexBtc)} fill="none" stroke="var(--btc)" strokeWidth={focus === "btc" ? 3.4 : 2.4} strokeLinejoin="round" style={{ opacity: fade("btc"), ...ease }} />
                  {months.map((p, i) => (
                    <g key={p.period}>
                      {usdDots[i] && <circle cx={x(i)} cy={y(indexUsd[i]!)} r="3" fill="var(--usd)" style={{ opacity: fade("usd") }} />}
                      {btcDots[i] && <circle cx={x(i)} cy={y(indexBtc[i]!)} r="3" fill="var(--btc)" style={{ opacity: fade("btc") }} />}
                    </g>
                  ))}
                  {/* Each side is named at its top, in its line's colour. */}
                  <text x={pad.l - 6} y={9} textAnchor="end" style={{ fill: "var(--usd)", fontWeight: 700, opacity: fade("usd"), ...ease }}>
                    Dollars
                  </text>
                  <text x={W - pad.r + 6} y={9} style={{ fill: "var(--btc)", fontWeight: 700, opacity: fade("btc"), ...ease }}>
                    Bitcoin
                  </text>
                  {mark !== null && <line x1={x(mark)} x2={x(mark)} y1={pad.t - 6} y2={H - pad.b} stroke="var(--ink-2)" />}
                  {/* The line in focus is joined to its side, so the reading is plain: this point, this amount. */}
                  {tags
                    .filter((tag) => tag.key === focus)
                    .map((tag) => (
                      <line key={tag.key} x1={x(tag.index)} x2={tag.key === "usd" ? pad.l : W - pad.r} y1={tag.at} y2={tag.at} stroke={tag.fill} strokeDasharray="2 3" />
                    ))}
                  {(mark !== null || focus !== null) &&
                    tags.map((tag) => <circle key={tag.key} cx={x(tag.index)} cy={tag.at} r="4" fill={tag.fill} stroke="var(--panel)" strokeWidth="1.5" style={{ opacity: fade(tag.key) }} />)}
                  {tags.map((tag) => (
                    <g key={tag.key} className="cost-tag" style={{ opacity: fade(tag.key), ...ease }}>
                      <rect x={tag.left} y={tag.at - 8} width={tag.width} height={16} rx={3} fill={tag.fill} />
                      <text x={tag.left + tag.width / 2} y={tag.at + 3.5} textAnchor="middle" style={{ fill: "var(--panel)", fontWeight: 700 }}>
                        {tag.text}
                      </text>
                    </g>
                  ))}
                </>
              );
            }}
          </Frame>
        </div>
      </Scrub>
      <div className="kv">
        <div>
          <span>{monthYear(inDollars.period)} in dollars</span>
          <b className="num">{spent(inDollars) && indexUsd[months.indexOf(inDollars)] !== null ? signed(indexUsd[months.indexOf(inDollars)]! - 100) : "—"}</b>
          <small>{spent(inDollars) ? `${usd(inDollars.usd)}, from ${usd(base.usd)}` : "Nothing spent"}</small>
        </div>
        <div>
          <span>{monthYear(inBitcoin.period)} in bitcoin</span>
          <b className="num btc">{priced(inBitcoin) ? signed(indexBtc[months.indexOf(inBitcoin)]! - 100) : spent(inBitcoin) ? <span className="tag miss">no price saved</span> : "—"}</b>
          <small>{priced(inBitcoin) ? `${btc(inBitcoin.bitcoin)}, from ${btc(base.bitcoin)}` : spent(inBitcoin) ? "left out of the bitcoin line" : "Nothing spent"}</small>
        </div>
      </div>
      <div className="hint">
        Full months only. Dollars read against the left side, bitcoin against the right. Both lines start on the dashed line, at {since}&apos;s cost, and grow or shrink to the same
        scale, so the gap between them is real. Each expense is priced in bitcoin on the day it was paid. It can go the other way; this shows what happened.
        {partial > 0 && ` ${plural(partial, "month")} left out of the bitcoin line: some expenses have no saved price.`}
      </div>
    </Panel>
  );
}

/** The day two full months will be on record: the month-by-month comparison starts then. */
export function monthlyReady(first: string) {
  const start = first.endsWith("-01") ? first.slice(0, 7) : shift(first.slice(0, 7), 1);
  return `${shift(start, 2)}-01`;
}

/** Cost of living before two full months exist: every day on record, in both units, from the first expense. */
function EarlyCost({ className, data, rows, onWhy, unpriced }: { className?: string; data: DashboardData; rows: Transaction[]; onWhy: () => void; unpriced: boolean }) {
  const name = "Cost of living",
    plain = "the same life, priced two ways";
  const [at, setAt] = useState<number | null>(null);
  const first = data.first_entry_date;
  const ready = first ? monthlyReady(first) : null;
  const total = first && ready ? Math.max(1, daysBetween(first, ready)) : 60;
  const waiting = (
    <div className="wait" style={{ marginTop: "auto" }}>
      <div className="sub">
        {unpriced ? (
          <>The month-by-month chart needs two full months with saved bitcoin prices.</>
        ) : ready ? (
          <>
            The month-by-month chart starts <b className="num">{shortDate(ready)}</b>, once two full months are on record.
          </>
        ) : (
          <>The month-by-month chart starts once two full months are on record.</>
        )}
      </div>
      {!unpriced && (
        <div className="meter" role="img" aria-label={`${Math.min(data.days_of_history, total)} of ${total} days collected`}>
          <i style={{ width: `${Math.min(100, (data.days_of_history / total) * 100)}%` }} />
        </div>
      )}
    </div>
  );
  const expenses = rows.filter((row) => row.kind === "expense" && row.date <= data.today);
  const priced = expenses.filter((row) => transactionAmount(row, "USD") !== null && transactionAmount(row, "BITCOIN") !== null);
  const left = expenses.length - priced.length;
  if (!priced.length)
    return (
      <Panel className={className} name={name} plain={plain} link={{ label: "Why", onClick: onWhy }}>
        <div className="lead">Every expense is priced twice: in dollars, and in bitcoin at that day&apos;s price.</div>
        <div className="sub">
          {expenses.length
            ? `${plural(expenses.length, "expense")} on record, but none has a saved bitcoin price yet. Once the price source has that day, the bitcoin side fills in.`
            : "Record your first expense and both figures start here. Over months, this is where you see what your life costs in each kind of money."}
        </div>
        {waiting}
      </Panel>
    );
  const start = priced.reduce((earliest, row) => (row.date < earliest ? row.date : earliest), priced[0].date);
  const n = daysBetween(start, data.today) + 1;
  const perDay = Array.from({ length: n }, () => ({ usd: 0n, btc: 0n }));
  for (const row of priced) {
    const day = perDay[daysBetween(start, row.date)];
    day.usd += transactionAmount(row, "USD")!;
    day.btc += transactionAmount(row, "BITCOIN")!;
  }
  let runUsd = 0n,
    runBtc = 0n;
  const running = perDay.map((day) => ({ usd: (runUsd += day.usd), btc: (runBtc += day.btc) }));
  const end = running[n - 1];
  // The first day with spending sets how the two sides line up: a dollar there is that many bitcoin.
  const opening = perDay.find((day) => day.usd > 0n && day.btc > 0n)!;
  const perCent = Number(opening.btc) / Number(opening.usd);
  // The same dollars at today's price: an estimate from the current quote, for the comparison only.
  const today = data.price ? bitcoinFor(end.usd, data.price.bitcoin_per_usd) : null;
  const drift = today !== null && end.btc > 0n ? (Number(today) / Number(end.btc) - 1) * 100 : null;
  const days = BigInt(n);
  const active = at === null ? null : Math.min(at, n - 1);
  const shown = running[active ?? n - 1];
  const reading = (index: number) => `${shortDate(addDays(start, index))}: ${usd(fromCents(running[index].usd))} in dollars, ${btc(running[index].btc.toString())} in bitcoin, since ${shortDate(start)}`;
  const usdTicks = niceTicks(Number(end.usd) / 100, 3);
  const pad = {
    l: Math.max(40, Math.max(0, ...usdTicks.map((tick) => dollarsWhole(tick).length)) * 6.1 + 12),
    r: Math.max(46, Math.max(0, ...usdTicks.map((tick) => roundBitcoin(tick * 100 * perCent).length)) * 6.1 + 12),
    t: 22,
    b: 20,
  };
  return (
    <Panel className={className} name={name} plain={plain} link={{ label: "Why", onClick: onWhy }}>
      <div className="lead">
        Since {shortDate(start)}, your life has cost <b className="num">{usd(fromCents(end.usd))}</b>, or <b className="num btc">{btc(end.btc.toString())}</b> at each day&apos;s price.
      </div>
      {n >= 2 && (
        <Scrub label={`Running cost of living by day since ${shortDate(start)}, in dollars and in bitcoin. Arrow keys read each day.`} count={n} at={active} onAt={setAt} text={reading} left={pad.l} right={pad.r} style={{ flex: 1, minHeight: 150 }}>
          <Frame
            style={{ flex: 1, minHeight: 150 }}
            label={`Running cost of living since ${shortDate(start)}: ${usd(fromCents(end.usd))} in dollars, ${btc(end.btc.toString())} in bitcoin at each day's price.`}
          >
            {(W, H) => {
              // One scale for both: the bitcoin side is the dollar side at the first day's price, so a gap between the lines is the price moving.
              const high = Math.max(Number(end.usd), Number(end.btc) / perCent, 1) * 1.1;
              const x = (i: number) => pad.l + (n > 1 ? i / (n - 1) : 0) * (W - pad.l - pad.r);
              const y = (centsValue: number) => pad.t + (1 - centsValue / high) * (H - pad.t - pad.b);
              const floor = H - pad.b;
              const path = (value: (point: { usd: bigint; btc: bigint }) => number) => running.map((point, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(value(point)).toFixed(1)}`).join("");
              const usdLine = path((point) => Number(point.usd)),
                btcLine = path((point) => Number(point.btc) / perCent);
              const step = n <= 10 ? 1 : n <= 24 ? 7 : 14;
              const labels = Array.from({ length: n }, (_, i) => i).filter((i) => i % step === 0 && n - 1 - i >= step * 0.6);
              const mark = active;
              return (
                <>
                  {usdTicks.map((tick) => (
                    <g key={tick}>
                      <line x1={pad.l} x2={W - pad.r} y1={y(tick * 100)} y2={y(tick * 100)} stroke="var(--hairline)" />
                      <text x={pad.l - 6} y={y(tick * 100) + 3.5} textAnchor="end" style={{ fill: "var(--usd)" }}>
                        {dollarsWhole(tick)}
                      </text>
                      <text x={W - pad.r + 6} y={y(tick * 100) + 3.5} style={{ fill: "var(--btc)" }}>
                        {roundBitcoin(tick * 100 * perCent)}
                      </text>
                    </g>
                  ))}
                  <line x1={pad.l} x2={W - pad.r} y1={floor} y2={floor} stroke="var(--bezel)" />
                  <text x={pad.l - 6} y={9} textAnchor="end" style={{ fill: "var(--usd)", fontWeight: 700 }}>
                    Dollars
                  </text>
                  <text x={W - pad.r + 6} y={9} style={{ fill: "var(--btc)", fontWeight: 700 }}>
                    Bitcoin
                  </text>
                  <path d={`${btcLine}V${floor}H${x(0).toFixed(1)}Z`} fill="var(--btc-soft)" opacity="0.5" />
                  <path d={usdLine} fill="none" stroke="var(--usd)" strokeWidth="2" strokeLinejoin="round" />
                  <path d={btcLine} fill="none" stroke="var(--btc)" strokeWidth="2.4" strokeLinejoin="round" />
                  {mark === null && (
                    <>
                      <circle cx={x(n - 1)} cy={y(Number(end.usd))} r="3.5" fill="var(--usd)" stroke="var(--panel)" strokeWidth="1.5" />
                      <circle cx={x(n - 1)} cy={y(Number(end.btc) / perCent)} r="4" fill="var(--btc)" stroke="var(--panel)" strokeWidth="1.5" />
                    </>
                  )}
                  {labels.map((i) => (
                    <text key={i} x={x(i)} y={H - 5} textAnchor={i ? "middle" : "start"}>
                      {shortDate(addDays(start, i))}
                    </text>
                  ))}
                  <text x={x(n - 1)} y={H - 5} textAnchor="end" className="lbl" style={{ fontWeight: 700 }}>
                    Today
                  </text>
                  {mark !== null && (
                    <>
                      <line x1={x(mark)} x2={x(mark)} y1={pad.t - 4} y2={floor} stroke="var(--ink-2)" />
                      <circle cx={x(mark)} cy={y(Number(running[mark].usd))} r="3.5" fill="var(--usd)" stroke="var(--panel)" strokeWidth="1.5" />
                      <circle cx={x(mark)} cy={y(Number(running[mark].btc) / perCent)} r="4" fill="var(--btc)" stroke="var(--panel)" strokeWidth="1.5" />
                    </>
                  )}
                </>
              );
            }}
          </Frame>
        </Scrub>
      )}
      <div className="kv">
        <div>
          <span>{active === null ? "So far" : `Through ${shortDate(addDays(start, active))}`}</span>
          <b className="num">{usd(fromCents(shown.usd))}</b>
          <small className="num btc">{btc(shown.btc.toString())}</small>
        </div>
        <div>
          <span>A day of your life</span>
          <b className="num">{usd(fromCents(end.usd / days))}</b>
          <small className="num btc">{btc((end.btc / days).toString())}</small>
        </div>
        {today !== null && drift !== null && (
          <div>
            <span>Same dollars today</span>
            <b className="num btc">{btc(today.toString())}</b>
            <small className="num">{Math.abs(drift) < 0.05 ? "the same as when paid" : `${Math.abs(drift).toFixed(1)}% ${drift < 0 ? "fewer" : "more"} than when paid`}</small>
          </div>
        )}
      </div>
      <div className="hint">
        Each expense is priced in bitcoin on the day it was paid. Both lines are running totals on one scale, set by the first day&apos;s price, so a gap between them is the price of
        bitcoin moving. It can go either way; this shows what happened.
        {left > 0 && ` ${plural(left, "expense")} with no saved price ${left === 1 ? "is" : "are"} left out of both lines.`}
      </div>
      {waiting}
    </Panel>
  );
}

/** Whether a month's report has any income to draw a flow from. */
/** Whether a month has anything for Money flow to draw: spending or bitcoin stacked. */
export const hasFlow = (report: Report | null) =>
  (report?.dual?.USD?.categories ?? []).some((row) => row.value !== null && Number(row.value) > 0) || Number(report?.stacked?.usd ?? "0") > 0;

export function useAnalysis(spending: SpendingData, data: DashboardData, lens: Lens): SpendingAnalysis {
  return useMemo(
    () => analyzeSpending({ transactions: spending.transactions, categories: spending.categories, month: data.month, unit: lens, now: new Date(`${data.today}T12:00:00`) }),
    [spending.transactions, spending.categories, data.month, data.today, lens],
  );
}

/** Which categories carry last month's total to this month's, over the same days. */
export function BridgePanel({
  className,
  data,
  analysis,
  lens,
  selected,
  onDrill,
  onExplore,
}: {
  className?: string;
  data: DashboardData;
  analysis: SpendingAnalysis;
  lens: Lens;
  selected?: string | null;
  onDrill: (categoryKey: string) => void;
  onExplore?: () => void;
}) {
  const prior = longMonth(analysis.previousMonth);
  const money = (value: bigint) => (lens === "USD" ? usd(fromCents(value)) : btc(value.toString()));
  const hadPrevious = analysis.previousRows.length > 0;
  if (!hadPrevious) {
    // The bridge sets the same days of two months side by side, so it starts on the day of the month the records began, a month on.
    const first = data.first_entry_date;
    const starts = first ? `${shift(first.slice(0, 7), 1)}-${String(Math.min(Number(first.slice(8)), 28)).padStart(2, "0")}` : null;
    const need = first && starts ? Math.max(1, daysBetween(first, starts)) : 30;
    const young = starts !== null && starts > data.today;
    return (
      <Collecting
        className={className}
        name="Spending bridge"
        plain="what changed since last month"
        have={young ? data.days_of_history : need}
        need={need}
        note={
          young
            ? `It sets the same days of two months side by side. Your records start ${shortDate(first!)}, so it fills in on ${shortDate(starts!)}.`
            : `Nothing was spent in ${prior} 1–${analysis.previousCutoff}, so there is nothing to set this month against yet.`
        }
        ready={!young}
      />
    );
  }
  const name = "Spending bridge",
    plain = `what changed since ${prior}`;
  if (analysis.current.value === null || analysis.previous.value === null) {
    const missing = analysis.current.missing + analysis.previous.missing;
    return (
      <Panel className={className} name={name} plain={plain}>
        <div className="sub">
          <span className="tag miss">partial</span> {plural(missing, "expense")} in these two months {missing === 1 ? "has" : "have"} no saved bitcoin price, so the bitcoin
          bridge cannot be drawn. Nothing is guessed. Switch to <b>$</b> to see it in dollars.
        </div>
      </Panel>
    );
  }
  const steps = analysis.waterfall;
  const colour = lens === "USD" ? "var(--usd)" : "var(--btc)";
  const range = `1–${analysis.previousCutoff}`;
  return (
    <Panel className={className} name={name} plain={plain} link={onExplore && { label: "Explore", onClick: onExplore }}>
      {steps.length === 0 ? (
        <div className="sub">
          Spending matches {prior} to the {lens === "USD" ? "cent" : "bitcoin"}: {money(analysis.current.value)}.
        </div>
      ) : (
        <Frame
          className="fill"
          style={{ flex: 1, minHeight: 22 + 24 * steps.length + 26 }}
          label={`Change from ${prior} to ${longMonth(analysis.month)} over the same days, by category. Total ${money(analysis.current.value - analysis.previous.value)}.`}
        >
          {(W, H) => {
            // Rows share the height the panel gives, up to a comfortable size.
            const rowH = Math.max(24, Math.min(44, (H - 48) / steps.length)),
              top = 22,
              label = Math.min(120, W * 0.3),
              valueW = 92;
            const ends = steps.flatMap((s) => [s.start, s.end]).concat(analysis.previous.value!, analysis.current.value!).map(Number);
            const lo = Math.min(...ends),
              hi = Math.max(...ends),
              padV = (hi - lo) * 0.12 || 1;
            const x = (v: bigint | number) => label + ((Number(v) - (lo - padV)) / (hi - lo + padV * 2)) * (W - label - valueW);
            const endY = top + steps.length * rowH;
            const px = x(analysis.previous.value!),
              cx = x(analysis.current.value!);
            return (
              <>
                <line x1={px} x2={px} y1={top - 6} y2={top + 5} stroke="var(--ink-2)" strokeWidth="2" />
                <text x={px} y={top - 10} textAnchor={px > W / 2 ? "end" : "start"}>
                  {monthName(analysis.previousMonth)} {range} · {money(analysis.previous.value!)}
                </text>
                {steps.map((step, i) => {
                  const yy = top + i * rowH,
                    up = step.change > 0n,
                    size = up ? step.change : -step.change;
                  const x0 = x(step.start < step.end ? step.start : step.end),
                    w = Math.max(2, Math.abs(x(step.end) - x(step.start)));
                  const active = selected != null && step.keys.includes(selected);
                  return (
                    <g
                      key={step.key}
                      role="button"
                      tabIndex={0}
                      style={{ cursor: "pointer" }}
                      aria-label={`${step.name}: ${money(size)} ${up ? "more" : "less"} than ${prior}. Show its transactions.`}
                      onClick={() => onDrill(step.keys[0])}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          onDrill(step.keys[0]);
                        }
                      }}
                    >
                      <rect x="0" y={yy} width={W} height={rowH} fill={active ? "var(--panel-2)" : "transparent"} />
                      <text className="lbl" x="0" y={yy + rowH / 2 + 4} style={{ fontFamily: "var(--font-ui)", fontSize: 12 }}>
                        {step.name}
                      </text>
                      <rect x={x0} y={yy + Math.max(5, rowH * 0.22)} width={w} height={rowH - 2 * Math.max(5, rowH * 0.22)} rx="2" fill={up ? colour : "none"} stroke={colour} strokeWidth="1.4" strokeDasharray={up ? undefined : "3 2"} />
                      <text x={W} y={yy + rowH / 2 + 4} textAnchor="end" className="lbl">
                        {up ? "+" : "−"}
                        {money(size)}
                      </text>
                    </g>
                  );
                })}
                <line x1={cx} x2={cx} y1={endY - 5} y2={endY + 8} stroke={colour} strokeWidth="2.5" />
                <text x={cx} y={endY + 21} textAnchor={cx > W / 2 ? "end" : "start"} className="lbl" style={{ fontWeight: 700 }}>
                  {monthName(analysis.month)} 1–{analysis.cutoff} · {money(analysis.current.value!)}
                </text>
              </>
            );
          }}
        </Frame>
      )}
      <div className="key">
        <span>
          <i style={{ background: colour }} />
          Spent more
        </span>
        <span>
          <i style={{ border: `1.4px dashed ${colour}` }} />
          Spent less
        </span>
        <span className="dim">Same days of each month</span>
      </div>
    </Panel>
  );
}

interface Stream {
  key: string;
  name: string;
  value: string;
  label?: string;
  kind: "stack" | "spend" | "move" | "rest";
  drill?: string;
}

/** One month, source to destination. Bitcoin stacked is first and is the only bright stream. */
export function MoneyFlowPanel({
  className,
  data,
  report,
  categories,
  lens,
  onDrill,
  onExplore,
  month = data.month,
  control,
  loading,
  standIn,
}: {
  className?: string;
  data: DashboardData;
  report: Report | null;
  categories: Category[];
  lens: Lens;
  onDrill: (categoryKey: string) => void;
  onExplore?: () => void;
  /** The month `report` is for, where the screen lets it be chosen. Then it is always named with its year. */
  month?: string;
  /** The control that chooses the month, shown under the heading in every state. */
  control?: ReactNode;
  loading?: boolean;
  /** Set when last month stands in because this month has no income yet. */
  standIn?: boolean;
}) {
  const current = month === data.month;
  const named = control ? monthYear(month) : longMonth(month);
  const name = "Money flow",
    plain = `${named}'s spending and stacking, and what paid for it${current ? " · month so far" : standIn ? ` · nothing recorded in ${longMonth(data.month)} yet` : ""}`;
  const flow = report?.dual?.[lens];
  const money = lens === "USD" ? usd : btc;
  const positive = (rows: { name: string; value: string | null }[] = []) => rows.filter((row): row is { name: string; value: string } => row.value !== null && Number(row.value) > 0);
  const spending = positive(flow?.categories).sort((a, b) => Number(b.value) - Number(a.value));
  const left = (flow?.categories.length ?? 0) - spending.length;
  const stacked = report?.stacked;
  const stackValue = lens === "USD" ? (stacked?.usd ?? "0") : (stacked?.bitcoin ?? "0");
  // Loan payments and other transfers out are recorded in dollars; in the bitcoin view they are left
  // out rather than converted at a guessed price.
  const paidOn = lens === "USD" ? (stacked?.debt_usd ?? "0") : "0";
  const moved = lens === "USD" ? fromCents(cents(stacked?.other_usd ?? "0") - cents(paidOn)) : "0";
  if (loading)
    return (
      <Panel className={className} name={name} plain={plain}>
        {control}
        <div className="meter" aria-busy="true">
          <i style={{ width: "100%", opacity: 0.25 }} />
        </div>
      </Panel>
    );
  if (!flow || (!spending.length && !(Number(stackValue) > 0) && !(Number(moved) > 0) && !(Number(paidOn) > 0)))
    return (
      <Panel className={className} name={name} plain={plain} inop={current}>
        {control}
        <div className="sub">
          {current
            ? "Record an expense or a bitcoin buy, and this shows what paid for each: cash on hand, a credit card or a bitcoin wallet."
            : `Nothing was spent or stacked in ${named}, so there is no flow to draw.`}
        </div>
      </Panel>
    );
  // Exact minor units: cents, or whole bitcoin.
  const units = (value: string) => (lens === "USD" ? cents(value) : BigInt(value.split(".")[0]));
  const text = (amount: bigint) => (lens === "USD" ? fromCents(amount) : amount.toString());
  const dests: Stream[] = [];
  if (Number(stackValue) > 0)
    dests.push({ key: "stack", name: "Bitcoin stacked", value: stackValue, kind: "stack", label: lens === "USD" ? `${btc(stacked!.bitcoin)} · ${usd(stackValue)}` : btc(stackValue) });
  for (const row of spending) dests.push({ key: `c-${row.name}`, name: row.name, value: row.value, kind: "spend", drill: String(categories.find((c) => c.name === row.name && c.kind === "expense")?.id ?? "") });
  if (Number(paidOn) > 0) dests.push({ key: "debt", name: "Loan payments", value: paidOn, kind: "move" });
  if (Number(moved) > 0) dests.push({ key: "moved", name: "Other transfers out", value: moved, kind: "move" });
  const out = dests.reduce((sum, d) => sum + units(d.value), 0n);
  // What paid: each card charged (borrowed), each bitcoin wallet spent from, and any other account by
  // name. Everything else, bitcoin buys, loan payments and transfers included, left checking, savings or cash.
  const payers: Origin[] = (flow.paid_from ?? [])
    .filter((row): row is typeof row & { value: string } => row.value !== null && Number(row.value) > 0 && !CASH_KINDS.has(row.kind))
    .sort((a, b) => Number(b.value) - Number(a.value))
    .map((row) => ({ name: row.name, value: row.value, kind: row.kind === "credit_card" ? "debt" : row.kind === "bitcoin_wallet" ? "bitcoin" : "cash" }));
  const elsewhere = payers.reduce((sum, row) => sum + units(row.value), 0n);
  const origins: Origin[] = [];
  if (out > elsewhere) origins.push({ name: "Cash on hand", value: text(out - elsewhere), kind: "cash" });
  origins.push(...payers);
  return (
    <Panel className={className} name={name} plain={plain} link={onExplore && { label: "Explore", onClick: onExplore }}>
      {control}
      <FlowChart
        label={`What paid for ${named}'s spending and stacking: ${origins.map((o) => `${o.name} ${money(o.value)}${o.kind === "debt" ? " (borrowed on a card)" : ""}`).join(", ")}. Where it went: ${dests
          .map((d) => `${d.name} ${d.label ?? money(d.value)}`)
          .join(", ")}.`}
        origins={origins}
        dests={dests}
        money={money}
        size={(value) => Number(units(value))}
        onDrill={onDrill}
      />
      {(left > 0 || (lens === "BITCOIN" && Number(stacked?.other_usd ?? "0") > 0)) && (
        <div className="hint">
          {left > 0 && `${plural(left, "category")} left out because a conversion is unavailable. `}
          {lens === "BITCOIN" && Number(stacked?.other_usd ?? "0") > 0 && "Loan payments and transfers to other dollar accounts are shown in the dollar view only; they are not converted at a guessed price."}
        </div>
      )}
    </Panel>
  );
}

/** What paid: cash on hand (checking, savings, cash), a credit card (borrowed) or a bitcoin wallet. */
type Origin = { name: string; value: string; kind: "cash" | "debt" | "bitcoin" };
const CASH_KINDS = new Set(["checking", "savings", "cash"]);
const ORIGIN_NOTE = {
  cash: "Paid from checking, savings or cash.",
  debt: "Put on this card: borrowed until the card is paid.",
  bitcoin: "Spent from this bitcoin wallet.",
};

const ribbon = (x0: number, a0: number, a1: number, x1: number, b0: number, b1: number) => {
  const mid = (x0 + x1) / 2;
  return `M${x0},${a0}C${mid},${a0} ${mid},${b0} ${x1},${b0}L${x1},${b1}C${mid},${b1} ${mid},${a1} ${x0},${a1}Z`;
};

/** Label rows as SVG text. Positions and sizes come from the layout; this only adds colour. */
function FlowLabel({ placed, fill }: { placed: FlowPlaced; fill: (kind: "name" | "value") => string }) {
  return (
    <>
      {placed.rows.map((row, index) => (
        <text key={index} x={placed.x} y={row.y} textAnchor={placed.anchor}>
          {row.parts.map((part, at) => (
            <tspan
              key={part.kind}
              dx={at ? PART_GAP : undefined}
              style={{ fontFamily: part.kind === "name" ? "var(--font-ui)" : "var(--font-num)", fontSize: part.size, fontWeight: part.weight, fill: fill(part.kind) }}
            >
              {part.text}
            </tspan>
          ))}
        </text>
      ))}
    </>
  );
}

/** The flow drawing. It measures its own width so that it can choose its height and label columns before drawing. */
function FlowChart({
  label,
  origins,
  dests,
  money,
  size,
  onDrill,
  restNote,
}: {
  label: string;
  origins: Origin[];
  dests: Stream[];
  money: (value: string) => string;
  size: (value: string) => number;
  onDrill: (categoryKey: string) => void;
  restNote?: string;
}) {
  const [ref, measured] = useSize<HTMLDivElement>();
  // The stream under the pointer (or keyboard focus) stands out; the others step back.
  const [hot, setHot] = useState<string | null>(null);
  const hover = (key: string) => ({
    onMouseEnter: () => setHot(key),
    onMouseLeave: () => setHot((was) => (was === key ? null : was)),
    onFocus: () => setHot(key),
    onBlur: () => setHot((was) => (was === key ? null : was)),
    className: hot === null ? "flow-stream" : hot === key ? "flow-stream hot" : "flow-stream cold",
  });
  useFontsReady();
  const width = measured.width || (NO_LAYOUT ? 600 : 0);
  const items = {
    measure: measureText,
    sources: origins.map((o) => ({ name: o.name, value: money(o.value), size: size(o.value), valueSize: 10 })),
    dests: dests.map((d) => ({
      name: d.name,
      value: d.label ?? money(d.value),
      size: size(d.value),
      ...(d.kind === "stack" ? { nameSize: 12.5, nameWeight: 700, valueSize: 11, roomy: true } : d.kind === "rest" ? { nameSize: 11.5 } : {}),
    })),
  };
  // The least height the labels need at this width, then the drawing at whatever height the panel has to give.
  const least = width > 0 ? layoutFlow({ width, ...items }).height : 250;
  const layout = width > 0 ? layoutFlow({ width, ...items, minHeight: measured.height }) : null;
  return (
    <div ref={ref} className="chart fill" style={{ flex: 1, minHeight: least }}>
      {layout && (
        <svg viewBox={`0 0 ${layout.width} ${layout.height}`} role="img" aria-label={label} preserveAspectRatio="none">
          {origins.some((origin) => origin.kind === "debt") && (
            <defs>
              {/* Borrowed money is striped, so it reads as debt without relying on colour alone. */}
              <pattern id="flow-debt" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <rect width="6" height="6" fill="var(--warn)" opacity="0.35" />
                <rect width="2.5" height="6" fill="var(--warn)" />
              </pattern>
            </defs>
          )}
          {origins.map((origin, index) => {
            const at = layout.sources[index];
            const key = `s-${origin.name}`;
            return (
              <g key={key} {...hover(key)}>
                <title>{`${origin.name} ${money(origin.value)}. ${ORIGIN_NOTE[origin.kind]}`}</title>
                <path
                  d={ribbon(layout.sourceX + layout.node, at.y, at.y + at.height, layout.hubX, at.hubY, at.hubY + at.height)}
                  fill={origin.kind === "debt" ? "url(#flow-debt)" : origin.kind === "bitcoin" ? "var(--btc)" : "var(--usd)"}
                  opacity={origin.kind === "debt" ? (hot === key ? 0.75 : 0.5) : hot === key ? 0.3 : 0.13}
                />
                <rect x={layout.sourceX} y={at.y} width={layout.node} height={at.height} rx="2" fill={origin.kind === "debt" ? "var(--warn)" : origin.kind === "bitcoin" ? "var(--btc)" : "var(--usd)"} />
                <FlowLabel placed={at} fill={(kind) => (origin.kind === "debt" ? "var(--warn)" : kind === "name" ? "var(--ink-2)" : "var(--ink-3)")} />
              </g>
            );
          })}
          <rect x={layout.hubX} y={layout.hub.y} width={layout.node} height={layout.hub.height} rx="2" fill="var(--ink-3)" />
          {dests.map((d, index) => {
            const at = layout.dests[index];
            const fill = d.kind === "stack" ? "var(--btc)" : d.kind === "rest" ? "var(--ink-3)" : "var(--usd)";
            const opacity = hot === d.key ? (d.kind === "stack" ? 0.85 : d.kind === "rest" ? 0.25 : 0.45) : d.kind === "stack" ? 0.6 : d.kind === "rest" ? 0.1 : 0.2;
            const drill = d.drill ? () => onDrill(d.drill!) : undefined;
            return (
              <g
                key={d.key}
                {...hover(d.key)}
                role={drill ? "button" : undefined}
                tabIndex={drill ? 0 : undefined}
                style={drill ? { cursor: "pointer" } : undefined}
                aria-label={drill ? `${d.name} ${money(d.value)}. Show its transactions.` : undefined}
                onClick={drill}
                onKeyDown={(event) => {
                  if (drill && (event.key === "Enter" || event.key === " ")) {
                    event.preventDefault();
                    drill();
                  }
                }}
              >
                <title>{`${d.name} ${d.label ?? money(d.value)}${d.kind === "rest" ? `. ${restNote}` : ""}`}</title>
                <path d={ribbon(layout.hubX + layout.node, at.hubY, at.hubY + at.height, layout.destX, at.y, at.y + at.height)} fill={fill} opacity={opacity} />
                <rect x={layout.destX} y={at.y} width={layout.node} height={at.height} rx="2" fill={fill} />
                <FlowLabel placed={at} fill={(kind) => (d.kind === "stack" ? "var(--btc)" : kind === "name" && d.kind !== "rest" ? "var(--ink-2)" : "var(--ink-3)")} />
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}
