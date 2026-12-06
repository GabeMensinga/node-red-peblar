'use strict'

const {
  unknownFieldReport,
  KNOWN_CP_STATES,
  KNOWN_CHARGE_CURRENT_LIMIT_SOURCES
} = require('../lib/peblar-client')

/**
 * Leest de paal: op een binnenkomend bericht, en optioneel vanzelf elke zoveel seconden.
 * `state` is het genormaliseerde beeld (/evinterface + /meter in één payload); de
 * andere keuzes geven de ruwe respons van dat ene endpoint terug.
 */
module.exports = function (RED) {
  const RESOURCES = {
    state: client => client.readState(),
    evinterface: client => client.evInterface(),
    meter: client => client.meter(),
    system: client => client.system(),
    health: client => client.health()
  }

  function PeblarReadNode (config) {
    RED.nodes.createNode(this, config)
    const node = this
    const charger = RED.nodes.getNode(config.charger)
    const resource = RESOURCES[config.resource] ? config.resource : 'state'
    const intervalMs = (Number(config.intervalS) || 0) * 1000
    let timer = null
    let eersteLezing = null

    if (!charger) {
      node.status({ fill: 'red', shape: 'ring', text: RED._('peblar-read.status.noCharger') })
      return
    }

    function showState (payload) {
      if (resource !== 'state') {
        node.status({ fill: 'green', shape: 'dot', text: RED._('peblar-read.status.read') })
        return
      }
      if (payload.fault) {
        node.status({ fill: 'red', shape: 'dot', text: payload.cpState })
        return
      }
      if (payload.charging) {
        node.status({ fill: 'green', shape: 'dot', text: Math.round(payload.powerW || 0) + ' W' })
        return
      }
      node.status({
        fill: payload.connected ? 'yellow' : 'grey',
        shape: 'dot',
        text: RED._(payload.connected ? 'peblar-read.status.pausedConnected' : 'peblar-read.status.noVehicle')
      })
    }

    function warnOnUnknownValues (payload) {
      const reports = [
        unknownFieldReport(payload.cpState, KNOWN_CP_STATES, 'CpState'),
        unknownFieldReport(payload.currentLimitSource, KNOWN_CHARGE_CURRENT_LIMIT_SOURCES, 'ChargeCurrentLimitSource')
      ]
      reports.filter(Boolean).forEach(report => node.warn(RED._('peblar-read.warn.unknownValue', report)))
    }

    function read (msg, send, done) {
      RESOURCES[resource](charger.client)
        .then(payload => {
          if (resource === 'state') warnOnUnknownValues(payload)
          showState(payload)
          const out = Object.assign({}, msg, { topic: msg.topic || resource, payload })
          send(out)
          if (done) done()
        })
        .catch(err => {
          node.status({ fill: 'red', shape: 'ring', text: err.kind || RED._('peblar-read.status.error') })
          if (done) done(err)
          else node.error(err, msg)
        })
    }

    node.on('input', function (msg, send, done) {
      read(msg, send, done)
    })

    if (intervalMs > 0) {
      // Loopt de vorige lezing nog (time-out >= interval), dan deze tik overslaan in
      // plaats van verzoeken op te stapelen.
      let bezig = false
      const tik = () => {
        if (bezig) return
        bezig = true
        read({}, m => node.send(m), (err) => {
          bezig = false
          if (err) node.error(err, {}) // naar de catch-node, zoals eerder
        })
      }
      timer = setInterval(tik, intervalMs)
      // Eén keer meteen, zodat de flow niet een heel interval lang niets weet.
      eersteLezing = setTimeout(() => read({}, m => node.send(m), null), 500)
    }

    node.on('close', function () {
      if (timer) clearInterval(timer)
      // Anders leest een al opgeruimde node na een snelle redeploy nog één keer.
      if (eersteLezing) clearTimeout(eersteLezing)
      timer = null
      eersteLezing = null
    })
  }

  RED.nodes.registerType('peblar-read', PeblarReadNode)
}
