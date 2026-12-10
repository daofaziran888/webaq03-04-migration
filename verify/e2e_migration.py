#!/usr/bin/env python3
"""
检测报告工作台迁移 /labdesk/ 的端到端上线核对脚本（Playwright + 系统 Chromium）。

覆盖任务书中的全部验收点：
  1. 新入口 /labdesk/report 直达：检测报告标题出现，脚本/样式失败请求数为 0；
  2. /labdesk/report 刷新后仍停在同一工作台，资源依旧全部 200；
  3. 旧入口 /report 直达仍是「检测报告」而非「运营概览」，并能下载 report.csv 清单；
  4. 完整生产构建的多页依赖 /labdesk/desk.html + 懒加载 profile 分包可用；
  5. 切换期 REP-1：旧入口签发 ↔ 新入口领取，跨页实时同步、单一签发状态；
  6. 领取幂等：重复点击 / 双入口 / 旧页重试都只产生一笔档案与一条回执；
  7. 撤回区分「先前已归档」与「本次不可再领」；
  8. 新入口 /labdesk/archive 能看到实际归档接收的 ARCH-REP-1；
  9. 旧入口在切换全程仍可打开并办理原操作。

脚本会自行启动 deploy/server.mjs（PORT 由 VERIFY_PORT 控制，默认 8123）。
用法：/opt/webaq01-browser/bin/python -I verify/e2e_migration.py
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright, expect

WORKSPACE = Path(__file__).resolve().parent.parent
SERVER = WORKSPACE / "deploy" / "server.mjs"
CHROMIUM = "/usr/bin/chromium"
PORT = int(os.environ.get("VERIFY_PORT", "8123"))
BASE = f"http://127.0.0.1:{PORT}"

results: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    results.append((name, bool(ok), detail))
    print(f"[{'PASS' if ok else 'FAIL'}] {name}" + (f" — {detail}" if detail and not ok else ""))


class NetCollector:
    """收集页面的 4xx/5xx 响应与失败请求，按资源类型分类。"""

    def __init__(self, page):
        self.bad_responses: list[dict] = []
        self.failed_requests: list[dict] = []
        self.asset_200: list[str] = []
        page.on("response", self._on_response)
        page.on("requestfailed", self._on_failed)

    def _on_response(self, response):
        url = response.url
        rtype = response.request.resource_type
        if response.status >= 400:
            self.bad_responses.append({"status": response.status, "type": rtype, "url": url})
        if rtype in ("script", "stylesheet") and response.status == 200 and "/assets/" in url:
            self.asset_200.append(url)

    def _on_failed(self, request):
        self.failed_requests.append({"type": request.resource_type, "url": request.url, "failure": request.failure})

    def script_style_failures(self) -> list[dict]:
        out = [x for x in self.bad_responses if x["type"] in ("script", "stylesheet")]
        out += [x for x in self.failed_requests if x["type"] in ("script", "stylesheet")]
        return out

    def all_failures(self) -> list[dict]:
        return self.bad_responses + [{"status": 0, **x} for x in self.failed_requests]


def wait_healthz(timeout_s: float = 15.0) -> None:
    deadline = time.time() + timeout_s
    last = None
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(f"{BASE}/healthz", timeout=2) as resp:
                if resp.status == 200 and resp.read() == b"ok":
                    return
        except Exception as exc:  # noqa: BLE001
            last = exc
            time.sleep(0.3)
    raise RuntimeError(f"部署服务器未就绪: {last}")


def launch_browser(pw):
    return pw.chromium.launch(
        executable_path=CHROMIUM,
        headless=True,
        args=["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
    )


def main() -> int:
    if not (WORKSPACE / "deploy" / "labdesk" / "index.html").exists():
        print("缺少 deploy/labdesk 产物，请先运行 `make deploy-build`")
        return 2
    if not (WORKSPACE / "deploy" / "original" / "index.html").exists():
        print("缺少 deploy/original 产物，请先运行 `make deploy-build`")
        return 2

    log_path = Path("/tmp/labdesk-deploy-server.log")
    log_f = log_path.open("wb")
    server_proc = subprocess.Popen(
        ["node", str(SERVER)],
        cwd=str(WORKSPACE),
        env={**os.environ, "HOST": "127.0.0.1", "PORT": str(PORT)},
        stdout=log_f,
        stderr=subprocess.STDOUT,
    )
    try:
        wait_healthz()
        print(f"deploy server ready at {BASE} (log: {log_path})\n")

        with sync_playwright() as pw:
            browser = launch_browser(pw)

            # ------------------------------------------------------------
            # 1) 新入口 /labdesk/report：标题出现 + 0 脚本/样式失败
            # ------------------------------------------------------------
            ctx = browser.new_context()
            page = ctx.new_page()
            net = NetCollector(page)
            page.goto(f"{BASE}/labdesk/report", wait_until="networkidle", timeout=45000)
            heading = page.get_by_role("heading", name="检测报告")
            expect(heading).to_be_visible(timeout=15000)
            h2_text = page.locator("h2").first.inner_text().strip()
            check("新入口 /labdesk/report 显示检测报告标题", h2_text == "检测报告", f"h2={h2_text!r}")
            check(
                "新入口脚本/样式失败请求数为 0",
                len(net.script_style_failures()) == 0,
                json.dumps(net.script_style_failures(), ensure_ascii=False),
            )
            lab_assets = [u for u in net.asset_200 if "/labdesk/assets/" in u]
            check(
                "新入口三个核心资源均走 /labdesk/assets 且 200",
                any(u.endswith(".js") and "app-" in u for u in lab_assets)
                and any(u.endswith(".css") for u in lab_assets)
                and any("modulepreload-polyfill" in u for u in lab_assets),
                ", ".join(sorted(set(lab_assets))),
            )
            stray_root_assets = [
                f for f in net.all_failures()
                if "/assets/" in f.get("url", "") and "/labdesk/assets/" not in f.get("url", "")
            ]
            check("没有回退到根路径 /assets 的错误资源", len(stray_root_assets) == 0, json.dumps(stray_root_assets, ensure_ascii=False))
            entry_tag = page.locator('[data-testid="deployment-entry"]').inner_text()
            check("侧栏标识当前为归档站新入口", "归档站新入口" in entry_tag, entry_tag)
            panel_visible = page.locator('[data-testid="report-receipt-panel"]').is_visible()
            check("报告页挂载归档接收协同面板", panel_visible)

            # 刷新后仍停在同一工作台
            net_before_refresh = len(net.script_style_failures())
            page.reload(wait_until="networkidle", timeout=45000)
            expect(page.get_by_role("heading", name="检测报告")).to_be_visible(timeout=15000)
            check(
                "刷新 /labdesk/report 后仍停在检测报告工作台",
                page.url.rstrip("/").endswith("/labdesk/report") and page.locator("h2").first.inner_text().strip() == "检测报告",
                page.url,
            )
            check(
                "刷新后脚本/样式失败请求数仍为 0",
                len(net.script_style_failures()) == net_before_refresh and len(net.script_style_failures()) == 0,
                json.dumps(net.script_style_failures(), ensure_ascii=False),
            )
            ctx.close()

            # ------------------------------------------------------------
            # 2) 旧入口 /report：直达报告 + 下载清单
            # ------------------------------------------------------------
            ctx_old = browser.new_context(accept_downloads=True)
            old_page = ctx_old.new_page()
            old_net = NetCollector(old_page)
            old_page.goto(f"{BASE}/report", wait_until="networkidle", timeout=45000)
            expect(old_page.get_by_role("heading", name="检测报告")).to_be_visible(timeout=15000)
            old_h2 = old_page.locator("h2").first.inner_text().strip()
            check("旧入口 /report 直达检测报告（不进运营概览）", old_h2 == "检测报告", f"h2={old_h2!r}")
            check("旧入口脚本/样式失败请求数为 0", len(old_net.script_style_failures()) == 0,
                  json.dumps(old_net.script_style_failures(), ensure_ascii=False))
            legacy_assets = [u for u in old_net.asset_200 if u.startswith(f"{BASE}/assets/")]
            check("旧入口使用根路径 /assets 原站产物", any("app-" in u and u.endswith(".js") for u in legacy_assets),
                  ", ".join(sorted(set(legacy_assets))))

            with old_page.expect_download(timeout=15000) as dl_info:
                old_page.locator('[data-testid="export"]').click()
            download = dl_info.value
            suggested = download.suggested_filename
            dl_path = Path(download.path())
            csv_text = dl_path.read_bytes().decode("utf-8-sig", errors="replace")
            check("导出清单文件名为 report.csv", suggested == "report.csv", suggested)
            check("清单 CSV 含表头与已确认示例报告", "报告编号" in csv_text and "REPO-0003" in csv_text,
                  csv_text.splitlines()[0] if csv_text else "(empty)")

            # ------------------------------------------------------------
            # 3) 完整生产构建的多页依赖：desk.html -> desk.js -> 懒加载 profile.js
            # ------------------------------------------------------------
            ctx_desk = browser.new_context()
            desk_page = ctx_desk.new_page()
            desk_net = NetCollector(desk_page)
            desk_page.goto(f"{BASE}/labdesk/desk.html", wait_until="networkidle", timeout=45000)
            expect(desk_page.get_by_role("heading", name="现场路线图册")).to_be_visible(timeout=15000)
            desk_page.locator("#open").click()
            items = desk_page.locator("#profile ol li")
            expect(items).to_have_count(3, timeout=10000)
            profile_text = desk_page.locator("#profile").inner_text()
            check("路线图册懒加载 profile 分包渲染三段剖面",
                  all(seg in profile_text for seg in ("北坡", "山脊", "东谷")), profile_text)
            profile_loaded = any("/labdesk/assets/profile-" in u and u.endswith(".js") for u in desk_net.asset_200)
            check("profile 静态依赖从 /labdesk/assets 成功加载", profile_loaded)
            check("图册页脚本/样式失败数为 0", len(desk_net.script_style_failures()) == 0,
                  json.dumps(desk_net.script_style_failures(), ensure_ascii=False))
            ctx_desk.close()

            # ------------------------------------------------------------
            # 4) REP-1 切换期双入口协同（同一 context -> 共享 localStorage）
            # ------------------------------------------------------------
            ctx_switch = browser.new_context(accept_downloads=True)
            reporter = ctx_switch.new_page()   # 报告员：旧入口 /report
            archivist = ctx_switch.new_page()  # 档案员：新目录 /labdesk/report
            rep_net = NetCollector(reporter)
            arc_net = NetCollector(archivist)

            reporter.goto(f"{BASE}/report", wait_until="networkidle", timeout=45000)
            expect(reporter.get_by_role("heading", name="检测报告")).to_be_visible(timeout=15000)

            def create_report(page, no: str, client: str, date: str) -> None:
                page.locator('[data-testid="open-create"]').click()
                page.locator('[data-testid="create-报告编号"]').fill(no)
                page.locator('[data-testid="create-委托单位"]').fill(client)
                page.locator('[data-testid="create-签发日期"]').fill(date)
                page.locator('[data-testid="submit-create"]').click()
                row = page.locator('tr[data-testid^="row-"]', has_text=no).first
                expect(row).to_be_visible(timeout=15000)

            def row_of(page, no: str):
                return page.locator('tr[data-testid^="row-"]', has_text=no).first

            # 报告员在旧页面登记 REP-1（切换前已打开的办理入口）
            create_report(reporter, "REP-1", "市环境监测站", "2026-12-10")
            check("旧入口已登记 REP-1 且只有一行",
                  reporter.locator('tr[data-testid^="row-"]', has_text="REP-1").count() == 1)

            # 档案员从新归档站直达检测报告（此时 REP-1 仍为草稿）
            archivist.goto(f"{BASE}/labdesk/report", wait_until="networkidle", timeout=45000)
            expect(archivist.get_by_role("heading", name="检测报告")).to_be_visible(timeout=15000)
            expect(archivist.locator('[data-testid="receipt-waiting-REP-1"]')).to_be_visible(timeout=15000)

            # 报告员在旧页面继续签发 REP-1
            row_of(reporter, "REP-1").locator('button[data-testid$="-签发报告"]').click()
            expect(row_of(reporter, "REP-1")).to_have_attribute("data-status", "已确认", timeout=15000)
            issue_notice = reporter.locator('[data-testid="action-notice"]').inner_text()
            check("旧入口完成 REP-1 实际签发", "已签发" in issue_notice or "当前状态「已确认」" in issue_notice, issue_notice)

            # 新入口通过 storage 同步实时出现「领取归档」
            collect_btn = archivist.locator('[data-testid="collect-report-REP-1"]')
            expect(collect_btn).to_be_visible(timeout=15000)
            check("新入口实时同步到 REP-1 已签发并给出领取动作", collect_btn.is_enabled())

            # 档案员从新目录领取实际签发材料
            collect_btn.click()
            expect(archivist.locator('[data-testid="receipt-done-REP-1"]')).to_be_visible(timeout=15000)
            done_text = archivist.locator('[data-testid="receipt-done-REP-1"]').inner_text()
            check("新入口领取后显示已归档 ARCH-REP-1", "ARCH-REP-1" in done_text, done_text)
            ledger_text = archivist.locator('[data-testid="receipt-ledger"]').inner_text()
            check("回执台账记录 REP-1 -> ARCH-REP-1", "REP-1" in ledger_text and "ARCH-REP-1" in ledger_text)
            msg = archivist.locator('[data-testid="receipt-message"]').inner_text()
            check("领取回执提示实际归档接收", "已领取并归档报告 REP-1" in msg, msg)

            state = archivist.evaluate(
                """() => {
                  const e = JSON.parse(localStorage.getItem('lab-analysis-desk:entries') || '{}');
                  const r = JSON.parse(localStorage.getItem('lab-analysis-desk:archive-receipts') || '[]');
                  return {
                    repRows: (e.report || []).filter(x => x['报告编号'] === 'REP-1'),
                    arcRows: (e.archive || []).filter(x => x['档案编号'] === 'ARCH-REP-1'),
                    receipts: r.filter(x => x.reportNo === 'REP-1'),
                  };
                }"""
            )
            check("存储中 REP-1 报告仅一份且为已确认签发",
                  len(state["repRows"]) == 1 and state["repRows"][0]["status"] == "已确认"
                  and bool(state["repRows"][0].get("issuanceId")), json.dumps(state, ensure_ascii=False))
            check("存储中 ARCH-REP-1 档案仅一笔且已确认",
                  len(state["arcRows"]) == 1 and state["arcRows"][0]["status"] == "已确认",
                  json.dumps(state["arcRows"], ensure_ascii=False))
            check("回执台账中 REP-1 仅一条", len(state["receipts"]) == 1
                  and state["receipts"][0]["archiveNo"] == "ARCH-REP-1",
                  json.dumps(state["receipts"], ensure_ascii=False))
            issuance_id = state["repRows"][0]["issuanceId"]

            # 幂等重试：新入口桥、旧入口桥、旧页重复点签发、新入口再次调用领取
            again_new = archivist.evaluate("() => window.LabDesk.collectReport('REP-1')")
            again_old = reporter.evaluate("() => window.LabDesk.collectReport('REP-1')")
            check("新入口重复领取返回 ALREADY_RECEIVED", again_new["code"] == "ALREADY_RECEIVED", json.dumps(again_new, ensure_ascii=False))
            check("旧入口重试领取返回 ALREADY_RECEIVED", again_old["code"] == "ALREADY_RECEIVED", json.dumps(again_old, ensure_ascii=False))

            row_of(reporter, "REP-1").locator('button[data-testid$="-签发报告"]').click()
            expect(reporter.locator('[data-testid="action-notice"]')).to_contain_text("重复操作未生成新的签发状态", timeout=10000)
            check("旧页重复签发被幂等吸收，未形成第二份签发", True)
            for _ in range(2):
                archivist.evaluate("() => window.LabDesk.collectReport('REP-1')")

            state2 = archivist.evaluate(
                """() => {
                  const e = JSON.parse(localStorage.getItem('lab-analysis-desk:entries') || '{}');
                  const r = JSON.parse(localStorage.getItem('lab-analysis-desk:archive-receipts') || '[]');
                  return {
                    repCount: (e.report || []).filter(x => x['报告编号'] === 'REP-1').length,
                    arcCount: (e.archive || []).filter(x => x['档案编号'] === 'ARCH-REP-1').length,
                    receiptCount: r.filter(x => x.reportNo === 'REP-1').length,
                    issuance: (e.report || []).find(x => x['报告编号'] === 'REP-1')?.issuanceId,
                  };
                }"""
            )
            check("多次重试后仍只有一份 REP-1 / 一笔档案 / 一条回执，签发标识不变",
                  state2["repCount"] == 1 and state2["arcCount"] == 1 and state2["receiptCount"] == 1
                  and state2["issuance"] == issuance_id, json.dumps(state2, ensure_ascii=False))

            # 报告员在旧页面撤回 REP-1
            row_of(reporter, "REP-1").locator('button[data-testid$="-撤回记录"]').click()
            expect(row_of(reporter, "REP-1")).to_have_attribute("data-status", "已撤回", timeout=15000)

            # 新入口领件入口区分：先前已归档 vs 本次不可再领
            prev_btn = archivist.locator('[data-testid="receipt-previous-REP-1"]')
            expect(prev_btn).to_be_visible(timeout=15000)
            prev_text = prev_btn.inner_text()
            check("撤回后新入口显示「先前已归档 ARCH-REP-1」",
                  "先前已归档" in prev_text and "ARCH-REP-1" in prev_text, prev_text)
            state_badge = archivist.locator('[data-testid="receipt-state-REP-1"]').inner_text()
            check("撤回后状态徽标区分历史归档", "先前已归档" in state_badge, state_badge)
            check("撤回后不再出现可点击的领取按钮", archivist.locator('[data-testid="collect-report-REP-1"]').count() == 0)
            after_withdraw = archivist.evaluate("() => window.LabDesk.collectReport('REP-1')")
            check("撤回后重试领取返回 PREVIOUSLY_ARCHIVED 且不新增",
                  after_withdraw["code"] == "PREVIOUSLY_ARCHIVED" and after_withdraw["ok"] is True,
                  json.dumps(after_withdraw, ensure_ascii=False))

            state3 = archivist.evaluate(
                """() => {
                  const e = JSON.parse(localStorage.getItem('lab-analysis-desk:entries') || '{}');
                  const r = JSON.parse(localStorage.getItem('lab-analysis-desk:archive-receipts') || '[]');
                  return { arc: (e.archive||[]).filter(x=>x['档案编号']==='ARCH-REP-1').length,
                           rcpt: r.filter(x=>x.reportNo==='REP-1').length };
                }"""
            )
            check("撤回与重试后档案/回执数量仍为 1", state3["arc"] == 1 and state3["rcpt"] == 1, json.dumps(state3))

            # 新入口刷新：历史归档凭证持久保留，仍停在 /labdesk/report
            archivist.reload(wait_until="networkidle", timeout=45000)
            expect(archivist.get_by_role("heading", name="检测报告")).to_be_visible(timeout=15000)
            expect(archivist.locator('[data-testid="receipt-previous-REP-1"]')).to_be_visible(timeout=15000)
            check("新入口刷新后仍停留 /labdesk/report 且历史归档可区分",
                  archivist.url.rstrip("/").endswith("/labdesk/report"), archivist.url)

            # REP-2：撤回发生在领取之前 -> 本次不可再领，绝不生成档案
            create_report(reporter, "REP-2", "第二委托单位", "2026-12-10")
            row_of(reporter, "REP-2").locator('button[data-testid$="-撤回记录"]').click()
            expect(row_of(reporter, "REP-2")).to_have_attribute("data-status", "已撤回", timeout=15000)
            blocked = archivist.locator('[data-testid="receipt-blocked-REP-2"]')
            expect(blocked).to_be_visible(timeout=15000)
            blocked_text = blocked.inner_text()
            check("REP-2 撤回前未领取：显示已撤回·不可领取", "不可领取" in blocked_text, blocked_text)
            blocked_result = archivist.evaluate("() => window.LabDesk.collectReport('REP-2')")
            check("REP-2 领取被拒（WITHDRAWN）", blocked_result["code"] == "WITHDRAWN" and blocked_result["ok"] is False,
                  json.dumps(blocked_result, ensure_ascii=False))
            rep2_state = archivist.evaluate(
                """() => {
                  const e = JSON.parse(localStorage.getItem('lab-analysis-desk:entries') || '{}');
                  const r = JSON.parse(localStorage.getItem('lab-analysis-desk:archive-receipts') || '[]');
                  return { arc2: (e.archive||[]).filter(x=>x['档案编号']==='ARCH-REP-2').length,
                           rcpt2: r.filter(x=>x.reportNo==='REP-2').length };
                }"""
            )
            check("REP-2 没有产生任何档案或回执", rep2_state["arc2"] == 0 and rep2_state["rcpt2"] == 0, json.dumps(rep2_state))

            # 旧入口全程仍可打开原办理，且 URL 仍是 /report
            check("报告员旧页面始终停留在原入口 /report", reporter.url.rstrip("/").endswith("/report"), reporter.url)
            check("旧入口页面脚本/样式失败数为 0（切换全程）", len(rep_net.script_style_failures()) == 0,
                  json.dumps(rep_net.script_style_failures(), ensure_ascii=False))
            check("新入口协同全程脚本/样式失败数为 0", len(arc_net.script_style_failures()) == 0,
                  json.dumps(arc_net.script_style_failures(), ensure_ascii=False))

            # ------------------------------------------------------------
            # 5) 新入口「记录归档」工作台能看到实际归档接收
            # ------------------------------------------------------------
            archivist.goto(f"{BASE}/labdesk/archive", wait_until="networkidle", timeout=45000)
            expect(archivist.get_by_role("heading", name="记录归档")).to_be_visible(timeout=15000)
            archive_row = archivist.locator('tr[data-testid^="row-"]', has_text="ARCH-REP-1")
            expect(archive_row).to_be_visible(timeout=15000)
            expect(archive_row).to_have_attribute("data-status", "已确认", timeout=10000)
            check("新入口 /labdesk/archive 可见实际接收的 ARCH-REP-1 已确认档案", True)
            check("归档工作台同样展示领取面板与历史归档区分",
                  archivist.locator('[data-testid="report-receipt-panel"]').is_visible()
                  and archivist.locator('[data-testid="receipt-previous-REP-1"]').is_visible())
            ctx_switch.close()

            browser.close()
    finally:
        server_proc.terminate()
        try:
            server_proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            server_proc.kill()
        log_f.close()

    failed = [r for r in results if not r[1]]
    print("\n================ 核对汇总 ================")
    print(f"共 {len(results)} 项，通过 {len(results) - len(failed)}，失败 {len(failed)}")
    for name, ok, detail in results:
        if not ok:
            print(f"  FAIL: {name} :: {detail}")
    print("==========================================")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
