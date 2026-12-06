export type MoveType = "expense" | "refund" | "transfer";
export type MoveStatus = "draft" | "pending" | "confirmed";

export interface BudgetNode {
  id: string;
  parentId: string | null;
  name: string;
  objectId: string | null;
  categoryId: string | null;
  approvedPlan: number | null;
  originalPlan: number | null;
  contractId: string | null;
  contractTotal: number | null;
  priority: "required" | "deferrable" | "desired" | null;
}

export interface MoneyMove {
  id: string;
  type: MoveType;
  status: MoveStatus;
  amount: number;
  paidOn: string | null;
  payerId: string | null;
  contractId: string | null;
  deleted: boolean;
}

export interface Allocation {
  paymentId: string;
  itemId: string;
  amount: number;
}

export interface FactFilter {
  from?: string | null;
  to?: string | null;
  payerId?: string | null;
  objectId?: string | null;
  categoryId?: string | null;
}

export interface ItemReport {
  id: string;
  name: string;
  parentId: string | null;
  isGroup: boolean;
  approvedPlan: number | null;
  originalPlan: number | null;
  confirmed: number;
  pending: number;
  deviation: number | null;
  due: number | null;
  forecast: number | null;
  forecastUnknown: boolean;
  contractRemainder: number | null;
  priority: BudgetNode["priority"];
}

export interface BudgetReport {
  items: ItemReport[];
  totals: {
    approvedPlan: number | null;
    planUnset: number;
    confirmed: number;
    pending: number;
    due: number | null;
    forecast: number | null;
    forecastUnknown: boolean;
    expectedFuture: number;
    unallocatedConfirmed: number;
  };
}

function isLeaf(nodes: BudgetNode[], id: string): boolean {
  return !nodes.some((node) => node.parentId === id);
}

function moveCounts(move: MoneyMove, filter: FactFilter): boolean {
  if (move.deleted || move.type === "transfer") return false;
  if (filter.payerId && move.payerId !== filter.payerId) return false;
  if (filter.from && (!move.paidOn || move.paidOn < filter.from)) return false;
  if (filter.to && (!move.paidOn || move.paidOn > filter.to)) return false;
  return true;
}

function signed(move: MoneyMove): number {
  return move.type === "refund" ? -move.amount : move.amount;
}

export function allocationsOf(
  move: MoneyMove,
  allocations: Allocation[],
  fallbackItemId: string | null
): Allocation[] {
  const own = allocations.filter((row) => row.paymentId === move.id);
  if (own.length > 0) return own;
  if (fallbackItemId) return [{ paymentId: move.id, itemId: fallbackItemId, amount: move.amount }];
  return [];
}

export function assertAllocationsMatch(amount: number, parts: number[]): string | null {
  if (parts.length === 0) return null;
  const sum = parts.reduce((total, part) => total + part, 0);
  if (sum !== amount) return "Сумма распределения должна совпадать с платежом.";
  if (parts.some((part) => part <= 0)) return "Часть распределения должна быть больше нуля.";
  return null;
}

