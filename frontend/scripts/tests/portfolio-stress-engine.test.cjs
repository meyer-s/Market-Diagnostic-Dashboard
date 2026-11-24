const test=require('node:test');
const assert=require('node:assert/strict');
const E=require('../../src/features/portfolioStress/engine.cjs');
const near=(actual,expected,tolerance=1e-7)=>assert.ok(Math.abs(actual-expected)<tolerance,`${actual} != ${expected}`);
const settings=extra=>({...E.DEFAULTS,...extra});
const p=id=>E.PORTFOLIOS.find(p=>p.id===id);
test('no-shock Roth equity matches independent compound-interest formula',()=>{
  near(E.simulate(p('voo'),settings({regimeKey:'none',taxMode:'roth'})).end.nominal,100000*1.09**10);
});
test('zero severity is identical to baseline for every asset and return preset',()=>{
  for(const growth of ['ai','conservative','custom'])for(const portfolio of E.PORTFOLIOS){
    const baseline=E.simulate(portfolio,settings({regimeKey:'none',growth}));
    const zero=E.simulate(portfolio,settings({severity:0,growth}));
    near(baseline.end.nominal,zero.end.nominal);
  }
});
test('every supplied two-year equity shock compounds to its stated magnitude',()=>{
  for(const regimeKey of Object.keys(E.REGIMES).filter(k=>k!=='none'))for(const severity of [5,50,100,150]){
    const s=settings({regimeKey,severity,taxMode:'roth'});
    for(const [key,shock] of [['VOO','equity'],['NOBL','dividend']]){
      near((1+E.annualReturn(key,1,s))*(1+E.annualReturn(key,2,s))-1,E.REGIMES[regimeKey][shock]*severity/100,1e-12);
    }
  }
});
test('monthly contributions follow an independent month-end annuity formula',()=>{
  const s=settings({regimeKey:'none',taxMode:'roth',monthly:500,horizon:4}),m=1.09**(1/12)-1;
  const sim=E.simulate(p('voo'),s);
  near(sim.end.nominal,100000*1.09**4+500*((1+m)**48-1)/m);
  near(sim.end.contributions,24000);near(sim.maxDrawdown,0);
});
test('taxable distributions increase basis by the actual reinvested amount',()=>{
  const s=settings({regimeKey:'none',horizon:4,monthly:0}),sim=E.simulate(p('voo'),s);
  let value=100000,basis=100000,tax=0;
  for(let m=0;m<12;m++){const dividend=value*.013/12,paid=dividend*.215;basis+=dividend-paid;tax+=paid;value=value*1.09**(1/12)-paid;}
  near(sim.points[1].nominal,value);near(sim.points[1].basis,basis);near(sim.points[1].taxes,tax);
});
test('tax-funded rebalancing conserves cash and handles sold loss positions correctly',()=>{
  for(const basis of [{A:40000,B:60000},{A:100000,B:60000}]){
    const values={A:80000,B:40000},weights={A:.5,B:.5},b=E.rebalance(values,basis,weights,.215);
    const target=b.values.A;
    const sales=80000-target,buys=target-40000;
    near(sales,buys+b.tax);near(b.values.A,b.values.B);
    near(b.tax,Math.max(0,1-basis.A/values.A)*sales*.215);
    near(b.basis.A,basis.A*(1-sales/values.A));near(b.basis.B,basis.B+buys);
  }
});
test('bond mechanics match independent duration, spread, and compounding arithmetic',()=>{
  const b=E.bondDecomposition('BND',settings({}));
  const price=-5.9*(-.025)+.5*.45*.025**2-5.9*.035*.30;
  near(b.additive,.051*2+price);near(b.compound,(1+.051+.6*price)*(1+.051+.4*price)-1);
  near(E.bondDecomposition('IEF',settings({})).credit,0);
});
test('NY exemption and NIIT inputs change only their modeled tax components',()=>{
  const s=settings({});near(E.taxRate('BND',s),.305);near(E.taxRate('IEF',s),.24);
  near(E.taxRate('BND',{...s,bndExempt:50}),.2725);
  near(E.taxRate('IEF',{...s,niit:3.8}),.278);
});
test('inflation deflates balances by the exact selected path',()=>{
  const sim=E.simulate(p('voo'),settings({inflation:4}));
  near(sim.end.real,sim.end.nominal/(1.023*1.021*1.04**8));
});
test('cash contributions do not conceal investment drawdown',()=>{
  const a=E.simulate(p('voo'),settings({monthly:0,taxMode:'roth'}));
  const b=E.simulate(p('voo'),settings({monthly:100000,taxMode:'roth'}));
  near(a.maxDrawdown,b.maxDrawdown,1e-12);near(a.maxDrawdown,-.509,1e-12);
});
test('1,080 scenario combinations stay finite, positive, and preserve allocations on rebalance',()=>{
  let count=0;
  for(const regimeKey of Object.keys(E.REGIMES))for(const severity of [0,100,150])for(const growth of ['ai','conservative','custom'])for(const taxMode of ['ny_taxable','roth'])for(const rebalance of ['none','annual','threshold5'])for(const horizon of [4,10]){
    const s=settings({regimeKey,severity,growth,taxMode,rebalance,horizon,monthly:500});
    for(const portfolio of E.portfolios(s)){const sim=E.simulate(portfolio,s);assert.equal(sim.points.length,horizon+1);for(const pt of sim.points){assert.ok(Number.isFinite(pt.nominal)&&pt.nominal>0);assert.ok(pt.basis>0);assert.ok(pt.taxes>=0);if(pt.rebalanced)for(const k of Object.keys(portfolio.weights))near(pt.sleeves[k]/pt.nominal,portfolio.weights[k],1e-12);}if(taxMode==='roth')near(sim.end.taxes,0);}
    count++;
  }
  assert.equal(count,1080);
});
test('invalid persisted values are constrained before reaching the model',()=>{
  const s=E.sanitize({regimeKey:'<script>',initial:-1,monthly:Infinity,horizon:999,customVOO:-300});
  assert.equal(s.regimeKey,E.DEFAULTS.regimeKey);assert.equal(s.initial,100);assert.equal(s.monthly,0);assert.equal(s.horizon,10);assert.equal(s.customVOO,-50);
});
test('allocation slider endpoints are valid single-sleeve portfolios and preserve presets',()=>{
  for(const equityPct of [0,1,36,50,99,100]){
    const s=E.sanitize({...E.DEFAULTS,equityPct,stock:'VOO',bond:'IEF'}),portfolios=E.portfolios(s),custom=portfolios.at(-1);
    assert.equal(portfolios.length,4);near(Object.values(custom.weights).reduce((a,b)=>a+b),1);
    for(const value of Object.values(custom.weights))assert.ok(value>0);
    assert.ok(Number.isFinite(E.simulate(custom,s).end.nominal));
    assert.equal(portfolios[0],E.PORTFOLIOS[0]);
  }
});
test('delayed and extended shocks preserve the total drawdown and allow pre-shock growth',()=>{
  for(const [shockStart,shockTrough] of [[2027,2027],[2029,2031],[2030,2036]]){
    const s=E.sanitize({...E.DEFAULTS,shockStart,shockTrough,taxMode:'roth'});
    const weights=E.shockWeights(s);near(weights.reduce((a,b)=>a+b),1,1e-12);
    let value=1;for(let year=shockStart;year<=shockTrough;year++)value*=1+E.annualReturn('VOO',year-2026,s);
    near(value-1,-.509,1e-12);
    if(shockStart>2027)near(E.annualReturn('VOO',1,s),.09);
  }
});
test('trough beyond the horizon is incomplete and does not force an early crash',()=>{
  const s=E.sanitize({...E.DEFAULTS,horizon:4,shockStart:2032,shockTrough:2036,taxMode:'roth'}),sim=E.simulate(p('voo'),s);
  near(sim.end.nominal,100000*1.09**4);assert.equal(sim.stressComplete,false);assert.equal(sim.shockEnd.year,2030);
});
test('live inputs affect yields, taxes, inflation, and data-linked returns with manual opt-out',()=>{
  const s=E.sanitize({...E.DEFAULTS,growth:'live',liveInputs:{asset_yields:{BND:{value:.04},VOO:{value:.01}},inflation_near:{value:.04},inflation_long:{value:.025}}});
  near(E.assets(s).BND.yield,.04);near(E.forward(s).VOO,.065);near(E.forward(s).BND,.04);
  near(E.inflationForYear(1,s),.04);near(E.inflationForYear(2,s),.0325);near(E.inflationForYear(3,s),.025);
  near(E.assets({...s,useLive:false}).BND.yield,.051);
  assert.equal(E.sanitize({...s,liveInputs:{asset_yields:{VOO:{value:Infinity}}}}).liveInputs.asset_yields.VOO,undefined);
});

