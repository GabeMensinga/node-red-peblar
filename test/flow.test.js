'use strict'

// Controleert de gegenereerde voorbeeldflow. Node-RED laadt een kapotte flow zonder
// klagen - een draad naar een node die niet bestaat verdwijnt stilletjes - dus de
// fouten die we hier opvangen kwamen we eerder pas op het toestel tegen.

const test = require('node:test')
const assert = require('node:assert')
const path = require('node:path')
const fs = require('node:fs')

const flow = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'examples', 'peblar-vrm-dess.json'), 'utf8'))
const perId = new Map(flow.map(n => [n.id, n]))
const groepen = flow.filter(n => n.type === 'group')
const opTab = flow.filter(n => n.z && n.type !== 'group')

test('elke draad wijst naar een bestaande node', () => {
  for (const node of flow) {
    for (const uitgang of node.wires || []) {
      for (const doel of uitgang) {
        assert.ok(perId.has(doel), `${node.id} (${node.name || node.type}) draadt naar onbekende node ${doel}`)
      }
    }
  }
})

test('elke link verwijst naar een bestaande link aan de andere kant', () => {
  for (const node of flow.filter(n => n.type === 'link in' || n.type === 'link out')) {
    const tegenType = node.type === 'link in' ? 'link out' : 'link in'
    for (const ander of node.links || []) {
      const doel = perId.get(ander)
      assert.ok(doel, `${node.name} verwijst naar onbekende link ${ander}`)
      assert.strictEqual(doel.type, tegenType, `${node.name} verwijst naar een ${doel.type}`)
      assert.ok((doel.links || []).includes(node.id), `${doel.name} verwijst niet terug naar ${node.name}`)
    }
  }
})

test('groepen en hun nodes kennen elkaar allebei', () => {
  for (const groep of groepen) {
    for (const id of groep.nodes) {
      const node = perId.get(id)
      assert.ok(node, `groep ${groep.name} noemt onbekende node ${id}`)
      assert.strictEqual(node.g, groep.id, `${node.name || id} staat in groep ${node.g} maar wordt genoemd door ${groep.id}`)
    }
  }
  for (const node of opTab) {
    if (!node.g) continue
    const groep = perId.get(node.g)
    assert.ok(groep, `${node.id} hoort bij onbekende groep ${node.g}`)
    assert.ok(groep.nodes.includes(node.id), `groep ${groep.name} noemt ${node.id} niet`)
  }
})

test('groepen overlappen niet en omsluiten hun nodes', () => {
  const banen = groepen.map(g => ({ naam: g.name, van: g.y, tot: g.y + g.h })).sort((a, b) => a.van - b.van)
  for (let i = 1; i < banen.length; i++) {
    assert.ok(banen[i].van >= banen[i - 1].tot,
      `"${banen[i].naam}" begint op ${banen[i].van}, binnen "${banen[i - 1].naam}" (tot ${banen[i - 1].tot})`)
  }
  for (const groep of groepen) {
    for (const id of groep.nodes) {
      const n = perId.get(id)
      assert.ok(n.y >= groep.y && n.y <= groep.y + groep.h,
        `${n.name || id} staat op y=${n.y}, buiten groep "${groep.name}" (${groep.y}-${groep.y + groep.h})`)
    }
  }
})

test('in de flow schrijft alleen peblar-dess naar de paal', () => {
  // De begrenzer zit in peblar-dess (lib/dess); een losse schrijf-node of function-node
  // in de flow zou daar omheen kunnen.
  assert.deepStrictEqual(flow.filter(n => n.type === 'peblar-write' || n.type === 'function').map(n => n.id), [])
  assert.strictEqual(flow.filter(n => n.type === 'peblar-dess').length, 1)
})

test('alle stuurders en terugkoppelingen komen bij peblar-dess uit', () => {
  const voedt = (id, uitgang) => perId.get(id).wires[uitgang].includes('peblar_dess')
  // Handbediening uit VRM leest peblar-dess zelf van de lader (geen uitgang meer sinds 1.7.32).
  assert.ok(voedt('virtual_evcs', 1), 'S2-verkeer (cemId) komt niet aan')
  assert.ok(voedt('s2_ombc', 0), 'S2-instructies komen niet aan')
  assert.ok(voedt('chg_venster', 0), 'het tijdsblok komt niet aan')
  const dess = perId.get('peblar_dess')
  assert.deepStrictEqual(dess.wires[0], ['virtual_evcs'])
  assert.deepStrictEqual(dess.wires[1], ['s2_ombc'])
})

