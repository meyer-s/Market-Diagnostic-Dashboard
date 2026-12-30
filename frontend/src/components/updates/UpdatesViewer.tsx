import React, { useEffect, useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import DetailsDisclosure from "../ui/DetailsDisclosure";
import { EmptyState, ErrorState, LoadingState } from "../../utils/componentUtils";
import type { UpdatePostDetail } from "../../types/updates";
import { UPDATE_STATUS_STYLES, formatUpdateDate } from "./updateStyles";
import { splitUpdateSummary } from "./updateSummaryUtils";
import { reviewEdition, reviewLabel } from "./reviewEditions";

interface UpdatesViewerProps {
  post: UpdatePostDetail | null;
  loading: boolean;
  error: string | null;
  onOpenChart: (index: number) => void;
  overlayLoading?: boolean;
  pendingTitle?: string | null;
  compact?: boolean;
}

// We normalize `(Source: https://...)` into a stable token that does NOT contain `http`
// so ReactMarkdown/remark-gfm won't auto-link it and break extraction.
const SOURCE_TOKEN_PATTERN = /\s*\[\[SOURCE:u=([^\]]+)\]\]\s*$/;
const SOURCE_PAREN_PATTERN = /\s*\(Source:\s*([^)]+)\)\s*$/;
const DECORATIVE_MARKDOWN_IMAGE_ALT = "decorative";
const isHttpUrl = (value: string) => /^https?:\/\//i.test(value.trim());
const isDecorativeMarkdownImage = (alt?: string) =>
  alt?.trim().toLowerCase() === DECORATIVE_MARKDOWN_IMAGE_ALT;

const HOST_LABEL_OVERRIDES: Record<string, string> = {
  "fred.stlouisfed.org": "FRED",
  "www.atlantafed.org": "Atlanta Fed",
  "www.ismworld.org": "ISM",
  "www.reuters.com": "Reuters",
  "insight.factset.com": "FactSet",
  "www.investing.com": "Investing.com",
  "www.conference-board.org": "Conference Board",
  "tradingeconomics.com": "TradingEconomics",
  "www.tradingeconomics.com": "TradingEconomics",
  "www.newyorkfed.org": "NY Fed",
  "www.federalreserve.gov": "Fed",
};

const RISK_REGIME_HEADER_LABELS = [
  "Risk Regime:",
  "Correction risk elevated?:",
  "Recession risk elevated?:",
  "Final Regime:",
  "Confidence:",
];
const INLINE_SPLIT_LABELS = ["Signal:", ...RISK_REGIME_HEADER_LABELS];

const labelFromUrl = (url: string) => {
  const raw = url.trim();
  try {
    const parsed = new URL(raw);
    const hostname = parsed.hostname.toLowerCase();
    const hostLabel = HOST_LABEL_OVERRIDES[hostname];
    if (hostLabel) {
      return hostLabel;
    }
    return hostname.replace(/^www\./, "");
  } catch {
    return raw;
  }
};

