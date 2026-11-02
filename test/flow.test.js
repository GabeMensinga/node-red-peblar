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

test('alles wat naar de paal schrijft gaat eerst langs de begrenzer', () => {
  const schrijvers = flow.filter(n => (n.wires || []).some(uit => uit.includes('peblar_write')))
  assert.deepStrictEqual(schrijvers.map(n => n.id), ['fn_begrenzer'],
    'alleen de begrenzer mag de schrijf-node voeden, anders omzeilt een stuurder de zekeringgrens')
})

test('de drie stuurders komen allemaal bij de begrenzer uit', () => {
  const viaLink = perId.get('lk_in_laadvraag').links
  const bronnen = flow
    .filter(n => (n.wires || []).some(uit => uit.includes('fn_begrenzer')) || viaLink.includes(n.id))
    .map(n => n.id)
  for (const stuurder of ['fn_handbediening', 'fn_modus_s2']) {
    assert.ok(bronnen.includes(stuurder), `${stuurder} loopt niet via de begrenzer`)
  }
  assert.ok(bronnen.includes('lk_out_venster'), 'het tijdsblok loopt niet via de begrenzer')
  assert.ok(bronnen.includes('lk_out_last'), 'de lastverdeling stoot de begrenzer niet aan')
})

test('de modus-ids in de code en in de systeembeschrijving zijn dezelfde', () => {
  const ombc = JSON.parse(perId.get('cfg_ombc').systemDescription)
  const ids = ombc.operationModes.map(m => m.id)
  for (const node of flow.filter(n => n.type === 'function')) {
    for (const id of String(node.func).match(/'7c3f0a20-0000[^']*'/g) || []) {
      assert.ok(ids.includes(id.slice(1, -1)), `${node.name} gebruikt modus-id ${id} dat niet in de OMBC-config staat`)
    }
  }
})
