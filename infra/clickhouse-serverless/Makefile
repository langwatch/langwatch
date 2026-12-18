IMAGE     ?= clickhouse-serverless
TAG       ?= test
PLATFORM  ?= linux/$(shell go env GOARCH)
HELM_DIR  ?= ../../charts/clickhouse-serverless

.PHONY: test lint build e2e e2e-cold e2e-cold-move e2e-backup e2e-access e2e-sql-access e2e-sql-access-image clean help

help: ## Show this help
	@grep -E '^[a-z][a-z0-9_-]+:.*##' $(MAKEFILE_LIST) | awk -F ':.*##' '{printf "  %-14s %s\n", $$1, $$2}'

test: ## Run Go unit tests
	go test -race -count=1 ./...

lint: ## Run go vet + helm lint + helm template
	go vet ./...
	@command -v helm >/dev/null || { echo "helm not installed, skipping"; exit 0; }
	helm lint $(HELM_DIR) --set autogen.enabled=true
	helm template test $(HELM_DIR) --set cpu=4,memory=8Gi,autogen.enabled=true > /dev/null
	helm template test-ha $(HELM_DIR) --set cpu=4,memory=8Gi,replicas=3,autogen.enabled=true > /dev/null
	helm template test-access $(HELM_DIR) -f $(HELM_DIR)/tests/values-access.yaml > /dev/null
	helm template test-dynamic $(HELM_DIR) -f $(HELM_DIR)/tests/values-dynamic-only.yaml > /dev/null
	helm template test-backup $(HELM_DIR) -f $(HELM_DIR)/tests/values-backup-sidecar.yaml > /dev/null
	bash $(HELM_DIR)/tests/backup-alerts.sh
	bash $(HELM_DIR)/tests/backup-sidecar.sh
	bash $(HELM_DIR)/tests/keeper.sh

build: ## Build Docker image
	docker build -t $(IMAGE):$(TAG) --platform=$(PLATFORM) .

e2e: build ## E2E: build image, start ClickHouse, verify settings via SQL
	@tests/e2e-test.sh $(IMAGE):$(TAG)

e2e-cold: build ## E2E with cold storage: build image, start Garage + ClickHouse, verify
	@tests/e2e-cold-test.sh $(IMAGE):$(TAG)

e2e-cold-move: build ## E2E: verify data moves from hot to cold (S3) storage via TTL
	@tests/e2e-cold-move-test.sh $(IMAGE):$(TAG)

e2e-backup: build ## E2E: backups via the scripts and the sidecar (restart mid-backup), S3 disk
	CH_BACKUP_E2E_IMAGE=$(IMAGE):$(TAG) go test -count=1 -v -timeout 20m ./tests/backupe2e/

e2e-access: build ## E2E: tiers, rolling passwords, token logins and dynamic-only mode (Linux: host network)
	CH_ACCESS_E2E_IMAGE=$(IMAGE):$(TAG) go test -count=1 -v ./tests/accesse2e/

CLICKHOUSE_BIN ?= $(shell command -v clickhouse)
e2e-sql-access: ## Integration: SQL access storage across two native replicas and one Keeper (needs a clickhouse binary, no Docker)
	@test -n "$(CLICKHOUSE_BIN)" || { echo "no clickhouse binary on PATH; set CLICKHOUSE_BIN"; exit 1; }
	CH_SQL_ACCESS_E2E_BINARY=$(CLICKHOUSE_BIN) go test -count=1 -v ./tests/sqlaccesse2e/

e2e-sql-access-image: build ## e2e-sql-access with the clickhouse binary of the built image
	@rm -rf .e2e-bin && mkdir -p .e2e-bin
	@id=$$(docker create $(IMAGE):$(TAG)) && docker cp $$id:/usr/bin/clickhouse .e2e-bin/clickhouse; status=$$?; docker rm $$id >/dev/null; exit $$status
	$(MAKE) e2e-sql-access CLICKHOUSE_BIN=$(CURDIR)/.e2e-bin/clickhouse

clean: ## Stop and remove test containers
	@docker rm -f ch-e2e ch-e2e-access ch-e2e-dynamic ch-e2e-default-grants ch-backup rustfs-backup garage-e2e 2>/dev/null || true
	@docker network rm ch-test-net 2>/dev/null || true
