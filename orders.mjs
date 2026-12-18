import 'dotenv/config'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { formatPickupDate, singaporeDate } from './src/pickup.js'

const { Pool } = pg
const pool = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL }) : null
const isStripeTest = process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_')
const bakeryEmail = process.env.BAKERY_EMAIL || (isStripeTest ? 'zhikai2004@gmail.com' : '')
const testRecipient = process.env.NOTIFICATIONS_TEST_RECIPIENT || ''
const pickupAddress = '8 Mattar Rd, Lion City Sailors Training Centre, Level 2 @ Pitchside Social, Singapore 387727'

export const ordersConfigured = Boolean(pool)
export const notificationsConfigured = Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM && bakeryEmail)

export async function initializeOrders() {
  if (!pool) return
  await pool.query(`
    CREATE TABLE IF NOT EXISTS pickup_orders (
      id uuid PRIMARY KEY,
      stripe_session_id text UNIQUE,
      items jsonb NOT NULL,
      total_cents bigint NOT NULL,
      currency text NOT NULL DEFAULT 'sgd',
      payment_status text NOT NULL DEFAULT 'pending',
      customer_name text,
      customer_email text,
      customer_phone text,
      created_at timestamptz NOT NULL DEFAULT now(),
      paid_at timestamptz
    );
    CREATE TABLE IF NOT EXISTS processed_stripe_events (
      event_id text PRIMARY KEY,
      processed_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS order_notifications (
      id bigserial PRIMARY KEY,
      order_id uuid NOT NULL REFERENCES pickup_orders(id),
      audience text NOT NULL,
      recipient text NOT NULL,
      subject text NOT NULL,
      body text NOT NULL,
      status text NOT NULL DEFAULT 'pending',
      attempts integer NOT NULL DEFAULT 0,
      next_attempt_at timestamptz NOT NULL DEFAULT now(),
      lease_until timestamptz,
      provider_id text,
      UNIQUE (order_id, audience)
    );
    ALTER TABLE pickup_orders ADD COLUMN IF NOT EXISTS pickup_at timestamptz;
    ALTER TABLE pickup_orders ADD COLUMN IF NOT EXISTS pickup_date date;
    ALTER TABLE pickup_orders ADD COLUMN IF NOT EXISTS order_status text;
    ALTER TABLE pickup_orders ADD COLUMN IF NOT EXISTS order_status_updated_at timestamptz;
    UPDATE pickup_orders SET order_status = 'pending_preparation',
      order_status_updated_at = COALESCE(paid_at, now())
      WHERE payment_status = 'paid' AND order_status IS NULL;
  `)
}

export async function createPendingOrder(items, customer) {
  const id = randomUUID()
  const total = items.reduce((sum, item) => sum + item.priceInCents * item.quantity, 0)
  await pool.query(
    'INSERT INTO pickup_orders (id, items, total_cents, customer_email, customer_phone, pickup_date) VALUES ($1, $2, $3, $4, $5, $6)',
    [id, JSON.stringify(items), total, customer.email, customer.phone, customer.pickupDate],
  )
  return id
}

export async function attachCheckoutSession(orderId, sessionId) {
  await pool.query('UPDATE pickup_orders SET stripe_session_id = $2 WHERE id = $1', [orderId, sessionId])
}

export async function markCheckoutFailed(orderId) {
  await pool.query("UPDATE pickup_orders SET payment_status = 'checkout_failed' WHERE id = $1 AND payment_status = 'pending'", [orderId])
}

function notificationContent(order, customer) {
  const items = order.items.map((item) => `${item.quantity} × ${item.name} — $${(item.priceInCents * item.quantity / 100).toFixed(2)}`).join('\n')
  const total = `$${(Number(order.total_cents) / 100).toFixed(2)} SGD`
  const date = order.pickup_date_text || (order.pickup_at ? singaporeDate(new Date(order.pickup_at)) : '')
  const pickupDate = date ? `\nPickup date: ${formatPickupDate(date)}` : ''
  const summary = `Order ${order.id}\n\n${items}\n\nTotal paid: ${total}\nPickup: ${pickupAddress}${pickupDate}`
  return {
    customer: `Thank you for your order from Autumn's Bakehouse.\n\n${summary}\n\nPlease bring this confirmation when collecting your order.`,
    bakery: `A paid pickup order has been received.\n\n${summary}\n\nCustomer: ${customer.name || 'Not provided'}\nEmail: ${customer.email}\nPhone: ${customer.phone || 'Not provided'}`,
  }
}

