import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import * as XLSX from "xlsx";
import {
  assertAllocationsMatch,
  buildBudgetReport,
  type Allocation,
  type BudgetNode,
  type FactFilter,
  type MoneyMove
} from "../domain/budget";
import { availableFunds, deficit, latestSnapshots } from "../domain/funding";
import { reviewImport, suggestClass, type RowClass } from "../domain/importReview";
import { formatKopecks, parseRublesToKopecks } from "../domain/money";
import { offerTotal } from "../domain/offers";
import type { PortalDb, Row } from "./db";
import { readWorkbook } from "./excel";

const COOKIE = "samovar_session";
const PRIORITIES = new Set(["required", "deferrable", "desired"]);
const KINDS = new Set(["materials", "work", "delivery", "equipment", "other"]);
const ACCOUNT_KINDS = new Set(["mortgage", "maternity", "own", "loan", "cash", "bank"]);
const STATUSES = new Set(["draft", "pending", "confirmed"]);

class HttpError extends Error {
  constructor(public status: 400 | 401 | 403 | 404 | 409 | 413, message: string, public extra?: Record<string, unknown>) {
    super(message);
  }
}

function now(): string {
  return new Date().toISOString();
}

function today(): string {
  return now().slice(0, 10);
}

function id(): string {
  return crypto.randomUUID();
}

function sha(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(password, salt, 32).toString("hex")}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const next = scryptSync(password, salt, 32);
  const prev = Buffer.from(hash, "hex");
  return prev.length === next.length && timingSafeEqual(prev, next);
}

function text(row: Row | null, key: string): string {
  return String(row?.[key] ?? "");
}

function nullable(row: Row | null, key: string): string | null {
  const value = row?.[key];
  return value == null || value === "" ? null : String(value);
}

function integer(row: Row, key: string): number | null {
  const value = row[key];
  return value == null || value === "" ? null : Number(value);
}

function moneyInput(value: unknown): number | null {
  if (value == null || value === "") return null;
  if (typeof value !== "string") throw new HttpError(400, "Сумму нужно передать текстом, например 1250,50.");
  const parsed = parseRublesToKopecks(value);
  if (parsed == null) throw new HttpError(400, "Не получилось прочитать сумму. Пример: 1250,50 или 12 000.");
  return parsed;
}

function requiredMoney(value: unknown): number {
  const parsed = moneyInput(value);
  if (parsed == null) throw new HttpError(400, "Укажите сумму.");
  if (parsed <= 0) throw new HttpError(400, "Сумма должна быть больше нуля.");
  return parsed;
}

function audit(db: PortalDb, familyId: string, actorId: string | null, action: string, entity: string, entityId: string | null, payload?: unknown): void {
  db.run(
    `INSERT INTO audit_log (id, family_id, actor_id, action, entity, entity_id, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id(), familyId, actorId, action, entity, entityId, payload ? JSON.stringify(payload) : null, now()]
  );
}

function seedFamily(db: PortalDb, familyId: string): void {
  const stamp = now();
  const objects: [string, string][] = [
    ["Участок", "plot"],
    ["Дом", "house"],
    ["Баня", "bath"],
    ["Погреб", "cellar"],
    ["Общая инфраструктура", "infrastructure"],
    ["Общие расходы", "shared"],
    ["Не распределено", "unassigned"]
  ];
  for (const [name, kind] of objects) {
    db.run(
      `INSERT INTO objects (id, family_id, name, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
      [id(), familyId, name, kind, stamp, stamp]
    );
  }
  const categories = [
    "Документальная подготовка", "Ипотечные расходы", "Проектирование и изыскания", "Подготовка участка",
    "Ограждение", "Погреб", "Фундамент", "Электроснабжение", "Водоснабжение", "Канализация", "Логистика",
    "Защитная обработка", "Техника и инструменты", "Видеонаблюдение", "Баня", "Требует уточнения",
    "Стены и перекрытия", "Крыша и водостоки", "Окна", "Двери", "Утепление", "Отопление", "Вентиляция",
    "Внутренняя отделка", "Мебель", "Бытовая техника", "Благоустройство", "Декор и уют"
  ];
  for (const name of categories) {
    db.run(
      `INSERT INTO categories (id, family_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      [id(), familyId, name, stamp, stamp]
    );
  }
}

function memberFrom(db: PortalDb, token: string | undefined): Row | null {
  if (!token) return null;
  const session = db.one(
    `SELECT member_id, expires_at FROM sessions WHERE token_hash = ?`,
    [sha(token)]
  );
  if (!session || text(session, "expires_at") < now()) return null;
  const member = db.one(`SELECT * FROM members WHERE id = ?`, [text(session, "member_id")]);
  if (!member || nullable(member, "disabled_at")) return null;
  return member;
}

function requireMember(db: PortalDb, token: string | undefined): Row {
  const member = memberFrom(db, token);
  if (!member) throw new HttpError(401, "Нужно войти в семейный портал.");
  return member;
}

function owns(db: PortalDb, table: "objects" | "categories" | "funding_accounts" | "budget_items" | "contracts", value: string | null, familyId: string): void {
  if (!value) return;
  const row = db.one(`SELECT id FROM ${table} WHERE id = ? AND family_id = ?`, [value, familyId]);
  if (!row) throw new HttpError(400, "Выбранная запись не относится к вашей семье.");
}

function unassignedObject(db: PortalDb, familyId: string): string | null {
  return nullable(db.one(`SELECT id FROM objects WHERE family_id = ? AND kind = 'unassigned'`, [familyId]) ?? {}, "id");
}

function loadReport(db: PortalDb, familyId: string, filter: FactFilter) {
  const itemRows = db.all(`SELECT * FROM budget_items WHERE family_id = ? AND deleted_at IS NULL`, [familyId]);
  const contracts = db.all(`SELECT * FROM contracts WHERE family_id = ? AND deleted_at IS NULL`, [familyId]);
  const payments = db.all(`SELECT * FROM payments WHERE family_id = ?`, [familyId]);
  const allocationRows = db.all(`SELECT * FROM payment_allocations WHERE family_id = ?`, [familyId]);
  const nodes: BudgetNode[] = itemRows.map((item) => {
    const contract = contracts.find((entry) => text(entry, "id") === nullable(item, "contract_id")
      || nullable(entry, "budget_item_id") === text(item, "id"));
    const priority = nullable(item, "priority");
    return {
      id: text(item, "id"),
      parentId: nullable(item, "parent_id"),
      name: text(item, "name"),
      objectId: nullable(item, "object_id"),
      categoryId: nullable(item, "category_id"),
      approvedPlan: integer(item, "approved_plan_kopecks"),
      originalPlan: integer(item, "original_plan_kopecks"),
      contractId: contract ? text(contract, "id") : null,
      contractTotal: contract ? integer(contract, "total_kopecks") : null,
      priority: priority === "required" || priority === "deferrable" || priority === "desired" ? priority : null
    };
  });
  const moves: MoneyMove[] = payments.map((payment) => ({
    id: text(payment, "id"),
    type: text(payment, "type") as MoneyMove["type"],
    status: text(payment, "status") as MoneyMove["status"],
    amount: Number(payment.amount_kopecks),
    paidOn: nullable(payment, "paid_on"),
    payerId: nullable(payment, "payer_member_id"),
    contractId: nullable(payment, "contract_id"),
    deleted: nullable(payment, "deleted_at") != null
  }));
  const allocations: Allocation[] = allocationRows.map((row) => ({
    paymentId: text(row, "payment_id"),
    itemId: text(row, "budget_item_id"),
    amount: Number(row.amount_kopecks)
  }));
  const fallback = new Map(payments.map((payment) => [text(payment, "id"), nullable(payment, "budget_item_id")]));
  return { report: buildBudgetReport(nodes, moves, allocations, fallback, filter), nodes, payments, allocations, fallback };
}

function writeAllocations(db: PortalDb, familyId: string, paymentId: string, amount: number, itemId: string | null, parts: { itemId: string; amount: number }[]): void {
  const usable = parts.length > 0 ? parts : itemId ? [{ itemId, amount }] : [];
  const problem = assertAllocationsMatch(amount, usable.map((part) => part.amount));
  if (problem) throw new HttpError(400, problem);
  db.run(`DELETE FROM payment_allocations WHERE payment_id = ? AND family_id = ?`, [paymentId, familyId]);
  for (const part of usable) {
    owns(db, "budget_items", part.itemId, familyId);
    db.run(
      `INSERT INTO payment_allocations (id, family_id, payment_id, budget_item_id, amount_kopecks, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id(), familyId, paymentId, part.itemId, part.amount, now()]
    );
  }
}

