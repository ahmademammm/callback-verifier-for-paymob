#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { buildScenarios } from './testing.ts';
import type { FakeTransaction, Scenario } from './testing.ts';

const HELP = `Send test Paymob callbacks to your webhook and check its answers.

  PAYMOB_HMAC_SECRET=... callback-verifier check http://localhost:3000/webhook

Options
  --integration-id <id>   integration ID your handler accepts
  --owner <id>            owner value your handler accepts
  --order-id <id>         Paymob order ID of a test order in your database
  --reference <text>      your own reference for that order (merchant_order_id)
  --amount <cents>        price of that order, default 10000
  --currency <code>       default EGP
  --only <names>          run some of the checks, for example --only paid,duplicate
  --timeout <ms>          how long to wait for each answer, default 10000
  --allow-remote          allow a URL that isn't on this machine
  --list                  show the checks without sending anything

Use the secret from your development setup. It is read from the environment so it
doesn't end up in your shell history.`;

const EXPECTED = {
  accept: 'a 2xx answer',
  reject: 'a 4xx answer',
  any: 'a 2xx or 4xx answer',
};

class UsageError extends Error {}

// Exit codes: 0 when every answer was as expected, 1 when one wasn't, 2 for a usage error.
async function main(): Promise<number> {
  const { values, positionals } = readArgs();
  const [command, address] = positionals;

  if (values.help || (!command && !values.list)) {
    console.log(HELP);
    return 0;
  }
  if (values.list) {
    printList();
    return 0;
  }
  if (command !== 'check') throw new UsageError(`Unknown command: ${command}`);

  const url = readUrl(address, values['allow-remote'] ?? false);
  const secret = process.env.PAYMOB_HMAC_SECRET;
  if (!secret) throw new UsageError('Set PAYMOB_HMAC_SECRET first.');

  const timeout = wholeNumber('--timeout', values.timeout) ?? 10000;
  const scenarios = pick(buildScenarios(secret, readTransaction(values)), values.only);

  let passedCount = 0;
  for (const scenario of scenarios) {
    const answer = await send(url, scenario, timeout);
    const passed = asExpected(answer.status, scenario.expect);
    if (passed) passedCount += 1;
    printAnswer(scenario, answer.text, passed);
  }

  printThingsToLookAt(scenarios);
  console.log(`\n${passedCount} of ${scenarios.length} answered as expected.`);
  return passedCount === scenarios.length ? 0 : 1;
}

function printList() {
  for (const scenario of buildScenarios('unused')) {
    console.log(`${scenario.name.padEnd(16)} ${scenario.sends}`);
  }
}

function printAnswer(scenario: Scenario, answer: string, passed: boolean) {
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${scenario.name.padEnd(16)} ${answer}`);
  if (passed) return;
  console.log(`     sent ${scenario.sends}`);
  console.log(`     expected ${EXPECTED[scenario.expect]}`);
}

function printThingsToLookAt(scenarios: Scenario[]) {
  const withFollowUp = scenarios.filter((scenario) => scenario.then);
  if (withFollowUp.length === 0) return;
  console.log("\nThe status codes can't show what your code saved. Look for yourself:");
  for (const scenario of withFollowUp) console.log(`  after ${scenario.name}: ${scenario.then}`);
}

function readTransaction(values: ReturnType<typeof readArgs>['values']): Partial<FakeTransaction> {
  // New IDs on every run, so your duplicate check doesn't skip the whole second run.
  const transaction: Partial<FakeTransaction> = {
    id: Date.now() * 10,
    createdAt: new Date().toISOString().replace('Z', '000'),
  };

  const integrationId = wholeNumber('--integration-id', values['integration-id']);
  const owner = wholeNumber('--owner', values.owner);
  const orderId = wholeNumber('--order-id', values['order-id']);
  const amountCents = wholeNumber('--amount', values.amount);

  if (integrationId !== undefined) transaction.integrationId = integrationId;
  if (owner !== undefined) transaction.owner = owner;
  if (orderId !== undefined) transaction.orderId = orderId;
  if (amountCents !== undefined) transaction.amountCents = amountCents;
  if (values.currency) transaction.currency = values.currency;
  if (values.reference) transaction.merchantOrderId = values.reference;
  return transaction;
}

function readArgs() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        'integration-id': { type: 'string' },
        owner: { type: 'string' },
        'order-id': { type: 'string' },
        reference: { type: 'string' },
        amount: { type: 'string' },
        currency: { type: 'string' },
        only: { type: 'string' },
        timeout: { type: 'string' },
        'allow-remote': { type: 'boolean' },
        list: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
}

function readUrl(address: string | undefined, allowRemote: boolean): URL {
  if (!address || !URL.canParse(address)) {
    throw new UsageError('Give the full address of your webhook, such as http://localhost:3000/webhook');
  }
  const url = new URL(address);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UsageError('The address has to start with http:// or https://');
  }
  const local =
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.hostname.endsWith('.localhost');
  if (!local && !allowRemote) {
    throw new UsageError(
      `${url.hostname} isn't on this machine. These callbacks can mark orders as paid, so only use a test server you own. Add --allow-remote if that's what this is.`,
    );
  }
  return url;
}

function wholeNumber(name: string, text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const value = Number(text);
  if (!/^[1-9]\d*$/.test(text) || !Number.isSafeInteger(value)) {
    throw new UsageError(`${name} has to be a whole number, got "${text}"`);
  }
  return value;
}

function pick(scenarios: Scenario[], only: string | undefined): Scenario[] {
  if (only === undefined) return scenarios;
  const names = only.split(',').map((name) => name.trim());
  for (const name of names) {
    if (!scenarios.some((scenario) => scenario.name === name)) throw new UsageError(`No check called "${name}". Try --list.`);
  }
  return scenarios.filter((scenario) => names.includes(scenario.name));
}

async function send(base: URL, scenario: Scenario, timeout: number) {
  const url = new URL(base);
  if (scenario.hmac !== null) url.searchParams.set('hmac', scenario.hmac);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(scenario.body),
      redirect: 'manual',
      signal: AbortSignal.timeout(timeout),
    });
    await response.body?.cancel();
    return { status: response.status, text: String(response.status) };
  } catch (error) {
    const { name, cause } = error as Error & { cause?: { code?: string } };
    const text = name === 'TimeoutError' ? `no answer in ${timeout} ms` : `no answer (${cause?.code ?? name})`;
    return { status: null, text };
  }
}

// A crash (5xx), a redirect or silence never counts as accepting or refusing.
function asExpected(status: number | null, expect: Scenario['expect']): boolean {
  if (status === null) return false;
  const accepted = status >= 200 && status < 300;
  const refused = status >= 400 && status < 500;
  if (expect === 'accept') return accepted;
  if (expect === 'reject') return refused;
  return accepted || refused;
}

try {
  process.exitCode = await main();
} catch (error) {
  if (!(error instanceof UsageError)) throw error;
  console.error(error.message);
  process.exitCode = 2;
}
