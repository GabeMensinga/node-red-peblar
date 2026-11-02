// Begrenzer: alles wat naar de paal gaat eerst langs de lastverdeling.
//
// Drie stuurders vragen om een laadstroom - handbediening, het tijdsblok en Dynamic
// ESS - en elk van hen weet niets van de hoofdzekering. Die kennis zit op een plek:
// hier. Zo hoeft geen van de drie aangepast te worden en is er maar een plaats waar
// de grens wordt gelegd.
//
// Binnen komt { topic, payload: { currentA } | { pause: true } } van een stuurder, of
// { topic: 'lastverdeling' } van de lastverdelingsnode zodra de ruimte verandert. Dat
// laatste is geen nieuwe vraag maar een seintje: de laatste vraag opnieuw doorrekenen.
//
// Het topic gaat ONGEWIJZIGD door. De schrijf-node onderscheidt handbediening van de
// rest (daar hoort geen fail-safe bij) en de bevestigingsnode herkent 'dess' om de
// energiemanager te kunnen antwoorden. Verlies je het topic, dan breken beide.

const MIN_A = 6
const MAX_A = 16

const topic = String(msg.topic || '')
const p = msg.payload || {}

// --- 1. Wat is de laatste vraag? -------------------------------------------------------

let vraag = flow.get('laadvraag') || null

if (topic === 'lastverdeling') {
  if (!vraag) {
    node.status({ fill: 'grey', shape: 'ring', text: 'nog geen laadvraag om bij te stellen' })
    return null
  }
} else {
  const pauze = p.pause === true
  const gevraagdA = pauze ? 0 : Number(p.currentA !== undefined ? p.currentA : p.currentMa / 1000)
  if (!pauze && !Number.isFinite(gevraagdA)) {
    node.warn('onbegrepen laadvraag van ' + (topic || 'onbekende bron') + ': ' +
      JSON.stringify(p).slice(0, 120))
    return null
  }
  vraag = { topic, gevraagdA, pauze }
  flow.set('laadvraag', vraag)
}

// --- 2. Klemmen -------------------------------------------------------------------------

// Zolang de lastverdeling nog niets heeft gemeten laten we de vraag ongemoeid. Klemmen
// op een waarde die we niet kennen is gokken, en de netmeter meldt zich binnen seconden.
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

node.status({
  fill: stroomA === 0 ? 'grey' : (geklemd ? 'yellow' : 'green'),
  shape: 'dot',
  text: (vraag.topic || 'vraag') + ': ' + (vraag.pauze ? 'pauze' : vraag.gevraagdA + ' A') +
    (geklemd ? ' -> ' + stroomA + ' A (zekering)' : '') +
    (maxA === null ? ' · nog geen netmeting' : '')
})

return {
  topic: vraag.topic,
  payload: stroomA > 0 ? { currentA: stroomA } : { pause: true }
}
