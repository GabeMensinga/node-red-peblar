// Begrenzer: alles wat naar de paal gaat komt hier langs.
//
// Rangorde, en die is bewust:
//   Automatisch     -> Dynamic ESS beslist.
//   Handmatig       -> jij beslist, met de fail-safe eronder.
//   Geplanned laden -> het tijdsblok beslist, met dezelfde fail-safe.
//
// Dynamic ESS gaat boven ons eigen laadalgoritme en boven onze fail-safes: hij kent het
// hele huis, de prijzen en de thuisbatterij, wij kennen alleen de paal.
//
// DE HOOFDZEKERING BEWAAKT DE PAAL ZELF. Deze node knijpt daar niets voor af, en dat is
// een bewuste keuze: de Peblar doet zijn lastverdeling op zijn eigen P1-aansluiting, in
// zijn eigen regellus, zonder Node-RED en zonder GX ertussen. Dat is sneller en blijft
// werken als deze flow stilvalt. Deed de flow het daarnaast nog eens, dan regelden er
// twee dingen op dezelfde grootheid en gingen ze elkaar achterna.
//
// Wat hier nog wel wordt begrensd is het bereik van de paal zelf: 6 A is het minimum
// waarop een auto kan laden en 16 A het maximum van deze 11 kW-paal.
//
// Binnen komt { topic, payload: { currentA } | { pause: true } } van een stuurder, of
// een 'hartslag': geen nieuwe vraag, maar een reden om de laatste opnieuw door te geven.
//
// Die hartslag houdt de fail-safe van de schrijf-node gerust. Zonder hem leest die
// stilte als een uitgevallen stuurder, terwijl stilte normaal is: zet je handmatig
// een stroom, dan komt er daarna niets meer, en het tijdsblok meldt zich alleen bij
// een wisseling. Eerder brak de fail-safe daardoor een lopende laadsessie af.
//
// Het topic gaat ONGEWIJZIGD door. De schrijf-node onderscheidt handbediening van de
// rest (daar hoort geen fail-safe bij) en de bevestigingsnode herkent 'dess' om de
// energiemanager te kunnen antwoorden. Verlies je het topic, dan breken beide.

const MIN_A = __MIN_A__
const MAX_A = __MAX_A__
const MODE_AUTO = 1
// De CEM stuurt elke 10 s een KeepAlive; 2 minuten stilte is een uitgevallen verbinding.
const CEM_STILTE_MS = 120000

const topic = String(msg.topic || '')
const p = msg.payload || {}

// --- 1. Wat is de laatste vraag? -------------------------------------------------------

let vraag = flow.get('laadvraag') || null

if (topic === 'hartslag') {
  // In Automatisch bepalen wij niets en schrijven we dus ook niets: een hartslag die de
  // laatst gelezen limiet terugstuurt kan een net gestarte laadsessie van Dynamic ESS
  // pauzeren (de lezing loopt achter op de schrijfactie). In plaats daarvan bedienen we
  // alleen de fail-safe-klok van de schrijf-node, op basis van het levensteken van de
  // energiemanager: is die verstomd, dan loopt de klok en valt de paal straks terug.
  if (Number(flow.get('evMode')) === MODE_AUTO) {
    const leeftijdMs = Date.now() - Number(flow.get('s2Hartslag') || 0)
    const levend = leeftijdMs < CEM_STILTE_MS
    node.status(levend
      ? { fill: 'grey', shape: 'ring', text: 'Automatisch: energiemanager stuurt' }
      : { fill: 'yellow', shape: 'ring', text: 'Automatisch: energiemanager stil, fail-safe loopt' })
    return { topic: 'hartslag', payload: { failSafe: levend ? 'disarm' : 'arm' } }
  }
  if (!vraag) {
    node.status({ fill: 'grey', shape: 'ring', text: 'nog geen laadvraag om door te geven' })
    return null
  }
  // In Handmatig en Geplanned laden valt de hartslag hierdoorheen: de laatste vraag
  // gaat opnieuw naar de paal en houdt zo de fail-safe gerust.
} else {
  const pauze = p.pause === true
  const gevraagdA = pauze ? 0 : Number(p.currentA !== undefined ? p.currentA : p.currentMa / 1000)
  if (!pauze && !Number.isFinite(gevraagdA)) {
    node.warn('onbegrepen laadvraag van ' + (topic || 'onbekende bron') + ': ' +
      JSON.stringify(p).slice(0, 120))
    return null
  }
  // Het aantal fasen hoort bij de vraag en gaat mee naar de schrijf-node. Zegt een
  // stuurder er niets over, dan laten we de fasen met rust in plaats van te gokken.
  vraag = { topic, gevraagdA, pauze }
  if (p.force1Phase !== undefined) vraag.force1Phase = Boolean(p.force1Phase)
  flow.set('laadvraag', vraag)
}

// --- 2. Binnen het bereik van de paal houden -------------------------------------------

let stroomA = vraag.pauze ? 0 : vraag.gevraagdA

// Onder de ondergrens kan een auto niet laden: dat is pauzeren, niet 'heel langzaam'.
if (stroomA > 0 && stroomA < MIN_A) stroomA = 0
if (stroomA > MAX_A) stroomA = MAX_A

node.status({
  fill: stroomA === 0 ? 'grey' : 'green',
  shape: 'dot',
  text: (vraag.topic || 'vraag') + ': ' + (vraag.pauze ? 'pauze' : vraag.gevraagdA + ' A') +
    (stroomA !== vraag.gevraagdA && !vraag.pauze ? ' -> ' + (stroomA === 0 ? 'pauze' : stroomA + ' A') : '')
})

const opdracht = stroomA > 0 ? { currentA: stroomA } : { pause: true }
if (stroomA > 0 && vraag.force1Phase !== undefined) opdracht.force1Phase = vraag.force1Phase

// Vastleggen wat we gevraagd hebben. De leesnode vergelijkt dat straks met de fasen
// waar werkelijk stroom over loopt: een paal die geen fasen kan wisselen negeert
// Force1Phase STILZWIJGEND, en dan laden we op driemaal het vermogen dat de
// energiemanager heeft ingepland zonder dat iets dat meldt.
flow.set('gevraagd1Fase', opdracht.force1Phase === undefined ? null : opdracht.force1Phase)

return { topic: vraag.topic, payload: opdracht }
