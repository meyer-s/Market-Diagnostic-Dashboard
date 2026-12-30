import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import Dialog from "../components/ui/Dialog";
import ScenarioAudit from "../features/portfolioStress/ScenarioAudit";
import TickerField, {type TickerQuote} from "../features/portfolioStress/TickerField";
import {readScenario, scenarioPayload, SCENARIO_PREFIX, type Scenario} from "../features/portfolioStress/scenario";
import { CartesianGrid, Line, LineChart, ReferenceArea, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import PageHeader from "../components/ui/PageHeader";
import FormField from "../components/ui/FormField";
import SegmentedControl from "../components/ui/SegmentedControl";
import DataScroller from "../components/ui/DataScroller";
import DetailsDisclosure from "../components/ui/DetailsDisclosure";
import EvidenceStateNotice from "../components/ui/EvidenceStateNotice";
import AccessibleChartFrame from "../components/ui/AccessibleChartFrame";
import {apiFetch} from "../utils/apiUtils";
import { useApi } from "../hooks/useApi";
import { commonGridProps, commonXAxisProps, commonYAxisProps, commonTooltipStyle } from "../utils/chartUtils";
import { formatDate, formatDateTime } from "../utils/styleUtils";
import { getFamilyColor, type MetricFamily } from "../theme/metricColors";
import E, { type Settings, type LiveInputs } from "../features/portfolioStress/engine.cjs";

type Observation={id:string;label:string;value:number|null;unit:string;as_of:string|null;status:string;provider:string;url:string;fallback_used?:boolean};
type Payload={status:string;retrieved_at:string|null;observations:Observation[];inputs:LiveInputs};
const currency=(v:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:0}).format(v);
const percent=(v:number)=>`${(v*100).toFixed(1)}%`;
const families:MetricFamily[]=['equity','volatility','rates','system'];
const storageKey='portfolio-stress-lab-v1';
const cell='border-b border-stealth-700 px-3 py-3 text-right tabular-nums';
function initial(){try{return E.sanitize({growth:'live',...JSON.parse(localStorage.getItem(storageKey)||'{}'),liveInputs:null});}catch{return E.sanitize({...E.DEFAULTS,growth:'live'});}}

export default function PortfolioStressLab(){
  const {hash} = useLocation();
  const {shareId} = useParams();
  return shareId ? <ShortScenario key={shareId} id={shareId}/> : <ScenarioView hash={hash}/>;
}

const workspacePath = '/research/portfolio-stress-lab';

function ShortScenario({id}:{id:string}) {
  const valid = /^[a-zA-Z0-9_-]{16}$/.test(id);
  const {data,error,refetch} = useApi<{payload:string}>(valid ? '/portfolio-stress/shares/'+id : '');
  if (!valid || error) return <div className="page-shell space-y-3"><PageHeader title="Scenario could not be opened" description={error || 'Invalid scenario link.'}/>
    {valid&&<button className="field-button field-button-secondary" onClick={refetch}>Retry</button>} <a className="underline" href={workspacePath}>Open live workspace</a></div>;
  if (!data) return <div className="page-shell" role="status">Loading shared scenario…</div>;
  return <ScenarioView hash={SCENARIO_PREFIX+data.payload}/>;
}

function ScenarioView({hash}:{hash:string}) {
  const opened = useMemo(() => {
    try { return {snapshot:readScenario(hash), error:''}; }
    catch (err) { return {snapshot:null, error:err instanceof Error ? err.message : 'Invalid scenario link.'}; }
  }, [hash]);
  if (opened.error) return <div className="page-shell"><PageHeader title="Scenario could not be opened" description={opened.error}/><a className="field-button field-button-secondary" href={workspacePath}>Open live workspace</a></div>;
  return <Lab key={hash} snapshot={opened.snapshot}/>;
}

