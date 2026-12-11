FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /build
COPY backend/pom.xml ./backend/pom.xml
COPY public ./public
WORKDIR /build/backend
RUN mvn -q -DskipTests dependency:go-offline
COPY backend/src ./src
RUN mvn -q -DskipTests package

FROM eclipse-temurin:21-jre
WORKDIR /app
RUN useradd --system --uid 10001 app
COPY --from=build /build/backend/target/sales-api-1.0.0.jar /app/app.jar
USER app
EXPOSE 3000
ENTRYPOINT ["java", "-jar", "/app/app.jar"]