test('geen node die aan een vast device-instance hangt (issue #14)', () => {
  // De modus komt van de virtuele lader zelf; een victron-input-node zou instance 100
  // aannemen en niets zien als de lader een ander nummer kreeg.
  assert.deepStrictEqual(flow.filter(n => /^victron-input/.test(n.type)).map(n => n.id), [])
})

test('de Victron-nodes houden hun vaste id', () => {
  // victron-virtual staat op D-Bus als virtual_<node-id>; een andere id is een andere lader.
  assert.strictEqual(perId.get('virtual_evcs').type, 'victron-virtual')
  assert.strictEqual(perId.get('sw_venster').type, 'victron-virtual-switch')
})

test('elke aangeboden modus kan peblar-dess ook echt uitvoeren', () => {
  // Deze richting is de gevaarlijke: bieden we een modus aan die de code niet kent,
  // dan stuurt de energiemanager een instructie waar niets mee gebeurt.
  const { bron, NAMEN } = require('../lib/dess')
  const ids = JSON.parse(perId.get('cfg_ombc').systemDescription).operationModes.map(m => m.id)
  const code = NAMEN.map(n => bron(n)).join('\n')
  for (const id of ids) {
    assert.ok(code.includes(id), `modus ${id} wordt aangeboden maar komt in lib/dess niet voor`)
  }
})

// Onze systeembeschrijving langs de keuzelogica van Dynamic ESS, overgenomen uit
// evcs_delegate._approach_setpoint. Die klemt een setpoint niet op het bereik dat wij
// melden, dus de uitkomst hangt af van hoe wij onze modi beschrijven - precies het
// soort fout dat je op het toestel pas merkt als er niets gebeurt.
function kiesModus (modi, setpoint) {
  let keuze = null
  let kleinsteVerschil = 99999
  for (const modus of modi) {
    const min = modus.power_ranges.reduce((t, r) => t + r.start_of_range, 0)
    const max = modus.power_ranges.reduce((t, r) => t + r.end_of_range, 0)
    if (min === max) {
      const verschil = Math.abs(max - setpoint)
      if (verschil < kleinsteVerschil) { kleinsteVerschil = verschil; keuze = modus }
    } else if (min <= setpoint && max >= setpoint) {
      kleinsteVerschil = 0
      keuze = modus
    }
  }
  return keuze && keuze.diagnostic_label
}

test('Dynamic ESS kan voor elk setpoint een passende modus kiezen', () => {
  const modi = JSON.parse(perId.get('cfg_ombc').systemDescription).operationModes

  const eenfasig = modi.some(m => m.id.endsWith('006'))

  assert.strictEqual(kiesModus(modi, 0), 'Standby/off', 'nul moet stilstand opleveren')
  if (eenfasig) {
    assert.strictEqual(kiesModus(modi, 2000), 'Laden op 1 fase', 'te weinig voor drie fasen, genoeg voor een')
    assert.strictEqual(kiesModus(modi, 3900), 'Laden op 1 fase, maximaal', 'het gat tussen 3680 en 4140 W moet gedicht zijn')
  }
  assert.strictEqual(kiesModus(modi, 8000), 'Laden', 'binnen ons driefasige bereik hoort de regelbare modus te winnen')
  assert.strictEqual(kiesModus(modi, 11040), 'Laden', 'op de bovengrens past de regelbare modus nog precies')
  // 3 x 32 A x 230 V: wat "laad nu" in Dynamic ESS als setpoint gebruikt. Zonder de
  // vaste modus viel onze laadmodus hier af en bleef Standby over.
  assert.strictEqual(kiesModus(modi, 22080), 'Laden maximaal', '"laad nu" moet laden, niet stilstaan')
  assert.strictEqual(kiesModus(modi, 12000), 'Laden maximaal', 'net boven ons bereik hoort op vol vermogen uit te komen')
})

