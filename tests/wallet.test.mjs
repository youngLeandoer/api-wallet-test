import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

const endpoint =
  process.env.WALLET_GRAPHQL_URL ?? 'http://localhost:3917/graphql';
const peer = process.env.WALLET_GRAPHQL_PEER_URL ?? endpoint;

async function graphql(query, variables, url = endpoint) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(res.status, 200);
  return res.json();
}

async function wallet(name) {
  const result = await graphql(
    `
      query Wallet($name: String!) {
        user(name: $name) {
          name
          accounts {
            id
            currency
            balance
            available
          }
          monthlyStats {
            month
            currency
            income
            expense
            count
          }
        }
      }
    `,
    { name },
  );
  assert.equal(result.errors, undefined);
  return result.data.user;
}

async function move(operation, input, url = endpoint) {
  const inputType =
    operation === 'transfer' ? 'TransferInput' : 'AccountMoneyInput';
  return graphql(
    `mutation Movement($input: ${inputType}!) {
      ${operation}(input: $input) { id amount createdAt accountFromId accountToId }
    }`,
    { input },
    url,
  );
}

function money(accountId, amount) {
  return { accountId, amount, idempotencyKey: randomUUID() };
}

function value(result, operation) {
  assert.equal(result.errors, undefined, JSON.stringify(result.errors));
  return result.data[operation];
}

function errorCode(result) {
  assert.equal(result.errors?.length, 1, JSON.stringify(result));
  return result.errors[0].extensions.code;
}

test('reads exact names and keeps currencies, holds and UTC months separate', async () => {
  const [alice, bob, charlie, lowercase, missing] = await Promise.all(
    ['Alice', 'Bob', 'Charlie', 'alice', 'ALI'].map(wallet),
  );
  assert.equal(lowercase.name, 'alice');
  assert.equal(missing, null);
  const aliceMain = alice.accounts.find(({ id }) => id === 101);
  const aliceSavings = alice.accounts.find(({ id }) => id === 102);
  assert.equal(Number(aliceMain.balance) - Number(aliceMain.available), 300);
  assert.equal(
    Number(aliceSavings.balance) - Number(aliceSavings.available),
    200,
  );
  assert.equal(bob.accounts.find(({ id }) => id === 203).available, '116.67');
  assert.equal(charlie.accounts.find(({ id }) => id === 302).available, '0.00');

  const january = alice.monthlyStats.find(
    ({ month, currency }) => month === '2026-01' && currency === 'USD',
  );
  assert.deepEqual(january, {
    month: '2026-01',
    currency: 'USD',
    income: '2550.40',
    expense: '265.66',
    count: 7,
  });
  assert.equal(
    charlie.monthlyStats.find(
      ({ month, currency }) => month === '2026-01' && currency === 'USD',
    ).income,
    '1250.00',
  );
});

test('loads signed history through fragments and aliases', async () => {
  const result = await graphql(`
    query {
      user(name: "Alice") {
        ...History
      }
    }
    fragment History on WalletUser {
      accounts {
        id
        activity: transactions {
          id
          amount
          status
          createdAt
        }
      }
    }
  `);
  assert.equal(result.errors, undefined);
  const account = result.data.user.accounts.find(({ id }) => id === 101);
  const held = account.activity.find(({ id }) => id === 4);
  const settled = account.activity.find(({ id }) => id === 5);
  assert.equal(held.amount, '-45.67');
  assert.equal(held.status, 'HELD');
  assert.equal(settled.status, 'COMPLETED');
  assert.equal(settled.createdAt, '2026-01-06T03:00:00.000Z');
});

test('validates amount, account, currency and endpoints', async () => {
  for (const amount of ['0.00', '-1', '0.001', '1e2', 'NaN']) {
    assert.equal(
      errorCode(await move('deposit', money(302, amount))),
      'BAD_USER_INPUT',
    );
  }
  assert.equal(
    errorCode(await move('deposit', money(2_000_000_000, '1'))),
    'NOT_FOUND',
  );
  for (const toAccountId of [101, 103]) {
    const input = {
      fromAccountId: 101,
      toAccountId,
      amount: '1',
      idempotencyKey: randomUUID(),
    };
    assert.equal(errorCode(await move('transfer', input)), 'BAD_USER_INPUT');
  }
});

test('retries exactly once and prevents competing withdrawals from overdrawing', async () => {
  const first = money(302, '0.10');
  const repeated = await Promise.all([
    move('deposit', first),
    move('deposit', { ...first, amount: '0.1' }, peer),
  ]);
  assert.deepEqual(
    value(repeated[0], 'deposit'),
    value(repeated[1], 'deposit'),
  );
  assert.equal(
    errorCode(await move('deposit', { ...first, amount: '0.11' }, peer)),
    'IDEMPOTENCY_CONFLICT',
  );
  assert.equal(
    errorCode(
      await move('deposit', { ...first, accountId: 2_000_000_000 }, peer),
    ),
    'IDEMPOTENCY_CONFLICT',
  );
  value(await move('deposit', money(302, '0.20')), 'deposit');

  const results = await Promise.all([
    move('withdraw', money(302, '0.20')),
    move('withdraw', money(302, '0.20'), peer),
  ]);
  assert.equal(results.filter((result) => result.data?.withdraw).length, 1);
  assert.equal(
    errorCode(results.find((result) => result.errors)),
    'INSUFFICIENT_FUNDS',
  );

  const charlie = await wallet('Charlie');
  assert.equal(charlie.accounts.find(({ id }) => id === 302).available, '0.10');
  value(await move('withdraw', money(302, '0.10')), 'withdraw');
});

test('rejects a conflicting key raced on disjoint accounts', async () => {
  const first = money(302, '0.11');
  const results = await Promise.all([
    move('deposit', first),
    move('deposit', { ...first, accountId: 104 }, peer),
  ]);
  const winner = value(
    results.find((result) => result.data?.deposit),
    'deposit',
  );
  assert.equal(
    errorCode(results.find((result) => result.errors)),
    'IDEMPOTENCY_CONFLICT',
  );
  value(await move('withdraw', money(winner.accountToId, '0.11')), 'withdraw');
});

test('settles opposing transfers concurrently and preserves both balances', async () => {
  const before = await Promise.all([wallet('Alice'), wallet('Bob')]);
  const results = await Promise.all([
    move('transfer', {
      fromAccountId: 101,
      toAccountId: 201,
      amount: '12.34',
      idempotencyKey: randomUUID(),
    }),
    move(
      'transfer',
      {
        fromAccountId: 201,
        toAccountId: 101,
        amount: '12.34',
        idempotencyKey: randomUUID(),
      },
      peer,
    ),
  ]);
  assert.equal(value(results[0], 'transfer').amount, '12.34');
  assert.equal(value(results[1], 'transfer').amount, '12.34');
  const after = await Promise.all([wallet('Alice'), wallet('Bob')]);
  assert.deepEqual(
    after.map(({ accounts }) => accounts),
    before.map(({ accounts }) => accounts),
  );
});
