import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { categories, empty, periods, reading, report, transactions } from "../test/fixture";
import type { Period } from "./history";
import type { DashboardData } from "./types";
import { act } from "@testing-library/react";
import { setPrivate } from "../lib/privacy";

const calls: { path: string; method: string; body?: unknown }[] = [];
let current: DashboardData = reading;
let history: Period[] = periods;
vi.mock("../../lib/api", () => ({
  setCsrf: () => {},
  api: vi.fn(async (path: string, method = "GET", body?: unknown) => {
    calls.push({ path, method, body });
    if (path === "/dashboard") return current;
    if (path.startsWith("/transactions")) return current === empty ? [] : transactions.filter((row) => !current.first_entry_date || row.date >= current.first_entry_date);
    if (path === "/categories") return categories;
    if (path.startsWith("/reports")) return current === empty ? { month: "2026-11", dual: { USD: { income_categories: [], categories: [] }, BITCOIN: { income_categories: [], categories: [] } } } : report;
    if (path.startsWith("/spending-history")) return { periods: history };
    if (path === "/stack/history")
      return {
        months: [
          { month: "2026-09", held: "20900000", stack_rate: "10.0", buys: 2, bought: "300000", paid_usd: "350.00" },
          { month: "2026-10", held: "21400000", stack_rate: null, buys: 1, bought: "500000", paid_usd: "600.00" },
          { month: "2026-11", held: "21932000", stack_rate: "16.1", buys: 2, bought: "532000", paid_usd: "600.00" },
        ],
      };
    if (path === "/income")
      return {
        status: "ready",
        months: [
          { month: "2026-09", usd: "3000.00", bitcoin: "2600000" },
          { month: "2026-10", usd: "3500.00", bitcoin: null },
          { month: "2026-11", usd: "3100.00", bitcoin: "2700000" },
        ],
      };
    return { ok: true };
  }),
}));
let lens = "USD";
vi.mock("../lib/session", () => ({
  useSession: () => ({ lens, demoEnabled: false }),
}));

import { Dashboard } from "./Dashboard";

const show = async () => {
  render(<Dashboard go={() => {}} onData={() => {}} />);
  await screen.findByLabelText(/^Checking forecast/);
};

beforeEach(() => {
  calls.length = 0;
  current = reading;
  history = periods;
  lens = "USD";
});

