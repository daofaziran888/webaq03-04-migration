/**
 * 检测报告 → 归档接收 的迁移协同领域逻辑。
 *
 * 切换期间同一份 REP-1 可能被两个入口同时操作：
 * - 报告员在原站旧入口（/report，根路径构建）继续签发；
 * - 档案员在归档站新入口（/labdesk/report 或 /labdesk/archive，子路径构建）领取。
 *
 * 本模块保证：
 * 1. 同一份报告只有一个签发状态与一个签发标识，重复签发是幂等的，不会各形成一份；
 * 2. 档案员只受理「当次实际签发（状态=已确认）且仍可取得」的报告；
 * 3. 领取以 (报告编号, 签发标识) 为幂等键，重试/双入口并发都只生成一笔档案与一条回执；
 * 4. 报告撤回后，领件视图区分「先前已归档（回执仍在）」与「本次不可再领（无回执）」。
 */
import { readStorage, saveRows } from '@/data/local-store'
import { findReceipt, listReceipts, saveReceipts, type ArchiveReceipt } from '@/data/receipt-store'
import type { ActionResult, EntryRow } from '@/data/types'

export const REPORT_MODULE = 'report'
export const ARCHIVE_MODULE = 'archive'
export const ISSUE_ACTION = '签发报告'
export const WITHDRAW_ACTION = '撤回记录'
export const DEFAULT_ARCHIVE_YEARS = '永久'

export type CollectCode =
  | 'COLLECTED'
  | 'ALREADY_RECEIVED'
  | 'PREVIOUSLY_ARCHIVED'
  | 'NOT_ISSUED'
  | 'WITHDRAWN'
  | 'NOT_FOUND'

export interface CollectResult extends ActionResult {
  code: CollectCode
  receipt?: ArchiveReceipt
}

export type ReceiptPhase =
  | 'collectible'
  | 'already-archived'
  | 'withdrawn-archived'
  | 'withdrawn-uncollected'
  | 'not-issued'

export interface ReportReceiptView {
  report: EntryRow
  reportNo: string
  status: string
  issuanceId: string
  receipt: ArchiveReceipt | null
  phase: ReceiptPhase
  canCollect: boolean
  badge: string
  detail: string
}

/** REP-1 -> ARCH-REP-1；去掉路径/特殊字符，保证档案编号在两个入口一致。 */
export function archiveNoFor(reportNo: string): string {
  const clean = reportNo
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return `ARCH-${clean || 'REPORT'}`
}

export function reportNoOf(report: EntryRow): string {
  return String(report['报告编号'] ?? '').trim()
}

/**
 * 本次签发的稳定标识。
 * 经过签发动作的报告会带 issuanceId；直接播种的已签发报告（例如验收夹具）
 * 用「报告编号 + 签发日期」推导，保证两个入口算出同一个幂等键。
 */
export function issuanceKeyOf(report: EntryRow): string {
  const explicit = String(report.issuanceId ?? '').trim()
  if (explicit) return explicit
  const reportNo = reportNoOf(report) || 'UNKNOWN'
  const issuedDate = String(report.issuedAt ?? report['签发日期'] ?? 'unknown').trim() || 'unknown'
  return `ISS-${reportNo.toUpperCase()}-${issuedDate}`
}

export function newIssuanceId(reportNo: string): string {
  const rand = Math.random().toString(36).slice(2, 8)
  return `ISS-${reportNo.trim().toUpperCase()}-${Date.now().toString(36)}-${rand}`
}

function todayISO(): string {
  return new Date().toISOString().slice(0, 10)
}

function nowISO(): string {
  return new Date().toISOString()
}

