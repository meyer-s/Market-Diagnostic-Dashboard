import DataScroller from '../../components/ui/DataScroller';
import DetailsDisclosure from '../../components/ui/DetailsDisclosure';
import E, {type Portfolio,type Settings,type Simulation} from './engine.cjs';
import {MODEL_VERSION} from './scenario';

const pct = (value:number) => (value*100).toFixed(3)+'%';
const money = (value:number) => value.toLocaleString('en-US',{style:'currency',currency:'USD'});
export default function ScenarioAudit({state,focus}:{state:Settings;focus:Portfolio & {sim:Simulation}}) {
  const regime = E.REGIMES[state.regimeKey];
  const keys = Object.keys(focus.weights);
  const assets = E.assets(state);
  const inputs = state.useLive ? state.liveInputs : null;
  return <section className="surface-card px-4">
    <DetailsDisclosure label="Scenario audit" preview={focus.label+' · model v'+MODEL_VERSION} className="border-t-0">
      <p>{regime.name} · {state.severity}% severity · {state.shockStart}–{state.shockTrough}. At full severity the broad-equity shock is {pct(regime.equity)}, dividend equity {pct(regime.dividend)}, Treasury yields {regime.rates} bp and credit spreads {regime.spreads} bp.</p>
      {state.regimeKey==='dotcom2000'&&<div className="space-y-2">
        <p>From March 24, 2000 to October 9, 2002 the S&amp;P 500 price index fell 49.1%. The model uses this price decline as its cumulative stock-return proxy for both stock benchmarks. NOBL launched in 2013. <a className="underline" href="https://www.sifma.org/wp-content/uploads/2017/05/sia-report-volume-iii-no-112.pdf">Securities Industry Association</a> · <a className="underline" href="https://www.proshares.com/our-etfs/strategic/nobl">NOBL fund history</a></p>
        <p>Over those dates the 10-year Treasury yield moved from 6.20% to 3.61%, and the Baa corporate spread over Treasuries widened from 2.13% to 3.90%. The model applies those changes over your selected stress window. <a className="underline" href="https://fred.stlouisfed.org/series/DGS10">Treasury series</a> · <a className="underline" href="https://fred.stlouisfed.org/series/BAA10Y">Baa spread series</a></p>
      </div>}
      <h3 className="form-field-label">Income and inflation inputs</h3>
      {Object.entries(assets).map(([ticker,asset])=>{
        const row=inputs?.asset_yields[ticker];
        return <p key={ticker}><strong>{ticker}</strong> · {pct(asset.yield)} · {row ? <>{row.as_of} · <a className="underline" href={'https://finance.yahoo.com/quote/'+ticker+'/history/'}>{row.source_id}</a></> : 'model fallback'}</p>;
      })}
      {(['inflation_near','inflation_long'] as const).map(key=>{
        const row=inputs?.[key];
        return <p key={key}>{key==='inflation_near'?'Near-term':'Long-term'} inflation observation · {row ? <>{pct(row.value)} · {row.as_of} · <a className="underline" href={row.source_id==='BLS_CPI'?'https://www.bls.gov/cpi/':'https://fred.stlouisfed.org/series/'+encodeURIComponent(row.source_id??'')}>{row.source_id}</a></> : 'No active observation'}</p>;
      })}
      <h3 className="form-field-label">Annual calculation for the focused portfolio</h3>
      <p>Returns below are before personal taxes. Contributions and annual taxes are nominal dollars. The real balance uses the annual inflation path shown here.</p>
      <DataScroller label="Scenario audit by year"><table className="w-full whitespace-nowrap text-right text-xs [&_td]:p-2 [&_th]:p-2"><thead><tr>
        {['Year',...keys.map(key=>key+' return'),'Inflation','Contributions','Entry purchases','Ending cash','Tax paid','Nominal ending','Real ending'].map(label=><th key={label}>{label}</th>)}
      </tr></thead><tbody>{focus.sim.points.map((p,i)=><tr key={p.year}>
        <th>{p.year}</th>{keys.map(key=><td key={key}>{i?pct(E.annualReturn(key,i,state)):'—'}</td>)}<td>{i?pct(E.inflationForYear(i,state)):'—'}</td>
        <td>{money(i?p.contributions-focus.sim.points[i-1].contributions:0)}</td><td>{money(p.entryPurchases-(i?focus.sim.points[i-1].entryPurchases:0))}</td><td>{money(p.cash)}</td><td>{money(p.annualTax)}</td><td>{money(p.nominal)}</td><td>{money(p.real)}</td>
      </tr>)}</tbody></table></DataScroller>
    </DetailsDisclosure>
  </section>;
}
