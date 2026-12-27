import { createHmac, timingSafeEqual } from 'node:crypto';

// The 20 values Paymob signs, in the order it joins them.
// https://developers.paymob.com/paymob-docs/developers/webhook-callbacks-and-hmac/hmac/hmac-transaction-callback
// "error_occured" is Paymob's spelling.
export const SIGNED_FIELDS = [
  'amount_cents',
  'created_at',
  'currency',
  'error_occured',
  'has_parent_transaction',
  'id',
  'integration_id',
  'is_3d_secure',
  'is_auth',
  'is_capture',
  'is_refunded',
  'is_standalone_payment',
  'is_voided',
  'order.id',
  'owner',
  'pending',
  'source_data.pan',
  'source_data.sub_type',
  'source_data.type',
  'success',
] as const;

export type SignedField = (typeof SIGNED_FIELDS)[number];
export type SignedValues = Record<SignedField, string>;

/** The signature Paymob would send for these values. */
export function sign(values: SignedValues, secret: string): string {
  const text = SIGNED_FIELDS.map((field) => values[field]).join('');
  return createHmac('sha512', secret).update(text).digest('hex');
}

/** Compares in constant time, so the answer doesn't leak how close a guess was. */
export function signatureMatches(values: SignedValues, received: string, secret: string): boolean {
  if (!/^[0-9a-f]{128}$/i.test(received)) return false;
  return timingSafeEqual(Buffer.from(received, 'hex'), Buffer.from(sign(values, secret), 'hex'));
}

const WHOLE_NUMBER = /^(0|[1-9]\d*)$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})?$/;

const FORMATS: Partial<Record<SignedField, RegExp>> = {
  amount_cents: WHOLE_NUMBER,
  created_at: TIMESTAMP,
  currency: /^[A-Z]{3}$/,
  id: WHOLE_NUMBER,
  integration_id: WHOLE_NUMBER,
  'order.id': WHOLE_NUMBER,
  owner: WHOLE_NUMBER,
};

// Turns one received value into the text Paymob signed, or null if it has the wrong shape.
//
// The shape matters. Paymob joins the values with nothing between them, so
// amount "100" + date "2026-01-05..." signs the same text as "1002026" + "-01-05...".
// Insisting on a full date leaves only one way to split the two.
export function toSignedText(field: SignedField, value: unknown): string | null {
  if (field.startsWith('source_data.')) {
    // Paymob doesn't document how it signs an empty value. If "" is wrong, the
    // signature won't match and the callback is refused.
    if (value === null || value === undefined) return '';
    return typeof value === 'string' ? value : null;
  }

  const format = FORMATS[field];
  if (!format) {
    const text = String(value);
    return text === 'true' || text === 'false' ? text : null;
  }

  if (typeof value === 'number' && !Number.isSafeInteger(value)) return null;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const text = String(value);
  return format.test(text) ? text : null;
}