function readParts(body: Record<string, unknown>): { itemId: string; amount: number }[] {
  if (!Array.isArray(body.allocations)) return [];
  return body.allocations.map((part) => {
    if (!part || typeof part !== "object") throw new HttpError(400, "Распределение заполнено неполностью.");
    const record = part as Record<string, unknown>;
    if (typeof record.itemId !== "string") throw new HttpError(400, "Укажите статью в распределении.");
    return { itemId: record.itemId, amount: requiredMoney(record.amount) };
  });
}

function loginCookie(c: Parameters<typeof setCookie>[0], token: string): void {
  setCookie(c, COOKIE, token, { httpOnly: true, sameSite: "Lax", path: "/", maxAge: 60 * 60 * 24 * 30 });
}

function publicMember(row: Row) {
  return {
    id: text(row, "id"),
    email: text(row, "email"),
    displayName: text(row, "display_name"),
    role: text(row, "role"),
    familyId: text(row, "family_id")
  };
}

export function createApp(db: PortalDb): Hono {
  const app = new Hono();

  app.onError((error, c) => {
    if (error instanceof HttpError) return c.json({ error: error.message, ...error.extra }, error.status);
    console.error(error);
    return c.json({ error: "Внутренняя ошибка сервера." }, 500);
  });

  app.post("/api/register", async (c) => {
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
    if (!body) throw new HttpError(400, "Заполните форму регистрации.");
    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    const displayName = String(body.displayName ?? "").trim();
    const inviteCode = String(body.inviteCode ?? "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "Укажите почту, на неё никто не пишет сам — она нужна только для входа.");
    if (password.length < 8) throw new HttpError(400, "Пароль должен быть не короче 8 символов.");
    if (displayName.length < 2) throw new HttpError(400, "Как к вам обращаться в смете?");
    if (db.one(`SELECT id FROM members WHERE email = ?`, [email])) throw new HttpError(409, "Такая почта уже зарегистрирована. Войдите.");

    const memberId = id();
    let familyId = "";
    let role = "owner";
    db.transaction(() => {
      if (inviteCode) {
        const invite = db.one(
          `SELECT * FROM invites WHERE code_hash = ? AND used_by IS NULL AND expires_at > ?`,
          [sha(inviteCode), now()]
        );
        if (!invite) throw new HttpError(400, "Приглашение не найдено или уже использовано.");
        familyId = text(invite, "family_id");
        role = "member";
        db.run(`UPDATE invites SET used_by = ? WHERE id = ?`, [memberId, text(invite, "id")]);
      } else {
        familyId = id();
        const stamp = now();
        db.run(
          `INSERT INTO families (id, name, stage, version, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)`,
          [familyId, "Дом с самоваром", "Подготовка", stamp, stamp]
        );
        seedFamily(db, familyId);
      }
      const stamp = now();
      db.run(
        `INSERT INTO members (id, family_id, email, password_hash, display_name, role, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [memberId, familyId, email, hashPassword(password), displayName, role, stamp, stamp]
      );
      audit(db, familyId, memberId, "member.join", "member", memberId, { role });
    });
    const token = randomBytes(32).toString("hex");
    db.run(
      `INSERT INTO sessions (token_hash, member_id, expires_at, created_at) VALUES (?, ?, ?, ?)`,
      [sha(token), memberId, new Date(Date.now() + 30 * 864e5).toISOString(), now()]
    );
    loginCookie(c, token);
    const member = db.one(`SELECT * FROM members WHERE id = ?`, [memberId])!;
    return c.json({ user: sessionUser(db, member) });
  });

  app.post("/api/login", async (c) => {
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    const member = db.one(`SELECT * FROM members WHERE email = ?`, [email]);
    if (!member || !verifyPassword(password, text(member, "password_hash"))) {
      throw new HttpError(401, "Почта или пароль не подошли.");
    }
    if (nullable(member, "disabled_at")) throw new HttpError(403, "Учётная запись отключена владельцем.");
    const token = randomBytes(32).toString("hex");
    db.run(
      `INSERT INTO sessions (token_hash, member_id, expires_at, created_at) VALUES (?, ?, ?, ?)`,
      [sha(token), text(member, "id"), new Date(Date.now() + 30 * 864e5).toISOString(), now()]
    );
    loginCookie(c, token);
    return c.json({ user: sessionUser(db, member) });
  });

  app.post("/api/logout", (c) => {
    const token = getCookie(c, COOKIE);
    if (token) db.run(`DELETE FROM sessions WHERE token_hash = ?`, [sha(token)]);
    deleteCookie(c, COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  app.get("/api/me", (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    return c.json({ user: sessionUser(db, member) });
  });

  app.post("/api/invites", (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    if (text(member, "role") !== "owner") throw new HttpError(403, "Приглашать может только владелец семейного пространства.");
    const code = randomBytes(5).toString("hex").slice(0, 8).toUpperCase();
    db.run(
      `INSERT INTO invites (id, family_id, code_hash, created_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      [id(), text(member, "family_id"), sha(code), text(member, "id"), new Date(Date.now() + 7 * 864e5).toISOString(), now()]
    );
    return c.json({ code, note: "Код показывается один раз. Передайте его второму участнику лично." });
  });

  app.get("/api/members", (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const rows = db.all(
      `SELECT id, display_name, role, disabled_at FROM members WHERE family_id = ? ORDER BY created_at`,
      [text(member, "family_id")]
    );
    return c.json({
      members: rows.map((row) => ({
        id: text(row, "id"),
        displayName: text(row, "display_name"),
        role: text(row, "role"),
        disabled: nullable(row, "disabled_at") != null
      }))
    });
  });

  app.post("/api/members/:memberId/revoke", (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    if (text(member, "role") !== "owner") throw new HttpError(403, "Отключать доступ может только владелец.");
    const targetId = c.req.param("memberId");
    if (targetId === text(member, "id")) throw new HttpError(400, "Нельзя отключить самого себя.");
    const changed = db.run(
      `UPDATE members SET disabled_at = ?, updated_at = ? WHERE id = ? AND family_id = ? AND disabled_at IS NULL`,
      [now(), now(), targetId, text(member, "family_id")]
    );
    if (!changed) throw new HttpError(404, "Участник не найден.");
    db.run(`DELETE FROM sessions WHERE member_id = ?`, [targetId]);
    audit(db, text(member, "family_id"), text(member, "id"), "member.revoke", "member", targetId);
    return c.json({ ok: true });
  });

  app.patch("/api/family", async (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const body = await c.req.json() as Record<string, unknown>;
    const stage = String(body.stage ?? "").trim();
    if (!stage) throw new HttpError(400, "Укажите текущий этап.");
    const version = Number(body.version);
    const changed = db.run(
      `UPDATE families SET stage = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ?`,
      [stage, now(), text(member, "family_id"), version]
    );
    if (!changed) throw new HttpError(409, "Этап уже изменили. Обновите страницу.");
    return c.json({ user: sessionUser(db, member) });
  });

  app.post("/api/family/photo", async (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const body = await c.req.parseBody();
    const file = body.photo;
    if (!(file instanceof File)) throw new HttpError(400, "Выберите фотографию дома.");
    if (file.size > 5_000_000) throw new HttpError(413, "Фото больше 5 МБ.");
    if (!file.type.startsWith("image/")) throw new HttpError(400, "Нужен файл изображения.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    db.run(`UPDATE families SET photo = ?, photo_mime = ?, updated_at = ? WHERE id = ?`, [bytes, file.type, now(), text(member, "family_id")]);
    return c.json({ ok: true });
  });

  app.get("/api/family/photo", (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const family = db.one(`SELECT photo, photo_mime FROM families WHERE id = ?`, [text(member, "family_id")]);
    const photo = family?.photo;
    if (!(photo instanceof Uint8Array)) throw new HttpError(404, "Фотография ещё не загружена.");
    return c.body(photo as unknown as ArrayBuffer, 200, { "content-type": text(family, "photo_mime") || "image/jpeg" });
  });

  app.get("/api/meta", (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const familyId = text(member, "family_id");
    return c.json({
      objects: db.all(`SELECT id, name, kind, archived_at FROM objects WHERE family_id = ? ORDER BY name`, [familyId]).map(publicObject),
      categories: db.all(`SELECT id, name, parent_id, archived_at FROM categories WHERE family_id = ? ORDER BY name`, [familyId]).map(publicCategory),
      accounts: db.all(`SELECT * FROM funding_accounts WHERE family_id = ? ORDER BY name`, [familyId]).map(publicAccount),
      items: db.all(`SELECT id, name, object_id, deleted_at FROM budget_items WHERE family_id = ? AND deleted_at IS NULL ORDER BY name`, [familyId])
        .map((row) => ({ id: text(row, "id"), name: text(row, "name"), objectId: nullable(row, "object_id") })),
      contracts: db.all(`SELECT id, title, total_kopecks, budget_item_id FROM contracts WHERE family_id = ? AND deleted_at IS NULL`, [familyId])
        .map((row) => ({ id: text(row, "id"), title: text(row, "title"), total: integer(row, "total_kopecks"), itemId: nullable(row, "budget_item_id") }))
    });
  });

  app.post("/api/categories", async (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const body = await c.req.json() as Record<string, unknown>;
    const name = String(body.name ?? "").trim();
    if (name.length < 2) throw new HttpError(400, "Введите название категории.");
    const parentId = body.parentId ? String(body.parentId) : null;
    owns(db, "categories", parentId, text(member, "family_id"));
    const stamp = now();
    const categoryId = id();
    db.run(
      `INSERT INTO categories (id, family_id, parent_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
      [categoryId, text(member, "family_id"), parentId, name, stamp, stamp]
    );
    return c.json({ id: categoryId });
  });

  app.post("/api/categories/:categoryId/archive", (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const changed = db.run(
      `UPDATE categories SET archived_at = ?, updated_at = ? WHERE id = ? AND family_id = ? AND archived_at IS NULL`,
      [now(), now(), c.req.param("categoryId"), text(member, "family_id")]
    );
    if (!changed) throw new HttpError(404, "Категория не найдена.");
    return c.json({ ok: true });
  });

  app.post("/api/budget-items", async (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const body = await c.req.json() as Record<string, unknown>;
    const name = String(body.name ?? "").trim();
    if (name.length < 2) throw new HttpError(400, "Введите название статьи.");
    const familyId = text(member, "family_id");
    const objectId = body.objectId ? String(body.objectId) : unassignedObject(db, familyId);
    const categoryId = body.categoryId ? String(body.categoryId) : null;
    const parentId = body.parentId ? String(body.parentId) : null;
    owns(db, "objects", objectId, familyId);
    owns(db, "categories", categoryId, familyId);
    owns(db, "budget_items", parentId, familyId);
    const plan = moneyInput(body.approvedPlan);
    const priority = body.priority == null || body.priority === "" ? null : String(body.priority);
    if (priority && !PRIORITIES.has(priority)) throw new HttpError(400, "Неизвестный приоритет.");
    const stamp = now();
    const itemId = id();
    db.transaction(() => {
      db.run(
        `INSERT INTO budget_items (
          id, family_id, object_id, category_id, parent_id, name, quantity_text, unit,
          original_plan_kopecks, approved_plan_kopecks, period_text, priority, comment, version, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [
          itemId, familyId, objectId, categoryId, parentId, name,
          body.quantity ? String(body.quantity) : null,
          body.unit ? String(body.unit) : null,
          plan, plan,
          body.period ? String(body.period) : null,
          priority,
          body.comment ? String(body.comment) : null,
          stamp, stamp
        ]
      );
      if (plan != null) {
        db.run(
          `INSERT INTO budget_revisions (id, family_id, budget_item_id, previous_kopecks, next_kopecks, reason, author_member_id, created_at)
           VALUES (?, ?, ?, NULL, ?, ?, ?, ?)`,
          [id(), familyId, itemId, plan, "Первоначальный план", text(member, "id"), stamp]
        );
      }
      audit(db, familyId, text(member, "id"), "budget.create", "budget_item", itemId, { name });
    });
    return c.json({ id: itemId }, 201);
  });

  app.patch("/api/budget-items/:itemId", async (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const body = await c.req.json() as Record<string, unknown>;
    const familyId = text(member, "family_id");
    const itemId = c.req.param("itemId");
    const current = db.one(`SELECT * FROM budget_items WHERE id = ? AND family_id = ? AND deleted_at IS NULL`, [itemId, familyId]);
    if (!current) throw new HttpError(404, "Статья не найдена.");
    const nextPlan = body.approvedPlan === undefined ? integer(current, "approved_plan_kopecks") : moneyInput(body.approvedPlan);
    const planChanged = nextPlan !== integer(current, "approved_plan_kopecks");
    const reason = String(body.reason ?? "").trim();
    if (planChanged && reason.length < 3) throw new HttpError(400, "Для изменения плана напишите причину.");
    const version = Number(body.version);
    db.transaction(() => {
      const changed = db.run(
        `UPDATE budget_items
         SET name = ?, approved_plan_kopecks = ?, comment = ?, priority = ?, version = version + 1, updated_at = ?
         WHERE id = ? AND family_id = ? AND version = ? AND deleted_at IS NULL`,
        [
          String(body.name ?? text(current, "name")).trim() || text(current, "name"),
          nextPlan,
          body.comment === undefined ? nullable(current, "comment") : String(body.comment),
          body.priority === undefined ? nullable(current, "priority") : (body.priority ? String(body.priority) : null),
          now(), itemId, familyId, version
        ]
      );
      if (!changed) throw new HttpError(409, "Эту запись уже изменили на другом устройстве. Обновите страницу и повторите правку.");
      if (planChanged) {
        db.run(
          `INSERT INTO budget_revisions (id, family_id, budget_item_id, previous_kopecks, next_kopecks, reason, author_member_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [id(), familyId, itemId, integer(current, "approved_plan_kopecks"), nextPlan, reason, text(member, "id"), now()]
        );
      }
      audit(db, familyId, text(member, "id"), "budget.update", "budget_item", itemId);
    });
    const saved = db.one(`SELECT original_plan_kopecks, approved_plan_kopecks, version FROM budget_items WHERE id = ?`, [itemId])!;
    return c.json({
      version: Number(saved.version),
      originalPlan: integer(saved, "original_plan_kopecks"),
      approvedPlan: integer(saved, "approved_plan_kopecks")
    });
  });

  app.post("/api/contracts", async (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const body = await c.req.json() as Record<string, unknown>;
    const title = String(body.title ?? "").trim();
    if (title.length < 2) throw new HttpError(400, "Введите название договора.");
    const familyId = text(member, "family_id");
    const itemId = body.budgetItemId ? String(body.budgetItemId) : null;
    const objectId = body.objectId ? String(body.objectId) : null;
    owns(db, "budget_items", itemId, familyId);
    owns(db, "objects", objectId, familyId);
    const total = moneyInput(body.total);
    const contractId = id();
    const stamp = now();
    db.transaction(() => {
      db.run(
        `INSERT INTO contracts (id, family_id, object_id, budget_item_id, title, total_kopecks, comment, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [contractId, familyId, objectId, itemId, title, total, body.comment ? String(body.comment) : null, stamp, stamp]
      );
      if (itemId) {
        db.run(`UPDATE budget_items SET contract_id = ?, updated_at = ? WHERE id = ? AND family_id = ?`, [contractId, stamp, itemId, familyId]);
      }
    });
    return c.json({ id: contractId }, 201);
  });

  app.get("/api/budget", (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const filter: FactFilter = {
      from: c.req.query("from") || null,
      to: c.req.query("to") || null,
      payerId: c.req.query("payerId") || null,
      objectId: c.req.query("objectId") || null,
      categoryId: c.req.query("categoryId") || null
    };
    const { report } = loadReport(db, text(member, "family_id"), filter);
    return c.json(report);
  });

  app.get("/api/dashboard", (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const familyId = text(member, "family_id");
    const { report } = loadReport(db, familyId, {});
    const accounts = db.all(`SELECT * FROM funding_accounts WHERE family_id = ?`, [familyId]).map(accountModel);
    const snapshots = db.all(`SELECT * FROM balance_snapshots WHERE family_id = ?`, [familyId]).map(snapshotModel);
    const available = availableFunds(accounts, snapshots);
    const gap = deficit(report.totals.expectedFuture, available, report.totals.forecastUnknown);
    const events = db.all(
      `SELECT action, entity, created_at, actor_id FROM audit_log WHERE family_id = ? ORDER BY created_at DESC LIMIT 8`,
      [familyId]
    );
    const names = new Map(db.all(`SELECT id, display_name FROM members WHERE family_id = ?`, [familyId])
      .map((row) => [text(row, "id"), text(row, "display_name")]));
    return c.json({
      totals: report.totals,
      available,
      deficit: gap,
      events: events.map((event) => ({
        text: eventText(text(event, "action")),
        at: text(event, "created_at"),
        actor: names.get(text(event, "actor_id")) ?? "Семья"
      })),
      upcoming: report.items.filter((item) => !item.isGroup && item.priority && (item.due ?? 0) > 0).slice(0, 8)
    });
  });

  app.post("/api/payments", async (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const body = await c.req.json() as Record<string, unknown>;
    const created = createPayment(db, member, body, false);
    return c.json(created, 201);
  });

  app.get("/api/payments", (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    return c.json({ payments: listPayments(db, text(member, "family_id")) });
  });

  app.get("/api/payments/:paymentId", (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const payment = findPayment(db, c.req.param("paymentId"), text(member, "family_id"));
    return c.json({ payment: presentPayment(db, payment) });
  });

  app.patch("/api/payments/:paymentId", async (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const familyId = text(member, "family_id");
    const paymentId = c.req.param("paymentId");
    const current = findPayment(db, paymentId, familyId);
    if (nullable(current, "deleted_at")) throw new HttpError(400, "Сначала восстановите запись.");
    const body = await c.req.json() as Record<string, unknown>;
    const amount = body.amount === undefined ? Number(current.amount_kopecks) : requiredMoney(body.amount);
    const title = body.title === undefined ? text(current, "title") : String(body.title).trim();
    const status = body.status === undefined ? text(current, "status") : String(body.status);
    if (!STATUSES.has(status)) throw new HttpError(400, "Неизвестный статус оплаты.");
    const parts = body.allocations === undefined ? null : readParts(body);
    const version = Number(body.version);
    db.transaction(() => {
      const changed = db.run(
        `UPDATE payments SET title = ?, amount_kopecks = ?, paid_on = ?, payer_member_id = ?, payee = ?,
         status = ?, comment = ?, expense_kind = ?, version = version + 1, updated_at = ?
         WHERE id = ? AND family_id = ? AND version = ? AND deleted_at IS NULL`,
        [
          title || text(current, "title"),
          amount,
          body.paidOn === undefined ? nullable(current, "paid_on") : (body.paidOn ? String(body.paidOn) : null),
          body.payerId === undefined ? nullable(current, "payer_member_id") : (body.payerId ? String(body.payerId) : null),
          body.payee === undefined ? nullable(current, "payee") : String(body.payee),
          status,
          body.comment === undefined ? nullable(current, "comment") : String(body.comment),
          body.kind === undefined ? nullable(current, "expense_kind") : String(body.kind),
          now(), paymentId, familyId, version
        ]
      );
      if (!changed) throw new HttpError(409, "Эту запись уже изменили на другом устройстве. Обновите страницу и повторите правку.");
      if (parts) writeAllocations(db, familyId, paymentId, amount, nullable(current, "budget_item_id"), parts);
      else if (amount !== Number(current.amount_kopecks)) {
        const existing = db.all(`SELECT amount_kopecks FROM payment_allocations WHERE payment_id = ?`, [paymentId]);
        if (existing.length > 1) throw new HttpError(400, "Для разделённого платежа укажите распределение заново.");
        if (existing.length === 1) {
          db.run(`UPDATE payment_allocations SET amount_kopecks = ? WHERE payment_id = ? AND family_id = ?`, [amount, paymentId, familyId]);
        }
      }
      audit(db, familyId, text(member, "id"), "payment.update", "payment", paymentId);
    });
    return c.json({ payment: presentPayment(db, findPayment(db, paymentId, familyId)) });
  });

  app.post("/api/payments/:paymentId/refund", async (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const familyId = text(member, "family_id");
    const original = findPayment(db, c.req.param("paymentId"), familyId);
    if (text(original, "type") !== "expense") throw new HttpError(400, "Возврат привязывается к расходу.");
    const body = await c.req.json() as Record<string, unknown>;
    const amount = requiredMoney(body.amount);
    const already = db.all(
      `SELECT amount_kopecks FROM payments WHERE refund_of_id = ? AND family_id = ? AND deleted_at IS NULL AND status = 'confirmed'`,
      [text(original, "id"), familyId]
    ).reduce((sum, row) => sum + Number(row.amount_kopecks), 0);
    if (amount + already > Number(original.amount_kopecks)) throw new HttpError(400, "Возврат больше оставшейся суммы платежа.");
    const parts = readParts(body);
    const refundId = id();
    const stamp = now();
    db.transaction(() => {
      db.run(
        `INSERT INTO payments (
          id, family_id, type, title, paid_on, entered_on, payer_member_id, author_member_id, amount_kopecks,
          payee, budget_item_id, contract_id, status, comment, refund_of_id, version, created_at, updated_at
        ) VALUES (?, ?, 'refund', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, 1, ?, ?)`,
        [
          refundId, familyId, `Возврат: ${text(original, "title")}`,
          body.paidOn ? String(body.paidOn) : today(), stamp,
          nullable(original, "payer_member_id"), text(member, "id"), amount,
          nullable(original, "payee"), nullable(original, "budget_item_id"), nullable(original, "contract_id"),
          body.comment ? String(body.comment) : null, text(original, "id"), stamp, stamp
        ]
      );
      writeAllocations(db, familyId, refundId, amount, nullable(original, "budget_item_id"), parts);
      audit(db, familyId, text(member, "id"), "payment.refund", "payment", refundId);
    });
    return c.json({ id: refundId }, 201);
  });

  app.post("/api/payments/:paymentId/delete", (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const familyId = text(member, "family_id");
    const changed = db.run(
      `UPDATE payments SET deleted_at = ?, updated_at = ? WHERE id = ? AND family_id = ? AND deleted_at IS NULL`,
      [now(), now(), c.req.param("paymentId"), familyId]
    );
    if (!changed) throw new HttpError(404, "Запись не найдена.");
    audit(db, familyId, text(member, "id"), "payment.delete", "payment", c.req.param("paymentId"));
    return c.json({ ok: true });
  });

  app.post("/api/payments/:paymentId/restore", (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const familyId = text(member, "family_id");
    const changed = db.run(
      `UPDATE payments SET deleted_at = NULL, updated_at = ? WHERE id = ? AND family_id = ? AND deleted_at IS NOT NULL`,
      [now(), c.req.param("paymentId"), familyId]
    );
    if (!changed) throw new HttpError(404, "Запись не найдена.");
    audit(db, familyId, text(member, "id"), "payment.restore", "payment", c.req.param("paymentId"));
    return c.json({ ok: true });
  });

  app.post("/api/payments/:paymentId/receipt", async (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    findPayment(db, c.req.param("paymentId"), text(member, "family_id"));
    const form = await c.req.parseBody();
    const file = form.receipt;
    if (!(file instanceof File)) throw new HttpError(400, "Приложите фото чека.");
    if (file.size > 5_000_000) throw new HttpError(413, "Чек больше 5 МБ.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const attachmentId = id();
    db.run(
      `INSERT INTO attachments (id, family_id, payment_id, filename, mime, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [attachmentId, text(member, "family_id"), c.req.param("paymentId"), file.name || "чек", file.type || "application/octet-stream", bytes, now()]
    );
    return c.json({ id: attachmentId }, 201);
  });

  app.get("/api/payments/:paymentId/receipt", (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const familyId = text(member, "family_id");
    findPayment(db, c.req.param("paymentId"), familyId);
    const file = db.one(
      `SELECT mime, bytes FROM attachments WHERE payment_id = ? AND family_id = ? ORDER BY created_at DESC LIMIT 1`,
      [c.req.param("paymentId"), familyId]
    );
    if (!file || !(file.bytes instanceof Uint8Array)) throw new HttpError(404, "Чек не приложен.");
    return c.body(file.bytes as unknown as ArrayBuffer, 200, { "content-type": text(file, "mime") });
  });

  app.post("/api/accounts", async (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const body = await c.req.json() as Record<string, unknown>;
    const name = String(body.name ?? "").trim();
    const kind = String(body.kind ?? "");
    if (name.length < 2) throw new HttpError(400, "Введите название счёта.");
    if (!ACCOUNT_KINDS.has(kind)) throw new HttpError(400, "Выберите тип источника: ипотека, маткапитал, свои, кредит, наличные или счёт.");
    const accountId = id();
    const stamp = now();
    db.run(
      `INSERT INTO funding_accounts (id, family_id, name, kind, counts_as_available, balance_includes_credit, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [accountId, text(member, "family_id"), name, kind, body.countsAsAvailable === true ? 1 : 0, body.balanceIncludesCredit === true ? 1 : 0, stamp, stamp]
    );
    return c.json({ id: accountId }, 201);
  });

  app.post("/api/snapshots", async (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const body = await c.req.json() as Record<string, unknown>;
    const accountId = String(body.accountId ?? "");
    owns(db, "funding_accounts", accountId, text(member, "family_id"));
    const asOf = String(body.asOf ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) throw new HttpError(400, "Укажите дату снимка в формате ГГГГ-ММ-ДД.");
    const amount = moneyInput(body.amount);
    if (amount == null) throw new HttpError(400, "Укажите остаток на дату.");
    db.run(
      `INSERT INTO balance_snapshots (id, family_id, account_id, as_of, amount_kopecks, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id(), text(member, "family_id"), accountId, asOf, amount, body.note ? String(body.note) : null, now()]
    );
    return c.json({ ok: true }, 201);
  });

  app.post("/api/funding-transactions", async (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const body = await c.req.json() as Record<string, unknown>;
    const accountId = String(body.accountId ?? "");
    owns(db, "funding_accounts", accountId, text(member, "family_id"));
    db.run(
      `INSERT INTO funding_transactions (id, family_id, account_id, amount_kopecks, happened_on, kind, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id(), text(member, "family_id"), accountId, requiredMoney(body.amount) * (body.direction === "out" ? -1 : 1), body.happenedOn ? String(body.happenedOn) : null, String(body.kind ?? "movement"), body.note ? String(body.note) : null, now()]
    );
    return c.json({ ok: true }, 201);
  });

  app.get("/api/funding", (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const familyId = text(member, "family_id");
    const accounts = db.all(`SELECT * FROM funding_accounts WHERE family_id = ?`, [familyId]).map(accountModel);
    const snapshots = db.all(`SELECT * FROM balance_snapshots WHERE family_id = ? ORDER BY as_of`, [familyId]).map(snapshotModel);
    const transactions = db.all(`SELECT * FROM funding_transactions WHERE family_id = ?`, [familyId]);
    const calculated = transactions.length
      ? transactions.reduce((sum, row) => sum + Number(row.amount_kopecks), 0)
      : null;
    return c.json({
      accounts,
      snapshots,
      latest: latestSnapshots(snapshots),
      available: availableFunds(accounts, snapshots),
      calculated,
      note: "Снимки разных дат не складываются. Недостающая история не дополняется вымышленными операциями."
    });
  });

  app.post("/api/procurements", async (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const body = await c.req.json() as Record<string, unknown>;
    const title = String(body.title ?? "").trim();
    if (title.length < 2) throw new HttpError(400, "Что сравниваем?");
    const itemId = body.budgetItemId ? String(body.budgetItemId) : null;
    owns(db, "budget_items", itemId, text(member, "family_id"));
    const procurementId = id();
    const stamp = now();
    db.run(
      `INSERT INTO procurements (id, family_id, budget_item_id, title, requirements, volume_text, unit, due_on, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [procurementId, text(member, "family_id"), itemId, title, body.requirements ? String(body.requirements) : null, body.volume ? String(body.volume) : null, body.unit ? String(body.unit) : null, body.dueOn ? String(body.dueOn) : null, stamp, stamp]
    );
    return c.json({ id: procurementId }, 201);
  });

  app.get("/api/offers", (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const familyId = text(member, "family_id");
    const procurements = db.all(`SELECT * FROM procurements WHERE family_id = ? ORDER BY created_at DESC`, [familyId]);
    const offers = db.all(`SELECT * FROM offers WHERE family_id = ? ORDER BY created_at`, [familyId]).map((row) => presentOffer(row));
    return c.json({
      procurements: procurements.map((row) => ({
        id: text(row, "id"),
        title: text(row, "title"),
        itemId: nullable(row, "budget_item_id"),
        requirements: nullable(row, "requirements"),
        volume: nullable(row, "volume_text"),
        unit: nullable(row, "unit"),
        dueOn: nullable(row, "due_on")
      })),
      offers
    });
  });

  app.post("/api/offers", async (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const body = await c.req.json() as Record<string, unknown>;
    const procurement = db.one(`SELECT id FROM procurements WHERE id = ? AND family_id = ?`, [String(body.procurementId ?? ""), text(member, "family_id")]);
    if (!procurement) throw new HttpError(404, "Закупка не найдена.");
    const supplier = String(body.supplier ?? "").trim();
    if (supplier.length < 2) throw new HttpError(400, "Укажите поставщика.");
    const offerId = id();
    const stamp = now();
    db.run(
      `INSERT INTO offers (
        id, family_id, procurement_id, supplier, url, quantity, unit_price_kopecks, discount_kopecks,
        delivery_kopecks, unloading_kopecks, install_kopecks, other_kopecks, warranty, lead_time,
        payment_terms, availability, pros, cons, comment, status, version, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'candidate', 1, ?, ?)`,
      [
        offerId, text(member, "family_id"), text(procurement, "id"), supplier,
        body.url ? String(body.url) : null,
        body.quantity === "" || body.quantity == null ? null : Number(body.quantity),
        moneyInput(body.unitPrice), moneyInput(body.discount), moneyInput(body.delivery),
        moneyInput(body.unloading), moneyInput(body.install), moneyInput(body.otherRequired),
        body.warranty ? String(body.warranty) : null,
        body.leadTime ? String(body.leadTime) : null,
        body.paymentTerms ? String(body.paymentTerms) : null,
        body.availability ? String(body.availability) : null,
        body.pros ? String(body.pros) : null,
        body.cons ? String(body.cons) : null,
        body.comment ? String(body.comment) : null,
        stamp, stamp
      ]
    );
    return c.json({ offer: presentOffer(db.one(`SELECT * FROM offers WHERE id = ?`, [offerId])!) }, 201);
  });

  app.post("/api/offers/:offerId/choose", async (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const body = await c.req.json() as Record<string, unknown>;
    const reason = String(body.reason ?? "").trim();
    if (reason.length < 3) throw new HttpError(400, "Напишите, почему выбрали это предложение.");
    const familyId = text(member, "family_id");
    const offer = db.one(`SELECT * FROM offers WHERE id = ? AND family_id = ?`, [c.req.param("offerId"), familyId]);
    if (!offer) throw new HttpError(404, "Предложение не найдено.");
    const before = db.one(`SELECT COUNT(*) AS count FROM payments WHERE family_id = ?`, [familyId]);
    db.transaction(() => {
      db.run(
        `UPDATE offers SET status = 'rejected', updated_at = ? WHERE procurement_id = ? AND family_id = ? AND id != ?`,
        [now(), text(offer, "procurement_id"), familyId, text(offer, "id")]
      );
      db.run(
        `UPDATE offers SET status = 'chosen', choice_reason = ?, updated_at = ? WHERE id = ?`,
        [reason, now(), text(offer, "id")]
      );
      audit(db, familyId, text(member, "id"), "offer.choose", "offer", text(offer, "id"), { reason });
    });
    const after = db.one(`SELECT COUNT(*) AS count FROM payments WHERE family_id = ?`, [familyId]);
    return c.json({ ok: true, paymentsUnchanged: Number(before?.count) === Number(after?.count) });
  });

  app.post("/api/offers/:offerId/apply-plan", async (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const body = await c.req.json() as Record<string, unknown>;
    if (body.confirm !== true) throw new HttpError(400, "Перенос в план нужно подтвердить. Факт появится только после оплаты.");
    const familyId = text(member, "family_id");
    const offer = db.one(`SELECT * FROM offers WHERE id = ? AND family_id = ?`, [c.req.param("offerId"), familyId]);
    if (!offer || text(offer, "status") !== "chosen") throw new HttpError(400, "Сначала выберите победителя и напишите обоснование.");
    const total = offerTotal(offerParts(offer));
    if (!total.complete || total.total == null) throw new HttpError(400, "В предложении есть неизвестные расходы, в план его переносить рано.");
    const procurement = db.one(`SELECT budget_item_id FROM procurements WHERE id = ? AND family_id = ?`, [text(offer, "procurement_id"), familyId]);
    const itemId = nullable(procurement, "budget_item_id");
    if (!itemId) throw new HttpError(400, "Привяжите закупку к статье сметы.");
    const item = db.one(`SELECT * FROM budget_items WHERE id = ? AND family_id = ?`, [itemId, familyId]);
    if (!item) throw new HttpError(404, "Статья не найдена.");
    const reason = String(body.reason ?? "").trim() || text(offer, "choice_reason");
    db.transaction(() => {
      db.run(
        `UPDATE budget_items SET approved_plan_kopecks = ?, version = version + 1, updated_at = ? WHERE id = ?`,
        [total.total, now(), itemId]
      );
      db.run(
        `INSERT INTO budget_revisions (id, family_id, budget_item_id, previous_kopecks, next_kopecks, reason, author_member_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [id(), familyId, itemId, integer(item, "approved_plan_kopecks"), total.total, reason, text(member, "id"), now()]
      );
    });
    const saved = db.one(`SELECT original_plan_kopecks, approved_plan_kopecks FROM budget_items WHERE id = ?`, [itemId])!;
    return c.json({ originalPlan: integer(saved, "original_plan_kopecks"), approvedPlan: integer(saved, "approved_plan_kopecks") });
  });

  app.post("/api/import/preview", async (c) => importHandler(c, db, false));
  app.post("/api/import/commit", async (c) => importHandler(c, db, true));

  app.get("/api/export/budget.csv", (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const rows = listPayments(db, text(member, "family_id"));
    const header = ["Дата оплаты", "Название", "Сумма", "Статус", "Плательщик", "Получатель", "Комментарий"];
    const lines = [header, ...rows.map((row) => [
      row.paidOn ?? "",
      row.title,
      formatKopecks(row.type === "refund" ? -row.amount : row.amount),
      statusLabel(row.status),
      row.payerName ?? "",
      row.payee ?? "",
      row.comment ?? ""
    ])];
    const csv = `\uFEFF${lines.map((line) => line.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(";")).join("\n")}`;
    return c.body(csv, 200, { "content-type": "text/csv; charset=utf-8", "content-disposition": "attachment; filename=\"smeta.csv\"" });
  });

  app.get("/api/export/budget.xlsx", (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const familyId = text(member, "family_id");
    const { report } = loadReport(db, familyId, {});
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
      ["Статья", "План", "Факт", "К оплате", "Прогноз"],
      ...report.items.map((item) => [item.name, item.approvedPlan == null ? "не задан" : item.approvedPlan / 100, item.confirmed / 100, item.due == null ? "не задан" : item.due / 100, item.forecast == null ? "не задан" : item.forecast / 100])
    ]), "Бюджет");
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(listPayments(db, familyId).map((row) => ({
      Дата: row.paidOn,
      Название: row.title,
      Сумма: (row.type === "refund" ? -row.amount : row.amount) / 100,
      Статус: statusLabel(row.status)
    }))), "Расходы");
    const bytes = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
    return c.body(new Uint8Array(bytes) as unknown as ArrayBuffer, 200, {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": "attachment; filename=\"smeta.xlsx\""
    });
  });

  app.get("/api/backup", (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const familyId = text(member, "family_id");
    const dump = (sql: string) => db.all(sql, [familyId]);
    return c.json({
      version: 1,
      exportedAt: now(),
      family: db.one(`SELECT name, stage FROM families WHERE id = ?`, [familyId]),
      objects: dump(`SELECT id, name, kind, archived_at FROM objects WHERE family_id = ?`),
      categories: dump(`SELECT id, parent_id, name, archived_at FROM categories WHERE family_id = ?`),
      budgetItems: dump(`SELECT * FROM budget_items WHERE family_id = ?`),
      contracts: dump(`SELECT * FROM contracts WHERE family_id = ?`),
      payments: dump(`SELECT * FROM payments WHERE family_id = ?`),
      allocations: dump(`SELECT * FROM payment_allocations WHERE family_id = ?`),
      accounts: dump(`SELECT * FROM funding_accounts WHERE family_id = ?`),
      snapshots: dump(`SELECT * FROM balance_snapshots WHERE family_id = ?`),
      offers: dump(`SELECT * FROM offers WHERE family_id = ?`),
      procurements: dump(`SELECT * FROM procurements WHERE family_id = ?`)
    });
  });

  app.post("/api/restore", async (c) => {
    const member = requireMember(db, getCookie(c, COOKIE));
    const payload = await c.req.json() as { version?: number; payments?: Row[]; budgetItems?: Row[]; allocations?: Row[] };
    if (payload.version !== 1) throw new HttpError(400, "Этот файл резервной копии не подходит.");
    const familyId = text(member, "family_id");
    db.transaction(() => {
      for (const item of payload.budgetItems ?? []) upsertRow(db, "budget_items", item, familyId);
      for (const payment of payload.payments ?? []) upsertRow(db, "payments", payment, familyId);
      for (const allocation of payload.allocations ?? []) upsertRow(db, "payment_allocations", allocation, familyId);
      audit(db, familyId, text(member, "id"), "backup.restore", "family", familyId);
    });
    return c.json({ ok: true });
  });

  return app;

  function createPayment(database: PortalDb, member: Row, body: Record<string, unknown>, fromImport: boolean) {
    const familyId = text(member, "family_id");
    const title = String(body.title ?? "").trim();
    if (title.length < 2) throw new HttpError(400, "Введите название расхода.");
    const amount = requiredMoney(body.amount);
    const type = body.type === "transfer" ? "transfer" : "expense";
    const status = body.status == null ? "confirmed" : String(body.status);
    if (!STATUSES.has(status)) throw new HttpError(400, "Неизвестный статус оплаты.");
    const paidOn = body.paidOn ? String(body.paidOn) : null;
    const payee = body.payee ? String(body.payee) : "";
    const payerId = body.payerId ? String(body.payerId) : fromImport ? null : text(member, "id");
    if (payerId && !database.one(`SELECT id FROM members WHERE id = ? AND family_id = ?`, [payerId, familyId])) {
      throw new HttpError(400, "Плательщик не из вашей семьи.");
    }
    const itemId = body.budgetItemId ? String(body.budgetItemId) : null;
    const categoryId = body.categoryId ? String(body.categoryId) : null;
    const objectId = body.objectId ? String(body.objectId) : unassignedObject(database, familyId);
    const contractId = body.contractId ? String(body.contractId) : null;
    owns(database, "budget_items", itemId, familyId);
    owns(database, "categories", categoryId, familyId);
    owns(database, "objects", objectId, familyId);
    owns(database, "contracts", contractId, familyId);
    const kind = body.kind ? String(body.kind) : null;
    if (kind && !KINDS.has(kind)) throw new HttpError(400, "Неизвестный вид расхода.");
    const parts = readParts(body);
    if (!fromImport && type === "expense") {
      const duplicate = database.one(
        `SELECT id, title FROM payments
         WHERE family_id = ? AND deleted_at IS NULL AND type = 'expense'
           AND amount_kopecks = ? AND ifnull(paid_on, '') = ? AND lower(ifnull(payee, '')) = ? AND lower(title) = ?`,
        [familyId, amount, paidOn ?? "", payee.toLowerCase(), title.toLowerCase()]
      );
      if (duplicate && body.confirmDistinct !== true) {
        throw new HttpError(409, "Похожий платёж уже есть. Если это разные оплаты, подтвердите это отдельно.", {
          duplicates: [{ id: text(duplicate, "id"), title: text(duplicate, "title") }]
        });
      }
    }
    const paymentId = id();
    const stamp = now();
    database.transaction(() => {
      database.run(
        `INSERT INTO payments (
          id, family_id, type, title, paid_on, entered_on, payer_member_id, author_member_id, amount_kopecks,
          payee, account_id, object_id, category_id, budget_item_id, contract_id, expense_kind, status, comment,
          version, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [
          paymentId, familyId, type, title, paidOn, stamp, payerId, text(member, "id"), amount, payee,
          body.accountId ? String(body.accountId) : null, objectId, categoryId, itemId, contractId, kind, status,
          body.comment ? String(body.comment) : null, stamp, stamp
        ]
      );
      if (type !== "transfer") writeAllocations(database, familyId, paymentId, amount, itemId, parts);
      audit(database, familyId, text(member, "id"), "payment.create", "payment", paymentId, { title, status });
    });
    return { id: paymentId };
  }
}

async function importHandler(c: Context, db: PortalDb, commit: boolean): Promise<Response> {
  const member = requireMember(db, getCookie(c, COOKIE));
  const form = await c.req.parseBody();
  const file = form.file;
  if (!(file instanceof File)) throw new HttpError(400, "Выберите файл Excel .xlsx.");
  if (file.size > 8_000_000) throw new HttpError(413, "Файл больше 8 МБ.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const parsed = readWorkbook(bytes);
  const overrides = typeof form.overrides === "string" ? JSON.parse(form.overrides) as Record<string, { cls?: RowClass; categoryId?: string; objectId?: string }> : {};
  const familyId = text(member, "family_id");
  const known = db.all(
    `SELECT fingerprint, sheet, row_number FROM import_rows WHERE family_id = ? AND disposition = 'created'`,
    [familyId]
  ).map((row) => ({ fingerprint: text(row, "fingerprint"), sheet: text(row, "sheet"), row: Number(row.row_number) }));
  const rows = parsed.rows.map((row) => {
    const override = overrides[row.fingerprint];
    const suggested = suggestClass(row.rawText.split(" · ")[0] || row.rawText);
    const cls = suggested === "total" ? "total" : override?.cls ?? row.cls;
    return { ...row, cls };
  });
  const reviewed = reviewImport(rows, known);
  if (!commit) {
    return c.json({
      warning: reviewed.warning,
      rows: reviewed.rows.map((row) => ({
        sheet: row.sheet,
        row: row.row,
        rawText: row.rawText,
        rawAmount: row.rawAmount,
        amount: row.amount,
        fingerprint: row.fingerprint,
        cls: row.cls,
        disposition: row.disposition
      }))
    });
  }
  const batchId = id();
  let created = 0;
  db.transaction(() => {
    db.run(
      `INSERT INTO import_batches (id, family_id, filename, file_hash, status, warning, created_by, created_at)
       VALUES (?, ?, ?, ?, 'committed', ?, ?, ?)`,
      [batchId, familyId, file.name || "smeta.xlsx", parsed.fileHash, reviewed.warning, text(member, "id"), now()]
    );
    for (const row of reviewed.rows) {
      let paymentId: string | null = null;
      let budgetItemId: string | null = null;
      if (row.disposition === "create" && row.amount != null && row.cls === "expense") {
        const result = createImportedExpense(db, member, row, overrides[row.fingerprint]);
        paymentId = result.id;
        created += 1;
      } else if (row.disposition === "create" && row.amount != null && row.cls === "plan") {
        budgetItemId = createImportedPlan(db, member, row);
        created += 1;
      } else if (row.disposition === "create" && row.amount != null && row.cls === "snapshot") {
        createImportedSnapshot(db, member, row);
        created += 1;
      }
      db.run(
        `INSERT INTO import_rows (
          id, family_id, batch_id, sheet, row_number, raw_text, raw_amount, amount_kopecks, fingerprint, cls, disposition, payment_id, budget_item_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id(), familyId, batchId, row.sheet, row.row, row.rawText, row.rawAmount, row.amount, row.fingerprint, row.cls, row.disposition === "create" ? "created" : row.disposition, paymentId, budgetItemId, now()]
      );
    }
    audit(db, familyId, text(member, "id"), "import.commit", "import", batchId, { created, warning: reviewed.warning });
  });
  return c.json({ created, warning: reviewed.warning, batchId });
}

function createImportedExpense(db: PortalDb, member: Row, row: { rawText: string; amount: number | null; sheet: string; row: number }, override?: { categoryId?: string; objectId?: string }): { id: string } {
  const familyId = text(member, "family_id");
  const paymentId = id();
  const stamp = now();
  const objectId = override?.objectId || unassignedObject(db, familyId);
  const categoryId = override?.categoryId || null;
  owns(db, "objects", objectId, familyId);
  owns(db, "categories", categoryId, familyId);
  db.run(
    `INSERT INTO payments (
      id, family_id, type, title, paid_on, entered_on, payer_member_id, author_member_id, amount_kopecks,
      object_id, category_id, status, comment, version, created_at, updated_at
    ) VALUES (?, ?, 'expense', ?, NULL, ?, NULL, ?, ?, ?, ?, 'pending', ?, 1, ?, ?)`,
    [paymentId, familyId, row.rawText.slice(0, 180), stamp, text(member, "id"), row.amount, objectId, categoryId, `Импорт ${row.sheet}, строка ${row.row}. Дата и плательщик в файле не заданы.`, stamp, stamp]
  );
  return { id: paymentId };
}

function createImportedPlan(db: PortalDb, member: Row, row: { rawText: string; amount: number | null }): string {
  const itemId = id();
  const stamp = now();
  db.run(
    `INSERT INTO budget_items (
      id, family_id, object_id, name, original_plan_kopecks, approved_plan_kopecks, comment, version, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    [itemId, text(member, "family_id"), unassignedObject(db, text(member, "family_id")), row.rawText.slice(0, 180), row.amount, row.amount, "Импортировано как план, не как оплата.", stamp, stamp]
  );
  return itemId;
}

function createImportedSnapshot(db: PortalDb, member: Row, row: { rawText: string; amount: number | null }): void {
  const familyId = text(member, "family_id");
  let account = db.one(`SELECT id FROM funding_accounts WHERE family_id = ? AND name = ?`, [familyId, row.rawText.slice(0, 120)]);
  const accountId = account ? text(account, "id") : id();
  if (!account) {
    const stamp = now();
    db.run(
      `INSERT INTO funding_accounts (id, family_id, name, kind, counts_as_available, balance_includes_credit, created_at, updated_at)
       VALUES (?, ?, ?, 'own', 0, 0, ?, ?)`,
      [accountId, familyId, row.rawText.slice(0, 120), stamp, stamp]
    );
  }
  db.run(
    `INSERT INTO balance_snapshots (id, family_id, account_id, as_of, amount_kopecks, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [id(), familyId, accountId, "1970-01-01", row.amount, "Дата в файле не была указана, снимок не считается подтверждённым остатком на сегодня.", now()]
  );
}

function findPayment(db: PortalDb, paymentId: string, familyId: string): Row {
  const payment = db.one(`SELECT * FROM payments WHERE id = ? AND family_id = ?`, [paymentId, familyId]);
  if (!payment) throw new HttpError(404, "Запись не найдена.");
  return payment;
}

function listPayments(db: PortalDb, familyId: string) {
  const names = new Map(db.all(`SELECT id, display_name FROM members WHERE family_id = ?`, [familyId]).map((row) => [text(row, "id"), text(row, "display_name")]));
  return db.all(`SELECT * FROM payments WHERE family_id = ? ORDER BY entered_on DESC`, [familyId]).map((row) => ({
    ...presentPayment(db, row),
    payerName: names.get(text(row, "payer_member_id")) ?? null,
    authorName: names.get(text(row, "author_member_id")) ?? null
  }));
}

function presentPayment(db: PortalDb, row: Row) {
  const allocations = db.all(`SELECT budget_item_id, amount_kopecks FROM payment_allocations WHERE payment_id = ?`, [text(row, "id")]);
  return {
    id: text(row, "id"),
    type: text(row, "type"),
    title: text(row, "title"),
    amount: Number(row.amount_kopecks),
    paidOn: nullable(row, "paid_on"),
    payerId: nullable(row, "payer_member_id"),
    authorId: text(row, "author_member_id"),
    payee: nullable(row, "payee"),
    status: text(row, "status"),
    comment: nullable(row, "comment"),
    itemId: nullable(row, "budget_item_id"),
    contractId: nullable(row, "contract_id"),
    deleted: nullable(row, "deleted_at") != null,
    version: Number(row.version),
    allocations: allocations.map((part) => ({ itemId: text(part, "budget_item_id"), amount: Number(part.amount_kopecks) }))
  };
}

function presentOffer(row: Row) {
  const parts = offerParts(row);
  const total = offerTotal(parts);
  return {
    id: text(row, "id"),
    procurementId: text(row, "procurement_id"),
    supplier: text(row, "supplier"),
    url: nullable(row, "url"),
    status: text(row, "status"),
    reason: nullable(row, "choice_reason"),
    pros: nullable(row, "pros"),
    cons: nullable(row, "cons"),
    parts,
    total: total.total,
    complete: total.complete,
    unknown: total.unknown
  };
}

function offerParts(row: Row) {
  return {
    quantity: row.quantity == null ? null : Number(row.quantity),
    unitPrice: integer(row, "unit_price_kopecks"),
    discount: integer(row, "discount_kopecks"),
    delivery: integer(row, "delivery_kopecks"),
    unloading: integer(row, "unloading_kopecks"),
    install: integer(row, "install_kopecks"),
    otherRequired: integer(row, "other_kopecks")
  };
}

function sessionUser(db: PortalDb, member: Row) {
  const family = db.one(`SELECT name, stage, version FROM families WHERE id = ?`, [text(member, "family_id")])!;
  return { ...publicMember(member), familyName: text(family, "name"), stage: text(family, "stage"), familyVersion: Number(family.version) };
}

function publicObject(row: Row) {
  return { id: text(row, "id"), name: text(row, "name"), kind: text(row, "kind"), archived: nullable(row, "archived_at") != null };
}

function publicCategory(row: Row) {
  return { id: text(row, "id"), name: text(row, "name"), parentId: nullable(row, "parent_id"), archived: nullable(row, "archived_at") != null };
}

function publicAccount(row: Row) {
  return accountModel(row);
}

function accountModel(row: Row) {
  return {
    id: text(row, "id"),
    name: text(row, "name"),
    kind: text(row, "kind"),
    countsAsAvailable: Number(row.counts_as_available) === 1,
    balanceIncludesCredit: Number(row.balance_includes_credit) === 1
  };
}

function snapshotModel(row: Row) {
  return { accountId: text(row, "account_id"), asOf: text(row, "as_of"), amount: Number(row.amount_kopecks), note: nullable(row, "note") };
}

function eventText(action: string): string {
  const labels: Record<string, string> = {
    "payment.create": "Добавлен расход",
    "payment.update": "Изменён расход",
    "payment.refund": "Оформлен возврат",
    "payment.delete": "Расход скрыт",
    "payment.restore": "Расход восстановлен",
    "budget.create": "Добавлена статья бюджета",
    "budget.update": "Обновлена статья бюджета",
    "import.commit": "Импортирована смета",
    "offer.choose": "Выбрано предложение поставщика",
    "member.join": "В семье новый участник",
    "member.revoke": "Доступ участника отключён",
    "backup.restore": "Восстановлена резервная копия"
  };
  return labels[action] ?? "Изменение в семейных данных";
}

function statusLabel(status: string): string {
  if (status === "confirmed") return "подтверждено";
  if (status === "pending") return "на сверке";
  return "черновик";
}

function upsertRow(db: PortalDb, table: "budget_items" | "payments" | "payment_allocations", source: Row, familyId: string): void {
  const row: Record<string, string | number | null | Uint8Array> = { ...(source as Record<string, string | number | null | Uint8Array>), family_id: familyId };
  const keys = Object.keys(row).filter((key) => key !== "photo");
  const columns = keys.join(", ");
  const values = keys.map((key) => row[key]);
  const updates = keys.filter((key) => key !== "id").map((key) => `${key} = excluded.${key}`).join(", ");
  db.run(
    `INSERT INTO ${table} (${columns}) VALUES (${keys.map(() => "?").join(", ")})
     ON CONFLICT(id) DO UPDATE SET ${updates} WHERE ${table}.family_id = excluded.family_id`,
    values
  );
}
