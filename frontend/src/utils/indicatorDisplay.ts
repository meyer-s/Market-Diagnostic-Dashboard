import { formatDateTime, parseTimestamp } from "./styleUtils";

export function observationLabel(code: string | undefined, value: string): string {
  if (code === "UNRATE" || code === "CONSUMER_HEALTH" || code === "SENTIMENT_COMPOSITE") return "Observation month " + value.slice(0, 7);
  if (/^\d{4}-\d\d-\d\d(?:T00:00:00(?:\.0+)?Z?)?$/.test(value)) return "Observation " + value.slice(0, 10);
  return formatDateTime(value) + " ET";
}

export const basisPoints = (percentagePoints: number) => (percentagePoints * 100).toFixed(0);
export const billions = (amountInBillions: number) => amountInBillions.toFixed(3);

export function observationHistory<T extends { timestamp: string }>(history: T[], start: number) {
  return history.flatMap(item => {
    const time = parseTimestamp(item.timestamp);
    if (!Number.isFinite(time.getTime()) || time.getTime() < start) return [];
    return [{ ...item, timestamp: time.toISOString(), timestampNum: time.getTime() }];
  });
}
