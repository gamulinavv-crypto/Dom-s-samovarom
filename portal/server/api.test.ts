import { afterEach, describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { rub } from "../domain/money";
import { createApp } from "./app";
import { openDatabase, type PortalDb } from "./db";

const databases: PortalDb[] = [];

async function start() {
  const db = await openDatabase();
  databases.push(db);
  return createApp(db);
}

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

async function register(app: ReturnType<typeof createApp>, email: string, displayName: string, inviteCode?: string) {
  const response = await app.request("/api/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "secret-pass", displayName, inviteCode })
  });
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  const cookie = response.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ");
  return { cookie, body };
}

async function json(app: ReturnType<typeof createApp>, path: string, cookie: string, method: string, payload?: unknown) {
  const response = await app.request(path, {
    method,
    headers: { "content-type": "application/json", cookie },
    body: payload === undefined ? undefined : JSON.stringify(payload)
  });
  const body = await response.json();
  return { status: response.status, body };
}

describe("семейный доступ", () => {
  it("два участника видят один расход, посторонний — нет", async () => {
    const app = await start();
    const owner = await register(app, "owner@example.com", "Владелец");
    const invite = await json(app, "/api/invites", owner.cookie, "POST");
    const partner = await register(app, "partner@example.com", "Второй", invite.body.code);
    const outsider = await register(app, "outsider@example.com", "Посторонний");
    const created = await json(app, "/api/payments", owner.cookie, "POST", {
      title: "Песок",
      amount: "15000",
      paidOn: "2026-06-01",
      payee: "Карьер"
    });
    expect(created.status).toBe(201);
    const shared = await json(app, "/api/payments", partner.cookie, "GET");
    expect(shared.body.payments.some((payment: { title: string }) => payment.title === "Песок")).toBe(true);
    const hidden = await json(app, `/api/payments/${created.body.id}`, outsider.cookie, "GET");
    expect(hidden.status).toBe(404);
    const foreignBackup = await json(app, "/api/backup", outsider.cookie, "GET");
    expect(JSON.stringify(foreignBackup.body)).not.toContain("Песок");
  });

  it("ловит конфликт версии и не затирает чужую правку", async () => {
    const app = await start();
    const owner = await register(app, "edit@example.com", "Редактор");
    const created = await json(app, "/api/payments", owner.cookie, "POST", { title: "Пила", amount: "1000", paidOn: "2026-07-01" });
    const first = await json(app, `/api/payments/${created.body.id}`, owner.cookie, "PATCH", { version: 1, amount: "800" });
    expect(first.status).toBe(200);
    const stale = await json(app, `/api/payments/${created.body.id}`, owner.cookie, "PATCH", { version: 1, amount: "700" });
    expect(stale.status).toBe(409);
    const budget = await json(app, "/api/budget", owner.cookie, "GET");
    expect(budget.body.totals.confirmed).toBe(rub(800));
  });
});

