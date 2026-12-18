import 'dotenv/config'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { initializeOrders } from './orders.mjs'

if (!process.env.DATABASE_URL) {
  console.error('Set DATABASE_URL before starting the local admin dashboard.')
  process.exit(1)
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
const statuses = new Set(['pending_preparation', 'preparing', 'ready_for_pickup', 'collected', 'cancelled'])
const files = new Map([
  ['/', ['admin/index.html', 'text/html; charset=utf-8']],
  ['/admin.js', ['admin/admin.js', 'text/javascript; charset=utf-8']],
  ['/admin.css', ['admin/admin.css', 'text/css; charset=utf-8']],
])

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(body))
}

async function readBody(request) {
  let body = ''
  for await (const chunk of request) {
    body += chunk
    if (body.length > 1024) throw new Error('Request too large.')
  }
  return JSON.parse(body)
}

await initializeOrders()

const server = createServer(async (request, response) => {
  const pathname = new URL(request.url, 'http://localhost').pathname
  try {
    if (request.method === 'GET' && files.has(pathname)) {
      const [file, type] = files.get(pathname)
      const content = await readFile(new URL(file, import.meta.url))
      response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' })
      return response.end(content)
    }
    if (request.method === 'GET' && pathname === '/api/orders') {
      const result = await pool.query(`
        SELECT id, items, total_cents, currency, payment_status, order_status,
          customer_name, customer_email, customer_phone, pickup_date::text AS pickup_date,
          pickup_at, created_at, paid_at, order_status_updated_at
        FROM pickup_orders ORDER BY created_at DESC LIMIT 200
      `)
      return json(response, 200, result.rows)
    }
    const match = /^\/api\/orders\/([a-f0-9-]{36})\/status$/.exec(pathname)
    if (request.method === 'PATCH' && match) {
      let body
      try { body = await readBody(request) } catch { return json(response, 400, { error: 'Invalid request.' }) }
      if (!statuses.has(body?.status)) return json(response, 400, { error: 'Invalid order status.' })
      const result = await pool.query(`
        UPDATE pickup_orders SET order_status = $2, order_status_updated_at = now()
        WHERE id = $1 AND payment_status = 'paid' RETURNING id, order_status, order_status_updated_at
      `, [match[1], body.status])
      if (!result.rowCount) return json(response, 404, { error: 'Paid order not found.' })
      return json(response, 200, result.rows[0])
    }
    return json(response, 404, { error: 'Not found.' })
  } catch (error) {
    console.error('Local admin request failed:', error.message)
    return json(response, 500, { error: 'Could not load or update orders.' })
  }
})

const port = Number(process.env.ADMIN_PORT) || 4343
server.listen(port, '127.0.0.1', () => console.info(`Local admin dashboard: http://127.0.0.1:${port}`))
