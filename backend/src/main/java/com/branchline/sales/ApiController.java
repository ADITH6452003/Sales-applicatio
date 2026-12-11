package com.branchline.sales;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.EmptyResultDataAccessException;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.http.ResponseCookie;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.support.GeneratedKeyHolder;
import org.springframework.jdbc.support.KeyHolder;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api")
@Tag(name = "Branchline Sales API")
public class ApiController {
    private static final Set<String> PAYMENT_METHODS = Set.of("cash", "bank_transfer", "card");
    private static final Set<String> ROLES = Set.of("admin", "manager", "sales");
    private static final String COOKIE_NAME = "branchline_session";

    private final JdbcTemplate jdbc;
    private final JwtService jwtService;
    private final org.springframework.security.crypto.password.PasswordEncoder passwordEncoder;
    private final AssistantClient assistant;
    private final boolean secureCookie;

    public ApiController(
            JdbcTemplate jdbc,
            JwtService jwtService,
            org.springframework.security.crypto.password.PasswordEncoder passwordEncoder,
            AssistantClient assistant,
            @Value("${server.servlet.session.cookie.secure:false}") boolean secureCookie) {
        this.jdbc = jdbc;
        this.jwtService = jwtService;
        this.passwordEncoder = passwordEncoder;
        this.assistant = assistant;
        this.secureCookie = secureCookie;
    }

    @GetMapping("/health")
    @Operation(summary = "Check API and database health")
    public Map<String, String> health() {
        jdbc.queryForObject("SELECT 1", Integer.class);
        return Map.of("status", "ok", "database", "connected");
    }

