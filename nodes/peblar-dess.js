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

    // --- De modus van de virtuele lader ------------------------------------------
    // /Mode leeft in victron-virtual, en die bewaart hem zelf over een herstart heen. We
    // lezen hem daar, in plaats van via een victron-input-node die aan een vast
    // device-instance vastzit (en niets ziet als de lader een ander nummer kreeg).
    // shortcut: kiest de enige victron-virtual EV-lader in de flows; een veld in de node
    // toevoegen zodra iemand er twee heeft.
    function virtueleLader () {
      const kandidaten = []
      RED.nodes.eachNode(n => {
        if (n.type === 'victron-virtual' && n.device === 'evcs') kandidaten.push(n.id)
      })
      return kandidaten.length === 1 ? RED.nodes.getNode(kandidaten[0]) : null
    }
    let ladergewaarschuwd = false
    function modusVanLader () {
      const lader = virtueleLader()
      const modus = lader && lader.iface ? lader.iface.Mode : undefined
      if (modus === undefined || modus === null) {
        if (!ladergewaarschuwd) node.warn(RED._('peblar-dess.warn.noVirtualCharger'))
        ladergewaarschuwd = true
        return
      }
      engine.modusOnthouden({ payload: modus })
    }

    // --- Handbediening vanuit VRM -------------------------------------------------
    // Vanaf node-red-contrib-victron 1.7.32 geeft de virtuele lader geen bedieningsberichten
    // meer door: wat VRM of de Remote Console in StartStop en SetCurrent zet, lees je zelf
    // uit. Alleen een wijziging telt; de eerste waarde is het beginpunt, zodat een
    // herstart van Node-RED de paal niet opeens iets laat doen.
    // shortcut: pollen elke 2 s i.p.v. een event, omdat victron-virtual er geen geeft;
    // een eigen terugschrijving van de meting komt hier ook langs, de schrijfdrempel maakt
    // daar een no-op van.
    const bediening = {}
    function bedieningVanLader () {
      const lader = virtueleLader()
      if (!lader || !lader.iface) return
      for (const pad of ['StartStop', 'SetCurrent']) {
        const waarde = lader.iface[pad]
        if (waarde === undefined || waarde === null || waarde === bediening[pad]) continue
        const eerste = bediening[pad] === undefined
        bediening[pad] = waarde
        if (!eerste) {
          engine.invoer({ topic: '/' + pad, payload: waarde })
            .catch(err => node.error(err.message))
        }
      }
    }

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
    // Eerst de modus, dan pas het venster laten beslissen: zonder modus doet dat niets.
    na(15000, modusVanLader)
    na(20000, () => engine.tik())
    elke(60000, () => { modusVanLader(); engine.tik() })
    na(16000, bedieningVanLader)
    elke(2000, bedieningVanLader)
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
