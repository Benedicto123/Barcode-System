import type { SQLiteDatabase } from 'expo-sqlite';

export type Role = 'owner' | 'admin' | 'staff';
export type User = { id: number; name: string; role: Role };
export type Product = {
  id: number;
  barcode: string;
  name: string;
  price_cents: number;
  tax_rate: number;
  stock_qty: number;
  category?: string | null;
};
type ProductInput = Omit<Product, 'id'>;
type SalePaymentMethod = 'cash' | 'mobile_money' | 'card' | 'credit';

const defaultSettings = [
  ['business_name', 'My Shop'],
  ['currency', 'UGX'],
  ['currency_symbol', 'UGX'],
  ['default_tax_rate', '18'],
  ['receipt_footer', 'Thank you for your business!'],
  ['next_barcode', '10001'],
  ['setup_complete', '0'],
  ['db_version', '1'],
] as const;

export async function migrateDbIfNeeded(db: SQLiteDatabase) {
  await db.execAsync('PRAGMA foreign_keys = ON;');
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      pin_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'staff')),
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      barcode TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
      tax_rate INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate >= 0 AND tax_rate <= 100),
      stock_qty INTEGER NOT NULL DEFAULT 0 CHECK (stock_qty >= 0),
      category TEXT,
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (created_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS sales (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cashier_id INTEGER NOT NULL,
      subtotal_cents INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_cents >= 0),
      tax_cents INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
      discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
      total_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
      payment_method TEXT NOT NULL DEFAULT 'cash'
        CHECK (payment_method IN ('cash', 'mobile_money', 'card', 'credit')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (cashier_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS sale_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      qty INTEGER NOT NULL CHECK (qty > 0),
      unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
      line_total_cents INTEGER NOT NULL CHECK (line_total_cents >= 0),
      FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products(id)
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      action TEXT NOT NULL,
      details TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stock_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      change_qty INTEGER NOT NULL,
      reason TEXT NOT NULL CHECK (reason IN ('sale', 'restock', 'adjustment', 'return')),
      user_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (product_id) REFERENCES products(id),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);
    CREATE INDEX IF NOT EXISTS idx_products_active ON products(active);
    CREATE INDEX IF NOT EXISTS idx_sales_cashier ON sales(cashier_id);
    CREATE INDEX IF NOT EXISTS idx_sales_created ON sales(created_at);
    CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON sale_items(sale_id);
    CREATE INDEX IF NOT EXISTS idx_sale_items_product ON sale_items(product_id);
    CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_log(user_id);
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);
    CREATE INDEX IF NOT EXISTS idx_stock_product ON stock_movements(product_id);
  `);

  for (const [key, value] of defaultSettings) {
    await db.runAsync('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)', key, value);
  }
}

export async function countUsers(db: SQLiteDatabase) {
  const result = await db.getFirstAsync<{ count: number }>('SELECT COUNT(*) AS count FROM users');
  if (!result) throw new Error('Could not read the user count from the local database.');
  return result.count;
}

export async function createUser(db: SQLiteDatabase, name: string, pinHash: string, role: Role) {
  const normalizedName = name.trim();
  if (!normalizedName || !/^[a-f0-9]{64}$/i.test(pinHash)) {
    throw new Error('A name and a valid PIN hash are required.');
  }

  const result = await db.runAsync(
    'INSERT INTO users (name, pin_hash, role) VALUES (?, ?, ?)',
    normalizedName,
    pinHash.toLowerCase(),
    role,
  );
  await db.runAsync("UPDATE settings SET value = '1' WHERE key = 'setup_complete'");
  return { id: result.lastInsertRowId, name: normalizedName, role };
}

export async function authenticateUser(db: SQLiteDatabase, pinHash: string): Promise<User | null> {
  const user = await db.getFirstAsync<User & { active: number }>(
    'SELECT id, name, role, active FROM users WHERE pin_hash = ? AND active = 1 ORDER BY id LIMIT 1',
    pinHash.toLowerCase(),
  );
  if (!user) return null;

  await db.runAsync(
    'INSERT INTO audit_log (user_id, action, details) VALUES (?, ?, ?)',
    user.id,
    'login',
    'User signed in.',
  );
  return { id: user.id, name: user.name, role: user.role };
}

export async function listProducts(db: SQLiteDatabase) {
  return db.getAllAsync<Product>(
    `SELECT id, barcode, name, price_cents, tax_rate, stock_qty, category
     FROM products WHERE active = 1 ORDER BY name`,
  );
}

export async function addProduct(db: SQLiteDatabase, input: ProductInput, createdBy: number) {
  const name = input.name.trim();
  const barcode = input.barcode.trim();
  if (!name || !barcode ||
      !Number.isSafeInteger(input.price_cents) || input.price_cents < 0 ||
      !Number.isSafeInteger(input.tax_rate) || input.tax_rate < 0 || input.tax_rate > 100 ||
      !Number.isSafeInteger(input.stock_qty) || input.stock_qty < 0) {
    throw new Error('Product details are invalid.');
  }

  await db.withTransactionAsync(async () => {
    const result = await db.runAsync(
      `INSERT INTO products
         (barcode, name, price_cents, tax_rate, stock_qty, category, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      barcode,
      name,
      input.price_cents,
      input.tax_rate,
      input.stock_qty,
      input.category ?? null,
      createdBy,
    );
    if (input.stock_qty > 0) {
      await db.runAsync(
        'INSERT INTO stock_movements (product_id, change_qty, reason, user_id) VALUES (?, ?, ?, ?)',
        result.lastInsertRowId,
        input.stock_qty,
        'restock',
        createdBy,
      );
    }
    await db.runAsync(
      'INSERT INTO audit_log (user_id, action, details) VALUES (?, ?, ?)',
      createdBy,
      'product.created',
      JSON.stringify({ productId: result.lastInsertRowId, barcode }),
    );
  });
}

