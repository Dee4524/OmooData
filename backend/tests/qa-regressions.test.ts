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
