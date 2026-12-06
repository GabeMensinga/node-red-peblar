// S2-instructie van Dynamic ESS -> laadstroom voor de Peblar.
//
// De s2-ombc-node lost een instructie van de CEM (Dynamic ESS) op tot een
// bedrijfsmodus plus een factor binnen het vermogensbereik van die modus. Twee
// modi zijn er: "Standby/off" (0 W) en "Laden" (1380-3680 W per fase).
//
// Factor 0 = de onderkant van het bereik = 6 A, factor 1 = de bovenkant = 16 A.
// Een EV kan niet onder 6 A per fase laden; alles daaronder is pauzeren, en dat
// doet de modus Standby.

const FASESPANNING_V = __FASESPANNING_V__ // aanname; de Peblar meet de echte spanning,
// maar het bereik in de OMBC-beschrijving is hiermee gerekend en moet er consistent mee
// zijn. build.py vult dit en de twee grenzen hieronder in vanuit dezelfde bron.

const MIN_A = __MIN_A__
const MAX_A = __MAX_A__

// De modus-id's uit onze eigen systeembeschrijving. Hierop matchen in plaats van op
// het label: een OMBCInstruction draagt een operation_mode_id en een factor, en het
// label hoeft er niet bij te zitten. Voor een vaste modus als Standby stuurt de CEM
// factor 1.0 - lezen we dan alleen de factor, dan wordt 'uit' juist voluit laden.
// De vijf bedrijfsmodi, met per modus hoeveel fasen erbij horen en welk bereik.
// Wat hier staat MOET gelijk zijn aan de systeembeschrijving in de s2-ombc-config;
// build.py vult beide uit dezelfde bron, dus pas ze daar aan en niet hier.
const MODE_STANDBY = '__MODE_STANDBY__'
const MODE_LADEN = '__MODE_LADEN__'
const MODE_LADEN_MAX = '__MODE_LADEN_MAX__'
const MODE_LADEN_1F = '__MODE_LADEN_1F__'
const MODE_LADEN_1F_MAX = '__MODE_LADEN_1F_MAX__'

// fasen: hoeveel er gebruikt worden. vast: de factor zegt niets, het vermogen ligt vast.
const MODI = {}
MODI[MODE_LADEN] = { fasen: 3, vast: false }
MODI[MODE_LADEN_MAX] = { fasen: 3, vast: true }
MODI[MODE_LADEN_1F] = { fasen: 1, vast: false }
MODI[MODE_LADEN_1F_MAX] = { fasen: 1, vast: true }


// De s2-ombc-node stuurt twee soorten berichten op deze uitgang:
//   ModeInstruction - doe dit; payload { id, index, label, factor, commodityPower, values }
//   ModeRequest     - welke modus kun je waarmaken; daar antwoorden we (nog) niet op
// Alles wat geen instructie is laten we stil passeren: eerder gaf dat een
// waarschuwing "onbegrepen S2-instructie: {}" bij elk verzoek.
// Een ModeRequest is de vraag "in welke modus sta je nu?". Daar antwoorden we direct
// op, met de modus die de paal feitelijk draait. Wachten tot er iets verandert werkt
// niet: bij een herverbinding verandert er niets, en dan blijft de CEM wachten.
// Welke modus draait de paal nu, en op welke factor? De bevestigingsnode rekent dat uit
// na elke schrijfactie en legt het in de flow-context. Hier alleen oplezen: zouden we het
// opnieuw afleiden, dan geven twee nodes vroeg of laat een verschillend antwoord op
// dezelfde vraag van de CEM.
function huidigeMelding () {
  const limietMa = flow.get('peblarLimietMa')
  const laadt = typeof limietMa === 'number' && limietMa > 0
  const laatsteFactor = Number(flow.get('s2LaadFactor'))
  return {
    id: laadt ? (flow.get('s2LaadModus') || MODE_LADEN) : MODE_STANDBY,
    factor: laadt && Number.isFinite(laatsteFactor) ? laatsteFactor : 1
  }
}

if (msg.topic === 'ModeRequest') {
  const melding = huidigeMelding()
  node.status({
    fill: 'blue',
    shape: 'dot',
    text: 'gevraagd -> ' + (melding.id === MODE_STANDBY
      ? 'Standby/off'
      : 'Laden, factor ' + melding.factor)
  })
  return [null, { topic: 'ModeConfirmation', cemId: msg.cemId, payload: melding }]
}

if (msg.topic && msg.topic !== 'ModeInstruction') {
  node.status({ fill: 'grey', shape: 'ring', text: String(msg.topic) })
  return [null, null]
}

