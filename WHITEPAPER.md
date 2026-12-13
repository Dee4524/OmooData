# OmooData — Project Whitepaper

**Data sharp-sharp, refund sharp-sharp.**

*Version 1.2 · 13 December 2026 · Nigerian data subscription (VTU) platform. Name, logo and banner chosen 13 Dec 2026; domain, CAC and social handles still to confirm.*

---

## 1. Executive Summary

This project is a Nigerian data subscription (VTU) platform built for **everyone** — students, workers, families, businesses, and resellers — that sells mobile data (and later airtime, electricity, cable TV, and exam PINs) for MTN, Airtel, and T2 (formerly 9mobile) at launch. Glo is deliberately cancelled at launch (thin margin) and returns as an update after the platform reaches a certain customer number and/or finds a cheaper Glo source.

It is not another clone of the hundreds of existing VTU websites. The existing market competes almost entirely on small price differences while sharing the same failures: debited accounts with no data delivered, long "pending" delays, refunds that require chasing support, forced wallet funding, confusing plan types, and lookalike scam sites that destroy trust.

This platform wins on the opposite axis: **reliability and trust as the product.**

> **Core promise: Data in seconds. Refund initiated in minutes if anything fails. Account required, wallet never forced.** (Login wall decided by Ahmed, 13 Dec 2026 — see decision note at end; this supersedes the earlier guest-checkout / "no wallet trap" wording.)

Every design, technical, and business decision in this document serves that promise.

---

## 2. The Problem

Nigeria has over 150 million mobile subscribers and data is a daily essential — for school, work, banking, business, and communication. After the NCC-approved tariff increases of up to 50%, official data prices rose sharply (e.g. MTN 1GB around ₦525–₦700 retail), pushing millions of Nigerians toward cheaper SME and corporate-gifting (CG) data sold by VTU reseller platforms (1GB around ₦300–₦430). Demand for reseller data is growing fast.

But the buying experience is broken:

### 2.1 Failed transactions
Customers are debited and receive nothing. This became so widespread that the NCC and CBN created a joint framework mandating refunds within 30 seconds to 24 hours, after operators and banks refunded over ₦10 billion for failed airtime/data transactions. Failed top-ups rank among the top three telecom consumer complaints in Nigeria.

### 2.2 Delayed, invisible delivery
Orders sit at "pending" for minutes or hours with no status visibility. The customer doesn't know if the data is coming, failed, or lost — and often buys again elsewhere, paying twice.

### 2.3 Refunds that require a fight
On most platforms, getting money back means messaging a WhatsApp number, waiting for a human, and hoping. Many users simply give up and absorb the loss — and never trust that platform again.

### 2.4 The wallet trap
Most VTU sites force users to pre-fund a wallet before buying. Balances get stuck, small leftover amounts are abandoned, and first-time buyers face friction exactly when they need data urgently. Worse, scam sites exploit wallet funding: collect deposits, then disappear.

### 2.5 Confusing plans
SME data, corporate gifting, direct data, night plans, validity periods, rollover rules — users cannot tell what they're buying, why two "1GB" plans differ in price, or which is best value. Data "vanishing" complaints exceeded 23,000 in six months of 2026, partly because users don't understand what they bought.

### 2.6 No differentiation, no trust
Most VTU sites look identical, use the same templates, and offer no proof of legitimacy: no registered business details, no receipts, no success rates, no accountable support. Users choose by price alone and churn at the first failure.

### 2.7 Single points of failure
Most platforms depend on one upstream API provider. When that provider or a network goes down, every order fails and the platform has no fallback — the customer pays for the platform's fragility.

### 2.8 Wrong number = money gone
One wrong digit sends data to a stranger; platforms call it irreversible. **Fix:** large confirmation of number + network before payment, saved beneficiaries, recent-number suggestions, warning on never-used numbers. Prevention is the cure.

### 2.9 Ported numbers
Ported lines keep their old prefix, so auto-detection picks the wrong network. **Fix:** detected network always shown with manual override; correct network remembered per saved number.

### 2.10 "Data finished too fast"
No usage visibility makes users feel cheated. **Fix:** pattern-engine expectation-setting ("you use ~400MB/day; 5GB ≈ 12 days"), device-usage view in the later Android app.

