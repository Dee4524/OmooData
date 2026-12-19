const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)],fmt=n=>'₦'+n.toLocaleString();
let mode='login',net='MTN',kind='data',pay='wallet',plan=null,showBal=true,fam=[{name:'Mum',phone:'08031234567',network:'MTN',pct:40},{name:'Brother',phone:'08021234567',network:'Airtel',pct:30},{name:'Sister',phone:'08051234567',network:'Glo',pct:30}];
let modalAction=null;const modal=(t,onOk)=>{const msg=String(t||'').trim();if(!msg)return;modalAction=onOk||null;$('#modalText').textContent=msg;$('#modalOk').textContent=onOk?'Confirm':'OK';$('#modalCancel').hidden=!onOk;$('#modal').hidden=false};
$('#modalOk').onclick=()=>{const a=modalAction;modalAction=null;$('#modal').hidden=true;if(a)a()};$('#modalCancel').onclick=()=>{modalAction=null;$('#modal').hidden=true;buyMsg('Cancelled — nothing was charged.')};
function buyMsg(t){const el=$('#buyMsg');if(el)el.textContent=t||''}
document.addEventListener('click',e=>{if(e.target.classList.contains('info'))modal(e.target.dataset.info)});
function setMode(m){mode=m;$('#tabLogin').classList.toggle('on',m==='login');$('#tabSignup').classList.toggle('on',m==='signup');$('#nameWrap').hidden=m==='login';$('#authBtn').textContent=m==='login'?'Log in':'Create account'}
$('#tabLogin').onclick=()=>setMode('login');$('#tabSignup').onclick=()=>setMode('signup');
function showApp(u){$('#hello').textContent='Hi, '+(u&&u.name?u.name:'there');$('#auth').hidden=true;$('#app').hidden=false;$('#modal').hidden=true;render()}
$('#authForm').onsubmit=async e=>{e.preventDefault();$('#authMsg').textContent='';try{const u=mode==='login'?await Api.login($('#id').value,$('#pw').value):await Api.signup($('#name').value,$('#id').value,$('#pw').value);
 showApp(u)}catch(err){$('#authMsg').textContent=err.message||'Something went wrong. Try again.'}};
$('#forgot').onclick=async()=>{$('#otpForm').hidden=!$('#otpForm').hidden;try{await Api.requestReset($('#id').value)}catch(e){}$('#authMsg').textContent='Recovery code sent. OTP is only for password recovery.'};
$('#otpForm').onsubmit=async e=>{e.preventDefault();try{await Api.reset($('#id').value,$('#otp').value,$('#newpw').value);modal('Password reset. Log in with new password.');$('#otpForm').hidden=true}catch(err){modal(err.message)}};
$('#logout').onclick=async()=>{await Api.logout();location.reload()};
$$('#nav button').forEach(b=>b.onclick=()=>{$$('#nav button').forEach(x=>x.classList.toggle('on',x===b));$$('.page').forEach(p=>p.classList.toggle('on',p.dataset.page===b.dataset.p))});
function renderWallet(){const w=Api.wallet();$('#bal').textContent=showBal?fmt(w.balance):'₦••••';$('#coins').textContent=w.coins+' coins · '+fmt(w.coins/20)+' value';
 $('#rew').innerHTML=`<b>${w.coins} coins</b><p class="muted">Cumulative purchases ${fmt(w.cumulative)} / ₦10,000 check-in unlock</p><progress max="10000" value="${Math.min(w.cumulative,10000)}" style="width:100%"></progress>`}
$('#eye').onclick=()=>{showBal=!showBal;renderWallet()};
$('#topup').onclick=async()=>{await Api.topup(1000);renderWallet();modal('₦1,000 added'+(Api.mode==='live'?' (test-mode gateway).':' (demo).'))};
function renderNets(){$('#nets').innerHTML=['MTN','Airtel','T2','Glo'].map(n=>`<button data-n="${n}" class="${n===net?'on':''}">${n}${n==='Glo'?'<br><small>no cashback</small>':''}</button>`).join('');
 $$('#nets button').forEach(b=>b.onclick=()=>{net=b.dataset.n;renderNets();renderPlans();updatePorted()})}
