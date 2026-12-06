'use strict'

const { PeblarClient, MAX_CHARGE_CURRENT_MA_11KW } = require('../lib/peblar-client')

/**
 * Config-node: bezit de verbinding en het token, en deelt één PeblarClient met alle
 * nodes die ernaar verwijzen. Dat delen is niet alleen netjes — de snelheidsbegrenzer
 * van de paal (5 verzoeken/s voor álle clients samen) zit in die client, dus met één
 * exemplaar telt de hele flow bij elkaar op in plaats van per node.
 */
module.exports = function (RED) {
  /** `${NAAM}` of `$NAAM` in het tokenveld leest uit de omgeving in plaats van uit de flow. */
  function resolveToken (raw) {
    if (!raw) return ''
    const match = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(String(raw).trim())
    if (!match) return String(raw)
    return process.env[match[1]] || ''
  }

  function PeblarChargerNode (config) {
    RED.nodes.createNode(this, config)
    const node = this

    node.host = config.host
    node.maxCurrentMa = Number(config.maxCurrentMa) || MAX_CHARGE_CURRENT_MA_11KW

    const token = resolveToken(node.credentials && node.credentials.token)
    if (!token) {
      node.warn(RED._('peblar-charger.warn.noToken'))
    }

    node.client = new PeblarClient({
      host: config.host,
      token,
      useTls: Boolean(config.useTls),
      rejectUnauthorized: config.rejectUnauthorized !== false,
      timeoutMs: Number(config.timeoutMs) || 5000
    })

    // Korte cache zodat een reeks berichten vlak na elkaar niet evenzoveel keer
    // dezelfde /evinterface opvraagt. Twee seconden is ruim binnen de regelsnelheid
    // van een laadregelaar en ver onder de snelheidsbegrenzing van de paal.
    let cached = null
    let cachedAt = 0

    node.readEvInterface = function (maxAgeMs) {
      const maxAge = maxAgeMs === undefined ? 2000 : maxAgeMs
      const age = Date.now() - cachedAt
      if (cached && age < maxAge) return Promise.resolve(cached)
      return node.client.evInterface().then(data => {
        cached = data
        cachedAt = Date.now()
        return data
      })
    }

    /** Na een schrijfactie is de cache achterhaald; de volgende lezing haalt vers op. */
    node.invalidateEvInterface = function () {
      cached = null
      cachedAt = 0
    }

    node.on('close', function () {
      node.invalidateEvInterface()
      // Een 429-herhaling die nog wacht mag na een redeploy niet alsnog schrijven.
      node.client.closed = true
    })
  }

  RED.nodes.registerType('peblar-charger', PeblarChargerNode, {
    credentials: {
      token: { type: 'password' }
    }
  })

  /** Knop "Verbinding testen" in het bewerkscherm. */
  RED.httpAdmin.get('/peblar-charger/:id/health', RED.auth.needsPermission('peblar-charger.read'), function (req, res) {
    const node = RED.nodes.getNode(req.params.id)
    if (!node || !node.client) {
      res.json({ ok: false, error: RED._('peblar-charger.test.notDeployed') })
      return
    }
    // /health werkt ook zonder (geldig) token; /system niet. Zo test de knop ook het token.
    node.client.health()
      .then(health => node.client.system().then(() => res.json({ ok: true, health })))
      .catch(err => res.json({ ok: false, error: err.message, kind: err.kind }))
  })
}
