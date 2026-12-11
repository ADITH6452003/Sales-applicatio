package com.branchline.sales;

import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

@Service
public class PrincipalService {
    private final JdbcTemplate jdbc;

    public PrincipalService(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public AppPrincipal load(long userId) {
        Map<String, Object> user = jdbc.queryForMap(
                "SELECT id, name, email, role FROM users WHERE id = ? AND active = TRUE", userId);
        List<Long> branchIds = jdbc.queryForList(
                "SELECT branch_id FROM user_branches WHERE user_id = ? ORDER BY branch_id",
                Long.class, userId);
        return new AppPrincipal(
                ((Number) user.get("id")).longValue(),
                user.get("name").toString(),
                user.get("email").toString(),
                user.get("role").toString(),
                branchIds);
    }
}