function makeReceiptId(reportNo: string): string {
  return `RCP-${reportNo.trim().toUpperCase()}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

/**
 * 领取一份已实际签发的报告。整个函数同步完成「读最新状态 → 校验 → 写档案行 → 写回执」，
 * JavaScript 单线程内不会被另一个点击任务穿插；跨标签页的下一次调用会重新读盘，
 * 因而命中幂等分支。
 */
export function collectReport(reportNoInput: string, actor = '档案员（归档站）'): CollectResult {
  const reportNo = reportNoInput.trim()
  if (!reportNo) {
    return { ok: false, code: 'NOT_FOUND', message: '缺少报告编号，无法领取' }
  }

  const entries = readStorage()
  const reports = entries[REPORT_MODULE] ?? []
  const report = reports.find((row) => reportNoOf(row) === reportNo)
  if (!report) {
    return { ok: false, code: 'NOT_FOUND', message: `没有找到报告编号为 ${reportNo} 的检测报告` }
  }

  const status = String(report.status ?? '')
  const issuanceId = issuanceKeyOf(report)
  const currentReceipt = findReceipt(reportNo, issuanceId)

  // 1) 报告已撤回：优先区分「先前已归档」与「本次不可再领」。
  //    撤回保留原签发标识与历史回执，旧领件入口仍能出示先前归档凭证；
  //    但撤回后的当次签发不得再生成新的领取/档案。
  if (status === '已撤回') {
    const previous = currentReceipt ?? findReceipt(reportNo)
    if (previous) {
      return {
        ok: true,
        code: 'PREVIOUSLY_ARCHIVED',
        receipt: previous,
        message: `报告 ${reportNo} 已撤回；此前已于 ${previous.receivedAt} 归档（档案号 ${previous.archiveNo}），原领件入口保留该归档记录；本次签发不可再领`,
      }
    }
    return {
      ok: false,
      code: 'WITHDRAWN',
      message: `报告 ${reportNo} 已撤回且没有历史归档回执，本次签发不可再领`,
    }
  }

  // 2) 本次签发已经领取过：任何重试/双入口重复点击都直接返回已有回执。
  if (currentReceipt) {
    return {
      ok: true,
      code: 'ALREADY_RECEIVED',
      receipt: currentReceipt,
      message: `报告 ${reportNo} 已归档接收（档案号 ${currentReceipt.archiveNo}，回执 ${currentReceipt.receiptId}），不重复办理`,
    }
  }

  // 3) 只有「已确认」（实际签发）的报告才能被档案员受理。
  if (status !== '已确认') {
    return {
      ok: false,
      code: 'NOT_ISSUED',
      message: `报告 ${reportNo} 当前状态为「${status || '未知'}」，尚未实际签发，档案员只能领取当次已签发的材料`,
    }
  }

  // 4) 首次领取：在同一同步临界区内生成唯一档案行 + 回执。
  const archiveRows = [...(readStorage()[ARCHIVE_MODULE] ?? [])]
  const deterministicArchiveNo = archiveNoFor(reportNo)
  let archiveRow = archiveRows.find((row) => String(row['档案编号'] ?? '').trim() === deterministicArchiveNo)

  let archiveRowId: number
  if (archiveRow) {
    // 极端情况下档案行已存在但回执缺失（如旧操作在写回执前中断）：复用该行，绝不另建一笔档案。
    archiveRowId = Number(archiveRow.id)
  } else {
    archiveRowId = archiveRows.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0) + 1
    archiveRow = {
      id: archiveRowId,
      status: '已确认',
      pending: false,
      abnormal: false,
      '档案编号': deterministicArchiveNo,
      '归档日期': todayISO(),
      '保存年限': DEFAULT_ARCHIVE_YEARS,
      '登记编号': `RCP-${reportNo}`,
      '负责人': actor,
      '生效版本': String(report['生效版本'] ?? 'v1'),
      '附注': `由检测报告 ${reportNo} 实际签发（${issuanceId}）后从归档站领取接收`,
      sourceReportNo: reportNo,
      issuanceId,
      receivedAt: nowISO(),
    }
    archiveRows.push(archiveRow)
    saveRows(ARCHIVE_MODULE, archiveRows)
  }

  const receipt: ArchiveReceipt = {
    receiptId: makeReceiptId(reportNo),
    reportNo,
    reportRowId: Number(report.id),
    issuanceId,
    archiveNo: deterministicArchiveNo,
    archiveRowId,
    issuedAt: String(report.issuedAt ?? report['签发日期'] ?? todayISO()),
    receivedAt: nowISO(),
    actor,
    status: 'received',
  }
  saveReceipts([...listReceipts(), receipt])

  return {
    ok: true,
    code: 'COLLECTED',
    receipt,
    message: `已领取并归档报告 ${reportNo}：生成档案 ${deterministicArchiveNo}（回执 ${receipt.receiptId}）`,
  }
}

/** 组装领件面板所需的逐报告视图模型（始终读最新存储）。 */
export function listReportReceiptViews(): ReportReceiptView[] {
  const reports = readStorage()[REPORT_MODULE] ?? []
  return [...reports]
    .sort((a, b) => Number(a.id) - Number(b.id))
    .map((report) => {
      const reportNo = reportNoOf(report) || `#${report.id}`
      const status = String(report.status ?? '')
      const issuanceId = issuanceKeyOf(report)
      const current = findReceipt(reportNo, issuanceId)
      const previous = current ?? findReceipt(reportNo)

      let phase: ReceiptPhase
      let canCollect = false
      let badge: string
      let detail: string

      if (status === '已确认' && current) {
        phase = 'already-archived'
        badge = `已归档 ${current.archiveNo}`
        detail = `签发标识 ${issuanceId}；接收时间 ${current.receivedAt}；回执 ${current.receiptId}`
      } else if (status === '已确认') {
        phase = 'collectible'
        canCollect = true
        badge = '待领取'
        detail = `当次已签发（${issuanceId}），可从归档站领取`
      } else if (status === '已撤回' && previous) {
        phase = 'withdrawn-archived'
        badge = `先前已归档 ${previous.archiveNo}`
        detail = `报告已撤回；保留 ${previous.receivedAt} 的归档回执（${previous.receiptId}），本次不可再领`
      } else if (status === '已撤回') {
        phase = 'withdrawn-uncollected'
        badge = '已撤回 · 不可领取'
        detail = '报告撤回前未完成归档接收，本次签发不再可领'
      } else {
        phase = 'not-issued'
        badge = `未签发（${status || '草稿'}）`
        detail = '只有实际签发为「已确认」的报告才能被档案员领取'
      }

      return {
        report,
        reportNo,
        status,
        issuanceId,
        receipt: (phase === 'already-archived' ? current : previous) ?? null,
        phase,
        canCollect,
        badge,
        detail,
      }
    })
}
