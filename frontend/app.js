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
const PAY_LABEL={wallet:'Wallet',card:'Card',transfer:'Bank transfer'};
const maskPhone=p=>{const d=String(p||'').replace(/\D/g,'');const local=d.startsWith('234')?'0'+d.slice(3):d;
 return local.length>=11?local.slice(0,4)+'•••'+local.slice(-4):String(p||'')};
const lagosDate=o=>{const d=o.raw&&o.raw.created_at?new Date(o.raw.created_at):null;
 return d&&!isNaN(d)?d.toLocaleString('en-NG',{timeZone:'Africa/Lagos',day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}):(o.at||'')};
function loadImg(src){return new Promise(res=>{const i=new Image();const t=setTimeout(()=>res(null),4000);
 i.onload=()=>{clearTimeout(t);res(i)};i.onerror=()=>{clearTimeout(t);res(null)};i.src=src})}
function rr(x,a,b,w,h,r){x.beginPath();x.moveTo(a+r,b);x.arcTo(a+w,b,a+w,b+h,r);x.arcTo(a+w,b+h,a,b+h,r);x.arcTo(a,b+h,a,b,r);x.arcTo(a,b,a+w,b,r);x.closePath()}
function fitText(x,text,maxW,weight,size){let s=size;x.font=weight+' '+s+'px system-ui,-apple-system,Segoe UI,Roboto,sans-serif';
 while(x.measureText(text).width>maxW&&s>20){s-=2;x.font=weight+' '+s+'px system-ui,-apple-system,Segoe UI,Roboto,sans-serif'}return s}
function wrapText(x,text,maxW){const words=String(text).split(/\s+/);const lines=[];let line='';
 for(const w of words){const t=line?line+' '+w:w;if(x.measureText(t).width>maxW&&line){lines.push(line);line=w}else line=t}
 if(line)lines.push(line);return lines.slice(0,3)}
