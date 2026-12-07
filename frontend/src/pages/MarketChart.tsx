import { useState } from "react";
import PageHeader from "../components/ui/PageHeader";
import SegmentedControl from "../components/ui/SegmentedControl";

const markets = [
  { value: "AMEX:SPY", label: "SPY" },
  { value: "NASDAQ:QQQ", label: "QQQ" },
  { value: "AMEX:IWM", label: "IWM" },
];

type Session = "day" | "overnight";

const sessions: Array<{ value: Session; label: string }> = [
  { value: "day", label: "Day + extended" },
  { value: "overnight", label: "Overnight" },
];

export default function MarketChart() {
  const [market, setMarket] = useState(markets[0].value);
  const [session, setSession] = useState<Session>("day");
  const ticker = market.split(":")[1];
  const overnight = session === "overnight";
  const symbol = overnight ? `BOATS:${ticker}` : market;
  const chartQuery = new URLSearchParams({ symbol });

  return (
    <div className="page-shell page-stack">
      <PageHeader
        title="Market Chart"
        description="Intraday charts for the S&P 500, Nasdaq-100, and Russell 2000 ETFs."
      />

      <section className="surface-card space-y-3 p-3 sm:p-4" aria-label="ETF chart">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="flex flex-wrap gap-2">
            <SegmentedControl label="ETF" value={market} options={markets} onChange={setMarket} />
            <SegmentedControl label="Market session" value={session} options={sessions} onChange={setSession} />
          </div>
          <a
            className="field-button field-button-secondary"
            href={`https://www.tradingview.com/symbols/${symbol.replace(":", "-")}/`}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open {ticker} on TradingView
          </a>
        </div>

        <iframe
          key={symbol}
          className="block h-[clamp(24rem,65svh,42rem)] w-full rounded-lg"
          src={`/_widgets/tradingview.html?${chartQuery}`}
          title={`${ticker} ${overnight ? "overnight" : "intraday"} chart from TradingView`}
          referrerPolicy="no-referrer"
        />

        <p className="text-sm text-stealth-400">
          {overnight
            ? "Indicative overnight prices from Blue Ocean ATS via TradingView."
            : "Delayed Cboe One data via TradingView. Extended-hours coverage depends on the symbol."}
        </p>
      </section>
    </div>
  );
}
