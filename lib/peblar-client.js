'use strict'

/**
 * Client voor de lokale REST API van een Peblar-laadpaal.
 *
 * Bron: `peblar-openapi.yaml` v1.0 (Peblar - Prodrive Technologies), zoals opgehaald van
 * developer.peblar.com op 2026-10-13, plus wat tegen de echte paal (192.168.88.93,
 * 11 kW / 3 fasen) is geverifieerd. Bewust zonder dependencies en zonder Node-RED-kennis:
 * dit bestand weet alleen van HTTP en van de vorm van de Peblar-data. De nodes eromheen
 * doen de rest.
 *
 * Afwijkingen van wat je elders leest, gemeten of uit de spec:
 * - pad is `/api/wlac/v1/evinterface`, niet `/ev/interface`;
 * - de header is letterlijk `Authorization: <token>`, ZONDER `Bearer`;
 * - de spec toont `http://`, niet https — TLS staat daarom standaard uit;
 * - `CpState` en `ChargeCurrentLimitSource` zijn open strings, geen gesloten enums:
 *   een onbekende waarde is geen fout en wordt gewoon doorgegeven.
 */

const http = require('http')
const https = require('https')

const API_PREFIX = '/api/wlac/v1'

const PATHS = {
  health: '/health',
  system: '/system',
  evInterface: '/evinterface',
  meter: '/meter',
  chargeSession: '/authorization/charge-session'
}

/** Laadstroomgrenzen uit de spec (PATCH /evinterface, veld ChargeCurrentLimit). */
const MIN_CHARGE_CURRENT_MA_TO_START = 6000
const MAX_CHARGE_CURRENT_MA_11KW = 16000
const MAX_CHARGE_CURRENT_MA_22KW = 32000
const PAUSE_CHARGE_CURRENT_MA = 0

/** Snelheidsbegrenzing uit de spec: 5 verzoeken/s, piek tot 10, gedeeld over alle clients. */
const RATE_LIMIT_RPS = 5
const RATE_LIMIT_BURST = 10

const ACCESS_MODE_READ_ONLY = 'ReadOnly'
const ACCESS_MODE_READ_WRITE = 'ReadWrite'

/** Alleen voor waarschuwingen — nooit voor validatie (de API mag nieuwe waarden sturen). */
const KNOWN_CP_STATES = [
  'State A', 'State B', 'State C', 'State D',
  'State E', 'State F', 'State Invalid', 'unknown state'
]

const KNOWN_CHARGE_CURRENT_LIMIT_SOURCES = [
  'Charging cable', 'High temperature', 'Installation limit', 'Dynamic load balancing',
  'Group load balancing', 'Overcurrent protection', 'Hardware limitation', 'Power factor',
  'OCPP smart charging', 'Phase imbalance', 'Local scheduled charging', 'Solar charging',
  'Current limiter', 'Local REST API', 'Local Modbus API', 'External power limit',
  'Household power limit', 'Reserved', 'Internal power limit'
]

/** De bron die de paal meldt als onze eigen schrijfactie de begrenzende factor is. */
const OUR_LIMIT_SOURCE = 'Local REST API'

/**
 * Fout met een `kind` die de nodes kunnen gebruiken zonder op tekst te matchen.
 * kind: 'auth' | 'forbidden' | 'ratelimited' | 'badrequest' | 'http' | 'protocol' | 'connection' | 'timeout'
 */
class PeblarError extends Error {
  constructor (kind, message, options) {
    super(message)
    this.name = 'PeblarError'
    this.kind = kind
    const opts = options || {}
    if (opts.status !== undefined) this.status = opts.status
    if (opts.path !== undefined) this.path = opts.path
    if (opts.statusmsg !== undefined) this.statusmsg = opts.statusmsg
  }
}

/**
 * Token bucket die zich aan de spec houdt (5/s, piek 10). Gedeeld per client, en de
 * config-node deelt één client over alle nodes — zo telt de hele flow bij elkaar op
 * in plaats van dat elke node apart tegen de 429 aan loopt.
 */
class RateLimiter {
  constructor (ratePerSecond, burst, now) {
    this._rate = ratePerSecond
    this._burst = burst
    this._tokens = burst
    this._now = now || Date.now
    this._last = this._now()
  }