export function buildBudgetReport(
  nodes: BudgetNode[],
  moves: MoneyMove[],
  allocations: Allocation[],
  fallbackItem: Map<string, string | null>,
  filter: FactFilter = {}
): BudgetReport {
  const visible = nodes.filter((node) => {
    if (filter.objectId && node.objectId !== filter.objectId) return false;
    if (filter.categoryId && node.categoryId !== filter.categoryId) return false;
    return true;
  });
  const visibleIds = new Set(visible.map((node) => node.id));
  const active = moves.filter((move) => moveCounts(move, filter));

  const confirmedByItem = new Map<string, number>();
  const pendingByItem = new Map<string, number>();
  const contractConfirmedByItem = new Map<string, number>();
  let familyConfirmed = 0;
  let familyPending = 0;
  let allocatedConfirmed = 0;

  for (const move of active) {
    const value = signed(move);
    if (move.status === "confirmed") familyConfirmed += value;
    else familyPending += value;

    const parts = allocationsOf(move, allocations, fallbackItem.get(move.id) ?? null);
    for (const part of parts) {
      if (!visibleIds.has(part.itemId)) continue;
      const partValue = move.type === "refund" ? -part.amount : part.amount;
      const target = move.status === "confirmed" ? confirmedByItem : pendingByItem;
      target.set(part.itemId, (target.get(part.itemId) ?? 0) + partValue);
      if (move.status === "confirmed") {
        allocatedConfirmed += partValue;
        contractConfirmedByItem.set(
          part.itemId,
          (contractConfirmedByItem.get(part.itemId) ?? 0) + partValue
        );
      }
    }
  }

  const items: ItemReport[] = visible.map((node) => {
    const group = !isLeaf(visible, node.id);
    const confirmed = confirmedByItem.get(node.id) ?? 0;
    const pending = pendingByItem.get(node.id) ?? 0;
    const contractConfirmed = contractConfirmedByItem.get(node.id) ?? 0;
    const contractRemainder =
      node.contractTotal == null ? null : node.contractTotal - contractConfirmed;
    let due: number | null = null;
    let forecast: number | null = null;
    let forecastUnknown = false;
    if (node.contractTotal != null) {
      const unpaid = Math.max(0, node.contractTotal - contractConfirmed);
      due = unpaid;
      forecast = confirmed + unpaid;
    } else if (node.approvedPlan != null) {
      due = node.approvedPlan - confirmed;
      forecast = confirmed + Math.max(0, node.approvedPlan - confirmed);
    } else {
      forecastUnknown = true;
    }
    return {
      id: node.id,
      name: node.name,
      parentId: node.parentId,
      isGroup: group,
      approvedPlan: node.approvedPlan,
      originalPlan: node.originalPlan,
      confirmed: group ? 0 : confirmed,
      pending: group ? 0 : pending,
      deviation: group || (node.contractTotal ?? node.approvedPlan) == null
        ? null
        : confirmed - (node.contractTotal ?? node.approvedPlan)!,
      due: group ? null : due,
      forecast: group ? null : forecast,
      forecastUnknown: group ? false : forecastUnknown,
      contractRemainder: group ? null : contractRemainder,
      priority: node.priority
    };
  });

  const leaves = items.filter((item) => !item.isGroup);
  const scoped = Boolean(filter.objectId || filter.categoryId);
  const unset = leaves.filter((item) => item.approvedPlan == null && item.contractRemainder == null).length;
  const plannedLeaves = leaves.filter((item) => item.approvedPlan != null);
  const approvedPlan = plannedLeaves.reduce((sum, item) => sum + (item.approvedPlan ?? 0), 0);
  const expectedParts = leaves.map((item) => {
    const node = visible.find((entry) => entry.id === item.id)!;
    if (node.contractTotal != null) {
      return Math.max(0, node.contractTotal - (contractConfirmedByItem.get(node.id) ?? 0));
    }
    if (node.approvedPlan == null) return null;
    return Math.max(0, node.approvedPlan - item.confirmed);
  });
  const forecastUnknown = expectedParts.some((part) => part == null);
  const expectedFuture = expectedParts.reduce<number>((sum, part) => sum + (part ?? 0), 0);
  const forecast = leaves.reduce<number | null>((sum, item) => {
    if (sum == null || item.forecast == null) return null;
    return sum + item.forecast;
  }, 0);

  return {
    items,
    totals: {
      approvedPlan: plannedLeaves.length ? approvedPlan : null,
      planUnset: unset,
      confirmed: scoped ? leaves.reduce((sum, item) => sum + item.confirmed, 0) : familyConfirmed,
      pending: scoped ? leaves.reduce((sum, item) => sum + item.pending, 0) : familyPending,
      due: leaves.some((item) => item.due != null)
        ? leaves.reduce((sum, item) => sum + (item.due ?? 0), 0)
        : null,
      forecast: forecastUnknown ? null : forecast,
      forecastUnknown,
      expectedFuture,
      unallocatedConfirmed: familyConfirmed - allocatedConfirmed
    }
  };
}
