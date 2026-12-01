import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { loadReviewEditions, reviewCadences, reviewLabel, type ReviewEdition } from "./reviewEditions";

function editionLink(edition: ReviewEdition) {
  return `/tools/recap/${encodeURIComponent(edition.post.slug)}`;
}

export default function PeriodicReviews({ compact = false }: { compact?: boolean }) {
  const [editions, setEditions] = useState<ReviewEdition[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    loadReviewEditions(controller.signal)
      .then((items) => { if (!controller.signal.aborted) setEditions(items); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [attempt]);
  if (failed) return (
    <p className="mb-4 text-sm text-stealth-300" role="status">
      Periodic reviews are temporarily unavailable.{" "}
      <button className="font-semibold underline" onClick={() => setAttempt(attempt + 1)}>Retry reviews</button>
    </p>
  );

  const Heading = compact ? "h3" : "h2";
  const CardHeading = compact ? "h4" : "h3";
  return (
    <section id="periodic-reviews" aria-label="Periodic reviews" className="mb-5 min-w-0 scroll-mt-24">
      <Heading className="mb-3 text-lg font-semibold text-stealth-100">Periodic reviews</Heading>
      {!editions?.length && <p className="surface-card p-4 text-sm text-stealth-300" role="status">
        {editions ? "No monthly, quarterly or annual reviews have been published yet." : "Loading review editions…"}
      </p>}
      <div className="grid gap-3 md:grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))]">
        {reviewCadences.map((cadence) => {
          const [latest, ...earlier] = (editions ?? []).filter((entry) => entry.cadence === cadence);
          if (!latest) return null;
          const genericTitle = /^Market Diagnostic (monthly|quarterly|annual) review\s*[·–-]/i.test(latest.post.title);
          return (
            <div key={cadence} className="surface-card flex min-w-0 flex-col border-t-2 border-t-pulse-400 p-4">
              <Link to={editionLink(latest)} className="group block flex-1 rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-pulse-400">
                <p className="text-xs font-semibold uppercase tracking-wider text-pulse-300">{reviewLabel[cadence]}</p>
                <CardHeading className="mt-2 text-xl font-semibold text-stealth-100 group-hover:underline">{latest.label}</CardHeading>
                {!genericTitle && <p className="mt-2 text-sm font-semibold text-stealth-100">{latest.post.title}</p>}
                {latest.post.summary && <p className="mt-2 line-clamp-3 text-sm leading-6 text-stealth-300">{latest.post.summary}</p>}
              </Link>
              {earlier.length > 0 && (
                <details open={earlier.length <= 3} className="mt-3 border-t border-stealth-700 pt-2">
                  <summary className="cursor-pointer py-2 text-sm font-semibold text-stealth-200">
                    Earlier {cadence} reviews ({earlier.length})
                  </summary>
                  <ul className="space-y-1">
                    {earlier.map((edition) => (
                      <li key={edition.post.slug}>
                        <Link className="block py-2 text-sm text-pulse-300 hover:underline" to={editionLink(edition)}>
                          <strong>{edition.label}</strong> · {edition.post.title}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
