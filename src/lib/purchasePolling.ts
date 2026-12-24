export const DEFAULT_POLL_MAX_ATTEMPTS = 8;

export interface BalancePollInput {
  balance: number | null;
  startBalance: number;
  attempt: number;
  maxAttempts?: number;
}

export type BalancePollDecision =
  | { action: 'success'; balance: number }
  | { action: 'continue' }
  | { action: 'pending' };

export function decideBalancePoll({
  balance,
  startBalance,
  attempt,
  maxAttempts = DEFAULT_POLL_MAX_ATTEMPTS,
}: BalancePollInput): BalancePollDecision {
  if (balance !== null && Number.isFinite(balance) && balance > startBalance) {
    return { action: 'success', balance };
  }
  if (attempt >= maxAttempts) return { action: 'pending' };
  return { action: 'continue' };
}

export function decideInvoicePoll({
  invoicePaid,
  ...balanceInput
}: BalancePollInput & { invoicePaid: boolean }): BalancePollDecision {
  if (!invoicePaid) {
    const maxAttempts = balanceInput.maxAttempts ?? DEFAULT_POLL_MAX_ATTEMPTS;
    return balanceInput.attempt >= maxAttempts ? { action: 'pending' } : { action: 'continue' };
  }
  return decideBalancePoll(balanceInput);
}

export function decideKnownInvoicePoll({
  invoicePaid,
  lastInvoicePaid,
  ...balanceFields
}: BalancePollInput & { invoicePaid?: boolean; lastInvoicePaid?: boolean }): BalancePollDecision {
  const effective = invoicePaid ?? lastInvoicePaid;
  return decideInvoicePoll({ ...balanceFields, invoicePaid: effective === true });
}

export function purchaseStatusTextKey(
  kind: 'checking' | 'pending',
  invoicePaid: boolean | undefined,
): string {
  if (kind === 'checking') {
    return invoicePaid === true ? 'tickets.paidCrediting' : 'tickets.checkingPayment';
  }
  return invoicePaid === true ? 'tickets.buyPaidPending' : 'tickets.buyPending';
}
