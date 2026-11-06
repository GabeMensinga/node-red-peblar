// Begrenzer: alles wat naar de paal gaat komt hier langs.
//
// Rangorde, en die is bewust:
//   Automatisch     -> Dynamic ESS beslist, binnen de hoofdzekering.
//   Handmatig       -> jij beslist, binnen de lastverdeling en met de fail-safe.
//   Geplanned laden -> het tijdsblok beslist, met dezelfde twee vangnetten.
//
// Dynamic ESS gaat boven ons eigen laadalgoritme en boven onze fail-safes: hij kent het
// hele huis, de prijzen en de thuisbatterij, wij kennen alleen de paal. Maar de
// hoofdzekering gaat boven alles, ook boven Dynamic ESS.
//
// Dat laatste is een correctie op hoe dit eerder werkte. De gedachte was dat klemmen in
// Automatisch de planning van Dynamic ESS scheef trekt, omdat hij dan rekent met
// vermogen dat hij nooit krijgt. Die aanname bleek te duur. Dynamic ESS bewaakt de
// hoofdzekering namelijk helemaal niet: zijn GridImportLimit is invoer voor de PLANNING
// en geen live regeling, en de ingangsstroomlimiet van de omvormers knijpt alleen het
// accu-laden af, niet een verbruiker als de auto. Met de auto op 11 kW en wat
// huisverbruik erbij liep de zwaarste fase minutenlang tot ~30 A op een 25 A-aansluiting.
// Er stond dus niets tussen.
//
// Afknijpen is bovendien minder schadelijk dan gedacht: we sturen elke tien seconden een
// PowerMeasurement naar de energiemanager, dus die ziet wat de auto werkelijk trekt en
// kan zijn planning daar zelf op bijstellen.
//
// Binnen komt { topic, payload: { currentA } | { pause: true } } van een stuurder, of
// een seintje dat geen nieuwe vraag is maar een reden om de laatste opnieuw door te
// geven: 'lastverdeling' als de ruimte op de zekering verandert, en 'hartslag' elke
// paar minuten.
//
// Die hartslag houdt de fail-safe van de schrijf-node gerust. Zonder hem leest die
// stilte als een uitgevallen stuurder, terwijl stilte normaal is: zet je handmatig
// een stroom, dan komt er daarna niets meer, en het tijdsblok meldt zich alleen bij
// een wisseling. Eerder brak de fail-safe daardoor een lopende laadsessie af.
//
// Het topic gaat ONGEWIJZIGD door. De schrijf-node onderscheidt handbediening van de
// rest (daar hoort geen fail-safe bij) en de bevestigingsnode herkent 'dess' om de
// energiemanager te kunnen antwoorden. Verlies je het topic, dan breken beide.

const MIN_A = 6
const MAX_A = 16
const MODE_AUTO = 1

const topic = String(msg.topic || '')
const p = msg.payload || {}

// --- 1. Wat is de laatste vraag? -------------------------------------------------------

let vraag = flow.get('laadvraag') || null

if (topic === 'lastverdeling' || topic === 'hartslag') {
  if (!vraag) {
    node.status({ fill: 'grey', shape: 'ring', text: 'nog geen laadvraag om bij te stellen' })
    return null
  }
  // In Automatisch bepalen wij niets. Op een hartslag melden we alleen de stand
  // waarop de paal al staat, met het topic van de energiemanager. Dat verandert niets
  // - het is per definitie geen nieuwe waarde - maar het zet de fail-safe stil.
  //
  // Zonder dat zou een klok die nog liep van voor het omschakelen alsnog aflopen en
  // een laadsessie van Dynamic ESS afbreken. Precies wat niet mag.
  //
  // Een seintje van de lastverdeling valt hier BEWUST doorheen naar het klemmen: ook in
  // Automatisch moet een krimpende ruimte op de zekering de lopende laadvraag opnieuw
  // door de begrenzer halen. Alleen de hartslag stopt hier.
  if (topic === 'hartslag' && Number(flow.get('evMode')) === MODE_AUTO) {
    node.status({ fill: 'grey', shape: 'ring', text: 'Automatisch: energiemanager stuurt' })
    const limietMa = Number(flow.get('peblarLimietMa'))
    if (!Number.isFinite(limietMa)) return null
    return { topic: 'dess', payload: limietMa > 0 ? { currentMa: limietMa } : { pause: true } }
  }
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

// --- 2. Klemmen -------------------------------------------------------------------------

// Zolang de lastverdeling nog niets heeft gemeten laten we de vraag ongemoeid. Klemmen
// op een waarde die we niet kennen is gokken, en de netmeter meldt zich binnen seconden.
// Is er wel een meting, dan geldt die grens in ELKE modus, ook in Automatisch: een
// hoofdzekering is geen voorkeur waar een energiemanager overheen mag.
const stuurtDess = Number(flow.get('evMode')) === MODE_AUTO
const maxRuwA = flow.get('lastMaxA')
const maxA = Number.isFinite(Number(maxRuwA)) ? Number(maxRuwA) : null

let stroomA = vraag.pauze ? 0 : vraag.gevraagdA
let geklemd = false

if (!vraag.pauze && maxA !== null && stroomA > maxA) {
  stroomA = maxA
  geklemd = true
}

// Onder de ondergrens kan een auto niet laden: dat is pauzeren, niet 'heel langzaam'.
if (stroomA > 0 && stroomA < MIN_A) stroomA = 0
if (stroomA > MAX_A) stroomA = MAX_A

// Knijpen we de energiemanager af, dan hoort dat in het log te staan - maar alleen bij
// de omslag, niet elke vijf seconden. Zonder deze regel zou je in VRM een lagere
// laadstroom zien dan Dynamic ESS vroeg, zonder dat ergens staat waarom.
const klemtDess = stuurtDess && geklemd
if (klemtDess !== Boolean(flow.get('klemdeDess'))) {
  flow.set('klemdeDess', klemtDess)
  if (klemtDess) {
    node.warn('hoofdzekering gaat voor: vraag van de energiemanager van ' + vraag.gevraagdA +
      ' A teruggebracht naar ' + stroomA + ' A')
  } else {
    node.warn('ruimte op de hoofdzekering is terug; de energiemanager stuurt weer onbeperkt')
  }
}

node.status({
  fill: stroomA === 0 ? 'grey' : (geklemd ? 'yellow' : 'green'),
  shape: 'dot',
  text: (vraag.topic || 'vraag') + ': ' + (vraag.pauze ? 'pauze' : vraag.gevraagdA + ' A') +
    (geklemd ? ' -> ' + stroomA + ' A (zekering)' : '') +
    (stuurtDess ? ' · Automatisch, niet geklemd' : (maxA === null ? ' · nog geen netmeting' : ''))
})

const opdracht = stroomA > 0 ? { currentA: stroomA } : { pause: true }
if (stroomA > 0 && vraag.force1Phase !== undefined) opdracht.force1Phase = vraag.force1Phase

// Vastleggen wat we gevraagd hebben. De leesnode vergelijkt dat straks met de fasen
// waar werkelijk stroom over loopt: een paal die geen fasen kan wisselen negeert
// Force1Phase STILZWIJGEND, en dan laden we op driemaal het vermogen dat de
// energiemanager heeft ingepland zonder dat iets dat meldt.
flow.set('gevraagd1Fase', opdracht.force1Phase === undefined ? null : opdracht.force1Phase)

return { topic: vraag.topic, payload: opdracht }
