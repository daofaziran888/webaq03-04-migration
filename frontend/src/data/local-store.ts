import { SEED_ROWS } from './seed'
import type { EntryRow } from './types'

// 本地持久化：数据放在 localStorage 里，刷新、关掉再打开都还在。
//
// 迁移切换期间，原报告入口（站点根 /report 的根路径构建）与归档站新入口
// （/labdesk/report 的子路径构建）只要同源，就共享这一份 localStorage。
// 旧实现把整张表缓存在模块变量里，某个标签页写入后其它标签页的缓存不会失效，
// 后写入的整包快照会把另一入口刚完成的签发/领件覆盖掉。这里：
// 1. 每次写入都以磁盘上的最新快照为底，只替换当前模块；
// 2. 监听同源其它文档的 storage 事件，及时作废缓存并通知视图刷新；
// 3. 提供订阅总线，同一页面内的动作与跨页同步都能驱动列表重载。
const STORAGE_KEY = 'lab-analysis-desk:entries'
const META_KEY = 'lab-analysis-desk:meta'
// 归档领取回执台账使用独立键，避免与业务整包互相覆盖。
export const RECEIPTS_STORAGE_KEY = 'lab-analysis-desk:archive-receipts'

export type RowsMap = Record<string, EntryRow[]>

export type StoreChangeSource = 'local' | 'storage' | 'init'
export interface StoreChangePayload {
  key?: string
  source: StoreChangeSource
}
export type StoreChangeListener = (payload: StoreChangePayload) => void

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function hasLocalStorage(): boolean {
  return typeof window !== 'undefined' && !!window.localStorage
}

function seedFallback(): RowsMap {
  return clone(SEED_ROWS)
}

function parseStored(raw: string | null): RowsMap {
  const fallback = seedFallback()
  if (raw === null) {
    if (hasLocalStorage()) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    }
    return fallback
  }
  try {
    const parsed = JSON.parse(raw) as RowsMap
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      // 已持久化的模块覆盖示例，缺失模块仍用示例补齐。
      return { ...fallback, ...parsed }
    }
    throw new Error('entries payload is not an object')
  } catch {
    if (hasLocalStorage()) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    }
    return fallback
  }
}

/** 绕过内存缓存，直接读取磁盘上的最新整包数据（跨标签页/跨路径一致视图）。 */
export function readStorage(): RowsMap {
  if (!hasLocalStorage()) {
    return seedFallback()
  }
  return parseStored(window.localStorage.getItem(STORAGE_KEY))
}

let cache: RowsMap | null = null

export function allRows(): RowsMap {
  if (cache === null) {
    cache = readStorage()
  }
  return cache
}

export function listRows(key: string): EntryRow[] {
  return allRows()[key] ?? []
}

export function refreshCache(): RowsMap {
  cache = readStorage()
  return cache
}

// ---------------------------------------------------------------
// 变更订阅与跨标签页同步
// ---------------------------------------------------------------

const listeners = new Set<StoreChangeListener>()

export function subscribeStore(listener: StoreChangeListener): () => void {
  listeners.add(listener)
  bindCrossTabSync()
  return () => {
    listeners.delete(listener)
  }
}

function emitChange(payload: StoreChangePayload): void {
  for (const listener of [...listeners]) {
    try {
      listener(payload)
    } catch {
      // 视图订阅者异常不影响数据落盘
    }
  }
}

/** 供其它持久化台账（如归档回执）写入后通知视图刷新。 */
export function notifyStoreChange(payload: StoreChangePayload): void {
  emitChange(payload)
}

let crossTabBound = false

function bindCrossTabSync(): void {
  if (crossTabBound || typeof window === 'undefined') return
  crossTabBound = true
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY && event.key !== META_KEY && event.key !== RECEIPTS_STORAGE_KEY) {
      return
    }
    // 其它同源文档（包括 /report 旧入口与 /labdesk/report 新入口）写入后，
    // 作废本页缓存并通知所有视图重新读取。
    cache = null
    if (event.key === STORAGE_KEY) {
      refreshCache()
    }
    emitChange({ key: event.key ?? undefined, source: 'storage' })
  })
}

interface StoreMeta {
  rev: number
  updatedAt?: string
}

export function readRevision(): number {
  if (!hasLocalStorage()) return 0
  try {
    const raw = window.localStorage.getItem(META_KEY)
    const meta = raw ? (JSON.parse(raw) as Partial<StoreMeta>) : {}
    return Number(meta.rev) || 0
  } catch {
    return 0
  }
}

function bumpRevision(): number {
  const rev = readRevision() + 1
  if (hasLocalStorage()) {
    const meta: StoreMeta = { rev, updatedAt: new Date().toISOString() }
    window.localStorage.setItem(META_KEY, JSON.stringify(meta))
  }
  return rev
}

/**
 * 落盘某个模块的整组行。
 * 关键：以 readStorage() 的最新快照为底合并，而不是用可能陈旧的内存 cache，
 * 这样旧入口标签页的一次保存不会抹掉新入口刚写入的其它模块/同模块更新。
 */
export function saveRows(key: string, rows: EntryRow[]): void {
  const latest = readStorage()
  const next: RowsMap = { ...latest, [key]: rows }
  cache = next
  if (hasLocalStorage()) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    bumpRevision()
  }
  emitChange({ key, source: 'local' })
}

export function resetRows(key: string): EntryRow[] {
  const rows = clone(SEED_ROWS[key] ?? [])
  saveRows(key, rows)
  return rows
}

export function storageKey(): string {
  return STORAGE_KEY
}
