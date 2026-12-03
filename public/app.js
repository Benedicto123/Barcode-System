(() => {
  const app = document.getElementById("app");
  const toastNode = document.getElementById("toast");
  const state = {
    token: sessionStorage.getItem("counterpoint_token") || "",
    user: null,
    settings: {},
    page: "dashboard",
    cart: [],
    lastSale: null,
    lastReceiptPublic: false,
    reportType: "sales",
    reportRows: [],
    products: [],
  };
  const icons = {
    dashboard: "◫", sale: "▣", products: "▦", history: "↗",
    reports: "▤", users: "♙", settings: "⚙", audit: "◷", profile: "◉",
  };
  let toastTimer;
  let scannerControls;

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[char]);
  }
  function currency(value) {
    const amount = (Number(value) || 0) / 100;
    const code = state.settings.currency || "UGX";
    try { return `${code} ${new Intl.NumberFormat(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(amount)}`; }
    catch { return `${code} ${amount.toFixed(2)}`; }
  }
  function dateTime(value) {
    if (!value) return "—";
    const date = new Date(value.includes("T") ? value : `${value.replace(" ", "T")}Z`);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
  }
  function toast(message, error = false) {
    toastNode.textContent = message;
    toastNode.className = `toast show${error ? " error" : ""}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastNode.className = "toast"; }, 3200);
  }
  async function api(url, options = {}) {
    const headers = { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}), ...options.headers };
    const response = await fetch(url, { ...options, headers });
    const type = response.headers.get("content-type") || "";
    if (!response.ok) {
      const body = type.includes("application/json") ? await response.json() : {};
      if (response.status === 401 && state.token) logout(false);
      throw new Error(body.error || `Request failed (${response.status}).`);
    }
    return type.includes("application/json") ? response.json() : response;
  }
  function moneyInput(value = 0) { return ((Number(value) || 0) / 100).toFixed(2); }
  function toMinor(value) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > Number.MAX_SAFE_INTEGER / 100) throw new Error("Enter a valid non-negative price.");
    return Math.round(parsed * 100);
  }
  const canManage = () => ["owner", "admin"].includes(state.user?.role);
  const isOwner = () => state.user?.role === "owner";

  async function boot() {
    const token = state.token;
    const shared = window.location.pathname.match(/^\/r\/([a-f0-9]+)$/i);
    if (shared) return showSharedReceipt(shared[1]);
    if (token) {
      try {
        const result = await api("/api/me");
        state.user = result.user;
        state.settings = result.settings;
        renderShell();
        return;
      } catch { state.token = ""; sessionStorage.removeItem("counterpoint_token"); }
    }
    const status = await api("/api/status");
    renderAuth(status.setupRequired);
  }
  function renderAuth(setup) {
    app.innerHTML = `<main class="auth-screen">
      <section class="auth-art">
        <div class="brand"><span class="brand-mark">C</span><div><div class="brand-name">Counterpoint</div><div class="brand-sub">Inventory & sales</div></div></div>
        <div class="auth-hero"><div class="auth-kicker">Your shop, in sync</div><h1>Make every sale count.</h1><p>Keep stock, checkout, and business insights all in one calm, simple workspace.</p></div>
        <div class="auth-note">A smarter counter starts here.</div>
      </section>
      <section class="auth-panel"><div class="auth-box">
        <div class="eyebrow">${setup ? "Welcome to Counterpoint" : "Good to see you again"}</div>
        <h2>${setup ? "Set up your business" : "Sign in to your account"}</h2>
        <p>${setup ? "Create your owner account to get your workspace ready." : "Use your name and PIN to continue."}</p>
        <form id="auth-form" class="auth-form">
          ${setup ? `<div class="field"><label for="business-name">Business name</label><input id="business-name" name="businessName" placeholder="e.g. Green Market" required maxlength="100"></div>
            <div class="field"><label for="owner-name">Your name</label><input id="owner-name" name="ownerName" placeholder="e.g. Alex Morgan" required maxlength="80"></div>
            <div class="field"><label for="currency">Currency</label><select name="currency"><option value="UGX">UGX — Ugandan shilling</option><option value="KES">KES — Kenyan shilling</option><option value="USD">USD — US dollar</option><option value="EUR">EUR — Euro</option><option value="GBP">GBP — Pound sterling</option></select></div>
            <div class="field"><label for="pin">Owner PIN (4–6 digits)</label><input id="pin" name="pin" type="password" inputmode="numeric" pattern="[0-9]{4,6}" minlength="4" maxlength="6" required autocomplete="new-password"></div>
            <div class="field"><label for="pin-confirm">Confirm PIN</label><input id="pin-confirm" name="pinConfirm" type="password" inputmode="numeric" pattern="[0-9]{4,6}" minlength="4" maxlength="6" required autocomplete="new-password"></div>`
            : `<div class="field"><label for="login-name">Your name</label><input id="login-name" name="name" autocomplete="username" required autofocus></div>
            <div class="field"><label for="login-pin">PIN</label><input id="login-pin" name="pin" type="password" inputmode="numeric" pattern="[0-9]{4,6}" minlength="4" maxlength="6" autocomplete="current-password" required></div>`}
          <button class="button primary" type="submit">${setup ? "Create business workspace" : "Sign in"} <span aria-hidden="true">→</span></button>
        </form>
        <div class="quick-tip">${setup ? "Your PIN is securely hashed and never stored as plain text." : "Your session is encrypted and will end automatically after inactivity."}</div>
        ${setup ? "" : '<p class="signup-prompt">First time here? <button class="text-button" type="button" id="create-owner-account">Create the owner account</button></p>'}
      </div></section>
    </main>`;
    document.getElementById("auth-form").addEventListener("submit", (event) => authSubmit(event, setup));
    document.getElementById("create-owner-account")?.addEventListener("click", beginOwnerSetup);
  }
  async function beginOwnerSetup() {
    try {
      const status = await api("/api/status");
      if (!status.setupRequired) {
        return toast("This business already has an owner account. Ask its owner to add your account.", true);
      }
      renderAuth(true);
    } catch (error) {
      toast(error.message, true);
    }
  }
  async function authSubmit(event, setup) {
    event.preventDefault();
    const form = Object.fromEntries(new FormData(event.currentTarget).entries());
    const button = event.currentTarget.querySelector("button");
    button.disabled = true;
    try {
      if (setup && form.pin !== form.pinConfirm) throw new Error("PINs do not match.");
      const data = await api(setup ? "/api/auth/setup" : "/api/auth/login", {
        method: "POST",
        body: JSON.stringify(setup
          ? { businessName: form.businessName, ownerName: form.ownerName, pin: form.pin, currency: form.currency }
          : { name: form.name, pin: form.pin }),
      });
      state.token = data.token;
      state.user = data.user;
      state.settings = data.settings;
      sessionStorage.setItem("counterpoint_token", state.token);
      state.page = setup ? "products" : state.user.role === "staff" ? "sale" : "dashboard";
      renderShell();
      toast(setup ? "Your business workspace is ready." : `Welcome back, ${state.user.name}.`);
    } catch (error) {
      toast(error.message, true);
      button.disabled = false;
    }
  }
  async function logout(notify = true) {
    let remoteFailed = false;
    if (notify && state.token) {
      try {
        const response = await fetch("/api/auth/logout", { method: "POST", headers: { Authorization: `Bearer ${state.token}` } });
        if (!response.ok) remoteFailed = true;
      } catch { remoteFailed = true; }
    }
    state.token = "";
    state.user = null;
    state.cart = [];
    sessionStorage.removeItem("counterpoint_token");
    if (notify) toast(remoteFailed ? "Signed out here, but the server could not invalidate this session." : "You have been signed out.", remoteFailed);
    renderAuth(false);
  }
  function navItems() {
    const common = [{ id: "sale", label: "New sale" }, { id: "history", label: "Sales history" }];
    if (canManage()) common.unshift(
      { id: "dashboard", label: "Overview" },
      { id: "products", label: "Products" },
      { id: "reports", label: "Reports" },
      { id: "users", label: "Team" },
      { id: "audit", label: "Activity log" },
    );
    if (isOwner()) common.push({ id: "settings", label: "Settings" });
    common.push({ id: "profile", label: "My profile" });
    return common;
  }
  function renderShell() {
    const items = navItems();
    if (!items.some((item) => item.id === state.page)) state.page = items[0].id;
    app.innerHTML = `<div class="shell">
      <aside class="sidebar" id="sidebar">
        <div class="brand"><span class="brand-mark">C</span><div><div class="brand-name">Counterpoint</div><div class="brand-sub">Inventory & sales</div></div></div>
        <div class="nav-caption">Workspace</div>
        <nav class="nav-list" aria-label="Main navigation">${items.map((item) => `<button class="nav-item ${state.page === item.id ? "active" : ""}" data-page="${item.id}"><span class="nav-icon">${icons[item.id]}</span>${item.label}</button>`).join("")}</nav>
        <div class="side-bottom"><div class="connection"><span class="online-dot"></span>Connected to your business</div>
          <div class="profile-mini"><span class="avatar">${escapeHtml(state.user.name.slice(0, 1))}</span><div><div class="profile-name">${escapeHtml(state.user.name)}</div><div class="profile-role">${escapeHtml(state.user.role)}</div></div><button class="logout" data-action="logout" title="Sign out" aria-label="Sign out">↪</button></div>
        </div>
      </aside>
      <main class="main">
        <header class="topbar"><div class="top-left"><button class="mobile-menu" data-action="menu" aria-label="Open menu">☰</button><span class="business-label">${escapeHtml(state.settings.business_name || "")}</span></div><div class="top-actions"><span class="today-date">${new Date().toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}</span><span class="avatar">${escapeHtml(state.user.name.slice(0, 1))}</span></div></header>
        <section class="page" id="page-content"></section>
      </main>
      <div id="modal-root"></div>
    </div>`;
    app.querySelectorAll("[data-page]").forEach((button) => button.addEventListener("click", () => navigate(button.dataset.page)));
    app.querySelectorAll('[data-action="logout"]').forEach((button) => button.addEventListener("click", () => logout()));
    app.querySelector('[data-action="menu"]').addEventListener("click", () => document.getElementById("sidebar").classList.toggle("open"));
    renderPage();
    resetInactivity();
  }
  function navigate(page) {
    state.page = page;
    const content = document.getElementById("page-content");
    if (content) renderPage();
    app.querySelectorAll("[data-page]").forEach((button) => button.classList.toggle("active", button.dataset.page === page));
    document.getElementById("sidebar")?.classList.remove("open");
  }
  async function renderPage() {
    const root = document.getElementById("page-content");
    if (!root || !state.user) return;
    const screens = {
      dashboard: renderDashboard, sale: renderSale, products: renderProducts,
      history: renderHistory, reports: renderReports, users: renderUsers,
      settings: renderSettings, audit: () => renderReports("audit"), profile: renderProfile,
    };
    root.innerHTML = `<div class="empty">Loading your workspace…</div>`;
    try { await (screens[state.page] || renderDashboard)(); }
    catch (error) { if (root.isConnected) root.innerHTML = `<div class="card empty"><div class="empty-icon">!</div>${escapeHtml(error.message)}<br><button class="button small" data-action="retry" style="margin-top:12px">Try again</button></div>`; }
  }
  function pageHead(title, subtitle, action = "") {
    return `<div class="page-head"><div><div class="eyebrow">${escapeHtml(state.settings.business_name || "Your business")}</div><h1>${title}</h1><p class="subtitle">${subtitle}</p></div>${action}</div>`;
  }
  function empty(message, symbol = "◌") {
    return `<div class="empty"><div class="empty-icon">${symbol}</div>${message}</div>`;
  }
  async function renderDashboard() {
    const root = document.getElementById("page-content");
    const [data, sales] = await Promise.all([api("/api/reports/summary"), api("/api/sales")]);
    const recentSales = sales.slice(0, 5);
    root.innerHTML = `${pageHead(`Good ${new Date().getHours() < 12 ? "morning" : "afternoon"}, ${escapeHtml(state.user.name.split(" ")[0])}`,"Here’s what’s happening with your business today.",'<button class="button primary" data-page="sale">＋ New sale</button>')}
      <div class="grid stats-grid">
        ${statCard("Sales today", data.today.count, "▣", "Transactions completed")}
        ${statCard("Revenue today", currency(data.today.revenue), "↗", `Average sale ${currency(Math.round(data.today.average))}`)}
        ${statCard("Sales this week", data.week.count, "◷", "Last 7 days")}
        ${statCard("Revenue this week", currency(data.week.revenue), "◎", "Last 7 days")}
      </div>
      <div class="grid dashboard-grid">
        <section class="card"><div class="card-head"><h2>Recent sales</h2><button class="card-link" data-page="history">View all →</button></div>
          ${recentSales.length ? `<div class="table-wrap"><table><thead><tr><th>Receipt</th><th>Cashier</th><th>When</th><th>Total</th></tr></thead><tbody>${recentSales.map((sale) => `<tr data-sale="${sale.id}" class="clickable"><td><strong>${escapeHtml(sale.receipt_no)}</strong></td><td>${escapeHtml(sale.cashier_name)}</td><td>${dateTime(sale.created_at)}</td><td><strong>${currency(sale.total)}</strong></td></tr>`).join("")}</tbody></table></div>` : empty("Your first sale will appear here.","▣")}
        </section>
        <section class="card"><div class="card-head"><h2>Top products this month</h2><span class="pill">This month</span></div>
          ${data.top.length ? `<div class="activity-list">${data.top.map((p, index) => `<div class="activity-row" style="display:flex;align-items:center;gap:12px"><span class="avatar" style="width:29px;height:29px;font-size:11px">${index + 1}</span><div style="flex:1"><strong>${escapeHtml(p.name)}</strong><span>${p.units} units sold</span></div><b>${currency(p.revenue)}</b></div>`).join("")}</div>` : empty("Product sales will appear here.","▦")}
        </section>
        <section class="card"><div class="card-head"><h2>Low stock</h2><button class="card-link" data-page="products">Manage stock →</button></div>
          ${data.lowStock.length ? `<div class="activity-list">${data.lowStock.map((p) => `<div class="activity-row" style="display:flex;align-items:center;justify-content:space-between"><div><strong>${escapeHtml(p.name)}</strong><span>${escapeHtml(p.barcode)}</span></div><span class="pill ${p.stock === 0 ? "out" : "low"}">${p.stock === 0 ? "Out of stock" : `${p.stock} left`}</span></div>`).join("")}</div>` : empty("All products are well stocked.","✓")}
        </section>
        <section class="card"><div class="card-head"><h2>Recent activity</h2><button class="card-link" data-page="audit">View log →</button></div>
          ${data.recent.length ? `<div class="activity-list">${data.recent.map((item) => `<div class="activity-row"><strong>${escapeHtml(item.action.replaceAll(".", " ").replaceAll("_", " "))}</strong><span>${escapeHtml(item.user_name || "System")}${item.details ? ` · ${escapeHtml(item.details)}` : ""} · ${dateTime(item.created_at)}</span></div>`).join("")}</div>` : empty("Business activity will appear here.","◷")}
        </section>
      </div>`;
    bindPageLinks();
    root.querySelectorAll("[data-sale]").forEach((row) => row.addEventListener("click", () => showSale(row.dataset.sale)));
  }
  function statCard(label, value, icon, caption) {
    return `<article class="stat-card"><div class="stat-top"><span>${label}</span><span class="stat-icon">${icon}</span></div><div class="stat-value">${value}</div><div class="stat-foot">${caption}</div></article>`;
  }
  function bindPageLinks() {
    document.querySelectorAll("#page-content [data-page]").forEach((button) => button.addEventListener("click", () => navigate(button.dataset.page)));
    document.querySelectorAll("#page-content [data-action='retry']").forEach((button) => button.addEventListener("click", renderPage));
  }

  async function renderProducts(search = "") {
    const root = document.getElementById("page-content");
    const products = await api(`/api/products?q=${encodeURIComponent(search)}`);
    state.products = products;
    root.innerHTML = `${pageHead("Products","Manage your catalogue, pricing, and stock.",'<button class="button" data-action="csv-template">↓ CSV template</button> <button class="button" data-action="import-csv">↑ Import CSV</button> <button class="button primary" data-action="add-product">＋ Add product</button>')}
      <div class="card"><div class="toolbar"><div class="search-box"><span class="search-icon">⌕</span><input id="product-search" class="input" placeholder="Search name, barcode or category…" value="${escapeHtml(search)}"></div><span class="pill">${products.length} products</span></div>
        ${products.length ? `<div class="table-wrap"><table><thead><tr><th>Product</th><th>Category</th><th>Price</th><th>Tax</th><th>In stock</th><th>Actions</th></tr></thead><tbody>${products.map((p) => `<tr><td><div class="product-cell"><span class="product-thumb">${escapeHtml(p.name.slice(0, 1))}</span><div><div class="product-name">${escapeHtml(p.name)}</div><div class="product-code">${escapeHtml(p.barcode)}</div></div></div></td><td>${escapeHtml(p.category || "—")}</td><td><strong>${currency(p.price)}</strong></td><td>${p.tax_rate}%</td><td><span class="pill ${p.stock === 0 ? "out" : p.stock <= 5 ? "low" : ""}">${p.stock}</span></td><td><button class="button small" data-edit-product="${p.id}">Edit</button> <button class="button small" data-label-product="${p.id}">Label</button>${isOwner() ? ` <button class="button small danger" data-delete-product="${p.id}">Delete</button>` : ""}</td></tr>`).join("")}</tbody></table></div>` : empty(search ? "No products match your search." : "Add a product to get started.","▦")}
      </div>`;
    let searchTimer;
    root.querySelector("#product-search").addEventListener("input", (event) => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => renderProducts(event.target.value), 250);
    });
    root.querySelector("[data-action='add-product']").addEventListener("click", () => productModal());
    root.querySelector("[data-action='csv-template']").addEventListener("click", downloadTemplate);
    root.querySelector("[data-action='import-csv']").addEventListener("click", importCsv);
    root.querySelectorAll("[data-edit-product]").forEach((button) => button.addEventListener("click", () => productModal(products.find((p) => p.id === Number(button.dataset.editProduct)))));
    root.querySelectorAll("[data-label-product]").forEach((button) => button.addEventListener("click", () => labelModal(products.find((p) => p.id === Number(button.dataset.labelProduct)))));
    root.querySelectorAll("[data-delete-product]").forEach((button) => button.addEventListener("click", () => deleteProduct(button.dataset.deleteProduct)));
  }
  function productModal(product) {
    const edit = Boolean(product);
    showModal(`${edit ? "Edit product" : "Add product"}`, `<form id="product-form" class="form-grid">
      <div class="field"><label>Barcode</label><input name="barcode" inputmode="numeric" pattern="[0-9]+" required value="${escapeHtml(product?.barcode || "")}" placeholder="Scan or enter barcode"></div>
      <div class="field"><label>Product name</label><input name="name" required maxlength="120" value="${escapeHtml(product?.name || "")}" placeholder="e.g. Sparkling water"></div>
      <div class="field"><label>Price (${escapeHtml(state.settings.currency || "UGX")})</label><input name="price" type="number" step="0.01" min="0" required value="${edit ? moneyInput(product.price) : ""}"></div>
      <div class="field"><label>Tax rate (%)</label><input name="tax_rate" type="number" step="0.01" min="0" max="100" value="${product?.tax_rate ?? state.settings.default_tax_rate ?? 0}"></div>
      <div class="field"><label>Stock quantity</label><input name="stock" type="number" step="1" min="0" value="${product?.stock ?? 0}" required></div>
      <div class="field"><label>Category</label><input name="category" maxlength="80" value="${escapeHtml(product?.category || "")}" placeholder="Optional"></div>
      <div class="span-2 form-actions"><button type="button" class="button" data-close>Cancel</button><button class="button primary">${edit ? "Save changes" : "Add product"}</button></div>
    </form>`, true);
    const form = document.getElementById("product-form");
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      try {
        const payload = {
          barcode: data.barcode.trim(), name: data.name.trim(), price: toMinor(data.price),
          tax_rate: Number(data.tax_rate || 0), stock: Number(data.stock), category: data.category.trim(),
        };
        await api(edit ? `/api/products/${product.id}` : "/api/products", { method: edit ? "PATCH" : "POST", body: JSON.stringify(payload) });
        closeModal(); toast(edit ? "Product updated." : "Product added."); renderProducts();
      } catch (error) { toast(error.message, true); }
    });
  }
  async function deleteProduct(id) {
    if (!confirm("Delete this product? It will be removed from the catalogue.")) return;
    try { await api(`/api/products/${id}`, { method: "DELETE" }); toast("Product deleted."); renderProducts(); }
    catch (error) { toast(error.message, true); }
  }
  function downloadTemplate() {
    downloadText("barcode,name,price,tax_rate,stock,category\n10001,Sample item,2500,0,20,Drinks\n", "products-template.csv", "text/csv");
  }
  function downloadText(content, name, type = "text/plain") {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([content], { type }));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  function parseCsv(text) {
    const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim());
    if (lines.length < 2) throw new Error("CSV should contain a header and at least one product.");
    const parseLine = (line) => {
      const values = [];
      let value = "";
      let quoted = false;
      for (let i = 0; i < line.length; i += 1) {
        if (line[i] === '"' && line[i + 1] === '"' && quoted) { value += '"'; i += 1; }
        else if (line[i] === '"') quoted = !quoted;
        else if (line[i] === "," && !quoted) { values.push(value); value = ""; }
        else value += line[i];
      }
      values.push(value);
      return values;
    };
    const headers = parseLine(lines[0]).map((v) => v.trim().toLowerCase());
    return lines.slice(1).map((line) => {
      const fields = Object.fromEntries(headers.map((header, i) => [header, parseLine(line)[i] || ""]));
      const price = Number(fields.price);
      const stock = Number(fields.stock || 0);
      const tax = Number(fields.tax_rate || 0);
      if (!/^\d+$/.test(fields.barcode) || !fields.name.trim() || !Number.isFinite(price) || price < 0 || !Number.isInteger(stock) || stock < 0 || !Number.isFinite(tax) || tax < 0 || tax > 100) {
        throw new Error(`Invalid product row: ${fields.name || fields.barcode || line}`);
      }
      return { barcode: fields.barcode.trim(), name: fields.name.trim(), price: toMinor(price), stock, tax_rate: tax, category: (fields.category || "").trim() };
    });
  }
  function importCsv() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".csv,text/csv";
    input.onchange = async () => {
      const file = input.files[0];
      if (!file) return;
      try {
        const products = parseCsv(await file.text());
        const result = await api("/api/products/import", { method: "POST", body: JSON.stringify({ products }) });
        toast(`Imported ${result.imported}; skipped ${result.skipped} duplicate barcodes.`);
        renderProducts();
      } catch (error) { toast(error.message, true); }
    };
    input.click();
  }
  function barcodeSvg(id, barcode) {
    const svgId = `barcode-${cryptoRandomId()}`;
    return `<svg id="${svgId}" class="barcode-visual" data-barcode="${escapeHtml(barcode)}" aria-label="Barcode ${escapeHtml(barcode)}"></svg>`;
  }
  function cryptoRandomId() {
    return Math.random().toString(36).slice(2, 10);
  }
  function labelModal(product) {
    showModal("Print barcode labels", `<div class="field" style="max-width:170px;margin-bottom:16px"><label>Number of copies</label><input id="label-count" type="number" min="1" max="200" value="1"></div>
      <div id="label-preview" class="label-grid"></div><div class="form-actions"><button class="button" data-close>Cancel</button><button class="button primary" data-action="print-labels">Print labels</button></div>`, true);
    const preview = document.getElementById("label-preview");
    const update = () => {
      const count = Math.min(200, Math.max(1, Number(document.getElementById("label-count").value) || 1));
      preview.innerHTML = Array.from({ length: count }, () => `<div class="print-label"><div class="label-name">${escapeHtml(product.name)}</div><div class="label-price">${currency(product.price)}</div>${barcodeSvg("", product.barcode)}<div class="barcode-number">${escapeHtml(product.barcode)}</div></div>`).join("");
      preview.querySelectorAll("svg[data-barcode]").forEach((svg) => {
        if (window.JsBarcode) window.JsBarcode(svg, svg.dataset.barcode, { format: "CODE128", displayValue: false, height: 36, margin: 0 });
      });
    };
    document.getElementById("label-count").addEventListener("input", update);
    update();
    document.querySelector("[data-action='print-labels']").addEventListener("click", () => window.print());
  }

  async function renderSale() {
    const root = document.getElementById("page-content");
    if (!state.products.length) {
      try { state.products = await api("/api/products?q="); } catch { state.products = []; }
    }
    root.innerHTML = `${pageHead("New sale","Scan a barcode or search for a product to start.",'<span class="pill"><span class="online-dot" style="width:6px;height:6px;margin-right:6px"></span>Ready for checkout</span>')}
      <div class="pos-layout">
        <section>
          <div class="card"><div class="scan-bar"><input id="barcode-input" class="input" autofocus placeholder="Scan barcode or type product name…" aria-label="Scan barcode or search products"><button id="search-products" class="button">Search</button><button id="camera-scan" class="button" title="Scan with camera">▣ Camera</button></div>
            <div class="scan-hint">USB scanner tip: click the field once. Scanning a barcode and pressing Enter adds the item.</div><div id="product-results"></div>
          </div>
          <div class="card" style="margin-top:16px"><div class="card-head"><h2>Current order</h2><button class="card-link" data-action="clear-cart">Clear order</button></div><div id="cart-list"></div></div>
        </section>
        <aside class="card summary-card"><div class="card-head"><h2>Order summary</h2><span class="pill">${state.cart.reduce((n, item) => n + item.quantity, 0)} items</span></div>
          ${canManage() ? `<div class="field"><label>Discount (${escapeHtml(state.settings.currency || "UGX")})</label><input id="discount-input" type="number" step="0.01" min="0" value="${moneyInput(state.cartDiscount || 0)}"></div>` : ""}
          <div class="summary-lines" id="summary-lines"></div>
          <div class="field"><label>Payment method</label><select id="payment-method"><option value="cash">Cash</option><option value="mobile money">Mobile money</option><option value="card">Card</option></select></div>
          <div class="field"><label>Amount paid (${escapeHtml(state.settings.currency || "UGX")})</label><input id="amount-paid" type="number" min="0" step="0.01" placeholder="Amount received"></div>
          <div id="change-due" class="scan-hint"></div>
          <button class="button primary" id="complete-sale" ${state.cart.length ? "" : "disabled"}>Complete sale <span>→</span></button>
        </aside>
      </div>`;
    updateCart();
    const input = document.getElementById("barcode-input");
    input.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); scanOrSearch(input.value.trim()); } });
    document.getElementById("search-products").addEventListener("click", () => scanOrSearch(input.value.trim()));
    document.getElementById("camera-scan").addEventListener("click", openCameraScan);
    document.getElementById("payment-method").addEventListener("change", updateChange);
    document.getElementById("amount-paid").addEventListener("input", updateChange);
    document.getElementById("discount-input")?.addEventListener("input", (event) => {
      try { state.cartDiscount = toMinor(event.target.value || 0); } catch { state.cartDiscount = 0; }
      updateCart();
    });
    document.getElementById("complete-sale").addEventListener("click", completeSale);
    document.querySelector("[data-action='clear-cart']").addEventListener("click", () => { state.cart = []; state.cartDiscount = 0; updateCart(); });
  }
  async function scanOrSearch(query) {
    if (!query) return;
    const input = document.getElementById("barcode-input");
    try {
      const product = await api(`/api/products/barcode/${encodeURIComponent(query)}`);
      addToCart(product);
      input.value = "";
      document.getElementById("product-results").innerHTML = "";
    } catch (error) {
      if (/^\d+$/.test(query)) { toast(error.message, true); input.select(); return; }
      const products = await api(`/api/products?q=${encodeURIComponent(query)}`);
      const results = document.getElementById("product-results");
      results.innerHTML = products.length ? `<div class="activity-list">${products.slice(0, 8).map((p) => `<div class="activity-row" style="display:flex;justify-content:space-between;align-items:center"><div><strong>${escapeHtml(p.name)}</strong><span>${escapeHtml(p.barcode)} · ${p.stock} in stock</span></div><div style="display:flex;align-items:center;gap:10px"><b>${currency(p.price)}</b><button class="button small" data-add-product="${p.id}">Add</button></div></div>`).join("")}</div>` : `<div class="notice">No products found. Try a barcode or a different name.</div>`;
      results.querySelectorAll("[data-add-product]").forEach((button) => button.addEventListener("click", () => {
        const product = products.find((p) => p.id === Number(button.dataset.addProduct));
        if (product) addToCart(product);
        input.value = "";
        results.innerHTML = "";
      }));
      if (products.length === 1) { addToCart(products[0]); input.value = ""; results.innerHTML = ""; }
    }
  }
  function addToCart(product) {
    const existing = state.cart.find((item) => item.id === product.id);
    if (existing) {
      if (existing.quantity >= product.stock) return toast(`Only ${product.stock} ${product.name} in stock.`, true);
      existing.quantity += 1;
    } else {
      if (product.stock < 1) return toast(`${product.name} is out of stock.`, true);
      state.cart.push({ ...product, quantity: 1 });
    }
    updateCart();
    document.getElementById("barcode-input")?.focus();
  }
  function cartTotals() {
    const subtotal = state.cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
    const tax = state.cart.reduce((sum, item) => sum + Math.round(item.price * item.quantity * item.tax_rate / 100), 0);
    const discount = Math.min(state.cartDiscount || 0, subtotal + tax);
    return { subtotal, tax, discount, total: subtotal + tax - discount };
  }
  function updateCart() {
    const list = document.getElementById("cart-list");
    if (!list) return;
    const totals = cartTotals();
    list.innerHTML = state.cart.length ? `<div class="cart-list">${state.cart.map((item) => `<div class="cart-row"><div><div class="product-name">${escapeHtml(item.name)}</div><div class="product-code">${currency(item.price)} each</div></div><div class="qty-control"><button data-qty="${item.id}" data-change="-1" aria-label="Decrease quantity">−</button><span>${item.quantity}</span><button data-qty="${item.id}" data-change="1" aria-label="Increase quantity">+</button></div><div style="text-align:right"><strong>${currency(item.price * item.quantity)}</strong><button class="remove-item" data-remove="${item.id}" aria-label="Remove item">×</button></div></div>`).join("")}</div>` : empty("Scan a product to add it to this order.","▣");
    list.querySelectorAll("[data-qty]").forEach((button) => button.addEventListener("click", () => {
      const item = state.cart.find((row) => row.id === Number(button.dataset.qty));
      if (!item) return;
      item.quantity += Number(button.dataset.change);
      if (item.quantity <= 0) state.cart = state.cart.filter((row) => row.id !== item.id);
      if (item.quantity > item.stock) { item.quantity = item.stock; toast(`Only ${item.stock} ${item.name} in stock.`, true); }
      updateCart();
    }));
    list.querySelectorAll("[data-remove]").forEach((button) => button.addEventListener("click", () => {
      state.cart = state.cart.filter((row) => row.id !== Number(button.dataset.remove)); updateCart();
    }));
    const summary = document.getElementById("summary-lines");
    if (summary) summary.innerHTML = `<div class="summary-line"><span>Subtotal</span><span>${currency(totals.subtotal)}</span></div><div class="summary-line"><span>Tax</span><span>${currency(totals.tax)}</span></div>${totals.discount ? `<div class="summary-line"><span>Discount</span><span>− ${currency(totals.discount)}</span></div>` : ""}<div class="summary-line total"><span>Total</span><span>${currency(totals.total)}</span></div>`;
    const complete = document.getElementById("complete-sale");
    if (complete) complete.disabled = !state.cart.length;
    updateChange();
  }
  function updateChange() {
    const node = document.getElementById("change-due");
    const input = document.getElementById("amount-paid");
    if (!node || !input) return;
    const paid = Math.round(Number(input.value || 0) * 100);
    const total = cartTotals().total;
    node.textContent = paid >= total && total ? `Change due: ${currency(paid - total)}` : total ? `Remaining: ${currency(Math.max(0, total - paid))}` : "";
  }
  async function completeSale() {
    const total = cartTotals().total;
    const method = document.getElementById("payment-method").value;
    const paidInput = document.getElementById("amount-paid");
    const paid = paidInput.value ? toMinor(paidInput.value) : method === "cash" ? 0 : total;
    const button = document.getElementById("complete-sale");
    button.disabled = true;
    try {
      const sale = await api("/api/sales", {
        method: "POST",
        body: JSON.stringify({ items: state.cart.map(({ id, quantity }) => ({ product_id: id, quantity })), discount: state.cartDiscount || 0, payment_method: method, amount_paid: paid }),
      });
      state.lastSale = sale;
      state.lastReceiptPublic = false;
      state.cart = [];
      state.cartDiscount = 0;
      renderReceipt(sale, false);
      toast(`Sale completed · ${sale.receipt_no}`);
    } catch (error) { toast(error.message, true); button.disabled = false; }
  }

  async function renderHistory(search = "") {
    const root = document.getElementById("page-content");
    const sales = await api(`/api/sales?q=${encodeURIComponent(search)}`);
    root.innerHTML = `${pageHead("Sales history","Browse receipts and review completed transactions.",canManage() ? '<button class="button" data-action="export-sales">↓ Export CSV</button>' : "")}
      <div class="card"><div class="toolbar"><div class="search-box"><span class="search-icon">⌕</span><input class="input" id="sales-search" placeholder="Search by receipt number…" value="${escapeHtml(search)}"></div><span class="pill">${sales.length} sales</span></div>
      ${sales.length ? `<div class="table-wrap"><table><thead><tr><th>Receipt</th><th>Date</th>${canManage() ? "<th>Cashier</th>" : ""}<th>Payment</th><th>Total</th><th></th></tr></thead><tbody>${sales.map((sale) => `<tr><td><strong>${escapeHtml(sale.receipt_no)}</strong></td><td>${dateTime(sale.created_at)}</td>${canManage() ? `<td>${escapeHtml(sale.cashier_name)}</td>` : ""}<td><span class="pill">${escapeHtml(sale.payment_method)}</span></td><td><strong>${currency(sale.total)}</strong></td><td><button class="button small" data-sale="${sale.id}">Receipt</button>${isOwner() ? ` <button class="button small danger" data-void-sale="${sale.id}">Void</button>` : ""}</td></tr>`).join("")}</tbody></table></div>` : empty("No sales found yet.","▣")}
      </div>`;
    let timer;
    root.querySelector("#sales-search").addEventListener("input", (event) => { clearTimeout(timer); timer = setTimeout(() => renderHistory(event.target.value), 250); });
    root.querySelectorAll("[data-sale]").forEach((button) => button.addEventListener("click", () => showSale(button.dataset.sale)));
    root.querySelectorAll("[data-void-sale]").forEach((button) => button.addEventListener("click", () => voidSale(button.dataset.voidSale)));
    root.querySelector("[data-action='export-sales']")?.addEventListener("click", () => exportCsv(sales));
  }
  function exportCsv(rows) {
    const headers = ["receipt_no", "created_at", "cashier_name", "payment_method", "subtotal", "tax", "discount", "total"];
    const quote = (value) => `"${String(value ?? "").replaceAll('"', '""')}"`;
    downloadText(`${headers.join(",")}\n${rows.map((row) => headers.map((header) => quote(row[header])).join(",")).join("\n")}\n`, "sales-export.csv", "text/csv");
  }
  async function showSale(id) {
    try { const sale = await api(`/api/sales/${id}`); state.lastSale = sale; state.lastReceiptPublic = false; renderReceipt(sale, false); }
    catch (error) { toast(error.message, true); }
  }
  async function voidSale(id) {
    if (!confirm("Void this sale and return the items to stock?")) return;
    try { await api(`/api/sales/${id}`, { method: "DELETE" }); toast("Sale voided and stock restored."); renderHistory(); }
    catch (error) { toast(error.message, true); }
  }
  function renderReceipt(sale, publicMode, settings = state.settings) {
    state.lastSale = sale;
    state.lastReceiptPublic = publicMode;
    const root = document.getElementById("page-content");
    if (!root) return;
    root.innerHTML = `${pageHead("Receipt","Transaction details and payment confirmation.",publicMode ? "" : '<button class="button" data-action="back-receipt">← Back</button>')}
      <div class="receipt" id="receipt">
        <div class="receipt-head"><span class="brand-mark">C</span><h2>${escapeHtml(settings.business_name || "My Business")}</h2><p>Sales receipt</p></div>
        <div class="receipt-meta"><span>${escapeHtml(sale.receipt_no)}</span><span>${dateTime(sale.created_at)}</span></div>
        <div class="receipt-meta" style="padding-top:0"><span>Served by ${escapeHtml(sale.cashier_name || "Team")}</span><span>${escapeHtml(sale.payment_method)}</span></div>
        <div class="table-wrap"><table class="receipt-table"><thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Total</th></tr></thead><tbody>${sale.items.map((item) => `<tr><td>${escapeHtml(item.name)}</td><td>${item.quantity}</td><td>${currency(item.unit_price)}</td><td>${currency(item.line_total)}</td></tr>`).join("")}</tbody></table></div>
        <div class="receipt-totals summary-lines"><div class="summary-line"><span>Subtotal</span><span>${currency(sale.subtotal)}</span></div><div class="summary-line"><span>Tax</span><span>${currency(sale.tax)}</span></div>${sale.discount ? `<div class="summary-line"><span>Discount</span><span>− ${currency(sale.discount)}</span></div>` : ""}<div class="summary-line total"><span>Total</span><span>${currency(sale.total)}</span></div><div class="summary-line"><span>Amount paid</span><span>${currency(sale.amount_paid)}</span></div>${sale.payment_method === "cash" ? `<div class="summary-line"><span>Change</span><span>${currency(Math.max(0, sale.amount_paid - sale.total))}</span></div>` : ""}</div>
        <div class="receipt-footer">${escapeHtml(settings.receipt_footer || "Thank you for shopping with us!")}</div>
      </div>
      <div class="receipt-actions no-print">${!publicMode && canManage() ? '<button class="button" data-action="share-receipt">↗ Share link</button>' : ""}<button class="button" data-action="print-receipt">Print receipt</button>${!publicMode ? '<button class="button primary" data-action="new-sale">＋ New sale</button>' : ""}</div>`;
    root.querySelector("[data-action='print-receipt']").addEventListener("click", () => window.print());
    root.querySelector("[data-action='new-sale']")?.addEventListener("click", () => navigate("sale"));
    root.querySelector("[data-action='back-receipt']")?.addEventListener("click", () => navigate("history"));
    root.querySelector("[data-action='share-receipt']")?.addEventListener("click", shareReceipt);
  }
  async function shareReceipt() {
    try {
      const result = await api(`/api/sales/${state.lastSale.id}/share`, { method: "POST", body: "{}" });
      await navigator.clipboard.writeText(result.url);
      toast("Receipt link copied. It expires in 30 days.");
    } catch (error) {
      try {
        const result = await api(`/api/sales/${state.lastSale.id}/share`, { method: "POST", body: "{}" });
        prompt("Copy this receipt link:", result.url);
      } catch (nested) { toast(nested.message, true); }
    }
  }
  async function showSharedReceipt(token) {
    try {
      const data = await api(`/api/receipts/${token}`);
      state.settings = data.settings;
      app.innerHTML = `<main class="page" id="page-content" style="padding-top:40px"></main>`;
      renderReceipt(data.sale, true, data.settings);
    } catch (error) { app.innerHTML = `<main class="page"><div class="card empty"><span class="brand-mark">C</span><h1>Receipt unavailable</h1><p>${escapeHtml(error.message)}</p></div></main>`; }
  }

  const reportLabels = { sales: "Sales", products: "Products", staff: "Team", tax: "Tax", stock: "Stock", audit: "Activity log" };
  async function renderReports(forceType) {
    const root = document.getElementById("page-content");
    if (forceType) state.reportType = forceType;
    const type = state.reportType;
    const [from, to] = [document.getElementById("report-from")?.value || new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10), document.getElementById("report-to")?.value || new Date().toISOString().slice(0, 10)];
    const data = await api(`/api/reports/${type}?from=${from}&to=${to}`);
    state.reportRows = data;
    const columns = data.length ? Object.keys(data[0]) : [];
    root.innerHTML = `${pageHead(type === "audit" ? "Activity log" : "Reports","Understand sales, stock, tax, and team performance.",'<button class="button" data-action="export-report">↓ Export CSV</button>')}
      <div class="report-tabs">${Object.entries(reportLabels).filter(([key]) => key !== "audit" || state.page === "audit").map(([key, label]) => `<button class="button ${type === key ? "active" : ""}" data-report="${key}">${label}</button>`).join("")}</div>
      <div class="card"><div class="toolbar"><div class="filters"><label class="field"><span>From</span><input class="input" id="report-from" type="date" value="${from}"></label><label class="field"><span>To</span><input class="input" id="report-to" type="date" value="${to}"></label><button class="button" data-action="apply-report" style="align-self:end">Apply filters</button></div>${data.length ? `<span class="pill">${data.length} records</span>` : ""}</div>
      ${data.length ? `<div class="table-wrap"><table><thead><tr>${columns.map((col) => `<th>${escapeHtml(col.replaceAll("_", " "))}</th>`).join("")}</tr></thead><tbody>${data.map((row) => `<tr>${columns.map((col) => `<td>${formatReportCell(col, row[col])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : empty("No data found for this period.","▤")}
      </div>`;
    root.querySelectorAll("[data-report]").forEach((button) => button.addEventListener("click", () => { state.reportType = button.dataset.report; renderReports(); }));
    root.querySelector("[data-action='apply-report']").addEventListener("click", () => renderReports());
    root.querySelector("[data-action='export-report']").addEventListener("click", () => exportCsv(data));
  }
  function formatReportCell(key, value) {
    if (value === null || value === undefined) return "—";
    if (["total", "subtotal", "tax", "discount", "revenue", "tax_collected", "price"].includes(key)) return currency(value);
    if (key === "created_at") return dateTime(value);
    return escapeHtml(value);
  }

  async function renderUsers() {
    const root = document.getElementById("page-content");
    const users = await api("/api/users");
    root.innerHTML = `${pageHead("Your team","Create and manage the people who use your workspace.",'<button class="button primary" data-action="add-user">＋ Add team member</button>')}
      <div class="card"><div class="card-head"><h2>Team members</h2><span class="pill">${users.filter((u) => u.active).length} active</span></div>
      <div class="table-wrap"><table><thead><tr><th>Name</th><th>Role</th><th>Status</th><th>Joined</th><th>Actions</th></tr></thead><tbody>${users.map((u) => `<tr><td><div class="product-cell"><span class="avatar">${escapeHtml(u.name.slice(0, 1))}</span><strong>${escapeHtml(u.name)}</strong></div></td><td>${escapeHtml(u.role)}</td><td><span class="pill ${u.active ? "" : "out"}">${u.active ? "Active" : "Inactive"}</span></td><td>${dateTime(u.created_at)}</td><td>${u.role !== "owner" ? `<button class="button small" data-reset-pin="${u.id}">Reset PIN</button> <button class="button small" data-toggle-user="${u.id}" data-active="${u.active ? "1" : "0"}">${u.active ? "Deactivate" : "Reactivate"}</button>${isOwner() ? ` <button class="button small danger" data-delete-user="${u.id}">Remove</button>` : ""}` : "—"}</td></tr>`).join("")}</tbody></table></div>
      </div>`;
    root.querySelector("[data-action='add-user']").addEventListener("click", userModal);
    root.querySelectorAll("[data-reset-pin]").forEach((button) => button.addEventListener("click", () => resetPin(button.dataset.resetPin)));
    root.querySelectorAll("[data-toggle-user]").forEach((button) => button.addEventListener("click", () => toggleUser(button.dataset.toggleUser, button.dataset.active !== "1")));
    root.querySelectorAll("[data-delete-user]").forEach((button) => button.addEventListener("click", () => deleteUser(button.dataset.deleteUser)));
  }
  async function renderProfile() {
    const root = document.getElementById("page-content");
    const sales = await api("/api/sales");
    const mine = sales.filter((sale) => sale.cashier_name === state.user.name);
    const today = new Date().toISOString().slice(0, 10);
    const todaySales = mine.filter((sale) => sale.created_at.slice(0, 10) === today);
    root.innerHTML = `${pageHead("My profile","Your account details and personal activity.")}
      <div class="grid dashboard-grid"><section class="card"><div class="card-head"><h2>Account details</h2></div>
        <div class="product-cell" style="margin:15px 0 22px"><span class="avatar" style="width:54px;height:54px;font-size:19px">${escapeHtml(state.user.name.slice(0, 1))}</span><div><div class="product-name">${escapeHtml(state.user.name)}</div><div class="product-code">${escapeHtml(state.user.role)} · active account</div></div></div>
        <button class="button" data-action="change-pin">Change PIN</button>
      </section><section class="card"><div class="card-head"><h2>My sales</h2></div>
        <div class="summary-lines"><div class="summary-line"><span>Sales today</span><strong>${todaySales.length}</strong></div><div class="summary-line"><span>Today’s revenue</span><strong>${currency(todaySales.reduce((sum, sale) => sum + sale.total, 0))}</strong></div><div class="summary-line"><span>All-time sales</span><strong>${mine.length}</strong></div></div>
        <button class="button" data-page="history">View sales history →</button>
      </section></div>`;
    root.querySelector("[data-action='change-pin']").addEventListener("click", changePin);
    bindPageLinks();
  }
  function userModal() {
    showModal("Add a team member", `<form id="user-form" class="form-grid"><div class="field span-2"><label>Name</label><input name="name" required maxlength="80"></div><div class="field"><label>Temporary PIN (4–6 digits)</label><input name="pin" type="password" inputmode="numeric" pattern="[0-9]{4,6}" minlength="4" maxlength="6" required></div><div class="field"><label>Role</label><select name="role">${isOwner() ? '<option value="admin">Admin</option>' : ""}<option value="staff">Staff</option></select></div><div class="span-2 form-actions"><button class="button" type="button" data-close>Cancel</button><button class="button primary">Create account</button></div></form>`, false);
    document.getElementById("user-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(event.currentTarget));
      try { await api("/api/users", { method: "POST", body: JSON.stringify(data) }); closeModal(); toast("Team member added."); renderUsers(); }
      catch (error) { toast(error.message, true); }
    });
  }
  async function resetPin(id) {
    const pin = prompt("Enter a new temporary PIN (4–6 digits):");
    if (pin === null) return;
    try { await api(`/api/users/${id}/reset-pin`, { method: "POST", body: JSON.stringify({ pin }) }); toast("PIN reset successfully."); }
    catch (error) { toast(error.message, true); }
  }
  async function toggleUser(id, active) {
    try { await api(`/api/users/${id}`, { method: "PATCH", body: JSON.stringify({ active }) }); toast(`User ${active ? "reactivated" : "deactivated"}.`); renderUsers(); }
    catch (error) { toast(error.message, true); }
  }
  async function deleteUser(id) {
    if (!confirm("Remove this user? Their sales history will be preserved.")) return;
    try { await api(`/api/users/${id}`, { method: "DELETE" }); toast("User removed."); renderUsers(); }
    catch (error) { toast(error.message, true); }
  }
  async function renderSettings() {
    const root = document.getElementById("page-content");
    const settings = await api("/api/settings");
    state.settings = settings;
    root.innerHTML = `${pageHead("Settings","Configure your business details, receipts, and data protection.")}
      <div class="grid dashboard-grid"><section class="card"><div class="card-head"><h2>Business profile</h2></div>
        <form id="settings-form" class="form-grid">
          <div class="field span-2"><label>Business name</label><input name="business_name" required maxlength="100" value="${escapeHtml(settings.business_name)}"></div>
          <div class="field"><label>Currency code</label><input name="currency" required maxlength="8" value="${escapeHtml(settings.currency)}"></div>
          <div class="field"><label>Default tax rate (%)</label><input name="default_tax_rate" type="number" min="0" max="100" step="0.01" value="${escapeHtml(settings.default_tax_rate)}"></div>
          <div class="field span-2"><label>Receipt footer message</label><textarea name="receipt_footer" maxlength="240">${escapeHtml(settings.receipt_footer)}</textarea></div>
          <div class="field span-2"><label>Auto logout after inactivity (minutes)</label><input name="auto_logout_minutes" type="number" min="5" max="240" value="${escapeHtml(settings.auto_logout_minutes)}"></div>
          <div class="span-2 form-actions"><button class="button primary">Save settings</button></div>
        </form>
      </section>
      <section class="card"><div class="card-head"><h2>Backup & account</h2></div><p class="subtitle">Keep a copy of your business data somewhere safe.</p>
        <div class="notice">Your backup includes product, sales, inventory, and team records. Store it somewhere private.</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="button primary" data-action="download-backup">↓ Download backup</button>
        <button class="button" data-action="restore-backup">↑ Restore backup</button></div>
        <hr style="border:0;border-top:1px solid var(--line);margin:24px 0">
        <h3>Change your PIN</h3><button class="button" data-action="change-pin">Update PIN</button>
        <p class="form-note" style="margin-top:14px">PINs are hashed before they are stored. Never share a PIN with another team member.</p>
      </section></div>`;
    root.querySelector("#settings-form").addEventListener("submit", saveSettings);
    root.querySelector("[data-action='download-backup']").addEventListener("click", downloadBackup);
    root.querySelector("[data-action='restore-backup']").addEventListener("click", restoreBackup);
    root.querySelector("[data-action='change-pin']").addEventListener("click", changePin);
  }
  async function saveSettings(event) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    try {
      state.settings = await api("/api/settings", { method: "PATCH", body: JSON.stringify(data) });
      toast("Settings saved."); renderShell();
    } catch (error) { toast(error.message, true); }
  }
  async function downloadBackup() {
    try {
      const response = await api("/api/backup");
      const blob = await response.blob();
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `inventory-backup-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      toast("Backup downloaded.");
    } catch (error) { toast(error.message, true); }
  }
  function restoreBackup() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.onchange = async () => {
      const file = input.files[0];
      if (!file) return;
      try {
        const backup = JSON.parse(await file.text());
        if (!confirm("Restore this backup? This replaces all current business data. This cannot be undone.")) return;
        await api("/api/restore", { method: "POST", body: JSON.stringify(backup) });
        sessionStorage.removeItem("counterpoint_token");
        state.token = "";
        state.user = null;
        toast("Backup restored. Sign in with an account from that backup.");
        renderAuth(false);
      } catch (error) { toast(error.message, true); }
    };
    input.click();
  }
  function changePin() {
    showModal("Change your PIN", `<form id="pin-form" class="form-grid"><div class="field span-2"><label>Current PIN</label><input name="currentPin" type="password" inputmode="numeric" pattern="[0-9]{4,6}" required></div><div class="field"><label>New PIN</label><input name="newPin" type="password" inputmode="numeric" pattern="[0-9]{4,6}" required></div><div class="field"><label>Confirm new PIN</label><input name="confirmPin" type="password" inputmode="numeric" pattern="[0-9]{4,6}" required></div><div class="span-2 form-actions"><button type="button" class="button" data-close>Cancel</button><button class="button primary">Update PIN</button></div></form>`, false);
    document.getElementById("pin-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(event.currentTarget));
      if (data.newPin !== data.confirmPin) return toast("New PINs do not match.", true);
      try { await api("/api/auth/change-pin", { method: "POST", body: JSON.stringify(data) }); closeModal(); toast("PIN changed."); }
      catch (error) { toast(error.message, true); }
    });
  }

  function showModal(title, content, wide = false) {
    const root = document.getElementById("modal-root");
    root.innerHTML = `<div class="modal-backdrop" data-backdrop><section class="modal ${wide ? "wide" : ""}" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}"><div class="modal-head"><div><h2>${escapeHtml(title)}</h2></div><button class="close-button" data-close aria-label="Close dialog">×</button></div>${content}</section></div>`;
    root.querySelectorAll("[data-close]").forEach((button) => button.addEventListener("click", closeModal));
    root.querySelector("[data-backdrop]").addEventListener("click", (event) => { if (event.target.dataset.backdrop !== undefined) closeModal(); });
  }
  function closeModal() {
    scannerControls?.stop();
    scannerControls = null;
    document.getElementById("modal-root").innerHTML = "";
  }
  async function openCameraScan() {
    if (!window.ZXingBrowser?.BrowserMultiFormatReader) return toast("Camera scanning is unavailable. Use a USB barcode scanner or enter the barcode.", true);
    showModal("Scan a barcode", '<video id="scanner-video" style="width:100%;max-height:55vh;border-radius:9px;background:#111" autoplay muted playsinline></video><p class="form-note" style="margin-top:12px">Allow camera access when prompted. Camera scanning requires a secure connection (HTTPS) or localhost.</p>');
    try {
      const reader = new window.ZXingBrowser.BrowserMultiFormatReader();
      scannerControls = await reader.decodeFromVideoDevice(undefined, document.getElementById("scanner-video"), async (result) => {
        if (!result) return;
        const code = result.getText();
        closeModal();
        const input = document.getElementById("barcode-input");
        if (input) input.value = code;
        await scanOrSearch(code);
      });
    } catch (error) {
      closeModal();
      toast(`Could not start camera: ${error.message}`, true);
    }
  }
  let inactivityTimer;
  function resetInactivity() {
    clearTimeout(inactivityTimer);
    if (!state.user) return;
    const minutes = Math.min(240, Math.max(5, Number(state.settings.auto_logout_minutes) || 30));
    inactivityTimer = setTimeout(() => logout(), minutes * 60 * 1000);
  }
  ["pointerdown", "keydown", "touchstart"].forEach((event) => document.addEventListener(event, resetInactivity, { passive: true }));
  document.addEventListener("click", async (event) => {
    const scanner = event.target.closest("[data-scanner]");
    if (scanner) await scanOrSearch(scanner.dataset.scanner);
  });

  // Camera scanning can be added without affecting USB scanners; this browser build
  // keeps the scanner input as the always-available counter fallback.
  boot().catch((error) => {
    app.innerHTML = `<main class="page"><div class="card empty"><div class="empty-icon">!</div><h1>Could not open your workspace</h1><p>${escapeHtml(error.message)}</p><button class="button" onclick="location.reload()">Try again</button></div></main>`;
  });
})();
