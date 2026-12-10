import { MODULE_BY_KEY } from '@/data/modules'
import { allRows, listRows, readStorage, resetRows, saveRows } from '@/data/local-store'
import type { ActionResult, EntryRow, ModuleMeta, OverviewResult, PageResult } from '@/data/types'
import { domainFor } from '@/domain'
import { issuanceKeyOf, newIssuanceId } from '@/domain/archive-receipt'

// 会写进数据的「往回走」动作：命中就把这条记录标成异常态，看板上能一眼看出来。
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) {
    throw new Error(`没有登记名为 ${key} 的业务模块`)
  }
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (pairs.length === 0) {
    return rows
  }
  return rows.filter((row) =>
    pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())),
  )
}

export function listEntries(key: string, filters: Record<string, string> = {}): PageResult {
  const matched = filterRows(listRows(key), filters)
  return { items: matched, total: matched.length, page: 1, size: matched.length }
}

export function createEntry(key: string, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  const missing = domainFor(key).validate(values)
  if (missing.length) {
    return { ok: false, message: `缺少必填字段：${missing.join('、')}` }
  }
  // 以最新落盘数据计算 id 并追加，避免旧标签页缓存把其它入口新建的记录覆盖掉。
  const rows = readStorage()[key] ?? []
  const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(meta.fields.map((field) => [field, values[field]?.trim() ?? ''])),
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }
  saveRows(key, [...rows, entry])
  return { ok: true, message: `${meta.entity}已登记` }
}

export function runAction(key: string, id: number, action: string): ActionResult {
  const meta = moduleMeta(key)
  const target = domainFor(key).actionTarget(action)
  if (!target) {
    return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  }
  // 每次动作都重新读盘：切换期间旧页面可能持有上一次打开时的快照，
  // 必须以另一入口刚写入的最新状态为准，不能用陈旧缓存覆盖。
  const rows = readStorage()[key] ?? []
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  }
  const current = rows[index]
  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = current[hold.match_field]
    const sourceRows = readStorage()[hold.source] ?? []
    if (!link || sourceRows.some(row => row[hold.match_field] === link && row.status === hold.source_status)) {
      return { ok: false, message: hold.message }
    }
  }

  // 幂等：记录已经处于动作目标状态时，不重复流转、不制造第二份签发状态。
  // 典型场景：报告员在旧页面重复点击「签发报告」，或切换后重试未完成的操作。
  if (String(current.status) === target) {
    if (meta.issueAction === action && target === '已确认') {
      const issuanceId = String(current.issuanceId ?? issuanceKeyOf(current))
      return {
        ok: true,
        message: `${meta.entity}「${String(current[meta.fields[0]] ?? id)}」已完成签发（签发标识 ${issuanceId}，当前状态「${target}」），重复操作未生成新的签发状态`,
      }
    }
    if (action.startsWith('撤回') && target === '已撤回') {
      return { ok: true, message: `${meta.entity}「${String(current[meta.fields[0]] ?? id)}」已是「${target}」状态，无需重复撤回` }
    }
    return { ok: true, message: `${meta.entity}当前已是「${target}」状态，「${action}」无需重复办理` }
  }

  const lastStatus = meta.statuses[meta.statuses.length - 1]
  const updated: EntryRow = {
    ...current,
    status: target,
    pending: target !== lastStatus && target !== '已确认',
    abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
  }

  // 签发动作：为本次实际签发打上稳定标识与时间，作为跨入口领取幂等键的来源。
  if (meta.issueAction === action && target === '已确认') {
    updated.issuanceId = String(current.issuanceId ?? newIssuanceId(String(current[meta.fields[0]] ?? `ROW-${id}`)))
    updated.issuedAt = String(current.issuedAt ?? new Date().toISOString())
  }
  // 撤回：保留原签发标识（用于区分先前已归档），额外记录撤回时间。
  if (NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb))) {
    updated.withdrawnAt = new Date().toISOString()
  }

  const next = [...rows]
  next[index] = updated
  saveRows(key, next)
  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」` }
}

export function resetModule(key: string): PageResult {
  resetRows(key)
  return listEntries(key)
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(
  key: string,
  filters: Record<string, string> = {},
): { filename: string; content: string } {
  const meta = moduleMeta(key)
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of filterRows(listRows(key), filters)) {
    lines.push([row.id, ...meta.fields.map((field) => row[field] ?? ''), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `\uFEFF${lines.join('\n')}` }
}

export function downloadEntries(key: string, filters: Record<string, string> = {}): void {
  const { filename, content } = exportEntries(key, filters)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function loadOverview(): OverviewResult {
  const rows = allRows()
  const modules = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = rows[meta.key] ?? []
    return {
      name: meta.name,
      created: entries.length,
      pending: entries.filter((row) => row.pending).length,
      abnormal: entries.filter((row) => row.abnormal).length,
    }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((sum, item) => sum + item.created, 0) },
    { label: '待处理', value: modules.reduce((sum, item) => sum + item.pending, 0) },
    { label: '异常量', value: modules.reduce((sum, item) => sum + item.abnormal, 0) },
  ]
  return { cards, modules }
}
