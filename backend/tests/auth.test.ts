import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.ts";
import { AuditLog } from "../src/audit.ts";
import { AuthService } from "../src/auth/service.ts";

function makeAuth() {
  const delivered: { otp: string }[] = [];
  const auth = new AuthService(loadConfig({ NODE_ENV: "test" }), new AuditLog(), (_u, otp) => delivered.push({ otp }));
  return { auth, delivered };
}

test("signup name+phone+password, login, duplicate rejected", async () => {
  const { auth } = makeAuth();
  const { user, tokens } = await auth.signup({ name: "Ahmed Test", phone: "08031234567", password: "password123" });
  assert.equal((user as any).phone, "+2348031234567");
  assert.ok(tokens.access_token);
  await assert.rejects(() => auth.signup({ name: "Other", phone: "+2348031234567", password: "password123" }), /already exists/);
  const login = await auth.login({ identifier: "08031234567", password: "password123" });
  assert.ok(login.tokens.refresh_token);
  await assert.rejects(() => auth.login({ identifier: "08031234567", password: "wrong-password" }), /Wrong/);
});
test("signup email-only works; identifier required", async () => {
  const { auth } = makeAuth();
  const { user } = await auth.signup({ name: "Email User", email: "User@Example.com", password: "password123" });
  assert.equal((user as any).email, "user@example.com");
  await assert.rejects(() => auth.signup({ name: "No Id", password: "password123" }));
});
test("refresh rotates and old token dies; logout revokes", async () => {
  const { auth } = makeAuth();
  const { tokens } = await auth.signup({ name: "Rotate Me", phone: "08051234567", password: "password123" });
  const next = auth.refreshTokens(tokens.refresh_token);
  assert.notEqual(next.refresh_token, tokens.refresh_token);
  assert.throws(() => auth.refreshTokens(tokens.refresh_token));
  auth.logout(next.refresh_token);
  assert.throws(() => auth.refreshTokens(next.refresh_token));
});
test("OTP recovery only: reset works once, sessions invalidated", async () => {
  const { auth, delivered } = makeAuth();
  const { tokens } = await auth.signup({ name: "Recover Me", email: "r@example.com", password: "password123" });
  auth.requestPasswordRecovery("r@example.com");
  assert.equal(delivered.length, 1);
  const otp = delivered[0].otp;
  await assert.rejects(() => auth.resetPassword({ identifier: "r@example.com", otp: "000000", new_password: "newpassword123" }));
  await auth.resetPassword({ identifier: "r@example.com", otp, new_password: "newpassword123" });
  await assert.rejects(() => auth.resetPassword({ identifier: "r@example.com", otp, new_password: "another12345" }));
  assert.throws(() => auth.refreshTokens(tokens.refresh_token));
  const login = await auth.login({ identifier: "r@example.com", password: "newpassword123" });
  assert.ok(login.tokens.access_token);
});
test("recovery request does not enumerate accounts", async () => {
  const { auth, delivered } = makeAuth();
  assert.deepEqual(auth.requestPasswordRecovery("nobody@example.com"), { ok: true });
  assert.equal(delivered.length, 0);
});
test("login lockout after repeated failures", async () => {
  const { auth } = makeAuth();
  await auth.signup({ name: "Lock Me", phone: "08021234567", password: "password123" });
  for (let i = 0; i < 5; i++) {
    await assert.rejects(() => auth.login({ identifier: "08021234567", password: "wrong-password" }));
  }
  await assert.rejects(() => auth.login({ identifier: "08021234567", password: "password123" }), /Too many/);
});
