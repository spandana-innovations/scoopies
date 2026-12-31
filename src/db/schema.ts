import type Database from "better-sqlite3";

/**
 * Creates all tables if they do not exist. Idempotent — safe to run on every
 * boot. SQLite is a single file; there is no separate migration engine for the
 * MVP, but each statement is written to be additive.
 */
export function migrate(db: Database.Database): void {
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  db.exec(`
    CREATE TABLE IF NOT EXISTS products (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      sku           TEXT    NOT NULL UNIQUE,
      name          TEXT    NOT NULL,
      description   TEXT,
      price_paise   INTEGER NOT NULL CHECK (price_paise >= 0),
      stock         INTEGER NOT NULL DEFAULT 0,
      is_active     INTEGER NOT NULL DEFAULT 1,
      created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
      updated_at    TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS orders (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_wa_id    TEXT    NOT NULL,
      customer_name     TEXT,
      status            TEXT    NOT NULL DEFAULT 'pending_payment',
      fulfilment_type   TEXT,
      delivery_address  TEXT,
      delivery_staff_id INTEGER REFERENCES delivery_staff(id) ON DELETE SET NULL,
      total_paise       INTEGER NOT NULL DEFAULT 0,
      note              TEXT,
      created_at        TEXT    NOT NULL DEFAULT (datetime('now')),
      updated_at        TEXT    NOT NULL DEFAULT (datetime('now')),
      paid_at           TEXT,
      completed_at      TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
    CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_wa_id);

    CREATE TABLE IF NOT EXISTS order_items (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id          INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id        INTEGER REFERENCES products(id) ON DELETE SET NULL,
      product_name      TEXT    NOT NULL,
      unit_price_paise  INTEGER NOT NULL,
      quantity          INTEGER NOT NULL CHECK (quantity > 0),
      line_total_paise  INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);

    CREATE TABLE IF NOT EXISTS dashboard_users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      username      TEXT    NOT NULL UNIQUE,
      password_hash TEXT    NOT NULL,
      role          TEXT    NOT NULL DEFAULT 'staff',
      is_active     INTEGER NOT NULL DEFAULT 1,
      created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS delivery_staff (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT    NOT NULL,
      phone       TEXT,
      email       TEXT,
      id_type     TEXT,
      id_number   TEXT,
      is_active   INTEGER NOT NULL DEFAULT 1,
      created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS customers (
      wa_id       TEXT PRIMARY KEY,
      name        TEXT,
      email       TEXT,
      address     TEXT,
      latitude    REAL,
      longitude   REAL,
      orders_count INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS messages (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_wa_id TEXT    NOT NULL,
      direction      TEXT    NOT NULL,          -- 'in' | 'out'
      body           TEXT,
      kind           TEXT    NOT NULL DEFAULT 'text', -- 'text' | 'image' | 'order'
      created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_messages_customer ON messages(customer_wa_id, id);

    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- Audit log for deleted orders: a JSON snapshot kept after the order row is
    -- removed, so a deletion on the shared kiosk is never silently lost.
    CREATE TABLE IF NOT EXISTS deleted_orders (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id    INTEGER NOT NULL,
      snapshot    TEXT    NOT NULL,     -- JSON of the order + items at deletion
      total_paise INTEGER NOT NULL DEFAULT 0,
      customer    TEXT,                 -- name / number for quick display
      deleted_by  TEXT,                 -- dashboard user who deleted it
      deleted_at  TEXT    NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // Additive migrations for databases created before these columns existed
  // (the CREATE TABLE above only applies to brand-new databases).
  ensureColumn(db, "dashboard_users", "role", "TEXT NOT NULL DEFAULT 'staff'");
  ensureColumn(db, "dashboard_users", "is_active", "INTEGER NOT NULL DEFAULT 1");

  // Product grouping, menu ordering, item numbers and images.
  ensureColumn(db, "products", "category", "TEXT NOT NULL DEFAULT 'Other'");
  ensureColumn(db, "products", "sort_order", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "products", "item_number", "INTEGER");
  ensureColumn(db, "products", "image_url", "TEXT");
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_products_item_number ON products(item_number) WHERE item_number IS NOT NULL"
  );

  ensureColumn(db, "delivery_staff", "email", "TEXT");
  ensureColumn(db, "delivery_staff", "id_type", "TEXT");
  ensureColumn(db, "delivery_staff", "id_number", "TEXT");

  ensureColumn(db, "orders", "customer_email", "TEXT");
  ensureColumn(db, "orders", "latitude", "REAL");
  ensureColumn(db, "orders", "longitude", "REAL");
  ensureColumn(db, "orders", "contact_phone", "TEXT");
  ensureColumn(db, "orders", "payment_method", "TEXT"); // online | cash | card | upi | pickup
  ensureColumn(db, "orders", "payment_ref", "TEXT"); // gateway payment id
  ensureColumn(db, "orders", "payment_link_url", "TEXT");
  ensureColumn(db, "orders", "invoice_no", "TEXT");
  ensureColumn(db, "orders", "delivery_provider", "TEXT");
  ensureColumn(db, "orders", "delivery_fee_paise", "INTEGER");
  ensureColumn(db, "orders", "delivery_tracking_url", "TEXT");
  // Set when an order's stock has been deducted. Decouples stock commitment
  // from payment so pay-at-counter pickups can be packed (and commit stock)
  // before they're paid, without ever double-deducting.
  ensureColumn(db, "orders", "stock_committed_at", "TEXT");

  // Swiggy orders sit alongside shop orders; the indexes stop duplicates.
  ensureColumn(db, "orders", "source", "TEXT NOT NULL DEFAULT 'shop'");
  ensureColumn(db, "orders", "external_ref", "TEXT");
  ensureColumn(db, "orders", "aggregator_id", "TEXT");
  ensureColumn(db, "orders", "sync_error", "TEXT");
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_external_ref ON orders(source, external_ref) WHERE external_ref IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_aggregator_id ON orders(aggregator_id) WHERE aggregator_id IS NOT NULL;
  `);

  ensureColumn(db, "customers", "profile_pic_url", "TEXT");
  ensureColumn(db, "customers", "contact_phone", "TEXT");
  ensureColumn(db, "customers", "chat_jid", "TEXT");
}

/** Adds a column to a table if it does not already exist (idempotent). */
function ensureColumn(
  db: Database.Database,
  table: string,
  column: string,
  ddl: string
): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (cols.some((c) => c.name === column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}
