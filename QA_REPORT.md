# QA report

## Metals technical score v2.0

December 1, 2026. The metals dashboard now uses 60% volatility-adjusted moving-average trend and 40% directional 20- and 60-session momentum. The score averages up to three sessions and centers on 50. The Wilder RSI remains visible as context. The newest provider bar can still be in progress.

Replayed 2,818 session-to-session changes across the six metals using the dashboard’s public daily price histories. Each run used only observations available through its evaluated session within the service’s 400-calendar-day lookback. The old formula reproduced the live score for all six metals on December 1.

| Absolute score change | v1.2 | v2.0 |
| --- | ---: | ---: |
| Mean | 6.26 points | 1.96 points |
| 95th percentile | 22.0 points | 5.3 points |
| Changes of five points or more | 1,336 | 177 |

The replay measures score sensitivity. The score describes price structure and momentum, and its relative rank compares the tracked metals.

Verified with 29 backend metals tests, four dashboard component tests, and the production frontend build and bundle budget.

## Metals macro, ETF activity and price structure

December 2, 2026. The Overview adds source-dated context beside technical rankings. Real yields (FRED DFII10) and the broad dollar (DTWEXBGS) show changes over 20 source observations. Growth context is the Chicago Fed's three-month National Activity Index (CFNAIMA3). GLD positioning shows the 20-session change in reported ounces and estimated share count, cross-checked against NAV-implied share counts. A discrepancy above 0.25 percentage points suppresses the estimate.

Sensitivity uses log metal returns against changes in real yields and log dollar prices over 126 matched observations, with fitted slopes, R² and the last matched date. It describes historical association. Price structure uses completed daily bars through the preceding New York date, comparing 20-session to 60-session volatility. Compression begins at 0.75× or below. The prior 20 closes define the range. The gold watch tracks cooler U.S. activity, falling real yields and a weaker dollar. Alignment also requires estimated GLD share growth above 0.1% and a close above that range.

The context endpoint uses its own cache and source freshness gates. The ±5-point gold pilot slightly reduced rank correlation with subsequent 20-session returns (0.324 to 0.319 across 452 overlapping observations). The context reads as evidence accompanying the technical score.

Validation covered 41 backend tests, five dashboard component tests, the frontend build and a source replay using the official FRED CSVs, SPDR archive and all six dashboard price histories.

## Crypto summary cards

December 2, 2026. The Crypto Regime Snapshot and Leadership Snapshot now use the Metals page's card hierarchy, border shape and compact typography. Basket regime sits with market cap, BTC dominance, daily breadth and 24-hour market cap change. The leadership cards show rank, price, technical score, classification and bar date. Unavailable dominance and breadth use plain placeholders.

Eight component tests and the frontend build passed. Chrome preview checks at 1,360 and 390 pixels confirmed the two card groups, with no horizontal page overflow or serious accessibility findings in the checked sections.

## TradingView Market Chart

December 7, 2026. Views now includes `/market-chart`, with five-minute charts for SPY, QQQ, and IWM. Day + extended uses delayed Cboe One data. Overnight uses the separate Blue Ocean ATS indicative symbols. Each selection has a direct TradingView link to its source symbol.

Chrome checks at 1,360 and 390 pixels confirmed populated charts, symbol switching, no horizontal page overflow, and an available direct link when the widget host was blocked. The same-origin wrapper permits only the Advanced Chart frame from TradingView. The site's general content security policy retains its existing frame and script rules. The build, bundle budget and 18 navigation and component tests passed.
