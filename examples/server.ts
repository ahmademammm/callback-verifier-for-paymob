// A small shop with two made-up orders, kept in memory.
//
//   PAYMOB_HMAC_SECRET=dev-secret node examples/server.ts
//
// In a real project the import is 'callback-verifier-for-paymob'.
import { createServer } from 'node:http';
import { matchesOrder, verifyCallback } from '../src/index.ts';

const secret = process.env.PAYMOB_HMAC_SECRET;
if (!secret) throw new Error('Set PAYMOB_HMAC_SECRET first.');

const orders = [
  { reference: 'TEST-1', paymobOrderId: '700000001', amountCents: 10000, currency: 'EGP', status: 'waiting', deliveries: 0 },
  { reference: 'SOMEONE-ELSES-ORDER', paymobOrderId: '700000002', amountCents: 10000, currency: 'EGP', status: 'waiting', deliveries: 0 },
];
const seen = new Set<string>();

function handle(body: string, hmac: string | null): number {
  const result = verifyCallback({ body, hmac }, { secret: secret!, integrationIds: [1234567], owner: 55555 });
  if (!result.ok) return result.reason === 'unsupported_type' ? 200 : 400;

  // In a real shop, saving the key and updating the order belong in one database transaction.
  if (seen.has(result.key)) return 200;
  seen.add(result.key);

  const { payment, state } = result;
  // Look the order up by Paymob's order ID. merchant_order_id isn't signed.
  const order = orders.find((o) => o.paymobOrderId === payment.orderId);
  if (!order) return 200;

  // A valid signature doesn't mean the right price, so compare that too.
  if (state === 'paid' && order.status === 'waiting' && matchesOrder(payment, order)) {
    order.status = 'paid';
    order.deliveries += 1;
  }
  if (state === 'refunded' || state === 'voided') order.status = state;
  return 200;
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  if (request.method === 'GET' && url.pathname === '/orders') {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(orders, null, 2));
    return;
  }
  if (request.method !== 'POST' || url.pathname !== '/webhook') {
    response.writeHead(404).end();
    return;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  response.writeHead(handle(Buffer.concat(chunks).toString('utf8'), url.searchParams.get('hmac'))).end();
});

server.listen(Number(process.env.PORT ?? 3000), '127.0.0.1', () => {
  const address = server.address();
  console.log(`Listening on http://127.0.0.1:${typeof address === 'object' ? address?.port : ''}`);
});
