import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { AmountInput } from "../lib/AmountInput";
import { api } from "../../lib/api";
import type { Account } from "../../lib/types";
import { shortDate, usd } from "../lib/format";
import type { SavedBill } from "./BillEntry";
import { LoanPayoff } from "./LoanPayoff";

export interface Loan {
  account_id: number;
  name: string;
  kind: string;
  currency: "USD";
  owed: string;
  terms: {
    loan_kind: string;
    apr: string;
    payment: string;
    escrow: string;
    original_amount: string | null;
    start_date: string | null;
    term_months: number | null;
  } | null;
  bill: { id: number; description: string; amount: string; next_due: string; account_id: number; account: string } | null;
  projection: { months_left: number | null; payoff_date: string | null; interest_left: string | null; never: boolean } | null;
  next_split: { interest: string; principal: string; escrow: string } | null;
  paid_interest: string;
  paid_principal: string;
  payments: { date: string; principal: string; interest: string; escrow: string }[];
}

const KINDS: [string, string][] = [
  ["car", "Car"],
  ["student", "Student"],
  ["mortgage", "Mortgage"],
  ["personal", "Personal"],
  ["other", "Other"],
];
const PAY_FROM = ["checking", "savings", "cash", "credit_card"];
const clean = (value: string) => value.replace(/[$,\s%]/g, "");

/** The monthly payment that pays a loan off over its term: the standard amortizing payment, to the cent. */
export function scheduledPayment(amount: string, apr: string, months: string) {
  const principal = Number(clean(amount));
  const rate = Number(clean(apr)) / 1200;
  const count = Number(months);
  if (!(principal > 0) || !(count > 0) || !(rate >= 0) || !Number.isFinite(rate)) return null;
  const payment = rate === 0 ? principal / count : (principal * rate) / (1 - (1 + rate) ** -count);
  return (Math.round(payment * 100) / 100).toFixed(2);
}

function monthsText(months: number) {
  const years = Math.floor(months / 12);
  const rest = months % 12;
  return [years ? `${years} yr` : "", rest ? `${rest} mo` : ""].filter(Boolean).join(" ") || "0 mo";
}

/**
 * Add a loan with its terms, or put terms on a loan you already keep. The loan makes its own
 * monthly bill; paying that bill lowers the balance by the principal and spends only the interest.
 */
