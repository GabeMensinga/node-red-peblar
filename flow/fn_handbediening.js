// Handbediening vanuit VRM -> Peblar.
//
// De virtuele lader geeft op zijn eerste uitgang door wat VRM, de Remote Console of
// het schermpje aan de lader vraagt. Vorm: { topic: '/SetCurrent', payload: 16 }.
// Alleen echte wijzigingen van buitenaf komen hier langs - wat onze eigen metingen
// terugschrijven wordt als 'local' herkend en niet doorgestuurd.
//
// Schrijfbare paden: Mode, StartStop, AutoStart, EnableDisplay, SetCurrent,
// MinCurrent, MaxCurrent. Wij doen iets met de eerste drie; de rest negeren we.

const MODE_HANDMATIG = 0
const MODE_AUTO = 1
const MODE_INGEPLAND = 2

const pad = String(msg.topic || '').replace(/^\//, '')
const waarde = msg.payload

// De laatst bekende stand onthouden: een los SetCurrent-bericht zegt niets over
// start/stop, en andersom.
const stand = context.get('stand') || { mode: MODE_HANDMATIG, startStop: 0, setCurrent: 6 }
const vorigeModus = stand.mode

switch (pad) {
  case 'Mode': stand.mode = Number(waarde); break
  case 'StartStop': stand.startStop = Number(waarde); break
  case 'SetCurrent': stand.setCurrent = Number(waarde); break
  default: return null // AutoStart, EnableDisplay, Min/MaxCurrent: niets mee te doen
}
context.set('stand', stand)

// De modus die de leesnode 'VRM-modus lezen' bijhoudt is leidend: die kent hem ook
// na een herstart, terwijl wij hem alleen horen als hij verandert. Zolang die node
// nog niets heeft gemeld vallen we terug op wat we zelf gezien hebben.
//
// Behalve bij dit bericht zelf: een moduswissel komt hier eerder binnen dan de leesnode
// hem meldt, en dan zou de oude modus winnen. We schrijven evMode hier niet, dat doet
// 'Modus onthouden' (die tikt het tijdsblok alleen aan bij een verschil).
if (pad !== 'Mode') {
  const uitLezing = flow.get('evMode')
  if (uitLezing === undefined || uitLezing === null) flow.set('evMode', stand.mode)
  else stand.mode = Number(uitLezing)
} else if (stand.mode !== vorigeModus) {
  // De laatste vraag hoort bij de vorige stuurder; anders zendt de hartslag hem nog
  // eens (bijv. een oude 'dess'-stroom in Handmatig).
  flow.set('laadvraag', null)
}

// Elke modus heeft zijn eigen stuurder. Alleen in Handmatig zijn wij het.
//   Automatisch    -> Dynamic ESS, via de S2-instructies
//   Geplanned laden -> de vensternode
// Twee bronnen die om de beurt een andere stroom schrijven levert een paal op die
// blijft schakelen, dus hier stoppen zodra we niet aan de beurt zijn.
if (stand.mode === MODE_AUTO) {
  node.status({ fill: 'grey', shape: 'ring', text: 'Automatisch: energiemanager stuurt' })
  return null
}
if (stand.mode === MODE_INGEPLAND) {
  node.status({ fill: 'grey', shape: 'ring', text: 'Geplanned laden: tijdsblok stuurt' })
  return null
}

const label = 'handmatig'

if (stand.startStop === 0) {
  node.status({ fill: 'blue', shape: 'ring', text: label + ': pauze' })
  return { topic: 'handbediening', payload: { pause: true } }
}

node.status({ fill: 'blue', shape: 'dot', text: label + ': ' + stand.setCurrent + ' A' })
return { topic: 'handbediening', payload: { currentA: stand.setCurrent } }
