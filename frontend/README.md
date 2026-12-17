# OmooData Frontend — Stages 1 + 3

Complete website design + responsive frontend. Plain HTML/CSS/JS, no build
deps, mobile-first, ultra-light. **Mock data — no real money.**

## Preview
```bash
cd frontend   # or omoodata-frontend locally
python3 -m http.server 8080
# open http://localhost:8080  (phone: same Wi-Fi, http://<pc-ip>:8080)
```
Or VS Code desktop + Live Server. (Live Server unavailable in VS Code web.)

Demo: any phone/email + 8-char password logs in. Recovery code `123456`.

## Screens
Login wall (name+phone/email+password, OTP recovery only) · Home buy
data/airtime MTN/Airtel/T2/Glo (Glo no cashback) · wallet open balance +
eye toggle · recent 3 · orders/tracker/receipt · family % gifting ·
rewards/check-in · settings themes (Bright/Dark/Sunset) + languages ·
support bubble · minimal writing, info buttons.

## Connect to backend (Stage 4)
`api.js` is the only swap point: set `MODE='live'`, `BASE='/v1'`.
Shapes mirror backend endpoints; money kobo in live mode.

## Files
`index.html` · `styles.css` · `api.js` (mock/live layer) · `app.js` ·
`assets/logo.png`
