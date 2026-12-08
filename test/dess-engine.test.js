'use strict'

// De bedrading van peblar-dess: komt elk soort bericht bij het juiste stuk uit, en gaat
// wat eruit komt naar de juiste uitgang? De stukken zelf hebben hun eigen tests.

const test = require('node:test')
const assert = require('node:assert')
const { DessEngine } = require('../lib/dess/engine')
const { CONSTANTEN } = require('../lib/dess')

function bouw () {
  const uit = { virtueel: [], s2: [], verslag: [], bewaar: [] }
  const geschreven = []
  const log = { warnings: [], errors: [] }
  const engine = new DessEngine({
    log: {
      warn: (t) => log.warnings.push(String(t)),
      error: (t) => log.errors.push(String(t)),
      status: () => {}
    },
    uit: {
      virtueel: (m) => uit.virtueel.push(m),
      s2: (m) => uit.s2.push(m),
      verslag: (m) => uit.verslag.push(m),
      bewaar: (c) => uit.bewaar.push(c)
    }
  })
  engine.writer = {
    handle (msg) {
      geschreven.push(msg)
      const p = msg.payload || {}
      if (p.failSafe) return Promise.resolve(null)
      const targetMa = p.pause ? 0 : Math.round((p.currentA || 0) * 1000)
      return Promise.resolve({ written: true, targetMa, force1Phase: p.force1Phase })
    }
  }
  return { engine, uit, geschreven, log }
}

test('een S2-instructie wordt een laadstroom en een bevestiging aan de CEM', async () => {
  const { engine, uit, geschreven } = bouw()
  engine.flowOpslag.set('evMode', 1)
  await engine.invoer({
    topic: 'ModeInstruction',
    cemId: 'dynamic_ess',
    payload: { id: CONSTANTEN.MODE_LADEN, factor: 1 }
  })
  assert.strictEqual(geschreven.length, 1)
  assert.strictEqual(geschreven[0].topic, 'dess')
  assert.strictEqual(geschreven[0].payload.currentA, 16)
  assert.ok(uit.s2.some(m => m.topic === 'ModeConfirmation' || (m.payload && m.payload.id)),
    'geen bevestiging naar s2-ombc')
})

test('handbediening uit VRM gaat via de begrenzer naar de paal', async () => {
  const { engine, geschreven } = bouw()
  engine.flowOpslag.set('evMode', 0)
  await engine.invoer({ topic: '/SetCurrent', payload: 10 })
  await engine.invoer({ topic: '/StartStop', payload: 1 })
  assert.deepStrictEqual(geschreven[geschreven.length - 1].payload, { currentA: 10 })
})

test('S2-verkeer met een cemId zet het levensteken voor de hartslag', async () => {
  const { engine, geschreven } = bouw()
  engine.flowOpslag.set('evMode', 1)
  await engine.invoer({ payload: { command: 'KeepAlive', cemId: 'dynamic_ess' } })
  await engine.hartslag()
  assert.deepStrictEqual(geschreven[0].payload, { failSafe: 'disarm' })
})

test('een lezing voedt de virtuele lader', () => {
  const { engine, uit } = bouw()
  engine.metingen({ cpState: 'State B', connected: true, charging: false, currentLimitMa: 0, powerW: 0 })
  assert.strictEqual(uit.virtueel.length, 1)
  assert.strictEqual(uit.virtueel[0].payload['/Connected'], 1)
})

test('een leesfout meldt de lader als niet verbonden', () => {
  const { engine, uit } = bouw()
  engine.leesfout()
  assert.strictEqual(uit.virtueel[0].payload['/Connected'], 0)
  assert.ok(!('/Status' in uit.virtueel[0].payload), 'status 0 zou een lopende laadsessie in VRM splitsen')
})

test('een vensterkeuze wordt bewaard en stuurt de paal in Gepland laden', async () => {
  const { engine, uit } = bouw()
  engine.flowOpslag.set('evMode', 2)
  await engine.invoer({ rol: 'venster', payload: 0 })
  assert.strictEqual(uit.bewaar.length, 1)
  assert.strictEqual(uit.bewaar[0].van, '23:00')
})

test('een moduswissel uit VRM (/Mode) zet ook de modus voor de rest (issue #14)', async () => {
  const { engine } = bouw()
  await engine.invoer({ topic: '/Mode', payload: 2 })
  assert.strictEqual(engine.flowOpslag.get('evMode'), 2)
})

test('VRM-modus lezen komt aan via rol (oudere flows)', async () => {
  const { engine } = bouw()
  await engine.invoer({ rol: 'vrm-modus', payload: 1 })
  assert.strictEqual(engine.flowOpslag.get('evMode'), 1)
})

test('een onbekend bericht geeft een waarschuwing in plaats van een schrijfactie', async () => {
  const { engine, geschreven, log } = bouw()
  await engine.invoer({ payload: 42 })
  assert.strictEqual(geschreven.length, 0)
  assert.strictEqual(log.warnings.length, 1)
})
