'use strict'

// flow/fn_handbediening.js: een moduswissel uit VRM moet met de NIEUWE modus werken.

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')

const code = fs.readFileSync(path.join(__dirname, '..', 'flow', 'fn_handbediening.js'), 'utf8')
const handbediening = new Function('msg', 'node', 'flow', 'context', code)

function omgeving (flowWaarden, stand) {
  const f = new Map(Object.entries(flowWaarden || {}))
  const c = new Map(stand ? [['stand', stand]] : [])
  return {
    f,
    node: { status () {}, warn () {} },
    flow: { get: (k) => f.get(k), set: (k, v) => f.set(k, v) },
    context: { get: (k) => c.get(k), set: (k, v) => c.set(k, v) }
  }
}

test('Auto -> Handmatig past meteen de handmatige stroom toe (issue #10)', () => {
  // De leesnode meldt de nieuwe modus pas later; evMode staat nog op Auto.
  const o = omgeving({ evMode: 1, laadvraag: { topic: 'dess', gevraagdA: 16 } },
    { mode: 1, startStop: 1, setCurrent: 10 })
  const uit = handbediening({ topic: '/Mode', payload: 0 }, o.node, o.flow, o.context)
  assert.deepStrictEqual(uit, { topic: 'handbediening', payload: { currentA: 10 } })
  assert.strictEqual(o.f.get('laadvraag'), null, 'oude dess-vraag bleef staan voor de hartslag')
  assert.strictEqual(o.f.get('evMode'), 1, 'evMode is van Modus onthouden, niet van ons')
})

test('SetCurrent volgt nog steeds de modus van de leesnode', () => {
  const o = omgeving({ evMode: 1 }, { mode: 0, startStop: 1, setCurrent: 10 })
  assert.strictEqual(handbediening({ topic: '/SetCurrent', payload: 12 }, o.node, o.flow, o.context), null)
})
