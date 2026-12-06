'use strict'

const test = require('node:test')
const assert = require('node:assert')

const { isPause, clampCurrent, needsWrite, PauseLimiter, FailSafeTimer } = require('../lib/guards')

const LIMITS_11KW = { maxMa: 16000, minStartMa: 6000 }

test('een gewone waarde gaat ongewijzigd door', () => {
  assert.deepStrictEqual(clampCurrent(10000, LIMITS_11KW),
    { ma: 10000, adjusted: false, reasonCode: null, reasonParams: {} })
})

test('boven de installatiegrens wordt afgekapt', () => {
  const result = clampCurrent(32000, LIMITS_11KW)
  assert.strictEqual(result.ma, 16000)
  assert.strictEqual(result.adjusted, true)
  assert.strictEqual(result.reasonCode, 'clampedToMax')
  assert.deepStrictEqual(result.reasonParams, { maxMa: 16000 })
})

test('onder de startdrempel wordt pauze, niet stiekem opgehoogd', () => {
  const result = clampCurrent(3000, LIMITS_11KW)
  assert.strictEqual(result.ma, 0)
  assert.strictEqual(result.adjusted, true)
  assert.strictEqual(result.reasonCode, 'belowStartCurrent')
  assert.deepStrictEqual(result.reasonParams, { requestedMa: 3000, minStartMa: 6000 })
})

test('0 en negatief zijn allebei pauze', () => {
  assert.strictEqual(clampCurrent(0, LIMITS_11KW).ma, 0)
  assert.strictEqual(clampCurrent(-500, LIMITS_11KW).ma, 0)
  assert.strictEqual(clampCurrent(0, LIMITS_11KW).adjusted, false)
  assert.strictEqual(clampCurrent(-500, LIMITS_11KW).reasonCode, 'negativeAsPause')
})

test('iets anders dan een getal is een programmeerfout', () => {
  assert.throws(() => clampCurrent('tien ampere', LIMITS_11KW), TypeError)
  assert.throws(() => clampCurrent(NaN, LIMITS_11KW), TypeError)
})

test('isPause volgt de grens van de laadstandaard', () => {
  assert.strictEqual(isPause(0), true)
  assert.strictEqual(isPause(5999), true)
  assert.strictEqual(isPause(6000), false)
})

test('een klein verschil wordt niet geschreven', () => {
  assert.strictEqual(needsWrite(10200, 10000, 500), false)
  assert.strictEqual(needsWrite(10600, 10000, 500), true)
})

test('aan/uit telt altijd als groot genoeg verschil', () => {
  assert.strictEqual(needsWrite(0, 6000, 100000), true)
  assert.strictEqual(needsWrite(6000, 0, 100000), true)
})

test('zonder bekende huidige waarde wordt er geschreven', () => {
  assert.strictEqual(needsWrite(10000, null, 500), true)
})

test('de vierde pauze binnen het venster wordt geweigerd', () => {
  let now = 0
  const limiter = new PauseLimiter({ maxPauses: 3, windowMs: 600000, now: () => now })
  assert.strictEqual(limiter.register(), true)
  now += 1000
  assert.strictEqual(limiter.register(), true)
  now += 1000
  assert.strictEqual(limiter.register(), true)
  now += 1000
  assert.strictEqual(limiter.allows(), false)
  assert.strictEqual(limiter.register(), false)
})

test('na het venster is er weer ruimte', () => {
  let now = 0
  const limiter = new PauseLimiter({ maxPauses: 2, windowMs: 600000, now: () => now })
  limiter.register()
  limiter.register()
  assert.strictEqual(limiter.allows(), false)
  assert.strictEqual(limiter.retryAfterS(), 600)
  now += 600001
  assert.strictEqual(limiter.allows(), true)
  assert.strictEqual(limiter.retryAfterS(), 0)
})

test('de fail-safe vuurt pas als er niets meer binnenkomt', () => {
  const timers = []
  let fired = 0
  const failSafe = new FailSafeTimer({
    timeoutMs: 60000,
    onExpire: () => { fired += 1 },
    setTimer: (fn) => { timers.push(fn); return timers.length },
    clearTimer: (handle) => { timers[handle - 1] = null }
  })

  failSafe.kick()
  failSafe.kick() // nieuw setpoint: de eerste klok moet geannuleerd zijn
  assert.strictEqual(timers.filter(Boolean).length, 1)

  timers.filter(Boolean)[0]()
  assert.strictEqual(fired, 1)
  assert.strictEqual(failSafe.expired, true)
})

test('arm() laat een lopende fail-safe-klok met rust', () => {
  // Een hartslag die elke 5 minuten opnieuw zou starten, schoof een klok van 15 minuten
  // eindeloos voor zich uit.
  const timers = []
  const failSafe = new FailSafeTimer({
    timeoutMs: 60000,
    onExpire: () => {},
    setTimer: (fn) => { timers.push(fn); return timers.length },
    clearTimer: (handle) => { timers[handle - 1] = null }
  })
  failSafe.arm()
  failSafe.arm()
  assert.strictEqual(timers.length, 1)
  assert.strictEqual(timers.filter(Boolean).length, 1)
})

test('een fail-safe van 0 seconden staat uit', () => {
  let fired = 0
  const failSafe = new FailSafeTimer({ timeoutMs: 0, onExpire: () => { fired += 1 } })
  failSafe.kick()
  assert.strictEqual(failSafe.enabled, false)
  assert.strictEqual(fired, 0)
})