const normalizeMarkdownSources = (markdown: string) => {
  // 1) Replace only when it appears as a trailing citation (typically at end-of-bullet).
  // 2) If the model accidentally appended `Signal:` onto the tail of the last bullet, split it onto its own line.
  // 3) Move `Signal:` lines up into the section subheader (right after `Trend:`) for consistency.
  // 4) Prevent `Final Regime:` / `Confidence:` lines from being "lazy continuation" text inside the last bullet.
  //    (CommonMark allows unindented lines after a list item to still belong to that list item.)
  //    We lift those lines into the Risk Regime section subheader.
  // 5) Hide `Trend:` lines in the UI (they often duplicate the Signal line).

  const lines = markdown.split("\n").flatMap((rawLine) => {
    let line = rawLine;

    const match = line.match(SOURCE_PAREN_PATTERN);
    if (match) {
      const cleaned = line.replace(SOURCE_PAREN_PATTERN, "").trimEnd();
      const source = (match[1] || "").trim();
      // Encode so it doesn't contain `http` and doesn't get auto-linkified by markdown parsing.
      const encoded = encodeURIComponent(source);
      line = `${cleaned} [[SOURCE:u=${encoded}]]`;
    }

    for (const label of INLINE_SPLIT_LABELS) {
      const labelIndex = line.indexOf(label);
      if (labelIndex > 0 && !line.trimStart().startsWith(label)) {
        const before = line.slice(0, labelIndex).trimEnd();
        const after = line.slice(labelIndex).trimStart();
        return [before, after].filter(Boolean);
      }
    }

    return [line];
  });

  const normalized: string[] = [];
  let currentBlock: string[] = [];
  let currentHeading: string | null = null;

  const flushBlock = () => {
    if (currentBlock.length === 0) {
      return;
    }

    // Find and remove the first `Signal:` line in this block.
    const signalIndex = currentBlock.findIndex((line) => line.trimStart().startsWith("Signal:"));
    const signalLine = signalIndex >= 0 ? currentBlock.splice(signalIndex, 1)[0] : null;

    if (signalLine) {
      // With `Trend:` lines hidden, keep Signal at the top of the section body.
      currentBlock.unshift(signalLine);
    }

    // For the Risk Regime section, lift the regime header lines into a proper subheader block
    // (before the first bullet list) and separate them with blank lines so markdown renders
    // each one as its own paragraph instead of one run-on paragraph.
    if (currentHeading?.trim() === "## Risk Regime Assessment") {
      const headerLines = RISK_REGIME_HEADER_LABELS.flatMap((label) => {
        const lineIndex = currentBlock.findIndex((line) => line.trimStart().startsWith(label));
        if (lineIndex < 0) {
          return [];
        }
        return currentBlock.splice(lineIndex, 1);
      });

      if (headerLines.length > 0) {
        const firstBulletIndex = currentBlock.findIndex((line) => line.trimStart().startsWith("- "));
        const hasBullets = firstBulletIndex >= 0;
        const insertAt = hasBullets ? firstBulletIndex : currentBlock.length;
        const toInsert = headerLines.flatMap((line, index) =>
          index < headerLines.length - 1 ? [line, ""] : [line],
        );
        currentBlock.splice(insertAt, 0, ...toInsert, ...(hasBullets ? [""] : []));
      }
    }

    normalized.push(...currentBlock);
    currentBlock = [];
    currentHeading = null;
  };

  for (const line of lines) {
    if (line.startsWith("## ")) {
      flushBlock();
      normalized.push(line);
      currentHeading = line;
      continue;
    }
    if (line.trimStart().startsWith("Trend:")) {
      continue;
    }
    currentBlock.push(line);
  }
  flushBlock();

  return normalized.join("\n");
};

const stripSourceFromNode = (
  node: React.ReactNode,
): { node: React.ReactNode; source?: string } => {
  if (typeof node === "string") {
    const match = node.match(SOURCE_TOKEN_PATTERN);
    if (!match) {
      return { node };
    }
    const cleaned = node.replace(SOURCE_TOKEN_PATTERN, "").trimEnd();
    const encoded = match[1]?.trim() || "";
    let decoded = encoded;
    try {
      decoded = decodeURIComponent(encoded);
    } catch {
      // If decode fails, fall back to raw.
      decoded = encoded;
    }
    return { node: cleaned, source: decoded };
  }

  if (Array.isArray(node)) {
    const items = [...node];
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const result = stripSourceFromNode(items[i]);
      if (result.source) {
        items[i] = result.node;
        return { node: items, source: result.source };
      }
    }
    return { node: items };
  }

  if (React.isValidElement(node)) {
    const result = stripSourceFromNode(node.props.children);
    if (result.source) {
      return {
        node: React.cloneElement(node, { ...node.props }, result.node),
        source: result.source,
      };
    }
    return { node };
  }

  return { node };
};

const renderSourceTag = (source?: string) => {
  const url = (source || "").trim();
  if (!url) {
    return <span className="md-source-tag">missing</span>;
  }
  if (isHttpUrl(url)) {
    const label = labelFromUrl(url);
    return (
      <span className="md-source-tag">
        <a className="md-source-link" href={url} target="_blank" rel="noreferrer noopener" title={url}>
          {label}
        </a>
      </span>
    );
  }
  return <span className="md-source-tag">{url}</span>;
};

