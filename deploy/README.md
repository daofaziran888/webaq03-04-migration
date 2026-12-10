# 检测报告工作台 → 内网归档站 `/labdesk/` 迁移部署

本目录包含迁移后的**完整生产构建**与零依赖同源双挂载静态服务，用来上线并核对：

- 新归档站入口：`http://<归档站>/labdesk/report`（子路径构建，`base=/labdesk/`）；
- 原报告入口：`http://<原站>/report`（根路径构建，`base=/`），旧链接继续直达检测报告；
- 两套构建同源挂载时共享浏览器 `localStorage`，切换期同一份 `REP-1` 的签发与归档领取
  落在同一状态上，回执台账保证领取幂等、撤回可区分。

## 目录

```text
deploy/
├── server.mjs              # 零依赖 Node 静态服务：/  -> original/，/labdesk/ -> labdesk/
├── nginx-labdesk.conf      # 生产 nginx 参考配置（alias + SPA try_files）
├── labdesk/                # 归档站新目录产物（VITE_BASE=/labdesk/，完整构建）
│   ├── index.html          #   引用 /labdesk/assets/app-*.js|css、polyfill
│   ├── desk.html           #   路线图册多页入口
│   └── assets/             #   全部哈希资源，含 desk 的懒加载 profile 分包
└── original/               # 原报告入口产物（VITE_BASE=/，完整构建）
    ├── index.html          #   引用 /assets/app-*.js|css
    ├── desk.html
    └── assets/
```

> 「完整生产构建及其静态资源依赖」= 两个 HTML 入口（`index.html` 工作台、
> `desk.html` 路线图册）+ `assets/` 下全部 JS/CSS/modulepreload polyfill 以及
> `desk.js` 动态 `import()` 的 `profile-*.js` 分包。只拷 `index.html` 或只拷主包
> 都会在子路径下缺资源。

## 一键构建并启动（本机核对）

```bash
cd /workspace
make deploy-build     # 分别用 VITE_BASE=/labdesk/ 与 VITE_BASE=/ 产出两套目录
make serve            # node deploy/server.mjs，默认 127.0.0.1:8080
# 自定义：HOST=0.0.0.0 PORT=8080 node deploy/server.mjs
```

打开：

| 入口 | 地址 | 预期 |
| --- | --- | --- |
| 新归档站 · 检测报告 | `http://127.0.0.1:8080/labdesk/report` | 标题「检测报告」，脚本/样式 0 失败，刷新停留本页 |
| 新归档站 · 记录归档 | `http://127.0.0.1:8080/labdesk/archive` | 可见「待领取检测报告」面板与已接收档案 |
| 原报告入口 | `http://127.0.0.1:8080/report` | 直达「检测报告」（不是「运营概览」），可导出 `report.csv` |
| 路线图册（多页依赖） | `http://127.0.0.1:8080/labdesk/desk.html` | 点「查看沿线剖面」加载 profile 分包，渲染三段路线 |
| 健康检查 | `http://127.0.0.1:8080/healthz` | `ok` |

## 自动化上线核对

```bash
make verify
# 或指定端口：VERIFY_PORT=8123 /opt/webaq01-browser/bin/python -I verify/e2e_migration.py
```

`verify/e2e_migration.py` 用 Playwright + 系统 Chromium 自动完成 43 项断言，
包括新入口资源失败计数、刷新保持、旧入口直达与 CSV 下载、多页分包、
REP-1 双入口签发/领取/幂等重试/撤回区分/REP-2 撤回拒领、归档页实际接收。
脚本会自行拉起 `deploy/server.mjs`（默认 8123）并在结束后关闭。

单元层面的迁移不变量见 `frontend/src/domain/archive-receipt.test.ts`
（`cd frontend && npm test`，共 42 个用例）。

## 生产 nginx 部署要点

参考 `nginx-labdesk.conf`：

1. 把 `deploy/labdesk/` 整体放到归档站的 `/srv/archive/labdesk/`，
   `location /labdesk/` 用 `alias` 指过去，并配置
   `try_files $uri $uri/ /labdesk/index.html;`（深链刷新回退）。
2. 原站根路径产物（`deploy/original/`）保留在原站点根目录，
   `location /` 同样 `try_files ... /index.html`，**不要**把 `/report`
   重定向到 `/`（那会把报告员送到运营概览）。
3. `/labdesk/assets/` 与 `/assets/` 对哈希资源设置长缓存，HTML 不缓存。
4. 若归档站与原站是**不同主机/来源**，浏览器 localStorage 不共享，切换期的
   跨入口协同需要服务端状态；本仓库按任务数据层约定（localStorage）实现的是
   同源双路径挂载，`deploy/server.mjs` 与参考 nginx 配置均为该拓扑。

## 切换期 REP-1 业务规则（已在代码与 E2E 中固化）

- 签发动作幂等：报告已是「已确认」并带 `issuanceId` 时，旧页重复点
  「签发报告」只返回当前签发标识，不会产生第二份 REP-1 状态。
- 领取幂等键为 `(报告编号, 本次签发标识)`：首次领取在 `archive` 模块生成
  唯一 `ARCH-REP-1`（已确认）并写一条回执
  `lab-analysis-desk:archive-receipts`；重复点击、旧页重试、新旧入口并发
  都只返回同一条回执，绝不重复建档。
- 报告撤回后：
  - 已有回执 → 领件入口显示「先前已归档 ARCH-REP-1」，保留凭证，本次不可再领；
  - 无回执 → 显示「已撤回 · 不可领取」，领取被拒绝（`WITHDRAWN`）。
- 数据层每次动作都从 localStorage 最新快照读改写，并监听同源 `storage` 事件
  跨标签页/跨路径同步；旧入口标签页持有陈旧快照也不会覆盖新入口的写入。
- 页面内还暴露了确定性验收桥 `window.LabDesk`
  （`issueReport / withdrawReport / collectReport / reportViews / receipts`），
  与界面按钮走同一套逻辑。

## 回滚

原入口产物 `deploy/original/` 始终保留根路径构建；若新目录出现问题，
归档站可先摘除 `/labdesk/` 的 nginx 映射，同事仍通过原站 `/report`
查询与导出已确认报告，已领取的回执与档案保存在各浏览器同源 localStorage 中。
