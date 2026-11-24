import {describe,expect,it} from 'vitest';
import E from './engine.cjs';
import {readScenario,scenarioPayload,SCENARIO_PREFIX} from './scenario';

describe('portfolio scenario snapshots',()=>{
  const settings=E.sanitize({stock:'VTI',bond:'AGG',regimeKey:'dotcom2000',growth:'live',
    initial:123400,monthly:500,liveInputs:{asset_yields:{VTI:{value:.015,as_of:'2026-11-23',source_id:'VTI_distribution'}},inflation_near:null,inflation_long:null}});
  it('round trips settings, input vintage and visibility without a recipient data fetch',()=>{
    const payload=scenarioPayload(settings,['biicx'],null);
    const snapshot=readScenario(SCENARIO_PREFIX+payload);
    expect(scenarioPayload(settings,['biicx'],null,snapshot)).toBe(payload);
    expect(snapshot?.settings).toEqual(settings);
    expect(snapshot?.hidden).toEqual(['biicx']);
    expect(snapshot?.resultCheck).toMatch(/^[a-f0-9]{8}$/);
  });
  it('rejects changed results, unknown versions and truncated fragments',()=>{
    const hash=SCENARIO_PREFIX+scenarioPayload(settings,[],null);
    const raw=JSON.parse(atob(hash.slice(10).replace(/-/g,'+').replace(/_/g,'/')));
    const encode=(v:unknown)=>'#scenario='+btoa(JSON.stringify(v)).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
    expect(()=>readScenario(encode({...raw,version:3}))).toThrow();
    expect(()=>readScenario(encode({...raw,settings:{...raw.settings,monthly:600}}))).toThrow();
    expect(()=>readScenario(hash.slice(0,70))).toThrow();
  });
});
