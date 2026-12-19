import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const pub = (f: string) => readFileSync(new URL(`../public/${f}`, import.meta.url), "utf8");
const front = (f: string) => readFileSync(new URL(`../../omoodata-frontend/${f}`, import.meta.url), "utf8");

test("qa frontend: no ?api= credential redirect, XSS escaping, real statuses", () => {
  const api = pub("api.js"), app = pub("app.js"), html = pub("index.html"), css = pub("styles.css");
  assert.doesNotMatch(api, /params\.get\('api'\)/);
  assert.match(api, /const BASE = '\/v1'/);
  assert.match(app, /const esc=/);
  assert.doesNotMatch(app, /\$\{v\}<\/p>/); // support message escaped
  assert.match(app, /esc\(v\)/);
  assert.match(app, /awaiting_payment:'⏳ Awaiting payment'/);
  assert.doesNotMatch(app, /status==='delivered'\?'✓ Delivered':'↩ Refund initiated'/);
  assert.match(api, /Promise\.allSettled/); // one endpoint cannot block login
  assert.match(api, /intentKey\('buy'/); // stable idempotency on retry
  assert.match(app, /loadFamily\(\)/); // saved circle loaded, not overwritten blind
  assert.match(app, /data-rm=/); // remove family member
  assert.match(html, /id="topupAmt"/);
  assert.match(html, /id="benList"/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /safe-area-inset-bottom\)\)/);
  for (const f of ["app.js", "api.js", "index.html", "styles.css"])
    assert.equal(front(f), pub(f), f + " in sync");
});

test("browser QA: support/logout/forgot/receipt/family/labels/language/rewards", () => {
  const api = pub("api.js"), app = pub("app.js"), html = pub("index.html");
  assert.match(api, /SUBJECT_AND_BODY_REQUIRED:'Write a message first/);
  assert.match(app, /Write a message first, then tap Send/);
  assert.match(app, /Logged out\. Log in again/);
  assert.doesNotMatch(app, /location\.reload\(\)/);
  assert.match(html, /id="recId"/); assert.match(html, /id="sendRec"/);
  assert.match(app, /navigator\.share\(\{files:\[file\]\}\)/);
  assert.doesNotMatch(app, /navigator\.share\(\{[^}]*\b(text|title)\b[^}]*\}\)/);
  assert.match(app, /Receipt PNG downloaded/);
  assert.doesNotMatch(app, /name:'Mum'/);
  assert.match(app, /target → gets/);
  assert.match(app, /Wallet · no cashback/);
  assert.match(app, /fmt2\(plan\.price\*r\)/);
  assert.match(app, /BALCODE=\{MTN:'\*323\*4#'/);
  assert.doesNotMatch(app, /modal\(e\.target\.value/);
  assert.match(app, /coins = \$\{fmt2/);
  assert.match(api, /prettyPlan/);
  assert.match(html, /Choose an amount/);
});
