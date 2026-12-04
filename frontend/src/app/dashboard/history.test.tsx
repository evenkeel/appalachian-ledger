import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { longPeriods, periods, reading, report } from "../test/fixture";
import { CostOfLivingPanel, MoneyFlowPanel, dollarTicks, roundBitcoin } from "./history";
import type { Period } from "./history";

const show = (rows: Period[], span?: number) => {
  render(<CostOfLivingPanel data={reading} periods={rows} onWhy={() => {}} span={span} />);
  return screen.getByLabelText("Cost of living: the same life, priced two ways");
};
const spans = () => within(screen.getByRole("group", { name: "Cost of living: how much history" }));

describe("cost of living over years", () => {
  it("opens on all five years and names the first month with its year", () => {
    const panel = show(longPeriods);
    expect(panel).toHaveTextContent("Since November 2021, a month of your life costs +59.0% in dollars and −25.0% in bitcoin.");
    expect(spans().getByRole("button", { name: "All of it" })).toHaveAttribute("aria-pressed", "true");
    expect(panel).toHaveTextContent("Nov 2021 – Oct 2026");
    // The latest month is read out until another is chosen, each figure with its change since the first month.
    expect(panel).toHaveTextContent("October 2026 in dollars+59.0%$3,180.00, from $2,000.00");
    expect(panel).toHaveTextContent("October 2026 in bitcoin−25.0%₿3,000,000, from ₿4,000,000");
    // Sixty months: no dot per month, and every year marked on the axis.
    const chart = within(panel).getByRole("img");
    expect(chart.querySelectorAll("circle")).toHaveLength(0);
    expect([...chart.querySelectorAll("text.lbl")].map((node) => node.textContent)).toEqual(expect.arrayContaining(["2022", "2023", "2024", "2025", "2026"]));
    expect(chart.getAttribute("aria-label")).toBe(
      "Monthly cost of living from November 2021 to October 2026, dollars on the left and bitcoin on the right, both starting at November 2021's cost: dollars $2,000.00 to $3,180.00 (+59.0%), bitcoin ₿4,000,000 to ₿3,000,000 (−25.0%).",
    );
  });

  it("compares with the first month of whichever span is chosen", () => {
    const panel = show(longPeriods);
    fireEvent.click(spans().getByRole("button", { name: "One year" }));
    expect(panel).toHaveTextContent("Since November 2025, a month of your life costs +7.4% in dollars and −52.0% in bitcoin.");
    // Twelve months are few enough to mark each one.
    expect(within(panel).getByRole("img").querySelectorAll("circle")).toHaveLength(24);
    fireEvent.click(screen.getByRole("button", { name: "Earlier year" }));
    expect(panel).toHaveTextContent("From November 2024 to October 2025, the cost of a month of your life changed +8.1% in dollars and −29.7% in bitcoin.");
    expect(panel).toHaveTextContent("October 2025 in dollars+8.1%$2,940.00, from $2,720.00");
  });

  it("can open on one year where a screen asks for it", () => {
    expect(show(longPeriods, 12)).toHaveTextContent("Since November 2025, a month of your life costs +7.4% in dollars and −52.0% in bitcoin.");
  });

  it("reads any month exactly from the keyboard", () => {
    const panel = show(longPeriods);
    const slider = within(panel).getByRole("slider");
    expect(slider).toHaveAttribute("aria-valuetext", "October 2026: $3,180.00 in dollars, ₿3,000,000 in bitcoin");
    fireEvent.keyDown(slider, { key: "Home" });
    expect(slider).toHaveAttribute("aria-valuetext", "November 2021: $2,000.00 in dollars, ₿4,000,000 in bitcoin");
    for (let step = 0; step < 13; step += 1) fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(slider).toHaveAttribute("aria-valuetext", "December 2022: $2,260.00 in dollars, ₿16,000,000 in bitcoin");
    expect(panel).toHaveTextContent("December 2022 in dollars+13.0%$2,260.00, from $2,000.00");
    expect(panel).toHaveTextContent("December 2022 in bitcoin+300.0%₿16,000,000, from ₿4,000,000");
  });

  it("keeps a month with a missing price out of the bitcoin line and says so when it is read", () => {
    const gappy = longPeriods.map((period, index) => (index === 30 ? { ...period, bitcoin: null, missing_bitcoin: 4 } : period));
    const panel = show(gappy);
    expect(panel).toHaveTextContent("1 month left out of the bitcoin line");
    const slider = within(panel).getByRole("slider");
    fireEvent.keyDown(slider, { key: "Home" });
    for (let step = 0; step < 30; step += 1) fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(slider).toHaveAttribute("aria-valuetext", "May 2024: $2,600.00 in dollars, no saved bitcoin price");
    expect(panel).toHaveTextContent("May 2024 in bitcoinno price savedleft out of the bitcoin line");
    // The line is two strokes with the month between them left empty, never joined across.
    const bitcoinLine = within(panel).getByRole("img").querySelector('path[stroke="var(--btc)"]')!;
    expect(bitcoinLine.getAttribute("d")!.match(/M/g)).toHaveLength(2);
  });

  it("gives a month with no spending at all a place on the axis and a gap in both lines", () => {
    const skipped = longPeriods.filter((_, index) => index !== 20);
    const panel = show(skipped);
    const slider = within(panel).getByRole("slider");
    expect(slider).toHaveAttribute("aria-valuemax", "59");
    fireEvent.keyDown(slider, { key: "Home" });
    for (let step = 0; step < 20; step += 1) fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(slider).toHaveAttribute("aria-valuetext", "July 2023: nothing spent");
  });

  it("offers no span control for a short history, and still says the year", () => {
    const panel = show(periods);
    expect(panel).toHaveTextContent("Since June 2026, a month of your life costs +4.8% in dollars and −11.7% in bitcoin.");
    expect(screen.queryByRole("group", { name: "Cost of living: how much history" })).toBeNull();
  });

  it("puts gridlines at round dollars: even steps for a calm year, 1-2-5 amounts across doublings", () => {
    // A 150px chart fitted to the range on a proportional scale, as the panel draws it.
    const ticks = (lo: number, hi: number) => dollarTicks(lo, hi, (value) => 150 * (1 - Math.log(value / lo) / Math.log(hi / lo)));
    expect(ticks(1900, 2300)).toEqual([1900, 2000, 2100, 2200, 2300]);
    expect(ticks(1800, 3400)).toEqual([2000, 2500, 3000]);
    expect(ticks(400, 9000)).toEqual([500, 1000, 2000, 5000]);
  });

  it("labels the bitcoin beside a gridline short, to two figures", () => {
    expect(roundBitcoin(8_268_412)).toBe("₿8.3M");
    expect(roundBitcoin(4_000_000)).toBe("₿4M");
    expect(roundBitcoin(16_533_000)).toBe("₿17M");
    expect(roundBitcoin(412_600)).toBe("₿410k");
    expect(roundBitcoin(1_250_000_000)).toBe("₿1.3B");
  });

  it("reads each line against its own side, in its own unit", () => {
    const panel = show(longPeriods);
    const chart = within(panel).getByRole("img");
    const texts = [...chart.querySelectorAll("text")].map((node) => node.textContent);
    expect(texts).toEqual(expect.arrayContaining(["Dollars", "Bitcoin"]));
    // The latest month's exact amounts sit on each side as tags.
    expect([...chart.querySelectorAll(".cost-tag")].map((node) => node.textContent)).toEqual(["$3,180", "₿3,000,000"]);
    expect(texts.some((text) => /^\$[\d,]+$/.test(text!) && text !== "$3,180")).toBe(true);
    expect(texts.some((text) => /^₿[\d.]+[kMB]$/.test(text!))).toBe(true);
    // Moving through the months moves both tags to the month under the marker.
    fireEvent.keyDown(within(panel).getByRole("slider"), { key: "Home" });
    expect([...chart.querySelectorAll(".cost-tag")].map((node) => node.textContent)).toEqual(["$2,000", "₿4,000,000"]);
  });
});