export async function recordCheckoutEvent(event) {
  if (!pool) throw new Error('Order database is not configured.')
  const session = event.data.object
  const orderId = session.metadata?.order_id
  if (!orderId) return

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const orderResult = await client.query(
      'SELECT *, pickup_date::text AS pickup_date_text FROM pickup_orders WHERE id::text = $1 FOR UPDATE', [orderId],
    )
    const order = orderResult.rows[0]
    if (!order || (order.stripe_session_id && order.stripe_session_id !== session.id)) {
      throw new Error('Checkout order could not be matched.')
    }
    const inserted = await client.query(
      'INSERT INTO processed_stripe_events (event_id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING event_id', [event.id],
    )
    if (!inserted.rowCount) {
      await client.query('COMMIT')
      return
    }
    await client.query('UPDATE pickup_orders SET stripe_session_id = $2 WHERE id = $1', [order.id, session.id])

    const isPaid = (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') && session.payment_status === 'paid'
    if (isPaid && order.payment_status !== 'paid') {
      const customer = session.customer_details || {}
      const email = order.customer_email || customer.email || session.customer_email
      const phone = order.customer_phone || customer.phone || null
      if (!email) throw new Error('Paid checkout has no customer email.')
      await client.query(`
        UPDATE pickup_orders SET payment_status = 'paid', paid_at = now(),
          order_status = COALESCE(order_status, 'pending_preparation'),
          order_status_updated_at = COALESCE(order_status_updated_at, now()), customer_name = $2,
          customer_email = $3, customer_phone = $4 WHERE id = $1
      `, [order.id, customer.name || null, email, phone])
      const content = notificationContent(order, { ...customer, email, phone })
      for (const [audience, recipient, subject] of [
        ['customer', email, "Your Autumn's Bakehouse pickup order"],
        ['bakery', bakeryEmail, 'New paid pickup order'],
      ]) {
        await client.query(`
          INSERT INTO order_notifications (order_id, audience, recipient, subject, body)
          VALUES ($1, $2, $3, $4, $5) ON CONFLICT (order_id, audience) DO NOTHING
        `, [order.id, audience, testRecipient || recipient, subject, content[audience]])
      }
    } else if (event.type === 'checkout.session.async_payment_failed' && order.payment_status !== 'paid') {
      await client.query("UPDATE pickup_orders SET payment_status = 'payment_failed' WHERE id = $1", [order.id])
    }
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

let delivering = false
export async function deliverNotifications() {
  if (!pool || !notificationsConfigured || delivering) return
  delivering = true
  try {
    for (let count = 0; count < 20; count += 1) {
      const result = await pool.query(`
        UPDATE order_notifications SET status = 'sending', attempts = attempts + 1,
          lease_until = now() + interval '2 minutes'
        WHERE id = (
          SELECT id FROM order_notifications WHERE
            (status = 'pending' AND next_attempt_at <= now()) OR
            (status = 'sending' AND lease_until < now())
          ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1
        ) RETURNING *
      `)
      const notification = result.rows[0]
      if (!notification) break
      try {
        const response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': `pickup/${notification.order_id}/${notification.audience}`,
          },
          body: JSON.stringify({
            from: process.env.EMAIL_FROM,
            to: [notification.recipient],
            subject: notification.subject,
            text: notification.body,
          }),
          signal: AbortSignal.timeout(30_000),
        })
        if (!response.ok) throw new Error(`Email provider returned ${response.status}.`)
        const data = await response.json()
        await pool.query("UPDATE order_notifications SET status = 'sent', provider_id = $2, lease_until = NULL WHERE id = $1", [notification.id, data.id])
      } catch (error) {
        console.error('Notification delivery failed:', notification.id, error.message)
        const delay = Math.min(3600, 30 * 2 ** Math.min(notification.attempts - 1, 7))
        await pool.query(`
          UPDATE order_notifications SET status = 'pending', lease_until = NULL,
            next_attempt_at = now() + ($2 * interval '1 second') WHERE id = $1
        `, [notification.id, delay])
      }
    }
  } finally {
    delivering = false
  }
}
