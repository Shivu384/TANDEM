COMPOSE := docker compose -f infra/docker-compose.yml
ENV_FLAG := $(if $(wildcard .env),--env-file .env,)
GO_IMG := golang:1.23-alpine
GOLANGCI_IMG := golangci/golangci-lint:v1.62.2

.PHONY: up down logs test lint migrate fmt e2e bench-editors bench-connections bench-failover bench-snapshot seed

up:
	$(COMPOSE) $(ENV_FLAG) up -d --build

down:
	$(COMPOSE) $(ENV_FLAG) down

logs:
	$(COMPOSE) $(ENV_FLAG) logs -f

test:
	@if command -v go >/dev/null 2>&1; then \
		cd services/api && go test -race -v ./...; \
	else \
		docker run --rm -u "$$(id -u):$$(id -g)" -e GOCACHE=/tmp/go-cache -e GOMODCACHE=/tmp/go-mod \
			-v "$$(pwd)/services/api:/src" -w /src $(GO_IMG) go test -v ./...; \
	fi
	cd services/compactor && npm run typecheck && npm run build && node --test src/compact.test.mjs
	cd apps/web && npm run typecheck && node --test src/lib/kanban-model.test.mjs src/lib/export-utils.test.mjs

lint:
	@if command -v golangci-lint >/dev/null 2>&1; then \
		cd services/api && golangci-lint run; \
	else \
		docker run --rm -e GOCACHE=/tmp/go-cache -e GOMODCACHE=/tmp/go-mod \
			-v "$$(pwd)/services/api:/src" -w /src $(GOLANGCI_IMG) golangci-lint run; \
	fi
	cd services/compactor && npm run lint
	cd apps/web && npm run lint
	npx --yes prettier --check "**/*.{ts,tsx,js,mjs,cjs,json,yml,yaml,md}" --ignore-path .prettierignore

migrate:
	@if [ -d services/api/migrations ] && [ -n "$$(ls -A services/api/migrations/*.sql 2>/dev/null)" ]; then \
		docker run --rm --network tandem_default \
			-v "$$(pwd)/services/api/migrations:/migrations:ro" \
			migrate/migrate:v4.18.1 -path=/migrations \
			-database "$${DATABASE_URL:-postgres://tandem:tandem_dev_password@postgres:5432/tandem?sslmode=disable}" up; \
	else \
		echo "No SQL migrations found in services/api/migrations yet."; \
	fi

fmt:
	@if command -v gofmt >/dev/null 2>&1; then \
		gofmt -s -w services/api; \
	else \
		docker run --rm -u "$$(id -u):$$(id -g)" \
			-v "$$(pwd)/services/api:/src" -w /src $(GO_IMG) gofmt -s -w .; \
	fi
	npx --yes prettier --write "**/*.{ts,tsx,js,mjs,cjs,json,yml,yaml,md}" --ignore-path .prettierignore

e2e:
	cd e2e && npm test

bench-editors:
	cd bench && npm run editors

bench-connections:
	cd bench && npm run connections

bench-failover:
	cd bench && npm run failover

bench-snapshot:
	cd bench && npm run snapshot

seed:
	node scripts/seed.mjs
