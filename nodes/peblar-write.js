'use strict'

const { createWriter } = require('../lib/writer')

/**
 * Schrijft naar de paal, met de grenzen uit `lib/guards.js` ertussen: afkappen op de
 * installatiegrens, niets schrijven voor een verwaarloosbaar verschil, hooguit drie
 * pauzes per tien minuten, en een fail-safe die terugvalt op een veilige waarde als
 * de laag erboven stilvalt. De logica zelf staat in `lib/writer.js`.
 *
 * De node schrijft nooit zomaar: `dryRun` staat standaard aan. Dat is dezelfde keuze
 * als `enable_writes=false` in de Python-service — eerst kijken wat er zou gebeuren.
 */
module.exports = function (RED) {
  function PeblarWriteNode (config) {
    RED.nodes.createNode(this, config)
    const node = this
    const charger = RED.nodes.getNode(config.charger)

    if (!charger) {
      node.status({ fill: 'red', shape: 'ring', text: RED._('peblar-write.status.noCharger') })
      return
    }

    const writer = createWriter(RED, node, charger, config, {
      opnieuw: (msg) => node.receive(msg),
      meld: (msg) => node.send(msg)
    })

    node.on('input', function (msg, send, done) {
      writer.handle(msg)
        .then(report => {
          if (report !== null) send(Object.assign({}, msg, { payload: report }))
          if (done) done()
        })
        .catch(err => {
          if (done) done(err)
          else node.error(err, msg)
        })
    })

    node.on('close', function () {
      writer.close()
    })

    node.status({
      fill: writer.dryRun ? 'blue' : 'grey',
      shape: 'ring',
      text: RED._(writer.dryRun ? 'peblar-write.status.dryRun' : 'peblar-write.status.ready')
    })
  }

  RED.nodes.registerType('peblar-write', PeblarWriteNode)
}
