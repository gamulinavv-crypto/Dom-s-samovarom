export interface Snapshot {
  accountId: string;
  asOf: string;
  amount: number;
}

export interface Account {
  id: string;
  countsAsAvailable: boolean;
  balanceIncludesCredit: boolean;
}

/** Снимки разных дат не складываются: по счёту берётся только последний. */
export function latestSnapshots(snapshots: Snapshot[]): Snapshot[] {
  const latest = new Map<string, Snapshot>();
  for (const snapshot of snapshots) {
    const prev = latest.get(snapshot.accountId);
    if (!prev || snapshot.asOf > prev.asOf) latest.set(snapshot.accountId, snapshot);
  }
  return [...latest.values()];
}

export function availableFunds(accounts: Account[], snapshots: Snapshot[]): number {
  const latest = latestSnapshots(snapshots);
  return latest.reduce((sum, snapshot) => {
    const account = accounts.find((item) => item.id === snapshot.accountId);
    if (!account?.countsAsAvailable) return sum;
    return sum + snapshot.amount;
  }, 0);
}

export function deficit(expectedFuture: number, available: number, forecastUnknown: boolean): {
  amount: number;
  partial: boolean;
  meaning: string;
} {
  const amount = expectedFuture - available;
  return {
    amount,
    partial: forecastUnknown,
    meaning: amount > 0 ? "дефицит" : "запас"
  };
}