async function receiptCanvas(o,final,steps,showPhone){
 const W=900,H=1520,c=document.createElement('canvas');c.width=W;c.height=H;const x=c.getContext('2d');
 const [logo,netLogo]=await Promise.all([loadImg('assets/logo.svg'),loadImg(NET_LOGO[o.network]||'')]);
 x.fillStyle='#e7f4ec';x.fillRect(0,0,W,H);
 x.fillStyle='#ffffff';rr(x,40,40,W-80,H-80,36);x.fill();
 x.strokeStyle='#cfe6d8';x.lineWidth=2;rr(x,40,40,W-80,H-80,36);x.stroke();
 const g=x.createLinearGradient(40,40,W-40,270);g.addColorStop(0,'#0a7a42');g.addColorStop(1,'#065c31');
 x.fillStyle=g;rr(x,40,40,W-80,230,36);x.fill();x.fillRect(40,200,W-80,70);
 x.fillStyle='#ffffff';rr(x,80,75,150,150,28);x.fill();
 if(logo)x.drawImage(logo,88,83,134,134);else{x.fillStyle='#0a7a42';x.font='900 84px system-ui,sans-serif';x.textAlign='center';x.fillText('O',155,185);x.textAlign='left'}
 x.fillStyle='#ffffff';x.font='900 64px system-ui,-apple-system,Segoe UI,Roboto,sans-serif';x.fillText('OmooData',260,145);
 x.font='500 31px system-ui,-apple-system,Segoe UI,Roboto,sans-serif';x.fillStyle='#d9f5e5';
 x.fillText('Data sharp-sharp, refund sharp-sharp',262,195);
 const stampColor=o.status==='delivered'?'#0a7a42':o.status==='failed'?'#c0392b':'#b26a00';
 x.save();x.translate(W-255,345);x.rotate(-0.06);x.strokeStyle=stampColor;x.lineWidth=5;
 const stamp=final.toUpperCase();fitText(x,stamp,330,'900',38);const sw=Math.min(370,x.measureText(stamp).width+44);
 rr(x,-sw/2,-42,sw,84,14);x.stroke();x.fillStyle=stampColor;x.textAlign='center';x.fillText(stamp,0,14);x.restore();x.textAlign='left';
 x.fillStyle='#5c7166';x.font='700 27px system-ui,sans-serif';x.fillText('RECEIPT',80,330);
 x.fillStyle='#10231a';fitText(x,o.ref,420,'800',40);x.fillText(o.ref,80,382);
 x.strokeStyle='#dcebe1';x.lineWidth=2;x.setLineDash([10,10]);x.beginPath();x.moveTo(80,425);x.lineTo(W-80,425);x.stroke();x.setLineDash([]);
 x.fillStyle='#f4fbf6';rr(x,80,460,190,130,24);x.fill();x.strokeStyle='#dcebe1';x.stroke();
 if(netLogo){const ar=netLogo.width/Math.max(1,netLogo.height);let dw=160,dh=dw/ar;if(dh>100){dh=100;dw=dh*ar}
  x.drawImage(netLogo,80+(190-dw)/2,460+(130-dh)/2,dw,dh)}
 else{x.fillStyle='#0a7a42';x.font='900 44px system-ui,sans-serif';x.textAlign='center';x.fillText(netLabel(o.network),175,540);x.textAlign='left'}
 x.fillStyle='#10231a';fitText(x,netLabel(o.network),430,'900',52);x.fillText(netLabel(o.network),305,525);
 x.fillStyle='#335244';x.font='600 36px system-ui,sans-serif';
 wrapText(x,o.plan,500).forEach((ln,i)=>x.fillText(ln,305,575+i*44));
 x.fillStyle='#5c7166';x.font='700 27px system-ui,sans-serif';x.fillText('AMOUNT PAID',80,700);
 x.fillStyle='#0a7a42';fitText(x,fmt(o.amount),560,'900',76);x.fillText(fmt(o.amount),80,778);
 const rows=[['Recipient',showPhone?o.phone:maskPhone(o.phone)],['Date (Lagos)',lagosDate(o)],
  ['Payment method',PAY_LABEL[(o.raw&&o.raw.payment_method)||o.pay]||'Wallet'],
  ['Cashback earned',fmt2(o.cashback)],['Balance code',BALCODE[o.network]||'*323#']];
 let y=845;x.font='600 32px system-ui,sans-serif';
 rows.forEach(([k,v])=>{x.fillStyle='#5c7166';x.textAlign='left';x.fillText(k,80,y);
  x.fillStyle='#10231a';fitText(x,String(v),430,'700',34);x.textAlign='right';x.fillText(String(v),W-80,y);x.textAlign='left';y+=58});
 x.strokeStyle='#dcebe1';x.setLineDash([10,10]);x.beginPath();x.moveTo(80,y-25);x.lineTo(W-80,y-25);x.stroke();x.setLineDash([]);
 const ty=y+45;x.lineWidth=8;x.strokeStyle='#dcebe1';x.beginPath();x.moveTo(170,ty);x.lineTo(W-170,ty);x.stroke();
 steps.forEach(([s,done],i)=>{const cx=170+i*(W-340)/2;
  x.fillStyle=done?'#0a7a42':'#dcebe1';x.beginPath();x.arc(cx,ty,26,0,Math.PI*2);x.fill();
  if(done){x.strokeStyle='#fff';x.lineWidth=7;x.beginPath();x.moveTo(cx-12,ty);x.lineTo(cx-3,ty+10);x.lineTo(cx+14,ty-11);x.stroke()}
  x.fillStyle=done?'#0a7a42':'#5c7166';x.font='700 27px system-ui,sans-serif';x.textAlign='center';
  wrapText(x,s,230).forEach((ln,j)=>x.fillText(ln,cx,ty+62+j*34));x.textAlign='left'});
 x.fillStyle='#10231a';x.font='800 31px system-ui,sans-serif';x.textAlign='center';
 x.fillText('Thank you for using OmooData',W/2,H-150);
 x.fillStyle='#5c7166';x.font='500 27px system-ui,sans-serif';
 x.fillText('Support 7am–10pm WAT · Tracker & refunds 24/7',W/2,H-105);
 x.fillText('Keep this receipt for your records',W/2,H-65);x.textAlign='left';
 return c}
