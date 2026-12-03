const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { AsyncLocalStorage } = require("node:async_hooks");
const bcrypt = require("bcryptjs");
require("dotenv").config();
const express = require("express");
const jwt = require("jsonwebtoken");
const mysql = require("mysql2/promise");
const { z } = require("zod");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(48).toString("hex");
const money = (value) => Number.isSafeInteger(value) && value >= 0;
const databaseName = process.env.MYSQL_DATABASE || "barcode_system";
if (!/^[a-zA-Z0-9_]+$/.test(databaseName)) throw new Error("MYSQL_DATABASE may contain only letters, numbers, and underscores.");
const appTableNames = ["users", "settings", "products", "sales", "sale_items", "stock_movements", "audit_log", "revoked_tokens"];
const qualifyAppTables = (sql) => appTableNames.reduce(
  (statement, table) => statement.replace(new RegExp(`\\b${table}\\b`, "g"), `app_${table}`),
  sql,
);
const transactionContext = new AsyncLocalStorage();
let pool;
const db = {
  async query(sql, params = []) {
    sql = sql
      .replace(/INSERT\s+OR\s+IGNORE\s+INTO/gi, "INSERT IGNORE INTO")
      .replace(/INSERT\s+OR\s+REPLACE\s+INTO/gi, "REPLACE INTO")
      .replace(/date\('now','start of month'\)/gi, "DATE_FORMAT(CURRENT_DATE, '%Y-%m-01')");
    sql = qualifyAppTables(sql);
    const connection = transactionContext.getStore() || pool;
    const [rows] = await connection.execute(sql, params);
    if (Array.isArray(rows)) return rows;
    return { changes: rows.affectedRows, lastInsertRowid: rows.insertId, affectedRows: rows.affectedRows, insertId: rows.insertId };
  },
  prepare(sql) {
    return {
      all: (...params) => db.query(sql, params),
      get: async (...params) => (await db.query(sql, params))[0],
      run: (...params) => db.query(sql, params),
    };
  },
};
const transaction = (callback) => async (...args) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await transactionContext.run(connection, () => callback(...args));
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const schema = [
  `CREATE TABLE IF NOT EXISTS users (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(80) NOT NULL UNIQUE,
    pin_hash VARCHAR(100) NOT NULL,
    role ENUM('owner','admin','staff') NOT NULL,
    owner_guard TINYINT GENERATED ALWAYS AS (CASE WHEN role='owner' THEN 1 ELSE NULL END) STORED UNIQUE,
    active TINYINT NOT NULL DEFAULT 1,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB`,
  "CREATE TABLE IF NOT EXISTS settings (setting_key VARCHAR(100) PRIMARY KEY, value TEXT NOT NULL) ENGINE=InnoDB",
  `CREATE TABLE IF NOT EXISTS products (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    barcode VARCHAR(64) NOT NULL UNIQUE,
    name VARCHAR(120) NOT NULL,
    price BIGINT UNSIGNED NOT NULL,
    tax_rate DOUBLE NOT NULL DEFAULT 0,
    stock INT UNSIGNED NOT NULL DEFAULT 0,
    category VARCHAR(80) NOT NULL DEFAULT '',
    active TINYINT NOT NULL DEFAULT 1,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_products_active(active)
  ) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS sales (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    receipt_no VARCHAR(80) NOT NULL UNIQUE,
    cashier_id BIGINT UNSIGNED NOT NULL,
    subtotal BIGINT UNSIGNED NOT NULL,
    tax BIGINT UNSIGNED NOT NULL,
    discount BIGINT UNSIGNED NOT NULL DEFAULT 0,
    total BIGINT UNSIGNED NOT NULL,
    payment_method VARCHAR(24) NOT NULL,
    amount_paid BIGINT UNSIGNED NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    share_token VARCHAR(64) UNIQUE,
    share_expires DATETIME NULL,
    active TINYINT NOT NULL DEFAULT 1,
    INDEX idx_sales_created(created_at),
    CONSTRAINT fk_app_sales_cashier FOREIGN KEY(cashier_id) REFERENCES users(id)
  ) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS sale_items (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    sale_id BIGINT UNSIGNED NOT NULL,
    product_id BIGINT UNSIGNED NULL,
    name VARCHAR(120) NOT NULL,
    barcode VARCHAR(64) NOT NULL,
    quantity INT UNSIGNED NOT NULL,
    unit_price BIGINT UNSIGNED NOT NULL,
    tax_rate DOUBLE NOT NULL,
    line_total BIGINT UNSIGNED NOT NULL,
    INDEX idx_sale_items_sale(sale_id),
    CONSTRAINT fk_app_sale_items_sale FOREIGN KEY(sale_id) REFERENCES sales(id),
    CONSTRAINT fk_app_sale_items_product FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE SET NULL
  ) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS stock_movements (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    product_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    quantity_change INT NOT NULL,
    reason VARCHAR(255) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_app_stock_product FOREIGN KEY(product_id) REFERENCES products(id),
    CONSTRAINT fk_app_stock_user FOREIGN KEY(user_id) REFERENCES users(id)
  ) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS audit_log (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT UNSIGNED NULL,
    action VARCHAR(100) NOT NULL,
    details TEXT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_app_audit_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE SET NULL
  ) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS revoked_tokens (
    token_hash CHAR(64) PRIMARY KEY,
    expires_at DATETIME NOT NULL
  ) ENGINE=InnoDB`,
];

