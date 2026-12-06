// Gepland laden: binnen het gekozen tijdsblok laden, erbuiten pauzeren.
//
// Dit is de uitvoering van de VRM-modus "Geplanned laden". Een virtueel EV-apparaat
// heeft geen paden om een schema in op te slaan - bij een echte Victron-lader zit dat
// in de lader zelf - dus zonder deze node doet die modus niets.
//
// Elke modus heeft zijn eigen stuurder, en ze blijven van elkaar af:
//   Automatisch     -> Dynamic ESS, via de S2-instructies
//   Geplanned laden -> deze node
//   Handmatig       -> de start/stop-knop in VRM
//
// Invoer:
//   - topic 'tik'          de inject van elke minuut: nu beslissen
//   - een getal 0/1/2      een tijdsblok uit PRESETS (schakelaar of knop)
//   - { actief: false }    venster uitzetten
//   - { van, tot, stroomA} handmatig instellen

// De tijdsblokken, in dezelfde volgorde als de opties van de virtuele schakelaar en
// de knoppen hiernaast. Pas je ze aan, houd die drie dan gelijk.
const PRESETS = [
  { van: '23:00', tot: '07:00' },
  { van: '00:00', tot: '06:00' },
  { van: '22:00', tot: '06:00' }
]

// Bovengrens van de paal; build.py vult hem in vanuit dezelfde bron als de begrenzer.
const MAX_A = __MAX_A__

const STANDAARD = { van: '23:00', tot: '07:00', actief: false, stroomA: MAX_A }
const MODE_AUTO = 1
const MODE_INGEPLAND = 2

const cfg = Object.assign({}, STANDAARD, flow.get('venster') || {})
// Tweede uitgang: de keuze wegschrijven. Flowcontext leeft alleen in geheugen, dus
// zonder dit staat na een herstart van Node-RED weer het standaardblok ingesteld,
// terwijl de schakelaar in VRM nog jouw keuze toont.
let bewaren = false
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
    if (p.stroomA !== undefined) {
      // Alleen overnemen wat een laadstroom KAN zijn. Deze instelling wordt bewaard -
      // in de flowcontext en in venster.json - dus een vertypte waarde als "16 A" zou
      // hier als NaN blijven staan en gepland laden voorgoed stilzetten.
      const a = Number(p.stroomA)
      if (!Number.isFinite(a) || a < 0 || a > MAX_A) {
        node.warn('onbruikbare laadstroom voor het venster: ' + JSON.stringify(p.stroomA) +
          ' (0-' + MAX_A + ' A verwacht); de vorige waarde van ' + cfg.stroomA + ' A blijft staan')
      } else {
        cfg.stroomA = a
        instelling = true
      }
    }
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
  bewaren = true
}

// --- 2. Beslissen ----------------------------------------------------------------------

// De handbedieningsnode houdt de VRM-modus bij. Is die nog niet langsgekomen -
// bijvoorbeeld vlak na een herstart van Node-RED - dan weten we hem niet, en vallen
// we terug op de aan/uit-stand van dit blok zelf.
const modeRuw = flow.get('evMode')
const mode = modeRuw === undefined || modeRuw === null ? null : Number(modeRuw)

// Weten we de modus niet, dan doen we NIETS. Vlak na een herstart van Node-RED is
// de flowcontext leeg en heeft de leesnode zijn eerste waarde nog niet gemeld; grijpen
// we dan toch in, dan pauzeren we een laadsessie die iemand handmatig gestart heeft.
// Dat is een keer gebeurd. De leesnode meldt zich binnen seconden.
if (mode === null) {
  node.status({ fill: 'grey', shape: 'ring', text: 'wacht op de modus van de lader' })
  return [null, bewaren ? { payload: cfg } : null]
}

if (mode !== MODE_INGEPLAND) {
  node.status({
    fill: 'grey',
    shape: 'ring',
    text: mode === MODE_AUTO ? 'Automatisch: energiemanager stuurt' : 'Handmatig: jij stuurt'
  })
  return [null, bewaren ? { payload: cfg } : null]
}

if (!cfg.actief) {
  node.status({ fill: 'grey', shape: 'ring', text: 'geen tijdsblok gekozen' })
  return [null, bewaren ? { payload: cfg } : null]
}

function minuten (hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm).trim())
  if (!m) return null
  const uur = Number(m[1])
  const min = Number(m[2])
  // '25:99' past op het patroon maar bestaat niet als tijdstip; zonder deze controle
  // levert het een getal op dat nooit met de klok overeenkomt en staat het blok stil.
  if (uur > 23 || min > 59) return null
  return uur * 60 + min
}

const van = minuten(cfg.van)
const tot = minuten(cfg.tot)
if (van === null || tot === null) {
  node.warn('venster heeft een onbegrepen tijd: ' + cfg.van + ' - ' + cfg.tot)
  node.status({ fill: 'red', shape: 'ring', text: 'ongeldige tijd' })
  return [null, bewaren ? { payload: cfg } : null]
}

const nu = new Date()
const nuMin = nu.getHours() * 60 + nu.getMinutes()

// Een venster dat over middernacht heen loopt (23:00-07:00) is binnen zodra je
// NA de start zit OF VOOR het einde; een gewoon venster vraagt allebei.
const binnen = van <= tot
  ? (nuMin >= van && nuMin < tot)
  : (nuMin >= van || nuMin < tot)

// Normaal alleen schrijven als het besluit verandert - dat scheelt een bericht per
// minuut. Maar ook schrijven als de PAAL iets anders doet dan we besloten: zet iemand
// hem tussendoor aan, dan zetten we hem binnen een minuut weer uit. Alleen op de
// aan/uit-as corrigeren, niet op de exacte stroom; die mag iemand fijnregelen.
const vorig = flow.get('vensterBinnen')
const limietMa = flow.get('peblarLimietMa')
const paalLaadt = typeof limietMa === 'number' ? limietMa > 0 : null
const wijktAf = paalLaadt !== null && paalLaadt !== binnen

flow.set('vensterBinnen', binnen)
node.status({
  fill: binnen ? 'green' : 'grey',
  shape: 'dot',
  text: (binnen ? 'binnen blok, ' + cfg.stroomA + ' A' : 'buiten blok, pauze') +
    ' (' + cfg.van + '-' + cfg.tot + ')' + (wijktAf ? ' · corrigeert' : '')
})
const opslaan = bewaren ? { payload: cfg } : null
if (vorig === binnen && !wijktAf) return [null, opslaan]

return [
  { topic: 'venster', payload: binnen ? { currentA: cfg.stroomA } : { pause: true } },
  opslaan
]