  _refill () {
    const now = this._now()
    const elapsedS = Math.max(0, (now - this._last) / 1000)
    this._last = now
    this._tokens = Math.min(this._burst, this._tokens + elapsedS * this._rate)
  }

  /** Wacht tot er ruimte is en neemt dan één token. */
  take () {
    this._refill()
    if (this._tokens >= 1) {
      this._tokens -= 1
      return Promise.resolve(0)
    }
    const waitMs = Math.ceil(((1 - this._tokens) / this._rate) * 1000)
    return new Promise(resolve => setTimeout(resolve, waitMs)).then(() => this.take().then(() => waitMs))
  }
}

class PeblarClient {
  /**
   * @param {object} options
   * @param {string} options.host       `ip` of `ip:poort`, zonder schema
   * @param {string} options.token      64 tekens, uit de geavanceerde instellingen van de webinterface
   * @param {boolean} [options.useTls]  standaard false (de spec toont http)
   * @param {boolean} [options.rejectUnauthorized] alleen zinvol met TLS; standaard true
   * @param {number} [options.timeoutMs] standaard 5000
   * @param {number} [options.retryOn429] aantal keren opnieuw proberen bij 429; standaard 1
   */
  constructor (options) {
    const opts = options || {}
    if (!opts.host) throw new TypeError('host is verplicht')
    this.host = String(opts.host)
    this.token = opts.token || ''
    this.useTls = Boolean(opts.useTls)
    this.rejectUnauthorized = opts.rejectUnauthorized !== false
    this.timeoutMs = opts.timeoutMs || 5000
    this.retryOn429 = opts.retryOn429 === undefined ? 1 : opts.retryOn429
    this._limiter = new RateLimiter(RATE_LIMIT_RPS, RATE_LIMIT_BURST, opts.now)
    this._agent = null
  }

  get baseUrl () {
    return (this.useTls ? 'https://' : 'http://') + this.host + API_PREFIX
  }

  // --- Lezen ------------------------------------------------------------------

  /** `GET /health` — als enige zonder token te bereiken. Meldt o.a. ReadOnly/ReadWrite. */
  health () {
    return this.request('GET', PATHS.health, null, { auth: false })
  }

  system () {
    return this.request('GET', PATHS.system)
  }

  evInterface () {
    return this.request('GET', PATHS.evInterface)
  }

  meter () {
    return this.request('GET', PATHS.meter)
  }

  /** Eén genormaliseerd beeld van de paal: /evinterface + /meter in één payload. */
  readState () {
    return Promise.all([this.evInterface(), this.meter()])
      .then(([ev, meter]) => normalizeState(ev, meter))
  }

  // --- Schrijven ---------------------------------------------------------------

  /**
   * PATCH /evinterface — alleen de velden die je meegeeft. Bewust PATCH en niet PUT:
   * PUT eist dat ALLE schrijfbare velden in het verzoek zitten, dus daarmee zet je
   * ongemerkt ook Force1Phase terug.
   * @param {{chargeCurrentLimitMa?: number, force1Phase?: boolean}} fields
   */
  patchEvInterface (fields) {
    const body = {}
    if (fields && fields.chargeCurrentLimitMa !== undefined && fields.chargeCurrentLimitMa !== null) {
      body.ChargeCurrentLimit = Math.round(fields.chargeCurrentLimitMa)
    }
    if (fields && fields.force1Phase !== undefined && fields.force1Phase !== null) {
      body.Force1Phase = Boolean(fields.force1Phase)
    }
    if (Object.keys(body).length === 0) {
      return Promise.reject(new TypeError('niets te schrijven: geef chargeCurrentLimitMa en/of force1Phase mee'))
    }
    return this.request('PATCH', PATHS.evInterface, body)
  }

  /** Alleen de laadstroom per fase, in mA. 0 = pauzeren. */
  setChargeCurrentLimit (milliAmps) {
    return this.patchEvInterface({ chargeCurrentLimitMa: milliAmps })
  }

  setForce1Phase (enabled) {
    return this.patchEvInterface({ force1Phase: enabled })
  }

