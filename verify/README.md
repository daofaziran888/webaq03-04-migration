# 上线核对脚本（Playwright + 系统 Chromium）

这些脚本用于在真实浏览器里核对 `/labdesk/` 子路径迁移与 REP-1 切换协同，
不依赖额外的 npm 依赖；使用镜像内已安装 Playwright 的 Python 环境：

```bash
# 推荐：构建两套部署产物并运行 43 项端到端核对（脚本会自行拉起 deploy/server.mjs:8123）
make verify

# 或直接运行（先执行 make deploy-build）
/opt/webaq01-browser/bin/python -I verify/e2e_migration.py
```

环境变量：

- `VERIFY_PORT`：E2E 脚本自带服务器端口，默认 `8123`。

`e2e_migration.py` 覆盖：

1. `/labdesk/report` 标题「检测报告」、脚本/样式失败请求为 0、资源全部走
   `/labdesk/assets/`；刷新后仍停在同一工作台且失败数仍为 0；
2. 旧入口 `/report` 直达检测报告（非运营概览），根路径 `/assets` 产物 200，
   并成功下载 `report.csv` 清单；
3. 完整多页构建 `/labdesk/desk.html` 与懒加载 `profile-*.js` 分包正常；
4. 同一浏览器上下文内旧入口（`/report`）与新入口（`/labdesk/report`）共享
   localStorage：REP-1 旧页签发 → 新页实时出现「领取归档」→ 领取生成唯一
   `ARCH-REP-1` 档案与回执；重复领取、双入口重试、旧页重复签发均幂等；
5. REP-1 撤回后新入口区分「先前已归档 ARCH-REP-1」与「本次不可再领」；
   REP-2 撤回前未领取则被拒且不产生档案；
6. 新入口 `/labdesk/archive` 可见已确认的 `ARCH-REP-1`。

`probe_row_collect.py` 是行内「领取归档」按钮的补充探针，对接已常驻的
`make serve`（默认 8080）：

```bash
make serve                                   # 另一个终端
VERIFY_BASE=http://127.0.0.1:8080 \
  /opt/webaq01-browser/bin/python -I verify/probe_row_collect.py
```

单元级不变量（42 个用例）：

```bash
cd frontend && npm test
```
