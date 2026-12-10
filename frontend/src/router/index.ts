import { createRouter, createWebHistory } from 'vue-router'

import Overview from '@/views/Overview.vue'
import WorkbenchView from '@/views/WorkbenchView.vue'

// history base 跟随 Vite base：
// - 归档站构建 base=/labdesk/ 时，/labdesk/report 会被剥成 /report 命中报告工作台，
//   刷新 /labdesk/report 仍停在同一工作台；
// - 原站构建 base=/ 时，/report 直接命中检测报告，不会落到运营概览。
const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    { path: '/', name: 'overview', component: Overview },
    { path: '/:moduleKey', name: 'module', component: WorkbenchView, props: true },
  ],
})

export default router
