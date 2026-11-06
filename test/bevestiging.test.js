'use strict'

// Gedragstests voor de bevestigingsnode: wat melden we de energiemanager terug?
//
// Dit draait de code uit de GEBOUWDE flow, niet uit flow/fn_bevestiging.js, want daar
// staan nog sjabloonsleutels in. Zo testen we precies wat er op het toestel terechtkomt,
// inclusief de modus-id's en de stroomgrenzen die build.py invult.

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')

const flowJson = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'examples', 'peblar-vrm-dess.json'), 'utf8'))

const node = flowJson.find(n => n.type === 'function' && n.name === 'Bevestiging op terugkoppeling')
assert.ok(node, 'functienode "Bevestiging op terugkoppeling" staat niet in de gebouwde flow')
const bevestiging = new Function('msg', 'node', 'flow', 'context', node.func)

// De modus-id's uit de systeembeschrijving halen, niet overtypen: anders test dit
// bestand straks tegen zijn eigen aannames in plaats van tegen de echte configuratie.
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

function omgeving (flowWaarden) {
  const opslag = new Map(Object.entries(Object.assign({
    s2Openstaand: { cemId: 'dynamic_ess', id: LADEN_MAX, label: 'Laden maximaal' }
  }, flowWaarden)))
  return {
    opslag,
    node: { status: () => {} },
    flow: { get: (k) => opslag.get(k), set: (k, v) => opslag.set(k, v) },
    context: { get: () => undefined, set: () => {} }
  }
}

function draai (verslag, flowWaarden) {
  const o = omgeving(flowWaarden)
  const uit = bevestiging({ topic: 'dess', payload: verslag }, o.node, o.flow, o.context)
  return { verslag: uit[0], bevestiging: uit[1], flow: o.opslag }
}

test('vol vermogen op drie fasen bevestigt de vaste maximummodus', () => {
  const r = draai({ written: true, targetMa: 16000, force1Phase: false })
  assert.deepStrictEqual(r.bevestiging.payload, { id: LADEN_MAX, factor: 1 })
  assert.strictEqual(r.bevestiging.cemId, 'dynamic_ess')
})

test('afgeknepen door de hoofdzekering bevestigt de regelbare modus met de echte factor', () => {
  // 11 A van 6-16 A is precies de helft van het bereik.
  const r = draai({ written: true, targetMa: 11000, force1Phase: false })
  assert.deepStrictEqual(r.bevestiging.payload, { id: LADEN, factor: 0.5 })
})

test('op de laadondergrens is de factor 0, niet 1', () => {
  const r = draai({ written: true, targetMa: 6000, force1Phase: false })
  assert.deepStrictEqual(r.bevestiging.payload, { id: LADEN, factor: 0 })
})

test('eenfasig afgeknepen bevestigt de eenfasige regelbare modus', () => {
  const r = draai({ written: true, targetMa: 11000, force1Phase: true })
  assert.deepStrictEqual(r.bevestiging.payload, { id: LADEN_1F, factor: 0.5 })
})

test('zonder fase-informatie in het verslag geldt wat we er het laatst van wisten', () => {
  const r = draai({ written: true, targetMa: 11000 }, { gevraagd1Fase: true })
  assert.strictEqual(r.bevestiging.payload.id, LADEN_1F)
})

test('pauzeren bevestigt Standby', () => {
  const r = draai({ written: true, targetMa: 0, pause: true })
  assert.deepStrictEqual(r.bevestiging.payload, { id: STANDBY, factor: 1 })
  // Een pauze is geen laadmodus om te onthouden.
  assert.strictEqual(r.flow.get('s2LaadModus'), undefined)
})

test('de gemelde modus en factor worden onthouden voor een latere ModeRequest', () => {
  const r = draai({ written: true, targetMa: 11000, force1Phase: false })
  assert.strictEqual(r.flow.get('s2LaadModus'), LADEN)
  assert.strictEqual(r.flow.get('s2LaadFactor'), 0.5)
})

test('ook bij handbediening onthouden we wat de paal werkelijk draait', () => {
  // Twee andere nodes melden de actieve modus ongevraagd aan de CEM. Die moeten ook
  // kloppen als de laatste schrijfactie niet van de energiemanager kwam.
  const o = omgeving()
  const uit = bevestiging(
    { topic: 'handmatig', payload: { written: true, targetMa: 11000, force1Phase: false } },
    o.node, o.flow, o.context)
  assert.strictEqual(uit[1], null, 'geen bevestiging naar de CEM bij handbediening')
  assert.strictEqual(o.opslag.get('s2LaadModus'), LADEN)
  assert.strictEqual(o.opslag.get('s2LaadFactor'), 0.5)
})

test('een pauze overschrijft de onthouden laadmodus niet', () => {
  const r = draai({ written: true, targetMa: 0, pause: true },
    { s2LaadModus: LADEN, s2LaadFactor: 0.5 })
  assert.strictEqual(r.flow.get('s2LaadModus'), LADEN)
  assert.strictEqual(r.flow.get('s2LaadFactor'), 0.5)
})

test('in dry-run onthouden we niets, want de paal staat nog op het oude', () => {
  const r = draai({ written: false, dryRun: true, targetMa: 11000 })
  assert.strictEqual(r.flow.get('s2LaadModus'), undefined)
})

test('in dry-run bevestigen we niets, want er is niets gebeurd', () => {
  const r = draai({ written: false, dryRun: true, targetMa: 16000 })
  assert.strictEqual(r.bevestiging, null)
})

test('een overgeslagen schrijfactie onder de drempel telt wel als actieve modus', () => {
  const r = draai({ written: false, reasonCode: 'belowThreshold', targetMa: 11000, force1Phase: false })
  assert.deepStrictEqual(r.bevestiging.payload, { id: LADEN, factor: 0.5 })
})

test('het verslag naar debug laat zien wat er gemeld is', () => {
  const r = draai({ written: true, targetMa: 11000, force1Phase: false })
  assert.strictEqual(r.verslag.payload.gemeldeModus, LADEN)
  assert.strictEqual(r.verslag.payload.gemeldeFactor, 0.5)
})

test('zonder openstaande instructie bevestigen we niets', () => {
  const r = draai({ written: true, targetMa: 16000 }, { s2Openstaand: null })
  assert.strictEqual(r.bevestiging, null)
})
