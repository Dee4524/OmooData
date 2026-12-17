import type { NetworkCode } from "./money.ts";

// Nigerian mobile prefixes (first 4 digits of 0-prefixed form). Indicative;
// ported numbers exist, so detection only WARNS, never blocks.
const PREFIXES: Record<NetworkCode, string[]> = {
  MTN: ["0703", "0706", "0803", "0806", "0810", "0813", "0814", "0816", "0903", "0906", "0913", "0916"],
  AIRTEL: ["0701", "0708", "0802", "0808", "0812", "0901", "0902", "0904", "0907", "0912"],
  GLO: ["0705", "0805", "0807", "0811", "0815", "0905", "0915"],
  T2: ["0809", "0817", "0818", "0908", "0909"],
};

/** Normalize Nigerian phone to +234XXXXXXXXXX, or null if invalid. */
export function normalizePhone(raw: string): string | null {
  const digits = raw.replace(/[\s()-]/g, "");
  let national: string | null = null;
  if (/^\+234\d{10}$/.test(digits)) national = digits.slice(4);
  else if (/^234\d{10}$/.test(digits)) national = digits.slice(3);
  else if (/^0\d{10}$/.test(digits)) national = digits.slice(1);
  else if (/^\d{10}$/.test(digits)) national = digits;
  if (!national || !/^[789]\d{9}$/.test(national)) return null;
  return `+234${national}`;
}

export function detectNetwork(phoneE164: string): NetworkCode | null {
  const local = "0" + phoneE164.slice(4); // +234XXXXXXXXXX -> 0XXXXXXXXXX
  const prefix = local.slice(0, 4);
  for (const [network, prefixes] of Object.entries(PREFIXES)) {
    if (prefixes.includes(prefix)) return network as NetworkCode;
  }
  return null;
}

export function normalizeEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}
