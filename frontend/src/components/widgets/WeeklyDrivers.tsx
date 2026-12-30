import { inputLabel, weeklyDrivers, type Overview } from "../../utils/systemHistory";

function signed(value: number, precision = 1) {
  return `${value > 0 ? "+" : ""}${value.toFixed(precision)}`;
}

export default function WeeklyDrivers({ report }: { report: Overview }) {
  const { current } = report;
  const { change, movers, flips, watch, comparable, priorReview } = weeklyDrivers(report);
  const reviewNotes = (review: typeof current.close_review, prefix: string) => {
    const entries = Object.entries(review ?? {});
    return (["differs", "pending", "unchecked"] as const).flatMap(status => {
      const inputs = entries.filter(([, value]) => value === status).map(([code]) => inputLabel(code));
      const label = { differs: "differs from close replay", pending: "close check pending", unchecked: "close unchecked" }[status];
      return inputs.length ? [prefix + inputs.join(", ") + " (" + label + ")"] : [];
    });
  };
  const concerns = [
    ...(current.missing_codes ?? []).map(code => `${inputLabel(code)} missing`),
    ...(current.stale_codes ?? []).map(code => `${inputLabel(code)} overdue or unverified`),
    ...reviewNotes(current.close_review, ""),
    ...reviewNotes(priorReview, "Week ago · "),
    ...(current.partial_codes ?? []).map(code => `${inputLabel(code)} partial`),
  ];
  return (
    <section className="surface-card-strong grid gap-4 p-4 sm:p-5 lg:grid-cols-[1fr_1.4fr_1fr]" aria-label="Weekly changes">
      <div>
        <div className="page-kicker">7-day change · {change?.dates ?? "Unavailable"}</div>
        <h2 className="mt-2 text-xl font-semibold text-white">
          {current.state} {current.composite_score?.toFixed(1) ?? "—"}
          {change && <span className={change.points > 0 ? "text-green-400" : change.points < 0 ? "text-red-400" : "text-stealth-300"}> · {signed(change.points)} pts</span>}
        </h2>
        <p className="mt-1 text-xs text-stealth-300">Data confidence {current.confidence ?? "unavailable"}</p>
      </div>
      <div className="text-sm leading-6 text-stealth-200">
        <div className="page-kicker mb-1">Largest changes in points</div>
        {!comparable ? "No matching weekly breakdown." : movers.length ? (
          <div className="flex flex-wrap gap-x-3">{movers.map(({ code, points }) => (
            <span key={code}>{inputLabel(code)} <strong className={points > 0 ? "text-green-400" : "text-red-400"}>{signed(points, 2)}</strong></span>
          ))}</div>
        ) : !flips.length && !change?.points ? "Nothing changed in the matched inputs." : "No contribution changes in matched inputs."}
        {comparable && <p className="mt-1 text-xs text-stealth-300">{flips.length ? flips.map(f =>
          `${inputLabel(f.code)} turned ${f.state}${f.unconfirmed ? " (unconfirmed)" : ""}`).join(" · ") : "No state changes in matched inputs."}</p>}
      </div>
      <div>
        <div className="page-kicker mb-1">Look closer</div>
        <p className="text-sm leading-6 text-stealth-200">{watch.map(code => {
          const w = current.weights_used?.[code];
          return inputLabel(code) + (w == null ? "" : ` ${(100 * w).toFixed(1)}%`);
        }).join(" · ") || "No flagged inputs."}</p>
        {concerns.length > 0 && <p className="mt-1 text-xs leading-5 text-amber-300">{concerns.join(" · ")}</p>}
      </div>
    </section>
  );
}
