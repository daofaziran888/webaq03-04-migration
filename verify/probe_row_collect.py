#!/usr/bin/env python3
"""补充探针：报告表格行内的「领取归档」按钮（WorkbenchView.collectRow）在生产构建中可用。

用法：VERIFY_BASE=http://127.0.0.1:8080 /opt/webaq01-browser/bin/python -I verify/probe_row_collect.py
默认对接 make serve 启动的 8080 常驻服务；脚本不负责启动服务。
"""
import json
import os
import sys

from playwright.sync_api import sync_playwright, expect

BASE = os.environ.get("VERIFY_BASE", "http://127.0.0.1:8080")
CHROMIUM = "/usr/bin/chromium"
NO = "REP-ROW"

with sync_playwright() as pw:
    browser = pw.chromium.launch(
        executable_path=CHROMIUM,
        headless=True,
        args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
    )
    ctx = browser.new_context()
    page = ctx.new_page()
    failures = []
    page.on("response", lambda r: failures.append((r.status, r.request.resource_type, r.url)) if r.status >= 400 else None)

    page.goto(f"{BASE}/report", wait_until="networkidle", timeout=45000)
    expect(page.get_by_role("heading", name="检测报告")).to_be_visible(timeout=15000)

    # 干净起步：若已有同名数据先通过桥清理（直接清本地键后刷新）
    page.evaluate(
        """() => {
          localStorage.removeItem('lab-analysis-desk:entries');
          localStorage.removeItem('lab-analysis-desk:archive-receipts');
        }"""
    )
    page.reload(wait_until="networkidle")
    expect(page.get_by_role("heading", name="检测报告")).to_be_visible(timeout=15000)

    page.locator('[data-testid="open-create"]').click()
    page.locator('[data-testid="create-报告编号"]').fill(NO)
    page.locator('[data-testid="create-委托单位"]').fill("行内领取探针单位")
    page.locator('[data-testid="create-签发日期"]').fill("2026-12-10")
    page.locator('[data-testid="submit-create"]').click()
    row = page.locator('tr[data-testid^="row-"]', has_text=NO).first
    expect(row).to_be_visible(timeout=15000)

    row.locator('button[data-testid$="-签发报告"]').click()
    expect(row).to_have_attribute("data-status", "已确认", timeout=15000)

    # 行内「领取归档」按钮（不是面板按钮）
    row.locator('button[data-testid$="-领取归档"]').click()
    expect(page.locator('[data-testid="action-notice"]')).to_contain_text("已领取并归档", timeout=15000)

    state = page.evaluate(
        """(no) => {
          const e = JSON.parse(localStorage.getItem('lab-analysis-desk:entries') || '{}');
          const r = JSON.parse(localStorage.getItem('lab-analysis-desk:archive-receipts') || '[]');
          return {
            reports: (e.report||[]).filter(x => x['报告编号'] === no).length,
            archives: (e.archive||[]).filter(x => x['档案编号'] === 'ARCH-' + no).length,
            receipts: r.filter(x => x.reportNo === no).length,
          };
        }""",
        NO,
    )
    print("state:", json.dumps(state, ensure_ascii=False))
    print("http failures:", [f for f in failures if f[1] in ("script", "stylesheet")])
    ok = state == {"reports": 1, "archives": 1, "receipts": 1} and not [
        f for f in failures if f[1] in ("script", "stylesheet")
    ]
    print("ROW-COLLECT PROBE:", "PASS" if ok else "FAIL")
    browser.close()
    sys.exit(0 if ok else 1)
