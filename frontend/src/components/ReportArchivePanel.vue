<template>
  <section class="receipt-panel" data-testid="report-receipt-panel" :data-scope="scope">
    <header class="receipt-panel-head">
      <div>
        <h3>{{ scope === 'archive' ? '待领取检测报告 · 归档接收' : '报告归档接收 · 新旧入口协同' }}</h3>
        <p class="receipt-panel-desc">
          档案员只受理「当次实际签发且仍可取得」的报告；领取按报告编号与签发标识幂等，
          重复点击或旧页重试都不会重复建档。报告撤回后，这里会区分「先前已归档」与「本次不可再领」。
        </p>
      </div>
      <button class="btn" type="button" data-testid="receipt-refresh" @click="refresh">刷新接收状态</button>
    </header>

    <p v-if="message" class="receipt-message" :class="message.ok ? 'ok-text' : 'error-text'" data-testid="receipt-message">
      {{ message.text }}
    </p>

    <div class="table-scroll">
      <table class="data-table receipt-table">
        <thead>
          <tr>
            <th>报告编号</th>
            <th>报告状态</th>
            <th>本次签发标识</th>
            <th>归档接收状态</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="view in views" :key="view.reportNo" :data-testid="`receipt-row-${view.reportNo}`" :data-phase="view.phase">
            <td class="receipt-no">{{ view.reportNo }}</td>
            <td>{{ view.status }}</td>
            <td class="receipt-issuance">{{ view.issuanceId }}</td>
            <td>
              <span class="receipt-badge" :class="`badge-${view.phase}`" :data-testid="`receipt-state-${view.reportNo}`">
                {{ view.badge }}
              </span>
              <p class="receipt-detail">{{ view.detail }}</p>
            </td>
            <td class="row-actions">
              <button
                v-if="view.canCollect"
                class="btn primary receipt-collect"
                type="button"
                :data-testid="`collect-report-${view.reportNo}`"
                :disabled="busyNo === view.reportNo"
                @click="collect(view)"
              >
                {{ busyNo === view.reportNo ? '接收中…' : '领取归档' }}
              </button>
              <button
                v-else-if="view.phase === 'already-archived'"
                class="btn receipt-done"
                type="button"
                disabled
                :data-testid="`receipt-done-${view.reportNo}`"
              >
                已归档 {{ view.receipt?.archiveNo }}
              </button>
              <button
                v-else-if="view.phase === 'withdrawn-archived'"
                class="btn receipt-previous"
                type="button"
                disabled
                :data-testid="`receipt-previous-${view.reportNo}`"
              >
                先前已归档 {{ view.receipt?.archiveNo }}
              </button>
              <button
                v-else-if="view.phase === 'withdrawn-uncollected'"
                class="btn receipt-blocked"
                type="button"
                disabled
                :data-testid="`receipt-blocked-${view.reportNo}`"
              >
                已撤回 · 不可领取
              </button>
              <button
                v-else
                class="btn receipt-waiting"
                type="button"
                disabled
                :data-testid="`receipt-waiting-${view.reportNo}`"
              >
                未签发 · 不可领取
              </button>
              <RouterLink v-if="view.receipt" class="receipt-link" :to="archiveRoute">查看记录归档</RouterLink>
            </td>
          </tr>
          <tr v-if="!views.length">
            <td colspan="5" class="empty-state">暂无检测报告，报告签发后会出现在这里供归档领取</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="receipt-ledger">
      <h4>实际归档接收回执（{{ receipts.length }}）</h4>
      <ol v-if="receipts.length" class="receipt-ledger-list" data-testid="receipt-ledger">
        <li v-for="item in receipts" :key="item.receiptId" :data-testid="`receipt-ledger-item-${item.receiptId}`">
          <span class="ledger-id">{{ item.receiptId }}</span>
          <span>报告 {{ item.reportNo }} → 档案 {{ item.archiveNo }}</span>
          <span class="ledger-meta">签发 {{ item.issuanceId }}</span>
          <span class="ledger-meta">接收 {{ item.receivedAt }} · {{ item.actor }}</span>
        </li>
      </ol>
      <p v-else class="receipt-ledger-empty" data-testid="receipt-ledger-empty">
        尚无归档接收回执；档案员点击「领取归档」后在此留痕，并在「记录归档」模块生成已确认档案。
      </p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'

import { subscribeStore } from '@/data/local-store'
import { listReceipts, type ArchiveReceipt } from '@/data/receipt-store'
import {
  collectReport,
  listReportReceiptViews,
  type ReportReceiptView,
} from '@/domain/archive-receipt'

withDefaults(defineProps<{ scope?: 'report' | 'archive' }>(), { scope: 'report' })

const views = ref<ReportReceiptView[]>([])
const receipts = ref<ArchiveReceipt[]>([])
const message = ref<{ ok: boolean; text: string } | null>(null)
const busyNo = ref<string | null>(null)

// 子路径构建下 RouterLink 的 to 会自动拼上 /labdesk 前缀；根路径构建则是 /archive。
const archiveRoute = '/archive'

function refresh() {
  views.value = listReportReceiptViews()
  receipts.value = listReceipts()
}

async function collect(view: ReportReceiptView) {
  busyNo.value = view.reportNo
  message.value = null
  try {
    // 同步领域事务；包一层微任务只是为了让按钮「接收中」状态有机会渲染。
    await Promise.resolve()
    const result = collectReport(view.reportNo, '档案员（归档站新入口）')
    message.value = { ok: result.ok, text: result.message }
    refresh()
  } catch (error) {
    message.value = { ok: false, text: error instanceof Error ? error.message : '归档接收失败' }
  } finally {
    busyNo.value = null
  }
}

let unsubscribe: (() => void) | null = null

function onStorage() {
  refresh()
}

onMounted(() => {
  refresh()
  unsubscribe = subscribeStore(() => refresh())
  window.addEventListener('storage', onStorage)
})

onUnmounted(() => {
  unsubscribe?.()
  window.removeEventListener('storage', onStorage)
})

// 供父组件在外部动作后主动刷新（通过模板 ref 或事件总线均可；这里暴露 refresh）。
defineExpose({ refresh })
</script>
