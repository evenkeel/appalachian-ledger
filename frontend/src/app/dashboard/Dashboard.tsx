import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api";
import { EntryTable } from "../activity/EntryTable";
import type { Route } from "../lib/router";
import { useSession } from "../lib/session";
import { Lights } from "./Alerts";
import type { AlertsData } from "./Alerts";
import type { Report } from "../../lib/types";
import { BridgePanel, MoneyFlowPanel, CostOfLivingPanel, hasFlow, useAnalysis, useSpendingData } from "./history";
import type { SpendingData } from "./history";
import { BillsPanel, BudgetsPanel, CashAheadPanel, DebtPanel, PacePanel, Panel, SetupPanel, SetupStrip, StackPanel } from "./panels";
import { shift } from "./charts";
import { MonthStrip } from "./MonthStrip";
import { BillSheet, PaycheckSheet } from "./Sheets";
import type { BillMode } from "./Sheets";
import type { Flag } from "./panels";
import type { Bill, DashboardData } from "./types";

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

export function Dashboard({
  go,
  onData,
  alerts,
  onAlert,
  onChanged,
  payBill,
  onPayBillHandled,
  onDrill,
}: {
  go: (route: Route, sub?: string) => void;
  onData: (data: DashboardData) => void;
  /** Alert readings; null when the server has none to give. */
  alerts?: AlertsData | null;
  onAlert?: (id: string) => void;
  /** Called after anything that could change the alert lights. */
  onChanged?: () => void;
  /** A bill the alert drawer asked to pay. */
  payBill?: number | null;
  onPayBillHandled?: () => void;
  /** Open the Spending screen on one category's entries. */
  onDrill?: (categoryKey: string) => void;
}) {
  const { lens, demoEnabled } = useSession();
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState("");
  const [sheet, setSheet] = useState<{ bill: Bill; mode: BillMode } | null>(null);
  const [paycheck, setPaycheck] = useState(false);
  const [gone, setGone] = useState<{ id: number; mode: BillMode } | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await api<DashboardData>("/dashboard");
      setData(next);
      setError("");
      onData(next);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [onData]);
  useEffect(() => {
    void load();
  }, [load]);
  const spending = useSpendingData(data);
  useEffect(() => {
    if (payBill == null || !data) return;
    const bill = data.bills.items.find((item) => item.id === payBill);
    if (bill) setSheet({ bill, mode: "pay" });
    onPayBillHandled?.();
  }, [payBill, data, onPayBillHandled]);

  if (!data)
    return error ? (
      <div className="page">
        <section className="inst" style={{ maxWidth: 520 }} role="alert">
          <div className="inst-h">
            <span className="inst-name">Can't reach your ledger</span>
          </div>
          <p className="sub" style={{ margin: 0 }}>
            {error}
          </p>
          <div>
            <button className="btn sm" onClick={() => void load()}>
              Retry
            </button>
          </div>
        </section>
      </div>
    ) : (
      <div className="panel" aria-busy="true" aria-label="Loading your dashboard">
        {["c5", "c3", "c4", "c3", "c5", "c4"].map((span, index) => (
          <section key={index} className={`inst ${span}`} style={{ minHeight: 220 }}>
            <div className="meter" style={{ width: "40%" }}>
              <i style={{ width: "100%", opacity: 0.25 }} />
            </div>
            <div className="meter" style={{ height: 24, width: "60%" }}>
              <i style={{ width: "100%", opacity: 0.25 }} />
            </div>
          </section>
        ))}
      </div>
    );

  // Prices come from Coinbase from the start, so the price source is not a setup step.
  const { has_price_source: _priceSource, ...steps } = data.setup;
  const setupDone = Object.values(steps).every(Boolean);
  const recent = spending.transactions.filter((row) => row.date.startsWith(data.month));
  const flag = (panel: string): Flag => {
    const alert = alerts?.active
      .filter((item) => item.panel === panel)
      .sort((a, b) => (a.level === b.level ? 0 : a.level === "warning" || (a.level === "caution" && b.level === "advisory") ? -1 : 1))[0];
    return alert && { level: alert.level, onOpen: () => onAlert?.(alert.id) };
  };
  function finished(mode: BillMode) {
    const id = sheet!.bill.id;
    setSheet(null);
    setGone({ id, mode });
    // Let the target fade or burst before the fresh reading replaces it.
    window.setTimeout(
      () => {
        setGone(null);
        void load();
        onChanged?.();
      },
      reducedMotion() ? 0 : 520,
    );
  }

  const loadDemo = () => {
    api("/demo", "POST")
      .then(() => {
        void load();
        onChanged?.();
      })
      .catch((e) => setError((e as Error).message));
  };

  // A brand-new ledger: the checklist leads, and each panel says in a line what it will show.
  if (!data.setup.has_account)
    return (
      <>
        {alerts && <Lights data={alerts} onOpen={(id) => onAlert?.(id)} />}
        <div className="panel">
          <SetupPanel className="c5" data={data} demoEnabled={demoEnabled} go={go} onPaycheck={() => setPaycheck(true)} onDemo={loadDemo} />
          <div className="c7 col" style={{ gridTemplateRows: "none", alignContent: "start" }}>
            <CashAheadPanel data={data} go={go} onPaycheck={() => setPaycheck(true)} />
            <BillsPanel data={data} go={go} gone={null} onAct={() => {}} onStack={() => {}} />
            <StackPanel data={data} go={go} />
            <PacePanel data={data} lens={lens} go={go} />
          </div>
        </div>
      </>
    );

  return (
    <>
      {error && (
        <div className="banner" role="alert">
          Can't refresh right now: {error}. Showing the last reading.{" "}
          <button className="inst-link" onClick={() => void load()}>
            Retry →
          </button>
        </div>
      )}
      {alerts && <Lights data={alerts} onOpen={(id) => onAlert?.(id)} />}
      <div className="panel">
        {!setupDone && <SetupStrip data={data} go={go} onPaycheck={() => setPaycheck(true)} />}
        <MonthStrip data={data} periods={spending.periods} lens={lens} go={go} />
        <CashAheadPanel
          className="c6"
          flag={flag("cash")}
          data={data}
          go={go}
          onPaycheck={() => setPaycheck(true)}
          onChanged={() => {
            void load();
            onChanged?.();
          }}
        />
        <PacePanel className="c6" flag={flag("pace")} data={data} lens={lens} go={go} />
        <StackPanel className="c4" flag={flag("stack")} data={data} go={go} />
        <BillsPanel className="c5" flag={flag("bills")} data={data} go={go} gone={gone} onAct={(bill, mode) => setSheet({ bill, mode })} onStack={() => go("stack")} />
        <div className="c3 col mid-pair">
          <DebtPanel flag={flag("debt")} data={data} go={go} />
          <BudgetsPanel flag={flag("budgets")} data={data} go={go} />
        </div>
        <div className="band">Where the money goes</div>
        <CostOfLivingPanel className="c5 mid-full" data={data} periods={spending.periods} rows={spending.transactions} onWhy={() => go("learn", "cost-of-living")} />
        <MonthFlow data={data} spending={spending} onDrill={(key) => onDrill?.(key)} go={go} />
        <MonthBridge data={data} spending={spending} onDrill={(key) => onDrill?.(key)} go={go} />
        <Panel className="c7" name="Transactions" plain="latest entries" link={{ label: "All activity", onClick: () => go("activity") }}>
          {recent.length ? <EntryTable rows={recent.slice(0, 6)} account={false} /> : <div className="sub">Nothing recorded this month yet.</div>}
        </Panel>
      </div>
      {sheet && (
        <BillSheet
          bill={sheet.bill}
          mode={sheet.mode}
          data={data}
          onMode={(mode) => setSheet({ bill: sheet.bill, mode })}
          onClose={() => setSheet(null)}
          onDone={finished}
        />
      )}
      {paycheck && (
        <PaycheckSheet
          data={data}
          onClose={() => setPaycheck(false)}
          onDone={() => {
            setPaycheck(false);
            void load();
            onChanged?.();
          }}
        />
      )}
    </>
  );
}

