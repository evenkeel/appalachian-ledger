import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { categories, transactions } from "../test/fixture";

const calls: { path: string; method: string; body?: unknown }[] = [];
const accounts = [
  // A bitcoin wallet created first must not become the default place an expense is paid from.
  { id: 1, name: "Spending wallet", kind: "bitcoin_wallet", role: "asset", currency: "BITCOIN", archived: false },
  { id: 3, name: "Everyday checking", kind: "checking", role: "asset", currency: "USD", archived: false },
  { id: 8, name: "Ridgeline Visa", kind: "credit_card", role: "liability", currency: "USD", archived: false },
  { id: 5, name: "Cold storage", kind: "bitcoin_wallet", role: "asset", currency: "BITCOIN", archived: false },
  { id: 6, name: "Old account", kind: "checking", role: "asset", currency: "USD", archived: true },
];
const bills = [
  { id: 9, account_id: 3, category_id: 2, description: "Rent", amount: "1400.00", frequency: "monthly", next_due: "2026-12-05", account: "Everyday checking", category: "Groceries", currency: "USD", pays_account_id: null },
];
const loans = [
  {
    account_id: 31,
    name: "Gooding loan",
    kind: "loan",
    currency: "USD",
    owed: "8000.00",
    terms: null,
    bill: null,
    projection: null,
    next_split: null,
    paid_interest: "0.00",
    paid_principal: "0.00",
    payments: [],
  },
  {
    account_id: 32,
    name: "Electrical work loan",
    kind: "loan",
    currency: "USD",
    owed: "4000.00",
    terms: { loan_kind: "personal", apr: "9", payment: "275.00", escrow: "0.00", original_amount: null, start_date: null, term_months: null },
    bill: { id: 12, description: "Electrical work loan payment", amount: "275.00", next_due: "2026-12-10", account_id: 3, account: "Everyday checking" },
    projection: { months_left: 16, payoff_date: "2028-03-10", interest_left: "246.10", never: false },
    next_split: { interest: "30.00", principal: "245.00", escrow: "0.00" },
    paid_interest: "0.00",
    paid_principal: "0.00",
    payments: [],
  },
];
const row = (date: string, balance: string) => ({ date, paid: "275.00", interest: "30.00", principal: "245.00", balance });
// $275 a month from Dec 2026; $100 extra brings the last payment in by four months.
const payoff = (path: string) => {
  const extra = new URLSearchParams(path.split("?")[1]).get("extra") ?? "0";
  const adding = Number(extra) > 0;
  return {
    owed: "4000.00",
    apr: "9",
    payment: "275.00",
    extra: adding ? "100.00" : "0.00",
    first_due: "2026-12-10",
    base: { months_left: 16, payoff_date: "2028-03-10", interest_left: "246.10", never: false, balances: ["3755.00", "3510.00", "0.00"] },
    with_extra: adding ? { months_left: 12, payoff_date: "2027-11-10", interest_left: "180.00", never: false } : null,
    months_sooner: adding ? 4 : null,
    interest_saved: adding ? "66.10" : null,
    schedule: [row("2026-12-10", "3755.00"), row("2027-01-10", "3510.00"), row("2027-02-10", "0.00")],
    bitcoin: { usd_per_btc: "100000.00", owed: "4000000", interest_left: adding ? "180000" : "246100", interest_saved: adding ? "66100" : null },
  };
};
let preferences: { payee_rules?: { match: string; category_id: number; account_id: number | null }[]; category_payment_defaults?: Record<string, number> } = {};
vi.mock("../../lib/api", () => ({
  api: vi.fn(async (path: string, method = "GET", body?: unknown) => {
    calls.push({ path, method, body });
    if (path === "/transactions" && method === "GET") return transactions;
    if (path === "/accounts" && method === "GET") return accounts;
    if (path === "/categories") return categories;
    if (path === "/settings") return { preferences };
    if (path === "/settings/payee-rules") return { ok: true };
    if (path === "/recurring-bills" && method === "GET") return bills;
    if (path === "/loans" && method === "GET") return loans;
    if (path.includes("/payoff")) return payoff(path);
    if (path.startsWith("/loans/") && path.includes("/split")) return { owed: "8000.00", principal: "230.00", interest: "45.00", escrow: "0.00" };
    if (path.startsWith("/loans")) return { ...loans[0], account_id: 31 };
    if (path === "/accounts" && method === "POST") return { id: 42 };
    if (path === "/recurring-bills" && method === "POST") return { id: 77 };
    return { ...transactions[0], ...(body as object), description: (body as { description?: string })?.description ?? "x", purchase_cost: null };
  }),
}));

import { Activity } from "./Activity";

