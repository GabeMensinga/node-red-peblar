'use strict'

// Gedragstests voor nodes/peblar-write.js - de enige code in dit pakket die echt naar
// de laadpaal schrijft.
//
// guards.test.js test de losse bouwstenen (afkappen, drempel, pauzelimiet, fail-safe).
// Hier draaien we de node zelf, met een nagebootste Node-RED en een nep-paal, want het
// gaat juist om hoe die bouwstenen SAMEN uitpakken. De regel die er het meest toe doet:
// een fasewissel moet altijd door, ook als de stroom gelijk blijft - anders staat de paal
// op drie fasen terwijl de energiemanager eenfasig vermogen heeft ingepland.

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')

const NODES_DIR = path.join(__dirname, '..', 'nodes')
const CATALOGUS = JSON.parse(
  fs.readFileSync(path.join(NODES_DIR, 'locales', 'en-US', 'peblar-write.json'), 'utf8'))

const maakNode = require(path.join(NODES_DIR, 'peblar-write.js'))

/** Nep-paal: onthoudt wat er geschreven is en wat de node terugleest. */
function nepPaal (ev) {
  const paal = {
    maxCurrentMa: 16000,
    gelezen: 0,
    patches: [],
    ongeldig: 0,
    ev: Object.assign({ ChargeCurrentLimit: 16000, Force1Phase: false }, ev),
    readEvInterface () {
      paal.gelezen += 1
      return Promise.resolve(paal.ev)
    },
    invalidateEvInterface () { paal.ongeldig += 1 },
    client: {
      patchEvInterface (velden) {
        paal.patches.push(velden)
        return Promise.resolve({})
      },
      setForce1Phase (aan) {
        paal.patches.push({ force1Phase: aan })
        return Promise.resolve({})
      }
    }
  }
  return paal
}

/**
 * Bouwt de node met een nep-RED. Geeft terug waarmee je hem kunt aansturen, plus
 * alles wat hij naar buiten heeft gedaan.
 */
function bouw (config, paal) {
  const verzonden = []
  const fouten = []
  const waarschuwingen = []
  const statussen = []
  let invoer = null
  let sluiten = null

  const node = {
    on (gebeurtenis, fn) {
      if (gebeurtenis === 'input') invoer = fn
      if (gebeurtenis === 'close') sluiten = fn
    },
    send: (m) => verzonden.push(m),
    receive: (m) => invoer(m, (u) => verzonden.push(u), () => {}),
    status: (s) => statussen.push(s),
    warn: (t) => waarschuwingen.push(String(t)),
    error: (e) => fouten.push(e)
  }

  let Constructor = null
  maakNode({
    nodes: {
      createNode () {},
      getNode () { return paal },
      registerType (type, fn) { Constructor = fn }
    },
    _ (sleutel) {
      // Dezelfde controle als in nodes.test.js: een sleutel die niet bestaat zou op het
      // toestel een lege statusregel geven, en dat zie je pas als je ernaar zoekt.
      const tekst = sleutel.split('.')
        .reduce((w, d) => (w === undefined ? undefined : w[d]), CATALOGUS)
      assert.ok(tekst !== undefined, 'onbekende vertaalsleutel: ' + sleutel)
      return tekst
    }
  })
  assert.ok(Constructor, 'peblar-write heeft zich niet aangemeld')
  Constructor.call(node, Object.assign({ charger: 'paal1' }, config))

  return {
    verzonden,
    fouten,
    waarschuwingen,
    statussen,
    sluit: () => (sluiten ? sluiten() : undefined),
    /** Stuurt een bericht naar binnen en wacht tot de node klaar is. */
    stuur (payload, topic) {
      return new Promise((klaar, mislukt) => {
        invoer({ payload, topic }, (m) => verzonden.push(m), (err) => (err ? mislukt(err) : klaar()))
      })
    }
  }
}

// --- De regel waar het om draait --------------------------------------------------

test('een fasewissel gaat door, ook als de laadstroom gelijk blijft', async () => {
  const paal = nepPaal({ ChargeCurrentLimit: 10000, Force1Phase: false })
  const n = bouw({ dryRun: false, writeThresholdMa: 500 }, paal)

  await n.stuur({ currentMa: 10000, force1Phase: true })

  assert.strictEqual(paal.patches.length, 1, 'de fasewissel is niet geschreven')
  assert.deepStrictEqual(paal.patches[0], { chargeCurrentLimitMa: 10000, force1Phase: true })
})

