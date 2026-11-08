'use strict'

// Gedragstests voor de vensternode (gepland laden).
//
// Twee dingen staan hier centraal. Ten eerste de klok: een blok dat over middernacht
// heen loopt is binnen zodra je NA de start zit OF VOOR het einde, en dat is precies
// het soort rekenwerk waar een tekentfout niet opvalt tot het een keer misgaat.
// Ten tweede de instelling: wat hier binnenkomt wordt BEWAARD, in de flowcontext en in
// venster.json. Een onbruikbare waarde die blijft staan zet gepland laden voorgoed stil.
//
// Draait de code uit de gebouwde flow, net als bevestiging.test.js, zodat we testen
// wat er op het toestel terechtkomt inclusief wat build.py invult.

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')

const flowJson = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'examples', 'peblar-vrm-dess.json'), 'utf8'))

const node = flowJson.find(n => n.type === 'function' && n.name === 'Venster -> Peblar')
assert.ok(node, 'functienode "Venster -> Peblar" staat niet in de gebouwde flow')
const venster = new Function('msg', 'node', 'flow', 'context', node.func)

const INGEPLAND = 2
const AUTO = 1

/** Zet de klok vast op een lokaal tijdstip; alles behalve uur en minuut blijft echt. */
function metKlok (uur, minuut, fn) {
  const Echt = global.Date
  class NepDate extends Echt {
    getHours () { return uur }
    getMinutes () { return minuut }
  }
  NepDate.now = Echt.now
  global.Date = NepDate
  try {
    return fn()
  } finally {
    global.Date = Echt
  }
}

function omgeving (flowWaarden) {
  const opslag = new Map(Object.entries(Object.assign({ evMode: INGEPLAND }, flowWaarden)))
  const waarschuwingen = []
  return {
    opslag,
    waarschuwingen,
    node: { status: () => {}, warn: (t) => waarschuwingen.push(String(t)) },
    flow: { get: (k) => opslag.get(k), set: (k, v) => opslag.set(k, v) },
    context: { get: () => undefined, set: () => {} }
  }
}

/** Een minuut-tik op `uur:minuut`. Geeft { opdracht, opslaan, flow, waarschuwingen }. */
function tik (uur, minuut, flowWaarden) {
  const o = omgeving(flowWaarden)
  const uit = metKlok(uur, minuut, () =>
    venster({ topic: 'tik', payload: Date.now() }, o.node, o.flow, o.context))
  return { opdracht: uit[0], opslaan: uit[1], flow: o.opslag, waarschuwingen: o.waarschuwingen }
}

/**
 * Een instelbericht, gevolgd door de beslissing die daar meteen uit volgt.
 * Een bericht waar niets bruikbaars in staat levert `null` op in plaats van twee
 * uitgangen; dan zijn opdracht en opslaan allebei null.
 */
function stel (payload, uur, minuut, flowWaarden) {
  const o = omgeving(flowWaarden)
  const uit = metKlok(uur, minuut, () =>
    venster({ payload }, o.node, o.flow, o.context)) || [null, null]
  return { opdracht: uit[0], opslaan: uit[1], flow: o.opslag, waarschuwingen: o.waarschuwingen }
}

const NACHT = { van: '23:00', tot: '07:00', actief: true, stroomA: 16 }
const OVERDAG = { van: '09:00', tot: '17:00', actief: true, stroomA: 10 }

// --- De klok ----------------------------------------------------------------------

test('een blok over middernacht is binnen na de start', () => {
  const r = tik(23, 30, { venster: NACHT })
  assert.deepStrictEqual(r.opdracht, { topic: 'venster', payload: { currentA: 16 } })
})

test('een blok over middernacht is binnen voor het einde', () => {
  const r = tik(2, 0, { venster: NACHT })
  assert.deepStrictEqual(r.opdracht, { topic: 'venster', payload: { currentA: 16 } })
})

test('vlak voor de start van een nachtblok wordt gepauzeerd', () => {
  const r = tik(22, 30, { venster: NACHT })
  assert.deepStrictEqual(r.opdracht, { topic: 'venster', payload: { pause: true } })
})

test('het einde van het blok valt er zelf buiten', () => {
  // 23:00-07:00 betekent tot 07:00, niet tot en met.
  const r = tik(7, 0, { venster: NACHT })
  assert.deepStrictEqual(r.opdracht, { topic: 'venster', payload: { pause: true } })
})

test('een gewoon blok binnen een dag vraagt allebei de grenzen', () => {
  assert.deepStrictEqual(tik(12, 0, { venster: OVERDAG }).opdracht,
    { topic: 'venster', payload: { currentA: 10 } })
  assert.deepStrictEqual(tik(8, 59, { venster: OVERDAG }).opdracht,
    { topic: 'venster', payload: { pause: true } })
  assert.deepStrictEqual(tik(17, 0, { venster: OVERDAG }).opdracht,
    { topic: 'venster', payload: { pause: true } })
})

