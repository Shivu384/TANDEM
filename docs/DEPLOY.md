# Deployment Guide (Single VPS + Caddy)

Tandem ships with a GitHub Actions CD workflow (`.github/workflows/cd.yml`) triggered on version tags (`v*`). It builds and pushes Docker images to GHCR, then deploys via SSH using `infra/docker-compose.prod.yml` and Caddy for automatic HTTPS certificates.

## Required GitHub Secrets

| Secret                   | Purpose                                                |
| ------------------------ | ------------------------------------------------------ |
| `VPS_HOST`               | IP address or hostname of the target Linux VPS         |
| `VPS_USER`               | SSH user with Docker & Docker Compose permissions      |
| `VPS_SSH_KEY`            | Private SSH key authorized on the VPS                  |
| `APP_DOMAIN`             | Frontend domain (e.g. `app.tandem.example.com`)        |
| `API_DOMAIN`             | API / WebSocket domain (e.g. `api.tandem.example.com`) |
| `POSTGRES_PASSWORD`      | Strong random PostgreSQL password                      |
| `JWT_SECRET`             | Random >= 32-byte secret for HS256 JWT signing         |
| `GRAFANA_ADMIN_PASSWORD` | Password for Grafana admin user                        |

## DNS & Triggering a Release

1. Point `A`/`AAAA` records for `APP_DOMAIN` and `API_DOMAIN` to `VPS_HOST`.
2. Open TCP ports `80` and `443` on the VPS firewall (Caddy terminates TLS automatically).
3. Tag and push a release:
   ```bash
   git tag v1.0.0
   git push origin v1.0.0
   ```
