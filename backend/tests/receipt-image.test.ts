import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const pub = (f: string) => readFileSync(new URL(`../public/${f}`, import.meta.url), "utf8");
const front = (f: string) => readFileSync(new URL(`../../omoodata-frontend/${f}`, import.meta.url), "utf8");

test("receipt: branded PNG image share, never text-only primary", () => {
  const app = pub("app.js");
  // canvas-generated branded receipt
  assert.match(app, /document\.createElement\('canvas'\)/);
  assert.match(app, /c\.width=W;c\.height=H/);
  assert.match(app, /Data sharp-sharp, refund sharp-sharp/);
  assert.match(app, /loadImg\('assets\/logo\.svg'\)/);
  assert.match(app, /NET_LOGO\[o\.network\]/);
  assert.match(app, /maskPhone\(o\.phone\)/);
  assert.match(app, /Africa\/Lagos/);
  assert.match(app, /Support 7am–10pm WAT/);
  // share as image file with download fallback
  assert.match(app, /new File\(\[blob\],'omoodata-receipt-'\+o\.ref\+'\.png',\{type:'image\/png'\}\)/);
  assert.match(app, /navigator\.canShare\(\{files:\[file\]\}\)/);
  // image only, no writeup: share payload is files alone (no text/title caption)
  assert.match(app, /navigator\.share\(\{files:\[file\]\}\)/);
  assert.doesNotMatch(app, /navigator\.share\(\{[^}]*\btext\b[^}]*\}\)/);
  assert.doesNotMatch(app, /navigator\.share\(\{[^}]*\btitle\b[^}]*\}\)/);
  // Copy text stays a separate explicit action
  assert.match(app, /navigator\.clipboard\.writeText\(text\)/);
  // preview must render under CSP: data-URL preview + blob: allowed
  assert.match(app, /img\.src=c\.toDataURL\('image\/png'\)/);
  const security = readFileSync(new URL("../src/security/security.ts", import.meta.url), "utf8");
  assert.match(security, /img-src 'self' data: blob:/);
  assert.match(app, /Share receipt image/);
  assert.match(app, /Download PNG/);
  assert.match(app, /Copy text/);
  assert.match(app, /AbortError/);
  // old text-only share / txt download gone
  assert.doesNotMatch(app, /navigator\.share\(\{title:'OmooData receipt',text\}\)/);
  assert.doesNotMatch(app, /text\/plain/);
  assert.doesNotMatch(app, /printReceipt/);
  // preview must override .receipt img{width:56px} logo rule (specificity)
  const css = pub("styles.css");
  assert.match(css, /\.receipt img\.receiptPreview\{width:100%;height:auto;max-width:100%;display:block/);
  assert.match(css, /\.receipt\{[^}]*width:100%;max-width:min\(380px,100%\)/);
  // both frontend copies in sync
  assert.equal(front("app.js"), app);
  assert.equal(front("api.js"), pub("api.js"));
  assert.equal(front("styles.css"), pub("styles.css"));
  // payment method exposed for receipt
  assert.match(pub("api.js"), /pay: o\.payment_method/);
});
