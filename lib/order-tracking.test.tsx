import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { getTrackingEta, getTrackingStage, getTrackingStore, isTaskerSearchExpired, isWaitingForTasker, needsOrderPayment, TASKER_SEARCH_TIMEOUT_MS } from './order-tracking'
import { canCustomerCancelOrder, canTaskerCancelOrder, isActiveOrderStatus } from './order-status'
import { toOrderSocketPayload } from './socket'
import { cafeStatusLabels } from './cafe-inquiry'
import { CafeInquiryPanel } from '../components/cafe-inquiry'
import { getTaskerSearchMessage } from '../app/dashboard/tasks/TasksClient'
import { TrackingHero, TrackingTimeline, TrackingOrderSummary, TrackingTasker } from '../components/customer-order-tracking'

const assigned = { _id: 'order-1', userId: 'customer-1', taskerId: 'tasker-1', status: 'in_progress' as const, taskType: 'restaurant', amount: 1000, commission: 650, totalAmount: 1650, description: 'Lunch', location: 'Hostel', createdAt: '2026-09-17T10:00:00Z' }

test('active, paid and completed orders keep their tracking stages', () => {
  assert.equal(getTrackingStage(assigned).label, 'Order accepted')
  assert.equal(getTrackingStage(assigned).title, 'Your tasker has accepted your order!')
  assert.equal(needsOrderPayment(assigned), true)
  const paid = { ...assigned, status: 'paid', hasPaid: true }
  assert.equal(isActiveOrderStatus(paid.status), true)
  assert.equal(getTrackingStage(paid).label, 'In progress')
  assert.equal(needsOrderPayment(paid), false)
  assert.equal(getTrackingStage({ ...paid, status: 'completed' }).label, 'Delivered')
  assert.equal(needsOrderPayment({ ...assigned, status: 'completed' }), false)
})

test('Swifty follows assigned and completed order states', () => {
  const matched = renderToStaticMarkup(<TrackingHero order={assigned} stage={getTrackingStage(assigned)} nowMs={0} />)
  assert.match(matched, /\/mascot\/matched\.png/)
  const completed = renderToStaticMarkup(<TrackingHero order={{ ...assigned, status: 'completed' }} stage={getTrackingStage({ ...assigned, status: 'completed' })} nowMs={0} />)
  assert.match(completed, /\/mascot\/success\.png/)
})
test('normal and cafe requests use one order-derived waiting state', () => {
  for (const isTestOrder of [false, true]) {
    const pending = { ...assigned, status: 'pending', taskerId: undefined, isTestOrder }
    assert.equal(isWaitingForTasker(pending), true)
    assert.equal(isWaitingForTasker({ ...pending, cafeInquiryStatus: 'waiting_for_tasker' }), true)
    assert.equal(isWaitingForTasker({ ...pending, taskerId: 'tasker-1' }), false)
    assert.equal(isWaitingForTasker({ ...pending, cafeInquiryStatus: 'tasker_assigned' }), false)
    assert.equal(isWaitingForTasker({ ...pending, status: 'cancelled' }), false)
  }
})