async function initializeDatabase() {
  const config = {
    host: process.env.MYSQL_HOST || "127.0.0.1",
    port: Number(process.env.MYSQL_PORT) || 3306,
    user: process.env.MYSQL_USER || "root",
    password: process.env.MYSQL_PASSWORD || "",
    charset: "utf8mb4",
    supportBigNumbers: true,
    bigNumberStrings: false,
  };
  pool = mysql.createPool({
    ...config,
    database: databaseName,
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: false,
    waitForConnections: true,
    connectionLimit: 10,
  });
  for (const statement of schema) await pool.query(qualifyAppTables(statement));
  for (const [key, value] of Object.entries({
    business_name: "My Business",
    currency: "UGX",
    default_tax_rate: "0",
    receipt_footer: "Thank you for shopping with us!",
    auto_logout_minutes: "30",
    auth_epoch: "0",
  })) {
    await db.prepare("INSERT IGNORE INTO settings(setting_key,value) VALUES(?,?)").run(key, value);
  }
  await migrateExistingSqlite();
}

async function migrateExistingSqlite() {
  const dbPath = process.env.DB_PATH || path.join(__dirname, "data", "inventory.sqlite");
  if (!fs.existsSync(dbPath) || await db.prepare("SELECT id FROM users LIMIT 1").get()) return;
  const legacy = new DatabaseSync(dbPath);
  try {
    const owner = legacy.prepare("SELECT id FROM users WHERE role='owner' AND active=1 LIMIT 1").get();
    if (!owner) return;
    await transaction(async () => {
      for (const table of ["users", "settings", "products", "sales", "sale_items", "stock_movements", "audit_log", "revoked_tokens"]) {
        const rows = legacy.prepare(`SELECT * FROM ${table}`).all();
        for (const row of rows) {
          if (table === "settings" && row.key === "auth_epoch") continue;
          if (table === "stock_movements") {
            row.quantity_change = row.change;
            delete row.change;
          }
          const columns = Object.keys(row).map((column) => table === "settings" && column === "key" ? "setting_key" : column);
          const suffix = table === "settings" ? " ON DUPLICATE KEY UPDATE value=VALUES(value)" : "";
          await db.prepare(`INSERT INTO ${table}(${columns.join(",")}) VALUES(${columns.map(() => "?").join(",")})${suffix}`)
            .run(...Object.values(row));
        }
      }
    })();
    console.log("Migrated the existing SQLite business data into MySQL.");
  } finally {
    legacy.close();
  }
}

app.disable("x-powered-by");
app.use(express.json({ limit: "50mb" }));
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("X-Frame-Options", "DENY");
  if (process.env.NODE_ENV === "production") res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  next();
});
app.use(express.static(path.join(__dirname, "public")));
app.use("/vendor", express.static(path.join(__dirname, "node_modules", "jsbarcode", "dist")));
app.use("/vendor/zxing", express.static(path.join(__dirname, "node_modules", "@zxing", "browser", "umd")));

const loginAttempts = new Map();
const userById = (id) => db.prepare("SELECT id,name,role,active FROM users WHERE id=?").get(id);
const getSettings = async () => Object.fromEntries((await db.prepare("SELECT setting_key,value FROM settings").all()).map(({ setting_key, value }) => [setting_key, value]));
const audit = (userId, action, details = "") => db.prepare("INSERT INTO audit_log(user_id,action,details) VALUES(?,?,?)").run(userId || null, action, details);
const failure = (res, status, message) => res.status(status).json({ error: message });
const pinSchema = z.string().regex(/^\d{4,6}$/, "PIN must contain 4 to 6 digits");
const productSchema = z.object({
  barcode: z.string().trim().min(1).max(64).regex(/^\d+$/, "Barcode must contain numbers only"),
  name: z.string().trim().min(1).max(120),
  price: z.number().int().nonnegative().safe(),
  tax_rate: z.number().min(0).max(100).default(0),
  stock: z.number().int().nonnegative().safe().default(0),
  category: z.string().trim().max(80).default(""),
});

function auth(req, res, next) {
  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  let claims;
  try {
    claims = jwt.verify(token, JWT_SECRET);
  } catch {
    return failure(res, 401, "Please sign in to continue.");
  }
  (async () => {
    const epoch = await db.prepare("SELECT value FROM settings WHERE setting_key='auth_epoch'").get();
    if (claims.iat < Number(epoch?.value || 0)) return failure(res, 401, "Session expired. Please sign in again.");
    if (await db.prepare("SELECT 1 FROM revoked_tokens WHERE token_hash=? AND expires_at>CURRENT_TIMESTAMP").get(crypto.createHash("sha256").update(token).digest("hex"))) {
      return failure(res, 401, "Session expired. Please sign in again.");
    }
    const user = await userById(claims.sub);
    if (!user || !user.active) return failure(res, 401, "Session expired. Please sign in again.");
    req.user = user;
    req.token = token;
    req.tokenExpires = claims.exp;
    next();
  })().catch(next);
}

const isDuplicateError = (error) => error.code === "ER_DUP_ENTRY" || String(error.message).includes("UNIQUE");

const allow = (...roles) => (req, res, next) => roles.includes(req.user.role)
  ? next()
  : failure(res, 403, "You do not have permission to perform this action.");
const ownerAdmin = allow("owner", "admin");
const ownerOnly = allow("owner");

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

