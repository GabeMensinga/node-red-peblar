// Laadvenster: binnen het venster laden, erbuiten pauzeren.
//
// Tijdelijk bedoeld. Zodra Dynamic ESS jouw paal aanstuurt is dit overbodig en zelfs
// tegenwerkend: DESS plant zelf de goedkoopste uren richting de 'klaar om'-tijd in VRM.
// Daarom houdt deze node zich stil zodra de lader in VRM op Auto staat.
//
// Twee soorten invoer:
//   - instellingen: { van: "23:00", tot: "07:00" }, { actief: true }, { stroomA: 10 }
//     of een kale boolean/getal met 'venster' of 'actief' in de topic (virtuele schakelaar);
//   - een tik van de inject-node, elke minuut: dan wordt er beslist.

const STANDAARD = { van: '23:00', tot: '07:00', actief: false, stroomA: 16 }
const MODE_AUTO = 1

const cfg = Object.assign({}, STANDAARD, flow.get('venster') || {})
const p = msg.payload
const topic = String(msg.topic || '').toLowerCase()

// --- 1. Instelling of tik? ------------------------------------------------------------

let instelling = false

if (p && typeof p === 'object') {
  if (p.van !== undefined) { cfg.van = String(p.van); instelling = true }
  if (p.tot !== undefined) { cfg.tot = String(p.tot); instelling = true }
  if (p.actief !== undefined) { cfg.actief = Boolean(p.actief); instelling = true }
  if (p.stroomA !== undefined) { cfg.stroomA = Number(p.stroomA); instelling = true }
  if (p.venster && typeof p.venster === 'object') {
    if (p.venster.van !== undefined) cfg.van = String(p.venster.van)
    if (p.venster.tot !== undefined) cfg.tot = String(p.venster.tot)
    instelling = true
  }
} else if ((typeof p === 'boolean' || typeof p === 'number') && /venster|actief|laden/.test(topic)) {
  // De virtuele schakelaar stuurt een getal of boolean; alles boven 0 is "aan".
  cfg.actief = Boolean(Number(p))
  instelling = true
}

if (instelling) {
  flow.set('venster', cfg)
  node.status({ fill: 'blue', shape: 'ring', text: 'ingesteld: ' + (cfg.actief ? cfg.van + '-' + cfg.tot + ' @ ' + cfg.stroomA + ' A' : 'uit') })
  // Niet meteen schrijven op een instelling: de eerstvolgende tik (binnen een minuut)
  // doet dat, en dan langs dezelfde weg als altijd.
  return null
}

// --- 2. Beslissen ----------------------------------------------------------------------

// Staat de lader in VRM op Auto, dan stuurt DESS. De handbedieningsnode houdt die
// stand bij; zolang we hem niet gezien hebben gaan we uit van handmatig.
if (Number(flow.get('evMode')) === MODE_AUTO) {
  node.status({ fill: 'grey', shape: 'ring', text: 'Auto: DESS stuurt, venster slaapt' })
  return null
}

if (!cfg.actief) {
  node.status({ fill: 'grey', shape: 'ring', text: 'venster uit' })
  return null
}

function minuten (hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm).trim())
  if (!m) return null
  return Number(m[1]) * 60 + Number(m[2])
}

const van = minuten(cfg.van)
const tot = minuten(cfg.tot)
if (van === null || tot === null) {
  node.warn('venster heeft een onbegrepen tijd: ' + cfg.van + ' - ' + cfg.tot)
  node.status({ fill: 'red', shape: 'ring', text: 'ongeldige tijd' })
  return null
}

const nu = new Date()
const nuMin = nu.getHours() * 60 + nu.getMinutes()

// Een venster dat over middernacht heen loopt (23:00-07:00) is binnen zodra je
// NA de start zit OF VOOR het einde; een gewoon venster vraagt allebei.
const binnen = van <= tot
  ? (nuMin >= van && nuMin < tot)
  : (nuMin >= van || nuMin < tot)

// Alleen schrijven als het besluit verandert. De schrijf-node zou een gelijke waarde
// toch overslaan, maar dit scheelt een bericht per minuut in je debugpaneel.
const vorig = flow.get('vensterBinnen')
flow.set('vensterBinnen', binnen)
node.status({
  fill: binnen ? 'green' : 'grey',
  shape: 'dot',
  text: (binnen ? 'binnen venster, ' + cfg.stroomA + ' A' : 'buiten venster, pauze') + ' (' + cfg.van + '-' + cfg.tot + ')'
})
if (vorig === binnen) return null

return {
  topic: 'venster',
  payload: binnen ? { currentA: cfg.stroomA } : { pause: true }
}
