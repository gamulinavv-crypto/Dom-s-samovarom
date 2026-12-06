export const schema = `
CREATE TABLE IF NOT EXISTS families (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  stage TEXT NOT NULL,
  photo BLOB,
  photo_mime TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL,
  disabled_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  created_by TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_by TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS objects (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  parent_id TEXT,
  name TEXT NOT NULL,
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS contracts (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  object_id TEXT,
  budget_item_id TEXT,
  title TEXT NOT NULL,
  total_kopecks INTEGER,
  comment TEXT,
  deleted_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS budget_items (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  object_id TEXT,
  category_id TEXT,
  parent_id TEXT,
  name TEXT NOT NULL,
  quantity_text TEXT,
  unit TEXT,
  unit_price_kopecks INTEGER,
  original_plan_kopecks INTEGER,
  approved_plan_kopecks INTEGER,
  period_text TEXT,
  priority TEXT,
  status TEXT,
  comment TEXT,
  contract_id TEXT,
  deleted_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS budget_revisions (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  budget_item_id TEXT NOT NULL,
  previous_kopecks INTEGER,
  next_kopecks INTEGER,
  reason TEXT NOT NULL,
  author_member_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS funding_accounts (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  counts_as_available INTEGER NOT NULL DEFAULT 0,
  balance_includes_credit INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  paid_on TEXT,
  entered_on TEXT NOT NULL,
  payer_member_id TEXT,
  author_member_id TEXT NOT NULL,
  amount_kopecks INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'RUB',
  payee TEXT,
  account_id TEXT,
  transfer_to_account_id TEXT,
  object_id TEXT,
  category_id TEXT,
  budget_item_id TEXT,
  contract_id TEXT,
  expense_kind TEXT,
  status TEXT NOT NULL,
  comment TEXT,
  refund_of_id TEXT,
  deleted_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS payment_allocations (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  payment_id TEXT NOT NULL,
  budget_item_id TEXT NOT NULL,
  amount_kopecks INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS balance_snapshots (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  as_of TEXT NOT NULL,
  amount_kopecks INTEGER NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS funding_transactions (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  amount_kopecks INTEGER NOT NULL,
  happened_on TEXT,
  kind TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS procurements (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  budget_item_id TEXT,
  title TEXT NOT NULL,
  requirements TEXT,
  volume_text TEXT,
  unit TEXT,
  due_on TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS offers (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  procurement_id TEXT NOT NULL,
  supplier TEXT NOT NULL,
  url TEXT,
  quantity REAL,
  unit_price_kopecks INTEGER,
  discount_kopecks INTEGER,
  delivery_kopecks INTEGER,
  unloading_kopecks INTEGER,
  install_kopecks INTEGER,
  other_kopecks INTEGER,
  warranty TEXT,
  lead_time TEXT,
  payment_terms TEXT,
  availability TEXT,
  pros TEXT,
  cons TEXT,
  comment TEXT,
  status TEXT NOT NULL,
  choice_reason TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  payment_id TEXT,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes BLOB NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS import_batches (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  file_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  warning TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS import_rows (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  sheet TEXT NOT NULL,
  row_number INTEGER NOT NULL,
  raw_text TEXT NOT NULL,
  raw_amount TEXT,
  amount_kopecks INTEGER,
  fingerprint TEXT NOT NULL,
  cls TEXT NOT NULL,
  disposition TEXT NOT NULL,
  payment_id TEXT,
  budget_item_id TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  actor_id TEXT,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT,
  payload_json TEXT,
  created_at TEXT NOT NULL
);
`;
