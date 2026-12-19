const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)],fmt=n=>{const v=Number(n||0);return '₦'+v.toLocaleString(undefined,{minimumFractionDigits:Number.isInteger(v)?0:2,maximumFractionDigits:2})};
const fmt2=n=>'₦'+Number(n||0).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2});
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const STATUS={delivered:'✓ Delivered',awaiting_payment:'⏳ Awaiting payment',paid:'Paid — processing',processing:'Processing…',created:'Created',failed:'✗ Failed',refund_initiated:'↩ Refund initiated',refunded:'↩ Refunded',needs_review:'Under review'};
const statusLabel=s=>STATUS[s]||esc(s);
const BALCODE={MTN:'*323*4#',Airtel:'*323#',T2:'*228#',Glo:'*323#'};
let mode='login',net='MTN',kind='data',pay='wallet',plan=null,showBal=true,fam=[{name:'',phone:'',network:'MTN',pct:50},{name:'',phone:'',network:'Glo',pct:50}];
let modalAction=null;const modal=(t,onOk)=>{const msg=String(t||'').trim();if(!msg)return;modalAction=onOk||null;$('#modalText').textContent=msg;$('#modalOk').textContent=onOk?'Confirm':'OK';$('#modalCancel').hidden=!onOk;$('#modal').hidden=false};
$('#modalOk').onclick=()=>{const a=modalAction;modalAction=null;$('#modal').hidden=true;if(a)a()};$('#modalCancel').onclick=()=>{modalAction=null;$('#modal').hidden=true;buyMsg('Cancelled — nothing was charged.')};
function buyMsg(t){const el=$('#buyMsg');if(el)el.textContent=t||''}
document.addEventListener('click',e=>{if(e.target.classList.contains('info'))modal(e.target.dataset.info)});
function setMode(m){mode=m;$('#tabLogin').classList.toggle('on',m==='login');$('#tabSignup').classList.toggle('on',m==='signup');$('#nameWrap').hidden=m==='login';$('#authBtn').textContent=m==='login'?'Log in':'Create account'}
$('#tabLogin').onclick=()=>setMode('login');$('#tabSignup').onclick=()=>setMode('signup');
function showApp(u){$('#hello').textContent='Hi, '+(u&&u.name?u.name:'there');$('#auth').hidden=true;$('#app').hidden=false;$('#modal').hidden=true;render()}
$('#authForm').onsubmit=async e=>{e.preventDefault();$('#authMsg').textContent='';
 if(mode==='signup'&&$('#name').value.trim().length<2){$('#authMsg').textContent='Enter your name to create account.';return}
 const btn=$('#authBtn');btn.disabled=true;
 try{const u=mode==='login'?await Api.login($('#id').value.trim(),$('#pw').value):await Api.signup($('#name').value.trim(),$('#id').value.trim(),$('#pw').value);
 showApp(u)}catch(err){$('#authMsg').textContent=err.message||'Something went wrong. Try again.'}finally{btn.disabled=false}};
$('#forgot').onclick=async()=>{const id=($('#recId')?$('#recId').value:$('#id').value).trim()||$('#id').value.trim();
 $('#otpForm').hidden=false;if($('#recId'))$('#recId').value=id;
 if(!id){$('#authMsg').textContent='Enter your phone or email below, then tap Send recovery code.';if($('#recId'))$('#recId').focus();return}
 try{await Api.requestReset(id);$('#authMsg').textContent='If that account exists, a recovery code was sent to '+id+'. Enter it below.'}
 catch(e){$('#authMsg').textContent=e.message||'Could not send code. Try again.'}};
const sendRec=$('#sendRec');if(sendRec)sendRec.onclick=()=>$('#forgot').click();
$('#otpForm').onsubmit=async e=>{e.preventDefault();try{await Api.reset(($('#recId')?$('#recId').value:$('#id').value),$('#otp').value,$('#newpw').value);modal('Password reset. Log in with new password.');$('#otpForm').hidden=true}catch(err){modal(err.message)}};
$('#logout').onclick=async()=>{await Api.logout();$('#app').hidden=true;$('#auth').hidden=false;
 $('#pw').value='';setMode('login');$('#authMsg').textContent='Logged out. Log in again to continue.';$('#id').focus()};