export function LoanEntry({
  accounts,
  loans,
  bills,
  today,
  target,
  onTarget,
  onSaved,
}: {
  accounts: Account[];
  loans: Loan[];
  bills: SavedBill[];
  today: string;
  /** The loan picked from the list below, or null for the first one without terms. */
  target: number | "new" | null;
  onTarget: (id: number | "new") => void;
  onSaved: (message: string) => void;
}) {
  const bare = loans.filter((loan) => !loan.terms);
  const chosen = target === "new" ? undefined : loans.find((loan) => loan.account_id === target) ?? (target === null ? bare[0] : undefined);
  const terms = chosen?.terms;
  const payFrom = accounts
    .filter((account) => PAY_FROM.includes(account.kind) && account.currency === "USD")
    .sort((a, b) => PAY_FROM.indexOf(a.kind) - PAY_FROM.indexOf(b.kind) || a.id - b.id);
  // Bills not yet tied to any debt, which an existing loan can take over instead of getting a second one.
  const free = bills.filter((bill) => bill.pays_account_id == null && bill.currency === "USD");
  const guessBill = chosen && !chosen.bill ? free.find((bill) => sameWords(bill.description, chosen.name)) : undefined;

  const [kind, setKind] = useState(terms?.loan_kind ?? "other");
  const [original, setOriginal] = useState(terms?.original_amount ?? "");
  const [apr, setApr] = useState(terms?.apr ?? "");
  const [months, setMonths] = useState(terms?.term_months ? String(terms.term_months) : "");
  // A loan already paid by a bill starts from that bill's amount.
  const [payment, setPayment] = useState(terms?.payment ?? chosen?.bill?.amount ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const key = chosen?.account_id ?? "new";
  // A different loan picked: start from its saved terms.
  useEffect(() => {
    setKind(terms?.loan_kind ?? (chosen?.kind === "mortgage" ? "mortgage" : "other"));
    setOriginal(terms?.original_amount ?? "");
    setApr(terms?.apr ?? "");
    setMonths(terms?.term_months ? String(terms.term_months) : "");
    setPayment(terms?.payment ?? chosen?.bill?.amount ?? "");
    setError("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const suggested = scheduledPayment(original, apr, months);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => clean(String(form.get(name) ?? ""));
    const body: Record<string, unknown> = {
      loan_kind: kind,
      apr: clean(apr),
      payment: clean(payment),
      escrow: kind === "mortgage" ? text("escrow") || "0" : "0",
      original_amount: clean(original) || null,
      start_date: form.get("start_date") || null,
      term_months: months ? Number(months) : null,
      paid_from: Number(form.get("paid_from")),
      next_due: form.get("next_due"),
      bill_id: form.get("bill_id") ? Number(form.get("bill_id")) : null,
    };
    setBusy(true);
    setError("");
    try {
      let saved: Loan;
      if (chosen) saved = await api<Loan>(`/loans/${chosen.account_id}`, "PUT", body);
      else saved = await api<Loan>("/loans", "POST", { ...body, name: String(form.get("name")).trim(), owed: text("owed") });
      // Move on to the next loan still missing its terms, if there is one.
      const next = bare.find((loan) => loan.account_id !== saved.account_id);
      onTarget(next ? next.account_id : saved.account_id);
      onSaved(
        chosen
          ? `Saved the terms for ${saved.name}. Its payment is now split into interest and principal.`
          : `Added ${saved.name}. It shows under Accounts as money owed, with its monthly payment under Bills.`,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!payFrom.length) return <p className="sub">A loan needs a dollar account to pay it from. Add a checking account under Accounts first.</p>;

  return (
    <>
      <form key={`${key}-${chosen?.bill?.next_due}-${chosen?.bill?.account_id}`} className="entry" onSubmit={save}>
        <label className="field">
          <span>Which loan</span>
          <select value={chosen ? String(chosen.account_id) : "new"} onChange={(event) => onTarget(event.target.value === "new" ? "new" : Number(event.target.value))} autoFocus>
            {loans.map((loan) => (
              <option key={loan.account_id} value={loan.account_id}>
                {loan.name}
                {loan.terms ? "" : " (no terms yet)"}
              </option>
            ))}
            <option value="new">A new loan</option>
          </select>
        </label>
        {!chosen && (
          <>
            <label className="field">
              <span>Name</span>
              <input name="name" required maxLength={120} placeholder="Car loan, student loan…" />
            </label>
            <label className="field">
              <span>Owed today</span>
              <AmountInput name="owed" placeholder="0.00" required />
            </label>
          </>
        )}
        <label className="field">
          <span>Kind</span>
          <select value={kind} onChange={(event) => setKind(event.target.value)}>
            {KINDS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Interest rate (APR %)</span>
          <input value={apr} onChange={(event) => setApr(event.target.value)} inputMode="decimal" placeholder="6.75" required />
        </label>
        <label className="field">
          <span>Borrowed at the start</span>
          <AmountInput value={original} onChange={(event) => setOriginal(event.target.value)} placeholder="optional" />
        </label>
        <label className="field">
          <span>Term (months)</span>
          <input value={months} onChange={(event) => setMonths(event.target.value.replace(/\D/g, ""))} inputMode="numeric" placeholder="60" />
        </label>
        <label className="field">
          <span>First payment date</span>
          <input name="start_date" type="date" defaultValue={terms?.start_date ?? ""} />
        </label>
        <label className="field">
          <span>Monthly payment</span>
          <AmountInput value={payment} onChange={(event) => setPayment(event.target.value)} placeholder="0.00" required />
        </label>
        {kind === "mortgage" && (
          <label className="field">
            <span>Escrow each month</span>
            <AmountInput name="escrow" defaultValue={terms?.escrow ?? ""} placeholder="0.00" />
          </label>
        )}
        <label className="field">
          <span>Next due</span>
          <input name="next_due" type="date" defaultValue={chosen?.bill?.next_due ?? today} required />
        </label>
        <label className="field">
          <span>Paid from</span>
          <select name="paid_from" defaultValue={chosen?.bill?.account_id ?? guessBill?.account_id ?? payFrom[0].id}>
            {payFrom.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </select>
        </label>
        {chosen && !chosen.bill && free.length > 0 && (
          <label className="field">
            <span>Its payment bill</span>
            <select name="bill_id" defaultValue={guessBill?.id ?? ""}>
              <option value="">Make a new one</option>
              {free.map((bill) => (
                <option key={bill.id} value={bill.id}>
                  Use “{bill.description}”
                </option>
              ))}
            </select>
          </label>
        )}
        <span style={{ display: "flex", gap: "8px 16px", gridColumn: "1 / -1", flexWrap: "wrap", alignItems: "center" }}>
          <button className="btn primary" disabled={busy}>
            {busy ? "Saving…" : chosen ? (terms ? "Save terms" : "Add terms") : "Add loan"} <kbd>⏎</kbd>
          </button>
          {suggested && suggested !== Number(clean(payment) || 0).toFixed(2) && (
            <button type="button" className="btn sm ghost" onClick={() => setPayment(suggested)}>
              These terms work out to {usd(suggested)} a month. Use it
            </button>
          )}
        </span>
      </form>
      <p className="hint">
        Each payment is split the way a lender does: a month of interest on what is owed is spending, the rest lowers the balance
        {kind === "mortgage" ? ", and escrow is spending on housing" : ""}. If your statement shows different numbers, type them when you pay.
      </p>
      {error && (
        <p className="gate-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** Rough match between a bill's name and a loan's, to offer the bill that is probably this loan's. */
function sameWords(a: string, b: string) {
  const words = (text: string) => new Set(text.toLowerCase().split(/\W+/).filter((word) => word.length > 2 && !["loan", "payment", "the"].includes(word)));
  const left = words(a);
  return [...words(b)].some((word) => left.has(word));
}

/** Every loan: what is owed, the terms, when it ends, and paying this month's payment. */
export function LoanList({ loans, today, onTerms, onPaid }: { loans: Loan[]; today: string; onTerms: (id: number) => void; onPaid: (message: string) => void }) {
  const [paying, setPaying] = useState<number | null>(null);
  const [planning, setPlanning] = useState<number | null>(null);
  if (!loans.length) return <div className="sub">No loans yet. Add one above and it shows here with its payoff date.</div>;
  return (
    <div className="loans">
      {loans.map((loan) => (
        <div key={loan.account_id} className="loan">
          <div className="loan-top">
            <span className="loan-name">
              <b>{loan.name}</b>
              {loan.terms && <span className="tag">{KINDS.find(([value]) => value === loan.terms!.loan_kind)?.[1] ?? "Loan"}</span>}
            </span>
            <span className="num loan-owed">
              {usd(loan.owed)} <small className="sub">owed</small>
            </span>
          </div>
          {loan.terms ? (
            <div className="loan-facts">
              <span>
                <small>Rate</small> {loan.terms.apr}%
              </span>
              <span>
                <small>Payment</small> {usd(loan.bill?.amount ?? loan.terms.payment)}
                {loan.bill ? ` on ${shortDate(loan.bill.next_due)}` : ""}
              </span>
              {loan.next_split && (
                <span>
                  <small>Next split</small> {usd(loan.next_split.principal)} principal · {usd(loan.next_split.interest)} interest
                  {Number(loan.next_split.escrow) > 0 ? ` · ${usd(loan.next_split.escrow)} escrow` : ""}
                </span>
              )}
              <span>
                <small>Paid off</small>{" "}
                {loan.projection?.never
                  ? "never at this payment: it does not cover the interest"
                  : loan.projection?.payoff_date
                    ? `${new Date(`${loan.projection.payoff_date}T00:00`).toLocaleDateString(undefined, { month: "short", year: "numeric" })} · ${monthsText(loan.projection.months_left ?? 0)}`
                    : "—"}
              </span>
              {loan.projection?.interest_left && (
                <span>
                  <small>Interest still to pay</small> {usd(loan.projection.interest_left)}
                </span>
              )}
              {Number(loan.paid_principal) + Number(loan.paid_interest) > 0 && (
                <span>
                  <small>Paid here so far</small> {usd(loan.paid_principal)} principal · {usd(loan.paid_interest)} interest
                </span>
              )}
            </div>
          ) : (
            <div className="sub">No terms yet, so its payments count as spending and the balance never goes down. Add its rate and payment to fix that.</div>
          )}
          <div className="loan-acts">
            {loan.terms && loan.bill && (
              <button className="btn sm" onClick={() => setPaying(paying === loan.account_id ? null : loan.account_id)} aria-expanded={paying === loan.account_id}>
                Pay
              </button>
            )}
            {loan.terms && Number(loan.owed) > 0 && (
              <button className="btn sm" onClick={() => setPlanning(planning === loan.account_id ? null : loan.account_id)} aria-expanded={planning === loan.account_id}>
                Payoff
              </button>
            )}
            <button className="btn sm ghost" onClick={() => onTerms(loan.account_id)}>
              {loan.terms ? "Change terms" : "Add terms"}
            </button>
          </div>
          {planning === loan.account_id && loan.terms && <LoanPayoff loan={loan} today={today} onPaid={onPaid} />}
          {paying === loan.account_id && loan.bill && (
            <PayLoan
              loan={loan}
              today={today}
              onDone={(message) => {
                setPaying(null);
                onPaid(message);
              }}
            />
          )}
        </div>
      ))}
    </div>
  );
}

/** Record this month's payment. The split is worked out; a statement's own figures can replace it. */
function PayLoan({ loan, today, onDone }: { loan: Loan; today: string; onDone: (message: string) => void }) {
  const [day, setDay] = useState(today);
  const [amount, setAmount] = useState(loan.bill!.amount);
  const [interest, setInterest] = useState("");
  const [escrow, setEscrow] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [byHand, setByHand] = useState(false);

  // The worked-out split for this amount and day, until the person types their statement's figures.
  useEffect(() => {
    if (byHand || !clean(amount)) return;
    let alive = true;
    api<{ interest: string; escrow: string; principal: string }>(`/loans/${loan.account_id}/split?amount=${encodeURIComponent(clean(amount))}&day=${day}`)
      .then((parts) => {
        if (!alive) return;
        setInterest(parts.interest);
        setEscrow(parts.escrow);
        setError("");
      })
      .catch((e) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [amount, day, byHand, loan.account_id]);

  const principal = Number(clean(amount) || 0) - Number(clean(interest) || 0) - Number(clean(escrow) || 0);

  async function pay(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(`/loans/${loan.account_id}/payments`, "POST", {
        date: day,
        amount: clean(amount),
        interest: clean(interest) || null,
        escrow: clean(escrow) || null,
      });
      onDone(`Paid ${loan.name}: ${usd(principal.toFixed(2))} off the balance, ${usd(clean(interest) || "0")} interest.`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <form className="entry loan-pay" onSubmit={pay} aria-label={`Pay ${loan.name}`}>
      <label className="field">
        <span>Date paid</span>
        <input type="date" value={day} max={today} onChange={(event) => setDay(event.target.value)} required />
      </label>
      <label className="field">
        <span>Amount paid</span>
        <AmountInput value={amount} onChange={(event) => setAmount(event.target.value)} required />
      </label>
      <label className="field">
        <span>Interest</span>
        <AmountInput
          value={interest}
          onChange={(event) => {
            setByHand(true);
            setInterest(event.target.value);
          }}
        />
      </label>
      {(loan.terms?.loan_kind === "mortgage" || Number(loan.terms?.escrow ?? 0) > 0) && (
        <label className="field">
          <span>Escrow</span>
          <AmountInput
            value={escrow}
            onChange={(event) => {
              setByHand(true);
              setEscrow(event.target.value);
            }}
          />
        </label>
      )}
      <span className="field">
        <span>Off the balance</span>
        <b className="num loan-principal">{principal >= 0 ? usd(principal.toFixed(2)) : "—"}</b>
      </span>
      <span style={{ display: "flex", gap: "8px 16px", gridColumn: "1 / -1", flexWrap: "wrap", alignItems: "center" }}>
        <button className="btn primary" disabled={busy || principal < 0}>
          {busy ? "Recording…" : "Record payment"}
        </button>
        <span className="hint">Paid from {loan.bill!.account}. Pays the bill due {shortDate(loan.bill!.next_due)}.</span>
      </span>
      {error && (
        <p className="gate-error" role="alert" style={{ gridColumn: "1 / -1" }}>
          {error}
        </p>
      )}
    </form>
  );
}
