// Onthoudt met welke CEM we verbonden zijn.
//
// Elk S2-bericht van de transportlaag draagt een cemId (bij Dynamic ESS is dat
// "dynamic_ess"). We hebben die nodig om ongevraagd een modusbevestiging te kunnen
// sturen: zonder cemId weet de resourcemanager niet aan wie hij het moet melden.

const cemId = msg.payload && msg.payload.cemId
if (!cemId) return null

if (flow.get('cemId') !== cemId) {
  flow.set('cemId', cemId)
  node.status({ fill: 'green', shape: 'dot', text: cemId })
}
return null
