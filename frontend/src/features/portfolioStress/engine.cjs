/* Deterministic scenario arithmetic. No prices or fund characteristics are fetched. */
const PortfolioEngine = (() => {
  const REGIMES = {
    none: {name:'No shock · baseline', group:'Baseline', equity:0, dividend:0, rates:0, spreads:0, desc:'Forward return assumptions apply in every year. No stress overlay.'},
    gfc2008: {name:'2008 · Financial crisis',group:'Modern',equity:-.509,dividend:-.441,rates:-250,spreads:350,desc:'An illustrative deflationary credit shock: falling Treasury yields, wider credit spreads, and deep equity losses.'},
    dotcom2000: {
      name:'2000–02 · Dot-com bust', group:'Modern', equity:-.491, dividend:-.491, rates:-259, spreads:177,
      desc:'March 2000 to October 2002. Both stock sleeves use the S&P 500 price decline. Bonds use the 10-year Treasury move and a Baa credit-spread proxy.'
    },
    rates2022: {name:'2022 · Inflation & rate spike',group:'Modern',equity:-.182,dividend:-.065,rates:250,spreads:80,desc:'An illustrative rising-rate shock. Bond income partially offsets falling bond prices.'},
    covid2020: {name:'2020 · Liquidity shock',group:'Modern',equity:-.196,dividend:-.220,rates:-120,spreads:180,desc:'An illustrative liquidity squeeze, with Treasury rate cuts and wider credit spreads.'},
    fed2018: {name:'2018 · Growth scare',group:'Modern',equity:-.140,dividend:-.115,rates:-60,spreads:60,desc:'An illustrative growth scare with modestly lower yields and wider spreads.'},
    blackMonday1987: {name:'1987 · Black Monday',group:'Historical',equity:-.296,dividend:-.240,rates:-110,spreads:90,desc:'An illustrative sharp equity selloff accompanied by a Treasury rally.'},
    stagflation1973: {name:'1973–74 · Stagflation',group:'Historical',equity:-.426,dividend:-.284,rates:120,spreads:180,desc:'An illustrative recession and inflation shock: stocks fall as yields and credit spreads rise.'},
    depression1929: {name:'1929–32 · Depression',group:'Historical',equity:-.640,dividend:-.520,rates:-300,spreads:500,desc:'An illustrative extreme deflation and credit stress scenario compressed into two modeled years.'},
    railroad1873: {name:'1873 · Railroad crash',group:'Historical',equity:-.548,dividend:-.385,rates:-200,spreads:450,desc:'An illustrative capital-spending bust with equity losses, credit stress, and falling sovereign yields.'}
  };
  const BONDS = ['BND', 'IEF', 'GOVT'];
  const ASSETS = {
    VOO:{yield:.013,duration:0,convexity:0,credit:0},
    NOBL:{yield:.021,duration:0,convexity:0,credit:0},
    BND:{yield:.051,duration:5.9,convexity:.45,credit:.30},
    IEF:{yield:.0486,duration:6.8,convexity:.56,credit:0},
    GOVT:{yield:.0378,duration:5.5,convexity:0,credit:0},
    BIICX:{yield:.052,bondYield:.054,duration:4.5,convexity:.30,credit:.77}
  };
  const PORTFOLIOS = [
    {id:'voo',label:'VOO',detail:'S&P 500',color:'#65b5ff',weights:{VOO:1}},
    {id:'nobl',label:'NOBL',detail:'Dividend aristocrats',color:'#b4a1ff',weights:{NOBL:1}},
    {id:'biicx',label:'BIICX proxy',detail:'Illustrative multi-asset model',color:'#f4ad6f',weights:{BIICX:1}},
  ];
  const DEFAULTS = {shockStart:2027,shockTrough:2028,regimeKey:'gfc2008',severity:100,growth:'ai',customVOO:8.5,customNOBL:8,customBND:5,customIEF:4.76,customGOVT:3.78,customBIICX:6.4,rebalance:'threshold5',taxMode:'ny_taxable',monthly:0,horizon:10,dollars:'nominal',scale:'linear',selected:'custom',initial:100000,fedOrd:24,fedGains:15,ny:6.5,niit:0,bndExempt:0,iefExempt:100,govtExempt:99.9,biicxExempt:0,inflation:2,equityPct:36,stock:'NOBL',bond:'BND',stockProxy:'VOO',bondProxy:'BND',customBondExempt:0,useLive:true,realGrowth:3,liveInputs:null,entryMode:'immediate',entryAnchor:'projection',entryDelay:0,entryMonths:12,cashYield:0};
  const clamp = (v,min,max) => Math.max(min,Math.min(max,Number.isFinite(Number(v))?Number(v):min));
  function sanitize(raw={}) {
    const s={...DEFAULTS,shockStart:2027,shockTrough:2028};
    for(const [k, choices] of Object.entries({regimeKey:Object.keys(REGIMES),entryMode:['immediate','delayed','dca'],entryAnchor:['projection','stress'],growth:['ai','conservative','custom','live'],stockProxy:['VOO','NOBL'],bondProxy:BONDS,rebalance:['none','annual','threshold5'],taxMode:['ny_taxable','roth'],horizon:[4,10],dollars:['nominal','real'],scale:['linear','log'],selected:[...PORTFOLIOS.map(p=>p.id),'custom']})) if(choices.includes(raw[k])) s[k]=raw[k];
    const validSymbol = symbol => typeof symbol === 'string' && /^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol);
    if (validSymbol(raw.stock) && !BONDS.includes(raw.stock) && raw.stock !== 'BIICX') s.stock = raw.stock;
    if (validSymbol(raw.bond) && !['VOO','NOBL','BIICX',s.stock].includes(raw.bond)) s.bond = raw.bond;
    s.useLive=raw.useLive!==false;
    s.shockStart=Math.round(clamp(raw.shockStart??2027,2027,2036));s.shockTrough=Math.max(s.shockStart,Math.round(clamp(raw.shockTrough??2028,2027,2036)));
    for(const [k,min,max] of [['equityPct',0,100],['realGrowth',-10,10]])if(raw[k]!==undefined)s[k]=clamp(raw[k],min,max);
    // Older browsers stored the focused preset separately from the editable mix.
    if (raw.customEnabled !== true && ['mix36_64', 'mix26_74b', 'mix26_74i'].includes(raw.selected)) {
      s.stock = 'NOBL';
      s.bond = raw.selected === 'mix26_74i' ? 'IEF' : 'BND';
      s.equityPct = raw.selected === 'mix36_64' ? 36 : 26;
    }
    if(raw.liveInputs&&typeof raw.liveInputs==='object'){
      const live={asset_yields:{},inflation_near:null,inflation_long:null};
      for(const k of [...Object.keys(ASSETS), s.stock, s.bond]){const r=raw.liveInputs.asset_yields?.[k];if(r&&Number.isFinite(r.value)&&r.value>=0&&r.value<=.3)live.asset_yields[k]={value:r.value,as_of:String(r.as_of||'').slice(0,10),source_id:String(r.source_id||'').slice(0,50)};}
      for(const k of ['inflation_near','inflation_long']){const r=raw.liveInputs[k];if(r&&Number.isFinite(r.value)&&r.value>=-.05&&r.value<=.2)live[k]={value:r.value,as_of:String(r.as_of||'').slice(0,10),source_id:String(r.source_id||'').slice(0,50)};}
      s.liveInputs=live;
    }
    for(const [k,min,max] of [['severity',0,150],['monthly',0,100000],['initial',100,1e8],['customVOO',-50,30],['customNOBL',-50,30],['customBND',-50,30],['customIEF',-50,30],['customGOVT',-50,30],['customBIICX',-50,30],['fedOrd',0,50],['fedGains',0,40],['ny',0,20],['niit',0,10],['bndExempt',0,100],['iefExempt',0,100],['govtExempt',0,100],['customBondExempt',0,100],['biicxExempt',0,100],['inflation',0,15]]) if(raw[k]!==undefined) s[k]=clamp(raw[k],min,max);
    s.entryDelay = Math.round(clamp(raw.entryDelay ?? DEFAULTS.entryDelay,0,120));
    s.entryMonths = Math.round(clamp(raw.entryMonths ?? DEFAULTS.entryMonths,1,120));
    s.cashYield = clamp(raw.cashYield ?? 0,0,20);
    return s;
  }
  function portfolios(s){
    const eq=s.equityPct/100,weights={};if(eq>0)weights[s.stock]=eq;if(eq<1)weights[s.bond]=1-eq;
    return [...PORTFOLIOS,{id:'custom',label:`Custom · ${Math.round(s.equityPct)}% ${s.stock} / ${Math.round(100-s.equityPct)}% ${s.bond}`,detail:'Your adjustable allocation',color:'#e9f4ff',weights}];
  }
  function assets(s) {
    const definitions = {...ASSETS};
    if (!ASSETS[s.stock]) definitions[s.stock] = ASSETS[s.stockProxy];
    if (!ASSETS[s.bond]) definitions[s.bond] = ASSETS[s.bondProxy];
    const observed = s.useLive ? s.liveInputs?.asset_yields : null;
    return Object.fromEntries(Object.entries(definitions).map(([key, base]) => [key, {
      ...base, yield: observed?.[key]?.value ?? base.yield,
      ...(key === 'BIICX' ? {bondYield: observed?.BND?.value ?? base.bondYield} : {}),
    }]));
  }
  function shockWeights(s){const n=(s.shockTrough??2028)-(s.shockStart??2027)+1;const weights=Array.from({length:n},(_,i)=>(2/3)**i),sum=weights.reduce((a,b)=>a+b,0);return weights.map(w=>w/sum);}
  function inflationForYear(t,s){
    const live=s.useLive?s.liveInputs:null;
    const near=live?.inflation_near?.value,long=live?.inflation_long?.value;
    if(near!==undefined||long!==undefined)return t===1?(near??long):t===2?((near??long)+(long??near))/2:(long??near);
    return t===1?.023:t===2?.021:s.inflation/100;
  }
  function forward(s) {
    let rates;
    if (s.growth === 'live') {
      const a = assets(s), growth = inflationForYear(3,s) + s.realGrowth/100;
      rates = Object.fromEntries(Object.entries(a).map(([key, asset]) => [key, asset.yield]));
      for (const key of new Set(['VOO', 'NOBL', s.stock])) rates[key] += growth;
      rates.BIICX = .4*rates.VOO + .6*a.BND.yield;
      return rates;
    }
    if (s.growth === 'custom') {
      rates = Object.fromEntries(Object.keys(ASSETS).map(key => [key, s['custom'+key]/100]));
    } else {
      rates = s.growth==='ai'?{VOO:.09,NOBL:.085,BND:.051,IEF:.0486,GOVT:ASSETS.GOVT.yield,BIICX:.071}:{VOO:.065,NOBL:.072,BND:.051,IEF:.0486,GOVT:ASSETS.GOVT.yield,BIICX:.06};
    }
    if (!ASSETS[s.stock]) rates[s.stock] = rates[s.stockProxy];
    if (!ASSETS[s.bond]) rates[s.bond] = rates[s.bondProxy];
    return rates;
  }
  function bondDecomposition(key,s) {
    const a=assets(s)[key],r=REGIMES[s.regimeKey],sev=s.regimeKey==='none'?0:s.severity/100;
    const dy=r.rates/10000*sev,ds=r.spreads/10000*sev;
    const weights=shockWeights(s),income=(a.bondYield??a.yield)*weights.length;
    const duration=-a.duration*dy,convexity=.5*a.convexity*dy*dy;
    const credit=-a.duration*ds*a.credit;
    const returns=weights.map(w=>income/weights.length+w*(duration+convexity+credit)),[y1,y2]=returns;
    return {income,duration,convexity,credit,additive:income+duration+convexity+credit,compound:returns.reduce((a,r)=>a*(1+r),1)-1,y1,y2,returns};
  }
  function annualReturn(key,t,s) {
    const f=forward(s);
    const year=2026+t,start=s.shockStart??2027,trough=s.shockTrough??2028;
    if(year<start||year>trough||s.regimeKey==='none'||s.severity===0) return f[key];
    const r=REGIMES[s.regimeKey],sev=s.severity/100,frac=shockWeights(s)[year-start];
    // Geometric splitting preserves the supplied two-year equity shock exactly.
    const equity=Math.pow(1+r.equity*sev,frac)-1;
    const dividend=Math.pow(1+r.dividend*sev,frac)-1;
    if(key===s.stock && !ASSETS[key]) return s.stockProxy==='NOBL'?dividend:equity;
    if(key==='VOO')return equity;
    if(key==='NOBL')return dividend;
    const b=bondDecomposition(key,s),bond=b.returns[year-start];
    return key==='BIICX'?.4*equity+.6*bond:bond;
  }
  function taxRate(key,s) {
    if(s.taxMode==='roth')return 0;
    const extra=s.ny+s.niit;
    if(key==='VOO'||key==='NOBL'||key===s.stock)return (s.fedGains+extra)/100;
    const exempt=(!ASSETS[key]?s.customBondExempt:{BND:s.bndExempt,IEF:s.iefExempt,GOVT:s.govtExempt,BIICX:s.biicxExempt}[key])/100;
    return (s.fedOrd+s.niit+s.ny*(1-exempt))/100;
  }
  function rebalance(values,basis,weights,gainsRate) {
    const keys=Object.keys(weights),total=keys.reduce((a,k)=>a+values[k],0);
    const taxFor=tax=>keys.reduce((sum,k)=>sum+Math.max(0,values[k]-(total-tax)*weights[k])*Math.max(0,1-basis[k]/values[k])*gainsRate,0);
    let low=0,high=total;
    for(let i=0;i<70;i++){const mid=(low+high)/2;if(mid>taxFor(mid))high=mid;else low=mid;}
    const tax=(low+high)/2,net=total-tax;
    const nextValues={},nextBasis={};
    for(const k of keys){const target=net*weights[k],sale=Math.max(0,values[k]-target),buy=Math.max(0,target-values[k]);nextValues[k]=target;nextBasis[k]=basis[k]*(1-sale/values[k])+buy;}
    return {values:nextValues,basis:nextBasis,tax};
  }
  function entrySchedule(s) {
    const start = s.entryMode === 'immediate' ? 0 :
      s.entryDelay + (s.entryAnchor === 'stress' ? 12*(s.shockStart-2027) : 0);
    const months = s.entryMode === 'dca' ? s.entryMonths : 1;
    return {start, months, last:start+months-1};
  }
  function simulate(portfolio,raw) {
    const s=sanitize(raw),keys=Object.keys(portfolio.weights),w=portfolio.weights,a=assets(s);
    const schedule = entrySchedule(s);
    const immediate = s.entryMode === 'immediate';
    let cash = immediate ? 0 : s.initial;
    let installment = 0;
    let entryPurchases = immediate ? s.initial : 0;
    const monthlyCashRate = Math.expm1(Math.log1p(s.cashYield/100)/12);
    const cashTaxRate = s.taxMode === 'roth' ? 0 : (s.fedOrd+s.ny+s.niit)/100;
    let values=Object.fromEntries(keys.map(k=>[k,(immediate?s.initial:0)*w[k]])),basis={...values};
    function invest(amount) {
      for (const k of keys) {values[k]+=amount*w[k];basis[k]+=amount*w[k];}
    }
    let taxes=0,distributionsTax=0,salesTax=0,contributions=0,inflation=1,index=1,peak=1,drawdown=0;
    const gainsRate=s.taxMode==='roth'?0:(s.fedGains+s.ny+s.niit)/100;
    const sum=o=>Object.values(o).reduce((a,b)=>a+b,0),years=[];
    const point=(year,annualTax=0,rebalanced=false)=>({year,cash,entryPurchases,nominal:cash+sum(values),real:(cash+sum(values))/inflation,taxes,annualTax,distributionsTax,salesTax,contributions,basis:cash+sum(basis),unrealized:sum(values)-sum(basis),liquidationTax:keys.reduce((a,k)=>a+Math.max(0,values[k]-basis[k])*gainsRate,0),sleeves:{...values},sleeveBasis:{...basis},rebalanced,drawdown});
    const points=[point(2026)];
    for(let t=1;t<=s.horizon;t++) {
      const beforeTax=taxes;
      const factors=Object.fromEntries(keys.map(k=>[k,Math.pow(1+annualReturn(k,t,s),1/12)]));
      for(let m=0;m<12;m++) {
        const month = (t-1)*12+m;
        if (!immediate && month >= schedule.start && month <= schedule.last) {
          if (month === schedule.start) installment = cash/schedule.months;
          const buy = month === schedule.last ? cash : Math.min(installment,cash);
          invest(buy); cash -= buy; entryPurchases += buy;
        }
        const begin=cash+sum(values);
        const interest = cash*monthlyCashRate, cashTax=interest*cashTaxRate;
        cash += interest-cashTax; taxes += cashTax; distributionsTax += cashTax;
        for(const k of keys){const dist=values[k]*a[k].yield/12,tax=dist*taxRate(k,s);values[k]=values[k]*factors[k]-tax;basis[k]+=dist-tax;taxes+=tax;distributionsTax+=tax;}
        index*=(cash+sum(values))/begin;peak=Math.max(peak,index);drawdown=Math.min(drawdown,index/peak-1);
        if (month < schedule.start) cash += s.monthly;
        else invest(s.monthly);
        contributions+=s.monthly;
      }
      const total=sum(values),drift=total>0?Math.max(...keys.map(k=>Math.abs(values[k]/total-w[k]))):0;
      const doRebalance=total>0&&keys.length>1&&(s.rebalance==='annual'||(s.rebalance==='threshold5'&&drift>=.05));
      if(doRebalance){const b=rebalance(values,basis,w,gainsRate);values=b.values;basis=b.basis;taxes+=b.tax;salesTax+=b.tax;index*=(cash+sum(values))/(cash+total);peak=Math.max(peak,index);drawdown=Math.min(drawdown,index/peak-1);years.push(2026+t);}
      inflation*=1+inflationForYear(t,s);
      points.push(point(2026+t,taxes-beforeTax,doRebalance));
    }
    return {points,end:points.at(-1),shockEnd:points[Math.min(s.horizon,s.shockTrough-2026)],stressComplete:s.shockTrough<=2026+s.horizon,rebalanceYears:years,maxDrawdown:drawdown};
  }
  return {REGIMES,BONDS,ASSETS,PORTFOLIOS,DEFAULTS,sanitize,portfolios,assets,shockWeights,inflationForYear,forward,bondDecomposition,annualReturn,taxRate,rebalance,entrySchedule,simulate};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=PortfolioEngine;