test('GOVT keeps the chosen allocation and prices Treasury shocks with its own inputs', () => {
  const state = E.sanitize({
    selected: 'custom', stock: 'VOO', bond: 'GOVT', equityPct: 35,
    growth: 'live', liveInputs: {asset_yields: {GOVT: {value: .04}}},
  });
  const mix = E.portfolios(state).at(-1);
  assert.deepEqual(mix.weights, {VOO: .35, GOVT: .65});
  near(E.forward(state).GOVT, .04);
  near(E.forward({...state, useLive: false}).GOVT, .0378);
  near(E.forward({...state, growth: 'custom', customGOVT: 4.5}).GOVT, .045);
  const shock = E.bondDecomposition('GOVT', state);
  near(shock.additive, 2 * .04 + 5.5 * .025);
  near(E.taxRate('GOVT', {...state, govtExempt: 50}), .2725);
  assert.ok(Number.isFinite(E.simulate(mix, state).end.nominal));
  for (const growth of ['live', 'custom', 'ai', 'conservative']) {
    const bondsOnly = {...state, equityPct: 0, growth, regimeKey: 'none', taxMode: 'roth'};
    const fund = E.portfolios(bondsOnly).at(-1);
    assert.deepEqual(fund.weights, {GOVT: 1});
    near(E.simulate(fund, bondsOnly).end.nominal, state.initial * (1 + E.forward(bondsOnly).GOVT) ** state.horizon);
  }
});

