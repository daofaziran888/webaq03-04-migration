.PHONY: install frontend build build-labdesk build-legacy deploy-build serve test typecheck verify

install:
	cd frontend && npm ci

frontend:
	cd frontend && npm run dev

# 默认生产构建：vite.config 在 build 命令下默认 base=/labdesk/，
# 产物在 frontend/dist，可直接整体放到归档站 /labdesk/ 目录。
build:
	cd frontend && npm run build

# 归档站新目录产物：base=/labdesk/，直接输出到 deploy/labdesk（完整构建+全部静态依赖）。
build-labdesk:
	cd frontend && VITE_BASE=/labdesk/ VITE_OUT_DIR=../deploy/labdesk npm run build

# 原报告入口产物：保持根路径 base=/，输出到 deploy/original，
# 使旧链接 /report 继续直达检测报告（而不是运营概览）。
build-legacy:
	cd frontend && VITE_BASE=/ VITE_OUT_DIR=../deploy/original npm run build

# 一次产出同源双挂载所需的两套完整生产构建。
deploy-build: build-labdesk build-legacy
	@echo "deploy artifacts ready: deploy/labdesk (/labdesk/) and deploy/original (/)"

# 启动零依赖同源双挂载静态服务（默认 127.0.0.1:8080，可用 PORT/HOST 覆盖）。
serve:
	node deploy/server.mjs

test:
	cd frontend && npm test

typecheck:
	cd frontend && npm run typecheck

# 端到端上线核对（先确保两套产物最新，再用镜像内 Playwright + 系统 Chromium）。
verify: deploy-build
	/opt/webaq01-browser/bin/python -I verify/e2e_migration.py
