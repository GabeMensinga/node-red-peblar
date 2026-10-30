'use strict'

/**
 * De regels die tussen "iemand wil deze laadstroom" en "we schrijven naar de paal"
 * zitten. Los van Node-RED en los van HTTP, zodat ze te testen zijn zonder paal.
 *
 * Drie regels, allemaal uit de Peblar-spec of uit schade-beperking:
 *  1. afkappen op de absolute bovengrens van de installatie (tweede slot op dezelfde deur,
 *     ook als de laag erboven zich misrekent);
 *  2. niet schrijven voor een verwaarloosbaar verschil — scheelt verzoeken binnen de
 *     snelheidsbegrenzing en voorkomt dat de paal continu bijstelt;
 *  3. niet vaker pauzeren dan 3x per 10 minuten (rollend), om de relais in de paal en
 *     in de auto te sparen. Dat staat letterlijk in de spec bij ChargeCurrentLimit.
 */

const {
  MIN_CHARGE_CURRENT_MA_TO_START,
  PAUSE_CHARGE_CURRENT_MA
} = require('./peblar-client')

const DEFAULT_MAX_PAUSES = 3
const DEFAULT_PAUSE_WINDOW_MS = 10 * 60 * 1000

/** Alles onder de startdrempel pauzeert de sessie — 1..5999 mA bestaat niet voor een EV. */
function isPause (milliAmps) {
  return milliAmps < MIN_CHARGE_CURRENT_MA_TO_START
}

/**
 * Kapt een gevraagde laadstroom af op iets wat de paal accepteert.
 * @param {number} requestedMa
 * @param {{maxMa: number, minStartMa?: number}} limits
 * @returns {{ma: number, adjusted: boolean, reason: string|null}}
 */
function clampCurrent (requestedMa, limits) {
  const maxMa = limits.maxMa
  const minStartMa = limits.minStartMa || MIN_CHARGE_CURRENT_MA_TO_START

  if (!Number.isFinite(requestedMa)) {
    throw new TypeError('laadstroom moet een getal in mA zijn, kreeg ' + JSON.stringify(requestedMa))
  }
  const requested = Math.round(requestedMa)

  if (requested <= 0) {
    return { ma: PAUSE_CHARGE_CURRENT_MA, adjusted: requested !== 0, reason: requested !== 0 ? 'negatief verzoek als pauze gelezen' : null }
  }
  if (requested > maxMa) {
    return { ma: maxMa, adjusted: true, reason: 'afgekapt op installatiegrens ' + maxMa + ' mA' }
  }
  if (requested < minStartMa) {
    // Tussen 1 en 5999 mA: de paal pauzeert dan toch. Dat expliciet maken is eerlijker
    // dan stilletjes naar minStartMa optrekken, want dat zou juist stroom gaan trekken.
    return { ma: PAUSE_CHARGE_CURRENT_MA, adjusted: true, reason: requested + ' mA ligt onder de startdrempel ' + minStartMa + ' mA — pauze' }
  }
  return { ma: requested, adjusted: false, reason: null }
}

/**
 * Is dit verschil groot genoeg om voor naar de paal te schrijven?
 * Een overgang van of naar pauze telt altijd mee, ook al is het verschil klein:
 * aan/uit is nooit "verwaarloosbaar".
 */
function needsWrite (targetMa, currentMa, thresholdMa) {
  if (currentMa === null || currentMa === undefined) return true
  if (isPause(targetMa) !== isPause(currentMa)) return true
  return Math.abs(targetMa - currentMa) > thresholdMa
}

/**
 * Rollend venster over de pauzemomenten. Weigert de vierde pauze binnen tien minuten
 * in plaats van hem uit te stellen: uitstellen zou betekenen dat er later alsnog
 * ongevraagd geschakeld wordt.
 */
class PauseLimiter {
  constructor (options) {
    const opts = options || {}
    this.maxPauses = opts.maxPauses || DEFAULT_MAX_PAUSES
    this.windowMs = opts.windowMs || DEFAULT_PAUSE_WINDOW_MS
    this._now = opts.now || Date.now
    this._timestamps = []
  }

  _prune (now) {
    const start = now - this.windowMs
    this._timestamps = this._timestamps.filter(t => t > start)
  }

  /** Mag er nu gepauzeerd worden, zonder het te registreren? */
  allows () {
    const now = this._now()
    this._prune(now)
    return this._timestamps.length < this.maxPauses
  }

  /** Seconden tot de oudste pauze uit het venster valt; 0 als er nu ruimte is. */
  retryAfterS () {
    const now = this._now()
    this._prune(now)
    if (this._timestamps.length < this.maxPauses) return 0
    return Math.ceil((this._timestamps[0] + this.windowMs - now) / 1000)
  }

  /** Registreert een pauze. Geeft false als dat de limiet zou overschrijden. */
  register () {
    const now = this._now()
    this._prune(now)
    if (this._timestamps.length >= this.maxPauses) return false
    this._timestamps.push(now)
    return true
  }
}

/**
 * Fail-safe: als er binnen `timeoutMs` geen nieuw setpoint binnenkomt, valt de node
 * terug op een veilige waarde. Bedoeld voor het geval de laag erboven (DESS, een flow,
 * een node die crasht) stilvalt terwijl de paal op een hoge stroom staat.
 */
class FailSafeTimer {
  /**
   * @param {{timeoutMs: number, onExpire: Function, setTimer?: Function, clearTimer?: Function}} options
   */
  constructor (options) {
    this.timeoutMs = options.timeoutMs
    this._onExpire = options.onExpire
    this._setTimer = options.setTimer || setTimeout
    this._clearTimer = options.clearTimer || clearTimeout
    this._handle = null
    this.expired = false
  }

  get enabled () {
    return this.timeoutMs > 0
  }

  /** Begint of herstart de klok. Aanroepen bij elk geaccepteerd setpoint. */
  kick () {
    if (!this.enabled) return
    this.cancel()
    this.expired = false
    this._handle = this._setTimer(() => {
      this._handle = null
      this.expired = true
      this._onExpire()
    }, this.timeoutMs)
    if (this._handle && typeof this._handle.unref === 'function') this._handle.unref()
  }

  cancel () {
    if (this._handle !== null) {
      this._clearTimer(this._handle)
      this._handle = null
    }
  }
}

module.exports = {
  isPause,
  clampCurrent,
  needsWrite,
  PauseLimiter,
  FailSafeTimer,
  DEFAULT_MAX_PAUSES,
  DEFAULT_PAUSE_WINDOW_MS
}
