import E, { type Settings } from './engine.cjs';

// Bump the model version for incompatible changes to simulation math or fallback assumptions.
export const MODEL_VERSION = 2;
export const SCENARIO_PREFIX = '#scenario=';
export type Scenario = {
  version: number;
  captured: string;
  retrieved: string | null;
  settings: Settings;
  hidden: string[];
  resultCheck: string;
};

// A reproducibility check over every portfolio's annual outcomes, rounded to cents.
// This is a comparison of calculations, not a signature of authorship.
function resultCheck(settings: Settings, version=MODEL_VERSION) {
  const rows = E.portfolios(settings).map(portfolio => {
    const sim = E.simulate(portfolio, settings);
    return [portfolio.id, sim.maxDrawdown.toFixed(8), sim.rebalanceYears,
      sim.points.map(p => {
        const values = [p.nominal,p.real,p.taxes,p.basis,p.liquidationTax];
        if (version >= 2) values.push(p.cash,p.entryPurchases);
        return values.map(n => n.toFixed(2));
      })];
  });
  let hash = 2166136261;
  for (const char of JSON.stringify(rows)) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function serializedSettings(settings: Settings, version: number) {
  if (version !== 1) return settings;
  const {entryMode,entryAnchor,entryDelay,entryMonths,cashYield,...legacy} = settings;
  return legacy;
}

export function scenarioPayload(settings: Settings, hidden: string[], retrieved: string | null, original: Scenario | null = null) {
  const unchanged = original && JSON.stringify(original.settings) === JSON.stringify(settings) &&
    JSON.stringify(original.hidden) === JSON.stringify(hidden);
  const snapshot: Scenario = unchanged ? original : {
    version: MODEL_VERSION, captured: new Date().toISOString(), retrieved,
    settings: E.sanitize(settings), hidden, resultCheck: resultCheck(settings),
  };
  const bytes = new TextEncoder().encode(JSON.stringify({...snapshot,settings:serializedSettings(snapshot.settings,snapshot.version)}));
  return btoa(String.fromCharCode(...bytes)).split('+').join('-').split('/').join('_').replace(/=+$/,'');
}

export function readScenario(hash: string): Scenario | null {
  if (!hash.startsWith(SCENARIO_PREFIX)) return null;
  const encoded = hash.slice(SCENARIO_PREFIX.length);
  if (encoded.length > 12000 || !/^[A-Za-z0-9_-]+$/.test(encoded)) throw new Error('Incomplete scenario link.');
  const text = atob(encoded.replace(/-/g,'+').replace(/_/g,'/'));
  const raw = JSON.parse(new TextDecoder().decode(Uint8Array.from(text, c => c.charCodeAt(0))));
  if (raw?.version !== 1 && raw?.version !== MODEL_VERSION) throw new Error('This scenario uses a different model version.');
  const timestamp = (v: unknown) => typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v));
  if (!timestamp(raw.captured) || !(raw.retrieved === null || timestamp(raw.retrieved)) || !raw.settings) {
    throw new Error('The scenario snapshot is incomplete.');
  }
  const settings = E.sanitize(raw.settings);
  if (JSON.stringify(serializedSettings(settings,raw.version)) !== JSON.stringify(raw.settings)) throw new Error('The saved inputs could not be restored exactly.');
  const ids = E.portfolios(settings).map(p => p.id);
  if (!Array.isArray(raw.hidden) || raw.hidden.some((id: string) => !ids.includes(id)) ||
      new Set(raw.hidden).size !== raw.hidden.length || raw.hidden.length >= ids.length) {
    throw new Error('The chart selection is invalid.');
  }
  if (raw.resultCheck !== resultCheck(settings,raw.version)) throw new Error('The recalculated results differ from the saved scenario.');
  return {...raw, settings};
}