test('stroom en fasen gaan in EEN patch, niet in twee', async () => {
  // Twee patches achter elkaar betekent dat de paal er even tussenin staat met de
  // nieuwe stroom op de oude fasen: van eenfasig 16 A naar driefasig 6 A gaat dan
  // over driefasig 16 A, oftewel 11 kW.
  const paal = nepPaal({ ChargeCurrentLimit: 16000, Force1Phase: true })
  const n = bouw({ dryRun: false }, paal)

  await n.stuur({ currentMa: 6000, force1Phase: false })

  assert.strictEqual(paal.patches.length, 1)
  assert.deepStrictEqual(paal.patches[0], { chargeCurrentLimitMa: 6000, force1Phase: false })
})

test('zonder fasewissel blijft een klein verschil onder de drempel ongeschreven', async () => {
  const paal = nepPaal({ ChargeCurrentLimit: 10000, Force1Phase: false })
  const n = bouw({ dryRun: false, writeThresholdMa: 500 }, paal)

  await n.stuur({ currentMa: 10200, force1Phase: false })

  assert.deepStrictEqual(paal.patches, [])
  assert.strictEqual(n.verzonden[0].payload.reasonCode, 'belowThreshold')
})

// --- De sloten --------------------------------------------------------------------

test('in dry-run gaat er niets naar de paal', async () => {
  const paal = nepPaal({ ChargeCurrentLimit: 6000 })
  const n = bouw({ dryRun: true }, paal)

  await n.stuur({ currentMa: 16000 })

  assert.deepStrictEqual(paal.patches, [])
  assert.strictEqual(n.verzonden[0].payload.dryRun, true)
  assert.strictEqual(n.verzonden[0].payload.targetMa, 16000)
})

test('boven de installatiegrens wordt afgekapt voordat er geschreven wordt', async () => {
  const paal = nepPaal({ ChargeCurrentLimit: 6000 })
  const n = bouw({ dryRun: false, maxCurrentMa: 10000 }, paal)

  await n.stuur({ currentMa: 32000 })

  assert.deepStrictEqual(paal.patches, [{ chargeCurrentLimitMa: 10000 }])
  assert.strictEqual(n.verzonden[0].payload.adjustReasonCode, 'clampedToMax')
})

test('de pauze na de limiet wordt geweigerd in plaats van geschreven', async () => {
  const paal = nepPaal({ ChargeCurrentLimit: 16000 })
  const n = bouw({ dryRun: false, maxPauses: 1 }, paal)

  await n.stuur({ pause: true })
  await n.stuur({ pause: true })

  // De tweede pauze wordt niet geschreven; wel zakt de paal naar de minimumstroom.
  assert.deepStrictEqual(paal.patches[1], { chargeCurrentLimitMa: 6000 })
  assert.strictEqual(paal.patches.length, 2)
  const laatste = n.verzonden[n.verzonden.length - 1].payload
  assert.strictEqual(laatste.reasonCode, 'pauseLimit')
  assert.ok(laatste.retryAfterS > 0)
})

// --- Klokken ----------------------------------------------------------------------

test('na het sluiten van de node staat er geen klok meer open', async () => {
  // Regressietest. De herpoging van de fail-safe werd eerder niet bijgehouden: na een
  // redeploy schreef een al opgeruimde node alsnog naar de paal.
  const echteSet = global.setTimeout
  const echteClear = global.clearTimeout
  const klokken = []
  const gewist = []
  global.setTimeout = (fn, ms) => {
    const handle = { fn, ms, unref () { return handle } }
    klokken.push(handle)
    return handle
  }
  global.clearTimeout = (handle) => gewist.push(handle)

  try {
    const paal = nepPaal({ ChargeCurrentLimit: 16000 })
    const n = bouw({ dryRun: false, maxPauses: 1, failSafeS: 60, failSafeMa: 0 }, paal)

    // Eerst de pauzelimiet volmaken, daarna de fail-safeklok laten aflopen: die wil
    // pauzeren, mag niet, en zet dan een herpoging klaar.
    await n.stuur({ pause: true })
    await n.stuur({ currentMa: 16000 })
    const failSafeKlok = klokken[klokken.length - 1]
    assert.ok(failSafeKlok, 'de fail-safe heeft geen klok gezet')

    failSafeKlok.fn()
    await new Promise(r => echteSet(r, 0))

    const herpoging = klokken[klokken.length - 1]
    assert.notStrictEqual(herpoging, failSafeKlok, 'er is geen herpoging klaargezet')

    n.sluit()
    assert.ok(gewist.includes(herpoging), 'de herpoging is niet gewist bij het sluiten')
  } finally {
    global.setTimeout = echteSet
    global.clearTimeout = echteClear
  }
})

