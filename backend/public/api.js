// OmooData API layer — Stage 4: LIVE against backend /v1 by default when
// served over http(s) (backend serves this frontend, one origin).
// Mock fallback (labelled): open with ?mock=1 or via file:// — demo data only,
// no real money either way (backend payments/provider are test-mode mocks).
const Api = (() => {
  const params = new URLSearchParams(location.search);
  const MODE = (params.has('mock') || location.protocol === 'file:') ? 'mock' : 'live';
  const BASE = '/v1'; // same-origin only: never accept ?api= (credential theft)
  const NET = { MTN: 'MTN', Airtel: 'AIRTEL', T2: 'T2', Glo: 'GLO' };
  const NET_NAME = { MTN: 'MTN', AIRTEL: 'Airtel', T2: 'T2', GLO: 'Glo' };
  let user = null, walletCache = { balance: 0, coins: 0, cumulative: 0 },
    ordersCache = [], plansCache = {}, rewardsCache = null, beneficiariesCache = [];
  const idem = () => 'web-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
  const wait = ms => new Promise(r => setTimeout(r, ms));

  let refreshPromise = null;
  const pendingKeys = {}; // stable idempotency per intent until success
  function intentKey(name, payload) { const k = name + ':' + JSON.stringify(payload);
    if (!pendingKeys[k]) pendingKeys[k] = idem(); return [k, pendingKeys[k]]; }
  function clearIntent(k) { delete pendingKeys[k]; }
  async function timedFetch(url, opt) { const c = new AbortController();
    const t = setTimeout(() => c.abort(), 20000);
    try { return await fetch(url, { ...opt, signal: c.signal }); } finally { clearTimeout(t); } }
  async function live(path, opt = {}, retry = true) {
    let r;
    try { r = await timedFetch(BASE + path, {
      ...opt,
      headers: { 'content-type': 'application/json',
        ...(localStorage.omd_access ? { authorization: 'Bearer ' + localStorage.omd_access } : {}),
        ...(opt.headers || {}) },
    }); } catch { const e = new Error('No connection to OmooData. Check your internet and check Orders before retrying — a purchase may already have gone through.');
      e.network = true; throw e; }
    const data = await r.json().catch(() => ({}));
    if (r.status === 401 && retry && localStorage.omd_refresh && !path.startsWith('/auth/')) {
      if (!refreshPromise) refreshPromise = (async () => {
        try { const rr = await timedFetch(BASE + '/auth/refresh', { method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ refresh_token: localStorage.omd_refresh }) });
          if (rr.ok) { saveTokens((await rr.json()).tokens); return true; } } catch {}
        return false; })().finally(() => { refreshPromise = null; });
      if (await refreshPromise) return live(path, opt, false);
      localStorage.removeItem('omd_access'); localStorage.removeItem('omd_refresh');
    }
    if (!r.ok) { const FRIENDLY={SUBJECT_AND_BODY_REQUIRED:'Write a message first, then tap Send.',BODY_REQUIRED:'Write a message first, then tap Send.',ACCOUNT_EXISTS:'Account already exists. Log in instead.',INVALID_CREDENTIALS:'Wrong phone/email or password.',UNAUTHORIZED:'Please log in again.',INSUFFICIENT_FUNDS:'Wallet balance is not enough.'};
      const e = new Error(FRIENDLY[data.error?.code] || (data.error?.code==='AIRTIME_AMOUNT_OUT_OF_RANGE' ? 'Airtime amount must be ₦50–₦10,000.' : null) || data.error?.message || data.error?.code || ('HTTP ' + r.status));
      e.status = r.status; throw e; }
    return data;
  }
  const post = (path, body) => live(path, { method: 'POST', body: JSON.stringify(body || {}) });
  function saveTokens(t) { if (!t || !t.access_token || !t.refresh_token) return;
    localStorage.setItem('omd_access', t.access_token);
    localStorage.setItem('omd_refresh', t.refresh_token); }
  function clearTokens() { localStorage.removeItem('omd_access');
    localStorage.removeItem('omd_refresh'); }
  const isEmail = id => id.includes('@');

  // ---- mock state (fallback only) ----
  let mWallet = 250000, mCoins = 820, mCum = 850000;
  const M_VARIANTS = [['500MB',1],['1GB',1],['2GB',1],['1GB',7],['2GB',7],['5GB',7],
    ['500MB',30],['1GB',30],['2GB',30],['3GB',30],['5GB',30],['10GB',30],['15GB',30],['20GB',30]];
  const M_PER_GB = { MTN: 380, Airtel: 399, T2: 500, Glo: 399 };
  const M_PLANS = Object.fromEntries(Object.keys(M_PER_GB).map(net => [net,
    M_VARIANTS.map(([label, days]) => { const gb = label.endsWith('MB') ? 0.5 : parseInt(label);
      const f = days === 1 ? .55 : days === 7 ? .8 : 1;
      return [label, days, Math.max(50, Math.round(gb * M_PER_GB[net] * f / 5) * 5)]; })]));
  let mOrders = [{ ref:'OMD-DEMO', network:'MTN', plan:'5GB · 30 days', phone:'0803•••4567',
    amount:1799, status:'delivered', cashback:18, at:'Demo' }];

  const mapPlan = p => ({ id: p.id, label: p.kind === 'airtime' ? '₦' + (p.face_value_kobo/100) : p.name.split(' · ')[0],
    sub: p.kind === 'airtime' ? 'Airtime' : (p.validity_days + (p.validity_days===1?' day':' days') + ' · ' + p.plan_type),
    price: p.price_kobo / 100, network: NET_NAME[p.network] || p.network, raw: p });
  const prettyPlan = o => { if (o.plan_name) return o.plan_name;
    for (const list of Object.values(plansCache)) { const p = list.find(x => x.id === o.plan_id);
      if (p) return p.label + ' · ' + p.sub; }
    const m = String(o.plan_id||'').match(/-(\d+(?:\.\d+)?gb|\d+mb|airtime-(?:custom-)?(\d+))/i);
    if (m) return m[2] ? '₦' + m[2] + ' airtime' : m[1].toUpperCase() + ' data';
    return 'Data plan'; };
  const mapOrder = o => ({ id: o.id, ref: 'OMD-' + o.id.slice(0, 8).toUpperCase(),
    network: NET_NAME[o.network] || o.network, plan: prettyPlan(o), phone: o.recipient_phone,
    amount: o.price_kobo / 100, status: o.status, cashback: (o.cashback_kobo || 0) / 100, pay: o.payment_method, kind: o.plan_kind,
    at: new Date(o.created_at).toLocaleString('en-NG'), raw: o });

  async function refresh() {
    if (MODE === 'mock') { walletCache = { balance: mWallet/100, coins: mCoins, cumulative: mCum/100 };
      ordersCache = mOrders; return; }
    const [w, r, o, plans, ben] = await Promise.allSettled([
      live('/wallet'), live('/rewards'), live('/orders'),
      live('/catalogue/plans'), live('/beneficiaries')]);
    const val = x => x.status === 'fulfilled' ? x.value : null;
    if (val(r)) rewardsCache = r.value.rewards;
    if (val(w)) walletCache = { balance: w.value.wallet.wallet_balance_kobo / 100,
      coins: w.value.wallet.coins_balance,
      cumulative: (rewardsCache?.checkin?.cumulative_delivered_kobo || 0) / 100 };
    if (val(plans)) { plansCache = {};
      plans.value.plans.forEach(p => { const k = (NET_NAME[p.network] || p.network) + ':' + p.kind;
        (plansCache[k] = plansCache[k] || []).push(mapPlan(p)); }); }
    if (val(o)) ordersCache = o.value.orders.map(mapOrder);
    if (val(ben)) beneficiariesCache = ben.value.beneficiaries;
  }

  return {
    mode: MODE, refresh,
    async signup(name, id, pw) {
      if (MODE === 'mock') { await wait(200); user = { name: name || 'Ahmed' }; await refresh(); return user; }
      const body = { name: (name||'').trim(), password: pw, ...(isEmail(id.trim()) ? { email: id.trim() } : { phone: id.trim() }) };
      const d = await post('/auth/signup', body); saveTokens(d.tokens); user = d.user;
      await refresh(); return user;
    },
    async login(id, pw) {
      if (MODE === 'mock') { await wait(200); user = { name: 'Ahmed' }; await refresh(); return user; }
      const d = await post('/auth/login', { identifier: id.trim(), password: pw });
      saveTokens(d.tokens); user = d.user; await refresh(); return user;
    },
    async restore() { // reload: reuse persisted tokens, refresh if access expired
      if (MODE === 'mock') return null;
      if (!localStorage.omd_access && !localStorage.omd_refresh) return null;
      try { const d = await live('/me'); user = d.user; await refresh(); return user; }
      catch (e) { if (e.status === 401) { clearTokens(); user = null; } return null; }
    },
    async logout() { if (MODE === 'live' && localStorage.omd_refresh)
        await post('/auth/logout', { refresh_token: localStorage.omd_refresh }).catch(() => {});
      clearTokens(); user = null; walletCache = { balance: 0, coins: 0, cumulative: 0 };
      ordersCache = []; rewardsCache = null; beneficiariesCache = [];
      this._ticketId = null; this._lastFamily = null; },
    async requestReset(id) { if (MODE === 'live') return post('/auth/password-recovery/request', { identifier: id.trim() }); },
    async reset(id, otp, pw) {
      if (MODE === 'mock') { if (otp !== '123456') throw new Error('Wrong code (demo: 123456)'); return true; }
      return post('/auth/password-recovery/reset', { identifier: id.trim(), otp: (otp||'').trim(), new_password: pw });
    },
    plans(net, kind) {
      if (MODE === 'live') return plansCache[net + ':' + kind] || [];
      return kind === 'airtime' ? [50,100,200,500,1000,2000,5000].map(a => ({ id:'mock-air-'+a, label:'₦'+a, sub:'Airtime', price:a }))
        : (M_PLANS[net] || []).map(p => ({ id:'mock-'+net+p[0]+'-'+p[1]+'d', label:p[0], sub:p[1]+(p[1]===1?' day':' days'), price:p[2] }));
    },
    async quote(net, plan, phone, pay) {
      if (MODE === 'mock') return null;
      const d = await post('/catalogue/quote', { plan_id: plan.id, recipient_phone: phone,
        payment_method: pay === 'wallet' ? 'wallet' : 'card' });
      return d.quote; // price/cashback_kobo/warning_key from server
    },
    wallet() { return walletCache; },
    rewards() { return rewardsCache; },
    async topup(n) { // naira; live = test-mode gateway initialise + simulate-success
      if (MODE === 'mock') { mWallet += n * 100; await refresh(); return walletCache; }
      const [ik, key] = intentKey('topup', n);
      const d = await post('/wallet/topup', { amount_kobo: n * 100, payment_method: 'card',
        idempotency_key: key });
      await post('/payments/' + encodeURIComponent(d.payment.reference) + '/mock/simulate-success', {});
      clearIntent(ik); await refresh(); return walletCache;
    },
    async buy(net, plan, phone, pay) {
      if (!plan || !plan.id) throw new Error('No plan selected. Pick a plan first.');
      if (!phone) throw new Error('Enter a phone number first.');
      if (MODE === 'mock') { await wait(400);
        const rate = net === 'Glo' ? 0 : pay === 'wallet' ? .01 : .005;
        if (pay === 'wallet' && mWallet < plan.price * 100) throw new Error('Wallet balance too low');
        if (pay === 'wallet') mWallet -= plan.price * 100;
        const o = { ref:'OMD-'+Math.floor(1000+Math.random()*9000), network:net,
          plan: plan.label+' · '+plan.sub, phone, amount: plan.price, status:'delivered',
          cashback: Math.round(plan.price*rate), at:'Just now' };
        mOrders.unshift(o); mCum += plan.price*100; await refresh(); return o; }
      const [ik, key] = intentKey('buy', [plan.id, phone, pay]);
      const d = await post('/orders', { plan_id: plan.id, recipient_phone: phone,
        payment_method: pay === 'wallet' ? 'wallet' : 'card', idempotency_key: key });
      let order = d.order;
      if (order.status === 'awaiting_payment' && d.payment) { // test-mode mock gateway
        const s = await post('/payments/' + encodeURIComponent(d.payment.reference) + '/mock/simulate-success', {});
        if (s.order) order = s.order;
      }
      clearIntent(ik); await refresh();
      const mapped = mapOrder(order);
      mapped.plan = plan.label + ' · ' + plan.sub;
      return mapped;
    },
    orders() { return ordersCache; },
    async tracker(id) { if (MODE === 'mock' || !id) return null; return live('/orders/' + id); },
    async checkin() {
      if (MODE === 'mock') { if (mCum < 1000000) throw new Error('Check-in unlocks after ₦10,000 purchases.');
        if (this._mockChecked === new Date().toDateString()) throw new Error('Already checked in today.'); this._mockChecked = new Date().toDateString(); mCoins += 10; await refresh(); return mCoins; }
      const [ik,key]=intentKey('checkin',new Date().toDateString()); const d = await post('/rewards/check-in', { idempotency_key: key }); clearIntent(ik);
      await refresh(); return d.rewards.coins_balance;
    },
    async redeem() {
      if (MODE === 'mock') { if (mCoins < 1000) throw new Error('Need 1,000 coins. You have ' + mCoins);
        mCoins -= 1000; mWallet += 5000; await refresh(); return walletCache; }
      const [ik,key]=intentKey('redeem',1000); await post('/rewards/redeem', { coins: 1000, idempotency_key: key }); clearIntent(ik);
      await refresh(); return walletCache;
    },
    beneficiaries() { return beneficiariesCache; },
    async addBeneficiary(label, phone, net) {
      if (MODE === 'mock') return null;
      const d = await post('/beneficiaries', { label, phone, network: NET[net] || net });
      await refresh(); return d.beneficiary;
    },
    // Family: live creates/reuses a circle then quotes server-side.
    async familyQuote(totalGb, members) {
      if (MODE === 'mock') return members.map(m => ({ ...m, gb:(totalGb*m.pct/100).toFixed(1),
        plan:'closest plan', price:0, cashback:0 }));
      const circle = await this._familyCircle(members);
      const d = await post('/family/circles/' + circle.id + '/quote', { total_mb: Math.round(totalGb * 1024) });
      this._lastFamily = { circleId: circle.id, totalGb, quote: d.quote };
      return d.quote.lines.map(l => ({ name: l.name, network: NET_NAME[l.network] || l.network,
        pct: l.percent, gb: (l.delivered_mb/1024).toFixed(1),
        plan: l.items.map(i => i.plan_name || i.plan_id).join(' + ') || '—',
        price: l.cost_kobo/100, cashback: l.cashback_kobo/100,
        leftover: d.quote.leftover_kobo/100, total: d.quote.total_cost_kobo/100, targetGb: l.target_mb ? (l.target_mb/1024).toFixed(2) : null, deliveredGb: (l.delivered_mb/1024).toFixed(2), totalDeliveredGb: (d.quote.total_delivered_mb/1024).toFixed(2) }));
    },
    async _familyCircle(members) {
      const payload = members.map(m => ({ name: m.name, phone: m.phone,
        network: NET[m.network] || m.network, percent: m.pct }));
      const existing = (await live('/family/circles')).circles[0];
      if (existing) return live('/family/circles/' + existing.id,
        { method: 'PATCH', body: JSON.stringify({ members: payload }) }).then(d => d.circle);
      return post('/family/circles', { name: 'Family', members: payload }).then(d => d.circle);
    },
    async familyGift() {
      if (MODE === 'mock' || !this._lastFamily) return null;
      const [ik, key] = intentKey('family', [this._lastFamily.circleId, this._lastFamily.totalGb]);
      const d = await post('/family/circles/' + this._lastFamily.circleId + '/gift',
        { total_mb: Math.round(this._lastFamily.totalGb * 1024), idempotency_key: key });
      clearIntent(ik); this._lastFamily = null;
      await refresh(); return d.gift;
    },
    async familyCircles() { if (MODE === 'mock') return [];
      return (await live('/family/circles')).circles; },
    async support(message) {
      if (MODE === 'mock') return null;
      if (this._ticketId) { const d = await post('/support/tickets/' + this._ticketId + '/reply', { body: message });
        return d.ticket; }
      const d = await post('/support/tickets', { subject: 'Support chat', body: message, category: 'other' });
      this._ticketId = d.ticket.id; return d.ticket;
    },
  };
})();
