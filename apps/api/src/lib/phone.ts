import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js/max';

export interface NormalizedPhone {
  ok: true;
  e164: string;
  country: string | undefined;
  type: string | undefined;
}
export interface InvalidPhone {
  ok: false;
  reason: string;
}

/** Normalize any user-entered phone number to E.164. Rejects malformed numbers. */
export function normalizePhone(raw: string | null | undefined, defaultCountry = 'US'): NormalizedPhone | InvalidPhone {
  const input = String(raw ?? '').trim();
  if (!input) return { ok: false, reason: 'Phone number is empty' };
  if (/[a-z]/i.test(input.replace(/ext\.?|x/gi, ''))) return { ok: false, reason: 'Phone number contains letters' };
  const parsed = parsePhoneNumberFromString(input, defaultCountry.toUpperCase() as CountryCode);
  if (!parsed) return { ok: false, reason: 'Phone number could not be parsed' };
  if (!parsed.isValid()) return { ok: false, reason: 'Phone number is not valid for its country' };
  return { ok: true, e164: parsed.number, country: parsed.country, type: parsed.getType() };
}

export function isE164(value: string): boolean {
  return /^\+[1-9]\d{6,14}$/.test(value);
}