describe("money flow for a chosen month", () => {
  const flow = (month?: string) => render(<MoneyFlowPanel data={reading} report={report} categories={[]} lens="USD" onDrill={() => {}} month={month} control={month ? <span>stepper</span> : undefined} />);

  it("names an earlier month with its year and does not call it the month so far", () => {
    flow("2023-03");
    const panel = screen.getByLabelText("Money flow: March 2023's spending and stacking, and what paid for it");
    expect(within(panel).getByRole("img").getAttribute("aria-label")).toMatch(/^What paid for March 2023's spending and stacking: Cash on hand .*Where it went: Bitcoin stacked/);
    // Only what paid is drawn: no leftover dollars, and nothing called savings.
    expect(panel).toHaveTextContent("Cash on hand");
    expect(panel).not.toHaveTextContent(/(Still|Stayed) in checking/);
    expect(panel.textContent).not.toMatch(/saved|surplus|savings rate/i);
  });

  it("keeps the current month's wording, with the year once the month can be chosen", () => {
    flow("2026-11");
    expect(screen.getByLabelText("Money flow: November 2026's spending and stacking, and what paid for it · month so far")).toHaveTextContent("Cash on hand");
  });

  it("says so when nothing was spent or stacked in an earlier month, with the stepper still there", () => {
    render(<MoneyFlowPanel data={reading} report={{ ...report, stacked: { bitcoin: "0", usd: "0.00", other_usd: "0.00", stack_rate: null }, dual: { USD: { income_categories: [], categories: [] }, BITCOIN: { income_categories: [], categories: [] } } } as never} categories={[]} lens="USD" onDrill={() => {}} month="2022-02" control={<span>stepper</span>} />);
    const panel = screen.getByLabelText("Money flow: February 2022's spending and stacking, and what paid for it");
    expect(panel).toHaveTextContent("Nothing was spent or stacked in February 2022, so there is no flow to draw.");
    expect(panel).toHaveTextContent("stepper");
  });
});

describe("money flow by what paid", () => {
  type Paid = { name: string; kind: string; currency: "USD" | "BITCOIN"; value: string };
  const month = (paid: Paid[]) =>
    ({
      ...report,
      stacked: { bitcoin: "500000", usd: "300.00", other_usd: "0.00", stack_rate: null },
      dual: {
        USD: {
          income_categories: [{ name: "Paycheck", value: "1000.00" }],
          categories: [
            { name: "Rent", value: "1200.00" },
            { name: "Dining", value: "300.00" },
          ],
          income: "1000.00",
          expenses: "1500.00",
          paid_from: paid,
        },
        BITCOIN: { income_categories: [], categories: [] },
      },
    }) as never;
  const flow = (paid: Paid[]) => {
    render(<MoneyFlowPanel data={reading} report={month(paid)} categories={[]} lens="USD" onDrill={() => {}} month="2023-03" control={<span>stepper</span>} />);
    return screen.getByLabelText("Money flow: March 2023's spending and stacking, and what paid for it");
  };

  it("draws checking as cash on hand and each card as borrowed money, striped", () => {
    const panel = flow([
      { name: "Everyday checking", kind: "checking", currency: "USD", value: "1100.00" },
      { name: "Apple Card", kind: "credit_card", currency: "USD", value: "300.00" },
      { name: "Prime Card", kind: "credit_card", currency: "USD", value: "100.00" },
    ]);
    // 1,500 spent plus 300 stacked; the cards paid 400, checking the rest, the bitcoin buy included.
    expect(panel).toHaveTextContent("Cash on hand$1,400.00");
    expect(panel).toHaveTextContent("Apple Card$300.00");
    expect(panel).toHaveTextContent("Prime Card$100.00");
    expect(panel).not.toHaveTextContent("Paycheck");
    const chart = within(panel).getByRole("img");
    expect(chart.querySelector("pattern#flow-debt")).not.toBeNull();
    expect(chart.querySelectorAll('path[fill="url(#flow-debt)"]')).toHaveLength(2);
    expect(chart.getAttribute("aria-label")).toMatch(/^What paid for March 2023's spending and stacking: Cash on hand \$1,400\.00, Apple Card \$300\.00 \(borrowed on a card\), Prime Card \$100\.00 \(borrowed on a card\)\. /);
  });

  it("shows a bitcoin wallet that paid in bitcoin's colour", () => {
    const panel = flow([
      { name: "Everyday checking", kind: "checking", currency: "USD", value: "1400.00" },
      { name: "Strike Lightning", kind: "bitcoin_wallet", currency: "BITCOIN", value: "100.00" },
    ]);
    expect(panel).toHaveTextContent("Strike Lightning$100.00");
    expect(panel).toHaveTextContent("Cash on hand$1,700.00");
    expect(within(panel).getByRole("img").querySelector("pattern#flow-debt")).toBeNull();
  });

  it("draws only cards when nothing came from cash on hand", () => {
    render(
      <MoneyFlowPanel
        data={reading}
        report={{ ...(month([{ name: "Apple Card", kind: "credit_card", currency: "USD", value: "1500.00" }]) as object), stacked: { bitcoin: "0", usd: "0.00", other_usd: "0.00", stack_rate: null } } as never}
        categories={[]}
        lens="USD"
        onDrill={() => {}}
        month="2023-03"
      />,
    );
    const panel = screen.getByLabelText(/^Money flow: March/);
    expect(panel).toHaveTextContent("Apple Card$1,500.00");
    expect(panel).not.toHaveTextContent("Cash on hand");
  });
});
