import { useState } from "react";
import type { FormEvent } from "react";
import { AmountInput } from "../lib/AmountInput";
import { api } from "../../lib/api";
import type { Account, Category } from "../../lib/types";
import { btc, shortDate, usd } from "../lib/format";

export interface SavedBill {
  id: number;
  account_id: number;
  category_id: number;
  description: string;
  amount: string;
  frequency: string;
  next_due: string;
  account: string;
  category: string;
  currency: "USD" | "BITCOIN";
  pays_account_id: number | null;
}

const FREQUENCIES: [string, string][] = [
  ["monthly", "Every month"],
  ["weekly", "Every week"],
  ["biweekly", "Every two weeks"],
  ["quarterly", "Every 3 months"],
  ["semiannual", "Every 6 months"],
  ["yearly", "Every year"],
  ["once", "One time"],
];
const EVERY = Object.fromEntries(FREQUENCIES.map(([value, label]) => [value, label.toLowerCase()]));
const PAY_FROM = ["checking", "credit_card", "cash", "savings", "bitcoin_wallet"];
const clean = (value: FormDataEntryValue | null) => String(value ?? "").replace(/[$₿,\s]/g, "");

/** The first category that exists by one of these names; any expense category can still be picked. */
function guess(categories: Category[], names: string[]) {
  for (const name of names) {
    const found = categories.find((category) => category.name.toLowerCase() === name);
    if (found) return found;
  }
  return categories[0];
}

/** Add a bill that comes back. Saving never records a payment: pay it when the money actually leaves. */
export function BillEntry({
  accounts,
  categories,
  today,
  onSaved,
}: {
  accounts: Account[];
  categories: Category[];
  today: string;
  onSaved: (message: string) => void;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const payFrom = accounts
    .filter((account) => PAY_FROM.includes(account.kind))
    .sort((a, b) => PAY_FROM.indexOf(a.kind) - PAY_FROM.indexOf(b.kind) || a.id - b.id);
  const [fromId, setFromId] = useState("");
  const source = payFrom.find((account) => String(account.id) === fromId) ?? payFrom[0];
  const expense = categories.filter((category) => category.kind === "expense");
  const bitcoin = source?.currency === "BITCOIN";

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!source) return setError("Add a checking account or card to pay bills from first.");
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name") ?? "").trim();
    setBusy(true);
    setError("");
    try {
      await api("/recurring-bills", "POST", {
        transaction: {
          kind: "expense",
          date: form.get("due"),
          account_id: source.id,
          category_id: Number(form.get("category_id")),
          amount: clean(form.get("amount")),
          description: name,
          notes: "",
        },
        frequency: form.get("frequency") ?? "monthly",
        record_now: false,
      });
      onSaved(`Added ${name}. Saving a bill never records a payment.`);
      setFormKey((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!payFrom.length)
    return <p className="sub">A bill needs an account to be paid from. Add a checking account or card under Accounts first.</p>;
  if (!expense.length) return <p className="sub">A bill needs an expense category, and this ledger has none yet.</p>;
  const preset = guess(expense, ["utilities", "bills", "housing"]);

  return (
    <>
      <form key={formKey} className="entry" onSubmit={save}>
        <label className="field">
          <span>Name</span>
          <input name="name" required maxLength={500} placeholder="Rent, electric, phone…" autoFocus />
        </label>
        <label className="field">
          <span>Amount{bitcoin ? " (₿)" : ""}</span>
          <AmountInput name="amount" placeholder={bitcoin ? "0" : "0.00"} required />
        </label>
        <label className="field">
          <span>How often</span>
          <select name="frequency" defaultValue="monthly">
            {FREQUENCIES.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Next due</span>
          <input name="due" type="date" defaultValue={today} required />
        </label>
        <label className="field">
          <span>Category</span>
          <select name="category_id" defaultValue={preset?.id}>
            {expense.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Paid from</span>
          <select value={String(source.id)} onChange={(event) => setFromId(event.target.value)}>
            {payFrom.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </select>
        </label>
        <span style={{ display: "flex", gap: "8px 16px", gridColumn: "1 / -1", flexWrap: "wrap", alignItems: "center" }}>
          <button className="btn primary" disabled={busy}>
            {busy ? "Adding…" : "Add bill"} <kbd>⏎</kbd>
          </button>
          <span className="hint">Rent, utilities, phone, insurance, subscriptions. A loan goes under Loans, so its payments lower what you owe.</span>
        </span>
      </form>
      {error && (
        <p className="gate-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** The bills you have set up, soonest first. */
export function BillList({ bills, accounts, onOpen }: { bills: SavedBill[]; accounts: Account[]; onOpen: () => void }) {
  if (!bills.length) return <div className="sub">No bills yet. Add rent, utilities or a loan above and they show here.</div>;
  const debtName = (id: number | null) => accounts.find((account) => account.id === id)?.name;
  return (
    <div style={{ overflow: "hidden" }}>
      <table className="log">
        <thead>
          <tr>
            <th>Next due</th>
            <th>Bill</th>
            <th className="hide-s">How often</th>
            <th className="hide-s">Paid from</th>
            <th className="r">Amount</th>
            <th className="r hide-s">Change</th>
          </tr>
        </thead>
        <tbody>
          {bills.map((bill) => (
            <tr key={bill.id}>
              <td className="num dim">{shortDate(bill.next_due)}</td>
              <td className="w">
                {bill.description}
                {bill.pays_account_id != null && <span className="tag" style={{ marginLeft: 8 }}>pays {debtName(bill.pays_account_id) ?? "a debt"}</span>}
              </td>
              <td className="dim hide-s">{EVERY[bill.frequency] ?? bill.frequency}</td>
              <td className="dim hide-s">{bill.account}</td>
              <td className="num r">{bill.currency === "USD" ? usd(bill.amount) : btc(bill.amount)}</td>
              <td className="r hide-s">
                <button className="btn sm ghost" onClick={onOpen} aria-label={`Change ${bill.description} on the Bills page`}>
                  On Bills
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
