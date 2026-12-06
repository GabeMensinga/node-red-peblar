'use strict'

// Gedragstests voor de node die de Peblar-status naar de virtuele lader vertaalt.
//
// Het gaat hier vooral om de TERUGMELDING aan de energiemanager. Sinds de
// hoofdzekering door de lastverdeling van de paal zelf wordt bewaakt (op de P1-meter),
// is de laadstroom die wij schrijven niet meer de stroom waarop geladen wordt. Meldden
// we hier wat wij vroegen, dan blijft Dynamic ESS plannen met vermogen dat hij nooit
// krijgt - en dat is precies het soort fout dat je pas aan je energierekening merkt.
//
// Draait de code uit de GEBOUWDE flow, niet uit flow/fn_peblar_naar_virtueel.js: daar
// staan nog sjabloonsleutels in. Zo testen we wat er op het toestel terechtkomt.

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')

const flowJson = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'examples', 'peblar-vrm-dess.json'), 'utf8'))

const virtueel = require('../lib/dess').laad('peblar_naar_virtueel')

// De modus-id's uit de systeembeschrijving halen, niet overtypen.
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

function draai (status, flowWaarden) {
  const opslag = new Map(Object.entries(Object.assign({ cemId: 'dynamic_ess' }, flowWaarden)))
  const waarschuwingen = []
  const o = {
    opslag,
    waarschuwingen,
    node: { status: () => {}, warn: (t) => waarschuwingen.push(String(t)) },
    flow: { get: (k) => opslag.get(k), set: (k, v) => opslag.set(k, v) },
    context: { get: () => undefined, set: () => {} }
  }
  const uit = virtueel({ payload: status }, o.node, o.flow, o.context)
  return { velden: uit[0].payload, melding: uit[1], o }
}

// Een paal die driefasig op 16 A laadt en door niemand wordt teruggenomen.
function vol (extra) {
  return Object.assign({
    charging: true,
    connected: true,
    powerW: 11040,
    powerPhasesW: [3680, 3680, 3680],
    currentPhasesMa: [16000, 16000, 16000],
    energyTotalWh: 1000,
    currentLimitMa: 16000,
    currentLimitActualMa: 16000,
    currentLimitSource: 'Local REST API',
    limitedByUs: true
  }, extra)
}

test('zonder eigen begrenzing melden we de modus die we schreven', () => {
  const { melding } = draai(vol(), { s2LaadModus: LADEN_MAX })
  assert.strictEqual(melding.topic, 'ModeConfirmation')
  assert.deepStrictEqual(melding.payload, { id: LADEN_MAX, factor: 1 })
})

test('knijpt de lastverdeling van de paal af, dan melden we de WERKELIJKE stand', () => {
  // Dit is de kern: wij schreven 16 A, de paal laat er 8 toe voor de hoofdzekering.
  // De vaste modus op de bovengrens draaien we dan niet meer - dat is een bereik met
  // breedte nul - dus melden we de regelbare modus met de bijbehorende factor.
  const { melding } = draai(vol({
    currentLimitActualMa: 8000,
    currentLimitSource: 'Dynamic load balancing',
    limitedByUs: false
  }), { s2LaadModus: LADEN_MAX })

  assert.strictEqual(melding.payload.id, LADEN, 'vaste bovengrens gemeld terwijl er minder geladen wordt')
  // 8 A op een bereik van 6-16 A: (8-6)/(16-6) = 0,2.
  assert.strictEqual(melding.payload.factor, 0.2)
})

test('pauzeert de lastverdeling de paal, dan melden we standby', () => {
  // Een paal die voor zijn lastverdeling pauzeert, laadt niet meer: charging gaat uit.
  // Dat onderscheidt deze echte pauze van de firmware die 0 meldt terwijl er stroom
  // loopt (de test hieronder) - alleen de eerste hoort standby te worden.
  const { melding } = draai(vol({
    charging: false,
    powerW: 0,
    powerPhasesW: [0, 0, 0],
    currentPhasesMa: [0, 0, 0],
    currentLimitActualMa: 0,
    currentLimitSource: 'Dynamic load balancing',
    limitedByUs: false
  }), { s2LaadModus: LADEN_MAX })
  assert.deepStrictEqual(melding.payload, { id: STANDBY, factor: 1 })
})

test('de paal die zelf terugneemt wordt gemeld, maar maar een keer per omslag', () => {
  const geknepen = vol({
    currentLimitActualMa: 8000,
    currentLimitSource: 'Dynamic load balancing',
    limitedByUs: false
  })
  const opslag = new Map(Object.entries({ cemId: 'dynamic_ess', s2LaadModus: LADEN_MAX }))
  const waarschuwingen = []
  const o = {
    node: { status: () => {}, warn: (t) => waarschuwingen.push(String(t)) },
    flow: { get: (k) => opslag.get(k), set: (k, v) => opslag.set(k, v) },
    context: { get: () => undefined, set: () => {} }
  }
  for (let i = 0; i < 3; i++) virtueel({ payload: geknepen }, o.node, o.flow, o.context)
  assert.strictEqual(waarschuwingen.length, 1)
  assert.match(waarschuwingen[0], /Dynamic load balancing/)

  virtueel({ payload: vol() }, o.node, o.flow, o.context)
  assert.strictEqual(waarschuwingen.length, 2)
  assert.match(waarschuwingen[1], /begrenst niet meer zelf/)
})

