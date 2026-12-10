# 上线核对结果（2026-12-10）

## 自动化结果

| 核对项 | 命令 | 结果 |
| --- | --- | --- |
| TypeScript 类型检查 | `cd frontend && npm run typecheck` | 通过（`vue-tsc --noEmit` 无错误） |
| 单元测试 | `cd frontend && npm test` | 2 个测试文件、**42/42 通过**（含新增 `archive-receipt.test.ts` 11 项） |
| 两套生产构建 | `make deploy-build` | `deploy/labdesk`（base `/labdesk/`）与 `deploy/original`（base `/`）均构建成功，含 desk.html 与懒加载 profile 分包 |
| 端到端上线核对 | `/opt/webaq01-browser/bin/python -I verify/e2e_migration.py` | **43/43 通过**，进程退出码 0 |
| 行内领取按钮探针 | `VERIFY_BASE=http://127.0.0.1:8080 ... verify/probe_row_collect.py` | PASS（REP-ROW：1 报告 / 1 档案 / 1 回执，脚本样式 0 失败） |
| 常驻服务冒烟 | Playwright 访问 `http://127.0.0.1:8080/labdesk/report` 与 `/report` | 两个入口标题正确，脚本/样式失败均为 0，全部请求 200 |

## 故障复现（修复前）

用修复前的根路径产物（`base=/`）部署到 `/labdesk/` 目录并以 SPA 回退服务复现，
Playwright 记录到恰好 3 个公开资源 404/`ERR_ABORTED`，`#app` 为空、检测报告标题不出现：

1. `GET /assets/app-*.js`（主脚本，resourceType=script）
2. `GET /assets/modulepreload-polyfill-*.js`（modulepreload，resourceType=script）
3. `GET /assets/app-*.css`（样式表，resourceType=stylesheet）

修复后上述资源在新入口均为 `/labdesk/assets/...` 且 200，失败数为 0。

## E2E 覆盖的业务不变量（REP-1 切换场景）

- 旧入口 `/report` 登记并签发 REP-1；新入口 `/labdesk/report` 经同源 storage 事件
  实时出现「领取归档」；
- 领取后存储中 REP-1 报告仅 1 份且为「已确认」（带唯一 issuanceId），
  `ARCH-REP-1` 档案仅 1 笔（已确认），回执台账仅 1 条；
- 新入口重复领取、旧入口桥接重试、旧页重复点「签发报告」、连续多次重试后，
  数量与签发标识均不变（幂等）；
- 旧页撤回 REP-1 后，新入口显示「先前已归档 ARCH-REP-1」，无领取按钮，
  重试返回 `PREVIOUSLY_ARCHIVED` 且不新增档案；刷新后凭证仍在且 URL 仍为
  `/labdesk/report`；
- REP-2 在领取前撤回：显示「已撤回 · 不可领取」，领取返回 `WITHDRAWN`，
  不产生 ARCH-REP-2 档案/回执；
- 新入口 `/labdesk/archive` 可见实际接收的 `ARCH-REP-1`；
- 旧入口在整个切换过程中始终停留在 `/report` 并可继续办理，脚本/样式 0 失败；
- 旧入口导出 `report.csv` 成功，表头含「报告编号」且包含已确认示例；
- `/labdesk/desk.html` 点击「查看沿线剖面」成功加载懒加载 `profile-*.js`，
  渲染北坡/山脊/东谷三段。

## 当前运行

- 常驻部署服务：`node /workspace/deploy/server.mjs`（`127.0.0.1:8080`，
  日志 `/tmp/labdesk-server-8080.log`，PID 3459，已脱离会话由 init 托管）。
- 健康检查：`curl http://127.0.0.1:8080/healthz` → `ok`。