function Lab({snapshot}:{snapshot:Scenario|null}){
  const [settings,setSettings]=useState<Settings>(()=>snapshot?.settings??initial());
  const [notice,setNotice]=useState('');
  const [shareUrl,setShareUrl]=useState('');
  const [draft,setDraft]=useState('');
  const [saving,setSaving]=useState(false);
  const closeShare=useCallback(()=>{if(!saving){setDraft('');setShareUrl('');setNotice('');}},[saving]);
  const [hidden,setHidden]=useState<string[]>(()=>snapshot?.hidden??[]);
  const {data,loading,error,refetch}=useApi<Payload>(snapshot?'':'/portfolio-stress/assumptions',{timeoutMs:90000});
  const endpoint=(ticker:string)=>snapshot||E.ASSETS[ticker]?'':'/portfolio-stress/ticker/'+encodeURIComponent(ticker);
  const stockQuote=useApi<TickerQuote>(endpoint(settings.stock),{retainPreviousData:false});
  const bondQuote=useApi<TickerQuote>(endpoint(settings.bond),{retainPreviousData:false});
  const refresh=useCallback(()=>{refetch();stockQuote.refetch();bondQuote.refetch();},[refetch,stockQuote.refetch,bondQuote.refetch]);
  useEffect(()=>{if(snapshot)return;const timer=window.setInterval(()=>{if(document.visibilityState==='visible')refresh();},15*60*1000);return()=>clearInterval(timer);},[refresh,snapshot]);
  useEffect(()=>{if(!data||!['refreshing','stale'].includes(data.status))return;const timer=setTimeout(refetch,5000);return()=>clearTimeout(timer);},[data,refetch]);
  useEffect(()=>{if(snapshot)return;try{const {liveInputs,...saved}=settings;localStorage.setItem(storageKey,JSON.stringify(saved));}catch{/* Optional local storage. */}},[settings,snapshot]);
  const state=useMemo(()=>{
    if(snapshot) return E.sanitize({...settings,liveInputs:snapshot.settings.liveInputs});
    const base=error?null:data?.inputs;
    const yields={...base?.asset_yields};
    for(const [symbol,quote] of [[settings.stock,stockQuote],[settings.bond,bondQuote]] as const){
      const row=quote.data?.income;
      if(!quote.error && quote.data?.symbol===symbol && row?.status==='current' && row.value!==null){
        yields[symbol]={value:row.value/100,source_id:row.id,as_of:row.as_of??''};
      }
    }
    return E.sanitize({...settings,liveInputs:{asset_yields:yields,inflation_near:base?.inflation_near??null,inflation_long:base?.inflation_long??null}});
  },[settings,snapshot,data,error,stockQuote.data,stockQuote.error,bondQuote.data,bondQuote.error]);
  const results=useMemo(()=>E.portfolios(state).map((p,i)=>({...p,color:getFamilyColor(families[i]),sim:E.simulate(p,state)})),[state]);
  const focus=results.find(p=>p.id===state.selected)??results[0];
  const entry = E.entrySchedule(state);
  const monthLabel = (offset:number) => new Date(Date.UTC(2027,offset,1)).toLocaleDateString('en-US',{month:'short',year:'numeric',timeZone:'UTC'});
  const immediateBalance = useMemo(() => state.entryMode === 'immediate' ? null :
    E.simulate(focus,{...state,entryMode:'immediate'}).end[state.dollars==='real'?'real':'nominal'],[focus,state]);
  const dollars=state.dollars==='real'?'real':'nominal';
  const patch=(change:Partial<Settings>)=>setSettings(s=>E.sanitize({...s,...change}));
  const numberField=(key:keyof Settings,label:string,min:number,max:number,step=1)=><FormField key={key} label={label}><input className="w-full px-3 text-sm" type="number" min={min} max={max} step={step} value={Number(state[key])} onChange={e=>{if(e.currentTarget.value!==''&&e.currentTarget.validity.valid)patch({[key]:Number(e.currentTarget.value)});}}/></FormField>;
  const rows=Array.from({length:state.horizon+1},(_,i)=>Object.fromEntries([['year',2026+i],...results.map(p=>[p.id,p.sim.points[i][dollars]])]));
  const assets=E.assets(state),forward=E.forward(state);
  const missing=Object.keys(assets).filter(k=>!state.liveInputs?.asset_yields[k]);
  const stock=focus.id==='voo'?'VOO':focus.id==='nobl'?'NOBL':state.stock;
  const bond=state.bond;
  const equity=focus.id==='custom'?state.equityPct:(focus.weights[stock]??0)*100;
  const allocation=(change:Partial<Settings>)=>{patch({selected:'custom',stock,bond,equityPct:equity,...change});setHidden(h=>h.filter(id=>id!=='custom'));};
  const endYear=Math.min(state.shockTrough,2026+state.horizon);
  const duration=state.shockTrough-state.shockStart+1;
  const sourceState=loading?'loading':error?'error':data?.status==='current'?'complete':data?.status==='stale'?'stale':'partial';
  const table=<table className="w-full min-w-[42rem] text-sm"><thead><tr><th className={cell+' text-left'}>Portfolio</th><th className={cell}>{endYear} value</th><th className={cell}>{2026+state.horizon} ending</th><th className={cell}>Drawdown</th><th className={cell}>Tax paid</th><th className={cell}>Rebalance years</th></tr></thead><tbody>{results.map(p=><tr key={p.id} className={p.id===focus.id?'bg-stealth-800/60':''}><th className={cell+' text-left'}><button className="text-left font-medium hover:underline" onClick={()=>patch({selected:p.id})}>{p.label}</button></th><td className={cell}>{currency(p.sim.shockEnd[dollars])}</td><td className={cell}>{currency(p.sim.end[dollars])}</td><td className={cell}>{percent(p.sim.maxDrawdown)}</td><td className={cell}>{currency(p.sim.end.taxes)}</td><td className={cell+' max-w-48 text-xs'}>{p.sim.rebalanceYears.join(', ')||'None'}</td></tr>)}</tbody></table>;
  return <div className="page-shell space-y-4 [&_.form-field]:min-w-0 [&_.form-field_input]:min-w-0 [&_.form-field_select]:min-w-0 [&_.form-field_select]:w-full">
    <PageHeader kicker="Research · portfolio scenarios" title="Portfolio Stress Lab" description="Adjust a portfolio’s stock mix and stress window to see how its projected balance changes." actions={<><button className="field-button field-button-secondary" onClick={()=>{setSettings(E.sanitize({...E.DEFAULTS,growth:'live'}));setHidden([]);}}>Reset</button><button className="field-button field-button-secondary" onClick={()=>{setNotice('');setShareUrl('');setDraft(scenarioPayload(state,hidden,snapshot?.retrieved??data?.retrieved_at??null,snapshot));}}>Share scenario</button></>}/>
    <Dialog open={Boolean(draft)} onClose={closeShare} title="Share scenario" description="Creating a short link saves this snapshot on Market Diagnostic Tool. Anyone with the link can see its balance, contributions, tax assumptions, tickers, and captured inputs.">
      {shareUrl&&<FormField label="Scenario link"><input className="w-full px-2" value={shareUrl} readOnly onFocus={e=>e.target.select()}/></FormField>}
      <button className="field-button field-button-secondary mt-3" disabled={saving} onClick={async()=>{
        let link=shareUrl;
        setSaving(true); setNotice('');
        try {
          if(!link){
            const {id}=await apiFetch<{id:string}>('/portfolio-stress/shares',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({payload:draft})});
            link=window.location.origin+'/s/'+id;
            setShareUrl(link);
          }
          try {await navigator.clipboard.writeText(link);setNotice('Short link copied.');}
          catch {setNotice('Select and copy the short link above.');}
        } catch {setNotice('Could not save the scenario. Try again.');}
        finally {setSaving(false);}
      }}>{saving?'Saving…':shareUrl?'Copy short link':'Create and copy short link'}</button>
      {notice&&<p role="status">{notice}</p>}
    </Dialog>
    {snapshot&&<section className="surface-card space-y-2 p-4"><h2 className="chart-frame-title">Shared scenario</h2>
      <p className="text-sm">Captured {formatDateTime(snapshot.captured)}. Model v{snapshot.version} reproduced the saved annual results ({snapshot.resultCheck}). Edits use the captured inputs. Share again to save a variation.</p>
      <a className="underline" href={workspacePath}>Open live workspace</a>
    </section>}
    <div className="grid min-w-0 gap-4 md:grid-cols-2">
      <section className="surface-card min-w-0 space-y-3 p-4 sm:p-5" aria-label="Focused portfolio allocation">
        <h2 className="chart-frame-title">Portfolio allocation</h2>
        <div className="grid gap-3 min-[440px]:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]"><FormField label="Focused portfolio"><select className="min-w-0 w-full px-3 text-sm" value={state.selected} onChange={e=>patch({selected:e.target.value})}>{results.map(p=><option key={p.id} value={p.id}>{p.id==='custom'?'Custom':p.label}</option>)}</select></FormField><FormField label="Horizon"><select className="px-3 text-sm" value={state.horizon} onChange={e=>patch({horizon:Number(e.target.value)})}><option value={10}>10 years · 2036</option><option value={4}>4 years · 2030</option></select></FormField></div>
        <div className="grid grid-cols-2 items-start gap-3">
          <TickerField key={'stock-'+stock+focus.id} side="stock" value={stock} other={bond} proxy={state.stockProxy} frozen={!!snapshot} disabled={focus.id==='biicx'} onChange={stock=>allocation({stock})} onProxy={stockProxy=>allocation({stockProxy})}/>
          <TickerField key={'bond-'+bond+focus.id} side="bond" value={bond} other={stock} proxy={state.bondProxy} frozen={!!snapshot} disabled={focus.id==='biicx'} onChange={bond=>allocation({bond})} onProxy={bondProxy=>allocation({bondProxy})}/>
        </div>
        {[stock,bond].filter(k=>!E.ASSETS[k]).map(k=><p key={k} className="form-field-hint">{k} uses {k===stock?state.stockProxy:state.bondProxy} for stress and preset returns. Income uses {state.useLive&&state.liveInputs?.asset_yields[k]?'the ticker’s dated distribution yield':'the benchmark fallback yield'}. {k===bond?'Bond duration, convexity and credit exposure follow the benchmark.':''}</p>)}
        <FormField label={`Stock allocation · ${Math.round(equity)}% stocks / ${Math.round(100-equity)}% bonds`} hint={focus.id==='biicx'?'Choose Custom to adjust the stock and bond mix.':undefined}><input className="w-full accent-sky-400" type="range" min={0} max={100} step={1} value={equity} disabled={focus.id==='biicx'} onChange={e=>allocation({equityPct:Number(e.target.value)})}/></FormField>
      </section>
      <section className="surface-card min-w-0 space-y-3 p-4 sm:p-5" aria-label="Scenario controls">
        <h2 className="chart-frame-title">Stress scenario</h2>
        <FormField label="Historical stress analogue"><select className="w-full px-3 text-sm" value={state.regimeKey} onChange={e=>patch({regimeKey:e.target.value})}>{Object.entries(E.REGIMES).map(([k,r])=><option key={k} value={k}>{r.name}</option>)}</select></FormField>
        <div className="grid grid-cols-2 gap-3">{numberField('shockStart','Stress starts',2027,2036)}{numberField('shockTrough','Assumed trough',state.shockStart,2036)}</div>
        <FormField label={`Shock severity · ${state.severity}%`} hint={E.REGIMES[state.regimeKey].desc}><input className="w-full accent-sky-400" type="range" min={0} max={150} step={5} value={state.severity} disabled={state.regimeKey==='none'} onChange={e=>patch({severity:Number(e.target.value)})}/></FormField>
      </section>
    </div>
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">{[['Ending balance',currency(focus.sim.end[dollars])],[`${endYear} ${focus.sim.stressComplete?'stress endpoint':'value · stress incomplete'}`,currency(focus.sim.shockEnd[dollars])],['Maximum drawdown',percent(focus.sim.maxDrawdown)],['Cumulative tax paid',currency(focus.sim.end.taxes)]].map(([label,value])=><div key={label} className="stat-card min-w-0 p-4"><p className="text-xs text-stealth-400">{label}</p><p className="mt-2 break-words text-xl font-semibold tabular-nums">{value}</p></div>)}</div>
    <section className="surface-card min-w-0 px-4">
      <DetailsDisclosure label="Scenario assumptions and account settings" className="border-t-0">
        <div className="space-y-3">
          <h3 className="form-field-label">Investment entry</h3>
          <SegmentedControl label="Investment entry" className="flex-wrap" value={state.entryMode}
            options={[{value:'immediate',label:'Invest immediately'},{value:'delayed',label:'Delayed lump sum'},{value:'dca',label:'Dollar-cost average'}]}
            onChange={entryMode=>patch({entryMode})}/>
          {state.entryMode!=='immediate'&&<>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <FormField label="Count the delay from"><select className="px-3" value={state.entryAnchor} onChange={e=>patch({entryAnchor:e.target.value==='stress'?'stress':'projection'})}>
                <option value="projection">Projection start · Jan 2027</option><option value="stress">Stress start · Jan {state.shockStart}</option>
              </select></FormField>
              {numberField('entryDelay','Months before first purchase',0,120)}
              {state.entryMode==='dca'&&numberField('entryMonths','Monthly installments',1,120)}
              {numberField('cashYield','Cash APY assumption (%)',0,20,.1)}
            </div>
            <p>First purchase at the start of {monthLabel(entry.start)}{entry.months>1?' · final purchase '+monthLabel(entry.last):''}.
              {entry.start>=state.horizon*12?' All funds remain in cash through this horizon.':entry.last>=state.horizon*12?' The entry schedule continues beyond this horizon.':''}</p>
            <p>The starting balance and contributions earn the assumed cash yield while waiting. Once buying starts, new contributions invest at month-end. Installments divide the cash available at entry equally, with remaining interest invested in the final purchase. Cash interest follows the account’s ordinary-income tax assumptions.</p>
            <p className="font-semibold">Ending cash {currency(focus.sim.end.cash)} nominal · {currency(focus.sim.end[dollars]-(immediateBalance??0))} versus investing immediately ({dollars} dollars).</p>
          </>}
        </div>
        <div className="grid items-start gap-6 md:grid-cols-2">
          <div className="min-w-0 space-y-3">
            <h3 className="form-field-label">Forward growth</h3>
            <SegmentedControl className="flex-wrap" label="Forward growth" value={state.growth} options={[{value:'live',label:'Data-linked'},{value:'ai',label:'Higher'},{value:'conservative',label:'Moderate'},{value:'custom',label:'Custom'}]} onChange={growth=>patch({growth})}/>
            {state.growth==='live'&&<>{numberField('realGrowth','Real earnings growth assumption (%)',-10,10,.25)}<p className="text-xs leading-5 text-stealth-400">Stocks = payout yield + long-term inflation + real growth, assuming constant valuations. Bonds use distribution yield as a return proxy, not yield to maturity.</p></>}
            {state.growth==='custom'?<div className="grid grid-cols-2 gap-3">{Object.keys(E.ASSETS).map(k=>numberField(`custom${k}` as keyof Settings,`${k} return (%)`,-50,30,.1))}</div>:<dl className="grid grid-cols-2 gap-2 text-sm">{Object.entries(forward).map(([k,v])=><div key={k} className="flex justify-between gap-2"><dt className="text-stealth-400">{k}</dt><dd className="tabular-nums">{percent(v)}</dd></div>)}</dl>}
            <p className="text-xs leading-5 text-stealth-400">{duration}-year shock · {state.shockStart}–{state.shockTrough}. {state.shockStart>2026+state.horizon?'Stress begins beyond this horizon.':!focus.sim.stressComplete?'Stress is still in progress at the horizon.':'Forward growth resumes after the trough.'} The chosen trough ends the equity shock; mixed-portfolio minima can differ.</p>
          </div>
          <div className="grid min-w-0 gap-3 lg:grid-cols-2">
            <FormField label="Tax treatment"><select className="px-3 text-sm" value={state.taxMode} onChange={e=>patch({taxMode:e.target.value})}><option value="ny_taxable">Taxable · NY State</option><option value="roth">Roth · tax-free model</option></select></FormField>
            <FormField label="Rebalancing"><select className="px-3 text-sm" value={state.rebalance} onChange={e=>patch({rebalance:e.target.value})}><option value="threshold5">5 percentage point drift</option><option value="annual">Annual year-end</option><option value="none">Buy & hold</option></select></FormField>
            {numberField('initial','Starting value ($)',100,1e8,100)}{numberField('monthly','Monthly contribution ($)',0,100000,100)}
            <DetailsDisclosure label="Tax and inflation assumptions" className="lg:col-span-2"><div className="grid grid-cols-2 gap-3">{numberField('fedOrd','Federal ordinary (%)',0,50,.1)}{numberField('fedGains','Federal gains (%)',0,40,.1)}{numberField('ny','NY State (%)',0,20,.1)}{numberField('niit','NIIT (%)',0,10,.1)}{numberField('bndExempt','BND NY exempt (%)',0,100)}{numberField('iefExempt','IEF NY exempt (%)',0,100)}{numberField('govtExempt','GOVT NY exempt (%)',0,100,.01)}{!E.ASSETS[state.bond]&&numberField('customBondExempt',state.bond+' NY exempt (%)',0,100,.01)}{numberField('biicxExempt','Proxy NY exempt (%)',0,100)}{numberField('inflation','Manual 2029+ inflation (%)',0,15,.1)}</div><p>GOVT’s editable exemption starts at the 99.90% U.S. government income share for 2025. <a className="underline" href="https://www.blackrock.com/us/financial-professionals/literature/tax-information/2025-ishares-distribution-summary-stamped.pdf">iShares tax summary</a></p><p>Exempt income depends on fund tax supplements and NY eligibility. Roth mode assumes qualified treatment and does not enforce contribution or withdrawal rules.</p></DetailsDisclosure>
          </div>
        </div>
      </DetailsDisclosure>
    </section>
    <AccessibleChartFrame title="Portfolio trajectories" description={`${currency(state.initial)} initially · ${currency(state.monthly)}/month · ${dollars==='real'?'2026 purchasing power':'nominal dollars'}`} summary="Historical analogues and forward returns are scenario assumptions. Drawdown removes contributions; tax paid is nominal." actions={<><SegmentedControl label="Dollar display" value={state.dollars} options={[{value:'nominal',label:'Nominal'},{value:'real',label:'Real'}]} onChange={value=>patch({dollars:value})}/><SegmentedControl label="Chart scale" value={state.scale} options={[{value:'linear',label:'Linear'},{value:'log',label:'Log'}]} onChange={value=>patch({scale:value})}/></>} dataTable={<table className="w-full min-w-[44rem] text-xs"><thead><tr><th>Year</th>{results.map(p=><th key={p.id}>{p.label}</th>)}</tr></thead><tbody>{rows.map((r,i)=><tr key={i}><th>{2026+i}</th>{results.map(p=><td className="p-2 text-right" key={p.id}>{currency(Number(r[p.id]))}</td>)}</tr>)}</tbody></table>}>
      <div className="h-80 w-full min-w-0"><ResponsiveContainer width="100%" height="100%"><LineChart aria-label="Projected portfolio balances by year under the selected scenarios" data={rows} margin={{top:12,right:8,bottom:4,left:0}} accessibilityLayer><CartesianGrid {...commonGridProps}/><XAxis {...commonXAxisProps} dataKey="year" tickFormatter={v=>String(v)}/><YAxis {...commonYAxisProps} width={70} scale={state.scale==='log'?'log':'linear'} domain={['auto','auto']} tickFormatter={v=>currency(Number(v))}/><Tooltip contentStyle={commonTooltipStyle} formatter={(v:number|string)=>currency(Number(v))}/>{state.regimeKey!=='none'&&state.severity>0&&state.shockStart<=2026+state.horizon&&<ReferenceArea x1={Math.max(2026,state.shockStart-1)} x2={Math.min(2026+state.horizon,state.shockTrough)} fill={getFamilyColor('rates')} fillOpacity={.08}/>} {results.filter(p=>!hidden.includes(p.id)).map(p=><Line key={p.id} dataKey={p.id} name={p.label} stroke={p.color} strokeWidth={p.id===focus.id?3:1.6} dot={false} isAnimationActive={false}/>)}</LineChart></ResponsiveContainer></div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">{results.map(p=><label className="flex items-center gap-2 text-xs" key={p.id}><input type="checkbox" checked={!hidden.includes(p.id)} onChange={()=>setHidden(h=>h.includes(p.id)?h.filter(k=>k!==p.id):h.length<results.length-1?[...h,p.id]:h)}/><span aria-hidden="true" className="h-0.5 w-4 shrink-0" style={{backgroundColor:p.color}}/>{p.label}</label>)}</div>
    </AccessibleChartFrame>
    <section className="surface-card min-w-0 p-4"><h2 className="mb-3 text-lg font-semibold">Portfolio outcomes</h2><DataScroller label="Portfolio outcomes">{table}</DataScroller><p className="mt-3 text-xs leading-5 text-stealth-400">Balances include contributions and modeled ongoing taxes, before final liquidation. Selected trough: {state.shockTrough}; the table stops at the displayed horizon if stress is incomplete.</p></section>
    <ScenarioAudit state={state} focus={focus}/>
    {!snapshot&&<><EvidenceStateNotice panelId="portfolio-inputs" title="Current input coverage" state={sourceState} message={state.useLive?`${data?.observations.filter(r=>r.status==='current').length??0}/${data?.observations.length??0} observations current. Imported yield fallbacks: ${missing.join(', ')||'none'}. Duration, convexity, credit shares, real growth, and tax rates remain manual. Custom ticker observations appear in the scenario audit.`:'Manual assumptions active. Observed data remains available in the source table.'} details={<div className="flex flex-wrap items-center gap-4"><label className="flex items-center gap-2"><input type="checkbox" checked={state.useLive} onChange={e=>patch({useLive:e.target.checked})}/>Use current yields and inflation</label><button className="field-button field-button-secondary" onClick={refresh} disabled={loading}>Refresh data</button><span>{data?.retrieved_at?`Snapshot checked ${formatDateTime(data.retrieved_at)}`:error?'Live inputs unavailable; imported assumptions are active.':'Checking source observations.'}</span></div>}/>
    <section className="surface-card min-w-0 px-4"><DetailsDisclosure className="border-t-0" label="Sources, dates, and coverage" preview={`${data?.observations.length??0} observations · retrieved ${formatDateTime(data?.retrieved_at)}`}><DataScroller label="Current source observations"><table className="w-full text-sm"><thead><tr>{['Input','Value','Observation date','Provider','Status'].map(v=><th key={v} className={cell}>{v}</th>)}</tr></thead><tbody>{data?.observations.map(r=><tr key={r.id}><th className={cell+' text-left'}>{r.label}</th><td className={cell}>{r.value===null?'Unavailable':r.unit==='USD'?currency(r.value):r.value.toFixed(2)+'%'}</td><td className={cell}>{formatDate(r.as_of)}</td><td className={cell}><a className="underline" href={r.url} target="_blank" rel="noreferrer">{r.provider}{r.fallback_used?' · fallback':''}</a></td><td className={cell}>{r.status}</td></tr>)}</tbody></table></DataScroller><p>Refreshes on opening and every 15 minutes while visible. Shared provider snapshots refresh hourly; partial coverage retries after five minutes. Stale and undated observations are excluded from current model inputs. CPI uses the latest period with an exact year-ago comparison, without interpolating missing prints.</p></DetailsDisclosure></section>
    </>}
    <section className="surface-card min-w-0 px-4"><DetailsDisclosure className="border-t-0" label="Bond decomposition and active asset assumptions"><DataScroller label="Bond return decomposition"><table className="w-full text-sm"><thead><tr><th className={cell}>Full {duration}-year stress window</th>{E.BONDS.map(ticker=><th key={ticker} className={cell}>{ticker}</th>)}</tr></thead><tbody>{[['Income proxy','income'],['Duration impact','duration'],['Convexity','convexity'],['Credit spread impact','credit'],['Additive approximation','additive'],['Compounded return','compound']].map(([label,key])=><tr key={key}><th className={cell+' text-left'}>{label}</th>{E.BONDS.map(k=><td className={cell} key={k}>{percent(Number(E.bondDecomposition(k,state)[key]))}</td>)}</tr>)}</tbody></table></DataScroller><DataScroller label="Active asset parameters"><table className="w-full text-sm"><thead><tr>{['Asset','Distribution yield','Duration','Convexity','Corporate share'].map(v=><th className={cell} key={v}>{v}</th>)}</tr></thead><tbody>{Object.entries(assets).map(([k,a])=><tr key={k}><th className={cell}>{k}</th><td className={cell}>{percent(a.yield)} · {state.useLive&&state.liveInputs?.asset_yields[k]?'observed':'imported'}</td><td className={cell}>{a.duration}</td><td className={cell}>{a.convexity}</td><td className={cell}>{percent(a.credit)}</td></tr>)}</tbody></table></DataScroller><p>GOVT uses a duration-only Treasury shock with a fixed 5.50-year duration (Nov 23, 2026). Its fallback distribution yield is 3.78% (Nov 20, 2026). <a className="underline" href="https://www.ishares.com/us/products/239468/ishares-u-s-treasury-bond-etf-govt">iShares fund characteristics</a></p></DetailsDisclosure></section>
    <section className="surface-card min-w-0 px-4"><DetailsDisclosure className="border-t-0" label="Methodology and model limits"><div className="grid gap-5 text-sm leading-6 md:grid-cols-2"><div><h3 className="font-semibold">Timing and returns</h3><p>Year-end 2026 starting point. Geometric shock weights decline by a 2/3 ratio and sum to one; a two-year shock splits 60/40. Forward returns apply before and after the chosen stress window. Zero severity uses forward returns throughout. Historical analogues are illustrative, not backtests.</p><p>Bond price impact ≈ −duration × yield change + ½ convexity × yield change² − duration × spread change × corporate share. Income uses current cash distribution proxies or imported fallback yields. Duration, convexity units, credit shares, and shocks remain unverified manual assumptions. This approximation omits defaults and future yield resets.</p><h3 className="mt-3 font-semibold">Inflation and forward growth</h3><p>Near-term inflation uses Michigan expectations, falling back to a CPI carry-forward. Long-term inflation uses Cleveland Fed expectations, then market breakevens; the second year blends near and long term. A sole available rate is carried forward. Without coverage, imported inflation is 2.3%, 2.1%, then the manual rate. Data-linked equity returns assume constant valuations and add distributions, inflation, and manual real growth. These are transparent scenarios, not institutional forecasts.</p></div><div><h3 className="font-semibold">Tax and cash flows</h3><p>Contributions arrive at month-end. Distribution taxes reduce cash available for reinvestment; only net reinvested distributions increase average sleeve basis. Annual or drift-based rebalancing is checked at year-end and solves sale taxes and target weights together. Equity distributions and all sale gains use the assumed qualified/gains rate. Lot holding periods, loss offsets, carryforwards, fund capital-gain payouts, return of capital, and NYC tax are omitted. BIICX is an illustrative 40/60 proxy, not a fund holdings model.</p><p className="mt-3">Focused ending basis: {currency(focus.sim.end.basis)}. Estimated final-sale tax: {currency(focus.sim.end.liquidationTax)} nominal, using positive sleeve gains without loss offsets. Roth assumes qualified tax-free treatment. Rates and exemptions are assumptions; confirm actual fund tax supplements.</p><p className="mt-3"><a className="underline" href="https://www.irs.gov/publications/p550">IRS Publication 550</a> · <a className="underline" href="https://www.tax.ny.gov/forms/current-forms/it/it225i.htm">NY IT-225</a>. This deterministic research tool is not a tax-return or retirement-planning engine. Sharing a scenario includes the entered amounts in its link.</p></div></div></DetailsDisclosure></section>
  </div>;
}
