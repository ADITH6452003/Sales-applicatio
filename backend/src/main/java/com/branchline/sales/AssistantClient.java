package com.branchline.sales;

import java.time.Duration;
import java.util.Map;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;

@Service
public class AssistantClient {
    private final RestClient restClient;
    private final String serviceToken;

    public AssistantClient(RestClient.Builder builder, AssistantProperties properties) {
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofSeconds(3));
        factory.setReadTimeout(Duration.ofSeconds(12));
        this.restClient = builder.baseUrl(properties.url()).requestFactory(factory).build();
        this.serviceToken = properties.token();
    }

    @SuppressWarnings("unchecked")
    public Map<String, Object> status() {
        return restClient.get().uri("/status")
                .header("X-Assistant-Service-Token", serviceToken)
                .retrieve().body(Map.class);
    }

    @SuppressWarnings("unchecked")
    public Map<String, Object> navigate(String message) {
        return restClient.post().uri("/navigation")
                .header("X-Assistant-Service-Token", serviceToken)
                .body(Map.of("message", message))
                .retrieve().body(Map.class);
    }
}
