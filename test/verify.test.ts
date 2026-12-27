import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { matchesOrder, SIGNED_FIELDS, verifyCallback, verifyRedirect } from '../src/index.ts';
import { sign } from '../src/signature.ts';
import type { SignedValues } from '../src/signature.ts';
import { buildScenarios, fakeCallback } from '../src/testing.ts';
import type { FakeCallback } from '../src/testing.ts';

const secret = 'made-up-secret';
const options = { secret, integrationIds: [1234567], owner: 55555 };

// Checks the HMAC and nothing else: join the fields, hash, compare.
function plainCheck({ body, hmac }: { body: FakeCallback['body']; hmac: string | null }): boolean {
  const text = SIGNED_FIELDS.map((path) => path.split('.').reduce<any>((v, key) => v[key], body.obj)).join('');
  return createHmac('sha512', secret).update(text).digest('hex') === hmac;
}

function scenario(name: string) {
  const found = buildScenarios(secret).find((s) => s.name === name);
  assert.ok(found, `no scenario called ${name}`);
  return found;
}

function accepted(callback: { body: unknown; hmac: string | null }) {
  const result = verifyCallback(callback, options);
  assert.ok(result.ok, JSON.stringify(result));
  return result;
}

// These values come from Paymob's documentation. The secret isn't copied here because
// Paymob hides part of it on this page; see "What has been tested" in the README.
const documented: SignedValues = {
  amount_cents: '100000',
  created_at: '2024-06-13T11:33:44.592345',
  currency: 'EGP',
  error_occured: 'false',
  has_parent_transaction: 'false',
  id: '192036465',
  integration_id: '4097558',
  is_3d_secure: 'true',
  is_auth: 'false',
  is_capture: 'false',
  is_refunded: 'false',
  is_standalone_payment: 'true',
  is_voided: 'false',
  'order.id': '217503754',
  owner: '302852',
  pending: 'false',
  'source_data.pan': '2346',
  'source_data.sub_type': 'MasterCard',
  'source_data.type': 'card',
  success: 'true',
};

test('joins the fields into the text shown in the Paymob docs', () => {
  assert.equal(
    SIGNED_FIELDS.map((field) => documented[field]).join(''),
    '1000002024-06-13T11:33:44.592345EGPfalsefalse1920364654097558truefalsefalsefalsetruefalse217503754302852false2346MasterCardcardtrue',
  );
});

const docsSecret = process.env.PAYMOB_DOCS_SECRET;
test('gives the signature shown in the Paymob docs', { skip: docsSecret ? false : 'needs PAYMOB_DOCS_SECRET' }, () => {
  assert.equal(
    sign(documented, docsSecret!),
    'fa8ac0b7f3852e60c50e7fdd4ea5ef0bda96030c19dea1d55df8c76d6c08ab1877774662cbb04981dc84839ad4da560bcc8cb53b8973548657f7e8f8d2e79930',
  );
});

test('accepts a normal payment, as an object or as raw JSON', () => {
  const callback = fakeCallback(secret);
  const result = accepted(callback);
  assert.equal(result.state, 'paid');
  assert.equal(result.payment.id, '900000001');
  assert.equal(result.payment.amountCents, 10000);
  assert.deepEqual(accepted({ ...callback, body: JSON.stringify(callback.body) }), result);
});

test('changing any signed field breaks the signature', () => {
  for (const path of SIGNED_FIELDS) {
    const callback = fakeCallback(secret);
    const keys = path.split('.');
    const last = keys.pop()!;
    const parent = keys.reduce<any>((v, key) => v[key], callback.body.obj);
    const value = parent[last];
    if (typeof value === 'boolean') parent[last] = !value;
    else if (typeof value === 'number') parent[last] = value + 1;
    else if (path === 'created_at') parent[last] = value.replace('2026', '2025');
    else if (path === 'currency') parent[last] = 'USD';
    else parent[last] = `${value}x`;
    assert.deepEqual(verifyCallback(callback, options), { ok: false, reason: 'bad_signature' }, path);
  }
});

test('refuses digits moved from the date to the amount', () => {
  const callback = scenario('moved-digits');
  assert.equal(callback.body.obj.amount_cents, 100002026);
  assert.equal(plainCheck(callback), true, 'a plain HMAC check is fooled');
  assert.deepEqual(verifyCallback(callback, options), { ok: false, reason: 'malformed', field: 'created_at' });
});

test('refuses digits moved between the transaction and integration IDs', () => {
  const callback = scenario('moved-id');
  assert.equal(plainCheck(callback), true, 'a plain HMAC check is fooled');
  assert.deepEqual(verifyCallback(callback, options), { ok: false, reason: 'unknown_integration' });
});

test('refuses digits moved between the order ID and the owner when owner is set', () => {
  const callback = fakeCallback(secret);
  callback.body.obj.order.id = 7000000015;
  callback.body.obj.owner = 5555;
  assert.equal(plainCheck(callback), true, 'a plain HMAC check is fooled');
  assert.deepEqual(verifyCallback(callback, options), { ok: false, reason: 'unknown_owner' });
  assert.equal(verifyCallback(callback, { secret, integrationIds: [1234567] }).ok, true, 'owner is what catches it');
});

test('a changed merchant_order_id still verifies, so it stays out of payment', () => {
  const result = accepted(scenario('other-order'));
  assert.equal((result.unsigned.order as any).merchant_order_id, 'SOMEONE-ELSES-ORDER');
  assert.equal(result.payment.orderId, '700000001');
  assert.equal(JSON.stringify(result.payment).includes('SOMEONE'), false);
});

