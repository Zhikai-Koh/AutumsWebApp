const orderLabels = {
  pending_preparation: 'Pending preparation',
  preparing: 'Preparing',
  ready_for_pickup: 'Ready for pickup',
  collected: 'Collected',
  cancelled: 'Cancelled',
}
const paymentLabels = {
  paid: 'Paid',
  pending: 'Pending',
  payment_failed: 'Payment failed',
  checkout_failed: 'Checkout failed',
}
const ordersElement = document.querySelector('#orders')
const message = document.querySelector('#message')
const orderFilter = document.querySelector('#order-filter')
const paymentFilter = document.querySelector('#payment-filter')
const refresh = document.querySelector('#refresh')
let orders = []

function element(tag, text, className) {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  if (className) node.className = className
  return node
}

function dateLabel(order) {
  const iso = order.pickup_date || (order.pickup_at
    ? new Date(new Date(order.pickup_at).getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
    : '')
  if (!iso) return 'Not provided'
  const [year, month, day] = iso.slice(0, 10).split('-')
  return year && month && day ? `${day}/${month}/${year}` : 'Not provided'
}

function render() {
  ordersElement.replaceChildren()
  const visible = orders.filter((order) =>
    (!orderFilter.value || order.order_status === orderFilter.value) &&
    (!paymentFilter.value || order.payment_status === paymentFilter.value))
  if (!visible.length) {
    ordersElement.append(element('p', 'No matching orders.'))
    return
  }
  for (const order of visible) {
    const card = element('article', undefined, 'order')
    const head = element('div', undefined, 'order-head')
    head.append(element('h2', `Order ${order.id}`))
    head.append(element('span', `Payment · ${paymentLabels[order.payment_status] || order.payment_status}`, `badge ${order.payment_status === 'paid' ? 'paid' : ''}`))
    card.append(head)
    const details = element('div', undefined, 'details')
    const contact = element('div')
    contact.append(element('p', `Pickup date · ${dateLabel(order)}`))
    contact.append(element('p', `Customer · ${order.customer_name || 'Not provided'}`))
    contact.append(element('p', `Email · ${order.customer_email || 'Not provided'}`))
    contact.append(element('p', `Phone · ${order.customer_phone || 'Not provided'}`))
    const summary = element('div')
    summary.append(element('p', `Total · ${(Number(order.total_cents) / 100).toFixed(2)} ${order.currency.toUpperCase()}`))
    summary.append(element('p', `Order status · ${orderLabels[order.order_status] || 'Awaiting payment'}`))
    summary.append(element('p', `Created · ${new Date(order.created_at).toLocaleString('en-SG', { timeZone: 'Asia/Singapore' })}`, 'muted'))
    details.append(contact, summary)
    card.append(details)
    const items = element('ul')
    for (const item of order.items) items.append(element('li', `${item.quantity} × ${item.name}`))
    card.append(items)
    if (order.payment_status === 'paid') {
      const form = element('form', undefined, 'status-form')
      const label = element('label', 'Update order status')
      const select = element('select')
      for (const [value, title] of Object.entries(orderLabels)) {
        const option = element('option', title)
        option.value = value
        select.append(option)
      }
      select.value = order.order_status || 'pending_preparation'
      label.append(select)
      const save = element('button', 'Save status')
      save.type = 'submit'
      form.append(label, save)
      form.addEventListener('submit', async (event) => {
        event.preventDefault()
        if (select.value === 'cancelled' && !window.confirm('Mark this order cancelled? This does not refund the payment.')) return
        save.disabled = true
        try {
          const response = await fetch(`/api/orders/${order.id}/status`, {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: select.value }),
          })
          const result = await response.json()
          if (!response.ok) throw new Error(result.error || 'Could not update order.')
          Object.assign(order, result)
          render()
          message.textContent = 'Order status saved.'
        } catch (error) {
          message.textContent = error.message
        } finally {
          save.disabled = false
        }
      })
      card.append(form)
    }
    ordersElement.append(card)
  }
}

async function loadOrders() {
  refresh.disabled = true
  message.textContent = 'Loading orders…'
  try {
    const response = await fetch('/api/orders')
    if (!response.ok) throw new Error('Could not load orders.')
    orders = await response.json()
    render()
    message.textContent = `Showing the latest ${orders.length} orders before filters.`
  } catch (error) {
    message.textContent = error.message
  } finally {
    refresh.disabled = false
  }
}

refresh.addEventListener('click', loadOrders)
orderFilter.addEventListener('change', render)
paymentFilter.addEventListener('change', render)
loadOrders()
