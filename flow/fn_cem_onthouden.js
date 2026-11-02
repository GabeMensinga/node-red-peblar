// Onthoudt met welke CEM we verbonden zijn.
//
// Elk S2-bericht van de transportlaag draagt een cemId (bij Dynamic ESS is dat
// "dynamic_ess"). We hebben die nodig om ongevraagd een modusbevestiging te kunnen
// sturen: zonder cemId weet de resourcemanager niet aan wie hij het moet melden.

const cemId = msg.payload && msg.payload.cemId
if (!cemId) return null

// Elk bericht van de CEM - een KeepAlive is er elke tien seconden een - telt als
// levensteken. De fail-safe van de schrijf-node gebruikt dit: Dynamic ESS herhaalt
// een ongewijzigd setpoint niet, dus stilte op de instructielijn zegt niets over de
// vraag of de energiemanager er nog is. Stilte HIER zegt dat wel.
flow.set('s2Hartslag', Date.now())

if (flow.get('cemId') !== cemId) {
  flow.set('cemId', cemId)
  node.status({ fill: 'green', shape: 'dot', text: cemId })
}
return null
