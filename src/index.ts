import { SIGNED_FIELDS, signatureMatches, toSignedText } from './signature.ts';
import type { SignedField, SignedValues } from './signature.ts';

export { SIGNED_FIELDS } from './signature.ts';

export interface VerifyOptions {
  /** The HMAC secret from your Paymob dashboard. */
  secret: string;
  /** The integrations you accept payments from. Leave test integrations out in production. */
  integrationIds: Array<string | number>;
  /** The `owner` value in your callbacks. Optional, but it pins down the order ID. */
  owner?: string | number;
}

/**
 * - `paid`: a normal payment went through
 * - `authorized`: the money is held but not captured
 * - `refunded`: all or part of this payment was refunded
 * - `follow-up`: belongs to an earlier transaction, such as a refund, void or capture
 */
export type PaymentState =
  | 'paid'
  | 'authorized'
  | 'pending'
  | 'failed'
  | 'refunded'
  | 'voided'
  | 'follow-up';

/** Every value here is covered by the signature. IDs are strings. */
export interface Payment {
  id: string;
  orderId: string;
  amountCents: number;
  currency: string;
  createdAt: string;
  integrationId: string;
  owner: string;
  success: boolean;
  pending: boolean;
  isAuth: boolean;
  isCapture: boolean;
  isRefunded: boolean;
  isVoided: boolean;
  hasParent: boolean;
}

export type FailureReason =
  | 'missing_hmac'
  | 'malformed'
  | 'unsupported_type'
  | 'bad_signature'
  | 'unknown_integration'
  | 'unknown_owner';

export interface Failure {
  ok: false;
  reason: FailureReason;
  /** The first field that had the wrong shape, when the reason is `malformed`. */
  field?: SignedField;
}

export interface VerifiedRedirect {
  ok: true;
  state: PaymentState;
  payment: Payment;
}

export interface VerifiedCallback extends VerifiedRedirect {
  /** Store this with a unique constraint to skip repeated callbacks. */
  key: string;
  /** The transaction as received. Anything that isn't in `payment` could have been edited. */
  unsigned: Record<string, unknown>;
}

/** Checks the POST callback Paymob sends to your server. */
export function verifyCallback(
  input: { body: unknown; hmac: string | null | undefined },
  options: VerifyOptions,
): VerifiedCallback | Failure {
  const body = asObject(typeof input.body === 'string' ? parseJson(input.body) : input.body);
  if (!body) return { ok: false, reason: 'malformed' };
  if (body.type !== 'TRANSACTION') return { ok: false, reason: 'unsupported_type' };

  const transaction = asObject(body.obj);
  if (!transaction) return { ok: false, reason: 'malformed' };

  const result = verify((field) => readPath(transaction, field), input.hmac, options);
  if (!result.ok) return result;
  return { ...result, key: callbackKey(result.payment, result.state), unsigned: transaction };
}

/**
 * Checks the query string on the page the customer returns to.
 * Use it to choose which message to show, never to mark an order as paid.
 */
export function verifyRedirect(
  query: URLSearchParams,
  options: VerifyOptions,
): VerifiedRedirect | Failure {
  const read = (name: string) => {
    const values = query.getAll(name);
    return values.length === 1 ? values[0] : undefined;
  };
  // Paymob's field list calls this order_id, but its sample URL uses order.
  const readField = (field: SignedField) =>
    field === 'order.id' ? (read('order') ?? read('order_id')) : read(field);

  return verify(readField, read('hmac'), options);
}

/** True when the payment is for this order, at this price. */
export function matchesOrder(
  payment: Payment,
  order: { paymobOrderId: string | number; amountCents: number; currency: string },
): boolean {
  return (
    payment.orderId === String(order.paymobOrderId) &&
    payment.amountCents === order.amountCents &&
    payment.currency === order.currency
  );
}

function verify(
  read: (field: SignedField) => unknown,
  hmac: string | null | undefined,
  options: VerifyOptions,
): VerifiedRedirect | Failure {
  const integrationIds = checkOptions(options);
  if (typeof hmac !== 'string' || hmac === '') return { ok: false, reason: 'missing_hmac' };

  const values = {} as SignedValues;
  for (const field of SIGNED_FIELDS) {
    const text = toSignedText(field, read(field));
    if (text === null) return { ok: false, reason: 'malformed', field };
    values[field] = text;
  }

  const payment = toPayment(values);
  if (!Number.isSafeInteger(payment.amountCents)) {
    return { ok: false, reason: 'malformed', field: 'amount_cents' };
  }

  if (!signatureMatches(values, hmac, options.secret)) return { ok: false, reason: 'bad_signature' };
  if (!integrationIds.includes(payment.integrationId)) {
    return { ok: false, reason: 'unknown_integration' };
  }
  if (options.owner !== undefined && payment.owner !== String(options.owner)) {
    return { ok: false, reason: 'unknown_owner' };
  }
  return { ok: true, state: stateOf(payment, values), payment };
}

function checkOptions(options: VerifyOptions): string[] {
  if (!options.secret) throw new TypeError('secret is required');
  const ids = options.integrationIds.map(String);
  if (ids.length === 0) throw new TypeError('integrationIds needs at least one ID');

  // The transaction ID is signed right before the integration ID with nothing in
  // between. With 123 and 23 both allowed, "9123" could be read as 9+123 or 91+23.
  for (const id of ids) {
    const longer = ids.find((other) => other !== id && other.endsWith(id));
    if (longer) {
      throw new TypeError(`integration ID ${longer} ends with ${id}; verify them separately`);
    }
  }
  return ids;
}

function toPayment(values: SignedValues): Payment {
  const flag = (field: SignedField) => values[field] === 'true';
  return {
    id: values.id,
    orderId: values['order.id'],
    amountCents: Number(values.amount_cents),
    currency: values.currency,
    createdAt: values.created_at,
    integrationId: values.integration_id,
    owner: values.owner,
    success: flag('success'),
    pending: flag('pending'),
    isAuth: flag('is_auth'),
    isCapture: flag('is_capture'),
    isRefunded: flag('is_refunded'),
    isVoided: flag('is_voided'),
    hasParent: flag('has_parent_transaction'),
  };
}

function stateOf(payment: Payment, values: SignedValues): PaymentState {
  // This has to come first. A refund is a transaction of its own, and when it works
  // it says success: true. When it fails, the original payment is still fine.
  if (payment.hasParent) return 'follow-up';
  if (payment.pending) return 'pending';
  if (!payment.success || values.error_occured === 'true') return 'failed';
  if (payment.isVoided) return 'voided';
  if (payment.isRefunded) return 'refunded';
  if (payment.isAuth) return 'authorized';
  return 'paid';
}

// The transaction ID alone isn't enough: a refund sends the original payment again
// with the same ID and is_refunded switched on.
function callbackKey(payment: Payment, state: PaymentState): string {
  if (state !== 'follow-up') return `${payment.id}:${state}`;
  const outcome = payment.pending ? 'pending' : payment.success ? 'success' : 'failed';
  return `${payment.id}:follow-up:${outcome}`;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function readPath(source: Record<string, unknown>, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => asObject(value)?.[key], source);
}
