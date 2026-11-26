import styles from "./DayShapeLayout.module.css";

type PathProps = {
  title: string;
  mean: number[];
  examples?: number[][];
  extent?: number;
};

export default function DayShapePath({ title, mean, examples = [], extent }: PathProps) {
  if (!mean.length) return <p className="text-sm text-stealth-300">Session path unavailable.</p>;
  const limit = extent ?? Math.max(0.25, ...mean.map(Math.abs)) * 1.05;
  const points = (values: number[]) => values.map((value, index) =>
    `${100 * index / Math.max(1, values.length - 1)},${50 - 50 * value / limit}`
  ).join(" ");

  return (
    <div className={styles.chart}>
      <span className={styles.chartUnit}>Session ranges</span>
      <div className={styles.chartBody}>
        <div aria-hidden="true" className={styles.yLabels}>
          <span>+{limit.toFixed(2)}</span><span>0</span><span>−{limit.toFixed(2)}</span>
        </div>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={title}>
          <desc>Session open to close. The dashed line marks zero. The vertical scale spans plus and minus {limit.toFixed(2)} session ranges.</desc>
          <path className={styles.gridLine} d="M0 0H100 M0 100H100 M50 0V100" />
          <path className={styles.zeroLine} d="M0 50H100" />
          {examples.map((path, index) => <polyline key={index} points={points(path)} className={styles.exampleLine} />)}
          <polyline points={points(mean)} className={styles.meanLine} />
        </svg>
        <div aria-hidden="true" className={styles.xLabels}><span>Open</span><span>Close</span></div>
      </div>
    </div>
  );
}
