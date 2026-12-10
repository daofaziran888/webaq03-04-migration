# 实验室分析记录

登记送检样品与检测项目，管理试剂标液与质控核查，生成分析报告与归档记录。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

默认构建按归档站子路径 `base=/labdesk/` 输出到 `frontend/dist`，可整体部署到归档站
`/labdesk/` 目录；`/labdesk/report` 等深链需要静态服务器把未知路径回退到
`/labdesk/index.html`（刷新才不会 404 或落到运营概览）。

## 迁移到内网归档站 /labdesk/

检测报告工作台已支持子路径部署，并保留原站根入口：

- `make deploy-build`：分别构建
  - `deploy/labdesk/`（`VITE_BASE=/labdesk/`，归档站新入口，含 `desk.html`
    多页入口与懒加载 `profile` 分包等全部静态依赖）；
  - `deploy/original/`（`VITE_BASE=/`，原报告入口，`/report` 继续直达检测报告）。
- `make serve`：启动零依赖同源双挂载服务（默认 `http://127.0.0.1:8080`），
  新入口 `http://127.0.0.1:8080/labdesk/report`，旧入口 `http://127.0.0.1:8080/report`。
- `make verify`：用 Playwright 跑 `verify/e2e_migration.py` 的 43 项上线核对
  （资源失败计数、刷新保持、旧入口直达、清单下载、REP-1 双入口签发/领取幂等、
  撤回区分、实际归档接收）。
- 生产 nginx 参考配置与完整规则见 [`deploy/README.md`](deploy/README.md) 与
  [`deploy/nginx-labdesk.conf`](deploy/nginx-labdesk.conf)。

切换期同一份 REP-1 的协同规则（单一签发状态、领取幂等、撤回后「先前已归档 /
本次不可再领」区分、跨标签页存储同步）集中在
`frontend/src/domain/archive-receipt.ts` 与 `frontend/src/data/receipt-store.ts`，
界面入口为检测报告/记录归档工作台中的「报告归档接收」面板。

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 样品登记 | `sample` | 样品登记 | 样品编号、样品名称、采样点位 |
| 检测项目 | `project` | 检测项目 | 样品编号、检测指标、检测标准 |
| 试剂管理 | `reagent` | 试剂管理 | 试剂名称、批号信息、有效期 |
| 仪器登记 | `instrument` | 仪器登记 | 仪器编号、仪器名称、检定日期 |
| 分析记录 | `analysis` | 分析记录 | 样品编号、检测值、方法编号 |
| 标准曲线 | `curve` | 标准曲线 | 曲线编号、相关系数、截距值 |
| 质控样 | `qc` | 质控样 | 质控编号、标称值、实测值 |
| 空白实验 | `blank` | 空白实验 | 空白编号、检测指标、空白值 |
| 平行样 | `parallel` | 平行样 | 样品编号、平行序号、相对偏差 |
| 结果复核 | `review` | 结果复核 | 分析编号、复核结论、复核人 |
| 检测报告 | `report` | 检测报告 | 报告编号、委托单位、签发日期 |
| 温湿度记 | `room` | 温湿度记 | 房间编号、温度读数、湿度读数 |
| 废液记录 | `waste` | 废液记录 | 废液类别、产生量、处置方式 |
| 器皿清洗 | `clean` | 器皿清洗 | 器皿名称、清洗方式、清洗日期 |
| 标准溶液 | `solution` | 标准溶液 | 溶液名称、配制浓度、配制日期 |
| 记录归档 | `archive` | 记录归档 | 档案编号、归档日期、保存年限 |
| 样品追溯 | `trace` | 样品追溯 | 样品编号、流转节点、当前状态 |
| 分析交接 | `handover` | 分析交接 | 交班人员、接班人员、待检样品 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `lab-analysis-desk:entries` 这一项，或调用 `resetModule(模块)`。
