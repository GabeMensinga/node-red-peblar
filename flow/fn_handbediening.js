// Handbediening vanuit VRM -> Peblar.
//
// De virtuele EVCS geeft op zijn eerste uitgang door wat VRM of de Remote Console
// aan de lader vraagt: starten/stoppen en een laadstroom. Dat vertalen we naar wat
// de peblar-write-node verwacht.
//
// Dit is het pad voor als JIJ aan de knop draait. Dynamic ESS loopt via de
// S2-instructies, een eigen functienode verderop.

const p = msg.payload

// De Virtual Device-node meldt een wijziging als { path, value } of als een object
// met de paden erin. Beide vormen afvangen, zodat dit blijft werken als de node
// van vorm verandert.
function lees (naam) {
  if (!p || typeof p !== 'object') return undefined
  if (p.path !== undefined) return String(p.path).endsWith(naam) ? p.value : undefined
  if (p[naam] !== undefined) return p[naam]
  if (p['/' + naam] !== undefined) return p['/' + naam]
  return undefined
}

const startStop = lees('StartStop')
const setCurrent = lees('SetCurrent')

if (startStop === undefined && setCurrent === undefined) return null // niets voor ons

// Stoppen wint van een stroomwaarde: staat StartStop op 0, dan pauzeren we,
// ongeacht welke stroom er verder is doorgegeven.
if (startStop !== undefined && Number(startStop) === 0) {
  node.status({ fill: 'blue', shape: 'ring', text: 'handbediening: pauze' })
  return { topic: 'handbediening', payload: { pause: true } }
}

if (setCurrent !== undefined) {
  const ampere = Number(setCurrent)
  node.status({ fill: 'blue', shape: 'dot', text: 'handbediening: ' + ampere + ' A' })
  return { topic: 'handbediening', payload: { currentA: ampere } }
}

// StartStop = 1 zonder stroomwaarde: laat de paal op zijn huidige limiet lopen,
// maar zorg dat hij in elk geval niet meer gepauzeerd staat.
node.status({ fill: 'blue', shape: 'dot', text: 'handbediening: start' })
return { topic: 'handbediening', payload: { currentA: 6 } }