$$('#nav button').forEach(b=>b.onclick=()=>{$$('#nav button').forEach(x=>x.classList.toggle('on',x===b));$$('.page').forEach(p=>p.classList.toggle('on',p.dataset.page===b.dataset.p))});
function renderWallet(){const w=Api.wallet();$('#bal').textContent=showBal?fmt(w.balance):'₦••••';
 $('#coins').textContent=showBal?w.coins+' coins · '+fmt2(w.coins/20)+' value':'•••• coins';
 $('#eye').setAttribute('aria-pressed',String(showBal));
 const r=Api.rewards&&Api.rewards();const streak=r&&r.checkin?` · streak ${r.checkin.streak_days||0} day(s)${r.checkin.checked_in_today?' · checked in today':''}`:'';
 $('#rew').innerHTML=`<b>${esc(w.coins)} coins = ${fmt2(w.coins/20)}</b><p class="muted">${w.cumulative>=10000?'Check-in unlocked':'Check-in unlocks at ₦10,000'} · cumulative ${fmt(w.cumulative)} / ₦10,000${esc(streak)}<br>Redeem at 1,000 coins = ₦50 (${Math.min(w.coins,1000)}/1,000)</p><progress max="10000" value="${Math.min(w.cumulative,10000)}" style="width:100%"></progress>`}
$('#eye').onclick=()=>{showBal=!showBal;renderWallet()};
$('#topup').onclick=()=>{const amt=+($('#topupAmt')?$('#topupAmt').value:1000);
 modal(`Fund wallet with ${fmt(amt)}${Api.mode==='live'?' (test mode — no real money)':' (demo)'}?`,async()=>{
  const btn=$('#topup');btn.disabled=true;
  try{await Api.topup(amt);renderWallet();modal(fmt(amt)+' added to wallet.')}
  catch(e){modal(e.message||'Top-up failed. Check wallet before retrying.')}finally{btn.disabled=false}})};
const netLabel=n=>n==='T2'?'9mobile':n;
const NET_LOGO={MTN:'assets/net-mtn.svg',Airtel:'assets/net-airtel.svg',T2:'assets/net-t2.svg',Glo:'assets/net-glo.svg'};
function renderNets(){$('#nets').innerHTML=['MTN','Airtel','T2','Glo'].map(n=>`<button data-n="${n}" class="${n===net?'on':''}" aria-pressed="${n===net}"><img src="${NET_LOGO[n]}" alt="" aria-hidden="true" loading="lazy"><span>${esc(netLabel(n))}</span>${n==='Glo'?'<small>no cashback</small>':''}</button>`).join('');
 $$('#nets button').forEach(b=>b.onclick=()=>{net=b.dataset.n;buyMsg('');renderNets();renderPlans();updatePorted()})}
const NET_SLUG={MTN:'mtn',Airtel:'airtel',T2:'t2',Glo:'glo'};
function customAirtimePlan(){const el=$('#airtimeAmt');if(!el||kind!=='airtime')return null;
 const v=el.value.trim();if(!v)return null;const amt=Number(v);
 if(!Number.isInteger(amt)||amt<50||amt>10000)return {invalid:true};
 return {id:NET_SLUG[net]+'-airtime-custom-'+amt,label:'₦'+amt.toLocaleString(),sub:'Airtime',price:amt}}
function renderPlans(){const box=$('#customAirtime');if(box)box.hidden=kind!=='airtime';
 const ps=Api.plans(net,kind);const custom=customAirtimePlan();
 plan=custom?(custom.invalid?null:custom):(ps.find(p=>plan&&p.id===plan.id)||(kind==='data'?ps[0]:null)||null);
 if(!ps.length){$('#plans').innerHTML='<p class="muted">No plans loaded for '+esc(net)+' yet. Check connection and reopen.</p>';$('#cashback').textContent='';return}
 $('#plans').innerHTML=ps.map((p,i)=>`<button class="plan ${plan&&p.id===plan.id?'on':''}" data-i="${i}"><b>${esc(p.label)}</b><span>${esc(p.sub)}</span><br>${fmt(p.price)}</button>`).join('');
 $$('.plan').forEach(b=>b.onclick=()=>{const ai=$('#airtimeAmt');if(ai)ai.value='';plan=ps[+b.dataset.i];$$('.plan').forEach(x=>x.classList.toggle('on',x===b));cash();buyMsg('Selected '+plan.label+' '+netLabel(net)+' — '+fmt(plan.price))});cash()}