    @PostMapping("/auth/login")
    @Operation(summary = "Sign in and set the HttpOnly JWT session cookie")
    public Map<String, Object> login(@RequestBody Map<String, Object> body, HttpServletResponse response) {
        String email = string(body.get("email")).trim().toLowerCase();
        String password = string(body.get("password"));
        if (email.isBlank() || password.isBlank() || password.length() > 200) {
            throw ApiException.badRequest("Enter your email and password.");
        }
        Map<String, Object> row;
        try {
            row = jdbc.queryForMap(
                    "SELECT id, name, email, password_hash AS passwordHash, role, active FROM users WHERE email = ? LIMIT 1",
                    email);
        } catch (EmptyResultDataAccessException exception) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "Email or password is incorrect.");
        }
        if (!isTrue(row.get("active")) || !passwordEncoder.matches(password, string(row.get("passwordHash")))) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "Email or password is incorrect.");
        }
        long userId = number(row.get("id"));
        List<Map<String, Object>> branches = userBranches(userId);
        List<Long> branchIds = branches.stream().map(branch -> number(branch.get("id"))).toList();
        AppPrincipal principal = new AppPrincipal(
                userId, string(row.get("name")), email, string(row.get("role")), branchIds);
        ResponseCookie cookie = ResponseCookie.from(COOKIE_NAME, jwtService.issue(principal))
                .httpOnly(true).secure(secureCookie).sameSite("Strict").path("/").maxAge(28800).build();
        response.addHeader(HttpHeaders.SET_COOKIE, cookie.toString());
        return Map.of("user", userMap(principal, branches));
    }

    @PostMapping("/auth/logout")
    @Operation(summary = "Clear the current session cookie")
    public void logout(HttpServletResponse response) {
        ResponseCookie cookie = ResponseCookie.from(COOKIE_NAME, "")
                .httpOnly(true).secure(secureCookie).sameSite("Strict").path("/").maxAge(0).build();
        response.addHeader(HttpHeaders.SET_COOKIE, cookie.toString());
        response.setStatus(HttpServletResponse.SC_NO_CONTENT);
    }

    @GetMapping("/auth/me")
    public Map<String, Object> currentUser(HttpServletRequest request) {
        AppPrincipal principal = principal(request);
        return Map.of("user", userMap(principal, userBranches(principal.id())));
    }

    @GetMapping("/assistant/status")
    public Map<String, Object> assistantStatus() {
        return assistant.status();
    }

    @PostMapping("/assistant/navigation")
    @Operation(summary = "Ask the internal FastAPI navigation assistant")
    public Map<String, Object> navigate(@RequestBody Map<String, Object> body) {
        String message = string(body.get("message")).trim();
        if (message.isBlank() || message.length() > 500) {
            throw ApiException.badRequest("Enter a navigation question of 1–500 characters.");
        }
        return assistant.navigate(message);
    }

    @GetMapping("/branches")
    public Map<String, Object> branches(HttpServletRequest request) {
        AppPrincipal principal = principal(request);
        return Map.of("branches", principal.isAdmin()
                ? jdbc.queryForList("SELECT id, code, name, city, timezone FROM branches WHERE active = TRUE ORDER BY name")
                : userBranches(principal.id()));
    }

    @GetMapping("/products")
    public Map<String, Object> products() {
        return Map.of("products", jdbc.queryForList(
                "SELECT id, sku, name, category, unit_price AS unitPrice FROM products WHERE active = TRUE ORDER BY category, name"));
    }

    @GetMapping("/dashboard")
    public Map<String, Object> dashboard(
            @RequestParam(required = false) Long branchId, HttpServletRequest request) {
        AppPrincipal principal = principal(request);
        Scope scope = scope(principal, branchId, "b");
        List<Object> params = new ArrayList<>(scope.params());
        String where = scope.sql();
        Map<String, Object> summary = jdbc.queryForMap(
                """
                SELECT COALESCE(SUM(ss.salesCount), 0) AS salesCount,
                  COALESCE(SUM(ss.grossSales), 0) AS grossSales,
                  COALESCE(SUM(pp.collected), 0) AS collected,
                  COALESCE(SUM(pp.pendingPayments), 0) AS pendingPayments,
                  COALESCE(SUM(ss.todaySales), 0) AS todaySales
                FROM branches b
                LEFT JOIN (
                  SELECT branch_id, COUNT(*) AS salesCount, SUM(total) AS grossSales,
                    SUM(CASE WHEN created_at >= CURRENT_DATE() THEN total ELSE 0 END) AS todaySales
                  FROM sales WHERE status <> 'void' GROUP BY branch_id
                ) ss ON ss.branch_id = b.id
                LEFT JOIN (
                  SELECT s.branch_id,
                    SUM(CASE WHEN p.status = 'succeeded' THEN p.amount ELSE 0 END) AS collected,
                    SUM(CASE WHEN p.status = 'pending' THEN p.amount ELSE 0 END) AS pendingPayments
                  FROM sales s JOIN payments p ON p.sale_id = s.id
                  WHERE s.status <> 'void' GROUP BY s.branch_id
                ) pp ON pp.branch_id = b.id
                WHERE b.active = TRUE
                """ + where,
                params.toArray());
        List<Map<String, Object>> branchRows = jdbc.queryForList(
                """
                SELECT b.id, b.code, b.name, b.city,
                  COALESCE(ss.salesCount, 0) AS salesCount,
                  COALESCE(ss.grossSales, 0) AS grossSales,
                  COALESCE(pp.collected, 0) AS collected
                FROM branches b
                LEFT JOIN (
                  SELECT branch_id, COUNT(*) AS salesCount, SUM(total) AS grossSales
                  FROM sales WHERE status <> 'void' GROUP BY branch_id
                ) ss ON ss.branch_id = b.id
                LEFT JOIN (
                  SELECT s.branch_id, SUM(CASE WHEN p.status = 'succeeded' THEN p.amount ELSE 0 END) AS collected
                  FROM sales s JOIN payments p ON p.sale_id = s.id
                  WHERE s.status <> 'void' GROUP BY s.branch_id
                ) pp ON pp.branch_id = b.id
                WHERE b.active = TRUE
                """ + where + " ORDER BY grossSales DESC",
                params.toArray());
        List<Map<String, Object>> recent = jdbc.queryForList(
                """
                SELECT s.id, s.invoice_number AS invoiceNumber, s.customer_name AS customerName,
                  s.total, s.currency, s.created_at AS createdAt, b.name AS branchName,
                  COALESCE(SUM(CASE WHEN p.status = 'succeeded' THEN p.amount ELSE 0 END), 0) AS collected,
                  COALESCE(SUM(CASE WHEN p.status = 'pending' THEN p.amount ELSE 0 END), 0) AS pending
                FROM sales s JOIN branches b ON b.id = s.branch_id
                LEFT JOIN payments p ON p.sale_id = s.id
                WHERE s.status <> 'void'
                """ + scopeForSale(scope) + " GROUP BY s.id ORDER BY s.created_at DESC LIMIT 8",
                params.toArray());
        List<Map<String, Object>> methods = jdbc.queryForList(
                """
                SELECT p.method, COALESCE(SUM(p.amount), 0) AS amount
                FROM payments p JOIN sales s ON s.id = p.sale_id
                JOIN branches b ON b.id = s.branch_id
                WHERE p.status = 'succeeded' AND s.status <> 'void'
                """ + where + " GROUP BY p.method",
                params.toArray());
        return Map.of("summary", summary, "branches", branchRows, "recentSales", recent, "paymentMethods", methods);
    }

    @GetMapping("/sales")
    public Map<String, Object> sales(
            @RequestParam(required = false) Long branchId,
            @RequestParam(required = false) String search,
            HttpServletRequest request) {
        AppPrincipal principal = principal(request);
        Scope scope = scope(principal, branchId, "b");
        String term = search == null ? "" : search.trim();
        if (term.length() > 100) term = term.substring(0, 100);
        String searchSql = term.isBlank() ? "" : " AND (s.invoice_number LIKE ? OR s.customer_name LIKE ?)";
        List<Object> params = new ArrayList<>(scope.params());
        if (!term.isBlank()) {
            params.add("%" + term + "%");
            params.add("%" + term + "%");
        }
        List<Map<String, Object>> rows = jdbc.queryForList(
                """
                SELECT s.id, s.invoice_number AS invoiceNumber, s.customer_name AS customerName,
                  s.customer_email AS customerEmail, s.total, s.currency, s.status,
                  s.created_at AS createdAt, b.id AS branchId, b.name AS branchName,
                  COALESCE(SUM(CASE WHEN p.status = 'succeeded' THEN p.amount ELSE 0 END), 0) AS collected,
                  COALESCE(SUM(CASE WHEN p.status = 'pending' THEN p.amount ELSE 0 END), 0) AS pending
                FROM sales s JOIN branches b ON b.id = s.branch_id
                LEFT JOIN payments p ON p.sale_id = s.id
                WHERE 1 = 1
                """ + scope.sql() + searchSql + " GROUP BY s.id ORDER BY s.created_at DESC LIMIT 100",
                params.toArray());
        return Map.of("sales", rows);
    }

    @GetMapping("/payments")
    public Map<String, Object> payments(@RequestParam(required = false) Long branchId, HttpServletRequest request) {
        AppPrincipal principal = principal(request);
        Scope scope = scope(principal, branchId, "b");
        List<Map<String, Object>> rows = jdbc.queryForList(
                """
                SELECT p.id, p.sale_id AS saleId, p.method, p.status, p.amount, p.currency,
                  p.reference, p.created_at AS createdAt, s.invoice_number AS invoiceNumber,
                  s.customer_name AS customerName, b.name AS branchName
                FROM payments p JOIN sales s ON s.id = p.sale_id
                JOIN branches b ON b.id = s.branch_id
                WHERE s.status <> 'void'
                """ + scope.sql() + " ORDER BY p.created_at DESC LIMIT 200",
                scope.params().toArray());
        return Map.of("payments", rows);
    }

    @GetMapping("/sales/{id}")
    public Map<String, Object> saleDetail(@PathVariable long id, HttpServletRequest request) {
        AppPrincipal principal = principal(request);
        Map<String, Object> sale = one(
                """
                SELECT s.id, s.branch_id AS branchId, s.invoice_number AS invoiceNumber,
                  s.customer_name AS customerName, s.customer_email AS customerEmail,
                  s.status, s.currency, s.subtotal, s.tax_total AS taxTotal, s.total,
                  s.created_at AS createdAt, b.name AS branchName
                FROM sales s JOIN branches b ON b.id = s.branch_id WHERE s.id = ?
                """, id);
        requireBranch(principal, number(sale.get("branchId")));
        List<Map<String, Object>> items = jdbc.queryForList(
                """
                SELECT sku_snapshot AS sku, name_snapshot AS name, quantity,
                  unit_price AS unitPrice, line_total AS lineTotal
                FROM sale_items WHERE sale_id = ? ORDER BY id
                """, id);
        List<Map<String, Object>> paymentRows = jdbc.queryForList(
                """
                SELECT id, method, status, amount, currency, reference, created_at AS createdAt
                FROM payments WHERE sale_id = ? ORDER BY id DESC
                """, id);
        List<Map<String, Object>> refunds = jdbc.queryForList(
                """
                SELECT r.id, r.amount, r.reason, r.status, r.created_at AS createdAt, p.method
                FROM refund_requests r JOIN payments p ON p.id = r.payment_id
                WHERE p.sale_id = ? ORDER BY r.id DESC
                """, id);
        return Map.of("sale", sale, "items", items, "payments", paymentRows, "refunds", refunds);
    }

    @PostMapping("/sales")
    @Transactional
    @Operation(summary = "Create a confirmed sale and invoice")
    public ResponseEntity<Map<String, Object>> createSale(
            @RequestHeader(value = "Idempotency-Key", required = false) String idempotencyKey,
            @RequestBody Map<String, Object> body,
            HttpServletRequest request) {
        AppPrincipal principal = principal(request);
        requireRole(principal, "admin", "manager", "sales");
        validateIdempotencyKey(idempotencyKey);
        long branchId = positiveLong(body.get("branchId"), "Choose a valid branch.");
        requireBranch(principal, branchId);
        String customerName = string(body.get("customerName")).trim();
        if (customerName.isBlank()) throw ApiException.badRequest("Enter a customer name.");
        if (customerName.length() > 160) customerName = customerName.substring(0, 160);
        String email = string(body.get("customerEmail")).trim().toLowerCase();
        if (!email.isBlank() && !email.matches("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")) {
            throw ApiException.badRequest("Enter a valid customer email address.");
        }
        if (email.length() > 190) email = email.substring(0, 190);
        Object rawItems = body.get("items");
        if (!(rawItems instanceof List<?> entries) || entries.isEmpty() || entries.size() > 30) {
            throw ApiException.badRequest("Enter a customer name and at least one product.");
        }
        Map<Long, Integer> quantities = new LinkedHashMap<>();
        for (Object value : entries) {
            if (!(value instanceof Map<?, ?> entry)) throw ApiException.badRequest("Each product line must be an object.");
            long productId = positiveLong(entry.get("productId"), "Products must have a valid ID.");
            long quantityValue = positiveLong(entry.get("quantity"), "Product quantities must be positive whole numbers.");
            if (quantityValue > 99) throw ApiException.badRequest("A product quantity cannot exceed 99.");
            int totalQuantity = quantities.getOrDefault(productId, 0) + (int) quantityValue;
            if (totalQuantity > 99) throw ApiException.badRequest("A product quantity cannot exceed 99.");
            quantities.put(productId, totalQuantity);
        }

        List<Object> productParams = new ArrayList<>(quantities.keySet());
        String marks = String.join(",", productParams.stream().map(ignored -> "?").toList());
        List<Map<String, Object>> products = jdbc.queryForList(
                "SELECT id, sku, name, unit_price AS unitPrice FROM products WHERE active = TRUE AND id IN (" + marks + ")",
                productParams.toArray());
        if (products.size() != quantities.size()) throw ApiException.badRequest("One or more selected products are unavailable.");

        BigDecimal subtotal = BigDecimal.ZERO.setScale(2);
        List<Map<String, Object>> lines = new ArrayList<>();
        for (Map<String, Object> product : products) {
            int quantity = quantities.get(number(product.get("id")));
            BigDecimal price = decimal(product.get("unitPrice"));
            BigDecimal lineTotal = price.multiply(BigDecimal.valueOf(quantity)).setScale(2, RoundingMode.HALF_UP);
            subtotal = subtotal.add(lineTotal);
            lines.add(Map.of(
                    "productId", product.get("id"), "sku", product.get("sku"),
                    "name", product.get("name"), "quantity", quantity,
                    "price", price, "lineTotal", lineTotal));
        }

        Map<String, Object> payment = optionalMap(body.get("payment"));
        String method = null;
        BigDecimal paymentAmount = null;
        String paymentState = null;
        String reference = null;
        if (payment != null) {
            method = string(payment.get("method"));
            paymentAmount = parseMoney(payment.get("amount"));
            paymentState = paymentStatus(method);
            if (paymentAmount.compareTo(subtotal) > 0) throw ApiException.badRequest("Payment cannot exceed the sale total.");
            reference = truncate(string(payment.get("reference")).trim(), 120);
        }

        List<Map<String, Object>> duplicate = jdbc.queryForList(
                """
                SELECT id, branch_id AS branchId, invoice_number AS invoiceNumber, total, currency
                FROM sales WHERE created_by = ? AND idempotency_key = ?
                """, principal.id(), idempotencyKey);
        if (!duplicate.isEmpty()) {
            requireBranch(principal, number(duplicate.getFirst().get("branchId")));
            return ResponseEntity.ok(createSaleResponse(duplicate.getFirst()));
        }
        Map<String, Object> branch = one("SELECT code FROM branches WHERE id = ? AND active = TRUE FOR UPDATE", branchId);
        String invoice = "INV-" + branch.get("code") + "-" +
                LocalDate.now(ZoneOffset.UTC).toString().replace("-", "") + "-" +
                UUID.randomUUID().toString().substring(0, 6).toUpperCase();
        KeyHolder keyHolder = new GeneratedKeyHolder();
        String finalCustomerName = customerName;
        String finalEmail = email.isBlank() ? null : email;
        String finalInvoice = invoice;
        BigDecimal finalSubtotal = subtotal;
        jdbc.update(connection -> {
            var statement = connection.prepareStatement(
                    """
                    INSERT INTO sales
                      (branch_id, invoice_number, customer_name, customer_email, status, currency,
                       subtotal, tax_total, total, created_by, idempotency_key)
                    VALUES (?, ?, ?, ?, 'confirmed', 'USD', ?, 0, ?, ?, ?)
                    """, new String[]{"id"});
            statement.setLong(1, branchId);
            statement.setString(2, finalInvoice);
            statement.setString(3, finalCustomerName);
            statement.setString(4, finalEmail);
            statement.setBigDecimal(5, finalSubtotal);
            statement.setBigDecimal(6, finalSubtotal);
            statement.setLong(7, principal.id());
            statement.setString(8, idempotencyKey);
            return statement;
        }, keyHolder);
        long saleId = keyHolder.getKey().longValue();
        for (Map<String, Object> line : lines) {
            jdbc.update(
                    """
                    INSERT INTO sale_items
                      (sale_id, product_id, sku_snapshot, name_snapshot, quantity, unit_price, line_total)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    saleId, line.get("productId"), line.get("sku"), line.get("name"),
                    line.get("quantity"), line.get("price"), line.get("lineTotal"));
        }
        if (payment != null) {
            jdbc.update(
                    """
                    INSERT INTO payments (sale_id, method, status, amount, currency, reference, recorded_by)
                    VALUES (?, ?, ?, ?, 'USD', ?, ?)
                    """,
                    saleId, method, paymentState, paymentAmount, reference, principal.id());
        }
        jdbc.update(
                "INSERT INTO notifications (branch_id, type, title, message) VALUES (?, 'sale.created', 'New sale recorded', ?)",
                branchId, invoice + " · " + customerName + " · $" + subtotal);
        audit(principal, branchId, "sale.created", "sale", saleId,
                Map.of("invoiceNumber", invoice, "total", subtotal, "currency", "USD",
                        "paymentMethod", method == null ? "" : method));
        return ResponseEntity.status(HttpStatus.CREATED).body(Map.of(
                "id", saleId, "invoiceNumber", invoice, "total", subtotal, "currency", "USD"));
    }

    @PostMapping("/sales/{id}/payments")
    @Transactional
    public ResponseEntity<Map<String, Object>> recordPayment(
            @PathVariable long id,
            @RequestHeader(value = "Idempotency-Key", required = false) String idempotencyKey,
            @RequestBody Map<String, Object> body,
            HttpServletRequest request) {
        AppPrincipal principal = principal(request);
        validateIdempotencyKey(idempotencyKey);
        List<Map<String, Object>> prior = jdbc.queryForList(
                "SELECT id, sale_id AS saleId, amount, status FROM payments WHERE recorded_by = ? AND idempotency_key = ?",
                principal.id(), idempotencyKey);
        if (!prior.isEmpty()) {
            Map<String, Object> old = prior.getFirst();
            Map<String, Object> priorSale = one("SELECT branch_id AS branchId FROM sales WHERE id = ?", old.get("saleId"));
            requireBranch(principal, number(priorSale.get("branchId")));
            return ResponseEntity.ok(paymentResponse(old));
        }
        Map<String, Object> sale = one(
                "SELECT id, branch_id AS branchId, total, status FROM sales WHERE id = ? FOR UPDATE", id);
        long branchId = number(sale.get("branchId"));
        requireBranch(principal, branchId);
        if ("void".equals(sale.get("status"))) throw ApiException.conflict("Payments cannot be added to a void sale.");
        BigDecimal amount = parseMoney(body.get("amount"));
        String method = string(body.get("method"));
        String status = paymentStatus(method);
        String reference = truncate(string(body.get("reference")).trim(), 120);
        BigDecimal reserved = jdbc.queryForObject(
                """
                SELECT COALESCE(SUM(CASE WHEN status IN ('succeeded', 'pending') THEN amount ELSE 0 END), 0)
                FROM payments WHERE sale_id = ?
                """, BigDecimal.class, id);
        if (amount.compareTo(decimal(sale.get("total")).subtract(reserved)) > 0) {
            throw ApiException.conflict("Payment exceeds the remaining amount due.");
        }
        KeyHolder key = new GeneratedKeyHolder();
        jdbc.update(connection -> {
            var statement = connection.prepareStatement(
                    """
                    INSERT INTO payments (sale_id, method, status, amount, currency, reference, recorded_by, idempotency_key)
                    VALUES (?, ?, ?, ?, 'USD', ?, ?, ?)
                    """, new String[]{"id"});
            statement.setLong(1, id);
            statement.setString(2, method);
            statement.setString(3, status);
            statement.setBigDecimal(4, amount);
            statement.setString(5, reference.isBlank() ? null : reference);
            statement.setLong(6, principal.id());
            statement.setString(7, idempotencyKey);
            return statement;
        }, key);
        long paymentId = key.getKey().longValue();
        jdbc.update(
                "INSERT INTO notifications (branch_id, type, title, message) VALUES (?, ?, ?, ?)",
                branchId, status.equals("succeeded") ? "payment.succeeded" : "payment.pending",
                status.equals("succeeded") ? "Payment recorded" : "Payment needs confirmation",
                amount + " USD · " + method.replace("_", " "));
        audit(principal, branchId, "payment.recorded", "payment", paymentId,
                Map.of("saleId", id, "amount", amount, "method", method, "status", status));
        return ResponseEntity.status(HttpStatus.CREATED).body(Map.of("id", paymentId, "status", status, "amount", amount));
    }

    @PostMapping("/payments/{id}/refunds")
    @Transactional
    public ResponseEntity<Map<String, Object>> requestRefund(
            @PathVariable long id,
            @RequestHeader(value = "Idempotency-Key", required = false) String idempotencyKey,
            @RequestBody Map<String, Object> body,
            HttpServletRequest request) {
        AppPrincipal principal = principal(request);
        validateIdempotencyKey(idempotencyKey);
        List<Map<String, Object>> previous = jdbc.queryForList(
                "SELECT id, status FROM refund_requests WHERE requested_by = ? AND idempotency_key = ?",
                principal.id(), idempotencyKey);
        if (!previous.isEmpty()) return ResponseEntity.ok(refundResponse(previous.getFirst()));
        Map<String, Object> payment = one(
                """
                SELECT p.id, p.amount, p.status, p.sale_id AS saleId, s.branch_id AS branchId
                FROM payments p JOIN sales s ON s.id = p.sale_id WHERE p.id = ? FOR UPDATE
                """, id);
        long branchId = number(payment.get("branchId"));
        requireBranch(principal, branchId);
        if (!"succeeded".equals(payment.get("status"))) {
            throw ApiException.conflict("Only successfully collected payments can be refunded.");
        }
        BigDecimal amount = parseMoney(body.get("amount"));
        String reason = truncate(string(body.get("reason")).trim(), 500);
        if (reason.isBlank()) throw ApiException.badRequest("A refund reason is required.");
        BigDecimal reserved = jdbc.queryForObject(
                """
                SELECT COALESCE(SUM(amount), 0) FROM refund_requests
                WHERE payment_id = ? AND status IN ('requested', 'approved', 'completed')
                """, BigDecimal.class, id);
        if (amount.compareTo(decimal(payment.get("amount")).subtract(reserved)) > 0) {
            throw ApiException.conflict("Refund exceeds the remaining refundable amount.");
        }
        KeyHolder key = new GeneratedKeyHolder();
        jdbc.update(connection -> {
            var statement = connection.prepareStatement(
                    """
                    INSERT INTO refund_requests (payment_id, amount, reason, requested_by, idempotency_key)
                    VALUES (?, ?, ?, ?, ?)
                    """, new String[]{"id"});
            statement.setLong(1, id);
            statement.setBigDecimal(2, amount);
            statement.setString(3, reason);
            statement.setLong(4, principal.id());
            statement.setString(5, idempotencyKey);
            return statement;
        }, key);
        long refundId = key.getKey().longValue();
        audit(principal, branchId, "refund.requested", "refund", refundId,
                Map.of("paymentId", id, "amount", amount, "reason", reason));
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(Map.of("id", refundId, "status", "requested"));
    }

    @PostMapping("/payments/{id}/verify-bank-transfer")
    @Transactional
    public Map<String, Object> verifyBankTransfer(
            @PathVariable long id, @RequestBody Map<String, Object> body, HttpServletRequest request) {
        AppPrincipal principal = principal(request);
        requireRole(principal, "admin", "manager");
        String reference = requiredReference(body);
        Map<String, Object> payment = one(
                """
                SELECT p.id, p.method, p.status, s.branch_id AS branchId
                FROM payments p JOIN sales s ON s.id = p.sale_id WHERE p.id = ? FOR UPDATE
                """, id);
        long branchId = number(payment.get("branchId"));
        requireBranch(principal, branchId);
        if (!"bank_transfer".equals(payment.get("method")) || !"pending".equals(payment.get("status"))) {
            throw ApiException.conflict("Only pending bank transfers can be verified here.");
        }
        jdbc.update("UPDATE payments SET status = 'succeeded', reference = ? WHERE id = ?", reference, id);
        jdbc.update(
                """
                INSERT INTO notifications (branch_id, type, title, message)
                VALUES (?, 'payment.succeeded', 'Bank transfer verified', ?)
                """, branchId, "Payment #" + id + " verified · " + reference);
        audit(principal, branchId, "payment.bank_transfer_verified", "payment", id, Map.of("reference", reference));
        return Map.of("id", id, "status", "succeeded");
    }

    @PostMapping("/refunds/{id}/review")
    @Transactional
    public Map<String, Object> reviewRefund(
            @PathVariable long id, @RequestBody Map<String, Object> body, HttpServletRequest request) {
        AppPrincipal principal = principal(request);
        requireRole(principal, "admin", "manager");
        String decision = string(body.get("decision"));
        if (!Set.of("approved", "rejected").contains(decision)) {
            throw ApiException.badRequest("Choose approve or reject.");
        }
        Map<String, Object> refund = refundWithBranch(id, true);
        long branchId = number(refund.get("branchId"));
        requireBranch(principal, branchId);
        if (!"requested".equals(refund.get("status"))) {
            throw ApiException.conflict("This refund request has already been reviewed.");
        }
        jdbc.update(
                "UPDATE refund_requests SET status = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ?",
                decision, principal.id(), id);
        audit(principal, branchId, "refund." + decision, "refund", id, Map.of());
        return Map.of("id", id, "status", decision);
    }

    @PostMapping("/refunds/{id}/complete")
    @Transactional
    public Map<String, Object> completeRefund(
            @PathVariable long id, @RequestBody Map<String, Object> body, HttpServletRequest request) {
        AppPrincipal principal = principal(request);
        requireRole(principal, "admin");
        String reference = requiredReference(body);
        Map<String, Object> refund = refundWithBranch(id, true);
        long branchId = number(refund.get("branchId"));
        long saleId = number(refund.get("saleId"));
        requireBranch(principal, branchId);
        if (!"approved".equals(refund.get("status"))) {
            throw ApiException.conflict("Only approved refunds can be marked complete.");
        }
        jdbc.update("UPDATE refund_requests SET status = 'completed', completion_reference = ? WHERE id = ?", reference, id);
        BigDecimal refunded = jdbc.queryForObject(
                """
                SELECT COALESCE(SUM(amount), 0) FROM refund_requests
                WHERE status = 'completed' AND payment_id IN (SELECT id FROM payments WHERE sale_id = ?)
                """, BigDecimal.class, saleId);
        BigDecimal collected = jdbc.queryForObject(
                "SELECT COALESCE(SUM(amount), 0) FROM payments WHERE sale_id = ? AND status = 'succeeded'",
                BigDecimal.class, saleId);
        String saleStatus = refunded.compareTo(collected) >= 0 ? "refunded" : "partially_refunded";
        jdbc.update("UPDATE sales SET status = ? WHERE id = ?", saleStatus, saleId);
        jdbc.update(
                """
                INSERT INTO notifications (branch_id, type, title, message)
                VALUES (?, 'payment.refund_completed', 'Refund completed', ?)
                """, branchId, "Refund #" + id + " confirmed · " + reference);
        audit(principal, branchId, "refund.completed", "refund", id, Map.of("reference", reference));
        return Map.of("id", id, "status", "completed", "reference", reference);
    }

    @GetMapping("/notifications")
    public Map<String, Object> notifications(
            @RequestParam(required = false) Long branchId, HttpServletRequest request) {
        Scope scope = scope(principal(request), branchId, "b");
        return Map.of("notifications", jdbc.queryForList(
                """
                SELECT n.id, n.type, n.title, n.message, n.read_at AS readAt,
                  n.created_at AS createdAt, b.name AS branchName
                FROM notifications n JOIN branches b ON b.id = n.branch_id
                WHERE 1 = 1
                """ + scope.sql() + " ORDER BY n.created_at DESC LIMIT 50", scope.params().toArray()));
    }

    @PatchMapping("/notifications/{id}/read")
    public Map<String, Boolean> markNotificationRead(@PathVariable long id, HttpServletRequest request) {
        AppPrincipal principal = principal(request);
        int changed;
        if (principal.isAdmin()) {
            changed = jdbc.update(
                    "UPDATE notifications SET read_at = CURRENT_TIMESTAMP WHERE id = ? AND read_at IS NULL", id);
        } else if (principal.branchIds().isEmpty()) {
            changed = 0;
        } else {
            String marks = String.join(",", principal.branchIds().stream().map(ignored -> "?").toList());
            List<Object> args = new ArrayList<>();
            args.add(id);
            args.addAll(principal.branchIds());
            changed = jdbc.update(
                    """
                    UPDATE notifications n JOIN branches b ON b.id = n.branch_id
                    SET n.read_at = CURRENT_TIMESTAMP
                    WHERE n.id = ? AND n.read_at IS NULL AND b.id IN (
                    """ + marks + ")", args.toArray());
        }
        if (changed == 0) throw ApiException.notFound("Notification not found or already read.");
        return Map.of("ok", true);
    }

    @GetMapping("/reports/sales")
    public Map<String, Object> salesReport(
            @RequestParam(required = false) Long branchId,
            @RequestParam(required = false) String from,
            @RequestParam(required = false) String to,
            HttpServletRequest request) {
        AppPrincipal principal = principal(request);
        Scope scope = scope(principal, branchId, "b");
        LocalDate start = parseDate(from);
        LocalDate end = parseDate(to);
        if (start != null && end != null && start.isAfter(end)) {
            throw ApiException.badRequest("'from' date must not be after 'to' date.");
        }
        String dateSql = (start == null ? "" : " AND s.created_at >= ?") +
                (end == null ? "" : " AND s.created_at < DATE_ADD(?, INTERVAL 1 DAY)");
        List<Object> dateParams = new ArrayList<>();
        if (start != null) dateParams.add(start.toString());
        if (end != null) dateParams.add(end.toString());
        List<Object> args = new ArrayList<>(dateParams);
        args.addAll(dateParams);
        args.addAll(scope.params());
        List<Map<String, Object>> rows = jdbc.queryForList(
                """
                SELECT b.name AS branchName, COALESCE(ss.salesCount, 0) AS salesCount,
                  COALESCE(ss.grossSales, 0) AS grossSales, COALESCE(pp.collected, 0) AS collected,
                  COALESCE(pp.pending, 0) AS pending
                FROM branches b
                LEFT JOIN (
                  SELECT s.branch_id, COUNT(*) AS salesCount, SUM(s.total) AS grossSales
                  FROM sales s WHERE s.status <> 'void'
                """ + dateSql + """
                  GROUP BY s.branch_id
                ) ss ON ss.branch_id = b.id
                LEFT JOIN (
                  SELECT s.branch_id,
                    SUM(CASE WHEN p.status = 'succeeded' THEN p.amount ELSE 0 END) AS collected,
                    SUM(CASE WHEN p.status = 'pending' THEN p.amount ELSE 0 END) AS pending
                  FROM sales s JOIN payments p ON p.sale_id = s.id
                  WHERE s.status <> 'void'
                """ + dateSql + """
                  GROUP BY s.branch_id
                ) pp ON pp.branch_id = b.id
                WHERE b.active = TRUE
                """ + scope.sql() + " ORDER BY grossSales DESC",
                args.toArray());
        return Map.of("report", rows);
    }

    private List<Map<String, Object>> userBranches(long userId) {
        return jdbc.queryForList(
                """
                SELECT b.id, b.code, b.name, b.city, b.timezone
                FROM branches b JOIN user_branches ub ON ub.branch_id = b.id
                WHERE ub.user_id = ? AND b.active = TRUE ORDER BY b.name
                """, userId);
    }

    private Map<String, Object> userMap(AppPrincipal principal, List<Map<String, Object>> branches) {
        Map<String, Object> user = new LinkedHashMap<>();
        user.put("id", principal.id());
        user.put("name", principal.name());
        user.put("email", principal.email());
        user.put("role", principal.role());
        user.put("branches", branches);
        return user;
    }

    private Map<String, Object> one(String sql, Object... args) {
        try {
            return jdbc.queryForMap(sql, args);
        } catch (EmptyResultDataAccessException exception) {
            throw ApiException.notFound("Requested record was not found.");
        }
    }

    private AppPrincipal principal(HttpServletRequest request) {
        Object value = request.getAttribute(AuthFilter.PRINCIPAL_ATTRIBUTE);
        if (!(value instanceof AppPrincipal principal)) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "Sign in to continue.");
        }
        return principal;
    }

    private void requireBranch(AppPrincipal principal, long branchId) {
        if (!principal.canAccess(branchId)) {
            throw ApiException.forbidden("You do not have access to this branch.");
        }
    }

    private Scope scope(AppPrincipal principal, Long requestedBranch, String alias) {
        if (requestedBranch != null) {
            if (requestedBranch <= 0) throw ApiException.badRequest("Choose a valid branch.");
            requireBranch(principal, requestedBranch);
            return new Scope(" AND " + alias + ".id = ?", List.of(requestedBranch));
        }
        if (principal.isAdmin()) return new Scope("", List.of());
        if (principal.branchIds().isEmpty()) return new Scope(" AND 1 = 0", List.of());
        String marks = String.join(",", principal.branchIds().stream().map(ignored -> "?").toList());
        return new Scope(" AND " + alias + ".id IN (" + marks + ")", new ArrayList<>(principal.branchIds()));
    }

    private String scopeForSale(Scope scope) {
        if (scope.sql().isBlank()) return "";
        return scope.sql().replace("b.id", "b.id");
    }

    private void requireRole(AppPrincipal principal, String... allowedRoles) {
        for (String role : allowedRoles) if (role.equals(principal.role())) return;
        throw ApiException.forbidden("You do not have permission to perform this action.");
    }

    private void audit(
            AppPrincipal principal, long branchId, String action, String entityType, long entityId, Map<String, ?> details) {
        try {
            String json = new com.fasterxml.jackson.databind.ObjectMapper().writeValueAsString(details);
            jdbc.update(
                    """
                    INSERT INTO audit_logs (user_id, branch_id, action, entity_type, entity_id, details)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """, principal.id(), branchId, action, entityType, Long.toString(entityId), json);
        } catch (com.fasterxml.jackson.core.JsonProcessingException exception) {
            throw new IllegalStateException("Could not serialize audit details.", exception);
        }
    }

    private Map<String, Object> refundWithBranch(long id, boolean forUpdate) {
        return one(
                """
                SELECT r.id, r.status, p.sale_id AS saleId, s.branch_id AS branchId
                FROM refund_requests r JOIN payments p ON p.id = r.payment_id
                JOIN sales s ON s.id = p.sale_id WHERE r.id = ?
                """ + (forUpdate ? " FOR UPDATE" : ""), id);
    }

    private String requiredReference(Map<String, Object> body) {
        String reference = truncate(string(body.get("reference")).trim(), 120);
        if (reference.isBlank()) throw ApiException.badRequest("Enter the confirmation reference.");
        return reference;
    }

    private void validateIdempotencyKey(String key) {
        if (key == null || !key.matches("^[A-Za-z0-9._:-]{8,64}$")) {
            throw ApiException.badRequest("A valid Idempotency-Key header is required.");
        }
    }

    private BigDecimal parseMoney(Object value) {
        String text = string(value);
        if (!text.matches("^\\d+(\\.\\d{1,2})?$")) {
            throw ApiException.badRequest("Enter an amount greater than zero with up to two decimal places.");
        }
        BigDecimal amount = new BigDecimal(text).setScale(2, RoundingMode.UNNECESSARY);
        if (amount.signum() <= 0) throw ApiException.badRequest("Enter an amount greater than zero with up to two decimal places.");
        return amount;
    }

    private String paymentStatus(String method) {
        if (!PAYMENT_METHODS.contains(method)) throw ApiException.badRequest("Choose a supported payment method.");
        return method.equals("cash") ? "succeeded" : "pending";
    }

    private LocalDate parseDate(String value) {
        if (value == null || value.isBlank()) return null;
        try {
            return LocalDate.parse(value);
        } catch (java.time.format.DateTimeParseException exception) {
            throw ApiException.badRequest("Dates must use YYYY-MM-DD format.");
        }
    }

    private long positiveLong(Object value, String message) {
        try {
            long result = new BigDecimal(string(value)).longValueExact();
            if (result <= 0) throw ApiException.badRequest(message);
            return result;
        } catch (NumberFormatException | ArithmeticException exception) {
            throw ApiException.badRequest(message);
        }
    }

    private long number(Object value) {
        if (value instanceof Number number) return number.longValue();
        return Long.parseLong(string(value));
    }

    private boolean isTrue(Object value) {
        return Boolean.TRUE.equals(value) || value instanceof Number number && number.intValue() != 0;
    }

    private BigDecimal decimal(Object value) {
        if (value instanceof BigDecimal amount) return amount;
        return new BigDecimal(string(value));
    }

    private String string(Object value) {
        return value == null ? "" : value.toString();
    }

    private String truncate(String value, int maxLength) {
        return value.length() > maxLength ? value.substring(0, maxLength) : value;
    }

    private Map<String, Object> optionalMap(Object value) {
        if (value == null) return null;
        if (!(value instanceof Map<?, ?> raw)) throw ApiException.badRequest("Payment must be an object.");
        Map<String, Object> result = new LinkedHashMap<>();
        raw.forEach((key, item) -> result.put(string(key), item));
        return result;
    }

    private Map<String, Object> createSaleResponse(Map<String, Object> row) {
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("id", row.get("id"));
        result.put("invoiceNumber", row.get("invoiceNumber"));
        result.put("total", row.get("total"));
        result.put("currency", row.get("currency"));
        return result;
    }

    private Map<String, Object> paymentResponse(Map<String, Object> row) {
        return Map.of("id", row.get("id"), "status", row.get("status"), "amount", row.get("amount"));
    }

    private Map<String, Object> refundResponse(Map<String, Object> row) {
        return Map.of("id", row.get("id"), "status", row.get("status"));
    }

    private record Scope(String sql, List<?> params) {
    }
}
