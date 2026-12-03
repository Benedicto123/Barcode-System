# Counterpoint — Barcode Inventory & Sales

A browser-based inventory, point-of-sale, team, reporting, and receipt system built with Node.js, Express, SQLite, and a responsive browser UI.

## Run locally

Requirements: Node.js 22 or newer, npm, and MySQL/MariaDB (XAMPP users can start MySQL from the XAMPP Control Panel).

```powershell
npm install
Copy-Item .env.example .env
# Edit .env and set the MySQL database name, user, and password.
npm start
```

Open [http://localhost:3000](http://localhost:3000). On first launch, create the business and owner account. If the sign-in page is shown first, choose **Create the owner account**; signup is enabled only until the first owner is registered. Additional accounts are created by the owner from Team management.

The app connects directly to the existing MySQL database specified by `MYSQL_DATABASE` (default: `barcode_system`). It creates its own `app_` tables, such as `app_users`, `app_products`, and `app_sales`, so it does not overwrite or conflict with your existing tables in phpMyAdmin. Select `barcode_system` in phpMyAdmin to see the app tables. Newly created products, sales, and settings are saved to MySQL and can be retrieved immediately. The database user must have permission to create tables and read/write data in the selected database.

If you previously ran the SQLite version, the app automatically copies its business data into the new MySQL app tables when they are empty. The SQLite file is left untouched.

To let devices on the shop Wi-Fi connect to the local PC, run the server on that PC and open `http://<shop-PC-LAN-IP>:3000` from each device. Allow inbound TCP port 3000 in Windows Firewall for the shop's private network. The server binds to all network interfaces. Local-network traffic is not encrypted; use HTTPS in hosted deployments.

For development, run `npm run dev`. Set `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_DATABASE`, `MYSQL_USER`, `MYSQL_PASSWORD`, and a persistent high-entropy `JWT_SECRET` in `.env` for your environment. Do not expose a production instance over plain HTTP.

## Implemented workflows

- Owner business setup, PIN login, signed eight-hour JWT sessions, login throttling, and inactivity logout.
- Role-aware owner, admin, and staff access enforced by API middleware.
- Product create, edit, soft-delete, search, stock tracking, CSV import/template, and Code 128 barcode label printing.
- Counter checkout with USB keyboard-wedge scanner, optional webcam scanning, stock checks, tax, authorized discounts, payment methods, and change calculation.
- Sales history, voiding by owner, receipt printing, expiring read-only receipt links, and CSV export.
- Dashboard, sales/product/team/tax/stock/activity reports, and audit history.
- Team management, PIN reset, activation, profile and PIN changes, business settings, and JSON backup/restore.

## Money and data safety

Prices and totals are stored as integer minor currency units (for example, `UGX 2,500` is stored as `250000`). The UI accepts and displays major currency units. SQLite transactions keep each sale and stock update together. PINs are bcrypt-hashed, and sensitive actions are recorded in the audit log.

Backups contain account hashes and business records. Keep downloaded backups private. Restore replaces the current database contents and signs the browser out; the restored owner's account must be used to sign back in.

The webcam scanner requires camera permission and a secure browser context (HTTPS or localhost). A USB barcode scanner that types into the focused field is always available as a fallback.