function cash(){const pw=$('#payWallet'),pc=$('#payCard');
 if(pw)pw.textContent=net==='Glo'?'Wallet · no cashback':'Wallet · 1% back';
 if(pc)pc.textContent=net==='Glo'?'Card/Transfer · no cashback':'Card/Transfer · 0.5% back';
 const ca=customAirtimePlan();if(ca&&ca.invalid){$('#cashback').textContent='Airtime amount must be ₦50–₦10,000.';return}
 if(!plan){$('#cashback').textContent=kind==='airtime'?'Pick an amount or type your own (₦50–₦10,000).':'';return}
 const r=net==='Glo'?0:pay==='wallet'?.01:.005;
 $('#cashback').textContent=net==='Glo'?'Glo: no cashback on wallet or card':`Cashback ${fmt2(plan.price*r)} (${pay==='wallet'?'1% wallet':'0.5% card/transfer'}) on delivery · balance code ${BALCODE[net]||''}`}
$$('#kind button').forEach(b=>b.onclick=()=>{kind=b.dataset.k;buyMsg('');$$('#kind button').forEach(x=>x.classList.toggle('on',x===b));renderPlans()});
$$('#pay button').forEach(b=>b.onclick=()=>{pay=b.dataset.p;buyMsg('');$$('#pay button').forEach(x=>x.classList.toggle('on',x===b));cash()});
const PREFIX={};[['MTN','0703 0706 0803 0806 0810 0813 0814 0816 0903 0906 0913 0916'],['Airtel','0701 0708 0802 0808 0812 0901 0902 0904 0907 0912'],['Glo','0705 0805 0807 0811 0815 0905 0915'],['T2','0809 0817 0818 0908 0909']].forEach(([n,ps])=>ps.split(' ').forEach(p=>PREFIX[p]=n));
function updatePorted(){const v=$('#phone').value.replace(/\D/g,'');
 if(!v){$('#ported').textContent='';return}
 const local=v.startsWith('234')?'0'+v.slice(3):v;const d=PREFIX[local.slice(0,4)];
 $('#ported').textContent=d&&d!==net?`This number looks like ${netLabel(d)}. Ported? You can still buy ${netLabel(net)} — we warn, never block.`:d?`Detected: ${netLabel(d)}`:''}
