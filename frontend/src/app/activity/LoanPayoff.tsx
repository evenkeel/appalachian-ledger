import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { AmountInput } from "../lib/AmountInput";
import { api } from "../../lib/api";
import { btc, cents, coordinate, fromCents, plural, usd } from "../lib/format";
import type { Loan } from "./LoanEntry";

interface Outlook {
  months_left: number | null;
  payoff_date: string | null;
  interest_left: string | null;
  never: boolean;
}
interface Row {
  date: string | null;
  paid: string;
  interest: string;
  principal: string;
  balance: string;
}
export interface Payoff {
  owed: string;
  apr: string;
  payment: string;
  extra: string;
  first_due: string;
  base: Outlook & { balances: string[] };
  with_extra: Outlook | null;
  months_sooner: number | null;
  interest_saved: string | null;
  schedule: Row[];
  bitcoin: {
    usd_per_btc: string;
    owed: string;
    interest_left: string | null;
    interest_saved: string | null;
  } | null;
}

const clean = (value: string) => value.replace(/[$,\s]/g, "");
const monthOf = (iso: string | null) =>
  iso
    ? new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", {
        month: "short",
        year: "numeric",
      })
    : "—";

function span(months: number) {
  const years = Math.floor(months / 12);
  const rest = months % 12;
  return [years ? plural(years, "year") : "", rest ? plural(rest, "month") : ""].filter(Boolean).join(" ") || "0 months";
}

/**
 * When a loan ends at today's payment, what adding a little each month changes, and every
 * payment between now and the last one. Totals are shown in bitcoin at today's price too.
 */