function canvasBlob(c){return new Promise((res,rej)=>{const t=setTimeout(()=>rej(new Error('Receipt image timed out')),10000);
 c.toBlob(b=>{clearTimeout(t);b?res(b):rej(new Error('Could not create receipt image'))},'image/png')})}
function showReceipt(o){if(!o)return;const final=o.status==='delivered'?'Delivered':o.status==='refunded'?'Refunded':o.status==='refund_initiated'?'Refund initiated':o.status==='failed'?'Failed':'In progress';
 const steps=[['Paid',!['created','awaiting_payment'].includes(o.status)],['Processing',['processing','delivered','refund_initiated','refunded'].includes(o.status)],[final,['delivered','refunded','refund_initiated','failed'].includes(o.status)]];
 let showPhone=false,blob=null,previewUrl=null;
 $('#receipt').innerHTML=`<div class="receipt"><img class="receiptPreview" id="receiptPreview" alt="OmooData receipt image for ${esc(o.ref)}">
 <p class="muted" id="receiptStatus">Preparing your receipt image…</p>
 <button class="primary" id="shareReceiptImg">Share receipt image</button>
 <div class="receiptBtns"><button id="downloadReceipt">Download PNG</button><button id="copyReceipt">Copy text</button><button id="togglePhone">Show number</button></div></div>`;
 const status=t=>{const el=$('#receiptStatus');if(el)el.textContent=t};
 const text=`OmooData ${o.ref}: ${netLabel(o.network)} ${o.plan} to ${maskPhone(o.phone)}, ${fmt(o.amount)}, cashback ${fmt2(o.cashback)}, ${final}. Balance code ${BALCODE[o.network]||''}`;
 async function build(){blob=null;status('Preparing your receipt image…');
  try{const c=await receiptCanvas(o,final,steps,showPhone);blob=await canvasBlob(c);
   if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl=URL.createObjectURL(blob);
   const img=$('#receiptPreview');if(img)img.src=previewUrl;status('Branded receipt image ready to share.')}
  catch(e){status('Receipt image could not be prepared. Tap Download PNG to retry.')}}
 build();
 const download=async()=>{if(!blob)await build();if(!blob)throw new Error('Receipt image unavailable');
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='omoodata-receipt-'+o.ref+'.png';
  document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),4000)};
 const shareBtn=$('#shareReceiptImg');
 if(shareBtn)shareBtn.onclick=async()=>{shareBtn.disabled=true;const old=shareBtn.textContent;shareBtn.textContent='Preparing image…';
  try{if(!blob)await build();if(!blob)throw new Error('Receipt image unavailable');
   const file=new File([blob],'omoodata-receipt-'+o.ref+'.png',{type:'image/png'});
   if(navigator.share&&(!navigator.canShare||navigator.canShare({files:[file]}))){
    shareBtn.textContent='Sharing…';await navigator.share({title:'OmooData receipt',text,files:[file]});status('Receipt image shared.')}
   else{await download();status('Sharing images is not supported here — PNG downloaded instead.')}}
  catch(e){if(e&&e.name==='AbortError')status('Share cancelled — your receipt image is still ready.');
   else{try{await download();status('Share failed — PNG downloaded instead.')}catch(_){status('Could not share or download. Try again.')}}}
  finally{shareBtn.disabled=false;shareBtn.textContent=old}};
 const dl=$('#downloadReceipt');if(dl)dl.onclick=async()=>{dl.disabled=true;
  try{await download();status('Receipt PNG downloaded.')}catch(e){status(e.message||'Download failed. Try again.')}finally{dl.disabled=false}};
 const cp=$('#copyReceipt');if(cp)cp.onclick=async()=>{try{await navigator.clipboard.writeText(text);status('Receipt text copied.')}
  catch(e){status('Copy is not available here — use Share receipt image.')}};
 const tg=$('#togglePhone');if(tg)tg.onclick=async()=>{showPhone=!showPhone;tg.textContent=showPhone?'Hide number':'Show number';await build()}}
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
