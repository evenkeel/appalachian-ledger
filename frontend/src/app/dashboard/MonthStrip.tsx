/* The month in four numbers, each beside last month, the usual month and the past year.
   Sums stay in integers; numbers are for bar heights and the one-decimal rate average only. */
import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { btc, cents, fromCents, longMonth, monthName, monthYear, plural, usd } from "../lib/format";
import type { Route } from "../lib/router";
import type { Lens } from "../lib/session";
import type { Period } from "./history";
import type { DashboardData } from "./types";

interface StackMonth {
  month: string;
  stack_rate: string | null;
  buys?: number;
  bought?: string;
}
interface IncomeMonth {
  month: string;
  usd: string | null;
  bitcoin: string | null;
}
interface Bar {
  month: string;
  /** Height only. Null is a month with nothing to show (no income, so no rate; no saved price). */
  size: number | null;
  text: string;
}
interface TileData {
  key: string;
  label: string;
  value: string;
  tone?: "btc";
  note: string;
  compare: string;
  bars: Bar[];
  route: Route;
}

/** Up to the last twelve months that are over, oldest first. */
const year = <T extends { month: string }>(months: T[], current: string) => months.filter((row) => row.month < current).slice(-12);

function average(values: bigint[]) {
  if (!values.length) return null;
  const total = values.reduce((sum, value) => sum + value, 0n);
  // Half up, to the cent or the whole bitcoin.
  return (total * 2n + BigInt(values.length)) / (2n * BigInt(values.length));
}

function Bars({ bars, current, tone }: { bars: Bar[]; current: string; tone?: "btc" }) {
  const top = Math.max(1, ...bars.map((bar) => bar.size ?? 0));
  const slot = 100 / Math.max(bars.length, 6);
  const colour = tone === "btc" ? "var(--btc)" : "var(--usd)";
  return (
    <svg className="mstrip-bars" viewBox="0 0 100 34" preserveAspectRatio="none" aria-hidden="true">
      <line x1="0" x2="100" y1="33.5" y2="33.5" stroke="var(--hairline)" vectorEffect="non-scaling-stroke" />
      {bars.map((bar, index) => {
        const height = bar.size === null ? 0 : Math.max(bar.size > 0 ? 1.5 : 0, (bar.size / top) * 31);
        const x = 100 - (bars.length - index) * slot;
        return (
          <g key={bar.month}>
            <rect x={x + slot * 0.14} y={33 - height} width={slot * 0.72} height={height} rx="0.8" fill={colour} opacity={bar.month === current ? 1 : 0.38} />
            <rect x={x} y="0" width={slot} height="34" fill="transparent">
              <title>{bar.text}</title>
            </rect>
          </g>
        );
      })}
    </svg>
  );
}

