import { SIGNED_FIELDS, sign } from './signature.ts';
import type { SignedValues } from './signature.ts';

export interface FakeTransaction {
  id: number;
  orderId: number;
  amountCents: number;
  currency: string;
  createdAt: string;
  integrationId: number;
  owner: number;
  success: boolean;
  pending: boolean;
  isAuth: boolean;
  isRefunded: boolean;
  isVoided: boolean;
  /** The transaction being refunded, voided or captured. */
  parentId: number | null;
  /** Your own order reference. Paymob does not sign it. */
  merchantOrderId: string | null;
}

export interface FakeCallback {
  body: { type: 'TRANSACTION'; obj: Record<string, any> };
  hmac: string;
}

const DEFAULTS: FakeTransaction = {
  id: 900000001,
  orderId: 700000001,
  amountCents: 10000,
  currency: 'EGP',
  createdAt: '2026-01-05T12:30:00.123456',
  integrationId: 1234567,
  owner: 55555,
  success: true,
  pending: false,
  isAuth: false,
  isRefunded: false,
  isVoided: false,
  parentId: null,
  merchantOrderId: 'TEST-1',
};

/** Builds a made-up callback and signs it the way Paymob does. */
export function fakeCallback(secret: string, changes: Partial<FakeTransaction> = {}): FakeCallback {
  const transaction = { ...DEFAULTS, ...changes };
  const obj = {
    id: transaction.id,
    pending: transaction.pending,
    amount_cents: transaction.amountCents,
    success: transaction.success,
    is_auth: transaction.isAuth,
    is_capture: false,
    is_standalone_payment: true,
    is_voided: transaction.isVoided,
    is_refunded: transaction.isRefunded,
    is_3d_secure: true,
    integration_id: transaction.integrationId,
    has_parent_transaction: transaction.parentId !== null,
    order: { id: transaction.orderId, merchant_order_id: transaction.merchantOrderId },
    created_at: transaction.createdAt,
    currency: transaction.currency,
    source_data: { pan: '2346', type: 'card', sub_type: 'MasterCard' },
    error_occured: false,
    is_live: false,
    owner: transaction.owner,
    parent_transaction: transaction.parentId,
  };

  const values = {} as SignedValues;
  for (const field of SIGNED_FIELDS) {
    const [name = '', nestedName] = field.split('.');
    const value = (obj as Record<string, any>)[name];
    values[field] = String(nestedName ? value[nestedName] : value);
  }
  return { body: { type: 'TRANSACTION', obj }, hmac: sign(values, secret) };
}

export interface Scenario {
  name: string;
  /** What the request is, in a few words. */
  sends: string;
  /** `accept` is a 2xx answer, `reject` is a 4xx. With `any`, both are reasonable. */
  expect: 'accept' | 'reject' | 'any';
  /** What to look for in your own data afterwards. A status code can't show this. */
  then?: string;
  body: FakeCallback['body'];
  hmac: string | null;
}

/** The callbacks the `check` command sends, in order. */
export function buildScenarios(secret: string, changes: Partial<FakeTransaction> = {}): Scenario[] {
  const base = { ...DEFAULTS, ...changes };
  const make = (idOffset: number, overrides: Partial<FakeTransaction> = {}) =>
    fakeCallback(secret, { ...base, id: base.id + idOffset, ...overrides });

  const paid = make(0);

  const editedAmount = make(1);
  editedAmount.body.obj.amount_cents += 100;

  // Moves the year out of the date and onto the end of the amount.
  // The joined text is unchanged, so the signature still matches.
  const movedDigits = make(2);
  const date: string = movedDigits.body.obj.created_at;
  movedDigits.body.obj.amount_cents = Number(`${base.amountCents}${date.slice(0, 4)}`);
  movedDigits.body.obj.created_at = date.slice(4);

  // The same trick, giving one payment a second transaction ID.
  const shortId = base.id + 3;
  const movedId = fakeCallback(secret, { ...base, id: Number(`${shortId}1`) });
  movedId.body.obj.id = shortId;
  movedId.body.obj.integration_id = Number(`1${base.integrationId}`);

  const otherOrder = make(0);
  otherOrder.body.obj.order.merchant_order_id = 'SOMEONE-ELSES-ORDER';

  return [
    {
      name: 'no-signature',
      sends: 'a payment with no hmac',
      expect: 'reject',
      body: make(4).body,
      hmac: null,
    },
    {
      name: 'wrong-signature',
      sends: 'a payment signed with another secret',
      expect: 'reject',
      body: make(5).body,
      hmac: fakeCallback(`${secret}-wrong`, { ...base, id: base.id + 5 }).hmac,
    },
    {
      name: 'edited-amount',
      sends: 'a signed payment with the amount changed',
      expect: 'reject',
      ...editedAmount,
    },
    {
      name: 'moved-digits',
      sends: 'the year moved from the date to the amount (hmac still matches)',
      expect: 'reject',
      ...movedDigits,
    },
    {
      name: 'moved-id',
      sends: 'a digit moved between two IDs (hmac still matches)',
      expect: 'reject',
      ...movedId,
    },
    {
      name: 'declined',
      sends: 'a declined payment',
      expect: 'accept',
      then: 'the order is not paid',
      ...make(6, { success: false }),
    },
    {
      name: 'pending',
      sends: 'a payment that is still pending',
      expect: 'accept',
      then: 'the order is not paid yet',
      ...make(7, { success: false, pending: true }),
    },
    {
      name: 'wrong-price',
      sends: 'a real payment for 1 cent',
      expect: 'any',
      then: 'the order is not paid',
      ...make(8, { amountCents: 1 }),
    },
    {
      name: 'paid',
      sends: 'a normal payment',
      expect: 'accept',
      then: 'the order is paid',
      ...paid,
    },
    {
      name: 'duplicate',
      sends: 'the same payment again',
      expect: 'accept',
      then: 'nothing was delivered or credited twice',
      ...paid,
    },
    {
      name: 'other-order',
      sends: 'the same payment with merchant_order_id changed (hmac still matches)',
      expect: 'any',
      then: 'SOMEONE-ELSES-ORDER is not paid',
      ...otherOrder,
    },
    {
      name: 'refund',
      sends: 'the refund, which also says success: true',
      expect: 'accept',
      then: 'no new payment was recorded',
      ...make(9, { parentId: base.id }),
    },
    {
      name: 'refunded',
      sends: 'the first payment, now marked as refunded',
      expect: 'accept',
      then: 'the order shows the refund',
      ...make(0, { isRefunded: true }),
    },
  ];
}