function renderPlans(){const ps=Api.plans(net,kind);plan=ps.find(p=>plan&&p.id===plan.id)||ps[0]||null;
 if(!ps.length){$('#plans').innerHTML='<p class="muted">No plans loaded for '+net+' yet. Check connection and reopen.</p>';$('#cashback').textContent='';return}
 $('#plans').innerHTML=ps.map((p,i)=>`<button class="plan ${plan&&p.id===plan.id?'on':''}" data-i="${i}"><b>${p.label}</b><span>${p.sub}</span><br>${fmt(p.price)}</button>`).join('');
 $$('.plan').forEach(b=>b.onclick=()=>{plan=ps[+b.dataset.i];$$('.plan').forEach(x=>x.classList.toggle('on',x===b));cash();buyMsg('Selected '+plan.label+' '+net+' — '+fmt(plan.price))});cash()}
function cash(){if(!plan)return;const r=net==='Glo'?0:pay==='wallet'?.01:.005;$('#cashback').textContent=net==='Glo'?'Glo: no cashback':`Cashback ${fmt(Math.round(plan.price*r))} (${pay==='wallet'?'1% wallet':'0.5% card/transfer'}) on delivery`}
$$('#kind button').forEach(b=>b.onclick=()=>{kind=b.dataset.k;$$('#kind button').forEach(x=>x.classList.toggle('on',x===b));renderPlans()});
$$('#pay button').forEach(b=>b.onclick=()=>{pay=b.dataset.p;$$('#pay button').forEach(x=>x.classList.toggle('on',x===b));cash()});
const PREFIX={'0803':'MTN','0806':'MTN','0703':'MTN','0802':'Airtel','0808':'Airtel','0701':'Airtel','0805':'Glo','0807':'Glo','0705':'Glo','0809':'T2','0817':'T2'};
function updatePorted(){const v=$('#phone').value.replace(/\D/g,'');const local=v.startsWith('234')?'0'+v.slice(3):v;const d=PREFIX[local.slice(0,4)];
 $('#ported').textContent=d&&d!==net?`This number looks like ${d}. Ported? You can still buy ${net} — we warn, never block.`:d?`Detected: ${d}`:''}
$('#phone').oninput=updatePorted;
function validPhone(v){const d=v.replace(/\D/g,'');return /^0[789][01]\d{8}$/.test(d)||/^234[789][01]\d{8}$/.test(d)}
$('#buy').onclick=()=>{try{
 const phone=$('#phone').value.trim();
 if(!plan){buyMsg('No plan selected — pick a plan above first.');return modal('No plan selected. Pick a plan above, then tap Buy now.')}
 if(!validPhone(phone)){buyMsg('Enter a valid Nigerian phone number, e.g. 0803 123 4567.');$('#phone').focus();return modal('Enter a valid Nigerian phone number, e.g. 0803 123 4567.')}
 if(pay==='wallet'&&Api.wallet().balance<plan.price){const m=`Wallet balance ${fmt(Api.wallet().balance)} is not enough for ${fmt(plan.price)}. Tap Fund wallet, or choose Card/Transfer.`;buyMsg(m);return modal(m)}
 updatePorted();
 modal(`Buy ${plan.label} ${net} for ${phone} — ${fmt(plan.price)} via ${pay==='wallet'?'wallet':'card/transfer'}?`,async()=>{
  const btn=$('#buy');btn.disabled=true;btn.textContent='Processing…';buyMsg('Processing — do not tap again…');
  try{const o=await Api.buy(net,plan,phone,pay);buyMsg('✓ '+(o.status==='delivered'?'Delivered':'Refund initiated')+' — '+o.ref);render();showReceipt(o);$$('#nav button')[1].click()}
  catch(e){const m=(e&&e.message)||'Purchase failed. Nothing was charged — try again.';buyMsg('✗ '+m);modal(m)}
  finally{btn.disabled=false;btn.textContent='Buy now'}});
 }catch(e){const m=(e&&e.message)||'Something went wrong. Try again.';buyMsg('✗ '+m);modal(m)}};
function orderRow(o){return `<button class="row" data-ref="${o.ref}"><span><b>${o.network} ${o.plan}</b><br><small>${o.phone} · ${o.at}</small></span><span>${fmt(o.amount)}<br><small>${o.status==='delivered'?'✓ Delivered':'↩ Refund initiated'}</small></span></button>`}
function renderOrders(){$('#orders').innerHTML=Api.orders().map(orderRow).join('');$('#recent').innerHTML=Api.orders().slice(0,3).map(orderRow).join('');
 $$('[data-ref]').forEach(b=>b.onclick=()=>{showReceipt(Api.orders().find(o=>o.ref===b.dataset.ref));$$('#nav button')[1].click()})}
