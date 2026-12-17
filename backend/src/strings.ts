// English first; one strings file so Pidgin/Hausa/Yoruba/Igbo can be added later.
// API responses carry message_key + fallback message.
export const strings: Record<string, string> = {
  "error.validation": "Check the details and try again.",
  "error.unauthorized": "Please log in.",
  "error.invalid_credentials": "Wrong phone/email or password.",
  "error.account_exists": "An account with that phone or email already exists.",
  "error.locked": "Too many attempts. Try again later.",
  "error.not_found": "Not found.",
  "error.otp_invalid": "That code is wrong or expired.",
  "error.margin_blocked": "This plan cannot be sold right now.",
  "auth.signup_ok": "Account created.",
  "catalogue.glo_no_cashback": "No cashback on Glo.",
  "error.insufficient_funds": "Your wallet balance is not enough for this.",
  "error.idempotency_conflict": "This request was already used with different details.",
  "error.invalid_transition": "That step is not allowed for this order right now.",
  "error.webhook_signature": "Payment confirmation could not be verified.",
  "error.payment_mismatch": "Payment details do not match this order.",
  "error.refund_failed": "Refund could not be completed yet. We are on it.",
  "order.delivered": "Data delivered.",
  "order.refund_initiated": "Refund started. It goes back to where you paid from.",
  "catalogue.network_mismatch": "This number looks like a different network. Check before you buy.",
};
export function t(key: string): string {
  return strings[key] ?? key;
}
