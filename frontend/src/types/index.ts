export interface InputFreshness {
  stale: boolean;
  basis: "release" | "estimated" | "days" | "sessions" | "unverified";
  detail: string;
  next_release?: string;
  due_at?: string;
}

export interface IndicatorStatus {
  freshness?: InputFreshness;
  code: string;
  name: string;
  weight?: number;
  raw_value: number | null;
  score: number | null;
  state: "GREEN" | "YELLOW" | "RED" | "UNKNOWN";
  timestamp: string | null;
}

export type CloseReview = "matched" | "differs" | "pending" | "unchecked";

export interface SystemStatus {
  close_review?: Record<string, Exclude<CloseReview, "matched">>;
  state: string;
  composite_score: number | null;
  red_count: number;
  yellow_count: number;
  green_count?: number;
  total_count?: number;
  confidence?: "HIGH" | "MEDIUM" | "LOW";
  coverage_ratio?: number;
  core_coverage_ratio?: number;
  missing_codes?: string[];
  stale_codes?: string[];
  freshness?: Record<string, InputFreshness>;
  contributions?: Record<string, number>;
  input_states?: Record<string, string>;
  partial_codes?: string[];
  observations?: Record<string, string>;
  weights_used?: Record<string, number>;
  expected_codes?: string[];
  included_codes?: string[];
  timestamp?: string;
}

export interface IndicatorHistoryPoint {
  close_review?: CloseReview;
  timestamp: string;
  raw_value: number;
  score: number;
  state: "GREEN" | "YELLOW" | "RED";
}

export type {
  AxisBias,
  TechBias,
  OptBias,
  AxisScore,
  HolisticSummary,
  SummaryInput,
} from "./holisticSummary";
