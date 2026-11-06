// Lastverdeling: de hoofdzekering bewaken en de laadstroom daarop afstemmen.
//
// De Peblar kent zijn eigen lastverdeling alleen als vaste instelling in de
// webinterface - niet dynamisch bij te sturen. Daarom doen we het hier: we meten
// wat er door de hoofdzekering gaat en geven de laadstroom de ruimte die overblijft.
//
// We regelen op de NETSTROOM, niet op het berekende huisverbruik. Dat is precies
// wat de zekering ziet: springt de thuisbatterij bij of levert de PV, dan loopt die
// stroom niet door de hoofdzekering en hoeft de auto niet terug. Een regelaar op
// netstroom klopt daardoor altijd, ongeacht wat de rest van de installatie doet.
//
// Dit geldt in ELKE modus, ook in Automatisch. Dynamic ESS bepaalt daar wel hoeveel
// er geladen wordt, maar niet of dat door de hoofdzekering past: zijn GridImportLimit
// is invoer voor de planning en geen live regeling. Wat hier uit komt is daarom een
// bovengrens waar ook de energiemanager zich aan houdt.
//
// Invoer: de drie fasestromen van de netmeter, elk met de naam van zijn node als
// topic ("Net L1 (A)" enzovoort). Uitvoer: een seintje aan de begrenzer zodra de
// ruimte verandert; die rekent de lopende laadvraag dan opnieuw door.

// --- Instellingen van deze installatie ------------------------------------------------
const ZEKERING_A = 25      // hoofdzekering per fase
const MARGE_A = 2          // reserve voor meetvertraging en aanloopstromen
const MIN_A = 6            // een EV kan niet onder 6 A per fase laden
const MAX_A = 16           // 11 kW Peblar

// Hoe snel mag de laadstroom omhoog? Omlaag gaat altijd in een keer - dat is de
// veiligheidskant. Omhoog in stapjes, zodat de regelaar niet over zijn doel schiet
// als een andere verbruiker net uitschakelt.
const STAP_OMHOOG_A = 2
const INTERVAL_MS = 5000   // niet vaker rekenen dan dit, hoe snel de meter ook stuurt

// De Peblar mag van zichzelf hooguit 3 keer per 10 minuten pauzeren (relaisbescherming),
// dus pauzeren we pas als er echt langere tijd geen ruimte is. Een korte piek mag een
// smeltzekering hebben: een 25 A gG-zekering houdt 36 A ruim een uur uit.
const PAUZE_NA_S = 60      // zo lang te weinig ruimte voordat we echt pauzeren
const MIN_PAUZE_S = 120    // en zo lang blijft die pauze staan, ook als er weer ruimte is

// --- Meting binnenhalen ---------------------------------------------------------------

const fasen = context.get('fasen') || {}
const topic = String(msg.topic || '')
const fase = /L([123])/.exec(topic)

if (!fase) {
  node.warn('netmeting zonder herkenbare fase in het topic: ' + JSON.stringify(msg.topic) +
    ' - noem de drie meter-nodes "Net L1 (A)", "Net L2 (A)" en "Net L3 (A)"')
  return null
}

const waarde = Number(msg.payload)
if (!Number.isFinite(waarde)) return null

fasen['L' + fase[1]] = waarde
context.set('fasen', fasen)

if (fasen.L1 === undefined || fasen.L2 === undefined || fasen.L3 === undefined) {
  node.status({ fill: 'grey', shape: 'ring', text: 'wacht op alle drie de fasen' })
  return null
}

const nu = Date.now()
const vorigeBerekening = context.get('berekendOp') || 0
if (nu - vorigeBerekening < INTERVAL_MS) return null
context.set('berekendOp', nu)

// --- Ruimte uitrekenen ----------------------------------------------------------------

// Teruglevering (negatieve stroom) belast de zekering ook, maar de andere kant op;
// voor de ruimte die de auto krijgt telt alleen de afname.
const zwaarsteFaseA = Math.max(fasen.L1, fasen.L2, fasen.L3)
const ruimteA = ZEKERING_A - MARGE_A - zwaarsteFaseA

// Wat de auto NU werkelijk trekt is het ankerpunt: tel daar de ruimte bij op en je
// hebt de stroom waarbij de zwaarste fase precies op de grens uitkomt. De ingestelde
// limiet gebruiken mag niet - trekt de auto minder dan de limiet, dan zou de regelaar
// ruimte zien die er niet is.
const ladenA = Number(flow.get('peblarStroomA')) || 0
const vorigeMaxA = Number(flow.get('lastMaxA'))
const vorige = Number.isFinite(vorigeMaxA) ? vorigeMaxA : MAX_A

let doelA = ladenA + ruimteA
if (doelA > vorige + STAP_OMHOOG_A) doelA = vorige + STAP_OMHOOG_A
doelA = Math.floor(Math.min(doelA, MAX_A))

// --- Pauzeren en hervatten met vertraging ----------------------------------------------

let teKrap = doelA < MIN_A
const sinds = context.get('sindsTeKrap') || null

if (teKrap && sinds === null) context.set('sindsTeKrap', nu)
if (!teKrap) context.set('sindsTeKrap', null)

if (teKrap) {
  const duurS = (nu - (sinds === null ? nu : sinds)) / 1000
  if (duurS < PAUZE_NA_S) {
    // Nog niet lang genoeg krap: op de ondergrens blijven in plaats van pauzeren.
    doelA = MIN_A
    teKrap = false
  }
}

if (teKrap) {
  doelA = 0
  context.set('pauzeSinds', context.get('pauzeSinds') || nu)
} else if (context.get('pauzeSinds')) {
  // Weer ruimte, maar niet meteen terug aan: een pauze duurt minimaal MIN_PAUZE_S.
  // Anders schakelt de paal bij wisselend verbruik heen en weer en is de limiet van
  // drie pauzes per tien minuten zo verbruikt.
  const gepauzeerdS = (nu - context.get('pauzeSinds')) / 1000
  if (gepauzeerdS < MIN_PAUZE_S) doelA = 0
  else context.set('pauzeSinds', null)
}

// --- Doorgeven -------------------------------------------------------------------------

flow.set('lastMaxA', doelA)

node.status({
  fill: doelA === 0 ? 'red' : (doelA < MAX_A ? 'yellow' : 'green'),
  shape: 'dot',
  text: 'zwaarste fase ' + Math.round(zwaarsteFaseA * 10) / 10 + ' A van ' + ZEKERING_A +
    ' · ruimte voor ' + doelA + ' A'
})

// Alleen een seintje geven als de ruimte echt verandert: anders stuurt de begrenzer
// elke vijf seconden dezelfde waarde naar de paal.
if (doelA === vorige) return null

return { topic: 'lastverdeling', payload: { maxA: doelA, zwaarsteFaseA } }
