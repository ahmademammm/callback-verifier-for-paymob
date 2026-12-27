import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const path = (name: string) => fileURLToPath(new URL(`../${name}`, import.meta.url));
const secret = 'made-up-secret';

async function run(args: string[], env: Record<string, string> = { PAYMOB_HMAC_SECRET: secret }) {
  const { PAYMOB_HMAC_SECRET: _, ...rest } = process.env;
  const child = spawn(process.execPath, [path('src/cli.ts'), ...args], { env: { ...rest, ...env } });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  const [code] = await once(child, 'close');
  return { code, output };
}

test('the example server passes, and its orders end up right', async (t) => {
  const server = spawn(process.execPath, [path('examples/server.ts')], {
    env: { ...process.env, PAYMOB_HMAC_SECRET: secret, PORT: '0' },
  });
  t.after(() => server.kill());
  const [line] = await once(server.stdout, 'data');
  const address = String(line).match(/http:\S+/)![0];

  const orders = async () => (await fetch(`${address}/orders`)).json() as Promise<any[]>;
  const check = (only: string) => run(['check', `${address}/webhook`, '--only', only]);

  const refused = await check('no-signature,wrong-signature,edited-amount,moved-digits,moved-id,declined,pending,wrong-price');
  assert.equal(refused.code, 0, refused.output);
  assert.equal((await orders())[0].status, 'waiting');

  const paid = await check('paid,duplicate,other-order,refund');
  assert.equal(paid.code, 0, paid.output);
  const [mine, other] = await orders();
  assert.equal(mine.status, 'paid');
  assert.equal(mine.deliveries, 1);
  assert.equal(other.status, 'waiting');

  const all = await run(['check', `${address}/webhook`]);
  assert.equal(all.code, 0, all.output);
  assert.match(all.output, /13 of 13 answered as expected/);
  assert.equal((await orders())[0].status, 'refunded');
  assert.equal((await orders())[0].deliveries, 1);
  assert.equal(all.output.includes(secret), false);
});

test('a handler that says yes to everything fails the five forged callbacks', async (t) => {
  const server = createServer((request, response) => {
    request.resume();
    response.end('ok');
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;

  const result = await run(['check', `http://127.0.0.1:${port}/webhook`]);
  assert.equal(result.code, 1);
  assert.equal(result.output.match(/^FAIL/gm)?.length, 5, result.output);
});

test('a crash or silence is not counted as a refusal', async (t) => {
  const server = createServer((request, response) => {
    request.resume();
    if (new URL(request.url!, 'http://x').searchParams.has('hmac')) return; // never answers
    response.writeHead(500).end();
  }).listen(0, '127.0.0.1');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;

  const result = await run(['check', `http://127.0.0.1:${port}/`, '--only', 'no-signature,wrong-signature', '--timeout', '200']);
  assert.equal(result.code, 1);
  assert.match(result.output, /FAIL no-signature\s+500/);
  assert.match(result.output, /FAIL wrong-signature\s+no answer in 200 ms/);
});

test('refuses to run when something is missing or risky', async () => {
  const cases: Array<[string[], RegExp, Record<string, string>?]> = [
    [['check'], /full address/],
    [['check', 'ftp://localhost/'], /http:/],
    [['check', 'https://shop.example/webhook'], /isn't on this machine/],
    [['check', 'http://localhost.shop.example/'], /isn't on this machine/],
    [['check', 'http://localhost:1/'], /Set PAYMOB_HMAC_SECRET/, {}],
    [['check', 'http://localhost:1/', '--amount', '10.5'], /whole number/],
    [['check', 'http://localhost:1/', '--only', 'nope'], /No check called/],
    [['check', 'http://localhost:1/', '--nope'], /Unknown option/],
    [['send'], /Unknown command/],
  ];
  for (const [args, message, env] of cases) {
    const result = await run(args, env);
    assert.equal(result.code, 2, args.join(' '));
    assert.match(result.output, message);
  }
});