test('custom is always available and saved mixes survive the removal of fixed allocations', () => {
  const fresh = E.sanitize();
  assert.equal(fresh.selected, 'custom');
  assert.deepEqual(E.portfolios(fresh).map(p => p.id), ['voo', 'nobl', 'biicx', 'custom']);
  for (const [selected, equityPct, bond] of [
    ['mix36_64', 36, 'BND'], ['mix26_74b', 26, 'BND'], ['mix26_74i', 26, 'IEF'],
  ]) {
    const state = E.sanitize({selected, customEnabled: false, equityPct: 36, bond: 'BND'});
    assert.equal(state.selected, 'custom');
    assert.equal(state.equityPct, equityPct);
    assert.equal(state.bond, bond);
    assert.deepEqual(E.sanitize(state), state);
  }
  const saved = E.sanitize({selected: 'mix26_74i', customEnabled: true, stock: 'VOO', bond: 'GOVT', equityPct: 42});
  assert.equal(saved.selected, 'custom');
  assert.deepEqual([saved.stock, saved.bond, saved.equityPct], ['VOO', 'GOVT', 42]);
});

test('custom tickers keep their own income and inherit only the chosen benchmark mechanics', () => {
  const s = E.sanitize({stock:'VTI', bond:'AGG', stockProxy:'NOBL', bondProxy:'BND',
    growth:'live', regimeKey:'dotcom2000', liveInputs:{
      asset_yields:{VTI:{value:.016},AGG:{value:.041}}, inflation_long:{value:.025}
    }});
  assert.deepEqual(E.portfolios(s).at(-1).weights,{VTI:.36,AGG:.64});
  near(E.forward(s).VTI,.016+.025+.03);
  near(E.forward(s).AGG,.041);
  near(E.assets(s).AGG.duration,E.ASSETS.BND.duration);
  near(E.assets(s).BND.yield,E.ASSETS.BND.yield);
  near(E.taxRate('AGG',s),.305);
  const twoYear = (1+E.annualReturn('VTI',1,s))*(1+E.annualReturn('VTI',2,s))-1;
  near(twoYear,-.491);
  near(E.bondDecomposition('AGG',s).duration,-5.9*(-.0259));
  near(E.bondDecomposition('AGG',s).credit,-5.9*.0177*.30);
  assert.ok(Number.isFinite(E.simulate(E.portfolios(s).at(-1),s).end.real));
});

test('delayed entry keeps cash and contributions through a horizon before entry', () => {
  const s=settings({entryMode:'delayed',entryAnchor:'stress',shockStart:2031,entryDelay:6,
    monthly:100,cashYield:0,horizon:4,rebalance:'annual'});
  const sim=E.simulate(E.portfolios(s).at(-1),s);
  near(sim.end.cash,104800); near(sim.end.nominal,104800); near(sim.end.basis,104800);
  near(sim.end.unrealized,0); near(sim.end.entryPurchases,0); near(sim.maxDrawdown,0);
  assert.deepEqual(sim.rebalanceYears,[]);
  assert.equal(E.entrySchedule(s).start,54);
});

test('delayed entry buys at beginning of month and invests subsequent contributions at month-end', () => {
  const s=settings({entryMode:'delayed',entryDelay:6,monthly:100,regimeKey:'none',taxMode:'roth',horizon:4});
  const sim=E.simulate(p('voo'),s), monthlyRate=1.09**(1/12)-1;
  near(sim.end.entryPurchases,100600);
  near(sim.end.nominal,100600*(1+monthlyRate)**42+100*((1+monthlyRate)**42-1)/monthlyRate);
});

test('partial DCA retains unspent principal and compounds each purchase only after investment', () => {
  const s=settings({entryMode:'dca',entryDelay:45,entryMonths:10,regimeKey:'none',taxMode:'roth',horizon:4});
  const sim=E.simulate(p('voo'),s), factor=1.09**(1/12);
  near(sim.end.cash,70000); near(sim.end.entryPurchases,30000);
  near(sim.end.nominal,70000+10000*(factor+factor**2+factor**3));
  near(sim.points[3].cash,100000);
});

test('cash yield and personal taxes reconcile while waiting; one immediate installment matches baseline', () => {
  const s=settings({entryMode:'dca',entryDelay:120,cashYield:4,horizon:4,regimeKey:'none'});
  const sim=E.simulate(p('voo'),s);
  const monthlyInterest=1.04**(1/12)-1, taxRate=(s.fedOrd+s.ny+s.niit)/100;
  const net=100000*(1+monthlyInterest*(1-taxRate))**48;
  near(sim.end.cash,net); near(sim.end.taxes,(net-100000)*taxRate/(1-taxRate)); near(sim.end.basis,net);
  const mix=E.portfolios(s).at(-1);
  const immediate=E.simulate(mix,{...s,entryMode:'immediate'}), single=E.simulate(mix,{...s,entryDelay:0,entryMonths:1});
  near(immediate.end.nominal,single.end.nominal); near(single.end.cash,0);
});
