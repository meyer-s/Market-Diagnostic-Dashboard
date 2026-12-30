import { formatDateTime } from "../utils/styleUtils";

export type PineQuote = {
  code: string;
  ticker: string | null;
  points: number;
  current_price?: number;
  bar_start?: string;
  bar_volume?: number;
};

export type CanolaReference = { price: number; date: string; url: string };
export type EthanolReference = { price: number; date: string; bar_start: string; ticker: string; points: number };

export function AgriculturePrices({ symbols, canola }: {
  symbols?: PineQuote[];
  canola?: CanolaReference | null;
}) {
  const pine = symbols?.find(item => item.code === "SYP" && item.bar_start && item.current_price != null);
  if (!pine && !canola) return null;
  return (
    <div aria-label="Agriculture price sources" role="group"
      className="grid gap-px border-t border-stealth-700/80 bg-stealth-700/80 text-xs leading-5 text-stealth-300 md:grid-flow-col md:auto-cols-fr">
      {pine?.bar_start && (
        <div className="bg-stealth-950 px-4 py-3 md:px-5">
          <p className="flex flex-wrap items-baseline gap-x-2">
            <strong className="text-stealth-100">Southern Yellow Pine</strong>
            <span className="tabular-nums text-white">USD {pine.current_price?.toFixed(2)} / 1,000 board feet</span>
            <span className="text-sky-300">Included in score</span>
          </p>
          <p>{pine.ticker} · Yahoo Finance · {pine.points} observed days</p>
          <p>Latest hourly bar starts {formatDateTime(pine.bar_start)} ET.
            {pine.bar_volume === 0 && " Zero reported volume."} Settlement unconfirmed.</p>
        </div>
      )}
      {canola && (
        <div className="bg-stealth-950 px-4 py-3 md:px-5">
          <p className="flex flex-wrap items-baseline gap-x-2">
            <strong className="text-stealth-100">Canola</strong>
            <span className="tabular-nums text-white">CAD {canola.price.toFixed(2)} / tonne</span>
            <span className="text-amber-300">Excluded from score</span>
          </p>
          <p>ICE Par Region · <a className="underline" href={canola.url} target="_blank" rel="noreferrer">Manitoba weekly report, {canola.date}</a></p>
          <p>Daily contract history unavailable.</p>
        </div>
      )}
    </div>
  );
}

export function ChicagoEthanol({ reference }: { reference?: EthanolReference | null }) {
  if (!reference) return null;
  return (
    <div className="mt-3 border-t border-stealth-700 pt-3 text-xs leading-5 text-stealth-300" role="group" aria-label="Chicago ethanol reference">
      <p className="flex flex-wrap items-baseline gap-x-2">
        <strong className="text-stealth-100">Chicago ethanol (Platts)</strong>
        <span className="tabular-nums text-white">USD {reference.price.toFixed(4)} / gal</span>
        <span className="text-amber-300">Historical · Excluded from score</span>
      </p>
      <p>{reference.ticker} · Yahoo Finance · {reference.points} observed days · Last hourly bar starts {formatDateTime(reference.bar_start)} ET.</p>
      <p>Separate from the retired EH contract. Too few recent prices for a daily score.</p>
    </div>
  );
}
