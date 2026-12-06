'use strict'

const test = require('node:test')
const assert = require('node:assert')

const { PeblarClient, normalizeState } = require('../lib/peblar-client')
const { createFakePeblar } = require('./fake-peblar')

/** Start een nep-paal en geef hem met een client aan `fn`; ruimt daarna op. */
async function withFake (options, fn) {
  const fake = createFakePeblar(options)
  const host = await fake.listen()
  const client = new PeblarClient(Object.assign({ host, token: 'test-token' }, options.client))
  try {
    await fn(client, fake)
  } finally {
    await fake.close()
  }
}

test('health werkt zonder token', async () => {
  await withFake({ client: { token: '' } }, async (client, fake) => {
    const health = await client.health()
    assert.strictEqual(health.AccessMode, 'ReadWrite')
    assert.strictEqual(fake.state.requests[0].headers.authorization, undefined)
  })
})

test('token gaat mee zonder Bearer-voorvoegsel', async () => {
  await withFake({}, async (client, fake) => {
    await client.system()
    assert.strictEqual(fake.state.requests[0].headers.authorization, 'test-token')
  })
})

test('verkeerd token geeft een fout met kind "auth"', async () => {
  await withFake({ client: { token: 'fout' } }, async client => {
    await assert.rejects(() => client.system(), err => err.kind === 'auth')
  })
})

test('ReadOnly-modus geeft een fout met kind "forbidden"', async () => {
  await withFake({ accessMode: 'ReadOnly' }, async client => {
    await assert.rejects(() => client.setChargeCurrentLimit(10000), err => err.kind === 'forbidden')
  })
})

test('readState voegt evinterface en meter samen', async () => {
  await withFake({ chargeCurrentLimit: 12000 }, async client => {
    const state = await client.readState()
    assert.strictEqual(state.charging, true)
    assert.strictEqual(state.connected, true)
    assert.strictEqual(state.fault, false)
    assert.strictEqual(state.currentLimitMa, 12000)
    assert.strictEqual(state.limitedByUs, true)
    assert.strictEqual(state.powerW, 10901)
    assert.deepStrictEqual(state.currentPhasesMa, [15800, 15700, 15900])
  })
})

test('setChargeCurrentLimit schrijft alleen dat veld', async () => {
  await withFake({}, async (client, fake) => {
    await client.setChargeCurrentLimit(8000)
    const patch = fake.state.requests.find(r => r.method === 'PATCH')
    assert.deepStrictEqual(JSON.parse(patch.body), { ChargeCurrentLimit: 8000 })
    assert.strictEqual(fake.state.chargeCurrentLimit, 8000)
    assert.strictEqual(fake.state.force1Phase, false)
  })
})

test('patchEvInterface weigert een leeg verzoek', async () => {
  await withFake({}, async client => {
    await assert.rejects(() => client.patchEvInterface({}), TypeError)
  })
})

test('429 wordt een keer opnieuw geprobeerd', async () => {
  await withFake({ failWith429: 1, client: { retryOn429: 1 } }, async (client, fake) => {
    const system = await client.system()
    assert.strictEqual(system.PhaseCount, 3)
    assert.strictEqual(fake.state.requests.length, 2)
  })
})

test('429 die blijft komen geeft kind "ratelimited"', async () => {
  await withFake({ failWith429: 5, client: { retryOn429: 1 } }, async client => {
    await assert.rejects(() => client.system(), err => err.kind === 'ratelimited')
  })
})

test('onbereikbare paal geeft kind "connection"', async () => {
  const client = new PeblarClient({ host: '127.0.0.1:1', token: 'x', timeoutMs: 500 })
  await assert.rejects(() => client.system(), err => err.kind === 'connection')
})

test('een lege body (202) is geen protocolfout', async () => {
  await withFake({}, async client => {
    const result = await client.authorizeChargeSession({ token: 'ABC' })
    assert.deepStrictEqual(result, {})
  })
})

test('normalizeState laat ontbrekende fasen als null staan', () => {
  const state = normalizeState(
    { CpState: 'State A', ChargeCurrentLimit: 0, ChargeCurrentLimitActual: 0, ChargeCurrentLimitSource: 'Installation limit' },
    { CurrentPhase1: 0, CurrentPhase2: null, CurrentPhase3: null, VoltagePhase1: 230, PowerTotal: 0, EnergyTotal: 1, EnergySession: 0 }
  )
  assert.strictEqual(state.connected, false)
  assert.strictEqual(state.charging, false)
  assert.strictEqual(state.lockState, null)
  assert.strictEqual(state.limitedByUs, false)
  assert.deepStrictEqual(state.currentPhasesMa, [0, null, null])
})

test('een onbekende CpState is geen fout', () => {
  const state = normalizeState({ CpState: 'State Z' }, {})
  assert.strictEqual(state.cpState, 'State Z')
  assert.strictEqual(state.charging, false)
})

test('een gesloten client herhaalt een 429 niet meer', async () => {
  // Na een redeploy mag een wachtende herhaling niet alsnog naar de paal schrijven.
  await withFake({ failWith429: 1, client: { retryOn429: 1 } }, async (client, fake) => {
    const verzoek = client.system()
    client.closed = true
    await assert.rejects(() => verzoek, err => err.kind === 'ratelimited')
  })
})