### 2.11 No internet to buy internet
Data finished, website won't load. **Fix:** WhatsApp refill (works on a trickle), Emergency Borrow, Smart Refill before exhaustion; USSD channel later.

### 2.12 Sudden price changes / vanished plans
SME prices shift and plans are withdrawn without notice. **Fix:** price-change alerts, honest "price changed since your last buy" notices, never silently substituting plans.

### 2.13 Refund trapped in wallet
Platforms refund bank payments into their own wallet. **Fix:** refund to source — bank/card back to bank/card, wallet back to wallet; optional wallet credit with coin bonus if the user prefers.

### 2.14 Support language barrier
Many users are more comfortable in Pidgin, Hausa, Yoruba, or Igbo. **Fix:** multilingual WhatsApp support, voice notes accepted.

### 2.15 Heavy sites on cheap phones
Clone sites load slowly and eat data on low-end Android/2G-3G. **Fix:** ultra-light pages; the site respects the user's data.

### 2.16 Account recovery wahala
Forgotten passwords and changed numbers lock users out of wallets. **Fix:** account creation requires name + phone/email + password before access; login is always with that password; OTP is used only for password recovery (forgot password → code → new password), no email-only traps.

---

## 3. The Solution

A platform engineered around seven solutions, one per problem:

| Problem | Solution |
|---|---|
| Failed transactions | **Auto-refund guarantee** — failed delivery triggers an automatic refund within minutes, with notification. No ticket, no chasing. |
| Invisible delays | **Live transaction tracker** — every order has a status page: paid → processing → delivered / failed → refunded, with timestamps. |
| Refund fights | Refunds are automatic and provable; support handles exceptions, not routine failures. |
| Wallet trap | **Full login wall, no forced pre-funding** (Ahmed, 13 Dec 2026) — users create an account (name + phone/email + password) and log in with their password before anything shows; OTP is only for password recovery; they can still pay per order by card/transfer; wallet stays optional, never a condition of buying. Supersedes guest checkout. |
| Confusing plans | **Plain-language plans** — type explained, validity, price per GB, balance-check code, "best for" labels, cross-network comparison. |
| No trust | **Trust by design** — CAC-registered business, receipts for every order, public success-rate and delivery-time stats, real human support. |
| Provider latency / duplicate delivery | **One provider only (Ahmed, 13 Dec 2026):** two providers risk duplicate transactions when latency makes a timed-out order deliver late after a failover retry also delivers — user gets double, platform pays double. Single, most-reliable provider chosen by Phase 0 testing; safe retry rules (idempotency keys, status check before any retry, retry only on explicit failure — never on ambiguous timeout); if delivery cannot be confirmed, auto-refund to source. Trade-off accepted: provider downtime pauses sales (with honest status + auto-refunds) rather than risking duplicates. Revisit only at scale with proven idempotency/status APIs. |

---

## 4. Target Market

**Everyone in Nigeria who buys mobile data.** Universal positioning, with the product layered by user type:

- **Everyday buyers** (the majority): want data fast, cheap, and without wahala. Served by a swift login, plain-language plans, and pay-per-order (wallet optional).
- **Students & young users:** heavy, price-sensitive, WhatsApp-native. Served by sharp SME/CG pricing, expiry reminders, referral credit.
- **Remote workers & professionals:** data is income; reliability matters more than ₦20 savings. Served by the refund guarantee, receipts, saved numbers, one-tap rebuy.
- **Families:** one person buys for many numbers. Served by saved beneficiaries and repeat purchase.
- **Small businesses:** staff lines, POS backup data, bulk buying. Served by wallet, history, invoices/receipts.
- **Resellers & agents:** sell data in their communities. Served (Phase 3) by a reseller program with their own links/prices and tracked earnings — they bring their own customers, multiplying growth without marketing spend.

Marketing rolls out in waves (campus and WhatsApp communities first, because they are cheap to reach), but the product itself never narrows to a niche.

---

## 5. Product — What It Has

### 5.1 Core buying experience (MVP)
1. Enter phone number → network auto-detected (with manual override for ported lines).
2. See plans in plain language: size, validity, type explained, price, price per GB, balance-check code.
3. Pay by bank transfer (virtual account) or card — logged in, wallet optional, no forced pre-funding.
4. Data delivered in seconds; confirmation by SMS/WhatsApp with receipt and tracker link.
5. If delivery fails: automatic refund within minutes + notification. The user never has to ask.

