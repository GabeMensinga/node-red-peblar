'use strict'

// Gedragstests voor flow/fn_begrenzer.js.
//
// Deze node is het laatste wat tussen een energiemanager en de hoofdzekering staat, en
// hij draait als function-node op het toestel: een fout hierin merk je pas aan een
// doorgeslagen zekering. Daarom draaien we de code hier echt, met een nagebootste
// Node-RED-omgeving, in plaats van hem alleen op syntaxis te controleren.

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

test('in Automatisch wordt een te hoge vraag van de energiemanager geklemd', () => {
  const o = omgeving({ evMode: AUTO, lastMaxA: 11 })
  const uit = begrenzer({ topic: 'dess', payload: { currentA: 16 } }, o.node, o.flow, o.context)
  assert.deepStrictEqual(uit, { topic: 'dess', payload: { currentA: 11 } })
  assert.match(o.waarschuwingen.join(' '), /hoofdzekering gaat voor/)
})

test('in Automatisch blijft een vraag binnen de ruimte ongemoeid', () => {
  const o = omgeving({ evMode: AUTO, lastMaxA: 16 })
  const uit = begrenzer({ topic: 'dess', payload: { currentA: 10 } }, o.node, o.flow, o.context)
  assert.deepStrictEqual(uit, { topic: 'dess', payload: { currentA: 10 } })
  assert.deepStrictEqual(o.waarschuwingen, [])
})

test('zonder netmeting klemmen we niet, ook niet in Automatisch', () => {
  const o = omgeving({ evMode: AUTO })
  const uit = begrenzer({ topic: 'dess', payload: { currentA: 16 } }, o.node, o.flow, o.context)
  assert.deepStrictEqual(uit, { topic: 'dess', payload: { currentA: 16 } })
})

test('een seintje van de lastverdeling stelt de lopende vraag in Automatisch bij', () => {
  // Dit was de bug: in Automatisch liep dit seintje dood, dus een krimpende zekering
  // haalde de lopende laadvraag nooit opnieuw door de begrenzer.
  const o = omgeving({ evMode: AUTO, lastMaxA: 16 })
  begrenzer({ topic: 'dess', payload: { currentA: 16 } }, o.node, o.flow, o.context)

  o.flowOpslag.set('lastMaxA', 8)
  const uit = begrenzer({ topic: 'lastverdeling', payload: { maxA: 8 } }, o.node, o.flow, o.context)
  assert.deepStrictEqual(uit, { topic: 'dess', payload: { currentA: 8 } })
})

test('geen ruimte betekent pauzeren, niet onder de laadondergrens kruipen', () => {
  const o = omgeving({ evMode: AUTO, lastMaxA: 3 })
  const uit = begrenzer({ topic: 'dess', payload: { currentA: 16 } }, o.node, o.flow, o.context)
  assert.deepStrictEqual(uit, { topic: 'dess', payload: { pause: true } })
})

test('een hartslag in Automatisch meldt de stand van de paal en klemt niet', () => {
  const o = omgeving({ evMode: AUTO, lastMaxA: 8, peblarLimietMa: 16000 })
  // Eerst een laadvraag: zonder dat valt de hartslag terecht stil, want er is niets
  // om bij te stellen en de fail-safe hoort dan ook niet gerustgesteld te worden.
  begrenzer({ topic: 'dess', payload: { currentA: 8 } }, o.node, o.flow, o.context)

  const uit = begrenzer({ topic: 'hartslag', payload: {} }, o.node, o.flow, o.context)
  assert.deepStrictEqual(uit, { topic: 'dess', payload: { currentMa: 16000 } })
})

test('een hartslag zonder laadvraag doet niets', () => {
  const o = omgeving({ evMode: AUTO, lastMaxA: 8, peblarLimietMa: 16000 })
  assert.strictEqual(begrenzer({ topic: 'hartslag', payload: {} }, o.node, o.flow, o.context), null)
})

test('het topic gaat ongewijzigd door, anders antwoordt de bevestiging de CEM niet', () => {
  const o = omgeving({ evMode: HANDMATIG, lastMaxA: 16 })
  const uit = begrenzer({ topic: 'handmatig', payload: { currentA: 12 } }, o.node, o.flow, o.context)
  assert.strictEqual(uit.topic, 'handmatig')
})

test('handmatig wordt nog steeds geklemd zoals voorheen', () => {
  const o = omgeving({ evMode: HANDMATIG, lastMaxA: 10 })
  const uit = begrenzer({ topic: 'handmatig', payload: { currentA: 16 } }, o.node, o.flow, o.context)
  assert.deepStrictEqual(uit, { topic: 'handmatig', payload: { currentA: 10 } })
  // Geen waarschuwing: die is er alleen als we de ENERGIEMANAGER terugnemen.
  assert.deepStrictEqual(o.waarschuwingen, [])
})

test('het aantal fasen blijft bij de vraag horen als er geklemd wordt', () => {
  const o = omgeving({ evMode: AUTO, lastMaxA: 11 })
  const uit = begrenzer({ topic: 'dess', payload: { currentA: 16, force1Phase: false } },
    o.node, o.flow, o.context)
  assert.deepStrictEqual(uit.payload, { currentA: 11, force1Phase: false })
})

test('de waarschuwing komt maar een keer per omslag, niet bij elke meting', () => {
  const o = omgeving({ evMode: AUTO, lastMaxA: 11 })
  for (let i = 0; i < 4; i++) {
    begrenzer({ topic: 'dess', payload: { currentA: 16 } }, o.node, o.flow, o.context)
  }
  assert.strictEqual(o.waarschuwingen.length, 1)

  o.flowOpslag.set('lastMaxA', 16)
  begrenzer({ topic: 'dess', payload: { currentA: 16 } }, o.node, o.flow, o.context)
  assert.strictEqual(o.waarschuwingen.length, 2)
  assert.match(o.waarschuwingen[1], /ruimte op de hoofdzekering is terug/)
})
