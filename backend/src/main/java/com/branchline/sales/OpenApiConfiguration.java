package com.branchline.sales;

import io.swagger.v3.oas.models.Components;
import io.swagger.v3.oas.models.OpenAPI;
import io.swagger.v3.oas.models.security.SecurityRequirement;
import io.swagger.v3.oas.models.security.SecurityScheme;
import org.springdoc.core.customizers.OpenApiCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
public class OpenApiConfiguration {
    @Bean
    OpenAPI branchlineOpenApi() {
        return new OpenAPI()
                .info(new io.swagger.v3.oas.models.info.Info()
                        .title("Branchline Sales API")
                        .version("1.0.0")
                        .description("Multi-branch sales, payment, refund, reporting, and notification API."))
                .components(new Components().addSecuritySchemes(
                        "sessionCookie",
                        new SecurityScheme()
                                .type(SecurityScheme.Type.APIKEY)
                                .in(SecurityScheme.In.COOKIE)
                                .name("branchline_session")));
    }

    @Bean
    OpenApiCustomizer cookieSessionSecurity() {
        return openApi -> openApi.getPaths().forEach((path, item) -> {
            if (path.equals("/api/health")
                    || path.equals("/api/auth/login")
                    || path.equals("/api/auth/logout")) return;
            item.readOperations().forEach(operation ->
                    operation.addSecurityItem(new SecurityRequirement().addList("sessionCookie")));
        });
    }
}