test('a refund is not a new payment, even though it says success', () => {
  const callback = scenario('refund');
  assert.equal(callback.body.obj.success, true);
  assert.equal(accepted(callback).state, 'follow-up');
});

test('a refund that fails does not make the payment look failed', () => {
  const result = accepted(fakeCallback(secret, { parentId: 1, success: false }));
  assert.equal(result.state, 'follow-up');
  assert.equal(result.payment.success, false);
});

test('names the other states', () => {
  assert.equal(accepted(scenario('declined')).state, 'failed');
  assert.equal(accepted(scenario('pending')).state, 'pending');
  assert.equal(accepted(fakeCallback(secret, { isAuth: true })).state, 'authorized');
  assert.equal(accepted(fakeCallback(secret, { isVoided: true })).state, 'voided');
  assert.equal(accepted(fakeCallback(secret, { isRefunded: true })).state, 'refunded');
});

test('a repeated callback has the same key, a later change has a new one', () => {
  const paid = accepted(scenario('paid')).key;
  assert.equal(accepted(scenario('duplicate')).key, paid);
  assert.equal(accepted(scenario('other-order')).key, paid);
  assert.notEqual(accepted(scenario('refunded')).key, paid);
  assert.notEqual(
    accepted(fakeCallback(secret, { parentId: 1, pending: true })).key,
    accepted(fakeCallback(secret, { parentId: 1 })).key,
  );
});

test('explains why it refused', () => {
  const { body, hmac } = fakeCallback(secret);
  const reason = (input: { body: unknown; hmac: any }, more = {}) => {
    const result = verifyCallback(input, { ...options, ...more });
    return result.ok ? 'ok' : result.reason;
  };
  assert.equal(reason({ body, hmac: null }), 'missing_hmac');
  assert.equal(reason({ body, hmac: 'abc' }), 'bad_signature');
  assert.equal(reason({ body, hmac: ['a', 'b'] }), 'missing_hmac');
  assert.equal(reason({ body, hmac }, { secret: 'another' }), 'bad_signature');
  assert.equal(reason({ body, hmac }, { integrationIds: [99] }), 'unknown_integration');
  assert.equal(reason({ body, hmac }, { owner: 1 }), 'unknown_owner');
  assert.equal(reason({ body: { type: 'TOKEN', obj: {} }, hmac }), 'unsupported_type');
  for (const bad of ['not json', 'null', '[]', '{"type":"TRANSACTION"}', '{"type":"TRANSACTION","obj":{}}']) {
    assert.equal(reason({ body: bad, hmac }), 'malformed', bad);
  }
});

test('refuses numbers JavaScript cannot hold exactly', () => {
  const callback = fakeCallback(secret);
  callback.body.obj.id = 2 ** 60;
  assert.deepEqual(verifyCallback(callback, options), { ok: false, reason: 'malformed', field: 'id' });
});

test('reads empty card details as empty text', () => {
  const values = { ...documented, 'source_data.pan': '' };
  const obj: any = { ...values, order: { id: '217503754' }, source_data: { pan: null, sub_type: 'MasterCard', type: 'card' } };
  const result = verifyCallback(
    { body: { type: 'TRANSACTION', obj }, hmac: sign(values, secret) },
    { secret, integrationIds: [4097558] },
  );
  assert.equal(result.ok, true);
});

test('stops on settings that cannot be safe', () => {
  const callback = fakeCallback(secret);
  assert.throws(() => verifyCallback(callback, { secret: '', integrationIds: [1] }), /secret/);
  assert.throws(() => verifyCallback(callback, { secret, integrationIds: [] }), /at least one/);
  assert.throws(() => verifyCallback(callback, { secret, integrationIds: [123, 23] }), /ends with/);
});

function redirect(orderKey: string): URLSearchParams {
  const query = new URLSearchParams();
  // Redirect dates carry an offset in Paymob's sample. The + has to survive the URL.
  const values = { ...documented, created_at: '2024-06-25T15:16:25.910710+04:00' };
  for (const field of SIGNED_FIELDS) query.set(field === 'order.id' ? orderKey : field, values[field]);
  query.set('hmac', sign(values, secret));
  return new URLSearchParams(query.toString());
}

test('checks the redirect, with either name for the order ID', () => {
  for (const name of ['order', 'order_id']) {
    const result = verifyRedirect(redirect(name), { secret, integrationIds: [4097558] });
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(result.payment.orderId, '217503754');
    assert.equal('key' in result, false);
  }
});

test('refuses a redirect that was edited or repeats a field', () => {
  const settings = { secret, integrationIds: [4097558] };
  const edited = redirect('order');
  edited.set('success', 'false');
  assert.deepEqual(verifyRedirect(edited, settings), { ok: false, reason: 'bad_signature' });
  const repeated = redirect('order');
  repeated.append('amount_cents', '1');
  assert.deepEqual(verifyRedirect(repeated, settings), { ok: false, reason: 'malformed', field: 'amount_cents' });
});

test('matches an order by its Paymob ID, price and currency', () => {
  const { payment } = accepted(fakeCallback(secret));
  const order = { paymobOrderId: 700000001, amountCents: 10000, currency: 'EGP' };
  assert.equal(matchesOrder(payment, order), true);
  assert.equal(matchesOrder(payment, { ...order, paymobOrderId: 700000002 }), false);
  assert.equal(matchesOrder(payment, { ...order, amountCents: 10001 }), false);
  assert.equal(matchesOrder(payment, { ...order, currency: 'USD' }), false);
});