export async function findProduct(db: SQLiteDatabase, barcode: string) {
  return db.getFirstAsync<Product>(
    `SELECT id, barcode, name, price_cents, tax_rate, stock_qty, category
     FROM products WHERE barcode = ? AND active = 1`,
    barcode.trim(),
  );
}

export async function recordSale(
  db: SQLiteDatabase,
  cashierId: number,
  items: Array<{ product: Product; qty: number }>,
  discountCents: number,
  paymentMethod: SalePaymentMethod,
) {
  if (!items.length || !Number.isSafeInteger(discountCents) || discountCents < 0) {
    throw new Error('Sale details are invalid.');
  }

  let saleResult = { subtotal: 0, tax: 0, total: 0 };
  await db.withTransactionAsync(async () => {
    let subtotal = 0;
    let taxNumerator = 0;
    const checkedItems: Array<{
      product: Product;
      qty: number;
      lineTotal: number;
    }> = [];

    for (const item of items) {
      if (!Number.isSafeInteger(item.qty) || item.qty < 1) {
        throw new Error('Sale item quantity must be a positive whole number.');
      }
      const product = await db.getFirstAsync<Product>(
        `SELECT id, barcode, name, price_cents, tax_rate, stock_qty, category
         FROM products WHERE id = ? AND active = 1`,
        item.product.id,
      );
      if (!product || product.stock_qty < item.qty) {
        throw new Error(`Product "${item.product.name}" is unavailable or has insufficient stock.`);
      }

      const lineTotal = product.price_cents * item.qty;
      if (!Number.isSafeInteger(lineTotal)) throw new Error('Sale amount is too large.');
      subtotal += lineTotal;
      taxNumerator += lineTotal * product.tax_rate;
      checkedItems.push({ product, qty: item.qty, lineTotal });
    }

    const tax = Math.round(taxNumerator / 100);
    const total = Math.max(0, subtotal + tax - discountCents);
    if (![subtotal, tax, total].every(Number.isSafeInteger)) {
      throw new Error('Sale amount is too large.');
    }

    const sale = await db.runAsync(
      `INSERT INTO sales
         (cashier_id, subtotal_cents, tax_cents, discount_cents, total_cents, payment_method)
       VALUES (?, ?, ?, ?, ?, ?)`,
      cashierId,
      subtotal,
      tax,
      discountCents,
      total,
      paymentMethod,
    );

    for (const item of checkedItems) {
      await db.runAsync(
        `INSERT INTO sale_items
           (sale_id, product_id, qty, unit_price_cents, line_total_cents)
         VALUES (?, ?, ?, ?, ?)`,
        sale.lastInsertRowId,
        item.product.id,
        item.qty,
        item.product.price_cents,
        item.lineTotal,
      );
      const stockUpdate = await db.runAsync(
        'UPDATE products SET stock_qty = stock_qty - ?, updated_at = datetime(\'now\') WHERE id = ? AND stock_qty >= ?',
        item.qty,
        item.product.id,
        item.qty,
      );
      if (stockUpdate.changes !== 1) {
        throw new Error(`Product "${item.product.name}" no longer has sufficient stock.`);
      }
      await db.runAsync(
        'INSERT INTO stock_movements (product_id, change_qty, reason, user_id) VALUES (?, ?, ?, ?)',
        item.product.id,
        -item.qty,
        'sale',
        cashierId,
      );
    }

    await db.runAsync(
      'INSERT INTO audit_log (user_id, action, details) VALUES (?, ?, ?)',
      cashierId,
      'sale',
      JSON.stringify({ saleId: sale.lastInsertRowId, total_cents: total }),
    );
    saleResult = { subtotal, tax, total };
  });

  return saleResult;
}