test('een paal die 0 meldt terwijl hij vol laadt, zet ons niet in standby', () => {
  // Dit is op 2026-11-08 echt misgegaan: deze Peblar rapporteert
  // ChargeCurrentLimitActual = 0 terwijl hij op 16 A laadt. Blind overnemen meldde
  // standby aan Dynamic ESS midden in een laadsessie, en dan weet de energiemanager
  // niet eens meer dat wij 11 kW verbruiken.
  const { melding, o } = draai(vol({
    currentLimitActualMa: 0,
    currentLimitSource: 'Local REST API',
    limitedByUs: true
  }), { s2LaadModus: LADEN_MAX })
  assert.deepStrictEqual(melding.payload, { id: LADEN_MAX, factor: 1 })
  assert.deepStrictEqual(o.waarschuwingen, [])
})

test('0 zonder bronnaam is geen begrenzing, ook niet als limitedByUs false is', () => {
  const { melding } = draai(vol({
    currentLimitActualMa: 0,
    currentLimitSource: null,
    limitedByUs: false
  }), { s2LaadModus: LADEN_MAX })
  assert.deepStrictEqual(melding.payload, { id: LADEN_MAX, factor: 1 })
})

test('oudere firmware zonder ChargeCurrentLimitActual valt terug op onze eigen limiet', () => {
  const { melding, o } = draai(vol({
    currentLimitActualMa: null,
    currentLimitSource: null,
    limitedByUs: false
  }), { s2LaadModus: LADEN_MAX })
  assert.deepStrictEqual(melding.payload, { id: LADEN_MAX, factor: 1 })
  assert.deepStrictEqual(o.waarschuwingen, [], 'een ontbrekend veld is geen begrenzing')
})

test('een actuele grens boven onze eigen limiet maakt de melding niet hoger', () => {
  // ChargeCurrentLimitActual hoort de laagste van alle begrenzers te zijn, de onze
  // inbegrepen. Leest een firmware het veld anders, dan mag dat ons niet vol vermogen
  // laten melden terwijl wij juist hadden teruggenomen.
  const { melding } = draai(vol({
    currentLimitMa: 8000,
    currentLimitActualMa: 16000,
    currentLimitSource: 'Installation limit',
    limitedByUs: false
  }), { s2LaadModus: LADEN_MAX })
  assert.strictEqual(melding.payload.id, LADEN)
  assert.strictEqual(melding.payload.factor, 0.2)
})

test('dezelfde stand wordt niet elke tien seconden opnieuw gemeld', () => {
  const opslag = new Map(Object.entries({ cemId: 'dynamic_ess', s2LaadModus: LADEN_MAX }))
  const o = {
    node: { status: () => {}, warn: () => {} },
    flow: { get: (k) => opslag.get(k), set: (k, v) => opslag.set(k, v) },
    context: { get: () => undefined, set: () => {} }
  }
  assert.ok(virtueel({ payload: vol() }, o.node, o.flow, o.context)[1], 'eerste melding ontbreekt')
  assert.strictEqual(virtueel({ payload: vol() }, o.node, o.flow, o.context)[1], null)
})

test('zonder cemId melden we niets - er is nog geen energiemanager verbonden', () => {
  const opslag = new Map(Object.entries({ s2LaadModus: LADEN_MAX }))
  const o = {
    node: { status: () => {}, warn: () => {} },
    flow: { get: (k) => opslag.get(k), set: (k, v) => opslag.set(k, v) },
    context: { get: () => undefined, set: () => {} }
  }
  assert.strictEqual(virtueel({ payload: vol() }, o.node, o.flow, o.context)[1], null)
})

test('de velden voor VRM blijven de gemeten werkelijkheid tonen', () => {
  const { velden } = draai(vol({
    powerW: 5520,
    powerPhasesW: [1840, 1840, 1840],
    currentPhasesMa: [8000, 8000, 8000],
    currentLimitActualMa: 8000,
    currentLimitSource: 'Dynamic load balancing',
    limitedByUs: false
  }), { s2LaadModus: LADEN_MAX })
  assert.strictEqual(velden['/Ac/Power'], 5520)
  assert.strictEqual(velden['/Current'], 8)
  // De schuif in VRM blijft staan op wat er gevraagd is; dat de paal tijdelijk minder
  // toelaat lees je af aan /Ac/Power en /Current, niet aan een schuif die heen en weer
  // springt zodra het huis iets aanzet.
  assert.strictEqual(velden['/SetCurrent'], 16)
  assert.strictEqual(velden['/StartStop'], 1)
})

test('zonder meterstand gaat er geen 0 naar de energieteller', () => {
  const metStand = draai({ connected: true, charging: false, currentLimitMa: 0, energyTotalWh: 97900 })
  assert.strictEqual(metStand.velden['/Ac/Energy/Forward'], 97.9)
  const zonder = draai({ connected: true, charging: false, currentLimitMa: 0, energyTotalWh: null })
  assert.ok(!('/Ac/Energy/Forward' in zonder.velden), 'een ontbrekende meterstand werd als 0 gemeld')
})
