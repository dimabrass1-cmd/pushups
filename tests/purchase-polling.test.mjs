import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_POLL_MAX_ATTEMPTS,
  decideBalancePoll,
  decideInvoicePoll,
  purchaseStatusTextKey,
} from '../src/lib/purchasePolling.ts';

test('purchaseStatusTextKey maps checking/pending with and without confirmed invoice payment', () => {
  assert.equal(purchaseStatusTextKey('checking', true), 'tickets.paidCrediting');
  assert.equal(purchaseStatusTextKey('checking', false), 'tickets.checkingPayment');
  assert.equal(purchaseStatusTextKey('checking', undefined), 'tickets.checkingPayment');
  assert.equal(purchaseStatusTextKey('pending', true), 'tickets.buyPaidPending');
  assert.equal(purchaseStatusTextKey('pending', false), 'tickets.buyPending');
  assert.equal(purchaseStatusTextKey('pending', undefined), 'tickets.buyPending');
});

test('DEFAULT_POLL_MAX_ATTEMPTS stays 8', () => {
  assert.equal(DEFAULT_POLL_MAX_ATTEMPTS, 8);
});

test('decideBalancePoll returns success only when balance strictly exceeds startBalance', () => {
  assert.equal(DEFAULT_POLL_MAX_ATTEMPTS, 8);
  assert.deepEqual(decideBalancePoll({ balance: 110, startBalance: 100, attempt: 1 }), { action: 'success', balance: 110 });
  assert.deepEqual(decideBalancePoll({ balance: 110, startBalance: 100, attempt: 8 }), { action: 'success', balance: 110 });
  assert.deepEqual(decideBalancePoll({ balance: 100, startBalance: 100, attempt: 3 }), { action: 'continue' });
  assert.deepEqual(decideBalancePoll({ balance: 90, startBalance: 100, attempt: 3 }), { action: 'continue' });
  assert.deepEqual(decideBalancePoll({ balance: null, startBalance: 100, attempt: 3 }), { action: 'continue' });
  assert.deepEqual(decideBalancePoll({ balance: NaN, startBalance: 100, attempt: 3 }), { action: 'continue' });
  assert.deepEqual(decideBalancePoll({ balance: Infinity, startBalance: 100, attempt: 3 }), { action: 'continue' });
});

test('decideBalancePoll transitions to pending at maxAttempts with unchanged or missing balance, never success', () => {
  assert.deepEqual(
    decideBalancePoll({ balance: 100, startBalance: 100, attempt: DEFAULT_POLL_MAX_ATTEMPTS }),
    { action: 'pending' },
  );
  assert.deepEqual(
    decideBalancePoll({ balance: null, startBalance: 100, attempt: 99, maxAttempts: 5 }),
    { action: 'pending' },
  );
  assert.deepEqual(
    decideBalancePoll({ balance: 120, startBalance: 100, attempt: 99, maxAttempts: 5 }),
    { action: 'success', balance: 120 },
  );
});

test('decideInvoicePoll never returns success when invoicePaid is false even if balance jumped', () => {
  assert.deepEqual(
    decideInvoicePoll({ invoicePaid: false, balance: 500, startBalance: 100, attempt: 3 }),
    { action: 'continue' },
  );
  assert.deepEqual(
    decideInvoicePoll({ invoicePaid: false, balance: 100, startBalance: 100, attempt: 7 }),
    { action: 'continue' },
  );
  assert.deepEqual(
    decideInvoicePoll({ invoicePaid: false, balance: 500, startBalance: 100, attempt: 8 }),
    { action: 'pending' },
  );
  assert.deepEqual(
    decideInvoicePoll({ invoicePaid: false, balance: 100, startBalance: 100, attempt: 5, maxAttempts: 5 }),
    { action: 'pending' },
  );
});

test('decideInvoicePoll delegates to balance poll once invoicePaid is true', () => {
  assert.deepEqual(
    decideInvoicePoll({ invoicePaid: true, balance: 500, startBalance: 100, attempt: 2 }),
    { action: 'success', balance: 500 },
  );
  assert.deepEqual(
    decideInvoicePoll({ invoicePaid: true, balance: 100, startBalance: 100, attempt: 3 }),
    { action: 'continue' },
  );
  assert.deepEqual(
    decideInvoicePoll({ invoicePaid: true, balance: 100, startBalance: 100, attempt: 8 }),
    { action: 'pending' },
  );
});