app.get("/api/status", asyncRoute(async (_req, res) => res.json({ setupRequired: !await db.prepare("SELECT 1 FROM users LIMIT 1").get() })));

app.post("/api/auth/setup", asyncRoute(async (req, res) => {
  if (await db.prepare("SELECT 1 FROM users LIMIT 1").get()) return failure(res, 409, "Business setup has already been completed.");
  const schema = z.object({
    businessName: z.string().trim().min(1).max(100),
    ownerName: z.string().trim().min(1).max(80),
    pin: pinSchema,
    currency: z.string().trim().min(1).max(8).default("UGX"),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return failure(res, 400, parsed.error.issues[0].message);
  const { businessName, ownerName, pin, currency } = parsed.data;
  const pinHash = await bcrypt.hash(pin, 12);
  let result;
  try {
    result = await transaction(async () => {
      if (await db.prepare("SELECT 1 FROM users LIMIT 1").get()) throw new Error("Business setup has already been completed.");
      const created = await db.prepare("INSERT INTO users(name,pin_hash,role) VALUES(?,?,'owner')").run(ownerName, pinHash);
      await db.prepare("UPDATE settings SET value=? WHERE setting_key='business_name'").run(businessName);
      await db.prepare("UPDATE settings SET value=? WHERE setting_key='currency'").run(currency);
      await audit(created.lastInsertRowid, "business.setup", businessName);
      return created;
    })();
  } catch (error) {
    if (String(error.message).includes("already been completed") || isDuplicateError(error)) return failure(res, 409, "Business setup has already been completed.");
    throw error;
  }
  const user = await userById(result.lastInsertRowid);
  res.status(201).json({ token: jwt.sign({ sub: user.id }, JWT_SECRET, { expiresIn: "8h" }), user, settings: await getSettings() });
}));

app.post("/api/auth/login", asyncRoute(async (req, res) => {
  const ip = req.ip;
  const attempt = loginAttempts.get(ip) || { failures: 0, lockedUntil: 0 };
  if (Date.now() < attempt.lockedUntil) return failure(res, 429, "Too many failed attempts. Try again in 15 minutes.");
  const parsed = z.object({ name: z.string().trim().min(1), pin: pinSchema }).safeParse(req.body);
  if (!parsed.success) return failure(res, 400, parsed.error.issues[0].message);
  const user = await db.prepare("SELECT * FROM users WHERE name=? AND active=1").get(parsed.data.name);
  if (!user || !(await bcrypt.compare(parsed.data.pin, user.pin_hash))) {
    attempt.failures += 1;
    if (attempt.failures >= 5) { attempt.failures = 0; attempt.lockedUntil = Date.now() + 15 * 60 * 1000; }
    loginAttempts.set(ip, attempt);
    return failure(res, 401, "Name or PIN is incorrect.");
  }
  loginAttempts.delete(ip);
  await audit(user.id, "auth.login");
  res.json({ token: jwt.sign({ sub: user.id }, JWT_SECRET, { expiresIn: "8h" }), user: await userById(user.id), settings: await getSettings() });
}));

app.post("/api/auth/logout", auth, asyncRoute(async (req, res) => {
  const hash = crypto.createHash("sha256").update(req.token).digest("hex");
  const expiresAt = new Date(req.tokenExpires * 1000).toISOString().replace("T", " ").replace("Z", "");
  await db.prepare("INSERT INTO revoked_tokens(token_hash,expires_at) VALUES(?,?) ON DUPLICATE KEY UPDATE expires_at=VALUES(expires_at)").run(hash, expiresAt);
  await audit(req.user.id, "auth.logout");
  res.json({ ok: true });
}));

app.post("/api/auth/change-pin", auth, asyncRoute(async (req, res) => {
  const parsed = z.object({ currentPin: pinSchema, newPin: pinSchema }).safeParse(req.body);
  if (!parsed.success) return failure(res, 400, parsed.error.issues[0].message);
  const row = await db.prepare("SELECT pin_hash FROM users WHERE id=?").get(req.user.id);
  if (!(await bcrypt.compare(parsed.data.currentPin, row.pin_hash))) return failure(res, 400, "Current PIN is incorrect.");
  await db.prepare("UPDATE users SET pin_hash=? WHERE id=?").run(await bcrypt.hash(parsed.data.newPin, 12), req.user.id);
  await audit(req.user.id, "user.change_pin");
  res.json({ ok: true });
}));

app.get("/api/me", auth, asyncRoute(async (req, res) => res.json({ user: req.user, settings: await getSettings() })));

app.get("/api/settings", auth, ownerAdmin, asyncRoute(async (_req, res) => res.json(await getSettings())));
app.patch("/api/settings", auth, ownerOnly, asyncRoute(async (req, res) => {
  const parsed = z.object({
    business_name: z.string().trim().min(1).max(100),
    currency: z.string().trim().min(1).max(8),
    default_tax_rate: z.coerce.number().min(0).max(100),
    receipt_footer: z.string().max(240),
    auto_logout_minutes: z.coerce.number().int().min(5).max(240),
  }).safeParse(req.body);
  if (!parsed.success) return failure(res, 400, parsed.error.issues[0].message);
  const update = db.prepare("INSERT INTO settings(setting_key,value) VALUES(?,?) ON DUPLICATE KEY UPDATE value=VALUES(value)");
  for (const [key, value] of Object.entries(parsed.data)) await update.run(key, String(value));
  await audit(req.user.id, "settings.update");
  res.json(await getSettings());
}));

app.get("/api/products", auth, asyncRoute(async (req, res) => {
  const q = String(req.query.q || "").trim();
  const products = await db.prepare(`SELECT id,barcode,name,price,tax_rate,stock,category,created_at,updated_at
    FROM products WHERE active=1 AND (?='' OR name LIKE ? OR barcode LIKE ? OR category LIKE ?)
    ORDER BY name LIMIT 500`).all(q, `%${q}%`, `%${q}%`, `%${q}%`);
  res.json(products);
}));
app.get("/api/products/:id", auth, asyncRoute(async (req, res) => {
  const product = await db.prepare("SELECT id,barcode,name,price,tax_rate,stock,category,created_at,updated_at FROM products WHERE id=? AND active=1").get(req.params.id);
  if (!product) return failure(res, 404, "Product not found.");
  res.json(product);
}));
app.get("/api/products/barcode/:code", auth, asyncRoute(async (req, res) => {
  const product = await db.prepare("SELECT id,barcode,name,price,tax_rate,stock,category FROM products WHERE barcode=? AND active=1").get(req.params.code);
  if (!product) return failure(res, 404, `Unknown barcode: ${req.params.code}`);
  res.json(product);
}));
app.post("/api/products", auth, ownerAdmin, asyncRoute(async (req, res) => {
  const parsed = productSchema.safeParse(req.body);
  if (!parsed.success) return failure(res, 400, parsed.error.issues[0].message);
  try {
    const p = parsed.data;
    const result = await db.prepare("INSERT INTO products(barcode,name,price,tax_rate,stock,category) VALUES(?,?,?,?,?,?)")
      .run(p.barcode, p.name, p.price, p.tax_rate, p.stock, p.category);
    if (p.stock) await db.prepare("INSERT INTO stock_movements(product_id,user_id,quantity_change,reason) VALUES(?,?,?,'initial stock')").run(result.lastInsertRowid, req.user.id, p.stock);
    await audit(req.user.id, "product.create", p.name);
    res.status(201).json(await db.prepare("SELECT * FROM products WHERE id=?").get(result.lastInsertRowid));
  } catch (error) {
    if (isDuplicateError(error)) return failure(res, 409, "That barcode is already in use.");
    throw error;
  }
}));
app.patch("/api/products/:id", auth, ownerAdmin, asyncRoute(async (req, res) => {
  const parsed = productSchema.safeParse(req.body);
  if (!parsed.success) return failure(res, 400, parsed.error.issues[0].message);
  const before = await db.prepare("SELECT * FROM products WHERE id=? AND active=1").get(req.params.id);
  if (!before) return failure(res, 404, "Product not found.");
  const p = parsed.data;
  try {
    await db.prepare("UPDATE products SET barcode=?,name=?,price=?,tax_rate=?,stock=?,category=?,updated_at=CURRENT_TIMESTAMP WHERE id=?")
      .run(p.barcode, p.name, p.price, p.tax_rate, p.stock, p.category, before.id);
    if (p.stock !== before.stock) await db.prepare("INSERT INTO stock_movements(product_id,user_id,quantity_change,reason) VALUES(?,?,?,'manual adjustment')").run(before.id, req.user.id, p.stock - before.stock);
    await audit(req.user.id, "product.update", `${before.name}: ${before.price} -> ${p.price}`);
    res.json(await db.prepare("SELECT * FROM products WHERE id=?").get(before.id));
  } catch (error) {
    if (isDuplicateError(error)) return failure(res, 409, "That barcode is already in use.");
    throw error;
  }
}));
app.delete("/api/products/:id", auth, ownerOnly, asyncRoute(async (req, res) => {
  const product = await db.prepare("SELECT name FROM products WHERE id=? AND active=1").get(req.params.id);
  if (!product) return failure(res, 404, "Product not found.");
  await db.prepare("UPDATE products SET active=0 WHERE id=?").run(req.params.id);
  await audit(req.user.id, "product.delete", product.name);
  res.json({ ok: true });
}));
app.post("/api/products/import", auth, ownerAdmin, asyncRoute(async (req, res) => {
  const parsed = z.array(z.object({
    barcode: z.string().trim().regex(/^\d+$/),
    name: z.string().trim().min(1).max(120),
    price: z.number().int().nonnegative().safe(),
    tax_rate: z.number().min(0).max(100).default(0),
    stock: z.number().int().nonnegative().safe().default(0),
    category: z.string().trim().max(80).default(""),
  })).max(1000).safeParse(req.body.products);
  if (!parsed.success) return failure(res, 400, "Import data has invalid rows. Check barcode, name, price, tax, and stock.");
  let imported = 0;
  let skipped = 0;
  const insert = db.prepare("INSERT OR IGNORE INTO products(barcode,name,price,tax_rate,stock,category) VALUES(?,?,?,?,?,?)");
  const add = transaction(async (products) => {
    for (const p of products) {
      const result = await insert.run(p.barcode, p.name, p.price, p.tax_rate, p.stock, p.category);
      if (result.changes) imported += 1; else skipped += 1;
    }
  });
  await add(parsed.data);
  await audit(req.user.id, "product.import", `${imported} imported, ${skipped} skipped`);
  res.json({ imported, skipped });
}));

app.post("/api/sales", auth, asyncRoute(async (req, res) => {
  const parsed = z.object({
    items: z.array(z.object({ product_id: z.number().int().positive(), quantity: z.number().int().positive().max(999) })).min(1).max(200),
    discount: z.number().int().nonnegative().default(0),
    payment_method: z.enum(["cash", "mobile money", "card"]),
    amount_paid: z.number().int().nonnegative().safe(),
  }).safeParse(req.body);
  if (!parsed.success) return failure(res, 400, parsed.error.issues[0].message);
  if (parsed.data.discount && req.user.role === "staff") return failure(res, 403, "Only an owner or admin can apply a discount.");
  try {
    const sale = await transaction(async () => {
      const selected = [];
      for (const line of parsed.data.items) {
        const product = await db.prepare("SELECT * FROM products WHERE id=? AND active=1 FOR UPDATE").get(line.product_id);
        if (!product) throw new Error("One or more products are no longer available.");
        if (product.stock < line.quantity) throw new Error(`Not enough stock for ${product.name}.`);
        selected.push({ product, quantity: line.quantity });
      }
      const subtotal = selected.reduce((sum, { product, quantity }) => sum + product.price * quantity, 0);
      const tax = selected.reduce((sum, { product, quantity }) => sum + Math.round(product.price * quantity * product.tax_rate / 100), 0);
      const total = Math.max(0, subtotal + tax - parsed.data.discount);
      if (parsed.data.amount_paid < total) throw new Error("Amount paid is less than the sale total.");
      const receiptNo = `R-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
      const result = await db.prepare(`INSERT INTO sales(receipt_no,cashier_id,subtotal,tax,discount,total,payment_method,amount_paid)
        VALUES(?,?,?,?,?,?,?,?)`).run(receiptNo, req.user.id, subtotal, tax, parsed.data.discount, total, parsed.data.payment_method, parsed.data.amount_paid);
      for (const { product, quantity } of selected) {
        await db.prepare(`INSERT INTO sale_items(sale_id,product_id,name,barcode,quantity,unit_price,tax_rate,line_total)
          VALUES(?,?,?,?,?,?,?,?)`).run(result.lastInsertRowid, product.id, product.name, product.barcode, quantity, product.price, product.tax_rate, product.price * quantity);
        await db.prepare("UPDATE products SET stock=stock-?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(quantity, product.id);
        await db.prepare("INSERT INTO stock_movements(product_id,user_id,quantity_change,reason) VALUES(?,?,?,?)").run(product.id, req.user.id, -quantity, `sale ${receiptNo}`);
      }
      await audit(req.user.id, "sale.create", `${receiptNo}: ${total}`);
      return result.lastInsertRowid;
    })();
    res.status(201).json(await getSale(sale));
  } catch (error) {
    if (error.message.includes("stock") || error.message.includes("less than") || error.message.includes("no longer")) return failure(res, 400, error.message);
    throw error;
  }
}));

async function getSale(id) {
  const sale = await db.prepare(`SELECT s.*,u.name cashier_name FROM sales s JOIN users u ON u.id=s.cashier_id WHERE s.id=? AND s.active=1`).get(id);
  if (sale) sale.items = await db.prepare("SELECT name,barcode,quantity,unit_price,tax_rate,line_total FROM sale_items WHERE sale_id=?").all(id);
  return sale;
}
app.get("/api/sales", auth, asyncRoute(async (req, res) => {
  const ownOnly = req.user.role === "staff";
  const rows = await db.prepare(`SELECT s.id,s.receipt_no,s.subtotal,s.tax,s.discount,s.total,s.payment_method,s.created_at,u.name cashier_name
    FROM sales s JOIN users u ON u.id=s.cashier_id
    WHERE s.active=1 AND (?=0 OR s.cashier_id=?) AND (?='' OR s.receipt_no LIKE ?)
    ORDER BY s.id DESC LIMIT 300`).all(ownOnly ? 1 : 0, req.user.id, String(req.query.q || ""), `%${String(req.query.q || "")}%`);
  res.json(rows);
}));
app.get("/api/sales/:id", auth, asyncRoute(async (req, res) => {
  const sale = await getSale(req.params.id);
  if (!sale) return failure(res, 404, "Sale not found.");
  if (req.user.role === "staff" && sale.cashier_id !== req.user.id) return failure(res, 403, "You can only view your own sales.");
  res.json(sale);
}));
app.delete("/api/sales/:id", auth, ownerOnly, asyncRoute(async (req, res) => {
  const sale = await getSale(req.params.id);
  if (!sale) return failure(res, 404, "Sale not found.");
  const restore = transaction(async () => {
    for (const item of sale.items) {
      const product = await db.prepare("SELECT id FROM products WHERE barcode=? AND active=1").get(item.barcode);
      if (product) {
        await db.prepare("UPDATE products SET stock=stock+? WHERE id=?").run(item.quantity, product.id);
        await db.prepare("INSERT INTO stock_movements(product_id,user_id,quantity_change,reason) VALUES(?,?,?,'sale void')").run(product.id, req.user.id, item.quantity);
      }
    }
    await db.prepare("UPDATE sales SET active=0 WHERE id=?").run(sale.id);
    await audit(req.user.id, "sale.delete", sale.receipt_no);
  });
  await restore();
  res.json({ ok: true });
}));
app.post("/api/sales/:id/share", auth, ownerAdmin, asyncRoute(async (req, res) => {
  const sale = await getSale(req.params.id);
  if (!sale) return failure(res, 404, "Sale not found.");
  const token = crypto.randomBytes(32).toString("hex");
  const expires = new Date(Date.now() + 30 * 86400000).toISOString();
  await db.prepare("UPDATE sales SET share_token=?,share_expires=? WHERE id=?").run(token, expires.replace("T", " ").replace("Z", "").slice(0, 19), sale.id);
  await audit(req.user.id, "receipt.share", sale.receipt_no);
  res.json({ url: `${req.protocol}://${req.get("host")}/r/${token}` });
}));
app.get("/api/receipts/:token", asyncRoute(async (req, res) => {
  const row = await db.prepare("SELECT id,share_expires FROM sales WHERE share_token=? AND active=1").get(req.params.token);
  if (!row || new Date(row.share_expires) < new Date()) return failure(res, 404, "This receipt link is invalid or has expired.");
  res.json({ sale: await getSale(row.id), settings: await getSettings() });
}));

app.get("/api/users", auth, ownerAdmin, asyncRoute(async (_req, res) => {
  res.json(await db.prepare("SELECT id,name,role,active,created_at FROM users ORDER BY id").all());
}));
app.post("/api/users", auth, ownerAdmin, asyncRoute(async (req, res) => {
  const parsed = z.object({ name: z.string().trim().min(1).max(80), pin: pinSchema, role: z.enum(["admin", "staff"]) }).safeParse(req.body);
  if (!parsed.success) return failure(res, 400, parsed.error.issues[0].message);
  if (req.user.role !== "owner" && parsed.data.role !== "staff") return failure(res, 403, "Admins can create staff accounts only.");
  try {
    const result = await db.prepare("INSERT INTO users(name,pin_hash,role) VALUES(?,?,?)").run(parsed.data.name, await bcrypt.hash(parsed.data.pin, 12), parsed.data.role);
    await audit(req.user.id, "user.create", `${parsed.data.name} (${parsed.data.role})`);
    res.status(201).json(await userById(result.lastInsertRowid));
  } catch (error) {
    if (isDuplicateError(error)) return failure(res, 409, "A user with that name already exists.");
    throw error;
  }
}));
app.patch("/api/users/:id", auth, ownerAdmin, asyncRoute(async (req, res) => {
  const parsed = z.object({ active: z.boolean() }).safeParse(req.body);
  if (!parsed.success) return failure(res, 400, "Active must be true or false.");
  if (Number(req.params.id) === req.user.id && !parsed.data.active) return failure(res, 400, "You cannot deactivate your own account.");
  const result = await db.prepare("UPDATE users SET active=? WHERE id=? AND role!='owner'").run(parsed.data.active ? 1 : 0, req.params.id);
  if (!result.changes) return failure(res, 404, "User not found or owner accounts cannot be deactivated.");
  await audit(req.user.id, "user.status", `${req.params.id}: ${parsed.data.active ? "active" : "inactive"}`);
  res.json({ ok: true });
}));
app.post("/api/users/:id/reset-pin", auth, ownerAdmin, asyncRoute(async (req, res) => {
  const parsed = z.object({ pin: pinSchema }).safeParse(req.body);
  if (!parsed.success) return failure(res, 400, parsed.error.issues[0].message);
  const result = await db.prepare("UPDATE users SET pin_hash=? WHERE id=? AND role!='owner'").run(await bcrypt.hash(parsed.data.pin, 12), req.params.id);
  if (!result.changes) return failure(res, 404, "User not found.");
  await audit(req.user.id, "user.reset_pin", `User ${req.params.id}`);
  res.json({ ok: true });
}));
app.delete("/api/users/:id", auth, ownerOnly, asyncRoute(async (req, res) => {
  if (Number(req.params.id) === req.user.id) return failure(res, 400, "You cannot delete your own account.");
  const result = await db.prepare("UPDATE users SET active=0 WHERE id=? AND role!='owner'").run(req.params.id);
  if (!result.changes) return failure(res, 404, "User not found or owner accounts cannot be deleted.");
  await audit(req.user.id, "user.delete", `User ${req.params.id}`);
  res.json({ ok: true });
}));

app.get("/api/reports/summary", auth, ownerAdmin, asyncRoute(async (_req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const week = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
  const todayStats = await db.prepare("SELECT COUNT(*) count,COALESCE(SUM(total),0) revenue,COALESCE(AVG(total),0) average FROM sales WHERE active=1 AND DATE(created_at)=?").get(today);
  const weekStats = await db.prepare("SELECT COUNT(*) count,COALESCE(SUM(total),0) revenue FROM sales WHERE active=1 AND DATE(created_at)>=?").get(week);
  const top = await db.prepare(`SELECT si.name,SUM(si.quantity) units,SUM(si.line_total) revenue FROM sale_items si
    JOIN sales s ON s.id=si.sale_id WHERE s.active=1 AND DATE(s.created_at)>=DATE_FORMAT(CURRENT_DATE, '%Y-%m-01')
    GROUP BY si.name ORDER BY units DESC LIMIT 5`).all();
  const lowStock = await db.prepare("SELECT id,name,barcode,stock FROM products WHERE active=1 AND stock<=5 ORDER BY stock,name LIMIT 10").all();
  const recent = await db.prepare("SELECT a.action,a.details,a.created_at,u.name user_name FROM audit_log a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 8").all();
  res.json({ today: todayStats, week: weekStats, top, lowStock, recent });
}));
app.get("/api/reports/export", auth, ownerAdmin, asyncRoute(async (req, res) => {
  const type = String(req.query.type || "sales");
  const from = String(req.query.from || "2000-01-01");
  const to = String(req.query.to || "2999-12-31");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return failure(res, 400, "Dates must use YYYY-MM-DD.");
  const queries = {
    sales: () => db.prepare("SELECT s.receipt_no,s.created_at,u.name cashier,s.payment_method,s.subtotal,s.tax,s.discount,s.total FROM sales s JOIN users u ON u.id=s.cashier_id WHERE s.active=1 AND date(s.created_at) BETWEEN ? AND ? ORDER BY s.id DESC").all(from, to),
    products: () => db.prepare("SELECT si.name,SUM(si.quantity) units,SUM(si.line_total) revenue FROM sale_items si JOIN sales s ON s.id=si.sale_id WHERE s.active=1 AND date(s.created_at) BETWEEN ? AND ? GROUP BY si.name ORDER BY revenue DESC").all(from, to),
    staff: () => db.prepare("SELECT u.name,COUNT(s.id) sales,COALESCE(SUM(s.total),0) revenue FROM users u LEFT JOIN sales s ON s.cashier_id=u.id AND s.active=1 AND date(s.created_at) BETWEEN ? AND ? GROUP BY u.id ORDER BY revenue DESC").all(from, to),
    tax: () => db.prepare("SELECT si.tax_rate,SUM(ROUND(si.unit_price*si.quantity*si.tax_rate/100)) tax_collected FROM sale_items si JOIN sales s ON s.id=si.sale_id WHERE s.active=1 AND date(s.created_at) BETWEEN ? AND ? GROUP BY si.tax_rate ORDER BY si.tax_rate").all(from, to),
    audit: () => db.prepare("SELECT a.action,a.details,a.created_at,u.name user_name FROM audit_log a LEFT JOIN users u ON u.id=a.user_id WHERE date(a.created_at) BETWEEN ? AND ? ORDER BY a.id DESC").all(from, to),
    stock: () => db.prepare("SELECT barcode,name,category,stock,price FROM products WHERE active=1 ORDER BY name").all(),
  };
  if (!queries[type]) return failure(res, 404, "Report not found.");
  const rows = await queries[type]();
  const columns = rows.length ? Object.keys(rows[0]) : [];
  const quote = (value) => `"${String(value ?? "").replaceAll('"', '""')}"`;
  const csv = [columns.map(quote).join(","), ...rows.map((row) => columns.map((column) => quote(row[column])).join(","))].join("\r\n");
  await audit(req.user.id, "report.export", type);
  res.type("text/csv").attachment(`${type}-report.csv`).send(csv);
}));
app.get("/api/reports/:type", auth, ownerAdmin, asyncRoute(async (req, res) => {
  const { type } = req.params;
  const from = String(req.query.from || "2000-01-01");
  const to = String(req.query.to || "2999-12-31");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return failure(res, 400, "Dates must use YYYY-MM-DD.");
  const dateFilter = "date(s.created_at) BETWEEN ? AND ?";
  const reports = {
    sales: () => db.prepare(`SELECT s.receipt_no,s.created_at,u.name cashier,s.payment_method,s.subtotal,s.tax,s.discount,s.total FROM sales s JOIN users u ON u.id=s.cashier_id WHERE s.active=1 AND ${dateFilter} ORDER BY s.id DESC`).all(from, to),
    products: () => db.prepare(`SELECT si.name,SUM(si.quantity) units,SUM(si.line_total) revenue FROM sale_items si JOIN sales s ON s.id=si.sale_id WHERE s.active=1 AND ${dateFilter} GROUP BY si.name ORDER BY revenue DESC`).all(from, to),
    staff: () => db.prepare(`SELECT u.name,COUNT(s.id) sales,COALESCE(SUM(s.total),0) revenue FROM users u LEFT JOIN sales s ON s.cashier_id=u.id AND s.active=1 AND ${dateFilter} GROUP BY u.id ORDER BY revenue DESC`).all(from, to),
    tax: () => db.prepare(`SELECT si.tax_rate,SUM(ROUND(si.unit_price*si.quantity*si.tax_rate/100)) tax_collected FROM sale_items si JOIN sales s ON s.id=si.sale_id WHERE s.active=1 AND ${dateFilter} GROUP BY si.tax_rate ORDER BY si.tax_rate`).all(from, to),
    audit: () => db.prepare("SELECT a.action,a.details,a.created_at,u.name user_name FROM audit_log a LEFT JOIN users u ON u.id=a.user_id WHERE date(a.created_at) BETWEEN ? AND ? ORDER BY a.id DESC LIMIT 1000").all(from, to),
    stock: () => db.prepare("SELECT barcode,name,category,stock,price FROM products WHERE active=1 ORDER BY name").all(),
  };
  if (!reports[type]) return failure(res, 404, "Report not found.");
  res.json(await reports[type]());
}));
app.get("/api/backup", auth, ownerOnly, asyncRoute(async (req, res) => {
  const backup = {};
  for (const table of ["users", "settings", "products", "sales", "sale_items", "stock_movements", "audit_log"]) {
    backup[table] = table === "settings"
      ? await db.prepare("SELECT setting_key AS `key`,value FROM settings").all()
      : table === "stock_movements"
        ? await db.prepare("SELECT id,product_id,user_id,quantity_change AS `change`,reason,created_at FROM stock_movements").all()
        : await db.prepare(`SELECT * FROM ${table}`).all();
  }
  await audit(req.user.id, "backup.download");
  res.setHeader("Content-Disposition", `attachment; filename="inventory-backup-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json({ version: 1, createdAt: new Date().toISOString(), data: backup });
}));
app.post("/api/restore", auth, ownerOnly, asyncRoute(async (req, res) => {
  const backup = z.object({
    version: z.literal(1),
    data: z.object({
      users: z.array(z.object({ id: z.number().int().positive(), name: z.string().min(1), pin_hash: z.string().min(20), role: z.enum(["owner", "admin", "staff"]), active: z.number().int().min(0).max(1) })),
      settings: z.array(z.object({ key: z.string().min(1), value: z.string() })),
      products: z.array(z.object({ id: z.number().int().positive(), barcode: z.string().regex(/^\d+$/), name: z.string().min(1), price: z.number().int().nonnegative(), tax_rate: z.number().min(0).max(100), stock: z.number().int().nonnegative(), category: z.string(), active: z.number().int().min(0).max(1) })),
      sales: z.array(z.object({ id: z.number().int().positive(), receipt_no: z.string().min(1), cashier_id: z.number().int().positive(), subtotal: z.number().int().nonnegative(), tax: z.number().int().nonnegative(), discount: z.number().int().nonnegative(), total: z.number().int().nonnegative(), payment_method: z.enum(["cash", "mobile money", "card"]), amount_paid: z.number().int().nonnegative(), created_at: z.string(), share_token: z.string().nullable(), share_expires: z.string().nullable(), active: z.number().int().min(0).max(1) })),
      sale_items: z.array(z.object({ id: z.number().int().positive(), sale_id: z.number().int().positive(), product_id: z.number().int().positive().nullable(), name: z.string(), barcode: z.string(), quantity: z.number().int().positive(), unit_price: z.number().int().nonnegative(), tax_rate: z.number().min(0).max(100), line_total: z.number().int().nonnegative() })),
      stock_movements: z.array(z.object({ id: z.number().int().positive(), product_id: z.number().int().positive(), user_id: z.number().int().positive(), change: z.number().int(), reason: z.string(), created_at: z.string() })),
      audit_log: z.array(z.object({ id: z.number().int().positive(), user_id: z.number().int().positive().nullable(), action: z.string(), details: z.string(), created_at: z.string() })),
    }),
  }).safeParse(req.body);
  if (!backup.success) return failure(res, 400, "Backup file is invalid or incomplete.");
  const data = backup.data.data;
  if (!data.users.some((user) => user.role === "owner" && user.active === 1)) return failure(res, 400, "Backup must contain an active owner account.");
  try {
    await transaction(async () => {
      for (const table of ["sale_items", "stock_movements", "sales", "products", "audit_log", "revoked_tokens", "users", "settings"]) {
        await db.prepare(`DELETE FROM ${table}`).run();
      }
      const insert = async (table, columns, rows) => {
        const statement = db.prepare(`INSERT INTO ${table}(${columns.join(",")}) VALUES(${columns.map(() => "?").join(",")})`);
        for (const row of rows) await statement.run(...columns.map((column) => row[column]));
      };
      await insert("users", ["id", "name", "pin_hash", "role", "active"], data.users);
      await insert("settings", ["setting_key", "value"], data.settings
        .filter(({ key }) => key !== "auth_epoch")
        .map(({ key, value }) => ({ setting_key: key, value })));
      await insert("products", ["id", "barcode", "name", "price", "tax_rate", "stock", "category", "active"], data.products);
      await insert("sales", ["id", "receipt_no", "cashier_id", "subtotal", "tax", "discount", "total", "payment_method", "amount_paid", "created_at", "share_token", "share_expires", "active"], data.sales);
      await insert("sale_items", ["id", "sale_id", "product_id", "name", "barcode", "quantity", "unit_price", "tax_rate", "line_total"], data.sale_items);
      await insert("stock_movements", ["id", "product_id", "user_id", "quantity_change", "reason", "created_at"], data.stock_movements.map(({ change, ...row }) => ({ ...row, quantity_change: change })));
      await insert("audit_log", ["id", "user_id", "action", "details", "created_at"], data.audit_log);
      await db.prepare("INSERT INTO settings(setting_key,value) VALUES('auth_epoch',?)").run(String(Math.floor(Date.now() / 1000) + 1));
      await audit(null, "backup.restore", `Restored by ${req.user.name}`);
    });
    res.json({ ok: true });
  } catch (error) {
    return failure(res, 400, `Backup could not be restored: ${error.message}`);
  }
}));
app.get("/r/:token", (_req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(500).json({ error: process.env.NODE_ENV === "production" ? "An unexpected server error occurred." : error.message });
});

if (require.main === module) {
  initializeDatabase().then(() => {
    app.listen(PORT, "0.0.0.0", () => {
      console.log(`Barcode Inventory & Sales is running on http://localhost:${PORT}`);
      console.log(`Connected to MySQL database "${databaseName}".`);
      if (!process.env.JWT_SECRET) console.warn("JWT_SECRET is temporary. Set a persistent secret before deploying.");
    });
  }).catch((error) => {
    console.error("Could not connect to MySQL or initialize the database.", error);
    process.exitCode = 1;
  });
}

module.exports = { app, db, initializeDatabase };
