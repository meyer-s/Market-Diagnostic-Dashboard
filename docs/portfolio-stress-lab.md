# Portfolio Stress Lab

Research route: `/research/portfolio-stress-lab`. Public observations endpoint: `/portfolio-stress/assumptions` (through `/api` in the browser). The observations endpoint receives no portfolio amounts. Creating a short link explicitly saves the scenario on this site.

## Interface and calculations

The adjustable stock/bond portfolio opens by default alongside VOO, NOBL, and BIICX proxy comparisons. The focused allocation slider ranges from 0% to 100%, with VOO/NOBL and BND/IEF/GOVT selectors. The original BIICX case remains a fixed, explicitly illustrative multi-asset stress proxy. Start and trough years independently control the stress window; the normalized geometric weights preserve the entered cumulative equity shock. Before and after the window the selected forward returns apply. An unfinished stress window is identified at the horizon.

Month-end contributions, after-tax distribution reinvestment, average sleeve basis, simultaneous tax-funded rebalancing, cash-flow-adjusted drawdown, purchasing power, estimated final-sale tax, source-dated observations share the same dependency-free engine. The native React page reuses PageHeader, FormField, SegmentedControl, DataScroller, DetailsDisclosure, EvidenceStateNotice, AccessibleChartFrame, useApi, shared chart formatting, metric colors, and existing surface/stat/button classes. It adds no stylesheet, iframe, separate app header, or download flow.

## Data contract

The existing FRED and BLS credentials and configured market provider are reused on the backend. Yahoo supplies trailing cash distributions from unadjusted prices and a complete prior year of payouts. FRED provides CPI/PCE prints, Treasury yields, corporate spread context, unemployment, Michigan inflation expectations, Cleveland Fed expected inflation, and a market-breakeven fallback. BLS supplies CPI-U NSA separately from FRED's seasonally adjusted CPI. Actual observation dates remain distinct from retrieval times; unknown dates, incomplete coverage, stale values, and provider failures do not become current model inputs. All feeds are allowlisted; no credentials or raw provider errors are returned.

The page refreshes on load and every 15 minutes while visible. Shared snapshots normally refresh hourly; partial snapshots retry after 5 minutes. Prior provider observations are retained as stale when a refresh fails. No separate scheduled task is needed: the next visit checks the shared cache and refreshes expired observations.

The data-linked scenario assumes constant equity valuations: stock return = distribution yield + long-term inflation + a user-selected real earnings-growth assumption. Bond returns use cash distribution yield as an explicitly labeled income/return proxy, not YTM or a promised return. The inflation path moves from a near-term expectation to a long-term expectation, with documented fallbacks. Manual Higher, Moderate, and Custom return presets remain available. Durations, convexities, corporate shares, historical analogue shocks, growth assumptions, and tax rates remain manual and visible. Price history, news, and short-horizon trend scores are not extrapolated into multi-year forecasts.

## Verification

- `node --test frontend/scripts/tests/portfolio-stress-engine.test.cjs`
- `pytest backend/tests/test_portfolio_stress.py`
- `cd frontend && pnpm build`

Source rules: [IRS Publication 550](https://www.irs.gov/publications/p550), [NY IT-225](https://www.tax.ny.gov/forms/current-forms/it/it225i.htm), and each on-page observation link. Fund tax exemptions, lot holding periods, loss offsets, return of capital, and actual Roth eligibility are outside this simplified scenario model.

## Sharing and review

Share scenario captures all model settings (including dollar amounts), active distribution and inflation inputs with observation dates, chart visibility, snapshot time and model version in an immutable database snapshot. The public URL is /s/ followed by a 16-character identifier. Older self-contained fragment links still open and can be shortened without changing their captured inputs. The reader recalculates all four portfolios and checks annual nominal and real values, basis, taxes, estimated liquidation tax, maximum drawdown and rebalance years against the saved result fingerprint. This checks reproducibility. It does not authenticate an author. Shared views use captured inputs and leave the reader’s local workspace intact. A changed model that cannot reproduce a link displays an error. Update the model version when introducing incompatible calculation changes.

Enter ticker accepts USD stocks and funds on the stock side and USD ETFs or mutual funds on the bond side. The public ticker lookup receives a symbol only. The user classifies the sleeve by choosing a benchmark. Current trailing distributions supply income when available. A custom bond uses its benchmark’s duration, convexity and corporate share, with an independently editable state-tax exemption starting at zero. Custom tickers use the benchmark’s preset forward return in manual growth modes. The scenario audit displays active income sources, dates, annual pre-tax sleeve returns, inflation, cash contributions, taxes and ending balances.

The 2000–02 dot-com analogue uses the S&P 500 price-index drawdown of 49.1% for both equity benchmarks. From March 24, 2000 to October 9, 2002 the ten-year Treasury yield changed by −259 bp and the Baa spread over Treasuries by +177 bp. The selected start and trough determine how these cumulative moves enter the simulation. The audit links to the underlying historical series and identifies NOBL’s later launch.

Investment entry applies the same monthly schedule to each comparison portfolio. A delay can be measured from the projection or the selected stress start. Before the first beginning-of-month purchase, incoming month-end contributions accumulate in cash. Dollar-cost averaging divides the balance at entry into equal monthly purchases, sweeping any remaining cash interest with the final installment. Subsequent contributions buy at month-end. Cash APY is a manual effective annual rate (default 0%); cash interest is taxed monthly at the ordinary federal, state and NIIT rates in taxable mode. Unspent cash counts toward total wealth, basis and real balances, and is excluded from traded-sleeve rebalancing. Version 2 checks annual cash and entry purchases. Version 1 links replay with immediate investment.
