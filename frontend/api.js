// OmooData API layer — MOCK now, swap to backend /v1 later.
// To go live: set MODE='live', BASE='https://api.omoodata.com/v1'.
// Endpoint shapes mirror backend: /auth/signup|login, /catalogue/plans,
// /orders, /wallet, /rewards, /family/quote. Money in kobo in live mode.
const Api=(()=>{const MODE='mock',BASE='/v1';let user=null,walletKobo=250000,coins=820,cumulativeKobo=850000,orders=[
 {ref:'OMD-1003',network:'MTN',plan:'5GB · 30 days',phone:'0803•••4567',amount:1799,status:'delivered',cashback:18,at:'Today 09:14'},
 {ref:'OMD-1002',network:'Airtel',plan:'1GB · 30 days',phone:'0803•••4567',amount:399,status:'delivered',cashback:2,at:'Yesterday'},
 {ref:'OMD-1001',network:'Glo',plan:'1GB · 30 days',phone:'0705•••2210',amount:399,status:'refunded',cashback:0,at:'Mon'}];
const PLANS={MTN:[['1GB',30,415],['2GB',30,830],['5GB',30,1799],['10GB',30,3590]],Airtel:[['1GB',30,399],['2GB',30,798],['5GB',30,1995],['10GB',30,3990]],T2:[['1GB',30,399],['2GB',30,750],['5GB',30,1800],['10GB',30,3400]],Glo:[['1GB',30,399],['2GB',30,798],['5GB',30,1995],['10GB',30,3990]]};
const AIR=[100,200,500,1000];const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function live(path,opt={}){const r=await fetch(BASE+path,{headers:{'content-type':'application/json',authorization:'Bearer '+(localStorage.token||'')},...opt});if(!r.ok)throw new Error((await r.json()).error?.message||r.status);return r.json()}
return{mode:MODE,
async signup(name,id,pw){if(MODE==='live')return live('/auth/signup',{method:'POST',body:JSON.stringify({name,phone:id,password:pw})});await wait(300);user={name:name||'Ahmed'};return user},
async login(id,pw){if(MODE==='live')return live('/auth/login',{method:'POST',body:JSON.stringify({phone:id,password:pw})});await wait(300);user={name:'Ahmed'};return user},
async reset(otp,pw){await wait(200);if(otp!=='123456')throw new Error('Wrong code (demo: 123456)');return true},
plans(net,kind){return kind==='airtime'?AIR.map(a=>({label:'₦'+a,sub:'Airtime',price:a})):PLANS[net].map(p=>({label:p[0],sub:p[1]+' days',price:p[2]}))},
wallet(){return{balance:walletKobo/100,coins,cumulative:cumulativeKobo/100}},
async topup(n){walletKobo+=n*100;return this.wallet()},
async buy(net,plan,phone,pay){await wait(700);const rate=net==='Glo'?0:pay==='wallet'?.01:.005,cashback=Math.round(plan.price*rate);
 if(pay==='wallet'){if(walletKobo<plan.price*100)throw new Error('Wallet balance too low — fund wallet or pay by card/transfer');walletKobo-=plan.price*100}
 const o={ref:'OMD-'+Math.floor(1000+Math.random()*9000),network:net,plan:plan.label+' · '+plan.sub,phone,amount:plan.price,status:'delivered',cashback,at:'Just now'};orders.unshift(o);coins+=cashback*20;cumulativeKobo+=plan.price*100;return o},
orders(){return orders},
async checkin(){if(cumulativeKobo<1000000)throw new Error('Check-in unlocks after ₦10,000 purchases. You are at ₦'+(cumulativeKobo/100).toLocaleString());coins+=10;return coins},
async redeem(){if(coins<1000)throw new Error('Need 1,000 coins. You have '+coins);coins-=1000;walletKobo+=5000;return this.wallet()},
familyQuote(total,members){return members.map(m=>{const gb=total*m.pct/100;const opts=PLANS[m.network];let best=opts[0];opts.forEach(p=>{if(Math.abs(parseFloat(p[0])-gb)<Math.abs(parseFloat(best[0])-gb))best=p});
 return{...m,gb:gb.toFixed(1),plan:best[0],price:best[2],cashback:m.network==='Glo'?0:Math.round(best[2]*.01)}})}
}})();