export function MonthStrip({ data, periods, lens, go }: { data: DashboardData; periods: Period[]; lens: Lens; go: (route: Route) => void }) {
  const [stackMonths, setStackMonths] = useState<StackMonth[] | null>(null);
  const [incomeMonths, setIncomeMonths] = useState<IncomeMonth[] | null>(null);
  useEffect(() => {
    let alive = true;
    // Either reading may be missing; its numbers are then left out rather than guessed.
    api<{ months: StackMonth[] }>("/stack/history")
      .then((history) => alive && setStackMonths(history.months))
      .catch(() => alive && setStackMonths(null));
    api<{ status: string; months: IncomeMonth[] }>("/income")
      .then((income) => alive && setIncomeMonths(income.status === "ready" ? income.months : null))
      .catch(() => alive && setIncomeMonths(null));
    return () => {
      alive = false;
    };
  }, [data]);

  const month = data.month;
  const money = (value: string) => (lens === "USD" ? usd(value) : btc(value));
  const minor = (value: string) => (lens === "USD" ? cents(value) : BigInt(value.split(".")[0]));
  const major = (value: bigint) => (lens === "USD" ? fromCents(value) : value.toString());
  /** Last month's figure and the average of the months that have one. One month alone is not an average. */
  const beside = (rows: { month: string; text: string | null }[], usual: string | null, missing = "no saved price") => {
    const last = rows.length ? rows[rows.length - 1] : null;
    if (!last) return "First month on record";
    const counted = rows.filter((row) => row.text !== null).length;
    return [`${monthName(last.month)} ${last.text ?? missing}`, usual !== null && counted > 1 ? `average ${usual}` : null].filter(Boolean).join(" · ");
  };
  const tiles: TileData[] = [];

  if (data.stack.status === "ready") {
    const past = year(stackMonths ?? [], month).filter((row) => row.bought !== undefined);
    const usual = average(past.map((row) => BigInt(row.bought!)));
    const bought = data.stack.buys.bitcoin;
    tiles.push({
      key: "stacked",
      label: "Bitcoin stacked",
      value: btc(bought),
      tone: "btc",
      note: data.stack.buys.count ? `${plural(data.stack.buys.count, "buy")} for ${usd(data.stack.buys.usd)}` : "No buys yet",
      compare: beside(
        past.map((row) => ({ month: row.month, text: btc(row.bought!) })),
        usual !== null ? btc(usual.toString()) : null,
      ),
      bars: [...past.map((row) => ({ month: row.month, size: Number(row.bought), text: `${monthYear(row.month)}: ${btc(row.bought!)} stacked` })), { month, size: Number(bought), text: `${monthYear(month)} so far: ${btc(bought)} stacked` }],
      route: "stack",
    });
    const rated = year(stackMonths ?? [], month);
    const known = rated.filter((row) => row.stack_rate !== null);
    const mean = known.length ? known.reduce((sum, row) => sum + Number(row.stack_rate), 0) / known.length : null;
    const rate = data.stack.stack_rate;
    tiles.push({
      key: "rate",
      label: "Stack rate",
      value: rate !== null ? `${rate}%` : "—",
      tone: "btc",
      note: rate !== null ? "of income stacked" : "Shows once there is income",
      compare: beside(
        rated.map((row) => ({ month: row.month, text: row.stack_rate !== null ? `${row.stack_rate}%` : null })),
        mean !== null ? `${mean.toFixed(1)}%` : null,
        "had no income",
      ),
      bars: [
        ...rated.map((row) => ({ month: row.month, size: row.stack_rate === null ? null : Number(row.stack_rate), text: `${monthYear(row.month)}: ${row.stack_rate === null ? "no income, so no rate" : `${row.stack_rate}% of income stacked`}` })),
        { month, size: rate === null ? null : Number(rate), text: `${monthYear(month)} so far: ${rate === null ? "no income yet" : `${rate}% of income stacked`}` },
      ],
      route: "stack",
    });
  }

  if (incomeMonths?.length) {
    const amount = (row: IncomeMonth) => (lens === "USD" ? row.usd : row.bitcoin);
    const now = incomeMonths.find((row) => row.month === month);
    const past = year(incomeMonths, month);
    const priced = past.filter((row) => amount(row) !== null);
    const usual = average(priced.map((row) => minor(amount(row)!)));
    const value = now ? amount(now) : lens === "USD" ? "0.00" : "0";
    tiles.push({
      key: "income",
      label: "Income",
      value: value !== null ? money(value) : "No price",
      note: value !== null && minor(value) === 0n ? "Nothing in yet" : "recorded so far",
      compare: beside(
        past.map((row) => ({ month: row.month, text: amount(row) !== null ? money(amount(row)!) : null })),
        usual !== null ? money(major(usual)) : null,
      ),
      bars: [
        ...past.map((row) => ({ month: row.month, size: amount(row) === null ? null : Number(amount(row)), text: `${monthYear(row.month)}: ${amount(row) === null ? "no saved price" : `${money(amount(row)!)} of income`}` })),
        { month, size: value === null ? null : Number(value), text: `${monthYear(month)} so far: ${value === null ? "no saved price" : `${money(value)} of income`}` },
      ],
      route: "income",
    });
  }

  {
    const amount = (row: Period) => (lens === "USD" ? row.usd : row.missing_bitcoin > 0 ? null : row.bitcoin);
    const past = year(
      periods.map((row) => ({ ...row, month: row.period })),
      month,
    );
    const priced = past.filter((row) => amount(row) !== null);
    const usual = average(priced.map((row) => minor(amount(row)!)));
    const value = data.pace.current[lens][data.pace.day - 1] ?? null;
    tiles.push({
      key: "spending",
      label: "Spending",
      value: value !== null ? money(value) : "Partial",
      note: value !== null ? `through ${monthName(month)} ${data.pace.day}` : "an expense has no saved price",
      compare: beside(
        past.map((row) => ({ month: row.month, text: amount(row) !== null ? money(amount(row)!) : null })),
        usual !== null ? money(major(usual)) : null,
      ),
      bars: [
        ...past.map((row) => ({ month: row.month, size: amount(row) === null ? null : Number(amount(row)), text: `${monthYear(row.month)}: ${amount(row) === null ? "no saved price" : `${money(amount(row)!)} spent`}` })),
        { month, size: value === null ? null : Number(value), text: `${monthYear(month)} so far: ${value === null ? "no saved price" : `${money(value)} spent`}` },
      ],
      route: "spending",
    });
  }

  // One number alone is not a scoreboard; the panels below already show it.
  if (tiles.length < 2) return null;
  return (
    <section className="inst c12 mstrip" aria-label={`${longMonth(month)} so far`}>
      <div className="inst-h">
        <span className="inst-name">{longMonth(month)} so far</span>
        <span className="inst-plain num">
          day {data.pace.day} of {data.pace.days_in_month} · each beside last month and your average
        </span>
      </div>
      <div className="mstrip-tiles">
        {tiles.map((tile) => (
          <button key={tile.key} className="mstrip-tile" onClick={() => go(tile.route)} aria-label={`${tile.label}: ${tile.value}, ${tile.note}. ${tile.compare}. Open ${tile.route}.`}>
            <span className="mstrip-text">
              <span className="lbl">{tile.label}</span>
              <b className={`num${tile.tone === "btc" ? " btc" : ""}`}>{tile.value}</b>
              <span className="sub num">{tile.note}</span>
            </span>
            <Bars bars={tile.bars} current={month} tone={tile.tone} />
            <span className="mstrip-compare num">{tile.compare}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
