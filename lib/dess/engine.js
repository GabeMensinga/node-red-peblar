'use strict'

const { laad, NAMEN } = require('./index')

/**
 * De bedrading die eerder in de voorbeeldflow stond, nu in code. Elk stuk uit lib/dess
 * draait zoals het als function-node draaide: met een gedeelde flow-context en een
 * eigen context. Wat de draden deden, doen de methodes hieronder.
 *
 *   paal (lezing)          -> peblar_naar_virtueel -> virtuele lader, S2 (modus melden)
 *   paal (leesfout)        -> peblar_onbereikbaar  -> virtuele lader
 *   VRM-bediening (/Mode)  -> handbediening        -> begrenzer
 *   S2-instructie          -> modus_naar_peblar    -> begrenzer, S2 (antwoord)
 *   S2-verkeer met cemId   -> cem_onthouden
 *   VRM-modus (/Mode, of gelezen van de virtuele lader) -> modus_onthouden -> venster (tik)
 *   venster / tik          -> venster              -> begrenzer, bewaren
 *   hartslag               -> begrenzer
 *   begrenzer              -> schrijven (lib/writer) -> bevestiging -> verslag, S2
 */
class DessEngine {
  /**
   * @param {object} opties
   * @param {object} opties.log     { warn, error, status } - wat de stukken als `node` zien
   * @param {object} opties.uit     { virtueel, s2, verslag, bewaar } - de uitgangen
   * @param {object} [opties.waarden] sjabloonwaarden, bv. { MAX_A: 16 }
   */
  constructor (opties) {
    this.log = opties.log
    this.uit = opties.uit
    this.writer = null // wordt gezet door wie de engine maakt; writer en engine kennen elkaar
    this.flowOpslag = new Map()
    const flow = { get: (k) => this.flowOpslag.get(k), set: (k, v) => this.flowOpslag.set(k, v) }

    this.stukken = {}
    for (const naam of NAMEN) {
      const fn = laad(naam, opties.waarden)
      const eigen = new Map()
      const context = { get: (k) => eigen.get(k), set: (k, v) => eigen.set(k, v) }
      this.stukken[naam] = (msg) => {
        try {
          const r = fn(msg, this.log, flow, context)
          if (r === null || r === undefined) return []
          return Array.isArray(r) ? r : [r]
        } catch (err) {
          this.log.error(naam + ': ' + err.message)
          return []
        }
      }
    }
  }

  /**
   * Een bericht van buiten. Victron- en S2-nodes herken je aan hun vorm; de twee
   * bronnen zonder herkenbare vorm (venster-schakelaar, VRM-modus lezen) krijgen in de
   * flow een `rol` mee.
   * @returns {Promise} klaar als een eventuele schrijfactie klaar is
   */
  invoer (msg) {
    const topic = typeof msg.topic === 'string' ? msg.topic : ''
    if (msg.rol === 'venster') return this.venster(msg)
    if (msg.rol === 'vrm-modus') return this.modusOnthouden(msg)
    if (msg.payload && typeof msg.payload === 'object' && msg.payload.cemId) {
      this.stukken.cem_onthouden(msg)
      return Promise.resolve()
    }
    if (topic.startsWith('/')) {
      const klaar = this.naarBegrenzer(this.stukken.handbediening(msg)[0])
      // Een moduswissel uit VRM komt hier als eerste binnen; daarmee weet de rest het ook.
      return topic === '/Mode' ? klaar.then(() => this.modusOnthouden({ payload: msg.payload })) : klaar
    }
    if (topic.startsWith('Mode')) {
      const [opdracht, melding] = this.stukken.modus_naar_peblar(msg)
      if (melding) this.uit.s2(melding)
      return this.naarBegrenzer(opdracht)
    }
    this.log.warn('onbekend bericht: topic=' + JSON.stringify(msg.topic) +
      ' payload=' + JSON.stringify(msg.payload).slice(0, 120))
    return Promise.resolve()
  }

  /** Een geslaagde lezing van de paal (payload van readState). */
  metingen (state) {
    const [virtueel, melding] = this.stukken.peblar_naar_virtueel({ payload: state })
    if (virtueel) this.uit.virtueel(virtueel)
    if (melding) this.uit.s2(melding)
  }

  leesfout () {
    const [virtueel] = this.stukken.peblar_onbereikbaar({})
    if (virtueel) this.uit.virtueel(virtueel)
  }

  hartslag () {
    return this.naarBegrenzer({ topic: 'hartslag', payload: Date.now() })
  }

  tik () {
    return this.venster({ topic: 'tik', payload: Date.now() })
  }

  modusOnthouden (msg) {
    const [tik] = this.stukken.modus_onthouden(msg)
    return tik ? this.venster(tik) : Promise.resolve()
  }

  venster (msg) {
    const [opdracht, opslaan] = this.stukken.venster(msg)
    if (opslaan) this.uit.bewaar(opslaan.payload)
    if (opdracht) this.uit.verslag(opdracht)
    return this.naarBegrenzer(opdracht)
  }

  naarBegrenzer (msg) {
    if (!msg) return Promise.resolve()
    const [opdracht] = this.stukken.begrenzer(msg)
    return opdracht ? this.naarPaal(opdracht) : Promise.resolve()
  }

  /** Schrijven, en het verslag terug naar de bevestiging - zoals de draad uit peblar-write. */
  naarPaal (msg) {
    return this.writer.handle(msg)
      .then(report => {
        if (report) this.bevestig(Object.assign({}, msg, { payload: report }))
      })
      .catch(err => this.log.error(err.message))
  }

  bevestig (msg) {
    const [verslag, s2] = this.stukken.bevestiging(msg)
    if (verslag) this.uit.verslag(verslag)
    if (s2) this.uit.s2(s2)
  }
}

module.exports = { DessEngine }
