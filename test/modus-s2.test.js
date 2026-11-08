'use strict'

// Gedragstests voor "S2-instructie -> Peblar": de heenweg van Dynamic ESS naar de paal.
//
// De terugweg (fn_bevestiging) had al tests, de heenweg niet. Juist die twee moeten
// elkaars spiegelbeeld zijn: wat DESS als factor stuurt, rekenen wij om naar ampere, en
// de bevestiging rekent dat weer terug naar een factor. Lopen die uiteen, dan ziet DESS
// een ander antwoord dan hij vroeg en blijft hij instructies herhalen. Daarom staat de
// heen-en-terugtest hieronder: die bewaakt het paar, niet één node.

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')

const flowJson = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'examples', 'peblar-vrm-dess.json'), 'utf8'))

const zoek = (naam) => {
  const n = flowJson.find(x => x.type === 'function' && x.name === naam)
  assert.ok(n, `functienode "${naam}" staat niet in de gebouwde flow`)
  return new Function('msg', 'node', 'flow', 'context', n.func)
}
const modus = zoek('S2-instructie -> Peblar')
const bevestiging = zoek('Bevestiging op terugkoppeling')

// De modus-id's en grenzen uit de systeembeschrijving halen, niet overtypen.
const ombc = flowJson.find(n => n.type === 's2-ombc-config')
assert.ok(ombc, 's2-ombc-config ontbreekt')
const modi = JSON.parse(ombc.systemDescription).operationModes
const idVan = (label) => {
  const m = modi.find(x => x.diagnostic_label === label)
  assert.ok(m, `modus "${label}" staat niet in de systeembeschrijving`)
  return m.id
}
const STANDBY = idVan('Standby/off')
const LADEN = idVan('Laden')
const LADEN_MAX = idVan('Laden maximaal')
const LADEN_1F = idVan('Laden op 1 fase')

const AUTO = 1
const HANDMATIG = 0

function omgeving (flowWaarden) {
  const opslag = new Map(Object.entries(Object.assign({ evMode: AUTO }, flowWaarden)))
  const waarschuwingen = []
  return {
    opslag,
    waarschuwingen,
    node: { status: () => {}, warn: (t) => waarschuwingen.push(String(t)) },
    flow: { get: (k) => opslag.get(k), set: (k, v) => opslag.set(k, v) },
    context: { get: () => undefined, set: () => {} }
  }
}

/** Eén instructie van de energiemanager. Geeft { opdracht, melding, flow }. */
function instrueer (payload, flowWaarden, topic) {
  const o = omgeving(flowWaarden)
  const uit = modus(
    { topic: topic === undefined ? 'ModeInstruction' : topic, cemId: 'dynamic_ess', payload },
    o.node, o.flow, o.context)
  return { opdracht: uit[0], melding: uit[1], flow: o.opslag, waarschuwingen: o.waarschuwingen }
}

// --- Factor naar ampere -------------------------------------------------------------

test('factor 0 is de laadondergrens, niet stilstand', () => {
  const r = instrueer({ id: LADEN, factor: 0 })
  assert.deepStrictEqual(r.opdracht.payload, { currentA: 6, force1Phase: false })
})

test('factor 1 is de bovengrens van de paal', () => {
  const r = instrueer({ id: LADEN, factor: 1 })
  assert.deepStrictEqual(r.opdracht.payload, { currentA: 16, force1Phase: false })
})

test('halverwege het bereik ligt halverwege de stroom', () => {
  const r = instrueer({ id: LADEN, factor: 0.5 })
  assert.deepStrictEqual(r.opdracht.payload, { currentA: 11, force1Phase: false })
})

test('een factor buiten 0-1 wordt binnen het bereik getrokken', () => {
  assert.strictEqual(instrueer({ id: LADEN, factor: 2 }).opdracht.payload.currentA, 16)
  assert.strictEqual(instrueer({ id: LADEN, factor: -1 }).opdracht.payload.currentA, 6)
})

