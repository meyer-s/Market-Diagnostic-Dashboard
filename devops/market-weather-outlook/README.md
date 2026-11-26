# SPY range outlook

The job publishes one immutable forecast per regular SPY session before that session opens. It uses the Market Weather study’s frozen three-feature quantile regressions and 252-session calibration. Predictions describe (high − low) / prior close. The context ratios use the origin session. Yahoo daily prices, volume and index closes are aligned to the XNYS calendar. The full model and calibration were replayed against the historical study before release.

The oneshot systemd service uses a separate Python environment with requirements.txt. Install the supplied service and timer, enable the timer, and run the service once. The service and timer specify the production paths. The regular and shortened session schedules come from exchange-calendars. Attempts run after the close and retry before the next open. A target that has already opened cannot receive a new forecast. Missing model inputs defer issuance. A late close can still settle a saved forecast.

Preserve /var/lib/market-weather-outlook/ledger.sqlite3 across releases. It records issue timestamps, model version, raw and calibrated quantiles, context, the 60 observed reference ranges and a separate first-completed outcome. Back up using SQLite's online backup facility. The job atomically publishes only public/spy-outlook.json. Include the provided exact-location Nginx snippet in the HTTPS site. The React card loads that document independently of ticker selection.

The public record shows the latest 20 issues and lifetime forward scores for the active model version. CRPS is computed against the recorded forecast and the saved empirical 60-session distribution. Both scores have the same units as the realized range. Historical calibration observations are excluded from the forward record.

Check the mounted state and timer with `systemctl status spy-range-outlook.timer`, and inspect each attempt with `journalctl -u spy-range-outlook.service`. Run `python -m unittest test_outlook` in this directory using the service environment to verify session cutoffs, replay safety and calibration alignment.