$('#phone').oninput=()=>{buyMsg('');updatePorted()};
const airtimeAmtEl=$('#airtimeAmt');if(airtimeAmtEl)airtimeAmtEl.oninput=()=>{buyMsg('');renderPlans()};
function validPhone(v){const d=v.replace(/\D/g,'');return /^0[789][01]\d{8}$/.test(d)||/^234[789][01]\d{8}$/.test(d)}
$('#buy').onclick=async()=>{try{
 const phone=$('#phone').value.trim();
 const custom=customAirtimePlan();
 if(custom&&custom.invalid){buyMsg('Airtime amount must be ₦50–₦10,000.');$('#airtimeAmt').focus();return modal('Airtime amount must be between ₦50 and ₦10,000.')}
 if(!plan){buyMsg('No plan selected — pick a plan above first.');return modal('No plan selected. Pick a plan above, then tap Buy now.')}
 if(!validPhone(phone)){buyMsg('Enter a valid Nigerian phone number, e.g. 0803 123 4567.');$('#phone').focus();return modal('Enter a valid Nigerian phone number, e.g. 0803 123 4567.')}
 if(pay==='wallet'&&Api.wallet().balance<plan.price){const m=`Wallet balance ${fmt(Api.wallet().balance)} is not enough for ${fmt(plan.price)}. Tap Fund wallet, or choose Card/Transfer.`;buyMsg(m);return modal(m)}
 updatePorted();
 let confirmText=`Buy ${plan.label} ${netLabel(net)} for ${phone} — ${fmt(plan.price)} via ${pay==='wallet'?'wallet':'card/transfer'}?`;
 try{const q=await Api.quote(net,plan,phone,pay);if(q)confirmText=`Buy ${plan.label} ${netLabel(net)} for ${phone} — ${fmt(q.price_kobo/100)} via ${pay==='wallet'?'wallet':'card/transfer'}? Cashback ${fmt((q.cashback_kobo||0)/100)} on delivery.`}catch(e){}
 modal(confirmText,async()=>{
  const btn=$('#buy');btn.disabled=true;btn.textContent='Processing…';buyMsg('Processing — do not tap again…');
  try{const o=await Api.buy(net,plan,phone,pay);buyMsg('✓ '+statusLabel(o.status)+' — '+o.ref);render();showReceipt(o);$$('#nav button')[1].click()}
  catch(e){const m=(e&&e.message)||'Purchase failed. Check Orders before retrying.';buyMsg('✗ '+m);modal(m)}
  finally{btn.disabled=false;btn.textContent='Buy now'}});
 }catch(e){const m=(e&&e.message)||'Something went wrong. Try again.';buyMsg('✗ '+m);modal(m)}};
function orderRow(o){return `<button class="row" data-ref="${esc(o.ref)}"><span><b>${esc(netLabel(o.network))} ${esc(o.plan)}</b><br><small>${esc(o.phone)} · ${esc(o.at)}</small></span><span>${fmt(o.amount)}<br><small>${statusLabel(o.status)}</small></span></button>`}
function renderOrders(){const empty='<p class="muted">No orders yet. Your purchases will show here.</p>';
 $('#orders').innerHTML=Api.orders().length?Api.orders().map(orderRow).join(''):empty;
 $('#recent').innerHTML=Api.orders().length?Api.orders().slice(0,3).map(orderRow).join(''):empty;
 $$('[data-ref]').forEach(b=>b.onclick=()=>{showReceipt(Api.orders().find(o=>o.ref===b.dataset.ref));$$('#nav button')[1].click()})}
function showReceipt(o){if(!o)return;const final=o.status==='delivered'?'Delivered':o.status==='refunded'?'Refunded':o.status==='refund_initiated'?'Refund initiated':o.status==='failed'?'Failed':'In progress';
 const steps=[['Paid',!['created','awaiting_payment'].includes(o.status)],['Processing',['processing','delivered','refund_initiated','refunded'].includes(o.status)],[final,['delivered','refunded','refund_initiated','failed'].includes(o.status)]];
 $('#receipt').innerHTML=`<div class="receipt"><img src="assets/logo.svg" alt="OmooData"><h3 style="text-align:center">OmooData</h3><p style="text-align:center">Data sharp-sharp, refund sharp-sharp.</p>
 <div class="tracker">${steps.map(([s,done])=>`<span class="${done?'done':''}"><i></i>${esc(s)}</span>`).join('')}</div>
 <p>Ref: ${esc(o.ref)}<br>${esc(netLabel(o.network))} · ${esc(o.plan)}<br>To: ${esc(o.phone)}<br>Amount: ${fmt(o.amount)}<br>Cashback: ${fmt2(o.cashback)}<br>Balance code: ${esc(BALCODE[o.network]||'*323#')}</p>
 <span class="stamp">${esc(final.toUpperCase())}</span><button class="primary" id="printReceipt">Share receipt</button></div>`;
 const pr=$('#printReceipt');if(pr)pr.onclick=async()=>{const text=`OmooData ${o.ref}: ${netLabel(o.network)} ${o.plan} to ${o.phone}, ${fmt(o.amount)}, cashback ${fmt2(o.cashback)}, ${final}. Balance code ${BALCODE[o.network]||''}`;
  pr.disabled=true;pr.textContent='Sharing…';
  const download=()=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type:'text/plain'}));a.download='omoodata-'+o.ref+'.txt';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);modal('Receipt downloaded.')};
  try{if(navigator.share){await Promise.race([navigator.share({title:'OmooData receipt',text}),new Promise((_,rej)=>setTimeout(()=>rej(new Error('timeout')),8000))])}
   else download()}
  catch(e){if(e&&e.name!=='AbortError')download()}
  finally{pr.disabled=false;pr.textContent='Share receipt'}}}
