'use strict'

// Gedragstests voor flow/fn_begrenzer.js.
//
// Deze node is het laatste wat tussen een stuurder en de paal staat, en hij draait als
// function-node op het toestel. Daarom draaien we de code hier echt, met een nagebootste
// Node-RED-omgeving, in plaats van hem alleen op syntaxis te controleren.
//
// De hoofdzekering komt hier NIET meer in voor: die bewaakt de Peblar zelf met zijn
// lastverdeling op de P1-meter. Wat deze node nog begrenst is het bereik van de paal.

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')

const code = fs.readFileSync(path.join(__dirname, '..', 'flow', 'fn_begrenzer.js'), 'utf8')
const begrenzer = new Function('msg', 'node', 'flow', 'context', code)

function omgeving (flowWaarden) {
  const flowOpslag = new Map(Object.entries(flowWaarden || {}))
  const contextOpslag = new Map()
  const waarschuwingen = []
  const statussen = []
  return {
    waarschuwingen,
    statussen,
    flowOpslag,
    node: {
      warn: (t) => waarschuwingen.push(String(t)),
      status: (s) => statussen.push(s)
    },
    flow: { get: (k) => flowOpslag.get(k), set: (k, v) => flowOpslag.set(k, v) },
    context: { get: (k) => contextOpslag.get(k), set: (k, v) => contextOpslag.set(k, v) }
  }
}

const AUTO = 1
const HANDMATIG = 0

test('de vraag van de energiemanager gaat ongewijzigd door', () => {
  const o = omgeving({ evMode: AUTO })
  const uit = begrenzer({ topic: 'dess', payload: { currentA: 16 } }, o.node, o.flow, o.context)
  assert.deepStrictEqual(uit, { topic: 'dess', payload: { currentA: 16 } })
  assert.deepStrictEqual(o.waarschuwingen, [])
})

test('de paal regelt de hoofdzekering zelf: deze node klemt daar niet meer op', () => {
  // Regressietest. Blijft er ergens een lastMaxA uit een oude deploy in de flowcontext
  // staan, dan mag die de laadstroom niet alsnog terugnemen - dan zouden de Peblar en
  // deze node allebei op dezelfde grootheid regelen.
  const o = omgeving({ evMode: AUTO, lastMaxA: 8 })
  const uit = begrenzer({ topic: 'dess', payload: { currentA: 16 } }, o.node, o.flow, o.context)
  assert.deepStrictEqual(uit, { topic: 'dess', payload: { currentA: 16 } })
})

test('boven het bereik van de paal klemmen we op de bovengrens', () => {
  const o = omgeving({ evMode: HANDMATIG })
  const uit = begrenzer({ topic: 'handmatig', payload: { currentA: 32 } }, o.node, o.flow, o.context)
  assert.deepStrictEqual(uit, { topic: 'handmatig', payload: { currentA: 16 } })
})

test('onder de laadondergrens pauzeren we, in plaats van eronder te kruipen', () => {
  const o = omgeving({ evMode: AUTO })
  const uit = begrenzer({ topic: 'dess', payload: { currentA: 3 } }, o.node, o.flow, o.context)
  assert.deepStrictEqual(uit, { topic: 'dess', payload: { pause: true } })
})

test('een pauze blijft een pauze', () => {
  const o = omgeving({ evMode: AUTO })
  const uit = begrenzer({ topic: 'dess', payload: { pause: true } }, o.node, o.flow, o.context)
  assert.deepStrictEqual(uit, { topic: 'dess', payload: { pause: true } })
})

test('een hartslag in Automatisch schrijft geen stroom (issue #9)', () => {
  // Eerder stuurde de hartslag de laatst GELEZEN limiet als 'dess'-setpoint. Liep de
  // lezing achter op een net gestarte laadsessie, dan pauzeerde dat de paal.
  const o = omgeving({ evMode: AUTO, peblarLimietMa: 0, s2Hartslag: Date.now() })
  begrenzer({ topic: 'dess', payload: { currentA: 9 } }, o.node, o.flow, o.context)

  const uit = begrenzer({ topic: 'hartslag', payload: {} }, o.node, o.flow, o.context)
  assert.deepStrictEqual(uit, { topic: 'hartslag', payload: { failSafe: 'disarm' } })
})

test('een hartslag in Automatisch zet de fail-safe aan als de CEM stil is (issue #11)', () => {
  const o = omgeving({ evMode: AUTO, s2Hartslag: Date.now() - 10 * 60 * 1000 })
  const uit = begrenzer({ topic: 'hartslag', payload: {} }, o.node, o.flow, o.context)
  assert.deepStrictEqual(uit, { topic: 'hartslag', payload: { failSafe: 'arm' } })
})

test('een hartslag in Handmatig geeft de laatste vraag opnieuw door', () => {
  // Dit is wat de fail-safe van de schrijf-node gerust houdt: handbediening meldt zich
  // na het instellen niet meer, en zonder hartslag leest die stilte als een uitgevallen
  // stuurder die een lopende laadsessie hoort af te breken.
  const o = omgeving({ evMode: HANDMATIG })
  begrenzer({ topic: 'handmatig', payload: { currentA: 12 } }, o.node, o.flow, o.context)

  const uit = begrenzer({ topic: 'hartslag', payload: {} }, o.node, o.flow, o.context)
  assert.deepStrictEqual(uit, { topic: 'handmatig', payload: { currentA: 12 } })
})

test('een hartslag zonder laadvraag doet niets', () => {
  const o = omgeving({ evMode: HANDMATIG, peblarLimietMa: 16000 })
  assert.strictEqual(begrenzer({ topic: 'hartslag', payload: {} }, o.node, o.flow, o.context), null)
})

test('het topic gaat ongewijzigd door, anders antwoordt de bevestiging de CEM niet', () => {
  const o = omgeving({ evMode: HANDMATIG })
  const uit = begrenzer({ topic: 'handmatig', payload: { currentA: 12 } }, o.node, o.flow, o.context)
  assert.strictEqual(uit.topic, 'handmatig')
})

test('het aantal fasen blijft bij de vraag horen als er geklemd wordt', () => {
  const o = omgeving({ evMode: AUTO })
  const uit = begrenzer({ topic: 'dess', payload: { currentA: 32, force1Phase: false } },
    o.node, o.flow, o.context)
  assert.deepStrictEqual(uit.payload, { currentA: 16, force1Phase: false })
})

test('een onbegrepen laadvraag wordt gemeld en niet doorgestuurd', () => {
  const o = omgeving({ evMode: HANDMATIG })
  assert.strictEqual(
    begrenzer({ topic: 'handmatig', payload: { ietsAnders: 1 } }, o.node, o.flow, o.context), null)
  assert.match(o.waarschuwingen.join(' '), /onbegrepen laadvraag/)
})