test('Standby pauzeert, ook al stuurt de CEM er factor 1 bij', () => {
  // Voor een vaste modus stuurt de CEM factor 1.0. Zou je alleen naar de factor kijken,
  // dan werd 'uit' juist voluit laden.
  const r = instrueer({ id: STANDBY, factor: 1 })
  assert.deepStrictEqual(r.opdracht.payload, { pause: true })
})

test('de vaste maximummodus laadt vol, wat de factor ook zegt', () => {
  const r = instrueer({ id: LADEN_MAX, factor: 0 })
  assert.deepStrictEqual(r.opdracht.payload, { currentA: 16, force1Phase: false })
})

test('de eenfasige modus vraagt om een fasewissel', () => {
  const r = instrueer({ id: LADEN_1F, factor: 1 })
  assert.deepStrictEqual(r.opdracht.payload, { currentA: 16, force1Phase: true })
})

test('bij pauzeren laten we de fasen met rust', () => {
  const r = instrueer({ id: STANDBY, factor: 1 })
  assert.strictEqual(r.opdracht.payload.force1Phase, undefined)
})

test('een absoluut vermogen gaat voor op de factor', () => {
  const r = instrueer({ id: LADEN, factor: 0, power_per_phase_w: 2300 })
  assert.strictEqual(r.opdracht.payload.currentA, 10)
})

test('een onbegrepen instructie schrijft niets', () => {
  const r = instrueer({ id: LADEN })
  assert.strictEqual(r.opdracht, null)
  assert.ok(r.waarschuwingen.some(w => w.includes('onbegrepen S2-instructie')))
})

// --- Het paar heen en terug ----------------------------------------------------------

test('wat DESS vraagt komt als dezelfde factor weer terug', () => {
  // De bewaker van het paar: zet iemand een grens in de ene node anders, dan valt dit om.
  //
  // Factor 1.0 staat hier bewust NIET bij. Op precies de bovengrens bevestigt de andere
  // node de vaste maximummodus in plaats van de regelbare, terwijl DESS om de regelbare
  // vroeg. Dat is een open punt (zie de audit, bevinding 6) en geen vastgelegd gedrag;
  // zodra dat besloten is hoort 1 hier gewoon bij te staan.
  for (const factor of [0, 0.25, 0.5, 0.75]) {
    const heen = instrueer({ id: LADEN, factor })
    const o = omgeving({ s2Openstaand: { cemId: 'dynamic_ess', id: LADEN } })
    const terug = bevestiging(
      { topic: 'dess', payload: { written: true, targetMa: heen.opdracht.payload.currentA * 1000, force1Phase: false } },
      o.node, o.flow, o.context)
    assert.strictEqual(terug[1].payload.id, LADEN, `modus klopt niet bij factor ${factor}`)
    assert.strictEqual(terug[1].payload.factor, factor, `factor ${factor} kwam terug als ${terug[1].payload.factor}`)
  }
})

// --- Wie er stuurt --------------------------------------------------------------------

test('in Handmatig voeren we geen instructie uit, maar antwoorden we wel', () => {
  const r = instrueer({ id: LADEN, factor: 1 }, { evMode: HANDMATIG, peblarLimietMa: 0 })
  assert.strictEqual(r.opdracht, null, 'een instructie zou een handmatige sessie afbreken')
  assert.strictEqual(r.melding.topic, 'ModeConfirmation')
  assert.strictEqual(r.melding.payload.id, STANDBY)
})

test('een ModeRequest beantwoorden we ongeacht de modus', () => {
  const r = instrueer({}, { evMode: HANDMATIG, peblarLimietMa: 16000, s2LaadModus: LADEN_MAX, s2LaadFactor: 1 },
    'ModeRequest')
  assert.strictEqual(r.opdracht, null)
  assert.deepStrictEqual(r.melding.payload, { id: LADEN_MAX, factor: 1 })
})

test('ander verkeer van de S2-node laten we stil passeren', () => {
  const r = instrueer({}, {}, 'KeepAlive')
  assert.strictEqual(r.opdracht, null)
  assert.strictEqual(r.melding, null)
  assert.deepStrictEqual(r.waarschuwingen, [])
})