describe("приёмочные суммы", () => {
  it("делит 1000 на 400 и 600, возвращает часть и считает договор и погреб", async () => {
    const app = await start();
    const owner = await register(app, "budget@example.com", "Сметчик");
    const first = await json(app, "/api/budget-items", owner.cookie, "POST", { name: "Первая", approvedPlan: "400" });
    const second = await json(app, "/api/budget-items", owner.cookie, "POST", { name: "Вторая", approvedPlan: "600" });
    const split = await json(app, "/api/payments", owner.cookie, "POST", {
      title: "Общая поставка",
      amount: "1000",
      paidOn: "2026-05-01",
      allocations: [
        { itemId: first.body.id, amount: "400" },
        { itemId: second.body.id, amount: "600" }
      ]
    });
    expect(split.status).toBe(201);
    const cellar = await json(app, "/api/budget-items", owner.cookie, "POST", { name: "Погреб", approvedPlan: "572800" });
    await json(app, "/api/payments", owner.cookie, "POST", {
      title: "Оплата погреба",
      amount: "525400",
      paidOn: "2026-06-11",
      budgetItemId: cellar.body.id,
      status: "confirmed"
    });
    const house = await json(app, "/api/budget-items", owner.cookie, "POST", { name: "Дом", approvedPlan: "8051000" });
    await json(app, "/api/contracts", owner.cookie, "POST", { title: "Договор дома", total: "9000000", budgetItemId: house.body.id });
    const contractPayment = await json(app, "/api/payments", owner.cookie, "POST", {
      title: "Оплата дома",
      amount: "8051000",
      paidOn: "2026-08-01",
      budgetItemId: house.body.id,
      status: "pending"
    });
    const before = await json(app, "/api/budget", owner.cookie, "GET");
    const houseBefore = before.body.items.find((item: { name: string }) => item.name === "Дом");
    expect(houseBefore.contractRemainder).toBe(rub(9_000_000));
    const confirmed = await json(app, `/api/payments/${contractPayment.body.id}`, owner.cookie, "PATCH", { version: 1, status: "confirmed" });
    expect(confirmed.status).toBe(200);
    const refund = await json(app, `/api/payments/${split.body.id}/refund`, owner.cookie, "POST", { amount: "200", paidOn: "2026-05-02" });
    expect(refund.status).toBe(201);

    const report = await json(app, "/api/budget", owner.cookie, "GET");
    expect(report.body.totals.confirmed).toBe(rub(1000 - 200 + 525_400 + 8_051_000));
    const cellarRow = report.body.items.find((item: { name: string }) => item.name === "Погреб");
    expect(cellarRow.due).toBe(rub(47_400));
    expect(cellarRow.due).not.toBe(rub(572_800 + 525_400));
    const houseRow = report.body.items.find((item: { name: string }) => item.name === "Дом");
    expect(houseRow.contractRemainder).toBe(rub(949_000));
    expect(houseRow.forecast).toBe(rub(9_000_000));
  });

  it("не складывает снимки разных дат", async () => {
    const app = await start();
    const owner = await register(app, "cash@example.com", "Касса");
    const account = await json(app, "/api/accounts", owner.cookie, "POST", { name: "Наличные", kind: "cash", countsAsAvailable: true });
    await json(app, "/api/snapshots", owner.cookie, "POST", { accountId: account.body.id, asOf: "2026-10-11", amount: "3800000" });
    await json(app, "/api/snapshots", owner.cookie, "POST", { accountId: account.body.id, asOf: "2026-11-29", amount: "2600000" });
    const funding = await json(app, "/api/funding", owner.cookie, "GET");
    expect(funding.body.available).toBe(rub(2_600_000));
    expect(funding.body.available).not.toBe(rub(6_400_000));
    expect(funding.body.snapshots).toHaveLength(2);
    expect(funding.body.calculated).toBeNull();
  });

  it("сравнивает предложения без создания факта и сохраняет первоначальный план", async () => {
    const app = await start();
    const owner = await register(app, "offer@example.com", "Снабженец");
    const item = await json(app, "/api/budget-items", owner.cookie, "POST", { name: "Окна", approvedPlan: "2000" });
    const procurement = await json(app, "/api/procurements", owner.cookie, "POST", { title: "Окна", budgetItemId: item.body.id, volume: "2", unit: "шт." });
    const offer = await json(app, "/api/offers", owner.cookie, "POST", {
      procurementId: procurement.body.id,
      supplier: "Мастерская",
      quantity: 2,
      unitPrice: "1000",
      discount: "500",
      delivery: "300",
      unloading: "0",
      install: "200",
      otherRequired: "100"
    });
    expect(offer.body.offer.total).toBe(rub(2100));
    expect(offer.body.offer.complete).toBe(true);
    const choice = await json(app, `/api/offers/${offer.body.offer.id}/choose`, owner.cookie, "POST", { reason: "Полная комплектация дешевле соседней." });
    expect(choice.body.paymentsUnchanged).toBe(true);
    const applied = await json(app, `/api/offers/${offer.body.offer.id}/apply-plan`, owner.cookie, "POST", { confirm: true, reason: "Берём в план после сравнения." });
    expect(applied.body.originalPlan).toBe(rub(2000));
    expect(applied.body.approvedPlan).toBe(rub(2100));
    const payments = await json(app, "/api/payments", owner.cookie, "GET");
    expect(payments.body.payments).toHaveLength(0);
  });

  it("не удваивает импорт и предупреждает о расхождении 8 000", async () => {
    const app = await start();
    const owner = await register(app, "import@example.com", "Импорт");
    const amounts: Record<number, number> = {
      34: 7000, 35: 21000, 36: 572800, 37: 49000, 38: 15000, 39: 5000, 40: 47000,
      41: 62550, 42: 7500, 43: 29000, 44: 10000, 45: 459510, 46: 28900, 47: 40000,
      48: 15000, 49: 29000, 50: 9000, 51: 151800, 52: 126240, 53: 22000, 54: 20000,
      55: 40000, 56: 110000, 58: 41000, 59: 7000, 64: 48000, 65: 28800, 66: 7500,
      67: 10958, 68: 12049, 69: 2341, 70: 10000, 71: 9500, 72: 8000
    };
    const table: (string | number)[][] = [["Название", "Сумма"]];
    for (let row = 2; row <= 73; row += 1) table.push([]);
    for (const [row, amount] of Object.entries(amounts)) table[Number(row) - 1] = [`Позиция ${row}`, amount];
    table[72] = ["Итого", 2054448];
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(table), "Лист1");
    const bytes = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
    const form = new FormData();
    form.set("file", new File([new Uint8Array(bytes)], "smeta.xlsx"));
    const preview = await app.request("/api/import/preview", { method: "POST", headers: { cookie: owner.cookie }, body: form });
    const previewBody = await preview.json();
    expect(preview.status).toBe(200);
    expect(previewBody.warning).toContain("8");
    const first = await app.request("/api/import/commit", { method: "POST", headers: { cookie: owner.cookie }, body: formFile(bytes) });
    const firstBody = await first.json();
    expect(first.status).toBe(200);
    expect(firstBody.created).toBe(34);
    const second = await app.request("/api/import/commit", { method: "POST", headers: { cookie: owner.cookie }, body: formFile(bytes) });
    const secondBody = await second.json();
    expect(secondBody.created).toBe(0);
    const budget = await json(app, "/api/budget", owner.cookie, "GET");
    expect(budget.body.totals.confirmed).toBe(0);
    expect(budget.body.totals.pending).toBe(rub(2_062_448));
  });

  it("восстанавливает скрытый расход из резервной копии", async () => {
    const app = await start();
    const owner = await register(app, "backup@example.com", "Архив");
    const created = await json(app, "/api/payments", owner.cookie, "POST", { title: "Тачка", amount: "9500", paidOn: "2026-09-01" });
    const backup = await json(app, "/api/backup", owner.cookie, "GET");
    await json(app, `/api/payments/${created.body.id}/delete`, owner.cookie, "POST");
    const restored = await json(app, "/api/restore", owner.cookie, "POST", backup.body);
    expect(restored.status).toBe(200);
    const payments = await json(app, "/api/payments", owner.cookie, "GET");
    const row = payments.body.payments.find((payment: { title: string }) => payment.title === "Тачка");
    expect(row.deleted).toBe(false);
  });
});

function formFile(bytes: Buffer): FormData {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(bytes)], "smeta.xlsx"));
  return form;
}
