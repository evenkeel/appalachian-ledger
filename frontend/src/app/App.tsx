import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import { Accounts } from "./accounts/Accounts";
import { Activity } from "./activity/Activity";
import { Bills } from "./bills/Bills";
import { AlertDrawer, AlertsButton, useAlerts, withUpdate } from "./dashboard/Alerts";
import { Dashboard } from "./dashboard/Dashboard";
import type { DashboardData } from "./dashboard/types";
import { Lockup } from "./design/Logo";
import { Income } from "./income/Income";
import { Learn } from "./learn/Learn";
import { DemoBanner, NotInDemo } from "../demo/Banner";
import { DEMO } from "../demo/mode";
import { useRoute } from "./lib/router";
import { Retirement } from "./retirement/Retirement";
import { SessionProvider, useSession } from "./lib/session";
import { Settings } from "./settings/Settings";
import { desktopBridge, useUpdateCheck } from "./settings/Updates";
import { Shell } from "./shell/Shell";
import type { PriceReading } from "./shell/Shell";
import { SignIn } from "./shell/SignIn";
import { Spending } from "./spending/Spending";
import { Stack } from "./stack/Stack";

// The charting code is only fetched when the Markets screen is opened.
const Markets = lazy(() => import("./markets/Markets").then((module) => ({ default: module.Markets })));

function Screens() {
  const { phase, error, retry } = useSession();
  const [route, go] = useRoute();
  const [price, setPrice] = useState<PriceReading | null | undefined>(undefined);
  // Whether a price source is chosen, so a missing price is not mistaken for a missing source.
  const [priceChosen, setPriceChosen] = useState(false);
  const read = useCallback((data: DashboardData) => {
    setPrice(data.price);
    setPriceChosen(data.setup.has_price_source);
  }, []);
  const onData = read;
  const alerts = useAlerts(phase === "ready");
  const refreshAlerts = alerts.refresh;
  // The desktop app adds its own Update light beside the server's.
  const update = useUpdateCheck(phase === "ready");
  const lit = withUpdate(alerts.data, update, desktopBridge() !== null);
  // The top bar's price is read here too, so it is right on every screen and after any change.
  const refreshPrice = useCallback(() => {
    api<DashboardData>("/dashboard")
      .then(read)
      .catch(() => {});
  }, [read]);
  useEffect(() => {
    if (phase === "ready") refreshPrice();
  }, [phase, refreshPrice]);
  // Coinbase is on from the start, so a new ledger's first price lands seconds after sign-in: look again until it does.
  useEffect(() => {
    if (phase !== "ready" || price !== null || !priceChosen) return;
    const timer = window.setInterval(refreshPrice, 10_000);
    return () => window.clearInterval(timer);
  }, [phase, price, priceChosen, refreshPrice]);
  const changed = useCallback(() => {
    void refreshAlerts();
    refreshPrice();
  }, [refreshAlerts, refreshPrice]);
  // null = closed, "" = the full list, otherwise one alert's own detail.
  const [drawer, setDrawer] = useState<string | null>(null);
  const [payBill, setPayBill] = useState<number | null>(null);
  const handled = useCallback(() => setPayBill(null), []);
  // The category whose entries the Spending screen is showing.
  const [drill, setDrill] = useState<string | null>(null);

  if (phase === "booting")
    return (
      <main className="gate" aria-busy="true">
        <Lockup />
        <p className="sub">Connecting to your ledger…</p>
      </main>
    );
  if (phase === "offline")
    return (
      <main className="gate">
        <Lockup />
        <section className="inst gate-form" role="alert">
          <h1>Can't reach your ledger</h1>
          <p className="sub">{error || "The local server did not answer."} Nothing is shown from memory.</p>
          <button className="btn primary" onClick={retry}>
            Try again
          </button>
        </section>
      </main>
    );
  if (phase === "setup" || phase === "locked") return <SignIn />;
  return (
    <>
      {DEMO && <DemoBanner />}
      <Shell
        route={route}
        go={go}
        price={price}
        priceChosen={priceChosen}
        alerts={
          alerts.data && (
            <AlertsButton
              data={alerts.data}
              onOpen={() => {
                // Pressing the button acknowledges every caution and warning, then lists them.
                void alerts.acknowledge();
                setDrawer("");
              }}
            />
          )
        }
      >
        {route === "dashboard" ? (
          <Dashboard
            go={go}
            onData={onData}
            alerts={lit}
            onAlert={setDrawer}
            onChanged={() => void alerts.refresh()}
            payBill={payBill}
            onPayBillHandled={handled}
            onDrill={(key) => {
              setDrill(key);
              go("spending");
            }}
          />
        ) : route === "activity" ? (
          <Activity go={go} onChanged={changed} bitcoinPerUsd={price?.bitcoin_per_usd ?? null} />
        ) : route === "spending" ? (
          <Spending go={go} drill={drill} onDrill={setDrill} onChanged={changed} />
        ) : route === "bills" ? (
          <Bills go={go} onChanged={changed} />
        ) : route === "income" ? (
          <Income go={go} onChanged={changed} />
        ) : route === "learn" ? (
          <Learn go={go} />
        ) : route === "retirement" ? (
          <Retirement go={go} />
        ) : route === "stack" ? (
          <Stack go={go} />
        ) : route === "markets" && DEMO ? (
          <NotInDemo title="Markets">
            Markets shows live prices, fetched by the app running on your own computer, so it is not part of the
            browser demo.
          </NotInDemo>
        ) : route === "markets" ? (
          <Suspense
            fallback={
              <div className="page" aria-busy="true">
                <h1>Markets</h1>
                <p className="sub">Loading charts…</p>
              </div>
            }
          >
            <Markets />
          </Suspense>
        ) : route === "settings" ? (
          <Settings go={go} onChanged={changed} />
        ) : (
          <Accounts go={go} onChanged={changed} />
        )}
      </Shell>
      {drawer !== null && lit && (
        <AlertDrawer
          data={lit}
          open={drawer}
          onOpen={setDrawer}
          onClose={() => setDrawer(null)}
          onAcknowledge={(id) => void alerts.acknowledge(id)}
          onRoute={(next) => {
            setDrawer(null);
            go(next);
          }}
          onPayBill={(id) => {
            setDrawer(null);
            go("dashboard");
            setPayBill(id);
          }}
        />
      )}
    </>
  );
}

export default function App() {
  return (
    <SessionProvider>
      <Screens />
    </SessionProvider>
  );
}
