# Deferred issue · Restore the IBKR paper market data connection

**Status** Deferred by request on December 30, 2026. No work is scheduled. This is a separate future project and does not block other data quality changes.

## Symptom

The last GLD check fell back to a chain without verifiable bid/ask observation times. The paper gateway process was running but its API was unavailable. A cause has not been established. The site correctly withheld pricing. The historical quote path has been tested with simulated responses only.

## Scope when resumed

- Confirm the paper session state and the read-only API connection. Confirm access to historical bid/ask data independently of connectivity.
- Verify the original provider timestamps against the GLD underlying session. Include a short trading day. Keep download times and trade times separate from quote timestamps.
- Recheck the failure path with a disconnected session, missing permissions, incomplete pairs and stale data. Pricing must remain unavailable in each case.

## Acceptance criteria

A read-only paper session returns matched call and put quotes with actual bid/ask timestamps. The analysis and the short status check agree on the session, oldest contributing quote, coverage and availability. Capture a sanitized result with the test date and deployment revision.

This issue excludes live accounts, orders and account changes. See the [release checklist](../market-feed-integration.md) for the existing pricing rules.