const show = async () => {
  render(<Activity />);
  await screen.findByText("7 of 7 in the ledger");
};
const form = () => screen.getByLabelText("New entry");
const set = (label: string | RegExp, value: string) => fireEvent.change(within(form()).getByLabelText(label), { target: { value } });
const writes = () => calls.filter((call) => call.method !== "GET");

beforeEach(() => {
  preferences = {};
  calls.length = 0;
  window.scrollTo = vi.fn();
});

describe("transactions", () => {
  it("records an expense with the exact amount typed and keeps the form open", async () => {
    await show();
    set("Payee or note", "Mountain Market");
    set("Amount", "$1,042.18");
    set("Date", "2026-11-18");
    fireEvent.click(within(form()).getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      path: "/transactions",
      method: "POST",
      body: { date: "2026-11-18", kind: "expense", account_id: 3, amount: "1042.18", description: "Mountain Market", category_id: 2 },
    });
    // No price was saved for that date: say so, and never guess one later.
    expect(await screen.findByRole("status")).toHaveTextContent("No bitcoin price was saved");
    expect(within(form()).getByLabelText("Payee or note")).toHaveValue("");
  });

  it("records a bitcoin buy as a transfer with the bitcoin actually received", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Bitcoin buy" }));
    set("Dollars paid", "400");
    set("Bitcoin received (₿)", "₿334,300");
    fireEvent.click(within(form()).getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toMatchObject({ kind: "transfer", account_id: 3, destination_id: 1, amount: "400", destination_amount: "334300", description: "Bitcoin buy" });
    expect(writes()[0].body).not.toHaveProperty("category_id");
  });

  it("lists the kinds with Bitcoin buy second, then Bills and Loans", async () => {
    await show();
    const kinds = within(screen.getByRole("group", { name: "Kind of entry" })).getAllByRole("button");
    expect(kinds.map((button) => button.textContent)).toEqual(["Expense", "Bitcoin buy", "Bills", "Loans", "Payment", "Income", "Transfer", "Bitcoin sale"]);
  });

  it("shows only the open tab's entries until asked for all of them", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Bitcoin buy" }));
    expect(screen.getByText("0 of 7 in the ledger")).toBeInTheDocument();
    expect(screen.getByText("No bitcoin buys yet.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "All entries" }));
    expect(screen.getByText("7 of 7 in the ledger")).toBeInTheDocument();
    // Another tab goes back to showing only its own kind.
    fireEvent.click(screen.getByRole("button", { name: "Income" }));
    expect(screen.getByText("0 of 7 in the ledger")).toBeInTheDocument();
  });

  it("adds a recurring bill from the entry form and lists the bills below", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Bills" }));
    expect(screen.getByText("1 set up")).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "Rent" })).toBeInTheDocument();
    set("Name", "Electric");
    set(/^Amount/, "95");
    set("Next due", "2026-12-20");
    fireEvent.click(within(form()).getByRole("button", { name: /^Add bill/ }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      path: "/recurring-bills",
      method: "POST",
      body: { transaction: { kind: "expense", date: "2026-12-20", account_id: 3, category_id: 2, amount: "95", description: "Electric", notes: "" }, frequency: "monthly", record_now: false },
    });
    expect(await screen.findByRole("status")).toHaveTextContent("Added Electric");
  });

  it("puts terms on a loan already kept, starting with the one missing them", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Loans" }));
    expect(screen.getByText("$12,000.00 owed")).toBeInTheDocument();
    expect(screen.getByText(/No terms yet/)).toBeInTheDocument();
    expect(within(form()).getByLabelText("Which loan")).toHaveValue("31");
    set("Interest rate (APR %)", "6.5");
    set("Borrowed at the start", "12,000");
    set("Term (months)", "60");
    // The terms work out a payment to the cent; using it fills the payment.
    fireEvent.click(within(form()).getByRole("button", { name: /work out to \$234\.79 a month/ }));
    expect(within(form()).getByLabelText("Monthly payment")).toHaveValue("234.79");
    set("Next due", "2026-12-15");
    fireEvent.click(within(form()).getByRole("button", { name: /^Add terms/ }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      path: "/loans/31",
      method: "PUT",
      body: {
        loan_kind: "other",
        apr: "6.5",
        payment: "234.79",
        escrow: "0",
        original_amount: "12000",
        start_date: null,
        term_months: 60,
        paid_from: 3,
        next_due: "2026-12-15",
        bill_id: null,
      },
    });
  });

  it("pays a loan with the split worked out, and takes the statement's interest when typed", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Loans" }));
    expect(screen.getByText(/Mar 2028/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Pay" }));
    const paying = screen.getByRole("form", { name: "Pay Electrical work loan" });
    await waitFor(() => expect(within(paying).getByLabelText("Interest")).toHaveValue("45.00"));
    fireEvent.change(within(paying).getByLabelText("Interest"), { target: { value: "31.20" } });
    expect(paying).toHaveTextContent("$243.80");
    fireEvent.click(within(paying).getByRole("button", { name: "Record payment" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({ path: "/loans/32/payments", method: "POST", body: { date: expect.any(String), amount: "275.00", interest: "31.20", escrow: "0.00" } });
  });

  it("shows the payoff, what an extra amount saves, and records an extra payment as all principal", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Loans" }));
    fireEvent.click(screen.getByRole("button", { name: "Payoff" }));
    const view = await screen.findByRole("region", { name: "Payoff for Electrical work loan" });
    await within(view).findByText(/Mar 2028 · 1 year 4 months/);
    expect(view).toHaveTextContent("₿246,100");
    // Years are summed from the months: 2027 has two $275 payments.
    const year = within(view).getByRole("row", { name: /^2027/ });
    expect(year).toHaveTextContent("$550.00");
    fireEvent.change(within(view).getByLabelText("Extra each month"), { target: { value: "100" } });
    await within(view).findByText("4 months sooner");
    expect(view).toHaveTextContent("Interest saved$66.10₿66,100");
    expect(calls.some((call) => call.path === "/loans/32/payoff?extra=100")).toBe(true);
    fireEvent.click(within(view).getByRole("button", { name: "Every month" }));
    expect(within(view).getAllByRole("row")).toHaveLength(4);
    fireEvent.click(within(view).getByRole("button", { name: "Pay extra now" }));
    const extra = screen.getByRole("form", { name: "Pay extra on Electrical work loan" });
    expect(within(extra).getByLabelText("Extra amount")).toHaveValue("100.00");
    fireEvent.click(within(extra).getByRole("button", { name: "Record extra payment" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({ path: "/loans/32/payments", method: "POST", body: { date: expect.any(String), amount: "100.00", extra: true } });
  });

  it("suggests past payees only while typing, and closes the list on a pick or Escape", async () => {
    await show();
    const payee = within(form()).getByLabelText("Payee or note");
    payee.focus();
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.change(payee, { target: { value: "din" } });
    const list = screen.getByRole("listbox");
    expect(within(list).getAllByRole("option").map((option) => option.textContent).sort()).toEqual(["Dining 11", "Dining 20"]);
    fireEvent.keyDown(payee, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.change(payee, { target: { value: "dini" } });
    fireEvent.mouseDown(within(screen.getByRole("listbox")).getAllByRole("option")[0]);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(payee).toHaveValue("Dining 20");
    expect(within(form()).getByLabelText("Category")).toHaveValue("3");
  });

  it("on a transfer into a bitcoin wallet, offers only bitcoin accounts to send from", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Transfer" }));
    const options = (label: string) => within(within(form()).getByLabelText(label)).getAllByRole("option").map((option) => option.textContent);
    // Checking is the only dollar account, so there is nowhere to transfer it: a card is paid with a payment.
    expect(options("From")).toEqual(["Spending wallet", "Cold storage"]);
    expect(options("To")).toEqual(["Spending wallet", "Cold storage"]);
    expect(within(form()).getByLabelText("To")).toHaveValue("5");

    set("To", "5");
    expect(options("From")).toEqual(["Spending wallet"]);
    expect(within(form()).getByLabelText("From")).toHaveValue("1");
    set("Note", "Move to cold storage");
    set("Amount (₿)", "250,000");
    fireEvent.click(within(form()).getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toEqual({ date: expect.any(String), kind: "transfer", account_id: 1, destination_id: 5, amount: "250000", description: "Move to cold storage" });
  });

  it("records a bitcoin sale with the bitcoin sold and the dollars actually received", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Bitcoin sale" }));
    const options = (label: string) => within(within(form()).getByLabelText(label)).getAllByRole("option").map((option) => option.textContent);
    expect(options("From")).toEqual(["Spending wallet", "Cold storage"]);
    expect(options("Dollars into")).toEqual(["Everyday checking"]);
    set("From", "5");
    set("Bitcoin sold (₿)", "₿420,000");
    set("Dollars received", "$498.12");
    fireEvent.click(within(form()).getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toEqual({ date: expect.any(String), kind: "transfer", account_id: 5, destination_id: 3, amount: "420000", destination_amount: "498.12", description: "Bitcoin sale" });
  });

  it("records paying a card as a payment, never a transfer, named for the card when no note is typed", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Payment" }));
    const options = (label: string) => within(within(form()).getByLabelText(label)).getAllByRole("option").map((option) => option.textContent);
    expect(options("Paid from")).toEqual(["Everyday checking"]);
    expect(options("Card or loan")).toEqual(["Ridgeline Visa"]);
    set("Amount", "125.50");
    fireEvent.click(within(form()).getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toEqual({ date: expect.any(String), kind: "transfer", account_id: 3, destination_id: 8, amount: "125.50", description: "Payment to Ridgeline Visa" });
  });

  it("never offers an archived account", async () => {
    await show();
    const paidFrom = within(form()).getByLabelText("Paid from");
    expect(within(paidFrom).queryByText("Old account")).toBeNull();
    expect(within(paidFrom).getByText("Ridgeline Visa")).toBeInTheDocument();
  });

  it("corrects an entry by replacing it, not editing it", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Edit Groceries 21, 2026-11-03" }));
    const correcting = screen.getByLabelText("Edit entry");
    expect(within(correcting).getByLabelText("Amount")).toHaveValue("91.80");
    fireEvent.change(within(correcting).getByLabelText("Amount"), { target: { value: "95.00" } });
    fireEvent.click(within(correcting).getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ path: "/transactions/21", method: "PUT", body: { amount: "95.00", date: "2026-11-03", category_id: 2 } });
    expect(await screen.findByRole("status")).toHaveTextContent("reversed and replaced");
  });

  it("removes an entry only after a confirm step", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Remove Dining 20, 2026-11-02" }));
    expect(writes()).toHaveLength(0);
    const sheet = screen.getByRole("dialog", { name: "Remove Dining 20" });
    expect(sheet).toHaveTextContent("removed by a reversal entry");
    fireEvent.click(within(sheet).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(writes()).toEqual([{ path: "/transactions/20", method: "DELETE", body: undefined }]));
  });

  it("searches, and moves and corrects with the keyboard", async () => {
    await show();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "dining" } });
    expect(screen.getByText("2 of 7 in the ledger")).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "j" });
    fireEvent.keyDown(document.body, { key: "e" });
    expect(screen.getByLabelText("Edit entry")).toHaveTextContent("replaces “Dining 20”");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.getByLabelText("New entry")).toBeInTheDocument();
  });

  it("files a payee by its saved rule, and pays from the rule's account", async () => {
    preferences = { payee_rules: [{ match: "trailhead", category_id: 4, account_id: 8 }] };
    await show();
    set("Payee or note", "Trailhead Fuel #12");
    expect(within(form()).getByLabelText("Category")).toHaveValue("4");
    expect(within(form()).getByLabelText("Paid from")).toHaveValue("8");
    set("Amount", "48.10");
    fireEvent.click(within(form()).getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toMatchObject({ category_id: 4, account_id: 8, amount: "48.10", description: "Trailhead Fuel #12" });
  });

  it("fills a payee seen before, and leaves a category picked by hand alone", async () => {
    await show();
    set("Payee or note", "Dining 20");
    expect(within(form()).getByLabelText("Category")).toHaveValue("3");
    expect(within(form()).getByLabelText("Amount")).toHaveValue("22.40");
    set("Category", "4");
    set("Payee or note", "Groceries 21");
    expect(within(form()).getByLabelText("Category")).toHaveValue("4");
  });

  it("uses a category's usual account unless the account was picked by hand", async () => {
    preferences = { category_payment_defaults: { "3": 8 } };
    await show();
    set("Category", "3");
    expect(within(form()).getByLabelText("Paid from")).toHaveValue("8");
    set("Paid from", "3");
    set("Category", "2");
    set("Category", "3");
    expect(within(form()).getByLabelText("Paid from")).toHaveValue("3");
  });

  it("remembers a payee only when asked, after the entry is saved", async () => {
    preferences = { payee_rules: [{ match: "old rule", category_id: 2, account_id: null }] };
    await show();
    set("Payee or note", "Blue Ridge Coffee");
    set("Category", "3");
    set("Amount", "6.50");
    fireEvent.click(within(form()).getByLabelText(/Always file this payee under Dining/));
    fireEvent.click(within(form()).getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[0].path).toBe("/transactions");
    expect(writes()[1]).toEqual({
      path: "/settings/payee-rules",
      method: "PUT",
      body: {
        payee_rules: [
          { match: "old rule", category_id: 2, account_id: null },
          { match: "Blue Ridge Coffee", category_id: 3, account_id: 3 },
        ],
      },
    });
    expect(await screen.findByRole("status")).toHaveTextContent("will be filed under Dining from now on");
  });

  it("marks an expense with no saved price as missing", async () => {
    await show();
    expect(screen.queryByText("no price saved")).toBeNull();
    expect(screen.getAllByText("₿77,300").length).toBeGreaterThan(0);
  });
});