test('Swifty search phases change only at the existing elapsed-time boundaries', () => {
  for (const [elapsed, phase] of [
    [0, 0], [59999, 0], [60000, 1], [179999, 1],
    [180000, 2], [299999, 2], [300000, 3], [419999, 3],
  ] as const) assert.equal(getTaskerSearchMessage(elapsed).phase, phase)
  assert.doesNotMatch(getTaskerSearchMessage(300000).detail, /almost there/i)
  assert.doesNotMatch(getTaskerSearchMessage(7 * 60 * 1000).heading, /closing/i)
  assert.match(getTaskerSearchMessage(15 * 60 * 1000).heading, /closing/i)
  assert.doesNotMatch(getTaskerSearchMessage(24 * 60 * 60 * 1000, true).heading, /closing/i)
})
test('customer requests expire at fifteen minutes, including cafe and test requests', () => {
  const pending = { ...assigned, status: 'pending', taskerId: undefined }
  assert.equal(TASKER_SEARCH_TIMEOUT_MS, 15 * 60 * 1000)
  const deadline = Date.parse(pending.createdAt) + TASKER_SEARCH_TIMEOUT_MS
  for (const isTestOrder of [false, true]) {
    for (const cafeInquiryStatus of [undefined, 'waiting_for_tasker' as const]) {
      const order = { ...pending, isTestOrder, cafeInquiryStatus }
      assert.equal(isTaskerSearchExpired(order, deadline - 1), false)
      assert.equal(isTaskerSearchExpired(order, deadline), true)
      for (const source of ['website', 'whatsapp'] as const) {
        assert.equal(isTaskerSearchExpired({ ...order, source }, deadline - 1), false)
        assert.equal(isTaskerSearchExpired({ ...order, source }, deadline), true)
      }
      assert.equal(isTaskerSearchExpired({ ...order, source: 'telegram_staff' }, deadline + 24 * 60 * 60 * 1000), false)
      assert.equal(isTaskerSearchExpired({ ...order, taskerId: 'tasker-1' }, deadline), false)
      assert.equal(isTaskerSearchExpired({ ...order, status: 'cancelled' }, deadline), false)
    }
  }
  assert.equal(isTaskerSearchExpired({ ...pending, createdAt: 'invalid' }, deadline), false)
})

test('search expiry excludes paid, batching, and not-yet-started scheduled orders', () => {
  const pending = { ...assigned, status: 'pending', taskerId: undefined }
  const now = Date.parse(pending.createdAt) + TASKER_SEARCH_TIMEOUT_MS
  assert.equal(isTaskerSearchExpired({ ...pending, hasPaid: true }, now), false)
  assert.equal(isTaskerSearchExpired({ ...pending, paymentStatus: 'paid' }, now), false)
  assert.equal(isTaskerSearchExpired({ ...pending, cafeInquiryFeePaid: true }, now), false)
  assert.equal(isTaskerSearchExpired({ ...pending, batchingStatus: 'waiting' }, now), false)
  assert.equal(isTaskerSearchExpired({ ...pending, scheduledFor: '2026-10-01T18:00:00Z' }, now), false)
  assert.equal(isTaskerSearchExpired({ ...pending, taskerSearchStartedAt: pending.createdAt, scheduledFor: '2026-10-01T18:00:00Z' }, now), true)
})
for (const isTestOrder of [false, true]) {
  test(`cancelled socket state overrides assignment and payment history (${isTestOrder ? 'test' : 'live'})`, () => {
    for (const hasPaid of [false, true]) {
      const updated = { ...assigned, ...toOrderSocketPayload({ ...assigned, status: 'cancelled', hasPaid, isTestOrder }) }
      assert.equal(updated.taskerId, assigned.taskerId)
      assert.equal(getTrackingStage(updated).label, 'Cancelled')
      assert.equal(getTrackingStage(updated).detail, 'This order was cancelled.')
      assert.equal(needsOrderPayment(updated), false)
      const html = renderToStaticMarkup(<TrackingHero order={{ ...assigned, status: 'cancelled', hasPaid, isTestOrder }} stage={getTrackingStage({ ...assigned, status: 'cancelled', hasPaid })} nowMs={0} />)
      assert.match(html, /This order was cancelled\./)
      assert.doesNotMatch(html, /being fulfilled|Tasker on the way|Order accepted|Stay reachable|animate-spin/)
    }
  })
}

test('every cancelled cafe stage shows cancellation without selection actions or open-request instructions', () => {
  for (const cafeInquiryStatus of Object.keys(cafeStatusLabels) as Array<keyof typeof cafeStatusLabels>) {
    const order = { ...assigned, status: 'cancelled', cafeInquiryStatus }
    assert.equal(getTrackingStage(order).label, 'Cancelled')
    assert.equal(needsOrderPayment(order), false)
    for (const tasker of [false, true]) {
      const html = renderToStaticMarkup(<CafeInquiryPanel order={order} tasker={tasker} onUpdated={() => {}} />)
      assert.match(html, /This cafe request was cancelled\./)
      assert.doesNotMatch(html, /This request remains open|<button|<input|<select/)
    }
  }
})