  /**
   * POST /authorization/charge-session — (de)autoriseert een sessie met een token of
   * alias uit de lokale lijst van de paal. Werkt niet in managed mode (403).
   * @param {{token?: string, name?: string, method?: string}} options
   */
  authorizeChargeSession (options) {
    const opts = options || {}
    const body = { Method: opts.method || 'Rfid' }
    if (opts.token) body.Token = String(opts.token)
    else if (opts.name) body.Name = String(opts.name)
    else return Promise.reject(new TypeError('geef token of name mee'))
    return this.request('POST', PATHS.chargeSession, body)
  }

  // --- HTTP --------------------------------------------------------------------

  /**
   * Eén verzoek, inclusief snelheidsbegrenzing, time-out, 429-herhaling en vertaling
   * van HTTP-fouten naar een PeblarError met `kind`.
   * @returns {Promise<object>} de JSON-body, of `{}` als er geen body is (bv. 202)
   */
  request (method, path, body, options) {
    const opts = options || {}
    const attemptsLeft = opts._attemptsLeft === undefined ? this.retryOn429 : opts._attemptsLeft

    return this._limiter.take()
      .then(() => this._send(method, path, body, opts))
      .catch(err => {
        if (err.kind === 'ratelimited' && attemptsLeft > 0) {
          const waitMs = err.retryAfterMs || 1000
          return new Promise(resolve => setTimeout(resolve, waitMs))
            .then(() => this.request(method, path, body,
              Object.assign({}, opts, { _attemptsLeft: attemptsLeft - 1 })))
        }
        throw err
      })
  }

  _send (method, path, body, options) {
    const transport = this.useTls ? https : http
    const payload = body === null || body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8')
    const headers = { Accept: 'application/json' }
    if (options.auth !== false) headers.Authorization = this.token
    if (payload) {
      headers['Content-Type'] = 'application/json'
      headers['Content-Length'] = payload.length
    }

    const url = new URL(this.baseUrl + path)
    const requestOptions = {
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || (this.useTls ? 443 : 80),
      path: url.pathname + url.search,
      method,
      headers,
      timeout: this.timeoutMs
    }
    if (this.useTls) requestOptions.rejectUnauthorized = this.rejectUnauthorized

    return new Promise((resolve, reject) => {
      let settled = false
      const fail = err => { if (!settled) { settled = true; reject(err) } }
      const done = value => { if (!settled) { settled = true; resolve(value) } }

      const req = transport.request(requestOptions, res => {
        const chunks = []
        res.on('data', chunk => chunks.push(chunk))
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8')
          if (res.statusCode >= 200 && res.statusCode < 300) {
            done(parseJsonObject(raw, path))
            return
          }
          fail(translateHttpError(res, raw, path))
        })
      })

      req.on('timeout', () => {
        req.destroy()
        fail(new PeblarError('timeout', 'time-out na ' + this.timeoutMs + ' ms bij ' + path, { path }))
      })
      req.on('error', err => {
        // destroy() na een time-out veroorzaakt ook een 'error'; die is dan al gemeld.
        fail(new PeblarError('connection', 'kan ' + path + ' niet bereiken: ' + err.message, { path }))
      })

      if (payload) req.write(payload)
      req.end()
    })
  }
}

// --- Vertalen en normaliseren --------------------------------------------------

function parseJsonObject (raw, path) {
  const text = (raw || '').trim()
  if (text === '') return {}
  let data
  try {
    data = JSON.parse(text)
  } catch (err) {
    throw new PeblarError('protocol', 'ongeldige JSON van ' + path + ': ' + err.message, { path })
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new PeblarError('protocol', 'onverwacht antwoordtype van ' + path, { path })
  }
  return data
}

function translateHttpError (res, raw, path) {
  let statusmsg
  try {
    const parsed = JSON.parse((raw || '').trim() || '{}')
    if (parsed && typeof parsed.statusmsg === 'string') statusmsg = parsed.statusmsg
  } catch (err) {
    // De spec belooft alleen bij `default` een ApiError-body; 400/401/403 mogen leeg zijn.
  }
  const status = res.statusCode
  const detail = statusmsg ? ' (' + statusmsg + ')' : ''
  const meta = { status, path, statusmsg }

  if (status === 401) {
    return new PeblarError('auth', 'ongeldig of ontbrekend token bij ' + path + detail, meta)
  }
  if (status === 403) {
    return new PeblarError('forbidden',
      'geweigerd bij ' + path + detail + ' — staat de API op ReadOnly in plaats van ReadWrite?', meta)
  }
  if (status === 429) {
    const err = new PeblarError('ratelimited', 'snelheidsbegrenzing van de paal geraakt bij ' + path + detail, meta)
    const retryAfter = res.headers && res.headers['retry-after']
    if (retryAfter) {
      const seconds = Number(retryAfter)
      if (!Number.isNaN(seconds)) err.retryAfterMs = seconds * 1000
    }
    return err
  }
  if (status === 400) {
    return new PeblarError('badrequest', 'verzoek geweigerd bij ' + path + detail, meta)
  }
  return new PeblarError('http', 'onverwachte status ' + status + ' bij ' + path + detail, meta)
}

