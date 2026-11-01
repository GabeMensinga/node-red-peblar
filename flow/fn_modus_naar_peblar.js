// S2-instructie van Dynamic ESS -> laadstroom voor de Peblar.
//
// De s2-ombc-node lost een instructie van de CEM (Dynamic ESS) op tot een
// bedrijfsmodus plus een factor binnen het vermogensbereik van die modus. Twee
// modi zijn er: "Standby/off" (0 W) en "Laden" (1380-3680 W per fase).
//
// Factor 0 = de onderkant van het bereik = 6 A, factor 1 = de bovenkant = 16 A.
// Een EV kan niet onder 6 A per fase laden; alles daaronder is pauzeren, en dat
// doet de modus Standby.

const FASESPANNING_V = 230 // aanname; de Peblar meet de echte spanning, maar het
// bereik in de OMBC-beschrijving is hiermee gerekend en moet er consistent mee zijn.

const MIN_A = 6
const MAX_A = 16

// De modus-id's uit onze eigen systeembeschrijving. Hierop matchen in plaats van op
// het label: een OMBCInstruction draagt een operation_mode_id en een factor, en het
// label hoeft er niet bij te zitten. Voor een vaste modus als Standby stuurt de CEM
// factor 1.0 - lezen we dan alleen de factor, dan wordt 'uit' juist voluit laden.
const MODE_STANDBY = '__MODE_STANDBY__'
const MODE_LADEN = '__MODE_LADEN__'

const p = msg.payload || {}

const modusId = String(p.operation_mode_id || p.operationModeId || p.mode_id || '')
const label = String(p.diagnostic_label || p.operation_mode_label || p.label || '')
const factorRuw = p.operation_mode_factor !== undefined ? p.operation_mode_factor : p.factor
const vermogenPerFaseW = p.power_per_phase_w !== undefined ? p.power_per_phase_w : p.watts_per_phase

let ampere

if (modusId === MODE_STANDBY || (modusId === '' && /standby|off|uit/i.test(label))) {
  ampere = 0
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
  return null
}

if (modusId !== '' && modusId !== MODE_STANDBY && modusId !== MODE_LADEN) {
  node.warn('onbekende modus-id ' + modusId + ' - behandeld als ' + Math.round(ampere * 10) / 10 +
    ' A. Klopt de systeembeschrijving in de s2-ombc-config nog met deze flow?')
}

const afgerond = Math.round(ampere * 10) / 10
node.status({
  fill: afgerond > 0 ? 'green' : 'grey',
  shape: 'dot',
  text: (label || 'instructie') + ' -> ' + afgerond + ' A'
})

// Het verslag van de schrijf-node gaat terug naar de S2-kant als bevestiging:
// daar staat in of er echt geschreven is en wat de paal ervan maakte.
return { topic: 'dess', payload: afgerond > 0 ? { currentA: afgerond } : { pause: true } }
