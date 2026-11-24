import { useEffect, useRef, useState } from 'react';
import FormField from '../../components/ui/FormField';
import { apiFetch } from '../../utils/apiUtils';
import E from './engine.cjs';

export type IncomeObservation = {
  id:string; label:string; value:number|null; unit:string; as_of:string|null;
  status:string; provider:string; url:string; fallback_used?:boolean;
};
export type TickerQuote = {symbol:string; instrument_type:string; income:IncomeObservation};

type Props = {
  side:'stock'|'bond'; value:string; other:string; proxy:string; disabled:boolean;
  frozen:boolean; onChange:(symbol:string)=>void; onProxy:(proxy:string)=>void;
};

export default function TickerField({side,value,other,proxy,disabled,frozen,onChange,onProxy}:Props) {
  const equity = side === 'stock';
  const choices = equity ? ['NOBL','VOO'] : E.BONDS;
  const custom = !choices.includes(value);
  const [editing,setEditing] = useState(false);
  const [draft,setDraft] = useState(custom ? value : '');
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const request = useRef(0);
  useEffect(() => () => { request.current++; }, []);
  async function apply() {
    const symbol = draft.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol) || symbol === other || (Object.prototype.hasOwnProperty.call(E.ASSETS,symbol) && !choices.includes(symbol))) {
      setError('Enter a distinct stock or fund ticker for this side.'); return;
    }
    const token = ++request.current;
    setBusy(true); setError('');
    try {
      const quote = await apiFetch<TickerQuote>('/portfolio-stress/ticker/'+encodeURIComponent(symbol), {timeoutMs:25000});
      if (token !== request.current) return;
      if (!equity && quote.instrument_type === 'EQUITY') {setError('Choose a bond ETF or bond mutual fund for the bond side.'); return;}
      onChange(symbol); setEditing(false);
    } catch {
      if (token === request.current) setError('Could not verify this USD ticker. Check the symbol and try again.');
    } finally { if (token === request.current) setBusy(false); }
  }
  return <div className="min-w-0 space-y-2">
    <FormField label={equity?'Stocks':'Bonds'}>
      <select className="px-3" value={editing?'entry':value} disabled={disabled} onChange={e=>{
        request.current++; setBusy(false); setError('');
        if(e.target.value==='entry'){setEditing(true);return;}
        setEditing(false); onChange(e.target.value);
      }}>
        {choices.map(k=><option key={k}>{k}</option>)}
        {custom&&<option value={value}>{value}</option>}
        {!frozen&&<option value="entry">Enter ticker…</option>}
      </select>
    </FormField>
    {editing&&<form className="space-y-2" onSubmit={e=>{e.preventDefault();void apply();}}>
      <FormField label={equity?'Stock ticker':'Bond fund ticker'} error={error||undefined}>
        <input className="w-full px-2 uppercase" maxLength={10} autoComplete="off" value={draft} disabled={busy||disabled} onChange={e=>setDraft(e.target.value.toUpperCase())}/>
      </FormField>
      <button className="field-button field-button-secondary" disabled={busy||disabled||!draft.trim()}>{busy?'Checking…':'Apply ticker'}</button>
    </form>}
    {custom&&<FormField label={equity?'Stock model benchmark':'Bond model benchmark'}>
      <select className="px-2" value={proxy} disabled={disabled} onChange={e=>onProxy(e.target.value)}>
        {choices.map(k=><option key={k}>{k}</option>)}
      </select>
    </FormField>}
  </div>;
}
