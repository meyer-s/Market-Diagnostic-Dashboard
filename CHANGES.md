# A/B release log

Deployed 2026-12-28 at 21:58 UTC from `7bc7b540073c36af6c47d7b9602b6196452524b7`. All 33 A/B fixes were included. No database migration or scoring rule change.

For one fix, reverse only the named change and its test in f9afbf0. Review shared helpers and run the affected tests. For a full rollback, restore the saved frontend, backend and scheduler images tagged `ab-20261228t2021z`. Leave the database in place. Keep the production files preserved in 5aa74c4.

| Root ID | Fix | Deployed (UTC) | Undo |
|---|---|---|---|
| CREDIT-UNITS | Convert credit spreads to bp. | 2026-12-28 | Restore the prior spread formatter. |
| RRP-UNITS | Keep reverse repo in $B. | 2026-12-28 | Restore the prior RRP divisor. |
| BOND-DATE | Keep UTC bond observation dates. | 2026-12-28 | Restore local chart-date formatting. |
| INTRADAY-TIME | Identify Eastern times for intraday data. | 2026-12-28 | Revert the affected date formatters. |
| RECAP-DATE | Interpret recap publication times consistently. | 2026-12-28 | Revert updateStyles date parsing. |
| NEWS-CAP | Filter, order and page the full news window. | 2026-12-28 | Restore the legacy list client before withdrawing the archive route. |
| AG-SCHEDULE | Separate CFTC survey and scheduled release dates. | 2026-12-28 | Restore the weekly calendar and prior report copy. |
| ENERGY-BASE | Use complete EIA years and the 2025 fallback. | 2026-12-28 | Revert the generation mix service and source badge together. |
| MAP-FLAT | Describe zero returns as flat. | 2026-12-28 | Restore signs and accessible direction text. |
| DTE | Show expiry days even without a mark. | 2026-12-28 | Restore the price guard on expiry days. |
| PAYOFF | Identify single-leg exit multiples. | 2026-12-28 | Revert the options payoff captions. |
| MISSING-MARK | Distinguish unavailable prices from zero. | 2026-12-28 | Restore the prior price and linked-position renderers. |
| ST-01 | Disclose gaps in expected two-hour bars. | 2026-12-28 | Revert the coverage helper and candle caption. |
| RE-MEDIAN | Identify economy-wide median CPI. | 2026-12-28 | Restore the CPI service and chart names. |
| RE-SALES | Identify the three-month sales mean. | 2026-12-28 | Revert sales labels and tooltip. |
| ENERGY-GAS | Identify conventional regular gasoline and join WTI only on or before pump dates. | 2026-12-28 | Revert both spot lookups, regime text and pump labels. |
| AG-UNIVERSE | Count agricultural inputs including equity proxies. | 2026-12-28 | Restore the contract caption. |
| CRYPTO-EMPTY | Identify raw-only trends. | 2026-12-28 | Restore the prior trend legend. |
| MAP-SPARK | Label day return scaling and trailing horizons. | 2026-12-28 | Restore sector sparkline text. |
| MAP-GEOMETRY | Explain diameter scaling and align the axis. | 2026-12-28 | Restore map caption and axis offsets. |
| MAP-TIME | Identify the page load time. | 2026-12-28 | Restore the prior time badge. |
| MAP-PROXY | Identify ETF and index symbols. | 2026-12-28 | Restore the prior chart and table labels. |
| NEWS-SYMBOLS | Distinguish tracked symbols from those with articles. | 2026-12-28 | Restore the prior news count caption and binding. |
| RECAP-LIST | Identify the displayed subset. | 2026-12-28 | Restore the previous list count caption. |
| COVERAGE | Identify the visible indicator count. | 2026-12-28 | Restore the dashboard count caption. |
| OBSERVATION-PERIOD | Separate observation periods from release times. | 2026-12-28 | Restore the prior date parsing and observation captions. |
| SYNTHETIC-TAIL | Stop appending a current-looking history point. | 2026-12-28 | Revert the chart history adapter. |
| TIME-AXIS | Describe the first and last plotted observations. | 2026-12-28 | Restore the prior breakdown axis captions. |
| BREADTH-BASE | Describe the unrebased ETF ratio. | 2026-12-28 | Restore prior breadth metadata. |
| BOND-DIRECTION | Distinguish stress from stability. | 2026-12-28 | Restore the bond panel headings. |
| CONSUMER-METHOD | Document the 15% sector term. | 2026-12-28 | Restore prior consumer metadata and explanation. |
| BOND-VOL | Describe absolute yield changes and window. | 2026-12-28 | Restore the prior volatility definition. |
| FLOW-LINK | Identify the destination market table. | 2026-12-28 | Restore the prior Yahoo link caption. |

## Deferred issues

- **ENERGY-MISSING** (2026-12-28). The Energy headline and chart can disagree, and scores can change as contracts become available or drop out. Cause unknown. Deferred for a later fix with DOW-MISSING.
- **MAP-TIMEOUT** (2026-12-28). Market Map returned HTTP 504 on the third and fourth attempts. On the fourth, the data request timed out at 60 seconds. After a 120-second pause the first retry returned HTTP 200 in 12.42 seconds. The request logic and backend matched the prior release. Cause unknown.

## Deployment notes for 2026-12-28

- **DEPLOY-PERMISSIONS**. The first attempt failed because nginx could not read public assets. The release now restricts permission changes to reviewed public output, makes files read-only and checks access as nginx. Roll back using the saved images. Keep the permission checks in future builds.
- The earlier attempts were rolled back after the permissions error, Energy discrepancy and Market Map timeout, respectively. The fourth stayed live. A prior GLW timeout recovered, and the earlier dashboard comparison showed a 14-second news refresh difference.
- The sequential check covered 30 URLs and 31 views. Both private options views and GLW, MU, NVDA, SPY and TSM loaded. The first Market Chart check ended before drawing was confirmed. The retry found seven canvases.
- Successful visits over 15 seconds included GLW (28.5 s), private options (24.8 s including the tab pause), NVDA (19.1 s), TSM (16.8 s), MU (16.7 s), Dashboard (16.1 s) and Energy (15.6 s).
- Some text indicated unavailable data on Energy, both options views, all five ticker pages, Volume & Breadth, Metals, Real Estate and Fed Rate Path. Each page populated. The check did not validate each underlying value.
- PostgreSQL repeated its existing collation version warning during backup. Both fresh database archives decoded successfully.
