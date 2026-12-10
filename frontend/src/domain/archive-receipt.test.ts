// @ts-nocheck
/**
 * 迁移协同关键不变量测试：
 * - REP-1 签发只有一个状态/标识，重复签发幂等；
 * - 档案员领取只受理当次实际签发且可取得的报告；
 * - 领取幂等：重试 / 双入口 / 陈旧快照都只产生一笔档案与一条回执；
 * - 撤回后区分「先前已归档」与「本次不可再领」；
 * - 直接播种的已签发报告使用确定性签发键，跨入口一致。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { runAction } from '@/api/local-service'
import { saveRows } from '@/data/local-store'
import { listReceipts } from '@/data/receipt-store'
import {
  archiveNoFor,
  collectReport,
  issuanceKeyOf,
  listReportReceiptViews,
} from './archive-receipt'
import type { EntryRow } from '@/data/types'

const ENTRIES_KEY = 'lab-analysis-desk:entries'

function reportRow(overrides: Partial<EntryRow> = {}): EntryRow {
  return {
    id: 1,
    status: '草稿',
    pending: true,
    abnormal: false,
    报告编号: 'REP-1',
    委托单位: '北方检测委托方',
    签发日期: '2026-12-10',
    登记编号: 'REP-1',
    负责人: '报告员',
    生效版本: 'v1',
    附注: '',
    ...overrides,
  } as EntryRow
}

function archiveRow(overrides: Partial<EntryRow> = {}): EntryRow {
  return {
    id: 1,
    status: '已确认',
    pending: false,
    abnormal: false,
    档案编号: 'ARCH-SEED',
    归档日期: '2026-12-10',
    保存年限: '永久',
    登记编号: 'ARCH-SEED',
    负责人: '档案员',
    生效版本: 'v1',
    附注: '',
    ...overrides,
  } as EntryRow
}

function storedEntries(): Record<string, EntryRow[]> {
  return JSON.parse(window.localStorage.getItem(ENTRIES_KEY) ?? '{}')
}

function archiveCountFor(reportNo: string): number {
  const no = archiveNoFor(reportNo)
  return (storedEntries().archive ?? []).filter((row) => String(row['档案编号']) === no).length
}

beforeEach(() => {
  window.localStorage.clear()
})

describe('档案编号推导', () => {
  it('REP-1 稳定映射为 ARCH-REP-1', () => {
    expect(archiveNoFor('REP-1')).toBe('ARCH-REP-1')
    expect(archiveNoFor(' rep-1 ')).toBe('ARCH-REP-1')
  })
})

describe('报告签发的单一状态', () => {
  it('签发写入唯一 issuanceId；旧页重复签发不会制造第二份状态', () => {
    saveRows('report', [reportRow()])

    const first = runAction('report', 1, '签发报告')
    expect(first.ok).toBe(true)

    let report = storedEntries().report[0]
    expect(report.status).toBe('已确认')
    const issuanceId = String(report.issuanceId)
    expect(issuanceId).toMatch(/^ISS-REP-1-/)

    const second = runAction('report', 1, '签发报告')
    expect(second.ok).toBe(true)
    expect(second.message).toContain('重复操作未生成新的签发状态')

    report = storedEntries().report[0]
    expect(storedEntries().report).toHaveLength(1)
    expect(String(report.issuanceId)).toBe(issuanceId)
    expect(report.status).toBe('已确认')
  })

  it('已撤回的报告重复撤回是幂等的', () => {
    saveRows('report', [reportRow({ status: '已撤回', pending: false, abnormal: true })])
    const result = runAction('report', 1, '撤回记录')
    expect(result.ok).toBe(true)
    expect(result.message).toContain('无需重复撤回')
    expect(storedEntries().report).toHaveLength(1)
  })
})

describe('归档领取受理规则', () => {
  it('草稿/待确认（未实际签发）不可领取', () => {
    saveRows('report', [reportRow({ status: '待确认', pending: true })])
    saveRows('archive', [])

    const result = collectReport('REP-1')
    expect(result.ok).toBe(false)
    expect(result.code).toBe('NOT_ISSUED')
    expect(listReceipts()).toHaveLength(0)
    expect(storedEntries().archive ?? []).toHaveLength(0)

    const view = listReportReceiptViews()[0]
    expect(view.phase).toBe('not-issued')
    expect(view.canCollect).toBe(false)
  })

  it('已签发报告首次领取生成唯一档案与回执，之后任意重试都幂等', () => {
    saveRows('report', [
      reportRow({ status: '已确认', pending: false, issuanceId: 'ISS-REP-1-T1', issuedAt: '2026-12-10T09:00:00.000Z' }),
    ])
    saveRows('archive', [])

    const first = collectReport('REP-1')
    expect(first.code).toBe('COLLECTED')
    expect(first.ok).toBe(true)
    expect(first.receipt?.archiveNo).toBe('ARCH-REP-1')
    expect(first.receipt?.issuanceId).toBe('ISS-REP-1-T1')

    // 同一入口重复点击 / 切换后重试
    for (let i = 0; i < 3; i += 1) {
      const retry = collectReport('REP-1')
      expect(retry.code).toBe('ALREADY_RECEIVED')
      expect(retry.receipt?.receiptId).toBe(first.receipt?.receiptId)
    }

    // 模拟另一个入口（新旧条目同源共享存储）再次领取
    const otherEntry = collectReport('REP-1', '档案员（新目录）')
    expect(otherEntry.code).toBe('ALREADY_RECEIVED')

    expect(listReceipts()).toHaveLength(1)
    expect(archiveCountFor('REP-1')).toBe(1)
    const archiveRow = storedEntries().archive[0]
    expect(archiveRow.status).toBe('已确认')
    expect(String(archiveRow['档案编号'])).toBe('ARCH-REP-1')
    expect(String(archiveRow.sourceReportNo)).toBe('REP-1')
  })

  it('直接播种的已签发报告没有 issuanceId 时，两个入口用同一确定性键', () => {
    const seeded = reportRow({ status: '已确认', pending: false, '签发日期': '2026-12-10' })
    saveRows('report', [seeded])
    saveRows('archive', [])

    const key = issuanceKeyOf(seeded)
    expect(key).toBe('ISS-REP-1-2026-12-10')

    const first = collectReport('REP-1')
    expect(first.code).toBe('COLLECTED')
    expect(first.receipt?.issuanceId).toBe(key)

    const second = collectReport('REP-1')
    expect(second.code).toBe('ALREADY_RECEIVED')
    expect(listReceipts()).toHaveLength(1)
    expect(archiveCountFor('REP-1')).toBe(1)
  })

  it('报告撤回前未领取：本次不可再领，且不产生档案', () => {
    saveRows('report', [reportRow({ status: '已撤回', pending: false, abnormal: true })])
    saveRows('archive', [])

    const result = collectReport('REP-1')
    expect(result.ok).toBe(false)
    expect(result.code).toBe('WITHDRAWN')

    const view = listReportReceiptViews()[0]
    expect(view.phase).toBe('withdrawn-uncollected')
    expect(view.badge).toContain('不可领取')
    expect(view.canCollect).toBe(false)
    expect(listReceipts()).toHaveLength(0)
    expect(archiveCountFor('REP-1')).toBe(0)
  })

  it('先归档后撤回：原领件入口保留先前回执并区分本次不可再领，重试不新增档案', () => {
    saveRows('report', [
      reportRow({ status: '已确认', pending: false, issuanceId: 'ISS-REP-1-LIVE', issuedAt: '2026-12-10T08:00:00.000Z' }),
    ])
    saveRows('archive', [])

    const received = collectReport('REP-1')
    expect(received.code).toBe('COLLECTED')

    // 报告员在旧页面随后撤回 REP-1
    const withdrawn = runAction('report', 1, '撤回记录')
    expect(withdrawn.ok).toBe(true)
    expect(storedEntries().report[0].status).toBe('已撤回')

    const view = listReportReceiptViews().find((item) => item.reportNo === 'REP-1')!
    expect(view.phase).toBe('withdrawn-archived')
    expect(view.badge).toContain('先前已归档')
    expect(view.badge).toContain('ARCH-REP-1')
    expect(view.canCollect).toBe(false)
    expect(view.receipt?.receiptId).toBe(received.receipt?.receiptId)

    // 撤回后旧页重试领取 / 重复操作
    const retry = collectReport('REP-1')
    expect(retry.code).toBe('PREVIOUSLY_ARCHIVED')
    expect(retry.receipt?.receiptId).toBe(received.receipt?.receiptId)

    expect(listReceipts()).toHaveLength(1)
    expect(archiveCountFor('REP-1')).toBe(1)
  })

  it('同号档案行已存在但回执缺失时复用该行，不会再办成一笔档案', () => {
    saveRows('report', [
      reportRow({ status: '已确认', pending: false, issuanceId: 'ISS-REP-1-ORPHAN' }),
    ])
    saveRows('archive', [
      archiveRow({ id: 77, '档案编号': 'ARCH-REP-1', 登记编号: 'ARCH-REP-1' }),
    ])

    const result = collectReport('REP-1')
    expect(result.code).toBe('COLLECTED')
    expect(result.receipt?.archiveRowId).toBe(77)
    const archives = storedEntries().archive
    expect(archives).toHaveLength(1)
    expect(Number(archives[0].id)).toBe(77)
    expect(listReceipts()).toHaveLength(1)
  })

  it('找不到报告时返回 NOT_FOUND', () => {
    saveRows('report', [])
    expect(collectReport('REP-404').code).toBe('NOT_FOUND')
  })

  it('不同报告编号各自独立领取，不串单', () => {
    saveRows('report', [
      reportRow({ id: 1, 报告编号: 'REP-1', status: '已确认', pending: false, issuanceId: 'I1' }),
      reportRow({ id: 2, 报告编号: 'REP-2', status: '已确认', pending: false, issuanceId: 'I2' }),
    ])
    saveRows('archive', [])

    expect(collectReport('REP-1').code).toBe('COLLECTED')
    expect(collectReport('REP-2').code).toBe('COLLECTED')
    expect(listReceipts().map((r) => r.reportNo).sort()).toEqual(['REP-1', 'REP-2'])
    expect(archiveCountFor('REP-1')).toBe(1)
    expect(archiveCountFor('REP-2')).toBe(1)
  })
})
