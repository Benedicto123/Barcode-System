<?php
declare(strict_types=1);

require_once __DIR__ . '/config.php';

header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, Authorization');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

function respond(array $data, int $status = 200): never
{
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_SLASHES);
    exit;
}

function body(): array
{
    $data = json_decode(file_get_contents('php://input') ?: '', true);
    if (!is_array($data)) {
        respond(['error' => 'Request body must be valid JSON.'], 400);
    }
    return $data;
}

function requireMethod(string $method): void
{
    if ($_SERVER['REQUEST_METHOD'] !== $method) {
        header('Allow: ' . $method . ', OPTIONS');
        respond(['error' => 'Method not allowed.'], 405);
    }
}

function currentUser(PDO $db): array
{
    $header = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
    if (!preg_match('/^Bearer\s+([a-f0-9]{64})$/i', $header, $matches)) {
        respond(['error' => 'Authentication required.'], 401);
    }

    $query = $db->prepare(
        'SELECT u.id, u.name, u.role FROM api_tokens t
         JOIN users u ON u.id = t.user_id
         WHERE t.token_hash = ? AND t.expires_at > UTC_TIMESTAMP() AND u.active = 1'
    );
    $query->execute([hash('sha256', $matches[1])]);
    $user = $query->fetch();
    if (!$user) {
        respond(['error' => 'Session expired. Please sign in again.'], 401);
    }
    return $user;
}

function issueToken(PDO $db, int $userId): string
{
    $token = bin2hex(random_bytes(32));
    $query = $db->prepare(
        'INSERT INTO api_tokens (user_id, token_hash, expires_at) VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 30 DAY))'
    );
    $query->execute([$userId, hash('sha256', $token)]);
    return $token;
}

function publicUser(array $user): array
{
    return [
        'id' => (int)$user['id'],
        'name' => $user['name'],
        'role' => $user['role'],
    ];
}

