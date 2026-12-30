# Market feed integration

The release branch is `codex/market-feed-integrity-20261230`. The default branch at `6898b13` predates several features already running in production. Review the restored source through `e004f27` separately from the fixes that start at `6b8d8b6`. The latest fixes depend on that restored source.

## Future merge

1. In a clean review checkout, fetch both remote branches and check the commit counts and proposed tree with the commands below. A zero on the left means the release contains all of main. In that case the last two tree IDs should match.
2. If main advanced independently, create a separate integration branch from the reviewed release. Merge main there, review any conflict resolutions and run all checks on that exact tree.
3. Inspect the diff, scan new Git objects for secrets and check the sanitized architecture snapshot. Run the backend pytest suite and the frontend locked install, build, unit tests, lint and Chromium release checks described in the CI workflow.
4. Once promotion is authorized, open a pull request to main. Review the proposed merge result and its CI runs. Keep the deployed branch and image IDs available until the promoted release passes production verification.

```sh
git rev-list --left-right --count origin/main...origin/codex/market-feed-integrity-20261230
git merge-tree --write-tree origin/main origin/codex/market-feed-integrity-20261230
git rev-parse 'origin/codex/market-feed-integrity-20261230^{tree}'
```

## Checks after a release

- Verify backups and rollback images before promotion. Check a private candidate with jobs disabled. Compare the running backend, scheduler and public assets to the approved build and verify service health after the switch.
- Compare current scores, coverage and data confidence to the latest history row. Review [BLS](https://www.bls.gov/schedule/news_release/empsit.htm) and [BEA](https://www.bea.gov/news/schedule) dates annually and after schedule changes. Outside supported dates the API labels estimated age limits.
- Confirm that the model and the Agriculture, Energy and Real Estate pages show identical scores and UTC observation times across chart ranges. A cold start may serve a preview until the first successful scheduled refresh. A release requires no historical backfill.
- Preserve original recap labels. Reconstructed model states use observation dates and current weights. They cannot establish what was known at publication time.
- Check the dollar ratio against the [H.10 publication schedule](https://www.federalreserve.gov/releases/h10/). The money proxy uses [US weekly M2](https://fred.stlouisfed.org/series/WM2NS) and [OECD M3](https://www.oecd.org/en/data/indicators/broad-money-m3.html) for EA20, Japan and the UK. It compares the latest complete month to the same month a year earlier at fixed approximate exchange rates. The age limit is 62 days after month end.
- Verify Fed Rate Path stays out of navigation until there are completed observations. The GLD summary describes the most recent chain check for up to 15 minutes. Verify that missing quote times cannot support a usable pricing indication.

## Commodity publication review

Each successful scheduled Energy and Agriculture publication records the prices, symbols, quote dates, exclusions and score in the same database transaction. The internal record holds up to 192 distinct observation timestamps per market over the most recent 14 days. It starts at deployment. No historical prices are reconstructed for this record.

Run the following inside the backend container for a read-only summary.

~~~sh
python -m app.services.feed_evidence
~~~

Allow at least 168 hours between the first and last observations. Check the expected publication times, investigate gaps and review all exclusions. The mechanical checks cover missing dates, stale or nonpositive prices, duplicate tickers, coverage differences and excluded inputs that were also displayed. Compare questionable readings with independent sources. A clean summary alone cannot prove ticker identity or continuous service.

## Daily close comparisons

- Compare prior sessions only, using the next scheduled import in New York time. A same-day reading stays pending until the next day. A missed check may leave an observation unchecked. Check the reference coverage after a holiday or outage.
- Use [Cboe daily data](https://www.cboe.com/tradable-products/vix/vix-historical-data) for VIX. For SPY, replay the gap from its 50-day exponential moving average with at least 300 consecutive adjusted closes. For Breadth, compare only the RSP/SPY ratio to both closing and dividend-adjusted prices. Earlier adjustment history through March 19, 2026 is ambiguous and remains unchecked.
- Tolerances are 0.005 index points for VIX, 0.005 percentage points for the SPY gap and 0.000005 for the ratio. Daily comparisons do not verify sector participation, scores or the timing of an earlier observation. Keep the stored model history intact. Confirm the dashboard carries notices forward with the observation and marks affected weekly flips unconfirmed.

## Commodity and GLD verification

The [IBKR paper gateway connection](issues/deferred-ibkr-paper-gateway.md) is a deferred project. Skip live gateway checks until work resumes.

- Check that Agriculture uses returns per market before averaging within sectors. Changing a quote from dollars to cents or starting a new price history must not cause a return. No historical model rows should be replaced.
- Verify March, May, July, September and December delivery codes for [spring wheat](https://www.miaxglobal.com/markets/futures/miax-futures/daily-reports) and [cocoa](https://www.ice.com/products/7/Cocoa-Futures). The calculator rolls at the start of the prior month and recomputes each lookback from the chosen contract. It does not join the price levels of two deliveries. A first installation may warm the wheat cache once from a scheduler shell with the command below. Routine refreshes fetch up to four absent settlement files per hour.
- [Southern Yellow Pine](https://www.cmegroup.com/content/dam/cmegroup/markets/agriculture/files/southern-yellow-pine-fact-card.pdf) uses one CME delivery from the odd-month cycle. Roll on the 11th before the midmonth expiry. Validate the exchange, ticker, currency, name and bar values. Use the final observed hourly bar for each Chicago trading date. Retain bar time and volume separately. These prices can include zero-volume updates and are not official settlements. Require at least 30 observed dates with the latest 30 spanning at most 60 days and the newest price at most seven days old.
- Keep the NYMEX RS mapping out of [ICE canola](https://www.ice.com/products/251/Canola-Futures). Display only the ICE Par Region row of the [Manitoba weekly report](https://www.gov.mb.ca/agriculture/markets-and-statistics/crop-statistics/grains-oilseeds-market-prices-current-year.html), in CAD per tonne. Neither the weekly reference nor any cash price enters the daily model.
- Show the next monthly [Chicago ethanol](https://www.cmegroup.com/markets/energy/biofuels/chicago-ethanol-platts-swap/specs) daytime bar as a separate historical reference. Keep CU out of the retired EH series and the daily score. Expire both supplemental prices after 14 days, or sooner if the delivery changes.
- [CBOT retired EH](https://www.cmegroup.com/content/dam/cmegroup/notices/ser/2025/04/ser-9540.pdf). The optional [USDA weekly Iowa truck average](https://www.ams.usda.gov/mnreports/ams_3616.pdf) expires after 14 days. It must never enter a futures return, count or score.
- GLD uses [IBKR historical bid/ask ticks](https://www.interactivebrokers.com/docs/tws-api/doc/md/historical-ticks) when the paper session and permissions allow. Verify the earliest contributing tick against the same underlying session and the exchange close, including short sessions. The snapshot request clock and contract trade time are insufficient. A failed check must withhold pricing.
- The closing sample uses up to two expiries within seven days of 30 days to expiry and three near-money strikes per expiry. Require two matched call/put pairs per expiry. The midpoint calculation uses the existing Black-Scholes solver, the application rate of 4.25%, zero dividend yield and actual calendar days divided by 365. This is a closing estimate. Open interest and directional setup checks stay separate.

~~~sh
python -c "from datetime import datetime, timezone; from app.services.commodity_reports import wheat_history; print(len(wheat_history(datetime.now(timezone.utc).date(), bootstrap=True)))"
~~~

## Reported exchange histories

The scheduled ETL publishes a shared snapshot for /api/market-internals/reported-history. The 90, 180 and 365 day windows count calendar days ending today in New York and show completed US stock sessions only. Opening Volume & Breadth reads the snapshot. The separate /overview request still requires all six measures. The reported series do not change model scores, establish representative coverage, or fill missing highs, lows or directional volumes.

- [Cboe daily files](https://www.cboe.com/markets/us/equities/market-statistics/historical-market-volume/) give executed shares by venue. Compare the NYSE (N), NASDAQ (Q) and NYSE American (A) rows with the monthly files after each month closes. Check shares and trades against the sum of the three tapes. NYSE Arca (P) is a separate venue.
- [Nasdaq Trader annual data](https://www.nasdaqtrader.com/Trader.aspx?id=DailyMarketFiles) supplies Advances, Declines and Unchanged. Check the date and totals against the published CSV. For a second check, sum Cboe Tape C across all market centers including off-exchange reporting facilities. Withhold counts for dates with missing fields or when consolidated trades or shares differ by more than 2 percent relative to Cboe. This tolerance is a local quality rule. It flags large discrepancies and cannot validate the direction of individual issues.
- Verify each panel's observation date, retrieval time, number of completed sessions and withheld rows. The check time stays unchanged on provider failures. A lag of more than seven calendar days marks the series historical. Keep the prior year in the shared snapshot at rollover because Nasdaq may retire its previous annual download. Review the new file's schema and coverage before treating gaps as market activity.

## Calculated stock samples

The reported-history endpoint also returns a separate samples object. It contains daily aggregates only. Keep it out of the combined exchange series, model scores and historical recaps. A sample represents the selected listings, with no scaling to exchange totals. The backfill omits earlier delistings and does not track historical listing moves. Sub-dollar rounding can affect unchanged counts. Daily shares can differ from consolidated exchange reports.

- On a new installation, run `python -m app.services.listing_breadth` once from the scheduler environment to initialize missing samples. The command reads two years of daily bars per selected listing. It skips existing markets and uses the same scheduler lock as routine updates. Use a dataset authorized for the intended deployment. Never put raw quotes, symbol files or snapshots in Git.
- [Nasdaq Trader](https://www.nasdaqtrader.com/Trader.aspx?id=SymbolDirDefs) supplies the current listing directory. Filter simple symbols of one to five letters for common and ordinary share descriptions. Exclude test issues, ETFs and several non-common instruments. The filter can include closed-end funds and omit some share classes. Select up to 256 lines per exchange by a stable ticker hash before checking prices. Retain the names and selection date. Skip a changed name, ticker or exchange and never silently replace a missing member.
- Refresh on trading days at 19:05 Eastern after the directory check. Retry unpublished markets and delayed coverage checks at 23:05. Allow a second between requests and stop on rate limits or repeated provider failures. Refresh from Yahoo Finance daily OHLCV without dividend adjustment. Check identity, currency, timezone, exchange and completed session. Existing published dates in the window are preserved. Check the session lag if the last observation is old.
- Compare adjacent closes only. Assign full day volume to advancing, declining or unchanged stocks. Withhold a day with less than 60% coverage. For a strict new intraday high or low require positive volume and valid bars over the current and previous 252 sessions. Require at least 50 qualifying stocks and 40% of the original selection for that pair of counts. These are local display thresholds.
- Inspect all three windows. Check that counts sum to compared, unchanged volume is separate, blanks differ from zeros and sample selection has no effect on the trading venue controls. Check that the combined view stays unavailable if its independent input checks fail.

## Exchange-wide records from public sources

Keep full directories, consolidated trades, trading venue figures, Nasdaq issue counts and stock samples distinct. None of these alone establishes all six exchange-wide breadth measures. The combined view must still withhold incomplete inputs.

- [Nasdaq Trader symbol files](https://www.nasdaqtrader.com/Trader.aspx?id=SymbolDirDefs) provide the separate Nasdaq and other listings plus a combined directory. Check the publisher date and New York time from the footer, including during backfill. Use completed sessions only. Require all three files from the same day at or after 16:00 Eastern and within 15 minutes of each other. Compare every non-test symbol and match primary market and ETF flag for each selected exchange. Include preferred shares, units, warrants and other classes. A single company can have several securities and some can go untraded.
- The scheduler checks at 18:45 and 22:45 Eastern. A successful day is immutable. Hold a change larger than 10% for manual investigation. A first installation starts collecting from the first matching day. For historical initialization use the [pinned public archive](https://github.com/supermodo/us-markets-timemachine/tree/9353737ef0e13c7232e12e0e3b932be231959b8d/data/nasdaq). Match the decompressed contents to the manifest digest, row count and footer, then group by the actual publisher date. Run each triplet through the same directory_row validation. Load only the checked aggregates under the exchange_directory job lock. Never overwrite a later snapshot with a backfill.
- [CTA definitions](https://www.ctaplan.com/odd-lots) distinguish NYSE listings on Tape A and Nasdaq listings on Tape C from Tape B, which pools NYSE American, Arca and other listings. Cboe reports shares and trades across reporting centers. Include the FINRA reporting facilities. Compare monthly totals per center with the sum of daily whole shares per center and exact trades. Preserve fractional volume for existing Nasdaq quality comparisons. Validate the reporting center roster before updating for any new venue. Do not infer directional volume from these totals.
- Compare all three public windows against the checked aggregates, including the earliest and latest dates, omitted days, measured zeros and separate listing and trading dates. Check that incomplete directories or center lists cannot create new observations. Existing samples must stay separate.

## Directional volume and 52-week records

The daily coverage check uses the full dated directory as its denominator. The numerator measures the price histories available to this application. NYSE and Nasdaq add a rotating collection beyond the fixed samples. NYSE American also checks up to 80 additional simple tickers. The current collection cannot supply all listing classes. Never use sample percentages to project totals.

- The directory job retains the latest roster internally. The listing job matches symbols, security descriptions and listing markets. It skips duplicate histories and ambiguous aliases. The second run can process a late roster without replacing published sample observations.
- Use adjacent completed closes to group shares by direction. Require every listing and keep unchanged shares separate. Cross-check summed shares against the same session's consolidated total on Tapes A and C. Tape B cannot provide a separate comparison for American.
- Require valid daily bars with positive volume on the observation day and all 252 prior sessions for each record comparison. Use strict intraday highs and lows. A security may set both records. Missing or untraded days prevent a full comparison.
- The reported-history breadth array contains separate daily coverage counts and nullable readings. The overview reads only these verified observations. Retired aliases and old overview caches cannot supply readings. Each overview chart requires 20 dates including the latest completed session. The composite requires 20 shared dates.
- For backfill, revalidate all three files for each date. Use the same signals and audit functions on identity-checked histories and the complete calendar. Store only the aggregates under the listing job lock. Verify the numerator against the population on every date, test that a missing session stays blank, and confirm other report histories remain unchanged.

### Additional NYSE and Nasdaq price histories

The listing job completes the fixed samples first. For each of NYSE and Nasdaq, it can then request up to 384 other exact symbols of one to five letters per pass at 7:05 and 11:05 p.m. Eastern on trading days. It skips sample members, even when they lack prices. The oldest attempt goes first. A stable ticker hash breaks ties without reference to price, performance, liquidity or available history. If the early batch was saved, the late pass uses a disjoint group after rechecking the directory and exclusions. If the early batch was missed, the late pass attempts one batch. Repeating a saved pass never adds another batch.

- Use the verified same-day directory and check its ETF flag against the provider's instrument type. Retain all existing currency, timezone, market, ticker and daily bar checks. Make one request at a time with a one-second pause. Stop on throttling or repeated provider errors.
- On each successful pass, count valid pairs and 253-session histories back to the start of the matching symbol, security description, market and ETF status in the registered directories. A changed identity starts a new period. A missing directory is never filled from current membership. The calendar window is 365 days. The latest dates may have fewer histories because later rotations can increase older counts.
- The private scheduler snapshots retain the ticker, identity digest, instrument class, membership start, comparison cutoff and last attempt. They do not store price bars. The separate public snapshot holds counts, publication stamps and check dates. A successful ticker can contribute once per date. The original sample and exchange audit snapshots stay independent.
- When initializing older coverage, register each revalidated directory in order and verify the fixed exclusion list against production. Recompute each date independently. Stage only rotation state and counts under the listing lock. Do not overwrite any existing state or combine a changed sample with an earlier rotation.
- Verify that reported-history shows additional pairs, full histories and the last check date only on the matching directory dates. Keep directional totals, annual records, combined breadth, scores and sample histories independent. Never sum directions or publish exchange-wide records from partial passes. The reported-history collector field separates job registration at startup, a verified manual backfill and the latest scheduled pass. Registration timestamps are the next triggers as of startup. A manual backfill never records a scheduled result.
- After a scheduled pass, compare the session and slot with the exchange calendar. Verification requires a saved current sample and directory audit in each market and matching private and public supplemental counts for NYSE and Nasdaq. Attempted counts include skipped symbols. They are cumulative for the session. Incomplete or failed checks require review. After two hours a running pass without a completion record is shown as unconfirmed. Check scheduler logs and the saved results before any manual recovery.
