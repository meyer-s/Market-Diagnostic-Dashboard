# A/B release log

Prepared 2026-12-28. Pending means no deployment date yet. Record the actual UTC date on release. No migration or score change.

For one fix, reverse only the named change and its test in f9afbf0. Review shared helpers and run the affected tests. For all fixes, restore the saved pre-release images. Keep the production files preserved in 5aa74c4.

| Root ID | Fix | Deployed (UTC) | Undo |
|---|---|---|---|
| CREDIT-UNITS | Convert credit spreads to bp. | Pending | Restore the prior spread formatter. |
| RRP-UNITS | Keep reverse repo in $B. | Pending | Restore the prior RRP divisor. |
| BOND-DATE | Keep UTC bond observation dates. | Pending | Restore local chart-date formatting. |
| INTRADAY-TIME | Identify Eastern times for intraday data. | Pending | Revert the affected date formatters. |
| RECAP-DATE | Interpret recap publication times consistently. | Pending | Revert updateStyles date parsing. |
| NEWS-CAP | Filter, order and page the full news window. | Pending | Restore the legacy list client before withdrawing the archive route. |
| AG-SCHEDULE | Separate CFTC survey and scheduled release dates. | Pending | Restore the weekly calendar and prior report copy. |
| ENERGY-BASE | Use complete EIA years and the 2025 fallback. | Pending | Revert the generation mix service and source badge together. |
| MAP-FLAT | Describe zero returns as flat. | Pending | Restore signs and accessible direction text. |
| DTE | Show expiry days even without a mark. | Pending | Restore the price guard on expiry days. |
| PAYOFF | Identify single-leg exit multiples. | Pending | Revert the options payoff captions. |
| MISSING-MARK | Distinguish unavailable prices from zero. | Pending | Restore the prior price and linked-position renderers. |
| ST-01 | Disclose gaps in expected two-hour bars. | Pending | Revert the coverage helper and candle caption. |
| RE-MEDIAN | Identify economy-wide median CPI. | Pending | Restore the CPI service and chart names. |
| RE-SALES | Identify the three-month sales mean. | Pending | Revert sales labels and tooltip. |
| ENERGY-GAS | Identify conventional regular gasoline and join WTI only on or before pump dates. | Pending | Revert both spot lookups, regime text and pump labels. |
| AG-UNIVERSE | Count agricultural inputs including equity proxies. | Pending | Restore the contract caption. |
| CRYPTO-EMPTY | Identify raw-only trends. | Pending | Restore the prior trend legend. |
| MAP-SPARK | Label day return scaling and trailing horizons. | Pending | Restore sector sparkline text. |
| MAP-GEOMETRY | Explain diameter scaling and align the axis. | Pending | Restore map caption and axis offsets. |
| MAP-TIME | Identify the page load time. | Pending | Restore the prior time badge. |
| MAP-PROXY | Identify ETF and index symbols. | Pending | Restore the prior chart and table labels. |
| NEWS-SYMBOLS | Distinguish tracked symbols from those with articles. | Pending | Restore the prior news count caption and binding. |
| RECAP-LIST | Identify the displayed subset. | Pending | Restore the previous list count caption. |
| COVERAGE | Identify the visible indicator count. | Pending | Restore the dashboard count caption. |
| OBSERVATION-PERIOD | Separate observation periods from release times. | Pending | Restore the prior date parsing and observation captions. |
| SYNTHETIC-TAIL | Stop appending a current-looking history point. | Pending | Revert the chart history adapter. |
| TIME-AXIS | Describe the first and last plotted observations. | Pending | Restore the prior breakdown axis captions. |
| BREADTH-BASE | Describe the unrebased ETF ratio. | Pending | Restore prior breadth metadata. |
| BOND-DIRECTION | Distinguish stress from stability. | Pending | Restore the bond panel headings. |
| CONSUMER-METHOD | Document the 15% sector term. | Pending | Restore prior consumer metadata and explanation. |
| BOND-VOL | Describe absolute yield changes and window. | Pending | Restore the prior volatility definition. |
| FLOW-LINK | Identify the destination market table. | Pending | Restore the prior Yahoo link caption. |

## Deferred issues

- **ENERGY-MISSING** (2026-12-28). The Energy headline and chart can disagree, and scores can change as contracts become available or drop out. Cause unknown. Deferred for a later fix with DOW-MISSING.