test('customer and tasker cancellation remain available before payment and blocked for terminal orders', () => {
  for (const canCancel of [canCustomerCancelOrder, canTaskerCancelOrder]) {
    assert.equal(canCancel(assigned), true)
    assert.equal(canCancel({ ...assigned, status: 'pending' }), true)
    assert.equal(canCancel({ ...assigned, hasPaid: true }), false)
    assert.equal(canCancel({ ...assigned, paymentStatus: 'paid' }), false)
    assert.equal(canCancel({ ...assigned, status: 'cancelled' }), false)
    assert.equal(canCancel({ ...assigned, status: 'completed' }), false)
  }
})

test('cafe inquiry uses WhatsApp after arrival without food option controls', () => {
  const order = { ...assigned, cafeInquiry: true, cafeInquiryStatus: 'checking_cafe' as const }
  const customer = renderToStaticMarkup(<CafeInquiryPanel order={order} whatsappHref="https://wa.me/2348000000000" onUpdated={() => {}} />)
  assert.match(customer, /Chat with Tasker on WhatsApp/)
  assert.match(customer, /They’re checking what’s available/)
  const tasker = renderToStaticMarkup(<CafeInquiryPanel order={order} tasker whatsappHref="https://wa.me/2348000000001" onUpdated={() => {}} />)
  assert.match(tasker, /Customer notified/)
  assert.match(tasker, /Chat with Customer on WhatsApp/)
  for (const html of [customer, tasker]) assert.doesNotMatch(html, /Send to customer|Nothing suitable is available|quantity|takeaway|Add another item|Confirm food/)
  assert.equal(needsOrderPayment(order), true)
  assert.equal(needsOrderPayment({ ...order, hasPaid: true }), false)
  assert.equal(getTrackingStage({ ...order, status: 'completed' }).label, 'Completed')
})

test('legacy cafe options remain readable without reopening the old workflow', () => {
  const order = { ...assigned, cafeInquiry: true, cafeInquiryStatus: 'awaiting_customer_choice' as const, cafeAvailableItems: [{ id: 'rice', name: 'Rice', price: 200, unit: 'spoon' }] }
  const html = renderToStaticMarkup(<CafeInquiryPanel order={order} onUpdated={() => {}} />)
  assert.match(html, /Cafe Inquiry/)
  assert.doesNotMatch(html, /Rice|quantity|Confirm food/)
})

test('hero and timeline use one real state without claiming departure after payment', () => {
  const states = [
    { order: { ...assigned, taskerId: undefined, status: 'pending' }, key: 'searching', index: 0 },
    { order: assigned, key: 'accepted', index: 1 },
    { order: { ...assigned, hasPaid: true }, key: 'working', index: 2 },
    { order: { ...assigned, status: 'paid' }, key: 'working', index: 2 },
    { order: { ...assigned, paymentStatus: 'paid' }, key: 'working', index: 2 },
    { order: { ...assigned, hasPaid: true, isDeclinedTask: true }, key: 'review', index: 2 },
    { order: { ...assigned, status: 'completed' }, key: 'completed', index: 3 },
    { order: { ...assigned, status: 'cancelled' }, key: 'cancelled', index: 0 },
  ]
  for (const { order, key, index } of states) {
    const stage = getTrackingStage(order)
    assert.equal(stage.key, key)
    assert.equal(stage.activeIndex, index)
    const html = renderToStaticMarkup(<TrackingTimeline stage={stage} />)
    assert.equal((html.match(/aria-current="step"/g) || []).length, 1)
    assert.equal((html.match(/leading-6/g) || []).length, 1, 'only the active step has an explanation')
    assert.doesNotMatch(html, /Heading to you|on the way|in_progress|payment_verified/)
  }
})

