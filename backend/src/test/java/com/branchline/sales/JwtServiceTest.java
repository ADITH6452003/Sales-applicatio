package com.branchline.sales;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import io.jsonwebtoken.JwtException;
import io.jsonwebtoken.security.Keys;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import org.junit.jupiter.api.Test;

class JwtServiceTest {
    private static final String SECRET = "a-long-test-secret-key-for-jwt-signatures-123456";

    @Test
    void tokenContainsUserIdentityAndCanBeVerified() {
        JwtService service = service(SECRET);
        AppPrincipal principal = new AppPrincipal(42, "Demo User", "demo@example.test", "sales", java.util.List.of(3L));

        assertEquals(42, service.verify(service.issue(principal)));
    }

    @Test
    void tokenSignedWithAnotherKeyIsRejected() {
        String token = service(SECRET).issue(
                new AppPrincipal(42, "Demo User", "demo@example.test", "sales", java.util.List.of()));

        assertThrows(JwtException.class, () -> service(SECRET + "-different").verify(token));
    }

    private JwtService service(String secret) {
        return new JwtService(
                Keys.hmacShaKeyFor(secret.getBytes(StandardCharsets.UTF_8)),
                new JwtProperties(secret, Duration.ofHours(1)));
    }
}