### 5.2 Trust layer
- Live order tracker for every transaction.
- Receipt for every order (shareable, downloadable).
- Public stats page: success rate, average delivery time, refunds processed.
- Registered business identity displayed; real support channel with order-reference lookup.

### 5.3 Repeat-user layer
- Account is required (full login wall); wallet is optional (spend-only balance; top up once, buy many times — also improves margins by reducing per-order gateway fees).
- Saved numbers/beneficiaries, purchase history, one-tap rebuy.
- Expiry reminders via WhatsApp/SMS (opt-in); auto-renew only if the user switches it on.
- **Smart Refill (auto-buy when data runs out):** the platform cannot directly read a user's remaining network data balance — networks don't expose that to resellers — so true "detect exhaustion" from the website alone is not possible. Instead, three opt-in mechanisms approximate it: (1) **scheduled auto-renew** — user picks plan + cycle (e.g. every 7/30 days or on expiry date), paid from wallet; (2) **predicted refill** — based on the user's purchase history and plan size, the platform estimates when data will finish and either auto-buys (if pre-authorized) or sends a one-tap WhatsApp/SMS refill link just before; (3) **Android app usage tracking** (later) — with user permission, the app reads device data-usage stats and triggers refill at a user-set threshold (e.g. 90% used). Safeguards: explicit opt-in, spending cap, pre-charge notification with cancel window, pause/skip anytime, wallet-balance-only (no surprise card charges), instant receipt. This turns "data finished at the worst moment" into "data that refills itself" — a headline differentiator no clone site offers. Underlying it is a **user-pattern engine**: the platform analyses how consistently each person buys (plan size, frequency, network, time of month, beneficiaries, utilities) and understands the user — predicting refill timing, recommending better-value plans ("you buy 1GB five times a month; one 5GB plan saves you ₦X"), timing reminders, and personalizing offers. Data used only to serve the user, never sold.
- Referral credit for bringing new buyers.

### 5.4 Comparison & guidance layer
- Price-per-GB comparison across the launch networks (MTN/Airtel/T2; Glo added in a later update).
- "Cheapest 30-day plan" finder and plan recommender by usage (light / social / streaming / work).
- Free utility content: balance-check codes, plan explainers, USSD codes — useful pages that also bring search traffic. **No display ads on the platform** (decided 2026-12-12): ads earn little on Nigerian transactional traffic and undermine the clean, trustworthy experience. Revenue comes from transactions, not advertising.

### 5.5 Everyday utilities (same trust engine)
The platform is not just data and airtime — it is the everyday-utilities platform, all running on the same auto-refund, live-tracker, receipt engine:
- Data and airtime (MTN/Airtel/T2 at launch; Glo in a later update) — launch services.
- Electricity tokens (all DisCos) with token delivery tracking and saved meters.
- Cable TV (DStv/GOtv/Startimes) with smartcard validation before payment and expiry reminders.
- Exam PINs (WAEC/NECO/JAMB) — seasonal demand spikes, instant PIN delivery.
- Internet subscriptions (Spectranet/Smile-type) and betting wallet top-ups if demand proves out.
- Bill reminders across all services: "your DStv expires in 2 days," "meter units usually finish around Friday" — the platform learns each household's rhythm, like Smart Refill for data.
Phasing: data first (prove trust), then airtime + electricity + cable, then the rest. Every added utility increases visit frequency and wallet usefulness without new acquisition cost.