function renderFam(){$('#famMembers').innerHTML=fam.map((m,i)=>`<div class="fam"><label>Name<input data-f="${i}" data-k="name" value="${esc(m.name)}"></label><label>Phone<input data-f="${i}" data-k="phone" value="${esc(m.phone||'')}"></label>
 <label>Network<select data-f="${i}" data-k="network">${['MTN','Airtel','T2','Glo'].map(n=>`<option value="${n}" ${n===m.network?'selected':''}>${netLabel(n)}</option>`).join('')}</select></label>
 <label>%<input type="number" min="1" max="100" data-f="${i}" data-k="pct" value="${esc(m.pct)}"></label><button class="link" data-rm="${i}" aria-label="Remove member">Remove</button></div>`).join('');
 $$('[data-f]').forEach(el=>el.onchange=()=>{fam[+el.dataset.f][el.dataset.k]=el.dataset.k==='pct'?+el.value:el.value;$('#famOut').innerHTML=''});
 $$('[data-rm]').forEach(b=>b.onclick=()=>{fam.splice(+b.dataset.rm,1);renderFam();$('#famOut').innerHTML=''})}
$('#famAdd').onclick=()=>{fam.push({name:'',phone:'',network:'MTN',pct:0});renderFam()};
let famLoaded=false;
async function loadFamily(){if(famLoaded||Api.mode!=='live')return;famLoaded=true;
 try{const cs=await Api.familyCircles();if(cs&&cs[0]&&cs[0].members&&cs[0].members.length){
  const NETN={MTN:'MTN',AIRTEL:'Airtel',T2:'T2',GLO:'Glo'};
  fam=cs[0].members.map(m=>({name:m.name,phone:m.phone,network:NETN[m.network]||m.network,pct:m.percent}));renderFam()}}catch(e){}}
$('#famQuote').onclick=async()=>{const totalPct=fam.reduce((a,m)=>a+m.pct,0);
 if(totalPct!==100)return modal('Percentages must total 100%. Now: '+totalPct+'%');
 if(fam.some(m=>!m.name.trim()||!validPhone(m.phone)||!(m.pct>0&&m.pct<=100)))return modal('Check family members: name, valid phone, % between 1 and 100.');
 if(new Set(fam.map(m=>m.phone.replace(/\D/g,''))).size!==fam.length)return modal('Family phones must be different.');
 const totalGb=+$('#famTotal').value;if(!(totalGb>0))return modal('Enter total data above 0 GB.');
 const btn=$('#famQuote');btn.disabled=true;
 let q;try{q=await Api.familyQuote(totalGb,fam)}catch(e){btn.disabled=false;return modal(e.message)}btn.disabled=false;
 const sum=q.reduce((a,m)=>a+m.price,0);
 $('#famOut').innerHTML=q.map(m=>`<div class="row"><span><b>${esc(m.name)}</b> · ${esc(netLabel(m.network))}<br><small>${esc(m.pct)}% of ${esc(totalGb)}GB = ${esc(m.targetGb||m.gb)}GB target → gets ${esc(m.deliveredGb||m.gb)}GB (${esc(m.plan)})</small></span><span>${fmt(m.price)}<br><small>cashback ${fmt2(m.cashback)}</small></span></div>`).join('')
 +`<p><b>Total ${fmt(sum)}</b> from wallet · delivered ${esc(q[0]&&q[0].totalDeliveredGb||'')}GB · cashback ${fmt2(q.reduce((a,m)=>a+m.cashback,0))} (Glo excluded). Closest official plans, so delivered may differ from target.</p><button class="primary" id="famGift">Gift all — ${fmt(sum)}</button>`};
