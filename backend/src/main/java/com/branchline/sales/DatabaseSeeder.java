package com.branchline.sales;

import java.math.BigDecimal;
import java.util.List;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

@Component
public class DatabaseSeeder implements ApplicationRunner {
    private final JdbcTemplate jdbc;
    private final PasswordEncoder passwordEncoder;
    private final String demoPassword;

    public DatabaseSeeder(
            JdbcTemplate jdbc,
            PasswordEncoder passwordEncoder,
            @Value("${app.demo.password}") String demoPassword) {
        this.jdbc = jdbc;
        this.passwordEncoder = passwordEncoder;
        this.demoPassword = demoPassword;
    }

    @Override
    @Transactional
    public void run(ApplicationArguments args) {
        Long count = jdbc.queryForObject("SELECT COUNT(*) FROM users WHERE email = ?", Long.class, "admin@demo.local");
        long userId;
        if (count != null && count > 0) {
            userId = jdbc.queryForObject("SELECT id FROM users WHERE email = ?", Long.class, "admin@demo.local");
        } else {
            jdbc.update(
                    "INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, 'admin')",
                    "Alex Morgan", "admin@demo.local", passwordEncoder.encode(demoPassword));
            userId = jdbc.queryForObject("SELECT id FROM users WHERE email = ?", Long.class, "admin@demo.local");
        }
        jdbc.update(
                """
                INSERT IGNORE INTO user_branches (user_id, branch_id)
                SELECT ?, id FROM branches WHERE active = TRUE
                """, userId);

        Long salesCount = jdbc.queryForObject("SELECT COUNT(*) FROM sales", Long.class);
        if (salesCount == null || salesCount != 0) return;
        List<SeedSale> seedSales = List.of(
                new SeedSale(1, "CTR", "Olivia Bennett", 1, 1, "card", "succeeded"),
                new SeedSale(2, "NTH", "Noah Williams", 4, 1, "cash", "succeeded"),
                new SeedSale(1, "CTR", "Emma Thompson", 3, 1, "bank_transfer", "pending"),
                new SeedSale(3, "WST", "Liam Anderson", 2, 2, "cash", "succeeded"),
                new SeedSale(2, "NTH", "Sophia Martinez", 5, 1, "card", "succeeded"),
                new SeedSale(1, "CTR", "James Wilson", 6, 1, "cash", "succeeded"));
        int index = 1;
        for (SeedSale sale : seedSales) {
            Product product = jdbc.queryForObject(
                    "SELECT sku, name, unit_price FROM products WHERE id = ?",
                    (rs, row) -> new Product(rs.getString("sku"), rs.getString("name"), rs.getBigDecimal("unit_price")),
                    sale.productId());
            if (product == null) continue;
            BigDecimal amount = product.price().multiply(BigDecimal.valueOf(sale.quantity()));
            String invoice = "INV-" + sale.branchCode() + "-DEMO-" + String.format("%03d", index);
            jdbc.update(
                    """
                    INSERT INTO sales
                      (branch_id, invoice_number, customer_name, status, currency, subtotal, tax_total, total, created_by)
                    VALUES (?, ?, ?, 'confirmed', 'USD', ?, 0, ?, ?)
                    """, sale.branchId(), invoice, sale.customer(), amount, amount, userId);
            Long saleId = jdbc.queryForObject("SELECT id FROM sales WHERE branch_id = ? AND invoice_number = ?", Long.class,
                    sale.branchId(), invoice);
            jdbc.update(
                    """
                    INSERT INTO sale_items
                      (sale_id, product_id, sku_snapshot, name_snapshot, quantity, unit_price, line_total)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """, saleId, sale.productId(), product.sku(), product.name(), sale.quantity(), product.price(), amount);
            jdbc.update(
                    """
                    INSERT INTO payments (sale_id, method, status, amount, currency, reference, recorded_by)
                    VALUES (?, ?, ?, ?, 'USD', ?, ?)
                    """, saleId, sale.method(), sale.paymentStatus(), amount, "DEMO-" + String.format("%04d", index), userId);
            jdbc.update(
                    """
                    INSERT INTO notifications (branch_id, type, title, message)
                    VALUES (?, 'sale.created', 'New sale recorded', ?)
                    """, sale.branchId(), invoice + " · " + sale.customer() + " · $" + amount);
            index++;
        }
    }

    private record SeedSale(long branchId, String branchCode, String customer, long productId,
                            int quantity, String method, String paymentStatus) {
    }

    private record Product(String sku, String name, BigDecimal price) {
    }
}