test('een vers setpoint wist een klaarstaande fail-safe-herpoging', async () => {
  // Regressietest. De herpoging bleef staan na een nieuw setpoint en schreef dan later
  // alsnog de fail-safe-waarde over dat setpoint heen.
  const echteSet = global.setTimeout
  const echteClear = global.clearTimeout
  const klokken = []
  const gewist = []
  global.setTimeout = (fn, ms) => {
    const handle = { fn, ms, unref () { return handle } }
    klokken.push(handle)
    return handle
  }
  global.clearTimeout = (handle) => gewist.push(handle)

  try {
    const paal = nepPaal({ ChargeCurrentLimit: 16000 })
    const n = bouw({ dryRun: false, maxPauses: 1, failSafeS: 60, failSafeMa: 0 }, paal)

    await n.stuur({ pause: true })
    await n.stuur({ currentMa: 16000 })
    klokken[klokken.length - 1].fn()
    await new Promise(r => echteSet(r, 0))
    const herpoging = klokken[klokken.length - 1]

    await n.stuur({ currentMa: 10000 })
    assert.ok(gewist.includes(herpoging), 'de herpoging bleef staan na een nieuw setpoint')
  } finally {
    global.setTimeout = echteSet
    global.clearTimeout = echteClear
  }
})

test('max op de write-node verlaagt de installatielimiet, maar verhoogt hem nooit (issue #12)', async () => {
  const paal = nepPaal({ ChargeCurrentLimit: 6000 })
  const n = bouw({ dryRun: false, maxCurrentMa: 20000 }, paal)
  await n.stuur({ currentMa: 20000 })
  assert.deepStrictEqual(paal.patches, [{ chargeCurrentLimitMa: 16000 }])

  const paal2 = nepPaal({ ChargeCurrentLimit: 6000 })
  const n2 = bouw({ dryRun: false, maxCurrentMa: 10000 }, paal2)
  await n2.stuur({ currentMa: 16000 })
  assert.deepStrictEqual(paal2.patches, [{ chargeCurrentLimitMa: 10000 }])
})

test('schrijfacties lopen na elkaar, niet door elkaar (issue #13)', async () => {
  // B komt binnen terwijl A (6 -> 16 A) nog loopt. Zonder wachtrij vergelijkt B met de
  // oude 6 A, slaat zichzelf over, en eindigt de paal op 16 A.
  const paal = nepPaal({ ChargeCurrentLimit: 6000 })
  paal.client.patchEvInterface = (velden) => new Promise(klaar => setTimeout(() => {
    paal.patches.push(velden)
    paal.ev = Object.assign({}, paal.ev, { ChargeCurrentLimit: velden.chargeCurrentLimitMa })
    klaar({})
  }, 10))
  const n = bouw({ dryRun: false, writeThresholdMa: 500 }, paal)

  await Promise.all([n.stuur({ currentMa: 16000 }), n.stuur({ currentMa: 6000 })])
  assert.strictEqual(paal.ev.ChargeCurrentLimit, 6000)
})

test('een fail-safe-hartslag schrijft niets naar de paal', async () => {
  const paal = nepPaal()
  const n = bouw({ dryRun: false, failSafeS: 60 }, paal)
  await n.stuur({ failSafe: 'arm' }, 'hartslag')
  await n.stuur({ failSafe: 'disarm' }, 'hartslag')
  assert.strictEqual(paal.patches.length, 0)
  assert.strictEqual(paal.gelezen, 0)
  n.sluit()
})

test('een geweigerde pauze zakt naar de minimumstroom en probeert later opnieuw (issue #13b)', async () => {
  const echteSet = global.setTimeout
  const klokken = []
  global.setTimeout = (fn, ms) => {
    const handle = { fn, ms, unref () { return handle } }
    klokken.push(handle)
    return handle
  }
  try {
    const paal = nepPaal({ ChargeCurrentLimit: 16000 })
    paal.client.patchEvInterface = (velden) => {
      paal.patches.push(velden)
      paal.ev = Object.assign({}, paal.ev, { ChargeCurrentLimit: velden.chargeCurrentLimitMa })
      return Promise.resolve({})
    }
    const n = bouw({ dryRun: false, maxPauses: 1 }, paal)

    await n.stuur({ pause: true }, 'dess')
    await n.stuur({ currentMa: 16000 }, 'dess')
    await n.stuur({ pause: true }, 'dess') // tweede pauze: boven de limiet

    assert.deepStrictEqual(paal.patches[paal.patches.length - 1], { chargeCurrentLimitMa: 6000 },
      'bleef op de oude stroom laden')
    const herpoging = klokken.find(k => k.ms > 1000)
    assert.ok(herpoging, 'geen herpoging gepland')
  } finally {
    global.setTimeout = echteSet
  }
})