document.addEventListener('click',async e=>{if(e.target.id==='famGift'&&!e.target.disabled){e.target.disabled=true;
 try{const g=await Api.familyGift();render();
  modal(!g?'Demo: family gifts sent (mock).':g.status==='partial'&&!(g.order_ids&&g.order_ids.length)?'Family gift could not go through right now — no money was spent. Please try again later or contact support.':g.status==='partial'?'Some family gifts went through; check Orders. Leftover: '+fmt((g.leftover_credited_kobo||0)/100):'Family gifts sent. Leftover returned: '+fmt((g.leftover_credited_kobo||0)/100))}
 catch(err){modal(err.message);e.target.disabled=false}}});
$('#checkin').onclick=async e=>{e.target.disabled=true;try{modal('Checked in! Coins: '+await Api.checkin());renderWallet()}catch(e){modal(e.message)}finally{e.target.disabled=false}};
$('#redeem').onclick=async e=>{e.target.disabled=true;try{await Api.redeem();renderWallet();modal('₦50 added to wallet.')}catch(e){modal(e.message)}};
function markTheme(){$$('#themes button').forEach(b=>{const on=b.dataset.t===document.body.dataset.theme;b.classList.toggle('on',on);b.setAttribute('aria-pressed',String(on))})}
$$('#themes button').forEach(b=>b.onclick=()=>{document.body.dataset.theme=b.dataset.t;localStorage.theme=b.dataset.t;markTheme()});
$('#lang').value=localStorage.lang||'English';$('#langNote').textContent=(localStorage.lang||'English')+' saved. Full translations at launch; UI stays English for now.';$('#lang').onchange=e=>{localStorage.lang=e.target.value;$('#langNote').textContent=e.target.value+' saved. Full translations at launch; UI stays English for now.'};
$('#supportBtn').onclick=()=>$('#support').hidden=!$('#support').hidden;
const sc=$('#supportClose');if(sc)sc.onclick=()=>$('#support').hidden=true;
const ss=$('#settingsSupport');if(ss)ss.onclick=()=>$('#support').hidden=false;
$('#supportForm').onsubmit=async e=>{e.preventDefault();const v=$('#supportIn').value.trim();if(!v){$('#supportLog').innerHTML+='<p class="muted">Write a message first, then tap Send.</p>';$('#supportIn').focus();return}
 const btn=e.target.querySelector('button');btn.disabled=true;
 try{await Api.support(v);$('#supportLog').innerHTML+=`<p><b>You:</b> ${esc(v)}</p><p class="muted">OmooData: Thanks — human support 7am–10pm WAT. Tracker/refunds run 24/7.</p>`;$('#supportIn').value=''}
 catch(err){$('#supportLog').innerHTML+=`<p class="muted">Could not send: ${esc(err.message||'try again')}</p>`}
 finally{btn.disabled=false;$('#supportLog').scrollTop=1e9}};
document.body.dataset.theme=localStorage.theme||'bright';markTheme();
document.addEventListener('keydown',e=>{if(e.key==='Escape'){$('#modal').hidden=true;modalAction=null;$('#support').hidden=true}});
function renderBen(){const el=$('#benList');if(!el)return;const bs=Api.beneficiaries?Api.beneficiaries():[];
 el.innerHTML=bs.length?bs.map(b=>`<button class="chipbtn" data-ben="${esc(b.phone)}" data-bennet="${esc(b.network)}">${esc(b.label)} · ${esc(b.phone)}</button>`).join(''):'';
 $$('[data-ben]').forEach(x=>x.onclick=()=>{$('#phone').value=x.dataset.ben;updatePorted()})}
function render(){renderWallet();renderNets();renderPlans();renderOrders();renderFam();renderBen();updatePorted();loadFamily()}

$('#modeLabel').textContent=Api.mode==='live'?'Connecting to backend (test mode)…':'Demo — mock data, no real money';
if(Api.mode==='live')fetch('/v1/health').then(r=>{if(r.ok)$('#modeLabel').textContent='Connected to backend (test mode — no real money)'}).catch(()=>{$('#modeLabel').textContent='Backend unreachable — check connection.'});
(async()=>{try{const u=await Api.restore();if(u)showApp(u)}catch(e){}})();
