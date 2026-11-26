import { useEffect, useState } from "react";

import DayShapePath from "./DayShapePath";
import styles from "./DayShapeLayout.module.css";

interface Measurement {
  symbol: string;
  date: string;
  efficiency: number;
  crossings: number;
  big_move_time: number;
  relative_range: number;
  detrended_path: number[];
}

export function ShapeMetrics({ measurement, definitions = false }: { measurement: Measurement; definitions?: boolean }) {
  const rows = [
    ["Efficiency", measurement.efficiency.toFixed(2), "Signed open-to-close log return divided by the session’s log range."],
    ["Crossings", String(measurement.crossings), "Crossings of the straight open-to-close path."],
    ["Largest-move timing", `${Math.round(100 * measurement.big_move_time)}%`, "When the largest move between hourly samples occurred."],
    ["Range vs recent", `${measurement.relative_range.toFixed(2)}×`, "Range divided by the prior 20-session median."],
  ];
  return (
    <dl className={styles.metrics}>
      {rows.map(([label, value, definition]) => (
        <div key={label} className={styles.metric}>
          <dt>{label}</dt>
          <dd>
            <div className={styles.value}>{value}</div>
            {definitions && <p className={styles.definition}>{definition}</p>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

interface Reading {
  symbol: string;
  expected: string;
  measurement: Measurement | null;
  source: "hourly" | "study";
}

export function useShapeReading(symbol: string) {
  const [reading, setReading] = useState<Reading | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
    const controller = new AbortController();
    async function refresh() {
      try {
        const response = await fetch(`/market-weather-data/day-shape?symbol=${encodeURIComponent(symbol)}`, { signal: controller.signal });
        if (!response.ok) throw new Error();
        const doc: Reading = await response.json();
        if (doc.symbol !== symbol) throw new Error();
        if (!controller.signal.aborted) { setReading(doc); setFailed(false); }
      } catch { if (!controller.signal.aborted) setFailed(true); }
    }
    void refresh();
    const interval = window.setInterval(refresh, 900_000);
    return () => { controller.abort(); window.clearInterval(interval); };
  }, [symbol]);
  return { reading: reading?.symbol === symbol ? reading : null, failed };
}

export default function DayShapeReading({ symbol, onDictionary }: { symbol: string; onDictionary: () => void }) {
  const { reading, failed } = useShapeReading(symbol);
  const measurement = reading?.measurement;
  return (
    <section className={`surface-card mb-4 p-4 ${styles.surface}`} aria-label="Completed session day shape">
      <header className={styles.header}>
        <div>
          <h3 className="text-lg font-semibold">{symbol} day shape</h3>
          {measurement && <p className={styles.metadata}>
            Completed session · {measurement.date} · {reading?.source === "hourly" ? "Measured from hourly bars" : "Published study measurement"}
          </p>}
        </div>
        <button className="field-button field-button-secondary" type="button" onClick={onDictionary}>Day-shape dictionary</button>
      </header>
      {measurement ? (
        <div className={`${styles.analysisGrid} ${styles.compact}`}>
          <figure className={styles.plotPanel}>
            <figcaption className={styles.plotTitle}>Detrended session path</figcaption>
            <DayShapePath title={`${symbol} detrended session path`} mean={measurement.detrended_path} />
          </figure>
          <ShapeMetrics measurement={measurement} />
        </div>
      ) : <p className={styles.metadata}>{reading ? "No published day shape for this ticker." : failed ? "Day-shape measurements are unavailable." : "Loading completed-session measurements…"}</p>}
      {reading && measurement && measurement.date < reading.expected && <p className="mt-2 text-sm text-amber-200">Coverage behind {reading.expected}</p>}
      {measurement && failed && <p className={styles.metadata}>Refresh unavailable. Showing the last loaded publication.</p>}
    </section>
  );
}
