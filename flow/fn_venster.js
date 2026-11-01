// Laadvenster: binnen het venster laden, erbuiten pauzeren.
//
// Tijdelijk bedoeld. Zodra Dynamic ESS jouw paal aanstuurt is dit overbodig en zelfs
// tegenwerkend: DESS plant zelf de goedkoopste uren richting de 'klaar om'-tijd in VRM.
// Daarom houdt deze node zich stil zodra de lader in VRM op Auto staat.
//
// Invoer:
//   - topic 'tik'          de inject van elke minuut: nu beslissen
//   - een getal 0/1/2      een venster uit PRESETS (jouw schakelaar en knoppen)
//   - { actief: false }    venster uitzetten
//   - { van, tot, stroomA} handmatig instellen

// Dezelfde volgorde als de opties van de virtuele schakelaar 'EV Laden venster' en de
// drie inject-knoppen in de tab 'Peblar venster'. Wijzig je ze daar, wijzig ze dan hier.
const PRESETS = [
  { van: '23:00', tot: '07:00' },
  { van: '00:00', tot: '06:00' },
  { van: '22:00', tot: '06:00' }
]

const STANDAARD = { van: '23:00', tot: '07:00', actief: false, stroomA: 16 }
const MODE_AUTO = 1

const cfg = Object.assign({}, STANDAARD, flow.get('venster') || {})
const p = msg.payload
const topic = String(msg.topic || '').toLowerCase()

// --- 1. Instelling of tik? ------------------------------------------------------------

let instelling = false

// Een kaal getal dat geen geldige vensterindex is, is de tijdstempel van de
// minuut-tik (de inject stuurt een datum). Zo blijft dit werken ook als de topic
// onderweg verdwijnt - wat gebeurt als 'topic' niet in de props van de inject staat.
const isTik = topic === 'tik' ||
  (typeof p === 'number' && !(Number.isInteger(p) && p >= 0 && p < PRESETS.length))

if (!isTik) {
  if (typeof p === 'number' && Number.isInteger(p) && p >= 0 && p < PRESETS.length) {
    // Een keuze uit de schakelaar of een van de knoppen: venster kiezen en aanzetten.
    cfg.van = PRESETS[p].van
    cfg.tot = PRESETS[p].tot
    cfg.actief = true
    instelling = true
  } else if (typeof p === 'boolean') {
    cfg.actief = p
    instelling = true
  } else if (p && typeof p === 'object') {
    if (p.van !== undefined) { cfg.van = String(p.van); instelling = true }
    if (p.tot !== undefined) { cfg.tot = String(p.tot); instelling = true }
    if (p.actief !== undefined) { cfg.actief = Boolean(p.actief); instelling = true }
    if (p.stroomA !== undefined) { cfg.stroomA = Number(p.stroomA); instelling = true }
    if (p.venster !== undefined && Number.isInteger(Number(p.venster))) {
      const i = Number(p.venster)
      if (PRESETS[i]) { cfg.van = PRESETS[i].van; cfg.tot = PRESETS[i].tot; cfg.actief = true; instelling = true }
    }
  }

  if (!instelling) {
    node.warn('onbegrepen venster-invoer: topic=' + JSON.stringify(msg.topic) + ' payload=' + JSON.stringify(p).slice(0, 120))
    return null
  }

  flow.set('venster', cfg)
  // Bij een nieuwe instelling meteen opnieuw beslissen in plaats van tot de volgende
  // tik wachten: je drukt op een knop omdat je nu iets wilt.
  flow.set('vensterBinnen', null)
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
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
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
