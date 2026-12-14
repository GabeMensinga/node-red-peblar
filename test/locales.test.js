'use strict'

// Controleert de vertalingen. Een ontbrekende sleutel valt in Node-RED niet op als een
// fout: je ziet de sleutelnaam zelf in beeld staan, en alleen in die ene taal. Daarom
// hier: elke sleutel die de code of het bewerkscherm gebruikt moet in en-US bestaan, en
// nl moet precies dezelfde sleutels hebben.

const test = require('node:test')
const assert = require('node:assert')
const path = require('node:path')
const fs = require('node:fs')

const NODES_DIR = path.join(__dirname, '..', 'nodes')
const LOCALES_DIR = path.join(NODES_DIR, 'locales')
const NODE_NAMES = ['peblar-charger', 'peblar-read', 'peblar-write', 'peblar-dess']
const TALEN = fs.readdirSync(LOCALES_DIR).filter(naam =>
  fs.statSync(path.join(LOCALES_DIR, naam)).isDirectory())

function catalogus (taal, node) {
  return JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, taal, node + '.json'), 'utf8'))
}

/** Alle sleutelpaden in een geneste catalogus, als `a.b.c`. */
function sleutels (object, prefix) {
  return Object.entries(object).flatMap(([sleutel, waarde]) => {
    const pad = prefix ? prefix + '.' + sleutel : sleutel
    return typeof waarde === 'object' && waarde !== null ? sleutels(waarde, pad) : [pad]
  })
}

function bestaat (taal, node, sleutel) {
  return sleutels(catalogus(taal, node), '').includes(sleutel)
}

test('elke taal heeft een catalogus voor elke node', () => {
  for (const taal of TALEN) {
    for (const node of NODE_NAMES) {
      assert.ok(fs.existsSync(path.join(LOCALES_DIR, taal, node + '.json')),
        `${taal}/${node}.json ontbreekt`)
    }
  }
})

test('alle talen hebben precies dezelfde sleutels als en-US', () => {
  for (const node of NODE_NAMES) {
    const basis = sleutels(catalogus('en-US', node), '').sort()
    for (const taal of TALEN.filter(t => t !== 'en-US')) {
      const andere = sleutels(catalogus(taal, node), '').sort()
      assert.deepStrictEqual(andere, basis,
        `${taal}/${node}.json wijkt af van en-US`)
    }
  }
})

test('elke sleutel uit de node-code staat in de catalogus', () => {
  for (const node of NODE_NAMES) {
    const code = fs.readFileSync(path.join(NODES_DIR, node + '.js'), 'utf8')
    const gebruikt = [...code.matchAll(/RED\._\('([^']+)'/g)].map(m => m[1])
      // `RED._('...reason.' + code)` is pas bij het draaien compleet; die sleutels
      // controleert de test hieronder, via de codes zelf.
      .filter(sleutel => !sleutel.endsWith('.'))
    assert.ok(gebruikt.length > 0, `${node}.js gebruikt helemaal geen vertalingen`)
    for (const sleutel of gebruikt) {
      assert.ok(bestaat('en-US', node, sleutel),
        `${node}.js gebruikt ${sleutel}, maar die staat niet in en-US/${node}.json`)
    }
  }
})

test('elke sleutel uit het bewerkscherm staat in de catalogus', () => {
  for (const node of NODE_NAMES) {
    const html = fs.readFileSync(path.join(NODES_DIR, node + '.html'), 'utf8')
    const uitScript = [...html.matchAll(/[^\w.]t\('([^']+)'/g)].map(m => m[1])
    const uitTemplate = [...html.matchAll(/data-i18n="([^"]+)"/g)]
      .flatMap(m => m[1].split(';'))
      // `[placeholder]sleutel` zet de vertaling op een attribuut in plaats van op de tekst.
      .map(sleutel => sleutel.replace(/^\[[^\]]+\]/, ''))
    const gebruikt = [...uitScript, ...uitTemplate]
    assert.ok(gebruikt.length > 0, `${node}.html gebruikt helemaal geen vertalingen`)
    for (const sleutel of gebruikt) {
      assert.ok(bestaat('en-US', node, sleutel),
        `${node}.html gebruikt ${sleutel}, maar die staat niet in en-US/${node}.json`)
    }
  }
})

test('elke taal met hulptekst heeft die voor alle nodes', () => {
  // en-US zit in de node-html zelf; andere talen in locales/<taal>/<node>.html.
  for (const taal of TALEN.filter(t => t !== 'en-US')) {
    const aanwezig = NODE_NAMES.filter(node =>
      fs.existsSync(path.join(LOCALES_DIR, taal, node + '.html')))
    if (aanwezig.length === 0) continue
    assert.deepStrictEqual(aanwezig, NODE_NAMES, `${taal} mist hulptekst voor een node`)
    for (const node of aanwezig) {
      const html = fs.readFileSync(path.join(LOCALES_DIR, taal, node + '.html'), 'utf8')
      assert.match(html, new RegExp('data-help-name="' + node + '"'),
        `${taal}/${node}.html mist het data-help-name blok`)
    }
  }
})

test('elke redencode heeft een zin in de catalogus', () => {
  // De schrijf-node stelt de sleutel samen uit 'peblar-write.reason.' + een code. Die
  // codes komen uit de node zelf en uit lib/guards.js; allebei langs.
  const bronnen = [
    fs.readFileSync(path.join(NODES_DIR, 'peblar-write.js'), 'utf8'),
    fs.readFileSync(path.join(__dirname, '..', 'lib', 'guards.js'), 'utf8')
  ].join('\n')

  const codes = new Set([
    ...[...bronnen.matchAll(/reasonText\('([^']+)'/g)].map(m => m[1]),
    ...[...bronnen.matchAll(/reasonCode: '([^']+)'/g)].map(m => m[1])
  ])

  assert.ok(codes.size > 0, 'geen enkele redencode gevonden - klopt de regex nog?')
  for (const code of codes) {
    assert.ok(bestaat('en-US', 'peblar-write', 'peblar-write.reason.' + code),
      `redencode ${code} heeft geen zin in en-US/peblar-write.json`)
  }
})

test('peblar-dess draagt dezelfde peblar-write-teksten als peblar-write zelf', () => {
  // lib/writer.js meldt met peblar-write.*-sleutels, ook vanuit peblar-dess; Node-RED
  // zoekt vertalingen per node-bestand, dus de dess-catalogus heeft een kopie nodig.
  for (const taal of TALEN) {
    const lees = (n) => JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, taal, n + '.json'), 'utf8'))
    assert.deepStrictEqual(lees('peblar-dess')['peblar-write'], lees('peblar-write')['peblar-write'],
      taal + ': kopieer de peblar-write-sectie opnieuw naar peblar-dess.json')
  }
})