function showReceipt(o){const steps=['Paid','Processing',o.status==='delivered'?'Delivered':'Refund initiated'];
 $('#receipt').innerHTML=`<div class="receipt"><img src="assets/logo.svg"><h3 style="text-align:center">OmooData</h3><p style="text-align:center">Data sharp-sharp, refund sharp-sharp.</p>
 <div class="tracker">${steps.map(s=>`<span class="done"><i></i>${s}</span>`).join('')}</div>
 <p>Ref: ${o.ref}<br>${o.network} · ${o.plan}<br>To: ${o.phone}<br>Amount: ${fmt(o.amount)}<br>Cashback: ${fmt(o.cashback)}<br>Balance code: *312#</p>
 <span class="stamp">${o.status==='delivered'?'DELIVERED':'REFUND INITIATED'}</span><button class="primary" id="printReceipt">Download / Share</button></div>`;const pr=$('#printReceipt');if(pr)pr.onclick=()=>window.print()}
function renderFam(){$('#famMembers').innerHTML=fam.map((m,i)=>`<div class="fam"><label>Name<input data-f="${i}" data-k="name" value="${m.name}"></label><label>Phone<input data-f="${i}" data-k="phone" value="${m.phone||''}"></label>
 <label>Network<select data-f="${i}" data-k="network">${['MTN','Airtel','T2','Glo'].map(n=>`<option ${n===m.network?'selected':''}>${n}</option>`).join('')}</select></label>
 <label>%<input type="number" data-f="${i}" data-k="pct" value="${m.pct}"></label></div>`).join('');
 $$('[data-f]').forEach(el=>el.onchange=()=>{fam[+el.dataset.f][el.dataset.k]=el.dataset.k==='pct'?+el.value:el.value})}
$('#famAdd').onclick=()=>{fam.push({name:'Member',phone:'08031234567',network:'MTN',pct:0});renderFam()};
$('#famQuote').onclick=async()=>{const totalPct=fam.reduce((a,m)=>a+m.pct,0);if(totalPct!==100)return modal('Percentages must total 100%. Now: '+totalPct+'%');
 let q;try{q=await Api.familyQuote(+$('#famTotal').value,fam)}catch(e){return modal(e.message)}const sum=q.reduce((a,m)=>a+m.price,0);
 $('#famOut').innerHTML=q.map(m=>`<div class="row"><span><b>${m.name}</b> · ${m.network}<br><small>${m.pct}% ≈ ${m.gb}GB → ${m.plan}</small></span><span>${fmt(m.price)}<br><small>cashback ${fmt(m.cashback)}</small></span></div>`).join('')
 +`<p><b>Total ${fmt(sum)}</b> · cashback ${fmt(q.reduce((a,m)=>a+m.cashback,0))} (Glo excluded). Leftover returns to wallet.</p><button class="primary" id="famGift">Gift all</button>`};
document.addEventListener('click',async e=>{if(e.target.id==='famGift'){try{const g=await Api.familyGift();render();modal(g?'Family gifts sent. Leftover returned to wallet.':'Demo: family gifts sent (mock).')}catch(err){modal(err.message)}}});
$('#checkin').onclick=async()=>{try{modal('Checked in! Coins: '+await Api.checkin());renderWallet()}catch(e){modal(e.message)}};
$('#redeem').onclick=async()=>{try{await Api.redeem();renderWallet();modal('₦50 added to wallet.')}catch(e){modal(e.message)}};
$$('#themes button').forEach(b=>b.onclick=()=>{document.body.dataset.theme=b.dataset.t;localStorage.theme=b.dataset.t});
$('#lang').onchange=e=>modal(e.target.value+': full translation at launch.');
$('#supportBtn').onclick=()=>$('#support').hidden=!$('#support').hidden;
$('#supportForm').onsubmit=async e=>{e.preventDefault();const v=$('#supportIn').value;if(!v)return;try{await Api.support(v)}catch(err){}$('#supportLog').innerHTML+=`<p><b>You:</b> ${v}</p><p class="muted">OmooData: Thanks — human support 7am–10pm WAT. Tracker/refunds run 24/7. </p>`;$('#supportIn').value=''};
document.body.dataset.theme=localStorage.theme||'bright';
function render(){renderWallet();renderNets();renderPlans();renderOrders();renderFam();updatePorted()}

$('#modeLabel').textContent=Api.mode==='live'?'Connected to backend (test mode — no real money)':'Demo — mock data, no real money';
(async()=>{try{const u=await Api.restore();if(u)showApp(u)}catch(e){}})();
