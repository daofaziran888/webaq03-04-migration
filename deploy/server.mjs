#!/usr/bin/env node
/**
 * 检测报告工作台迁移后的内网归档站静态服务（零依赖，Node >= 18）。
 *
 * 同一来源（同源）挂载两套完整生产构建，保证切换期间旧入口与新入口共享
 * 浏览器 localStorage 中的同一份 REP-1 状态与归档回执：
 *
 *   /                      -> deploy/original/   原报告入口（VITE_BASE=/ 构建）
 *   /report、/archive ...  -> deploy/original/index.html（SPA 回退，原办理可继续）
 *   /assets/*（原站）      -> deploy/original/assets/*
 *   /labdesk/              -> deploy/labdesk/    归档站新目录（VITE_BASE=/labdesk/ 构建）
 *   /labdesk/report 等     -> deploy/labdesk/index.html（SPA 回退，刷新停在同一工作台）
 *   /labdesk/assets/*      -> deploy/labdesk/assets/*（含 desk.html 的懒加载 profile 分包）
 *
 * 用法：
 *   make deploy-build          # 生成两套产物
 *   node deploy/server.mjs     # 默认 127.0.0.1:8080，可用 HOST/PORT 覆盖
 */
import http from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const LAB_ROOT = path.join(here, 'labdesk')
const LEGACY_ROOT = path.join(here, 'original')
const LAB_PREFIX = '/labdesk'
const HOST = process.env.HOST || '127.0.0.1'
const PORT = Number(process.env.PORT || 8080)

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
}

function resolveWithin(root, urlPath) {
  const pathname = urlPath.split('?')[0].split('#')[0]
  const decoded = decodeURIComponent(pathname)
  const target = path.normalize(path.join(root, decoded))
  if (target !== root && !target.startsWith(root + path.sep)) return null
  return target
}

async function sendFile(res, file, status = 200) {
  const ext = path.extname(file).toLowerCase()
  const data = await readFile(file)
  const isHtml = ext === '.html'
  const hashedAsset = /[\\/]assets[\\/]/.test(file) && !isHtml
  res.writeHead(status, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    // HTML 总是校验最新；带哈希的静态资源可长期缓存。
    'Cache-Control': isHtml ? 'no-cache' : hashedAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
  })
  res.end(data)
}

function missingBuild(res, which, dir) {
  res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' })
  res.end(`部署产物缺失：${dir}（${which}）。请先在仓库根目录运行 ` + '`make deploy-build`。')
}

const server = http.createServer(async (req, res) => {
  const started = Date.now()
  const url = new URL(req.url || '/', 'http://localhost')
  const pathname = url.pathname

  try {
    if (pathname === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('ok')
      return
    }

    const isLab = pathname === LAB_PREFIX || pathname.startsWith(`${LAB_PREFIX}/`)
    const root = isLab ? LAB_ROOT : LEGACY_ROOT

    if (!existsSync(root) || !existsSync(path.join(root, 'index.html'))) {
      missingBuild(res, isLab ? '归档站 /labdesk/ 构建' : '原站根路径构建', root)
      return
    }

    // 去掉子路径前缀后映射到对应产物目录。
    const mappedPath = isLab
      ? pathname === LAB_PREFIX
        ? '/index.html'
        : pathname.slice(LAB_PREFIX.length) || '/'
      : pathname

    const file = resolveWithin(root, mappedPath)
    if (file) {
      try {
        const info = await stat(file)
        if (info.isFile()) {
          await sendFile(res, file)
          logRequest(req.method, pathname, 200, started)
          return
        }
      } catch {
        // 落到 SPA 回退
      }
    }

    // 导航类路径（无文件扩展名或文件不存在）回退到各自的 index.html，
    // 保证 /report 与 /labdesk/report 直接打开、刷新都由前端路由接管。
    const indexFile = path.join(root, 'index.html')
    await sendFile(res, indexFile)
    logRequest(req.method, pathname, 200, started, 'spa-fallback')
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end(`server error: ${message}`)
    logRequest(req.method, pathname, 500, started, message)
  }
})

function logRequest(method, pathname, status, started, note = '') {
  const ms = Date.now() - started
  // 简短访问日志，便于上线核对旧入口/新入口/静态资源。
  console.log(`${new Date().toISOString()} ${method} ${pathname} -> ${status} ${ms}ms${note ? ` ${note}` : ''}`)
}

server.on('clientError', (err, socket) => {
  try {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
  } catch {
    // ignore
  }
  console.error('clientError:', err.message)
})

server.listen(PORT, HOST, () => {
  console.log('────────────────────────────────────────────────────────────')
  console.log(' 检测报告工作台迁移部署服务已启动')
  console.log(` 原报告入口（根路径构建）: http://${HOST}:${PORT}/report`)
  console.log(` 归档站新入口（子路径）  : http://${HOST}:${PORT}${LAB_PREFIX}/report`)
  console.log(` 路线图册（多页构建依赖）: http://${HOST}:${PORT}${LAB_PREFIX}/desk.html`)
  console.log(` 健康检查                : http://${HOST}:${PORT}/healthz`)
  console.log(` 产物目录: ${LEGACY_ROOT}`)
  console.log(`           ${LAB_ROOT}`)
  console.log('────────────────────────────────────────────────────────────')
})