// Elke modus heeft zijn eigen stuurder, en wij zijn dat alleen in Automatisch.
// De gesprekken met de CEM lopen altijd door - een ModeRequest beantwoorden we
// hierboven ongeacht de modus - maar een INSTRUCTIE voeren we niet uit zolang
// VRM op Handmatig of Geplanned laden staat. Deden we dat wel, dan zette een
// Standby-instructie een handmatige of geplande laadsessie binnen seconden uit.
// Weten we de modus nog niet, vlak na een herstart, dan ook niets schrijven.
// In plaats van zwijgen melden we de modus die de paal feitelijk draait: dan
// weet de CEM waar hij aan toe is en blijft hij niet wachten op een bevestiging.
const MODE_AUTO = 1
const modeRuw = flow.get('evMode')
const mode = modeRuw === undefined || modeRuw === null ? null : Number(modeRuw)

if (mode !== MODE_AUTO) {
  node.status({
    fill: 'grey',
    shape: 'ring',
    text: mode === null ? 'wacht op de modus van de lader'
      : (mode === 2 ? 'Geplanned laden: tijdsblok stuurt' : 'Handmatig: jij stuurt')
  })
  return [null, msg.cemId
    ? { topic: 'ModeConfirmation', cemId: msg.cemId, payload: huidigeMelding() }
    : null]
}

const p = msg.payload || {}

// De node vertaalt de S2-velden al naar korte namen. De lange namen blijven staan
// als terugval, voor het geval een andere bron rechtstreeks een OMBCInstruction levert.
const modusId = String(p.id || p.operation_mode_id || p.operationModeId || '')
const label = String(p.label || p.diagnostic_label || p.operation_mode_label || '')
const factorRuw = p.factor !== undefined ? p.factor
  : (p.operation_mode_factor !== undefined ? p.operation_mode_factor : undefined)
const vermogenPerFaseW = p.power_per_phase_w !== undefined ? p.power_per_phase_w : p.watts_per_phase

let ampere

const modus = MODI[modusId]
let fasen = modus ? modus.fasen : 3

if (modusId === MODE_STANDBY || (modusId === '' && /standby|off|uit/i.test(label))) {
  ampere = 0
} else if (modus && modus.vast) {
  // Vaste modus: de factor zegt hier niets, het vermogen ligt vast op de bovengrens.
  ampere = MAX_A
} else if (typeof vermogenPerFaseW === 'number') {
  // Absoluut vermogen meegekregen: direct omrekenen.
  ampere = vermogenPerFaseW / FASESPANNING_V
} else if (typeof factorRuw === 'number') {
  const factor = Math.max(0, Math.min(1, factorRuw))
  ampere = MIN_A + factor * (MAX_A - MIN_A)
} else {
  // Onbegrepen instructie: niets doen is veiliger dan gokken. De fail-safe van de
  // schrijf-node vangt het af als er hierna lang niets meer binnenkomt.
  node.warn('onbegrepen S2-instructie, niets geschreven: ' + JSON.stringify(p).slice(0, 200))
  node.status({ fill: 'red', shape: 'ring', text: 'onbegrepen instructie' })
  return [null, null]
}

if (modusId !== '' && modusId !== MODE_STANDBY && !modus) {
  node.warn('onbekende modus-id ' + modusId + ' - behandeld als ' + Math.round(ampere * 10) / 10 +
    ' A. Klopt de systeembeschrijving in de s2-ombc-config nog met deze flow?')
}

const afgerond = Math.round(ampere * 10) / 10
node.status({
  fill: afgerond > 0 ? 'green' : 'grey',
  shape: 'dot',
  text: (label || 'instructie') + ' -> ' + afgerond + ' A op ' + fasen + ' fase(n)'
})

// Het verslag van de schrijf-node gaat terug naar de S2-kant als bevestiging:
// daar staat in of er echt geschreven is en wat de paal ervan maakte.
// Onthouden waar deze instructie vandaan kwam: de bevestigingsnode moet straks
// ModeConfirmation terugsturen met dezelfde modus-id en dezelfde cemId.
flow.set('s2Openstaand', { cemId: msg.cemId, id: modusId, label })

// Het aantal fasen gaat mee met de stroom. De schrijf-node zet ze in een PATCH,
// zodat de paal nooit even op de oude fasen met de nieuwe stroom staat.
const opdracht = afgerond > 0 ? { currentA: afgerond } : { pause: true }
// Bij pauzeren laten we de fasen met rust: een relais omzetten terwijl er toch niet
// geladen wordt levert alleen slijtage op.
if (afgerond > 0) opdracht.force1Phase = fasen === 1

return [{ topic: 'dess', payload: opdracht }, null]
