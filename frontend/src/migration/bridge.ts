import { runAction } from '@/api/local-service'
import {
  collectReport,
  listReportReceiptViews,
  type CollectResult,
  type ReportReceiptView,
} from '@/domain/archive-receipt'
import { listReceipts, type ArchiveReceipt } from '@/data/receipt-store'

/**
 * 迁移协同验收桥：页面内的确定性入口，供上线核对脚本 / 浏览器控制台使用。
 * 所有函数都走与界面按钮完全相同的领域与落盘逻辑，不另建状态。
 */
export interface LabDeskBridge {
  version: string
  issueReport: (id: number) => ReturnType<typeof runAction>
  withdrawReport: (id: number) => ReturnType<typeof runAction>
  collectReport: (reportNo: string, actor?: string) => CollectResult
  reportViews: () => ReportReceiptView[]
  receipts: () => ArchiveReceipt[]
}

declare global {
  interface Window {
    LabDesk?: LabDeskBridge
  }
}

export function installLabDeskBridge(): void {
  if (typeof window === 'undefined') return
  const bridge: LabDeskBridge = {
    version: '2026-12-migration',
    issueReport: (id: number) => runAction('report', id, '签发报告'),
    withdrawReport: (id: number) => runAction('report', id, '撤回记录'),
    collectReport: (reportNo: string, actor?: string) => collectReport(reportNo, actor),
    reportViews: () => listReportReceiptViews(),
    receipts: () => listReceipts(),
  }
  window.LabDesk = bridge
}
