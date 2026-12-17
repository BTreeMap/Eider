# syntax=docker/dockerfile:1

FROM node:26-slim AS frontend
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run verify

FROM rust:1.100.1-slim-trixie AS backend
WORKDIR /app
COPY Cargo.toml Cargo.lock rust-toolchain.toml build.rs ./
COPY src ./src
COPY --from=frontend /app/frontend/dist ./frontend/dist
ENV EIDER_SKIP_FRONTEND_BUILD=1
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/app/target \
    cargo build --release --locked && cp target/release/eider /eider

FROM gcr.io/distroless/cc-debian13:nonroot
COPY --from=backend /eider /usr/local/bin/eider
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/eider"]
