package com.branchline.sales;

import java.util.List;

public record AppPrincipal(long id, String name, String email, String role, List<Long> branchIds) {
    public boolean isAdmin() {
        return "admin".equals(role);
    }

    public boolean canAccess(long branchId) {
        return isAdmin() || branchIds.contains(branchId);
    }
}
