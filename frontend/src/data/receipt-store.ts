import { RECEIPTS_STORAGE_KEY, notifyStoreChange } from './local-store'

/**
 * 归档领取回执台账。
 *
 * 一份检测报告的「当次签发」对应唯一签发标识 issuanceId；档案员每领取一次
 * 实际签发的材料，就追加一条回执并在 archive 模块生成一条已确认归档记录。
 * 回执以 (报告编号, issuanceId) 为幂等键：重复点击、重试旧页未完成操作、
 * 新旧两个入口同时领取，都只能得到同一条回执 / 同一笔档案。
 */
export interface ArchiveReceipt {
  /** 回执编号，如 RCP-REP-1-lx2f */
  receiptId: string
  /** 检测报告编号（业务主键），如 REP-1 */
  reportNo: string
  /** 报告行 id */
  reportRowId: number
  /** 本次签发的稳定标识（报告行 issuanceId，或由编号+签发日期推导） */
  issuanceId: string
  /** 生成的档案编号，如 ARCH-REP-1 */
  archiveNo: string
  /** 对应 archive 模块行 id（已存在同号档案时复用） */
  archiveRowId: number | null
  /** 报告签发时间（ISO 或原始签发日期） */
  issuedAt: string
  /** 实际领取/接收时间 ISO */
  receivedAt: string
  /** 领取人/角色 */
  actor: string
  /** 回执状态：received = 已实际接收 */
  status: 'received'
}

function hasStorage(): boolean {
  return typeof window !== 'undefined' && !!window.localStorage
}

export function listReceipts(): ArchiveReceipt[] {
  if (!hasStorage()) return []
  const raw = window.localStorage.getItem(RECEIPTS_STORAGE_KEY)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as ArchiveReceipt[]
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function saveReceipts(receipts: ArchiveReceipt[]): void {
  if (hasStorage()) {
    window.localStorage.setItem(RECEIPTS_STORAGE_KEY, JSON.stringify(receipts))
  }
  notifyStoreChange({ key: RECEIPTS_STORAGE_KEY, source: 'local' })
}

export function findReceipt(reportNo: string, issuanceId?: string): ArchiveReceipt | undefined {
  const receipts = listReceipts()
  if (issuanceId) {
    return receipts.find((item) => item.reportNo === reportNo && item.issuanceId === issuanceId)
  }
  // 撤回后查看原领件入口：取该报告最近一条回执（先前已归档的凭证）。
  return receipts
    .filter((item) => item.reportNo === reportNo)
    .sort((a, b) => (a.receivedAt < b.receivedAt ? 1 : -1))[0]
}
