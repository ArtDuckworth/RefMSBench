SHELL := /usr/bin/env bash
.DEFAULT_GOAL := help

PROFILE ?= full
TEST_BACKEND ?= docker
TEST_NO_CACHE ?= 0
SEMCONV ?= legacy
export PROFILE QUICK TOPOLOGY TOPOLOGY_VERSION REPLICAS LOCK_IMAGES SEMCONV
export TEST_BACKEND TEST_NO_CACHE
# Make exports command-line variables automatically; scripts apply other defaults.

.PHONY: help doctor validate validate-schemas build test run-local run-docker \
        test-all test-telemetry test-workloads test-capture integration \
        verify-quick release-check up-infra up down ps logs health reset \
        k8s-up k8s-down obs obs-down obs-proof obs-gen smoke \
        scenario scenarios baseline baseline-all demo run-bundle live live-stop \
        sync-protos sync-shared sync-k8s sync-workloads lock-images uis demo-ui open-uis command-centre \
        command-centre-check command-centre-browser-test verify-diagrams

help: ## List commands. Supply SVC=<service> or UI=<app> for component operations.
	@awk 'BEGIN { FS = ":.*## "; print "RefMSBench commands" } /^##@/ { print "\n" substr($$0, 5) } /^[a-zA-Z][^:]*:.*## / { printf "  %-43s %s\n", "make " $$1, $$2 }' $(MAKEFILE_LIST)

##@ Development and verification

verify-diagrams: ## Verify the reference diagrams. Set REFERENCE_DIR to check another copy.
	@python3 -m src.scripts.common.checksums tools/reference-diagrams.sha256 "$(or $(REFERENCE_DIR),reference/figures)"

doctor: ## Check tools/capacity; CHECK_PORTS=1 also checks host ports.
	@python3 -m src.scripts.dev.doctor $(if $(filter 1,$(CHECK_PORTS)),--ports,)

validate: ## Test the operator and evaluator and check generated copies.
	@bash src/scripts/common/python.sh -m unittest discover -s tests/scripts -p "test_*.py"
	@bash src/scripts/common/python.sh -m unittest discover -s evaluator
	@bash src/scripts/common/python.sh -m src.scripts.dev.sync --check

validate-schemas: ## Validate service-owned schemas and examples.
	@bash src/scripts/common/python.sh -m src.scripts.verify.schemas

build: ## Build the runtime image for SVC= or UI=.
test: ## Test SVC= or UI= in Docker; TEST_BACKEND=auto permits native tools.
run-local: ## Start SVC= or UI= natively; fall back to Compose when tools are missing.
run-docker: ## Start SVC= or UI= and its Compose dependencies.
build test run-local run-docker:
	@python3 -m src.scripts.dev.component $@

test-all: ## Test every domain service, including v2 promo.
	@python3 -m src.scripts.dev.component test --all-services

test-telemetry: ## Test exporter queues, retries, rejection and shutdown.
	@bash src/scripts/verify/exporters.sh

test-workloads: ## Test workload timing and Redis queue behavior.
	@bash src/scripts/verify/workloads.sh

test-capture: ## Test trace capture against pinned Jaeger.
	@python3 -m src.scripts.verify.trace_capture

integration: ## Check outbox claims, deduplication and dead letters; requires a running stack.
	@bash src/scripts/verify/integration.sh

verify-quick: ## QUICK S04/S07/S08, capture and cleanup. Requires a new OUT= directory.
	@python3 -m src.scripts.verify.quick --out "$(OUT)"

release-check: ## Run QUICK verification in a clean clone; OUT= required, REVISION=HEAD default.
	@python3 -m src.scripts.verify.quick --out "$(OUT)" --revision "$(or $(REVISION),HEAD)"

sync-protos: ## Update local protobuf copies from the owning service.
	@python3 -m src.scripts.dev.sync --kind protos

sync-shared: ## Regenerate service-local telemetry copies.
	@python3 -m src.scripts.dev.sync --kind telemetry

sync-workloads: ## Refresh the v2 workload catalog from v1.
	@bash src/scripts/common/python.sh -m src.scripts.dev.sync --kind workloads

sync-k8s: ## Refresh Kubernetes migration SQL from their owners.
	@python3 -m src.scripts.dev.sync --kind kubernetes

lock-images: ## Resolve infrastructure image digests.
	@python3 -m src.scripts.dev.images lock

##@ Deployment (TOPOLOGY=v1|v2, REPLICAS=1|2, PROFILE=full)

