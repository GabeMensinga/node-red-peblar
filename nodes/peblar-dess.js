'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { createWriter } = require('../lib/writer')
const { DessEngine } = require('../lib/dess/engine')

/**
 * De hele VRM/Dynamic ESS-aansturing van een Peblar in een node: lezen, de virtuele
 * EV-lader voeden, S2-instructies en handbediening omzetten, gepland laden, en
 * schrijven met dezelfde grenzen als peblar-write. Wat eerder als function-nodes in de
 * voorbeeldflow stond zit nu in lib/dess, zodat een update via npm alles meeneemt.
 *
 * Uitgangen: 1 = virtuele EV-lader, 2 = s2-ombc, 3 = verslag (debug).
 */
module.exports = function (RED) {
  function PeblarDessNode (config) {
    RED.nodes.createNode(this, config)
    const node = this
    const charger = RED.nodes.getNode(config.charger)

    if (!charger) {
      node.status({ fill: 'red', shape: 'ring', text: RED._('peblar-dess.status.noCharger') })
      return
    }

    const intervalMs = (Number(config.intervalS) || 10) * 1000
    const hartslagMs = (Number(config.hartslagS) || 300) * 1000
    const vensterBestand = config.vensterBestand ||
      path.join(RED.settings.userDir || '.', 'peblar-state', 'venster.json')

    const engine = new DessEngine({
      waarden: { MAX_A: Math.floor(charger.maxCurrentMa / 1000) },
      log: {
        warn: (t) => node.warn(t),
        error: (t) => node.error(t),
        status: (s) => node.status(s)
      },
      uit: {
        virtueel: (m) => node.send([m, null, null]),
        s2: (m) => node.send([null, m, null]),
        verslag: (m) => node.send([null, null, m]),
        bewaar: (cfg) => {
          fs.mkdir(path.dirname(vensterBestand), { recursive: true }, () => {
            fs.writeFile(vensterBestand, JSON.stringify(cfg), (err) => {
              if (err) node.warn(RED._('peblar-dess.warn.saveFailed', { error: err.message }))
            })
          })
        }
      }
    })
    engine.writer = createWriter(RED, node, charger, config, {
      opnieuw: (msg) => engine.naarPaal(msg),
      meld: (msg) => engine.bevestig(msg)
    })

    // --- Klokken: wat eerder inject-nodes waren -----------------------------------

    const klokken = []
    function elke (ms, fn) { klokken.push(setInterval(fn, ms)) }
    function na (ms, fn) { klokken.push(setTimeout(fn, ms)) }

    // Lezen, zonder op elkaar te stapelen als de paal traag antwoordt.
    let bezig = false
    function lees () {
      if (bezig) return
      bezig = true
      charger.client.readState()
        .then(state => engine.metingen(state))
        .catch(err => {
          node.error(err.message)
          engine.leesfout()
        })
        .then(() => { bezig = false })
    }

    na(500, lees)
    elke(intervalMs, lees)
    // De bewaarde vensterkeuze terug, voordat het venster voor het eerst beslist.
    na(8000, () => {
      fs.readFile(vensterBestand, 'utf8', (err, tekst) => {
        if (err) return
        try {
          engine.venster({ payload: JSON.parse(tekst) })
        } catch (e) {
          node.warn(RED._('peblar-dess.warn.restoreFailed', { error: e.message }))
        }
      })
    })
    na(20000, () => engine.tik())
    elke(60000, () => engine.tik())
    na(30000, () => engine.hartslag())
    elke(hartslagMs, () => engine.hartslag())

    node.on('input', function (msg, send, done) {
      engine.invoer(msg).then(() => { if (done) done() })
    })

    node.on('close', function () {
      klokken.forEach(k => { clearInterval(k); clearTimeout(k) })
      engine.writer.close()
    })

    node.status({
      fill: engine.writer.dryRun ? 'blue' : 'grey',
      shape: 'ring',
      text: RED._(engine.writer.dryRun ? 'peblar-dess.status.dryRun' : 'peblar-dess.status.ready')
    })
  }

  RED.nodes.registerType('peblar-dess', PeblarDessNode)
}
