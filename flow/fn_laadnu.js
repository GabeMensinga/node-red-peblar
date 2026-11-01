// "Laad nu" aan- of uitzetten via de VRM-vlag van Dynamic ESS.
//
// De instelling /Settings/DynamicEss/EvcsVrmFlags is een JSON-tekst met het
// device-instance als sleutel en een bitvlag als waarde:
//
//   {}            niets aan de hand
//   {"100": 1}    CHARGE_NOW voor lader 100
//
// Staat CHARGE_NOW aan, dan zet DESS zijn eigen vermogensdoel op maximaal, kiest
// daarmee de modus Laden met factor 1.0 en stuurt dat als OMBC-instructie naar onze
// resourcemanager. Dus: wel via de hele S2-keten, maar zonder prijsoverweging.
// De noodteller (EVEmergencyStart) wordt erdoor geannuleerd.
//
// Invoer: { instance: 100, aan: true|false }

const CHARGE_NOW = 1

const p = msg.payload || {}
const instance = Number(p.instance)
const aan = Boolean(p.aan)

if (!Number.isInteger(instance)) {
  node.warn('geen geldig device-instance meegegeven: ' + JSON.stringify(p))
  return null
}

// Bestaande vlaggen van andere laders laten staan; alleen die van ons aanpassen.
let vlaggen = {}
const vorige = flow.get('evcsVrmFlags')
if (vorige && typeof vorige === 'object') vlaggen = Object.assign({}, vorige)

if (aan) vlaggen[String(instance)] = CHARGE_NOW
else delete vlaggen[String(instance)]

flow.set('evcsVrmFlags', vlaggen)

node.status({
  fill: aan ? 'yellow' : 'grey',
  shape: 'dot',
  text: aan ? 'laad nu AAN (lader ' + instance + ')' : 'laad nu uit'
})

// Tussen enkele aanhalingstekens, want de exec-node plakt dit achter het commando
// en de shell zou de dubbele aanhalingstekens van de JSON anders opeten: dan komt
// {100:1} aan in plaats van {"100": 1}, en dat is geen geldige JSON voor DESS.
// In de JSON zelf komen geen enkele aanhalingstekens voor, dus dit is veilig.
return { payload: "'" + JSON.stringify(vlaggen) + "'" }
