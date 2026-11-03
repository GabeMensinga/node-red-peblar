'use strict'

const { MIN_CHARGE_CURRENT_MA_TO_START } = require('../lib/peblar-client')
const { isPause, clampCurrent, needsWrite, PauseLimiter, FailSafeTimer } = require('../lib/guards')

// Topics waarvan een bericht de fail-safe juist stilzet in plaats van opwindt: daar
// stuurt een laag die boven ons gaat, en die bewaakt zichzelf.
const FAIL_SAFE_VRIJ = ['dess']

/**
 * Schrijft naar de paal, met de grenzen uit `lib/guards.js` ertussen: afkappen op de
 * installatiegrens, niets schrijven voor een verwaarloosbaar verschil, hooguit drie
 * pauzes per tien minuten, en een fail-safe die terugvalt op een veilige waarde als
 * de laag erboven stilvalt.
 *
 * De node schrijft nooit zomaar: `dryRun` staat standaard aan. Dat is dezelfde keuze
 * als `enable_writes=false` in de Python-service — eerst kijken wat er zou gebeuren.
 */
module.exports = function (RED) {
  function PeblarWriteNode (config) {
    RED.nodes.createNode(this, config)
    const node = this
    const charger = RED.nodes.getNode(config.charger)

    const action = config.action || 'current'
    const unit = config.unit === 'A' ? 'A' : 'mA'
    const dryRun = config.dryRun !== false
    const writeThresholdMa = Number(config.writeThresholdMa) || 0
    const maxCurrentMa = Number(config.maxCurrentMa) || (charger ? charger.maxCurrentMa : 16000)
    const minStartMa = Number(config.minStartMa) || MIN_CHARGE_CURRENT_MA_TO_START

    const pauseLimiter = new PauseLimiter({
      maxPauses: Number(config.maxPauses) || 3,
      windowMs: (Number(config.pauseWindowMin) || 10) * 60 * 1000
    })

    const failSafeMa = Number(config.failSafeMa) || 0
    const failSafe = new FailSafeTimer({
      timeoutMs: (Number(config.failSafeS) || 0) * 1000,
      onExpire: () => runFailSafe()
    })

    if (!charger) {
      node.status({ fill: 'red', shape: 'ring', text: 'geen laadpaal gekozen' })
      return
    }

    // --- Wat vraagt dit bericht? ------------------------------------------------

    /** @returns {{currentMa?: number, force1Phase?: boolean}} */
    function parseRequest (msg) {
      const payload = msg.payload

      if (action === 'force1phase') {
        return { force1Phase: Boolean(typeof payload === 'object' && payload !== null ? payload.force1Phase : payload) }
      }

      if (typeof payload === 'number') return { currentMa: toMilliAmps(payload) }

      if (typeof payload === 'string') {
        const word = payload.trim().toLowerCase()
        if (word === 'pause' || word === 'pauze' || word === 'stop') return { currentMa: 0 }
        if (word === 'max') return { currentMa: maxCurrentMa }
        const asNumber = Number(word)
        if (!Number.isNaN(asNumber) && word !== '') return { currentMa: toMilliAmps(asNumber) }
        throw new TypeError('onbegrepen payload: ' + JSON.stringify(payload))
      }

      if (typeof payload === 'boolean') {
        // true = laden op de ingestelde bovengrens, false = pauzeren.
        return { currentMa: payload ? maxCurrentMa : 0 }
      }

      if (typeof payload === 'object' && payload !== null) {
        const request = {}
        if (payload.pause === true) request.currentMa = 0
        else if (payload.currentLimitMa !== undefined) request.currentMa = Number(payload.currentLimitMa)
        else if (payload.currentMa !== undefined) request.currentMa = Number(payload.currentMa)
        else if (payload.currentA !== undefined) request.currentMa = Number(payload.currentA) * 1000
        if (payload.force1Phase !== undefined) request.force1Phase = Boolean(payload.force1Phase)
        if (request.currentMa === undefined && request.force1Phase === undefined) {
          throw new TypeError('payload bevat geen currentLimitMa, currentA, pause of force1Phase')
        }
        return request
      }

      throw new TypeError('onbegrepen payload van het type ' + typeof payload)
    }

    function toMilliAmps (value) {
      return unit === 'A' ? value * 1000 : value
    }

    // --- Schrijven --------------------------------------------------------------

    /**
     * Past één laadstroom toe, inclusief alle grenzen, en desgewenst in dezelfde
     * schrijfactie het aantal fasen.
     *
     * Die twee horen bij elkaar in EEN PATCH. Zet je ze na elkaar, dan sta je
     * tussendoor op de oude fasen met de nieuwe stroom: van eenfasig 16 A naar
     * driefasig 6 A gaat dan even over driefasig 16 A, oftewel 11 kW.
     *
     * @param {number} requestedMa
     * @param {{failSafe?: boolean, force1Phase?: boolean}} [options]
     * @returns {Promise<object>} verslag van wat er wel of niet gebeurd is
     */
    function applyCurrent (requestedMa, options) {
      const opts = options || {}
      const clamped = clampCurrent(requestedMa, { maxMa: maxCurrentMa, minStartMa })

      return charger.readEvInterface().then(ev => {
        const previousMa = typeof ev.ChargeCurrentLimit === 'number' ? ev.ChargeCurrentLimit : null
        const previous1Phase = typeof ev.Force1Phase === 'boolean' ? ev.Force1Phase : null
        const wilFaseWissel = opts.force1Phase !== undefined && opts.force1Phase !== previous1Phase
        const report = {
          requestedMa: Math.round(requestedMa),
          targetMa: clamped.ma,
          previousMa,
          adjusted: clamped.adjusted,
          adjustReason: clamped.reason,
          pause: isPause(clamped.ma),
          failSafe: Boolean(opts.failSafe),
          written: false,
          dryRun,
          reason: null
        }
        if (opts.force1Phase !== undefined) {
          report.force1Phase = opts.force1Phase
          report.previous1Phase = previous1Phase
          report.phaseSwitch = wilFaseWissel
        }

        // Een fasewissel moet altijd door, ook als de stroom gelijk blijft: anders
        // blijft de paal op het oude aantal fasen staan terwijl de modus iets anders
        // zegt, en levert hij een heel ander vermogen dan de energiemanager verwacht.
        if (!wilFaseWissel && !needsWrite(clamped.ma, previousMa, writeThresholdMa)) {
          report.reason = 'verschil met ' + previousMa + ' mA onder drempel van ' + writeThresholdMa + ' mA'
          return report
        }

        if (report.pause && !pauseLimiter.allows()) {
          report.reason = 'pauzelimiet bereikt (' + pauseLimiter.maxPauses + ' per ' +
            Math.round(pauseLimiter.windowMs / 60000) + ' min) — ruimte over ' + pauseLimiter.retryAfterS() + ' s'
          report.retryAfterS = pauseLimiter.retryAfterS()
          return report
        }

        if (dryRun) {
          report.reason = 'dry-run: zou ' + clamped.ma + ' mA schrijven (nu ' + previousMa + ' mA)' +
            (wilFaseWissel ? ' en overschakelen naar ' + (opts.force1Phase ? 'een' : 'drie') + ' fase(n)' : '')
          return report
        }

        if (report.pause) pauseLimiter.register()

        const velden = { chargeCurrentLimitMa: clamped.ma }
        if (wilFaseWissel) velden.force1Phase = opts.force1Phase

        return charger.client.patchEvInterface(velden).then(() => {
          charger.invalidateEvInterface()
          report.written = true
          report.reason = 'geschreven'
          return report
        })
      })
    }

    function applyForce1Phase (enabled) {
      const report = { force1Phase: enabled, written: false, dryRun, reason: null }
      if (dryRun) {
        report.reason = 'dry-run: zou Force1Phase=' + enabled + ' schrijven'
        return Promise.resolve(report)
      }
      return charger.client.setForce1Phase(enabled).then(() => {
        charger.invalidateEvInterface()
        report.written = true
        report.reason = 'geschreven'
        return report
      })
    }

    // --- Fail-safe --------------------------------------------------------------

    function runFailSafe () {
      node.warn('fail-safe: ' + (failSafe.timeoutMs / 1000) + ' s geen setpoint ontvangen — terug naar ' + failSafeMa + ' mA')
      applyCurrent(failSafeMa, { failSafe: true })
        .then(report => {
          showStatus(report)
          node.send({ topic: 'failsafe', payload: report })
          if (!report.written && report.retryAfterS) {
            // Geweigerd door de pauzelimiet: opnieuw proberen zodra er ruimte is,
            // anders blijft de paal op de oude stroom staan terwijl niemand stuurt.
            setTimeout(runFailSafe, (report.retryAfterS + 1) * 1000).unref()
          }
        })
        .catch(err => node.error('fail-safe mislukt: ' + err.message))
    }

    // --- Node-plumbing ----------------------------------------------------------

    function showStatus (report) {
      if (report.force1Phase !== undefined && report.targetMa === undefined) {
        node.status({ fill: report.written ? 'green' : 'grey', shape: 'dot', text: 'Force1Phase=' + report.force1Phase })
        return
      }
      const prefix = report.failSafe ? 'fail-safe ' : ''
      const fasen = report.force1Phase === undefined ? '' : (report.force1Phase ? ' · 1 fase' : ' · 3 fasen')
      if (report.written) {
        node.status({ fill: 'green', shape: 'dot', text: prefix + report.targetMa + ' mA' + fasen })
      } else {
        node.status({ fill: dryRun ? 'blue' : 'grey', shape: 'ring', text: prefix + (dryRun ? 'dry-run ' : '') + report.targetMa + ' mA' + fasen })
      }
    }

    node.on('input', function (msg, send, done) {
      let request
      try {
        request = parseRequest(msg)
      } catch (err) {
        node.status({ fill: 'red', shape: 'ring', text: 'payload' })
        if (done) done(err)
        else node.error(err, msg)
        return
      }

      const writesCurrent = request.currentMa !== undefined
      const writesPhase = request.force1Phase !== undefined

      Promise.resolve()
        .then(() => {
          // Gaan ze samen, dan in een keer: zie de toelichting bij applyCurrent.
          if (writesCurrent) {
            return applyCurrent(request.currentMa,
              writesPhase ? { force1Phase: request.force1Phase } : undefined)
          }
          return writesPhase ? applyForce1Phase(request.force1Phase) : null
        })
        .then(report => {
          showStatus(report)
          // De fail-safe hoort bij de stuurders die in deze flow zitten: handbediening
          // en gepland laden. Daar betekent stilte dat er iets stuk is, en de flow
          // stuurt zelf elke paar minuten een hartslag zodat gewone stilte - iemand
          // zet een stroom en laat het daarbij - de klok niet laat aflopen.
          //
          // Een energiemanager laten we met rust. Die gaat boven ons, herhaalt een
          // ongewijzigd setpoint niet, en zou anders een half uur na zijn eigen
          // instructie door ons worden afgebroken.
          if (request.currentMa !== undefined) {
            if (FAIL_SAFE_VRIJ.includes(msg.topic)) failSafe.cancel()
            else failSafe.kick()
          }
          send(Object.assign({}, msg, { payload: report }))
          if (done) done()
        })
        .catch(err => {
          node.status({ fill: 'red', shape: 'ring', text: err.kind || 'fout' })
          if (done) done(err)
          else node.error(err, msg)
        })
    })

    node.on('close', function () {
      failSafe.cancel()
    })

    node.status({ fill: dryRun ? 'blue' : 'grey', shape: 'ring', text: dryRun ? 'dry-run' : 'gereed' })
  }

  RED.nodes.registerType('peblar-write', PeblarWriteNode)
}
