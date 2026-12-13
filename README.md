![OmooData](banner.png)

# OmooData

**Data sharp-sharp, refund sharp-sharp.**

OmooData is a Nigerian data subscription platform built for everyone — students, workers, families, and businesses — that wins on reliability and trust, not just price.

> **Core promise: Data in seconds. If anything fails, your refund is initiated within minutes, back to where you paid from. No wallet trap.**

## Why OmooData

Most VTU sites share the same failures: debited accounts with no data delivered, long invisible "pending" delays, refunds you have to chase support for, forced wallet funding, and confusing plan types. OmooData is built to fix those:

- **Guest checkout** — buy with a phone number and payment. No account, no pre-funding. An optional wallet exists for repeat buyers who want it.
- **Auto-refund to source** — if delivery fails, the refund is initiated within minutes back to your bank/card/wallet. You never have to ask.
- **Live order tracker** — paid → processing → delivered / failed → refunded, with timestamps and a receipt for every order.
- **Plain-language plans** — size, validity, plan type explained, price per GB, and balance-check code, so you know exactly what you bought.
- **Wrong-number protection** — big confirmation of number + network before payment, saved beneficiaries, manual override for ported numbers.
- **Family sharing** — pick a total amount, assign percentages per family member, and each person gets their own subscription on their own network in one action. Leftover change returns to the admin's wallet.
- **Smart Refill** — opt-in predicted/scheduled refills from your buying pattern, with reminders before any charge, so data doesn't finish by surprise.
- **Rewards** — daily check-in coins (unlocked after ₦10,000 cumulative purchases) and cashback (0.5% guest / 1% wallet), capped to stay sustainable.
- **WhatsApp premium top-up** — wallet users can refill by WhatsApp command; if the wallet is empty, a payment link is sent instead.
- **Support in the corner** — a small floating chat bubble that never blocks buying, with human escalation.
- **6 languages** — English, Hausa, Fulfulde, Yoruba, Igbo, and Nigerian Pidgin, with Bright / Dark / Sunset themes.

## Launch scope

- **Networks at launch:** MTN, Airtel, T2. Glo is cancelled at launch (margin too thin) and returns in an update once customer numbers / a cheaper source justify it.
- **One provider only** — chosen by Phase 0 testing. Two providers risk duplicate delivery when a timed-out order delivers late after a failover retry; safe retry rules and auto-refund on unconfirmed delivery protect the customer instead.
- **"Big pocket" float** — transactions draw from pre-funded provider float first; successful customer payments settle back and replenish it, with daily reconciliation and low-float alerts.
- **Fraud controls** — server-side payment verification before delivery, velocity limits, a manual review queue for flagged orders, and dispute holds.
- **No ads.** Revenue comes from transactions.

Later phases add electricity, cable TV, and exam PINs, loyalty tiers with emergency borrow, and a reseller program — sequenced in the whitepaper so nothing is deleted, just ordered.

## Status

Prototype stage. A working front-end prototype with a simulated back end (simulated payments and provider) demonstrates every screen and flow. The production build keeps that design and adds the real provider API, payment gateway, database, security, and reconciliation.

Full project definition, economics, roadmap, and decisions: see [WHITEPAPER.md](WHITEPAPER.md).
