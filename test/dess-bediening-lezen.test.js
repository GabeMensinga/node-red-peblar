'use strict'

// Vanaf node-red-contrib-victron 1.7.32 geeft de virtuele lader geen bedieningsberichten
// meer door. peblar-dess leest StartStop en SetCurrent daarom zelf; dit controleert dat
// een wijziging van buitenaf bij de handbediening aankomt en het beginpunt niets doet.

const test = require('node:test')
const assert = require('node:assert')
const path = require('node:path')

test('een wijziging van StartStop/SetCurrent op de virtuele lader bereikt de handbediening', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const iface = { Mode: 0, StartStop: 0, SetCurrent: 6 }
  const statussen = []
  const charger = {
    maxCurrentMa: 16000,
    client: { readState: () => new Promise(() => {}), setCurrent: async () => ({}) }
  }
  const RED = {
    settings: {},
    _: (k) => k,
    nodes: {
      createNode (n) {
        n.on = () => {}
        n.send = () => {}
        n.warn = () => {}
        n.error = () => {}
        n.status = (s) => statussen.push(s.text)
        n.context = () => ({ get () {}, set () {}, flow: { get () {}, set () {} } })
      },
      getNode: (id) => (id === 'laad' ? charger : { iface }),
      eachNode: (fn) => fn({ type: 'victron-virtual', device: 'evcs', id: 'v1' }),
      registerType (type, ctor) { RED.ctor = ctor }
    }
  }
  require(path.join(__dirname, '..', 'nodes', 'peblar-dess.js'))(RED)
  const node = {}
  RED.ctor.call(node, { charger: 'laad', dryRun: true, intervalS: 10 })

  t.mock.timers.tick(18000) // beginpunt: StartStop 0, SetCurrent 6
  assert.ok(!statussen.some(s => /handmatig/.test(s)), 'het beginpunt mag niets sturen: ' + statussen)

  iface.SetCurrent = 10
  iface.StartStop = 1
  t.mock.timers.tick(2000)
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(statussen.some(s => /handmatig: 10 A/.test(s)), 'handbediening kreeg de wijziging niet: ' + statussen)
})
