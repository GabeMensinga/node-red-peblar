'use strict'

/**
 * Nep-Peblar: genoeg van de echte API om de client tegenaan te houden zonder paal.
 * Volgt de spec waar het ertoe doet — token zonder `Bearer`, 401 zonder token,
 * 403 in ReadOnly, 400 bij een onbekend veld in de PATCH.
 */

const http = require('http')

const API_PREFIX = '/api/wlac/v1'

function createFakePeblar (options) {
  const opts = options || {}
  const state = {
    token: opts.token || 'test-token',
    accessMode: opts.accessMode || 'ReadWrite',
    chargeCurrentLimit: opts.chargeCurrentLimit === undefined ? 16000 : opts.chargeCurrentLimit,
    force1Phase: false,
    cpState: opts.cpState || 'State C',
    requests: [],
    /** Zet op een getal om de volgende N verzoeken met 429 te beantwoorden. */
    failWith429: opts.failWith429 || 0
  }

  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      const path = req.url.slice(API_PREFIX.length)
      state.requests.push({ method: req.method, path, body, headers: req.headers })

      if (state.failWith429 > 0) {
        state.failWith429 -= 1
        send(res, 429, { statusmsg: 'Too many requests' })
        return
      }

      if (path === '/health') {
        send(res, 200, { ApiVersion: '1.0', AccessMode: state.accessMode })
        return
      }

      if (req.headers.authorization !== state.token) {
        send(res, 401, { statusmsg: 'Unauthorized' })
        return
      }

      if (path === '/system' && req.method === 'GET') {
        send(res, 200, {
          ProductPn: 'PBL-1234',
          ProductSn: 'SN-0001',
          FirmwareVersion: '1.9.0',
          WlanSignalStrength: -55,
          CellularSignalStrength: null,
          Uptime: 1234,
          PhaseCount: 3,
          Force1PhaseAllowed: true,
          ActiveErrorCodes: [],
          ActiveWarningCodes: []
        })
        return
      }

      if (path === '/evinterface' && req.method === 'GET') {
        send(res, 200, evInterfaceBody())
        return
      }

      if (path === '/evinterface' && req.method === 'PATCH') {
        if (state.accessMode === 'ReadOnly') {
          send(res, 403, { statusmsg: 'API is in ReadOnly mode' })
          return
        }
        let parsed
        try {
          parsed = JSON.parse(body)
        } catch (err) {
          send(res, 400, { statusmsg: 'Invalid JSON' })
          return
        }
        const allowed = ['ChargeCurrentLimit', 'Force1Phase']
        const unknown = Object.keys(parsed).filter(key => allowed.indexOf(key) === -1)
        if (unknown.length > 0) {
          send(res, 400, { statusmsg: 'Unknown field ' + unknown[0] })
          return
        }
        if (parsed.ChargeCurrentLimit !== undefined) state.chargeCurrentLimit = parsed.ChargeCurrentLimit
        if (parsed.Force1Phase !== undefined) state.force1Phase = parsed.Force1Phase
        send(res, 200, evInterfaceBody())
        return
      }

      if (path === '/meter' && req.method === 'GET') {
        send(res, 200, {
          CurrentPhase1: 15800, CurrentPhase2: 15700, CurrentPhase3: 15900,
          VoltagePhase1: 230, VoltagePhase2: 231, VoltagePhase3: 229,
          PowerPhase1: 3634, PowerPhase2: 3626, PowerPhase3: 3641,
          PowerTotal: 10901, EnergyTotal: 1234567, EnergySession: 8900
        })
        return
      }

      if (path === '/authorization/charge-session' && req.method === 'POST') {
        res.writeHead(202)
        res.end()
        return
      }

      send(res, 404, { statusmsg: 'Not found' })
    })
  })

  function evInterfaceBody () {
    return {
      CpState: state.cpState,
      LockState: true,
      ChargeCurrentLimit: state.chargeCurrentLimit,
      ChargeCurrentLimitSource: 'Local REST API',
      ChargeCurrentLimitActual: Math.min(state.chargeCurrentLimit, 16000),
      Force1Phase: state.force1Phase
    }
  }

  function send (res, status, payload) {
    const text = JSON.stringify(payload)
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) })
    res.end(text)
  }

  return {
    state,
    listen () {
      return new Promise(resolve => {
        server.listen(0, '127.0.0.1', () => resolve('127.0.0.1:' + server.address().port))
      })
    },
    close () {
      return new Promise(resolve => server.close(resolve))
    }
  }
}

module.exports = { createFakePeblar }
