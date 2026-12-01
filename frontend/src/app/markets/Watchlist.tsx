import { useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { BITCOIN, LIST_NAME, MAX_LIST, MAX_LIST_NAME, moveItem } from "./board";
import type { Instrument, ListSpec } from "./board";
import { change, digitsFor, price } from "./feed";
import type { Quote } from "./feed";
import { useLivePrice } from "./live";
import { SymbolPicker } from "./SymbolPicker";

/** Today's closes as a small line, scaled to its own high and low. */
function Spark({ values }: { values: number[] }) {
  if (values.length < 2) return <span className="mk-spark" />;
  const low = Math.min(...values),
    span = Math.max(...values) - low || 1;
  const points = values.map((value, at) => `${((at / (values.length - 1)) * 100).toFixed(2)},${(25 - ((value - low) / span) * 22).toFixed(2)}`).join(" ");
  return (
    <svg className="mk-spark" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** A row's price and change. Bitcoin's moves with every trade while the stream is live. */
function Figure({ quote, live }: { quote: Quote | undefined; live: boolean }) {
  const now = useLivePrice(live) ?? quote?.price;
  const moved = change(now, quote?.previous);
  const tone = moved ? (moved.up ? "mk-up" : "mk-down") : "";
  return (
    <span className="mk-fig num">
      {now !== undefined ? <b>{price(now, digitsFor(now))}</b> : <b className="dim">{quote?.error ? "No price" : "…"}</b>}
      <small className={tone} title={moved && quote?.basis ? `Change over the ${quote.basis === "24 hours" ? "last 24 hours" : "day, since the previous close"}` : undefined}>
        {moved ? moved.text : quote?.session === "closed" ? "closed" : " "}
      </small>
    </span>
  );
}

/** The list's name, which turns into a text box when clicked. */
function ListName({ name, onRename }: { name: string | undefined; onRename: (name: string) => void }) {
  const [editing, setEditing] = useState(false);
  const done = useRef(false);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    setEditing(false);
    if (value !== null) onRename(value.trim().slice(0, MAX_LIST_NAME));
  };
  if (!editing)
    return (
      <button
        className="inst-name mk-rename"
        onClick={() => {
          done.current = false;
          setEditing(true);
        }}
        title="Rename this watchlist"
      >
        {name || LIST_NAME}
      </button>
    );
  return (
    <input
      className="mk-name-edit"
      autoFocus
      defaultValue={name ?? ""}
      placeholder={LIST_NAME}
      maxLength={MAX_LIST_NAME}
      aria-label="Watchlist name"
      onFocus={(event) => event.currentTarget.select()}
      onBlur={(event) => finish(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") finish(event.currentTarget.value);
        if (event.key === "Escape") {
          event.stopPropagation();
          finish(null);
        }
      }}
    />
  );
}

/** Prices to keep an eye on. Clicking one loads it into the selected chart. */
export function Watchlist({
  spec,
  quotes,
  current,
  onPick,
  onChange,
  onRename,
  onRemove,
}: {
  spec: ListSpec;
  quotes: Record<string, Quote>;
  /** The symbol on the selected chart, marked in the list. */
  current: string | null;
  onPick: (item: Instrument) => void;
  onChange: (items: Instrument[]) => void;
  onRename: (name: string) => void;
  onRemove: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const full = spec.items.length >= MAX_LIST;
  // A row being dragged by its handle: where it started and where it would land now.
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const shown = drag ? moveItem(spec.items, drag.from, drag.to) : spec.items;

  const grab = (index: number) => (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ from: index, to: index });
  };
  const slide = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!drag || !list.current) return;
    // The landing place is how many of the other rows have their middle above the pointer.
    const others = [...list.current.children].filter((_, at) => at !== drag.to);
    const to = others.filter((row) => {
      const box = row.getBoundingClientRect();
      return box.top + box.height / 2 < event.clientY;
    }).length;
    if (to !== drag.to) setDrag({ ...drag, to });
  };
  const drop = () => {
    if (drag && drag.to !== drag.from) onChange(moveItem(spec.items, drag.from, drag.to));
    setDrag(null);
  };
  /** Arrow keys on a handle move its row one place, and the handle keeps focus. */
  const nudge = (index: number, by: number, symbol: string) => {
    const to = index + by;
    if (to < 0 || to >= spec.items.length) return;
    onChange(moveItem(spec.items, index, to));
    requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>(`[data-move="${CSS.escape(symbol)}"]`)?.focus());
  };

  return (
    <section className="inst mk-panel" aria-label={spec.name || LIST_NAME}>
      <div className="mk-head mk-grip">
        <div className="mk-facts">
          <ListName name={spec.name} onRename={onRename} />
          <span className="inst-plain">click a row to chart it</span>
        </div>
        <div className="mk-tools">
        <button className="mk-tool" onClick={() => setAdding(true)} disabled={full} title={full ? `A watchlist holds ${MAX_LIST} symbols` : "Add a symbol"} aria-label="Add a symbol to this watchlist">
          +
        </button>
        <button className="mk-tool" onClick={onRemove} title="Remove this watchlist" aria-label="Remove this watchlist">
          ×
        </button>
        </div>
      </div>
      {spec.items.length === 0 ? (
        <div className="mk-empty">
          <p className="sub">Nothing on this list yet.</p>
          <button className="btn sm" onClick={() => setAdding(true)}>
            Add a symbol
          </button>
        </div>
      ) : (
        <ul className={`mk-list${drag ? " mk-sorting" : ""}`} ref={list}>
          {shown.map((item, index) => {
            const quote = quotes[item.symbol];
            const moved = change(quote?.price, quote?.previous);
            const tone = moved ? (moved.up ? "mk-up" : "mk-down") : "";
            return (
              <li key={item.symbol} className={[item.symbol === current ? "sel" : "", drag?.to === index ? "mk-lifted" : ""].filter(Boolean).join(" ") || undefined}>
                <button
                  className="mk-move"
                  data-move={item.symbol}
                  onPointerDown={grab(index)}
                  onPointerMove={slide}
                  onPointerUp={drop}
                  onPointerCancel={() => setDrag(null)}
                  onKeyDown={(event) => {
                    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                      event.preventDefault();
                      nudge(index, event.key === "ArrowUp" ? -1 : 1, item.symbol);
                    }
                  }}
                  title="Drag to reorder"
                  aria-label={`Move ${item.name}: drag, or use the up and down arrow keys`}
                >
                  <svg viewBox="0 0 8 14" aria-hidden="true">
                    {[2, 7, 12].flatMap((y) => [1.5, 6.5].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.2" />))}
                  </svg>
                </button>
                <button className="mk-row" onClick={() => onPick(item)} title={quote?.error ?? `Chart ${item.name}`}>
                  <span className="mk-who">
                    <b>{item.name}</b>
                    <small className="num">{item.symbol}</small>
                  </span>
                  <span className={tone}>{quote?.spark ? <Spark values={quote.spark} /> : <span className="mk-spark" />}</span>
                  <Figure quote={quote} live={item.symbol === BITCOIN} />
                </button>
                <button className="mk-drop" onClick={() => onChange(spec.items.filter((other) => other.symbol !== item.symbol))} title={`Remove ${item.name}`} aria-label={`Remove ${item.name} from this watchlist`}>
                  ×
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {adding && (
        <SymbolPicker
          title="Add to watchlist"
          onClose={() => setAdding(false)}
          onPick={(item) => {
            setAdding(false);
            if (!spec.items.some((other) => other.symbol === item.symbol)) onChange([...spec.items, item]);
          }}
        />
      )}
    </section>
  );
}
