import { describe, expect, it } from "vitest";
import { buildBudgetReport, assertAllocationsMatch, type Allocation, type BudgetNode, type MoneyMove } from "./budget";
import { rub } from "./money";
import { availableFunds, deficit, latestSnapshots } from "./funding";
import { reviewImport, suggestClass, totalWarning, type ImportRow } from "./importReview";
import { cheapestComplete, compareOffer, offerTotal } from "./offers";

function item(partial: Partial<BudgetNode> & Pick<BudgetNode, "id" | "name">): BudgetNode {
  return {
    parentId: null,
    objectId: null,
    categoryId: null,
    approvedPlan: null,
    originalPlan: null,
    contractId: null,
    contractTotal: null,
    priority: null,
    ...partial
  };
}

function move(partial: Partial<MoneyMove> & Pick<MoneyMove, "id" | "amount">): MoneyMove {
  return {
    type: "expense",
    status: "confirmed",
    paidOn: "2026-06-01",
    payerId: "a",
    contractId: null,
    deleted: false,
    ...partial
  };
}

describe("план и факт", () => {
  it("считает платёж 1000 на две статьи один раз", () => {
    const nodes = [
      item({ id: "a", name: "А", approvedPlan: rub(400) }),
      item({ id: "b", name: "Б", approvedPlan: rub(600) })
    ];
    const payment = move({ id: "p", amount: rub(1000) });
    const allocations: Allocation[] = [
      { paymentId: "p", itemId: "a", amount: rub(400) },
      { paymentId: "p", itemId: "b", amount: rub(600) }
    ];
    const report = buildBudgetReport(nodes, [payment], allocations, new Map());
    expect(report.totals.confirmed).toBe(rub(1000));
    expect(report.items.find((row) => row.id === "a")?.confirmed).toBe(rub(400));
    expect(report.items.find((row) => row.id === "b")?.confirmed).toBe(rub(600));
    expect(assertAllocationsMatch(rub(1000), [rub(400), rub(600)])).toBeNull();
  });

  it("не складывает родителя и дочерние строки", () => {
    const nodes = [
      item({ id: "parent", name: "Раздел", approvedPlan: rub(100) }),
      item({ id: "c1", name: "Один", parentId: "parent", approvedPlan: rub(40) }),
      item({ id: "c2", name: "Два", parentId: "parent", approvedPlan: rub(60) })
    ];
    const report = buildBudgetReport(nodes, [], [], new Map());
    expect(report.totals.approvedPlan).toBe(rub(100));
  });

  it("показывает остаток погреба и не суммирует смету с оплатой", () => {
    const nodes = [item({ id: "cellar", name: "Погреб", approvedPlan: rub(572_800) })];
    const payment = move({ id: "pay", amount: rub(525_400) });
    const report = buildBudgetReport(
      nodes,
      [payment],
      [{ paymentId: "pay", itemId: "cellar", amount: rub(525_400) }],
      new Map()
    );
    const row = report.items[0];
    expect(row.due).toBe(rub(47_400));
    expect(row.due).not.toBe(rub(572_800) + rub(525_400));
    expect(row.forecast).toBe(rub(572_800));
  });

  it("оставляет остаток договора полным, пока оплата не подтверждена", () => {
    const nodes = [item({
      id: "house",
      name: "Дом",
      contractId: "c",
      contractTotal: rub(9_000_000),
      approvedPlan: rub(8_051_000)
    })];
    const payment = move({ id: "pay", amount: rub(8_051_000), status: "pending", contractId: "c" });
    const pending = buildBudgetReport(
      nodes,
      [payment],
      [{ paymentId: "pay", itemId: "house", amount: rub(8_051_000) }],
      new Map()
    );
    expect(pending.items[0].contractRemainder).toBe(rub(9_000_000));
    expect(pending.totals.confirmed).toBe(0);

    payment.status = "confirmed";
    const confirmed = buildBudgetReport(
      nodes,
      [payment],
      [{ paymentId: "pay", itemId: "house", amount: rub(8_051_000) }],
      new Map()
    );
    expect(confirmed.items[0].contractRemainder).toBe(rub(949_000));
    expect(confirmed.items[0].forecast).toBe(rub(9_000_000));
    expect(confirmed.items[0].forecast).not.toBe(rub(9_000_000) + rub(949_000));
  });

  it("уменьшает факт на возврат", () => {
    const nodes = [item({ id: "a", name: "А", approvedPlan: rub(1000) })];
    const report = buildBudgetReport(
      nodes,
      [
        move({ id: "p", amount: rub(1000) }),
        move({ id: "r", amount: rub(200), type: "refund" })
      ],
      [
        { paymentId: "p", itemId: "a", amount: rub(1000) },
        { paymentId: "r", itemId: "a", amount: rub(200) }
      ],
      new Map()
    );
    expect(report.totals.confirmed).toBe(rub(800));
    expect(report.items[0].confirmed).toBe(rub(800));
  });

  it("не считает перевод расходом и не показывает пустой план нулём", () => {
    const nodes = [item({ id: "a", name: "А" })];
    const report = buildBudgetReport(
      nodes,
      [move({ id: "t", amount: rub(500), type: "transfer" })],
      [],
      new Map()
    );
    expect(report.totals.confirmed).toBe(0);
    expect(report.totals.approvedPlan).toBeNull();
    expect(report.items[0].approvedPlan).toBeNull();
  });
});