up-infra: ## Start datastores, migration jobs and telemetry infrastructure.
	@bash src/scripts/deploy/compose.sh up infra

up: ## Start the stack; SVC= or UI= selects a component.
	@bash src/scripts/deploy/compose.sh up

down: ## Stop the stack, preserving volumes. WIPE=1 deletes volumes.
	@bash src/scripts/deploy/compose.sh down

ps: ## Show Compose status.
	@bash src/scripts/common/compose.sh ps

logs: ## Show recent Compose logs; SVC= selects a service.
	@bash src/scripts/common/compose.sh logs --tail=100 $${SVC:+"$$SVC"}

health: ## Wait for readiness; ENV=k8s selects Kubernetes.
reset: ## Restore fixtures; ENV=k8s selects Kubernetes.
health reset:
	@bash src/scripts/deploy/$(if $(filter k8s,$(ENV)),kubernetes,compose).sh $@

k8s-up: ## Render Kubernetes resources; K8S_APPLY=1 also applies them.
k8s-down: ## Delete the benchmark namespace; KIND_DELETE=1 also deletes its kind cluster.
k8s-up k8s-down:
	@bash src/scripts/deploy/kubernetes.sh $(patsubst k8s-%,%,$@)

##@ Workloads and evidence (QUICK=1 selects shortened schedules)

scenario: ## Run one scenario; ID=S01..S08 and SEED= required.
	@bash src/scripts/benchmark/scenario.sh

scenarios: ## Run the first published seed of each scenario and capture each run.
	@bash src/scripts/common/python.sh -m src.scripts.benchmark.suite --seeds primary

baseline: ## Run all published seeds for ID=<scenario>, capturing each run.
	@bash src/scripts/common/python.sh -m src.scripts.benchmark.suite --ids "$$ID" --seeds published

baseline-all: ## Run all published seeds for every scenario.
	@bash src/scripts/common/python.sh -m src.scripts.benchmark.suite --seeds published

demo: ## Run S08 with its first seed and capture it; QUICK=1 for a short check.
	@bash src/scripts/common/python.sh -m src.scripts.benchmark.suite --ids S08 --seeds primary

run-bundle: ## Export evidence to OUT=; INPUT_PROFILE=static|dynamic|hybrid.
	@bash src/scripts/capture/export.sh $(if $(filter 1,$(CAPTURE_ONLY)),--capture-only,)

live: ## Unscored live traffic; LIVE_RATE=, LIVE_DURATION= and SEED= control it.
	@bash src/scripts/benchmark/live.sh

live-stop: ## Stop live traffic gracefully so teardown can retire in-flight rides.
	@bash src/scripts/benchmark/live.sh stop

##@ Observability and user interfaces

obs: ## Start Grafana/Kibana; ENV=k8s selects Kubernetes.
obs-down: ## Stop Grafana/Kibana; ENV=k8s selects Kubernetes.
obs obs-down:
	@bash src/scripts/observability/stack.sh $(if $(filter obs-down,$@),down,up)

obs-proof: ## Check dashboard/log presence; RUN_ID= and MIN_SERVICES= constrain it.
	@bash src/scripts/observability/dashboards.sh

obs-gen: ## Regenerate the shared Grafana and Kibana assets.
	@python3 -m src.scripts.observability.grafana
	@python3 -m src.scripts.observability.kibana

smoke: ## Check Compose telemetry, or exercise a seeded ride with ENV=k8s.
	@bash src/scripts/$(if $(filter k8s,$(ENV)),deploy/kubernetes.sh smoke,observability/smoke.sh)

uis: ## Start the full stack and all three product UIs.
	@PROFILE=uis bash src/scripts/deploy/compose.sh up

demo-ui: ## Start/check product UIs and open links. SKIP_UP=1 or OPEN=0 skips those steps.
	@if [[ "$(SKIP_UP)" != "1" ]]; then PROFILE=uis bash src/scripts/deploy/compose.sh up && PROFILE=uis bash src/scripts/deploy/compose.sh health; fi
	@if [[ "$(OPEN)" != "0" ]]; then bash src/scripts/ui/open.sh; fi

open-uis: ## Open product and operator UI links in the browser.
	@bash src/scripts/ui/open.sh

command-centre: ## Start the operator UI at http://127.0.0.1:3999.
	@bash src/scripts/ui/command-centre.sh

command-centre-check: ## Install dependencies, test and build the command centre.
	@cd tools/command-centre && npm ci && npm test && npm run build

command-centre-browser-test: ## Run command-centre browser checks; requires Playwright browsers.
	@cd tools/command-centre && npm run test:browser