try {
    $db = database();
    $action = $_GET['action'] ?? '';

    if ($action === 'status') {
        requireMethod('GET');
        $count = (int)$db->query('SELECT COUNT(*) FROM users')->fetchColumn();
        respond(['ok' => true, 'initialized' => $count > 0]);
    }

    if ($action === 'setup') {
        requireMethod('POST');
        $data = body();
        $name = trim((string)($data['name'] ?? ''));
        $pinHash = (string)($data['pin_hash'] ?? '');
        if ($name === '' || !preg_match('/^[a-f0-9]{64}$/i', $pinHash)) {
            respond(['error' => 'A name and valid PIN hash are required.'], 422);
        }

        $db->beginTransaction();
        if ((int)$db->query('SELECT COUNT(*) FROM users')->fetchColumn() > 0) {
            $db->rollBack();
            respond(['error' => 'Setup is already complete.'], 409);
        }
        $create = $db->prepare(
            "INSERT INTO users (name, pin_hash, role, created_at) VALUES (?, ?, 'owner', UTC_TIMESTAMP())"
        );
        $create->execute([$name, strtolower($pinHash)]);
        $id = (int)$db->lastInsertId();
        $token = issueToken($db, $id);
        $db->commit();
        respond(['user' => ['id' => $id, 'name' => $name, 'role' => 'owner'], 'token' => $token], 201);
    }

    if ($action === 'login') {
        requireMethod('POST');
        $pinHash = (string)(body()['pin_hash'] ?? '');
        if (!preg_match('/^[a-f0-9]{64}$/i', $pinHash)) {
            respond(['error' => 'Invalid PIN.'], 401);
        }
        $query = $db->prepare(
            'SELECT id, name, role FROM users WHERE pin_hash = ? AND active = 1 LIMIT 1'
        );
        $query->execute([strtolower($pinHash)]);
        $user = $query->fetch();
        if (!$user) {
            respond(['error' => 'Incorrect PIN.'], 401);
        }
        respond(['user' => publicUser($user), 'token' => issueToken($db, (int)$user['id'])]);
    }

    $user = currentUser($db);

    if ($action === 'products') {
        if ($_SERVER['REQUEST_METHOD'] === 'GET') {
            respond(['products' => $db->query(
                'SELECT id, barcode, name, price_cents, tax_rate, stock_qty
                 FROM products WHERE active = 1 ORDER BY name'
            )->fetchAll()]);
        }
        requireMethod('POST');
        if (!in_array($user['role'], ['owner', 'admin'], true)) {
            respond(['error' => 'Your role cannot manage products.'], 403);
        }
        $data = body();
        $name = trim((string)($data['name'] ?? ''));
        $barcode = trim((string)($data['barcode'] ?? ''));
        $price = filter_var($data['price_cents'] ?? null, FILTER_VALIDATE_INT);
        $tax = filter_var($data['tax_rate'] ?? 0, FILTER_VALIDATE_INT);
        $stock = filter_var($data['stock_qty'] ?? 0, FILTER_VALIDATE_INT);
        if ($name === '' || $barcode === '' || $price === false || $price < 0 ||
            $tax === false || $tax < 0 || $tax > 100 || $stock === false || $stock < 0) {
            respond(['error' => 'Product details are invalid.'], 422);
        }
        $insert = $db->prepare(
            'INSERT INTO products (barcode, name, price_cents, tax_rate, stock_qty, created_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())'
        );
        $insert->execute([$barcode, $name, $price, $tax, $stock, $user['id']]);
        respond(['id' => (int)$db->lastInsertId()], 201);
    }

    if ($action === 'product') {
        requireMethod('GET');
        $barcode = trim((string)($_GET['barcode'] ?? ''));
        $query = $db->prepare(
            'SELECT id, barcode, name, price_cents, tax_rate, stock_qty
             FROM products WHERE barcode = ? AND active = 1 LIMIT 1'
        );
        $query->execute([$barcode]);
        respond(['product' => $query->fetch() ?: null]);
    }

    if ($action === 'sales') {
        requireMethod('POST');
        $data = body();
        $items = $data['items'] ?? null;
        $discount = filter_var($data['discount_cents'] ?? 0, FILTER_VALIDATE_INT);
        $payment = (string)($data['payment_method'] ?? '');
        if (!is_array($items) || count($items) === 0 || $discount === false || $discount < 0 ||
            !in_array($payment, ['cash'], true)) {
            respond(['error' => 'Sale details are invalid.'], 422);
        }

        $db->beginTransaction();
        $subtotal = 0;
        $taxTotal = 0;
        $validated = [];
        $productQuery = $db->prepare(
            'SELECT id, price_cents, tax_rate, stock_qty FROM products WHERE id = ? AND active = 1 FOR UPDATE'
        );
        foreach ($items as $item) {
            $productId = filter_var($item['product_id'] ?? null, FILTER_VALIDATE_INT);
            $qty = filter_var($item['qty'] ?? null, FILTER_VALIDATE_INT);
            if ($productId === false || $productId < 1 || $qty === false || $qty < 1) {
                $db->rollBack();
                respond(['error' => 'Sale item is invalid.'], 422);
            }
            $productQuery->execute([$productId]);
            $product = $productQuery->fetch();
            if (!$product || (int)$product['stock_qty'] < $qty) {
                $db->rollBack();
                respond(['error' => 'A product is unavailable or has insufficient stock.'], 409);
            }
            $lineTotal = (int)$product['price_cents'] * $qty;
            $lineTax = (int)floor($lineTotal * (int)$product['tax_rate'] / 100);
            $subtotal += $lineTotal;
            $taxTotal += $lineTax;
            $validated[] = ['product' => $product, 'qty' => $qty, 'line_total' => $lineTotal];
        }
        $total = max(0, $subtotal + $taxTotal - $discount);
        $sale = $db->prepare(
            'INSERT INTO sales (cashier_id, subtotal_cents, tax_cents, discount_cents, total_cents, payment_method, created_at)
             VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())'
        );
        $sale->execute([$user['id'], $subtotal, $taxTotal, $discount, $total, $payment]);
        $saleId = (int)$db->lastInsertId();
        $saleItem = $db->prepare(
            'INSERT INTO sale_items (sale_id, product_id, qty, unit_price_cents, line_total_cents) VALUES (?, ?, ?, ?, ?)'
        );
        $updateStock = $db->prepare('UPDATE products SET stock_qty = stock_qty - ? WHERE id = ?');
        foreach ($validated as $item) {
            $product = $item['product'];
            $saleItem->execute([$saleId, $product['id'], $item['qty'], $product['price_cents'], $item['line_total']]);
            $updateStock->execute([$item['qty'], $product['id']]);
        }
        $audit = $db->prepare(
            "INSERT INTO audit_log (user_id, action, details, created_at) VALUES (?, 'sale.completed', ?, UTC_TIMESTAMP())"
        );
        $audit->execute([$user['id'], json_encode(['saleId' => $saleId, 'total' => $total])]);
        $db->commit();
        respond(['subtotal' => $subtotal, 'tax' => $taxTotal, 'total' => $total], 201);
    }

    respond(['error' => 'Unknown API action.'], 404);
} catch (Throwable $error) {
    if (isset($db) && $db instanceof PDO && $db->inTransaction()) {
        $db->rollBack();
    }
    error_log($error->__toString());
    respond(['error' => 'Database request failed. Check the API and database configuration.'], 500);
}
