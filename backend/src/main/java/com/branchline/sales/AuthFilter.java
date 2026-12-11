package com.branchline.sales;

import io.jsonwebtoken.JwtException;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.net.URI;
import java.util.HashMap;
import java.util.Map;
import org.springframework.dao.EmptyResultDataAccessException;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

@Component
public class AuthFilter extends OncePerRequestFilter {
    public static final String PRINCIPAL_ATTRIBUTE = AppPrincipal.class.getName();
    private final JwtService jwtService;
    private final PrincipalService principalService;
    private final Map<String, RateWindow> rateWindows = new HashMap<>();

    public AuthFilter(JwtService jwtService, PrincipalService principalService) {
        this.jwtService = jwtService;
        this.principalService = principalService;
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        String path = request.getRequestURI();
        return !path.startsWith("/api/")
                || path.equals("/api/health")
                || path.equals("/api/auth/logout")
                || path.startsWith("/api-docs")
                || path.startsWith("/swagger-ui")
                || path.equals("/v3/api-docs")
                || path.startsWith("/v3/api-docs/");
    }

    @Override
    protected void doFilterInternal(
            HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String path = request.getRequestURI();
        if (path.equals("/api/auth/login")) {
            if (rateLimited("login:" + request.getRemoteAddr(), 10, 15 * 60_000L)) {
                response.setHeader("Retry-After", "900");
                writeError(response, 429, "Too many sign-in attempts. Try again later.");
                return;
            }
            chain.doFilter(request, response);
            return;
        }
        if (path.equals("/api/health") || path.equals("/api/auth/logout")) {
            chain.doFilter(request, response);
            return;
        }
        String token = tokenFromCookie(request);
        if (token == null) {
            String authorization = request.getHeader("Authorization");
            if (authorization != null && authorization.regionMatches(true, 0, "Bearer ", 0, 7)) {
                token = authorization.substring(7).trim();
            }
        }
        if (token == null || token.isBlank()) {
            writeError(response, 401, "Sign in to continue.");
            return;
        }

        AppPrincipal principal;
        try {
            principal = principalService.load(jwtService.verify(token));
        } catch (JwtException | IllegalArgumentException | EmptyResultDataAccessException exception) {
            writeError(response, 401, "Your session expired. Please sign in again.");
            return;
        }
        if (isMutation(request.getMethod()) && !sameOrigin(request)) {
            writeError(response, 403, "Cross-origin requests are not allowed.");
            return;
        }
        if (path.equals("/api/assistant/navigation")
                && rateLimited("assistant:" + request.getRemoteAddr(), 12, 60_000L)) {
            response.setHeader("Retry-After", "60");
            writeError(response, 429, "Too many assistant requests. Try again shortly.");
            return;
        }
        request.setAttribute(PRINCIPAL_ATTRIBUTE, principal);
        chain.doFilter(request, response);
    }

    private synchronized boolean rateLimited(String key, int limit, long windowMillis) {
        long now = System.currentTimeMillis();
        RateWindow window = rateWindows.get(key);
        if (window == null || now - window.startedAt() >= windowMillis) {
            window = new RateWindow(now, windowMillis, 0);
            rateWindows.put(key, window);
        }
        rateWindows.entrySet().removeIf(entry ->
                now - entry.getValue().startedAt() >= entry.getValue().windowMillis() * 2);
        if (window.count() >= limit) return true;
        rateWindows.put(key, new RateWindow(window.startedAt(), window.windowMillis(), window.count() + 1));
        return false;
    }

    private record RateWindow(long startedAt, long windowMillis, int count) {
    }

    private String tokenFromCookie(HttpServletRequest request) {
        Cookie[] cookies = request.getCookies();
        if (cookies == null) return null;
        for (Cookie cookie : cookies) {
            if ("branchline_session".equals(cookie.getName())) return cookie.getValue();
        }
        return null;
    }

    private boolean sameOrigin(HttpServletRequest request) {
        String origin = request.getHeader("Origin");
        if (origin != null) {
            try {
                String originAuthority = URI.create(origin).getAuthority();
                String host = request.getHeader("Host");
                return originAuthority != null && host != null && originAuthority.equalsIgnoreCase(host);
            } catch (IllegalArgumentException exception) {
                return false;
            }
        }
        return !"cross-site".equalsIgnoreCase(request.getHeader("Sec-Fetch-Site"));
    }

    private boolean isMutation(String method) {
        return !"GET".equalsIgnoreCase(method)
                && !"HEAD".equalsIgnoreCase(method)
                && !"OPTIONS".equalsIgnoreCase(method);
    }

    private void writeError(HttpServletResponse response, int status, String message) throws IOException {
        response.setStatus(status);
        response.setContentType("application/json");
        response.getWriter().write("{\"error\":\"" + message.replace("\"", "\\\"") + "\"}");
    }
}
