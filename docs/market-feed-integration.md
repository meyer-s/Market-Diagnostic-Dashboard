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