// Dezelfde keuze zoals Dynamic ESS 1.0.9 hem maakt (venus-dynamicess, evcs_delegate.py
// _approach_setpoint): een bereik doet altijd mee, met het setpoint erin geklemd; modi staan
// op vermogen gesorteerd (hoogste eerst) en bij gelijk verschil wint de eerste. Onze vaste
// modi zijn daar overbodig, maar ze moeten blijven werken: oudere Venus OS-versies kiezen
// nog zoals kiesModus hierboven.
function kiesModus109 (modi, setpoint) {
  const som = (m, k) => m.power_ranges.reduce((t, r) => t + r[k], 0)
  const gesorteerd = modi.slice().sort((a, b) => som(b, 'end_of_range') - som(a, 'end_of_range'))
  let keuze = null
  let kleinsteVerschil = 99999
  for (const modus of gesorteerd) {
    const min = som(modus, 'start_of_range')
    const max = som(modus, 'end_of_range')
    const verschil = min === max
      ? Math.abs(max - setpoint)
      : Math.abs(Math.min(Math.max(setpoint, min), max) - setpoint)
    if (verschil < kleinsteVerschil) { kleinsteVerschil = verschil; keuze = modus }
    if (verschil === 0) break
  }
  return keuze && keuze.diagnostic_label
}

test('ook met de keuzelogica van Dynamic ESS 1.0.9 laadt hij waar dat kan', () => {
  const modi = JSON.parse(perId.get('cfg_ombc').systemDescription).operationModes
  assert.strictEqual(kiesModus109(modi, 0), 'Standby/off')
  assert.strictEqual(kiesModus109(modi, 8000), 'Laden')
  assert.match(kiesModus109(modi, 22080), /^Laden/, '"laad nu" moet laden')
  const vanaf = ondergrensW(modi)
  for (let w = vanaf; w <= 23000; w += 20) {
    assert.notStrictEqual(kiesModus109(modi, w), 'Standby/off', w + ' W kiest stilstand terwijl laden kan')
  }
})

// De laagste grens waarop we iets kunnen: 1380 W eenfasig, of 4140 W als deze paar
// geen fasen kan wisselen en met PEBLAR_EENFASIG=0 is gebouwd.
function ondergrensW (modi) {
  const laagste = modi
    .map(m => m.power_ranges.reduce((t, r) => t + r.start_of_range, 0))
    .filter(w => w > 0)
  return Math.min.apply(null, laagste)
}

test('geen enkel setpoint boven de ondergrens valt stil', () => {
  const modi = JSON.parse(perId.get('cfg_ombc').systemDescription).operationModes
  const vanaf = ondergrensW(modi)
  const stil = []
  for (let w = vanaf; w <= 23000; w += 20) {
    if (kiesModus(modi, w) === 'Standby/off') stil.push(w)
  }
  assert.deepStrictEqual(stil, [], 'bij deze vermogens kiest Dynamic ESS stilstand terwijl laden kan')
})

test('onder de ondergrens kiest hij juist wel stilstand', () => {
  // Daar is stilstand het goede antwoord: een auto laadt niet onder 6 A, dus
  // langzamer bestaat niet. Tot op de helft van de ondergrens ligt Standby ook
  // echt het dichtst bij wat gevraagd wordt.
  const modi = JSON.parse(perId.get('cfg_ombc').systemDescription).operationModes
  const vanaf = ondergrensW(modi)
  for (const w of [0, 100, Math.floor(vanaf / 2) - 1]) {
    assert.strictEqual(kiesModus(modi, w), 'Standby/off', w + ' W is te weinig om te laden')
  }
})

test('elke modus is vanaf elke andere bereikbaar', () => {
  const beschrijving = JSON.parse(perId.get('cfg_ombc').systemDescription)
  const ids = beschrijving.operationModes.map(m => m.id)
  const paren = new Set(beschrijving.transitions.map(t => t.from + '->' + t.to))
  for (const van of ids) {
    for (const naar of ids) {
      if (van === naar) continue
      assert.ok(paren.has(van + '->' + naar),
        `geen overgang van ${van} naar ${naar}; Dynamic ESS zoekt alleen in wat vanaf de actieve modus bereikbaar is`)
    }
  }
})

test('de virtuele lader stuurt S2 via uitgang 2 naar de s2-rm-node (node-red-contrib-victron >= 1.7.32)', () => {
  const lader = perId.get('virtual_evcs')
  assert.strictEqual(lader.outputs, 2, 'meer uitgangen dan de node heeft: de draden raken de weg kwijt')
  assert.strictEqual(lader.wires.length, 2)
  assert.deepStrictEqual(lader.wires[0], [], 'uitgang 1 is alleen het doorgeefluik')
  for (const doel of ['s2_rm', 'dbg_s2_comm', 'peblar_dess']) {
    assert.ok(lader.wires[1].includes(doel), `uitgang 2 (S2) mist een draad naar ${doel}`)
  }
})
