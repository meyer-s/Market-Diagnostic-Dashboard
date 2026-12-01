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