/** Laadt het voertuig op dit moment echt? (CpState C en D betekenen stroom.) */
function isCharging (cpState) {
  return cpState === 'State C' || cpState === 'State D'
}

/** Staat er een auto aan de kabel? (B = aangesloten maar gepauzeerd.) */
function isConnected (cpState) {
  return cpState === 'State B' || isCharging(cpState)
}

function isFaultState (cpState) {
  return cpState === 'State E' || cpState === 'State F' || cpState === 'State Invalid'
}

/**
 * Van twee ruwe responses naar één payload met begrijpelijke namen. Ontbrekende velden
 * blijven `null` (fase 2/3 zijn null bij een eenfase-aansluiting; LockState ontbreekt
 * bij een paal met vaste kabel) — ze worden niet weggelaten, zodat een flow er altijd
 * op kan rekenen.
 */
function normalizeState (ev, meter) {
  const e = ev || {}
  const m = meter || {}
  return {
    cpState: e.CpState !== undefined ? e.CpState : null,
    connected: isConnected(e.CpState),
    charging: isCharging(e.CpState),
    fault: isFaultState(e.CpState),
    lockState: e.LockState === undefined ? null : e.LockState,
    force1Phase: e.Force1Phase === undefined ? null : e.Force1Phase,
    currentLimitMa: numOrNull(e.ChargeCurrentLimit),
    currentLimitActualMa: numOrNull(e.ChargeCurrentLimitActual),
    currentLimitSource: e.ChargeCurrentLimitSource !== undefined ? e.ChargeCurrentLimitSource : null,
    limitedByUs: e.ChargeCurrentLimitSource === OUR_LIMIT_SOURCE,
    powerW: numOrNull(m.PowerTotal),
    powerPhasesW: [numOrNull(m.PowerPhase1), numOrNull(m.PowerPhase2), numOrNull(m.PowerPhase3)],
    currentPhasesMa: [numOrNull(m.CurrentPhase1), numOrNull(m.CurrentPhase2), numOrNull(m.CurrentPhase3)],
    voltagePhasesV: [numOrNull(m.VoltagePhase1), numOrNull(m.VoltagePhase2), numOrNull(m.VoltagePhase3)],
    energySessionWh: numOrNull(m.EnergySession),
    energyTotalWh: numOrNull(m.EnergyTotal),
    raw: { evinterface: e, meter: m }
  }
}

function numOrNull (value) {
  return typeof value === 'number' ? value : null
}

function unknownFieldWarning (value, known, fieldName) {
  if (value === null || value === undefined) return null
  if (known.indexOf(value) !== -1) return null
  return 'onbekende ' + fieldName + ' van de paal: ' + JSON.stringify(value) + ' — doorgegeven, niet als fout behandeld'
}

module.exports = {
  PeblarClient,
  PeblarError,
  RateLimiter,
  normalizeState,
  isCharging,
  isConnected,
  isFaultState,
  unknownFieldWarning,
  API_PREFIX,
  PATHS,
  MIN_CHARGE_CURRENT_MA_TO_START,
  MAX_CHARGE_CURRENT_MA_11KW,
  MAX_CHARGE_CURRENT_MA_22KW,
  PAUSE_CHARGE_CURRENT_MA,
  RATE_LIMIT_RPS,
  RATE_LIMIT_BURST,
  ACCESS_MODE_READ_ONLY,
  ACCESS_MODE_READ_WRITE,
  KNOWN_CP_STATES,
  KNOWN_CHARGE_CURRENT_LIMIT_SOURCES,
  OUR_LIMIT_SOURCE
}