describe("dashboard", () => {
  it("can hide the balance while spending and this month's stacking stay readable", async () => {
    lens = "BITCOIN";
    render(<Dashboard go={() => {}} onData={() => {}} />);
    await screen.findByLabelText(/^Checking forecast/);
    const stack = screen.getByLabelText(/^Stack: /);
    // Everything that gives the balance away is marked for the blur: the balance, the milestone and
    // what is left to it, and the tape's scale around the balance.
    expect(within(stack).getByText("₿21,932,000")).toHaveClass("private");
    expect(within(stack).getByText("₿22,000,000")).toHaveClass("private");
    expect(within(stack).getByText("₿68,000")).toHaveClass("private");
    expect(stack.querySelectorAll("svg text.private").length).toBeGreaterThan(1);
    // This month's stacking and the bitcoin spending stay plain.
    const gained = within(stack).getByText(/^▲ ₿/);
    expect(gained.closest(".private")).toBeNull();
    const pace = screen.getByLabelText(/^Spend pace/);
    expect(pace.querySelector(".private")).toBeNull();
    expect(pace).toHaveTextContent("₿");
    // Hover tips cannot be blurred, so the balance in them is hidden instead. The panel is looked up
    // again each time, as a late answer from the server can draw it afresh.
    const tips = () => [...screen.getByLabelText(/^Stack: /).querySelectorAll("title")].map((title) => title.textContent ?? "");
    expect(tips().some((tip) => tip.includes("₿21,932,000"))).toBe(true);
    act(() => setPrivate(true));
    expect(document.documentElement).toHaveAttribute("data-private");
    // A panel redrawn by a late answer just before the switch starts listening for it a moment
    // later (its effects run after this act), so wait for that rather than read at once.
    await waitFor(() => expect(tips().filter((tip) => /₿\d/.test(tip))).toEqual([]));
    act(() => setPrivate(false));
  });

  it("shows the day-one readings exactly as the ledger reports them", async () => {
    await show();
    const cash = screen.getByLabelText(/^Checking forecast/);
    expect(within(cash).getByText("Covered through payday")).toBeInTheDocument();
    expect(within(cash).getByText("$2,128.04")).toBeInTheDocument();
    const stack = screen.getByLabelText(/^Stack: /);
    expect(within(stack).getByText("₿21,932,000")).toBeInTheDocument();
    expect(within(stack).getByText("11.3%")).toBeInTheDocument();
    expect(within(stack).getByText("best yet")).toBeInTheDocument();
    expect(within(stack).getByText("₿68,000").parentElement).toHaveTextContent(/^₿68,000 to go$/);
    // Spend pace: $154.20 so far against $126.30 by the same day last month.
    const pace = screen.getByLabelText(/^Spend pace/);
    expect(within(pace).getByText("$154.20")).toBeInTheDocument();
    expect(within(pace).getByText(/\$27\.90 more/)).toBeInTheDocument();
  });

  it("never says sats", async () => {
    await show();
    expect(document.body.textContent).not.toMatch(/\bsats?\b|satoshi/i);
  });

  it("warns when checking runs short before payday", async () => {
    current = { ...reading, cash_ahead: { ...reading.cash_ahead, short: { date: "2026-11-28", amount: "757.46" } } };
    await show();
    expect(screen.getByText("Short before payday")).toBeInTheDocument();
    expect(within(screen.getByLabelText(/^Bills: /)).getByText("$757.46 short.")).toBeInTheDocument();
  });

  it("pays a bill only after the confirm step, with the due date it was shown", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Pay Mortgage, $1,400.00" }));
    expect(calls.some((call) => call.method === "POST")).toBe(false);
    const sheet = screen.getByRole("dialog", { name: "Pay Mortgage" });
    fireEvent.click(within(sheet).getByRole("button", { name: "Pay" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "/recurring-bills/7/record",
        method: "POST",
        body: { due_date: "2026-11-21", date: "2026-11-19", amount: "1400.00" },
      }),
    );
  });

  it("destroys a bill for good and shows what that frees each year", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Destroy Streaming for good" }));
    const sheet = screen.getByRole("dialog", { name: "Destroy Streaming" });
    expect(within(sheet).getByText("$275.88")).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole("button", { name: "Destroy" }));
    await waitFor(() => expect(calls).toContainEqual({ path: "/recurring-bills/9/destroy", method: "POST", body: undefined }));
  });

  it("refuses to pay off a debt that checking cannot cover", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Pay off Mortgage in full and destroy it" }));
    const sheet = screen.getByRole("dialog", { name: "Pay off Mortgage" });
    expect(within(sheet).getByText("Not enough in checking.")).toBeInTheDocument();
    expect(within(sheet).getByText("$205,107.60")).toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: "Pay off" })).toBeDisabled();
  });

  it("is useful on an empty ledger and draws no empty charts", async () => {
    current = empty;
    await show();
    expect(screen.getByText("0 of 5 done")).toBeInTheDocument();
    // Prices come from Coinbase from the start: choosing a source is not a setup step.
    expect(screen.queryByText("Choose a price source")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Stack: bitcoin held")).toHaveTextContent("Record what you hold");
    expect(screen.getByLabelText("Spend pace: this month so far")).toHaveTextContent("Record your first expense");
    expect(document.querySelector("svg[role=img]")).toBeNull();
  });

  it("says what a history panel is waiting for instead of drawing it early", async () => {
    current = { ...reading, days_of_history: 19, first_entry_date: "2026-11-01" };
    history = [];
    await show();
    // From the first expense the panel reads the days on record in both units, and says when the monthly chart starts.
    const cost = await screen.findByLabelText("Cost of living: the same life, priced two ways");
    await waitFor(() => expect(cost).toHaveTextContent("Since Nov 2, your life has cost $154.20, or ₿129,840 at each day's price."));
    expect(within(cost).getByRole("img", { name: /^Running cost of living since Nov 2/ })).toBeInTheDocument();
    expect(cost).toHaveTextContent("The month-by-month chart starts Jan 1, once two full months are on record.");
    expect(within(cost).getByRole("img", { name: "19 of 61 days collected" })).toBeInTheDocument();
    expect(cost).not.toHaveTextContent("Collecting data");
  });

  it("does not compare this month with one the ledger only partly recorded", async () => {
    current = { ...reading, first_entry_date: "2026-10-12", pace: { ...reading.pace, previous_from: "2026-10-12" } };
    await show();
    const pace = screen.getByLabelText(/^Spend pace/);
    expect(pace).toHaveTextContent("Your records start Oct 12, so October is only partly here. The two months are compared from December.");
    expect(pace).not.toHaveTextContent(/more than|less than/);
  });

  it("reads the month in four numbers, each beside last month and the average", async () => {
    await show();
    const strip = screen.getByLabelText("November so far");
    const tile = (name: RegExp) => within(strip).getByRole("button", { name });
    // Exact averages of the months that are over: (300,000 + 500,000) / 2 and ($3,000 + $3,500) / 2.
    await waitFor(() => expect(tile(/^Bitcoin stacked/)).toHaveTextContent("Oct ₿500,000 · average ₿400,000"));
    expect(tile(/^Bitcoin stacked/)).toHaveTextContent(`₿${Number(reading.stack.buys.bitcoin).toLocaleString("en-US")}`);
    // October had no income, so it has no rate and is left out of the average rather than counted as zero.
    expect(tile(/^Stack rate/)).toHaveTextContent("Oct had no income");
    expect(tile(/^Stack rate/)).not.toHaveTextContent("average");
    expect(tile(/^Income/)).toHaveTextContent("$3,100.00");
    expect(tile(/^Income/)).toHaveTextContent("Oct $3,500.00 · average $3,250.00");
    expect(tile(/^Spending/)).toHaveTextContent("$154.20");
  });

  it("leaves a month with no saved price out of the bitcoin figures instead of guessing", async () => {
    lens = "BITCOIN";
    await show();
    const strip = screen.getByLabelText("November so far");
    await waitFor(() => expect(within(strip).getByRole("button", { name: /^Income/ })).toHaveTextContent("₿2,700,000"));
    // October's income has no bitcoin total. It says so, and one priced month alone is not called an average.
    expect(within(strip).getByRole("button", { name: /^Income/ })).toHaveTextContent("Oct no saved price");
    expect(within(strip).getByRole("button", { name: /^Income/ })).not.toHaveTextContent("average");
  });

  it("adds up what is owed on cards and loans, to the cent", async () => {
    await show();
    // $1,284.36 on the card and $209,920.00 on the mortgage.
    expect(screen.getByLabelText(/^Cards & debt/)).toHaveTextContent("Owed in all$211,204.36");
  });

  it("keeps the remaining setup steps in one slim row once there is an account", async () => {
    current = { ...reading, setup: { ...reading.setup, has_backup: false } };
    await show();
    const strip = screen.getByLabelText("Get set up: 4 of 5 done");
    expect(strip).toHaveTextContent("Make an encrypted backup");
    expect(strip).not.toHaveTextContent("Add your bills");
    expect(screen.getByLabelText("Cost of living: the same life, priced two ways")).toBeInTheDocument();
  });

  it("shows the same life priced in both systems once two full months exist", async () => {
    await show();
    const label = "Cost of living: the same life, priced two ways";
    await waitFor(() => expect(screen.getByLabelText(label)).toHaveTextContent("Since June 2026, a month of your life costs +4.8% in dollars and −11.7% in bitcoin."));
    const two = screen.getByLabelText(label);
    expect(two).toHaveTextContent("$2,946.10, from");
    expect(two).toHaveTextContent("₿2,584,298, from");
    // The same amounts sit on each side of the chart, dollars on the left and bitcoin on the right.
    expect([...two.querySelectorAll(".cost-tag")].map((node) => node.textContent)).toEqual(["$2,946", "₿2,584,298"]);
  });

  it("leaves a month out of the bitcoin line rather than guess a missing price", async () => {
    history = [...periods.slice(0, 4), { period: "2026-10", usd: "2946.10", bitcoin: null, missing_bitcoin: 3 }];
    await show();
    const label = "Cost of living: the same life, priced two ways";
    await waitFor(() => expect(screen.getByLabelText(label)).toHaveTextContent("1 month left out of the bitcoin line"));
    expect(screen.getByLabelText(label)).toHaveTextContent("−8.9% in bitcoin"); // through September, the last fully priced month
  });

  it("bridges last month to this one by category, exactly, in dollars and in bitcoin", async () => {
    const { unmount } = render(<Dashboard go={() => {}} onData={() => {}} />);
    const bridge = await screen.findByLabelText("Spending bridge: what changed since October");
    await waitFor(() => expect(bridge).toHaveTextContent("Oct 1–19 · $126.30"));
    expect(bridge).toHaveTextContent("Nov 1–19 · $154.20");
    expect(within(bridge).getByRole("button", { name: /^Groceries: \$40\.00 more than October/ })).toBeInTheDocument();
    expect(within(bridge).getByRole("button", { name: /^Dining: \$12\.10 less than October/ })).toBeInTheDocument();
    expect(within(bridge).queryByRole("button", { name: /^Transport/ })).toBeNull(); // unchanged, so not a step
    unmount();
    lens = "BITCOIN";
    render(<Dashboard go={() => {}} onData={() => {}} />);
    const inBitcoin = await screen.findByLabelText("Spending bridge: what changed since October");
    await waitFor(() => expect(inBitcoin).toHaveTextContent("Oct 1–19 · ₿110,770"));
    expect(inBitcoin).toHaveTextContent("Nov 1–19 · ₿129,840");
    expect(within(inBitcoin).getByRole("button", { name: /^Groceries: ₿31,870 more/ })).toBeInTheDocument();
  });

  it("puts bitcoin stacked first in the money flow, paid from cash on hand", async () => {
    await show();
    const flow = await screen.findByLabelText(/^Money flow: November's spending/);
    await waitFor(() => expect(flow).toHaveTextContent("Bitcoin stacked"));
    const chart = within(flow).getByRole("img");
    // Bitcoin buys and other moves leave checking, so with no card spending everything came from cash on hand.
    expect(chart.getAttribute("aria-label")).toBe(
      "What paid for November's spending and stacking: Cash on hand $1,454.20. Where it went: Bitcoin stacked ₿672,400 · $800.00, Groceries $91.80, Transport $40.00, Dining $22.40, Loan payments $200.00, Other transfers out $300.00.",
    );
    expect(flow).not.toHaveTextContent(/(Still|Stayed) in checking/);
    expect(flow.textContent).not.toMatch(/saved|surplus|kept|savings rate/i);
  });

  it("opens a category's entries from the bridge", async () => {
    const onDrill = vi.fn();
    render(<Dashboard go={() => {}} onData={() => {}} onDrill={onDrill} />);
    const bridge = await screen.findByLabelText("Spending bridge: what changed since October");
    fireEvent.click(await within(bridge).findByRole("button", { name: /^Groceries/ }));
    expect(onDrill).toHaveBeenCalledWith("2");
  });
});