export function LoanPayoff({ loan, today, onPaid }: { loan: Loan; today: string; onPaid: (message: string) => void }) {
  const [extra, setExtra] = useState("");
  const [data, setData] = useState<Payoff | null>(null);
  const [error, setError] = useState("");
  const [monthly, setMonthly] = useState(false);
  const [paying, setPaying] = useState(false);

  useEffect(() => {
    let alive = true;
    const amount = clean(extra) || "0";
    // Wait for typing to pause before working the schedule out again.
    const timer = setTimeout(() => {
      api<Payoff>(`/loans/${loan.account_id}/payoff?extra=${encodeURIComponent(amount)}`)
        .then((result) => {
          if (!alive) return;
          setData(result);
          setError("");
        })
        .catch((e) => alive && setError((e as Error).message));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [extra, loan.account_id, loan.owed]);

  if (!data)
    return error ? (
      <p className="gate-error" role="alert">
        {error}
      </p>
    ) : (
      <div className="sub">Working out the payoff…</div>
    );

  const plan = data.with_extra ?? data.base;
  const adding = data.with_extra != null;
  return (
    <section className="payoff" aria-label={`Payoff for ${loan.name}`}>
      <div className="payoff-head">
        <label className="field payoff-extra">
          <span>Extra each month</span>
          <AmountInput value={extra} onChange={(event) => setExtra(event.target.value)} placeholder="0.00" />
        </label>
        <div className="payoff-facts">
          <span>
            <small>Paid off</small>
            {plan.never ? (
              <b className="payoff-never">Never at this payment</b>
            ) : (
              <b>
                {monthOf(plan.payoff_date)} · {span(plan.months_left ?? 0)}
              </b>
            )}
            {adding && data.months_sooner != null && data.months_sooner > 0 && <em className="payoff-good">{span(data.months_sooner)} sooner</em>}
            {adding && data.base.never && !plan.never && <em className="payoff-good">instead of never</em>}
          </span>
          <span>
            <small>Interest still to pay</small>
            <b>{plan.interest_left ? usd(plan.interest_left) : "—"}</b>
            {data.bitcoin?.interest_left && <em>{btc(data.bitcoin.interest_left)}</em>}
          </span>
          {adding && data.interest_saved && (
            <span>
              <small>Interest saved</small>
              <b className="payoff-good">{usd(data.interest_saved)}</b>
              {data.bitcoin?.interest_saved && <em>{btc(data.bitcoin.interest_saved)}</em>}
            </span>
          )}
          <span>
            <small>To pay it off today</small>
            <b>{usd(data.owed)}</b>
            {data.bitcoin && <em>{btc(data.bitcoin.owed)}</em>}
          </span>
        </div>
      </div>
      {plan.never && (
        <p className="hint">
          {usd(fromCents(cents(data.payment) + cents(data.extra)))} a month does not cover a month of interest at {data.apr}%, so the balance never falls. Add
          an extra amount above to see what it takes.
        </p>
      )}
      {!plan.never && <BalanceChart data={data} />}
      {data.schedule.length > 0 && (
        <>
          <div className="payoff-table-head">
            <b>{adding ? `Paying ${usd(fromCents(cents(data.payment) + cents(data.extra)))} a month` : `Paying ${usd(data.payment)} a month`}</b>
            <button type="button" className="btn sm ghost" onClick={() => setMonthly(!monthly)} aria-pressed={monthly}>
              {monthly ? "By year" : "Every month"}
            </button>
          </div>
          <Schedule rows={data.schedule} monthly={monthly} />
        </>
      )}
      <div className="loan-acts">
        <button type="button" className="btn sm" onClick={() => setPaying(!paying)} aria-expanded={paying}>
          Pay extra now
        </button>
        {data.bitcoin && <span className="hint">Bitcoin at today's price, {usd(data.bitcoin.usd_per_btc)}.</span>}
      </div>
      {paying && (
        <ExtraPayment
          loan={loan}
          today={today}
          suggested={adding ? data.extra : ""}
          onDone={(message) => {
            setPaying(false);
            onPaid(message);
          }}
        />
      )}
    </section>
  );
}

/** What is owed over time: today's payment as a dashed line, with the extra as a solid one. */
function BalanceChart({ data }: { data: Payoff }) {
  const width = 600;
  const height = 120;
  const base = [data.owed, ...data.base.balances];
  const withExtra = data.with_extra ? [data.owed, ...data.schedule.map((row) => row.balance)] : null;
  const top = coordinate(data.owed) || 1;
  const months = Math.max(base.length, withExtra?.length ?? 0, 2) - 1;
  const line = (points: string[]) =>
    points.map((value, i) => `${i ? "L" : "M"}${((i / months) * width).toFixed(1)},${(height - (coordinate(value) / top) * height).toFixed(1)}`).join(" ");
  if (coordinate(data.owed) <= 0) return null;
  // The chart runs to whichever line ends last: today's payment, unless it never ends.
  const last = data.base.never ? data.with_extra?.payoff_date : data.base.payoff_date;
  return (
    <figure className="payoff-chart" aria-label="What is owed over time">
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img">
        {!data.base.never && <path d={line(base)} className={withExtra ? "payoff-line base" : "payoff-line"} />}
        {withExtra && <path d={line(withExtra)} className="payoff-line extra" />}
      </svg>
      <figcaption>
        <span>Today · {usd(data.owed)}</span>
        {data.with_extra && !data.base.never && <span className="payoff-key base">at today's payment</span>}
        {data.with_extra && <span className="payoff-key extra">with the extra · {monthOf(data.with_extra.payoff_date)}</span>}
        <span>{last ? `${monthOf(last)} · $0` : ""}</span>
      </figcaption>
    </figure>
  );
}

/** Every payment left, grouped into years unless each month is asked for. */
function Schedule({ rows, monthly }: { rows: Row[]; monthly: boolean }) {
  const groups = useMemo(() => {
    if (monthly) return rows.map((row) => ({ label: monthOf(row.date), ...row }));
    const years = new Map<
      string,
      {
        label: string;
        paid: bigint;
        interest: bigint;
        principal: bigint;
        balance: string;
      }
    >();
    for (const row of rows) {
      const year = row.date?.slice(0, 4) ?? "";
      const group = years.get(year) ?? {
        label: year,
        paid: 0n,
        interest: 0n,
        principal: 0n,
        balance: row.balance,
      };
      group.paid += cents(row.paid);
      group.interest += cents(row.interest);
      group.principal += cents(row.principal);
      group.balance = row.balance;
      years.set(year, group);
    }
    return [...years.values()].map((group) => ({
      label: group.label,
      paid: fromCents(group.paid),
      interest: fromCents(group.interest),
      principal: fromCents(group.principal),
      balance: group.balance,
    }));
  }, [rows, monthly]);
  return (
    <div className="payoff-table">
      <table>
        <thead>
          <tr>
            <th>{monthly ? "Month" : "Year"}</th>
            <th className="num">Paid</th>
            <th className="num">Interest</th>
            <th className="num">Principal</th>
            <th className="num">Owed after</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((group) => (
            <tr key={group.label}>
              <td>{group.label}</td>
              <td className="num">{usd(group.paid)}</td>
              <td className="num">{usd(group.interest)}</td>
              <td className="num">{usd(group.principal)}</td>
              <td className="num">{usd(group.balance)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A one-time payment beyond the monthly one. All of it lowers the balance; the monthly bill stays due. */
function ExtraPayment({ loan, today, suggested, onDone }: { loan: Loan; today: string; suggested: string; onDone: (message: string) => void }) {
  const [amount, setAmount] = useState(suggested);
  const [day, setDay] = useState(today);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function pay(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(`/loans/${loan.account_id}/payments`, "POST", {
        date: day,
        amount: clean(amount),
        extra: true,
      });
      onDone(`Paid ${usd(clean(amount))} extra on ${loan.name}. All of it came off the balance.`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <form className="entry loan-pay" onSubmit={pay} aria-label={`Pay extra on ${loan.name}`}>
      <label className="field">
        <span>Date paid</span>
        <input type="date" value={day} max={today} onChange={(event) => setDay(event.target.value)} required />
      </label>
      <label className="field">
        <span>Extra amount</span>
        <AmountInput value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="0.00" required />
      </label>
      <span
        style={{
          display: "flex",
          gap: "8px 16px",
          gridColumn: "1 / -1",
          flexWrap: "wrap",
          alignItems: "center",
        }}
      >
        <button className="btn primary" disabled={busy || !(Number(clean(amount)) > 0)}>
          {busy ? "Recording…" : "Record extra payment"}
        </button>
        <span className="hint">
          Paid from {loan.bill?.account ?? "the loan's account"}. It all goes to principal, so ask your lender to apply it that way. Next month's payment is
          still due.
        </span>
      </span>
      {error && (
        <p className="gate-error" role="alert" style={{ gridColumn: "1 / -1" }}>
          {error}
        </p>
      )}
    </form>
  );
}