### 5.6 Rewards: coins, daily check-in, cashback
Loyalty system designed to make users return daily and buy repeatedly — funded from margin, never from hope:
- **Coins:** earned from daily check-in (streak-based: longer streak, more coins), purchases, referrals, and missions (e.g. first electricity payment, saving a beneficiary). Coins convert to data/airtime/wallet credit at a published rate (100 coins = ₦5 per Ahmed's 13 Dec revision — set so total rewards cost stays within ~1% of revenue).
- **Daily check-in:** one tap per day, streak counter, milestone bonuses (7-day, 30-day). Creates a daily habit and a reason to open the platform even on non-buying days — check-in users see their data-expiry status, refill prompts, and offers.
- **Cashback:** 0.5% card/transfer, 1% wallet (safer rates fitting the ~1% cap, chosen 13 Dec 2026), in coins/wallet credit, shown before purchase so users see what they earn.
- **Guardrails:** coins are not cash and not withdrawable; expiry (e.g. 90 days) to limit liability; anti-abuse (one account per phone/device checks, check-in requires verified account, referral rewards only after referee's first real purchase); rewards budget capped as a fixed % of margin and reviewed monthly. Rewards must never exceed the profit they create — they buy retention and frequency, which is where the money is.
- **Official rewards spec (agreed with Ahmed, 13 Dec 2026, revised same day):** total rewards cost capped at ~1% of revenue, funded from margin. **Daily check-in is an unlock:** it activates only after a user has made ₦10,000 in cumulative purchases — rewards go to proven buyers, not free-riders/abusers, and the locked check-in with progress ("₦6,400 of ₦10,000 to unlock daily rewards") motivates reaching the threshold. Check-in pays 10 coins/day with 7/30-day streak bonuses; **conversion 10 coins = ₦0.50 (100 coins = ₦5)**, published and honest; coins expire after 90 days; redemption minimum 1,000 coins (₦50). Cashback 0.5% on card/transfer purchases, 1% on wallet purchases (Ahmed chose safer rates that fit the cap, 13 Dec 2026; wallet rate higher because wallet saves gateway fees — sharing a saving, not cutting margin), paid in coins/wallet credit, shown before purchase. Rates reviewed monthly against actual margin and adjusted openly, never silently. Coins cannot repay Emergency Borrow. Margin checks (13 Dec) found 1%/2% cashback + check-in at Gsubz-matched prices costs ~1.8–2% of sales, above the 1% cap; Ahmed's ₦10k unlock + halved coin value plus safer 0.5%/1% cashback bring total rewards to ~1.05% of sales — on cap at Gsubz-matched prices.
- **Home interface (Ahmed, 13 Dec 2026):** the 3 most recent transactions show directly on the home interface with one-tap repurchase — no need to open history to rebuy. Dark mode / bright (light) mode toggle, respecting user preference.
- **Settings & simplicity (Ahmed, 13 Dec 2026):** main page stays swift, simple, easy — only buying essentials. Everything non-essential lives in a **Settings** section: theme customization (3 theme types, e.g. Bright, Dark, and a third accent theme), language selection, notification preferences, support hours info, account/security options. **Languages:** English, Hausa, Fulfulde (Fulani), Yoruba, Igbo, and Nigerian Pidgin — common Nigerian languages, selectable in Settings and remembered; core buying flow fully translated, support chat multilingual to match.
- **Wallet balance display (Ahmed, 13 Dec 2026):** wallet balance shown openly and prominently like OPay/PalmPay — visible on home/dashboard at a glance (with hide/show eye toggle for privacy), alongside coin balance and cashback earned. Transparency builds trust; users should never hunt for their money.

### 5.7 Loyalty tiers & Emergency Borrow (the "special seat")
Loyal, frequent users earn a special seat: when their data finishes suddenly — mid-class, mid-meeting, mid-transfer — the platform **lends them enough data to finish what they're facing**, repaid on their next top-up.
- **Tiers** (earned by consistent usage, tracked by the user-pattern engine): e.g. Member → Regular → Loyal → VIP, based on orders/month, tenure, and repayment history. Higher tier = bigger borrow limit, more cashback, priority support.
- **Emergency Borrow:** one tap (web/WhatsApp/app) delivers a small plan instantly (e.g. 500MB–2GB depending on tier) with no payment at that moment. Cost + a small transparent service fee is auto-deducted from the next wallet top-up or purchase. Grace period (e.g. 7 days); unpaid borrow pauses further borrowing, never punishes beyond that.
- **Eligibility & risk control:** only users with real purchase history; limits start tiny and grow with repaid borrows; one active borrow at a time; verified phone/account; total outstanding borrow exposure capped as a % of float. This is a loyalty feature, not a lending business — limits stay small enough that default loss is a marketing cost, not a threat.
- **Why it matters:** it converts the worst moment in a user's day into proof the platform has their back. Borrowers repay and stay; the story spreads by word of mouth.

### 5.8 Growth hooks
- WhatsApp buying ("MTN 5GB" → payment link → delivered) for zero-friction purchase, especially when data is nearly finished.
- **Wallet + WhatsApp refill commands:** the optional wallet is a first-class feature (not a trap — pay-per-order always remains for logged-in users). A user messages on WhatsApp, e.g. "Refill 5GB" or "Refill ₦2,000" (optionally for a saved number: "Refill Mum 2GB"). The platform confirms plan + price + wallet balance; on user confirmation (reply YES, or PIN for larger amounts), it debits the wallet and delivers automatically within seconds, sending receipt + tracker link in the chat. **If the wallet is empty or insufficient, the user instantly receives a secure payment link** for the exact amount (or a top-up amount they choose); once paid, delivery happens automatically and confirmation returns to the same WhatsApp thread. Same flow works for airtime and other utilities ("NEPA ₦5,000", "DStv renew"). Security: commands only from the registered WhatsApp number, confirmation before every debit, PIN above a threshold, daily limits, instant reversal on failed delivery per the auto-refund guarantee. **Positioning (Ahmed, 13 Dec): WhatsApp buying is a premium convenience for wallet users and bigger spenders ("big dogs")** — WhatsApp Business API messages cost ~₦9 each in Nigeria, so the channel is reserved for users/plans where margin comfortably covers it, never marketed for tiny plans; the website remains the free channel for every logged-in user.
- First-buy guarantee: delivered in 60 seconds or free + refunded.
- Price-drop / best-deal alerts from the comparison engine.
- Gift data with a personal message; family/group wallet with automatic refills for saved numbers.
- **Family subscription & sharing (percentage gifting):** one person creates a Family Circle and adds family members' numbers (any network). The admin chooses a total amount — a data total (e.g. 20GB) or a money budget (e.g. ₦10,000) — and assigns each member a percentage (e.g. Dad 40%, Mum 30%, kids 15% each). The platform does the maths: it converts each percentage into the closest official plan sizes available for that member's network (e.g. 40% of 20GB = 8GB → nearest official plans, shown for approval), then gifts each member their own individual subscription. Nothing is bought as one bundle and split — each share is delivered as that member's own official plan, exactly like gifting data, just calculated and sent in one action. Admin sees the full breakdown before confirming (member, %, plan, price, total), can adjust percentages or plans, and can save it as a monthly recurring family subscription with Smart Refill per member. Members can request a top-up share; admin approves or auto-approve rules apply within caps. **Imperfect matching is fine (Ahmed, 13 Dec):** any leftover change/balance from matching percentages to official plan sizes is credited back into the admin's wallet automatically — shown in the breakdown ("₦137 returned to your wallet") — so no money is ever lost in the rounding. Full visibility: who received what, when, remaining budget; members see only their own. Same model extends to roommates, staff teams, and small businesses.
- Free utility tools (cheapest-plan calculator, USSD codes, network-status page) that bring search traffic.

### 5.9 Customer support chat
A small, minimizable support chat bubble in the corner of every page (and in the app), because help must be one tap away — never buried in a footer, and never obstructing buying:
- Tapping it opens an in-platform chat: instant automated answers for common issues (order status, refund status, plan help) with the user's latest order automatically attached, so they never have to explain or find a reference number.
- One-tap escalation to a human; conversation continues on WhatsApp if the user leaves the site, with full history preserved.
- Multilingual (English, Pidgin, Hausa, Yoruba, Igbo), voice notes accepted.
- Support hours and typical response time displayed honestly in the chat; loyalty/VIP users get priority queue.
- Every resolved chat ends with a quick rating; support quality metrics feed the public trust stats.

### 5.10 Admin & operations
- Dashboard: orders, provider balance, success/failure rates per network, refund queue (exceptions only), daily reconciliation.
- Alerts: low provider float, provider downtime, failure-rate spikes.
- Fraud controls: server-side payment verification, rate limiting, abuse pattern monitoring.

---

## 6. How It Works (Technical Model)

- The platform does not buy data directly from MTN/Airtel/T2. It integrates **one VTU API provider only** (Ahmed, 13 Dec 2026; candidates Gsubz, VTpass, ClubKonnect/Nellobyte, Peyflex — final choice by Phase 0 testing) who wholesales SME/corporate-gifting data. Each customer order calls that provider's API, paid from the funded **"big pocket" float** held with the provider.
- **Safe retry rules (no second provider):** two providers risk duplicate delivery and double payment when latency makes a timed-out order deliver late after a failover retry also delivers. So: idempotency keys, status check before any retry, retry only on explicit failure — never on an ambiguous timeout. If delivery cannot be confirmed, auto-refund to source. Trade-off accepted: provider downtime pauses sales honestly (status shown + auto-refunds) rather than risking duplicates.
- **Refund engine:** on failure, refund the customer automatically to source (wallet back to wallet instantly; card/transfer refund initiated within minutes, bank arrival depends on the bank) and notify them. Every state change is logged and visible on the tracker.
- **Payments:** collected through CBN-licensed gateways (Paystack / Flutterwave / Monnify). Local card ≈1.5% + ₦100 (₦100 waived under ₦2,500 on Paystack); virtual-account transfer ≈1% capped at ₦300. Payment method strategy matters: transfer and wallet top-ups protect margins on small orders.
- **Web-first, mobile-fast:** lightweight pages that load on poor connections and cheap Android phones; WhatsApp as a support and notification channel.

---

## 7. Business Model

- **Primary:** margin on each data/airtime/bill transaction. Aggregator data margins run roughly 3–7%; SME/CG 1GB retails around ₦405–₦430 against ~₦700 official prices. Per-order profit is small (often ₦15–₦90 depending on plan size); the business wins on volume, repeat buyers, bigger plans, wallet top-ups, and resellers.
- **Secondary (later):** reseller program spread, convenience services, business/bulk arrangements.
- **Explicitly not:** display advertising (see 5.4), selling user data, hidden fees.

### 7.1 Illustrative economics (estimates, not promises)
Base case: 3 orders/user/month, ₦900 average order, ~5% net margin, ~₦20k/month lean running costs. (Caution, 13 Dec margin check: sourcing from Gsubz API at Gsubz-matched retail prices nets only ~3.1–3.6% on MTN/Airtel after gateway fees, so these figures are optimistic until Phase 0 provider testing confirms real margins; launch pricing is settled at Gsubz-matched prices with 0.5%/1% cashback.)
- Break-even: ~140 active monthly users.
- 500 users: ~₦52k/month net.
- 1,000 users: ~₦124k/month net.
- 2,000 users: ~₦269k/month net.
Growth levers: average order size (plain-language comparison), wallet top-ups (fewer gateway fees), resellers (users who bring users).

### 7.2 Startup budget scenarios
Money splits into **spent** (CAC, domain, hosting) and **float** (trading capital in provider wallets; turns over with sales, not spent, but at risk if a provider fails).
- Ultra-lean: ~₦50k–₦80k total (float ₦30k–₦50k). Launches MVP; float covers ~1 day at 500-user volume — top-ups from sales must be disciplined.
- Recommended: ~₦150k–₦270k total (float ₦100k–₦200k with the single chosen provider). Proper trust setup, single-provider safe-retry design, 2–4 days float cover at 500-user volume.
- Comfortable: ₦400k+ (float ₦300k–₦500k). Reseller program and marketing from day one.
Budget level decision: pending.

---

## 8. Competitive Position

- **Versus clone VTU sites:** they compete on ₦10–₦50 price gaps with identical templates and manual refunds. We compete on guaranteed outcomes: delivered in seconds or refunded in minutes, visibly.
- **Versus big platforms (VTpass, Gsubz, ClubKonnect):** established and broad, but wallet-first, convenience fees on some services, and support-ticket refunds. We are account-first but wallet-optional, transparent, and refund-automatic. (Note: some are also our upstream suppliers — compete on experience, not supply.)
- **Versus OPay/PalmPay/bank apps:** trusted and fast, but data is retail-priced and a side feature. We offer SME/CG prices with a specialist experience.
- **Versus buying from networks directly:** far cheaper SME/CG pricing with better guidance.

**Moat:** trust compounds. Public stats, automatic refunds, and receipts create reputation that clone sites cannot copy quickly; resellers and repeat buyers create distribution that ads cannot buy cheaply.

---

## 9. Roadmap

**Phase 0 — Validate (Week 1, near-zero spend)**
Test candidate API providers (starting with a free Gsubz account), then commit to one provider only; compare live API prices per network/plan; test real purchases (delivery time, failure behaviour, refund speed); margin-check every plan before listing.

**Phase 1 — Launch MVP (Weeks 2–5) — scope locked & approved 2026-12-12**
Prove the core promise only: full login wall + pay-per-order checkout (data; airtime if provider testing passes), network auto-detect with ported-line override, plain-language plans, wrong-number confirmation, one provider with safe retry/idempotency rules (no duplicate-delivery risk), auto-refund to source within minutes, live tracker + receipt, optional wallet + saved numbers + one-tap rebuy, simple support chat bar (order attached, WhatsApp handoff), ultra-light pages, admin basics (balances, success rates, low-float alerts, daily reconciliation). Soft-launch to a small group; scale only when success ≥99.5%, median delivery <15s, refunds initiated <5 min on real orders.

**Phase 2 — Repeat buyers (Weeks 6–10)**
Smart Refill v1 (predicted/expiry reminders, scheduled auto-renew with caps), WhatsApp refill commands (wallet debit or payment link), coins + daily check-in + cashback (rate set from real margins, capped ~1% of revenue), public trust stats, electricity + cable TV (+ exam PINs in season), price-drop alerts, gift data, referral credit, CAC + gateway KYC, community marketing waves.

**Phase 3 — Loyalty & scale (Months 3–6)**
Loyalty tiers + Emergency Borrow (only once purchase/repayment history sets safe limits; exposure capped as % of float), reseller program, family/group wallet, Android app with usage-based Smart Refill, multilingual human support scaled with demand, USSD explored.

Explicitly not at launch: display ads, Emergency Borrow, app, USSD, resellers, betting top-ups, full multilingual human support — parked phases, not deleted ideas. Several features cannot work on day one anyway (predicted refill needs purchase history, borrow needs repayment history, coins need margin data).

Name (OmooData), logo (green circular emblem: big O with orbit ring, SIM chip centre, WiFi signal, Nigeria map/Lagos skyline) and banner/brand board were chosen by Ahmed on 13 Dec 2026 and built into the prototype (login wall, header, settings, receipt, page icon).

---

## 10. Compliance & Risk

- **Registration:** CAC registration is handled later as an update (Ahmed, 13 Dec 2026): launch can start on gateway Starter tiers (verify refund mechanics/caps at signup), with CAC + Tax ID following as the business grows, for gateway KYC and trust.
- **Payments/wallets:** collect only through CBN-licensed gateways; customer balances spend-only (no withdrawable e-money without a licence). Confirm NCC class-licence applicability and tax treatment with a lawyer/accountant.
- **Provider risk:** the big-pocket float sits with the single chosen provider; mitigate by keeping float lean relative to volume, daily reconciliation, low-pocket alerts, and honest sales pause + auto-refunds during provider downtime (no failover, to avoid duplicate delivery).
- **Fraud/chargebacks:** server-side verification, limits, monitoring.
- **Reputation risk:** one bad launch week can kill trust; soft-launch, honest stats, automatic refunds are the mitigation — and the brand.
- **Margin risk:** gateway fees can erase profit on tiny orders; price, minimums, and payment-method steering must be margin-checked per plan.

---

## 11. Success Metrics

- Transaction success rate (target ≥99.5% with single provider + safe retries).
- Median delivery time (target <15 seconds).
- Refund time on failure (target <5 minutes to initiation, visible on tracker).
- Repeat purchase rate and orders per user per month.
- Average order value; wallet top-up share.
- Support tickets per 1,000 orders (should fall as automation proves out).
- Active monthly users and net profit per user.

---

## 12. Open Decisions

1. Starting budget level (ultra-lean / recommended / comfortable) — still undecided.
2. Domain, CAC and social handles for OmooData — to confirm at registration (name, logo and banner are decided).
3. Final single provider after Phase 0 testing (Ahmed decided one provider, 13 Dec 2026, to avoid duplicate transactions from latency).
4. Launch communities for the first marketing wave.
5. WhatsApp premium qualification threshold (which wallet users / plan sizes count as "big dogs").

*This whitepaper is a living document: it will be updated as decisions are made and Phase 0 evidence arrives.*


## Decisions update — 13 Dec 2026 (Ahmed)
- **Refund wording:** promise is refund *initiated* within minutes; bank/card arrival depends on the bank. Wording everywhere must say initiated, never guarantee arrival time.
- **"Big pocket" float strategy:** Ahmed fronts a chunk of his own money as provider float. Each transaction draws from the float first; when the customer's payment settles successfully, it replenishes the pocket. This is standard VTU working capital — possible and necessary, since provider wallets are pre-funded. Guardrails: pocket sized to cover settlement delay (gateway settlement can lag, e.g. next day), daily reconciliation pocket vs sales vs settlements, low-pocket alerts, never let pocket hit zero during selling hours, chargeback/fraud losses come from pocket so fraud controls protect it directly. Also eases gateway-fee timing (problem 3) because fees are absorbed in settlement, not per-transaction cashflow.
- **Glo cancelled at launch:** no Glo plans at launch due to thin margin. Glo (and any cashback expansion) returns as an update only after attaining a certain customer number / cheaper Glo source. MTN/Airtel/T2 launch networks.
- **CAC timing:** handled later as an update; launch can start on gateway Starter tiers (verify refund mechanics/caps at signup), CAC registration follows as business grows.
- **Support chat bar:** placed in a corner (floating, minimizable) so it never obstructs buying.
- **Fraud & abuse controls (platform responsibility):** server-side payment verification before delivery, idempotency keys, velocity limits per phone/device/account, one check-in account per phone/device, referral rewards only after referee's first real purchase, chargeback monitoring with account holds on dispute, wallet PIN + daily limits for WhatsApp commands, admin fraud dashboard (failed payments, disputes, abnormal patterns), manual review queue for flagged orders. Delivered data cannot be recalled, so prevention before delivery is the control point.


## Name decided — 13 Dec 2026
**OmooData** — chosen by Ahmed 13 Dec 2026 (TopAm was rejected after availability check found an existing Nigerian VTU platform TOPAM at topam.com.ng). "Omo!" = Nigerian expression of delight; tagline direction: "OmooData — data sharp-sharp, refund sharp-sharp." No Nigerian VTU platform named Omoo/OmooData found in initial checks; domain/CAC/social handles to confirm at registration. Brand distinctly from MTN MoMo.


## Login wall decided — 13 Dec 2026 (Ahmed)
Ahmed chose a **full login wall**: users must create an account and log in before anything shows — no prices, buying, wallet, or orders, and no guest bypass. This supersedes guest checkout everywhere in this document (core promise, §3 wallet-trap row, §4, §5.1, §5.6 cashback labels, §5.7/WhatsApp channel wording, §8, §9 Phase 1). Built into the prototype same day, with a minimal login screen (logo, tagline, Phone/Email toggle, fields, one button; explanations behind an info button) after Ahmed said there was too much writing in the login phase.

Consequences carried through:
- **Wallet stays optional.** Account ≠ forced pre-funding: logged-in users can pay per order by card/transfer. "No wallet trap" survives only in that narrower sense; do not market guest/no-account buying.
- **Cashback labels change, rates don't:** 0.5% card/transfer, 1% wallet (was "guest/card"). The guest-cashback-claim-at-signup flow is obsolete — every buyer already has an account, so coins land directly.
- **Competitive wedge shifts:** the 13 Dec competitor verdict (nobody combines guest checkout + SME prices + auto-refund to source) no longer describes OmooData. The wedge is now SME prices + auto-refund to source + tracker/receipt + rewards/family/WhatsApp, inside an account. Prices hidden behind login is a known acquisition cost Ahmed accepted when choosing the wall over "login first + Continue as guest".
- **Trust must be earned at the wall:** since nothing shows before login, the login screen itself carries the trust burden (brand, tagline, minimal writing, info button). Any public price/trust pages would contradict the wall unless Ahmed revisits it.
- **Receipt/accounts:** paper-style shareable receipt (OMD- reference) and accounts were built into the prototype 13 Dec before the wall decision; with the wall, accounts are now the entry point, not an optional conversion hook.

## Account flow & logo decided — 13 Dec 2026 (Ahmed)
- **Account creation:** name + phone/email + password are required before any access. Login is always with that password. **OTP is used only for password recovery** (forgot password → 6-digit code → set a new password). This supersedes the earlier phone-OTP login wording above. Built into the prototype the same day, on the same minimal login screen.
- **Logo:** Ahmed supplied/chose the official logo — green circular emblem (big O with orbit ring, SIM chip centre, WiFi signal, Nigeria map/Lagos skyline) — over three generated options, plus a matching banner/brand board. The banner's "Guest Checkout" tile was corrected to "Secure Account" to match the login wall. Logo is built into the prototype (login wall, header, settings, receipt, page icon).