test('restaurant labels use stored cafe names and never expose tasker_choose', () => {
  assert.equal(getTrackingStore({ taskType: 'restaurant', store: 'mama' }), "Mama's Kitchen")
  assert.equal(getTrackingStore({ taskType: 'restaurant', store: 'tasker_choose' }), 'Buy from anywhere')
  assert.equal(getTrackingStore({ taskType: 'restaurant' }), null)
  assert.match(getTrackingStage({ ...assigned, hasPaid: true, store: 'mama' }).detail, /Mama's Kitchen/)
})

test('delivery target reads the final deadline without adding extension minutes again', () => {
  const now = Date.parse('2026-09-26T11:00:00Z')
  const order = { ...assigned, hasPaid: true, completionTimerStartedAt: '2026-09-26T11:00:00Z', completionWindowMinutes: 25, completionExtensionMinutes: 10, completionDueAt: '2026-09-26T11:35:00Z' }
  assert.match(getTrackingEta(order, now)!.time!, /12:35/)
  assert.equal(getTrackingEta({ ...order, completionDueAt: undefined }, now), null)
  assert.equal(getTrackingEta({ ...order, completionDueAt: 'invalid' }, now), null)
  assert.equal(getTrackingEta({ ...order, cafeInquiry: true }, now), null)
  assert.equal(getTrackingEta({ ...order, status: 'cancelled' }, now), null)
  assert.equal(getTrackingEta({ ...order, status: 'completed' }, now), null)
  assert.equal(getTrackingEta({ ...order, isDeclinedTask: true }, now), null)
  assert.equal(getTrackingEta({ ...order, hasPaid: false }, now), null)
  assert.equal(getTrackingEta(order, Date.parse(order.completionDueAt))!.time, null)
  const html = renderToStaticMarkup(<TrackingHero order={order} stage={getTrackingStage(order)} nowMs={now} />)
  assert.match(html, /Delivery target/)
  assert.doesNotMatch(html, /\+\s*10|25 min|Add.*minutes|min window|add-time/)
  const noEta = renderToStaticMarkup(<TrackingHero order={{ ...assigned, hasPaid: true }} stage={getTrackingStage({ ...assigned, hasPaid: true })} nowMs={now} />)
  assert.doesNotMatch(noEta, /Delivery target|ETA|25 mins|1 hour/)
})

test('free text, structured selections and existing details need no order images', () => {
  const description = 'Rice 3 spoons, beans 2 spoons, 1 chicken and takeaway\n' + 'Long-request-'.repeat(40)
  const order = { ...assigned, description, store: 'mama', packaging: '2 takeaway packs', cafeSelectedItems: [{ itemId: 'rice', name: 'Jollof rice', price: 1000, quantity: 2, unit: 'plate' }] }
  const html = renderToStaticMarkup(<TrackingOrderSummary order={order} />)
  assert.match(html, /Rice 3 spoons/)
  assert.match(html, /2 × Jollof rice/)
  assert.match(html, /2 takeaway packs/)
  assert.match(html, /View details/)
  assert.match(html, /SwiftDU service fee/)
  assert.match(html, /whitespace-pre-wrap/)
  assert.match(html, /overflow-wrap:anywhere/)
  assert.doesNotMatch(html, /<img|background-image|Not set|Not specified|thumbnail/)
})

test('tasker identity uses an icon and real contact data, with no invented rating or photo', () => {
  const tasker = { name: 'Eseosa', phone: '08012345678', profileImage: 'https://example.com/fake.jpg' }
  const html = renderToStaticMarkup(<TrackingTasker order={assigned} tasker={tasker} loading={false} whatsappHref="https://wa.me/2348012345678" />)
  assert.match(html, /Eseosa/)
  assert.match(html, /href="tel:08012345678"/)
  assert.match(html, /Message/)
  assert.doesNotMatch(html, /<img|fake.jpg|4\.9|Top Rated|ETA/)
  const missing = renderToStaticMarkup(<TrackingTasker order={assigned} tasker={null} loading={false} whatsappHref={null} />)
  assert.match(missing, /Contact details are unavailable/)
  assert.doesNotMatch(missing, /href="#"|<img/)
})

test('timed out searches retain the retry explanation through realtime updates', () => {
  const order = { ...assigned, status: 'cancelled', taskerId: undefined, cancellationReason: 'tasker_search_timeout' }
  const payload = toOrderSocketPayload(order)
  assert.equal(payload.cancellationReason, 'tasker_search_timeout')
  const stage = getTrackingStage({ ...order, ...payload })
  assert.match(stage.detail, /search timed out/)
  assert.match(stage.detail, /Please retry/)
  assert.equal(isWaitingForTasker(order), false)
})
