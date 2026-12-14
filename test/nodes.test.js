'use strict'

// Laadt de drie node-modules met een nep-RED. Vangt de fouten die je anders pas ziet
// als Node-RED op het toestel niet meer opstart: een typefout boven in het bestand, een
// node die zich onder de verkeerde naam aanmeldt, een vertaalsleutel die niet bestaat.

const test = require('node:test')
const assert = require('node:assert')
const path = require('node:path')
const fs = require('node:fs')

const NODES_DIR = path.join(__dirname, '..', 'nodes')
const LOCALES_DIR = path.join(NODES_DIR, 'locales')
const NODE_NAMES = ['peblar-charger', 'peblar-read', 'peblar-write', 'peblar-dess']

/** Zoekt `a.b.c` op in de en-US-catalogus van die node. */
function vertaal (node, sleutel) {
  const catalogus = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'en-US', node + '.json'), 'utf8'))
  return sleutel.split('.').reduce((waarde, deel) => (waarde === undefined ? undefined : waarde[deel]), catalogus)
}

function nepRed (node) {
  const aangemeld = []
  return {
    aangemeld,
    nodes: {
      createNode () {},
      getNode () { return null },
      registerType (type) { aangemeld.push(type) }
    },
    httpAdmin: { get () {} },
    auth: { needsPermission () { return function () {} } },
    _ (sleutel) {
      const tekst = vertaal(node, sleutel)
      assert.ok(tekst !== undefined, 'onbekende vertaalsleutel: ' + sleutel)
      return tekst
    }
  }
}

test('elke node-module laadt en meldt zijn eigen type aan', () => {
  for (const naam of NODE_NAMES) {
    const module = require(path.join(NODES_DIR, naam + '.js'))
    assert.strictEqual(typeof module, 'function', naam + '.js exporteert geen functie')
    const RED = nepRed(naam)
    module(RED)
    assert.deepStrictEqual(RED.aangemeld, [naam], naam + '.js meldt zich aan als ' + RED.aangemeld)
  }
})

test('de locales-map staat naast de node-bestanden', () => {
  // Node-RED zoekt de catalogus op `<map van de .js>/locales/<taal>/<bestandsnaam>.json`.
  // Staat die map ergens anders, dan laadt alles gewoon - zonder vertalingen.
  assert.ok(fs.existsSync(LOCALES_DIR), 'nodes/locales ontbreekt')
  for (const naam of NODE_NAMES) {
    assert.ok(fs.existsSync(path.join(NODES_DIR, naam + '.js')))
    assert.ok(fs.existsSync(path.join(LOCALES_DIR, 'en-US', naam + '.json')))
  }
})

test('registerType in het .html krijgt een letterlijk object (Flow Library, node-red-dev validate)', () => {
  // De scanner van de Flow Library parseert het .html statisch en leest alleen
  // `registerType('naam', { ... })`. Met `registerType('naam', def)` vindt hij geen node
  // en wijst hij het pakket af ("already rejected this version"): zo gebeurde dat bij
  // 0.2.1 t/m 0.4.0.
  for (const naam of NODE_NAMES) {
    const html = fs.readFileSync(path.join(NODES_DIR, naam + '.html'), 'utf8')
    const script = html.split('</script>')[0]
    assert.ok(new RegExp(`RED\\.nodes\\.registerType\\('${naam}',\\s*\\{`).test(script),
      naam + '.html: registerType moet een letterlijk object krijgen, geen variabele')
  }
})

test('elke node (behalve config-nodes) komt voor in een voorbeeld dat in het pakket zit', () => {
  // node-red-dev / de Flow Library controleren dit op het gepubliceerde pakket, niet op de repo:
  // een voorbeeld dat niet in `files` staat telt niet mee ("Nodes have examples").
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'))
  const voorbeelden = pkg.files.filter(f => /^examples\/.+\.json$/.test(f))
  assert.ok(voorbeelden.length > 0, 'geen voorbeelden in package.json "files"')
  const gebruikt = new Set()
  for (const f of voorbeelden) {
    for (const n of JSON.parse(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'))) gebruikt.add(n.type)
  }
  for (const naam of NODE_NAMES) {
    const html = fs.readFileSync(path.join(NODES_DIR, naam + '.html'), 'utf8')
    if (/category:\s*'config'/.test(html)) continue
    assert.ok(gebruikt.has(naam), `${naam} komt in geen enkel meegeleverd voorbeeld voor`)
  }
})