function ScrollableMarkdownTable({
  label,
  children,
  ...props
}: React.TableHTMLAttributes<HTMLTableElement> & { label: string }) {
  const regionRef = React.useRef<HTMLDivElement | null>(null);
  const [isScrollable, setIsScrollable] = useState(false);

  useEffect(() => {
    const updateScrollableState = () => {
      const region = regionRef.current;
      setIsScrollable(Boolean(region && region.scrollWidth > region.clientWidth + 1));
    };
    const frame = window.requestAnimationFrame(updateScrollableState);
    window.addEventListener("resize", updateScrollableState);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", updateScrollableState);
    };
  }, [children]);

  return (
    <div
      ref={regionRef}
      className="mt-4 max-w-full overflow-x-auto rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-pulse-400"
      role="region"
      aria-label={label}
      tabIndex={isScrollable ? 0 : undefined}
    >
      <table {...props}>{children}</table>
    </div>
  );
}

export default function UpdatesViewer({
  post,
  loading,
  error,
  onOpenChart,
  overlayLoading = false,
  pendingTitle = null,
  compact = false,
}: UpdatesViewerProps) {
  const Heading = compact ? "h3" : "h1";
  const Subheading = compact ? "h4" : "h2";
  const shellClass = compact ? "surface-card p-4" : "min-h-[68vh] rounded-2xl border border-stealth-700 bg-stealth-800/90 p-5";
  const [fadeIn, setFadeIn] = useState(true);
  const postKey = post?.id ?? "empty";
  const edition = post ? reviewEdition(post) : null;
  const isReview = Boolean(edition);

  useEffect(() => {
    // Trigger a short fade-in whenever the displayed post changes.
    setFadeIn(false);
    const raf = window.requestAnimationFrame(() => setFadeIn(true));
    return () => window.cancelAnimationFrame(raf);
  }, [postKey]);

  const normalizedMarkdown = useMemo(
    () => isReview ? post?.content_markdown ?? "" : normalizeMarkdownSources(post?.content_markdown ?? ""),
    [isReview, post?.content_markdown],
  );

  const summaryParts = useMemo(() => splitUpdateSummary(post?.summary), [post?.summary]);

  const headerLabel = useMemo(() => {
    if (!overlayLoading) {
      return null;
    }
    if (pendingTitle) {
      return `Loading: ${pendingTitle}`;
    }
    return "Loading selected post...";
  }, [overlayLoading, pendingTitle]);

  if (loading) {
    return (
      <section className={shellClass}>
        <Heading className={`${compact ? "text-base" : "text-2xl"} font-semibold text-stealth-100`}>Loading recap</Heading>
        <LoadingState message="Loading the selected recap…" />
      </section>
    );
  }

  if (error) {
    return (
      <section className={compact ? shellClass : "min-h-[50vh] rounded-2xl border border-stealth-700 bg-stealth-800/90 p-5"}>
        <Heading className={`mb-4 ${compact ? "text-base" : "text-2xl"} font-semibold text-stealth-100`}>Recap unavailable</Heading>
        <ErrorState message={error} />
      </section>
    );
  }

  if (!post) {
    return (
      <section className={shellClass}>
        <Heading className={`${compact ? "text-base" : "text-2xl"} font-semibold text-stealth-100`}>Recap</Heading>
        <EmptyState message="No update selected yet." />
      </section>
    );
  }

  return (
    <article className={compact ? "surface-card relative overflow-hidden" : "relative rounded-2xl border border-stealth-700 bg-stealth-800/90 shadow-[0_16px_40px_-28px_rgba(0,0,0,0.8)] min-h-[68vh] overflow-hidden"}>
      <div
        key={postKey}
        className={[
          "transition-opacity duration-200 motion-reduce:transition-none",
          fadeIn ? "opacity-100" : "opacity-0",
          overlayLoading ? "pointer-events-none opacity-90" : "",
        ].join(" ")}
      >
        <header className={compact ? "border-b border-stealth-700 p-4" : "border-b border-stealth-700 px-5 py-5 md:px-6"}>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <span
              className={`rounded-full px-2.5 py-1 text-xs font-semibold ${edition ? "border border-pulse-500/40 text-pulse-300" : post.model_date && !post.model_state ? "text-stealth-300" : UPDATE_STATUS_STYLES[post.model_state ?? post.status].pill}`}
            >
              {edition ? reviewLabel[edition.cadence] : post.model_date ? `Model ${post.model_state ?? "unavailable"}` : post.status}
            </span>
            {post.model_date && (
              <span className="text-xs text-stealth-300" title="Model state reconstructed from dated observations using current weights. The original recap is preserved.">
                {post.model_date} · {post.editorial_source} {post.editorial_state}
              </span>
            )}
            <span className="text-xs text-stealth-400">{edition?.label ?? formatUpdateDate(post.created_at)}</span>
            {post.model_date && <span className="basis-full text-xs text-stealth-400">
              Model readings use dated observations and current weights. The editorial label is preserved as published.
            </span>}
            {post.pinned && <span className="ml-auto text-xs font-semibold text-stealth-300">PINNED</span>}
          </div>
          <Heading className={`${compact ? "text-base" : "text-2xl"} font-semibold text-stealth-100`}>{post.title}</Heading>
          {!edition && summaryParts.lead && (
            <div className={compact ? "mt-3" : "mt-4 rounded-2xl border border-pulse-500/20 bg-gradient-to-r from-pulse-500/10 via-stealth-850/90 to-stealth-850/90 px-4 py-3"}>
              <div className="text-xs font-semibold uppercase tracking-[0.18em] text-pulse-300/85">
                AI Summary
              </div>
              <p className={compact ? "mt-2 text-sm leading-6 text-stealth-100" : "mt-2 text-[15px] font-medium leading-7 text-stealth-100"}>{summaryParts.lead}</p>
              {summaryParts.remainder && (compact ? (
                <DetailsDisclosure label="More summary" className="mt-2">
                  <p>{summaryParts.remainder}</p>
                </DetailsDisclosure>
              ) : (
                <p className="mt-2 text-sm leading-7 text-stealth-300">{summaryParts.remainder}</p>
              ))}
            </div>
          )}
          {!edition && !compact && post.tags.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {post.tags.map((tag) => (
                <span
                  key={tag}
                  className="rounded-full border border-stealth-700 bg-stealth-850 px-2.5 py-1 text-xs text-stealth-300"
                >
                  {tag}
                </span>
              ))}
            </div>
          )}
        </header>

        {((!compact && !edition) || post.chart_urls.length > 0) && <section
          className="border-b border-stealth-700 px-5 py-5 md:px-6"
          data-evidence-panel="recap-gallery"
          data-evidence-state={post.chart_urls.length > 0 ? "complete" : "empty"}
          aria-label={`Recap chart gallery: ${post.chart_urls.length > 0 ? "complete" : "no data"}`}
        >
          <Subheading className="mb-3 text-sm font-semibold text-stealth-200">Charts</Subheading>
          {post.chart_urls.length > 0 ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {post.chart_urls.map((url, index) => (
                <button
                  key={`${post.id}-chart-${index}`}
                  type="button"
                  onClick={() => onOpenChart(index)}
                  className="group min-h-11 overflow-hidden rounded-xl border border-stealth-700 bg-stealth-850 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-pulse-400"
                >
                  <img
                    src={url}
                    alt={`Chart ${index + 1} supporting ${post.title}`}
                    loading="lazy"
                    className="h-36 w-full object-cover transition duration-300 group-hover:scale-[1.01]"
                  />
                  <div className="px-3 py-2 text-xs text-stealth-400">Open chart {index + 1}</div>
                </button>
              ))}
            </div>
          ) : (
            <p
              className="rounded-xl border border-stealth-700 bg-stealth-850 px-4 py-3 text-sm text-stealth-300"
              role="status"
            >
              This recap does not include chart snapshots. The written analysis is shown below.
            </p>
          )}
        </section>}

        <section className={compact ? "p-4" : "px-5 py-5 md:px-6"}>
          <div className="text-sm leading-7 text-stealth-200 [&_h2]:mt-7 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-stealth-100 [&_h3]:mt-6 [&_h3]:text-lg [&_h3]:font-semibold [&_h3]:text-stealth-100 [&_hr]:my-6 [&_hr]:border-stealth-700 [&_p]:mt-3 [&_ul]:mt-3 [&_ul]:list-disc [&_ul]:space-y-1 [&_ul]:pl-5 [&_ol]:mt-3 [&_ol]:list-decimal [&_ol]:space-y-1 [&_ol]:pl-5 [&_li]:text-stealth-200 [&_table]:w-full [&_table]:min-w-[640px] [&_table]:border-collapse [&_th]:border [&_th]:border-stealth-700 [&_th]:bg-stealth-850 [&_th]:px-3 [&_th]:py-2 [&_th]:text-left [&_td]:border [&_td]:border-stealth-700 [&_td]:px-3 [&_td]:py-2 [&_a]:text-pulse-400 [&_a]:underline-offset-2 hover:[&_a]:text-blue-300 [&_img]:mt-4 [&_img]:max-w-full [&_img]:rounded-xl [&_img]:border [&_img]:border-stealth-700">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              components={{
                a: ({ node: _node, children, ...props }) => (
                  <a {...props} className="underline underline-offset-2" target={props.href?.startsWith("#") ? undefined : "_blank"} rel="noreferrer noopener">
                    {children}
                  </a>
                ),
                h1: ({ node: _node, children, ...props }) => compact ? <h4 {...props}>{children}</h4> : <h2 {...props}>{children}</h2>,
                h2: ({ node: _node, children, ...props }) => compact ? <h4 {...props}>{children}</h4> : <h2 {...props}>{children}</h2>,
                h3: ({ node: _node, children, ...props }) => compact ? <h5 {...props}>{children}</h5> : <h3 {...props}>{children}</h3>,
                img: ({ node: _node, alt, title, ...props }) => {
                  const decorative = isDecorativeMarkdownImage(alt);
                  return (
                    <img
                      {...props}
                      loading="lazy"
                      alt={decorative ? "" : alt?.trim() || `Supporting figure for ${post.title}`}
                      title={decorative ? undefined : title}
                    />
                  );
                },
                table: ({ node: _node, children, ...props }) => (
                  <ScrollableMarkdownTable
                    {...props}
                    label={`Data table in ${post.title}`}
                  >
                    {children}
                  </ScrollableMarkdownTable>
                ),
                li: ({ node: _node, children, ...props }) => {
                  const { node: cleaned, source } = stripSourceFromNode(children);
                  return (
                    <li {...props}>
                      {cleaned}
                      {renderSourceTag(source)}
                    </li>
                  );
                },
              }}
            >
              {normalizedMarkdown}
            </ReactMarkdown>
          </div>
        </section>
      </div>

      {overlayLoading && (
        <div
          className="absolute inset-0 flex items-start justify-center bg-stealth-950/45 backdrop-blur-[1px]"
          role="status"
          aria-live="polite"
        >
          <div className="mt-6 w-[min(560px,92%)] rounded-2xl border border-stealth-700 bg-stealth-900/80 p-4 shadow-[0_16px_40px_-28px_rgba(0,0,0,0.8)]">
            <div className="h-1 w-full overflow-hidden rounded-full bg-stealth-800">
              <div className="h-full w-1/2 animate-[updatesIndeterminate_900ms_ease-in-out_infinite] motion-reduce:animate-none rounded-full bg-stealth-500/70" />
            </div>
            <div className="mt-3 text-xs font-semibold text-stealth-200">{headerLabel}</div>
            <div className="mt-3 space-y-2">
              <div className="h-3 w-3/4 animate-pulse rounded bg-stealth-800" />
              <div className="h-3 w-full animate-pulse rounded bg-stealth-800" />
              <div className="h-3 w-5/6 animate-pulse rounded bg-stealth-800" />
            </div>
          </div>
        </div>
      )}
    </article>
  );
}