describe("финансирование", () => {
  it("не складывает снимки 3,8 млн и 2,6 млн", () => {
    const snapshots = latestSnapshots([
      { accountId: "cash", asOf: "2026-10-11", amount: rub(3_800_000) },
      { accountId: "cash", asOf: "2026-11-29", amount: rub(2_600_000) }
    ]);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].amount).toBe(rub(2_600_000));
    const available = availableFunds(
      [{ id: "cash", countsAsAvailable: true, balanceIncludesCredit: false }],
      [
        { accountId: "cash", asOf: "2026-10-11", amount: rub(3_800_000) },
        { accountId: "cash", asOf: "2026-11-29", amount: rub(2_600_000) }
      ]
    );
    expect(available).toBe(rub(2_600_000));
    expect(available).not.toBe(rub(6_400_000));
  });

  it("не считает кредитный лимит доступными деньгами", () => {
    const available = availableFunds(
      [{ id: "loan", countsAsAvailable: false, balanceIncludesCredit: true }],
      [{ accountId: "loan", asOf: "2026-11-29", amount: rub(3_150_000) }]
    );
    expect(available).toBe(0);
    expect(deficit(rub(200_000), available, true).partial).toBe(true);
  });
});

describe("предложения", () => {
  it("учитывает скидку, доставку и монтаж и не заменяет неизвестное нулём", () => {
    const incomplete = offerTotal({
      quantity: 2,
      unitPrice: rub(1000),
      discount: rub(500),
      delivery: rub(300),
      unloading: 0,
      install: rub(200),
      otherRequired: null
    });
    expect(incomplete.complete).toBe(false);
    expect(incomplete.total).toBeNull();
    expect(incomplete.unknown).toContain("прочие обязательные расходы");

    const complete = offerTotal({ ...incomplete, otherRequired: rub(100), quantity: 2, unitPrice: rub(1000), discount: rub(500), delivery: rub(300), unloading: 0, install: rub(200) });
    expect(complete.total).toBe(rub(2100));
    expect(compareOffer(complete.total, rub(2000))).toBe(rub(100));
    expect(cheapestComplete([
      { complete: false, total: null },
      { complete: true, total: rub(2100) },
      { complete: true, total: rub(1800) }
    ])).toBe(rub(1800));
  });
});

describe("импорт", () => {
  const sourceRows: Record<number, number> = {
    34: 7000, 35: 21000, 36: 572800, 37: 49000, 38: 15000, 39: 5000, 40: 47000,
    41: 62550, 42: 7500, 43: 29000, 44: 10000, 45: 459510, 46: 28900, 47: 40000,
    48: 15000, 49: 29000, 50: 9000, 51: 151800, 52: 126240, 53: 22000, 54: 20000,
    55: 40000, 56: 110000, 58: 41000, 59: 7000, 64: 48000, 65: 28800, 66: 7500,
    67: 10958, 68: 12049, 69: 2341, 70: 10000, 71: 9500, 72: 8000
  };

  it("предупреждает, что строки 34–72 расходятся с итогом на 8 000", () => {
    const sum = Object.values(sourceRows).reduce((total, value) => total + value, 0);
    expect(sum).toBe(2_062_448);
    expect(sum - 2_054_448).toBe(8000);
    const rows: ImportRow[] = [
      ...Object.entries(sourceRows).map(([row, amount]) => ({
        sheet: "Лист1",
        row: Number(row),
        rawText: `Позиция ${row}`,
        rawAmount: String(amount),
        amount: rub(amount),
        fingerprint: `f-${row}`,
        cls: suggestClass(`Позиция ${row}`)
      })),
      {
        sheet: "Лист1",
        row: 73,
        rawText: "Итого",
        rawAmount: "2054448",
        amount: rub(2_054_448),
        fingerprint: "total",
        cls: suggestClass("Итого")
      }
    ];
    const warning = totalWarning(rows);
    expect(warning).toContain("8");
    expect(warning).not.toBeNull();
    const reviewed = reviewImport(rows, []);
    expect(reviewed.rows.filter((row) => row.disposition === "create")).toHaveLength(34);
    expect(reviewed.rows.find((row) => row.rawText === "Итого")?.disposition).toBe("ignore");
    const again = reviewImport(rows, rows.map((row) => ({ fingerprint: row.fingerprint, sheet: row.sheet, row: row.row })));
    expect(again.rows.some((row) => row.disposition === "create")).toBe(false);
  });
});