type Detail = { data: DashboardData; spending: SpendingData; go: (route: Route, sub?: string) => void; onDrill: (key: string) => void };

/** Money flow for this month. In the first days of a month, before anything is spent or stacked, last month's stands in so the panel is never blank. */
function MonthFlow({ data, spending, go, onDrill }: Detail) {
  const { lens } = useSession();
  const previous = shift(data.month, -1);
  const waiting = spending.report !== null && !hasFlow(spending.report) && data.first_entry_date !== null && data.first_entry_date.slice(0, 7) <= previous;
  const [earlier, setEarlier] = useState<Report | null>(null);
  useEffect(() => {
    if (!waiting) return setEarlier(null);
    let alive = true;
    api<Report>(`/reports?month=${previous}&months=1&denomination=USD`)
      .then((report) => alive && setEarlier(report))
      .catch(() => alive && setEarlier(null));
    return () => {
      alive = false;
    };
  }, [waiting, previous]);
  const standIn = waiting && hasFlow(earlier);
  return (
    <MoneyFlowPanel
      className="c7"
      data={data}
      report={standIn ? earlier : spending.report}
      month={standIn ? previous : data.month}
      standIn={standIn}
      categories={spending.categories}
      lens={lens}
      onDrill={standIn ? () => go("spending") : onDrill}
      onExplore={() => go("spending")}
    />
  );
}

function MonthBridge({ data, spending, go, onDrill }: Detail) {
  const { lens } = useSession();
  const analysis = useAnalysis(spending, data, lens);
  return <BridgePanel className="c5 mid-full" data={data} analysis={analysis} lens={lens} onDrill={onDrill} onExplore={() => go("spending")} />;
}
