import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 子路径部署：
// - 归档站新入口固定挂在 /labdesk/，生产构建默认使用 base: '/labdesk/'，
//   产物里的脚本、样式、动态分包都会带 /labdesk/ 前缀。
// - 原报告入口仍挂在站点根路径 /，用 VITE_BASE=/ 单独构建一份原站产物
//   （见 deploy/original 与 `make build-legacy`）。
// - 本地 `npm run dev` 仍按 README 从根路径 http://127.0.0.1:5173/ 打开。
const DEFAULT_BUILD_BASE = '/labdesk/'

export default defineConfig(({ command }) => {
  const base = process.env.VITE_BASE ?? (command === 'build' ? DEFAULT_BUILD_BASE : '/')
  const outDir = process.env.VITE_OUT_DIR ?? 'dist'

  return {
    // 各页面从本地数据服务读取记录，入口位于 src/api/local-service.ts。
    base,
    plugins: [vue()],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    server: {
      host: '127.0.0.1',
      port: 5173,
      // 关掉自动打开页面：起服务时只打印地址，不拉起浏览器
      open: false,
      strictPort: false,
    },
    build: {
      outDir,
      // 部署目录（deploy/labdesk、deploy/original）由构建直接写入，允许清空旧产物
      emptyOutDir: true,
      rollupOptions: { input: { app: 'index.html', desk: 'desk.html' } },
      sourcemap: false,
    },
  }
})
