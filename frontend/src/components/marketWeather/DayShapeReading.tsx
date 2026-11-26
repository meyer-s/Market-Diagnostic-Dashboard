import { useEffect, useState } from "react";

interface Measurement {
  symbol: string;
  date: string;
  efficiency: number;
  crossings: number;
  big_move_time: number;
  relative_range: number;
  detrended_path: number[];
}

export function ShapeMetrics({ measurement }: { measurement: Measurement }) {
  const rows = [
    ["Efficiency", measurement.efficiency.toFixed(2)],
    ["Crossings", String(measurement.crossings)],
    ["Largest-move timing", `${Math.round(100 * measurement.big_move_time)}%`],
    ["Range vs recent", `${measurement.relative_range.toFixed(2)}×`],
  ];
  return <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
    {rows.map(([label, value]) => <div key={label} className="stat-card">
      <dt className="text-xs text-stealth-300">{label}</dt>
      <dd className="mt-1 text-lg font-semibold tabular-nums text-stealth-50">{value}</dd>
    </div>)}
  </dl>;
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
  return <section className="surface-card mb-4 p-4" aria-label="Completed session day shape">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="text-base font-semibold">{symbol} day shape</h3>
      <button className="min-h-11 text-sm text-stealth-200 underline" onClick={onDictionary}>Day-shape dictionary</button>
    </div>
    {measurement ? <>
      <p className="text-sm text-stealth-300">Completed session · {measurement.date} · {reading?.source === "hourly" ? "Measured from hourly bars" : "Published study measurement"}{reading && measurement.date < reading.expected ? ` · Coverage behind ${reading.expected}` : ""}</p>
      <ShapeMetrics measurement={measurement} />
    </> : <p className="text-sm text-stealth-300">{reading ? "No published day shape for this ticker." : failed ? "Day-shape measurements are unavailable." : "Loading completed-session measurements…"}</p>}
    {measurement && failed && <p className="text-sm text-stealth-300">Refresh unavailable. Showing the last loaded publication.</p>}
  </section>;
}