test('hetzelfde besluit wordt niet elke minuut opnieuw gestuurd', () => {
  const r = tik(2, 0, { venster: NACHT, vensterBinnen: true, peblarLimietMa: 16000 })
  assert.strictEqual(r.opdracht, null)
})

test('doet de paal iets anders dan besloten, dan corrigeren we binnen een minuut', () => {
  // Iemand zet de paal tussendoor aan terwijl we buiten het blok zitten.
  const r = tik(12, 0, { venster: NACHT, vensterBinnen: false, peblarLimietMa: 16000 })
  assert.deepStrictEqual(r.opdracht, { topic: 'venster', payload: { pause: true } })
})

// --- Wie er stuurt ------------------------------------------------------------------

test('in Automatisch houdt het venster zijn mond', () => {
  const r = tik(2, 0, { venster: NACHT, evMode: AUTO })
  assert.strictEqual(r.opdracht, null)
})

test('zonder bekende modus grijpen we niet in', () => {
  const o = omgeving({ venster: NACHT })
  o.opslag.delete('evMode')
  const uit = metKlok(2, 0, () => venster({ topic: 'tik', payload: 1 }, o.node, o.flow, o.context))
  assert.strictEqual(uit[0], null)
})

// --- De instelling wordt bewaard, dus die moet kloppen -------------------------------

test('een onbruikbare laadstroom wordt geweigerd en niet bewaard', () => {
  // Regressietest. Number('16 A') is NaN; zou die worden opgeslagen, dan stuurde dit
  // blok elke minuut { currentA: NaN } en laadde gepland laden nooit meer - ook niet
  // na een herstart, want de waarde gaat naar venster.json.
  const r = stel({ stroomA: '16 A' }, 2, 0, { venster: NACHT })
  assert.strictEqual(r.flow.get('venster').stroomA, 16, 'de NaN is alsnog bewaard')
  assert.strictEqual(r.opslaan, null, 'er wordt niets naar venster.json geschreven')
  assert.ok(r.waarschuwingen.some(w => w.includes('onbruikbare laadstroom')))
})

test('een laadstroom boven het bereik van de paal wordt geweigerd', () => {
  const r = stel({ stroomA: 32 }, 2, 0, { venster: NACHT })
  assert.strictEqual(r.flow.get('venster').stroomA, 16)
  assert.ok(r.waarschuwingen.some(w => w.includes('onbruikbare laadstroom')))
})

test('de rest van een bericht blijft gelden als alleen de laadstroom niet deugt', () => {
  const r = stel({ van: '22:00', stroomA: 'veel' }, 22, 30, { venster: NACHT })
  const bewaard = r.flow.get('venster')
  assert.strictEqual(bewaard.van, '22:00', 'de geldige tijd is niet overgenomen')
  assert.strictEqual(bewaard.stroomA, 16, 'de vorige laadstroom had moeten blijven staan')
  assert.deepStrictEqual(r.opdracht, { topic: 'venster', payload: { currentA: 16 } })
  assert.ok(r.waarschuwingen.some(w => w.includes('onbruikbare laadstroom')))
})

test('een geldige laadstroom wordt wel bewaard en meteen gebruikt', () => {
  const r = stel({ stroomA: 10 }, 2, 0, { venster: NACHT })
  assert.strictEqual(r.flow.get('venster').stroomA, 10)
  assert.deepStrictEqual(r.opdracht, { topic: 'venster', payload: { currentA: 10 } })
  assert.deepStrictEqual(r.opslaan.payload.stroomA, 10)
})

test('een tijd die niet bestaat wordt gemeld in plaats van doorgerekend', () => {
  // '25:99' past op het patroon maar is geen tijdstip.
  const r = tik(2, 0, { venster: { van: '25:99', tot: '07:00', actief: true, stroomA: 16 } })
  assert.strictEqual(r.opdracht, null)
  assert.ok(r.waarschuwingen.some(w => w.includes('onbegrepen tijd')))
})

test('een keuze uit de schakelaar zet het blok aan en bewaart het', () => {
  const r = stel(0, 23, 30, {})
  assert.strictEqual(r.flow.get('venster').actief, true)
  assert.strictEqual(r.flow.get('venster').van, '23:00')
  assert.ok(r.opslaan, 'de keuze wordt niet weggeschreven')
  assert.deepStrictEqual(r.opdracht, { topic: 'venster', payload: { currentA: 16 } })
})

test('het venster uitzetten pauzeert', () => {
  const r = stel({ actief: false }, 2, 0, { venster: NACHT })
  assert.strictEqual(r.flow.get('venster').actief, false)
  assert.strictEqual(r.opdracht, null, 'een uitgezet venster stuurt niets meer')
})
