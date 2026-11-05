// Terugkoppeling van de Peblar -> S2.
//
// De schrijf-node levert een verslag: is er geschreven, wat was het doel, wat was
// de vorige waarde, en waarom er eventueel niets gebeurde (drempel, pauzelimiet,
// dry-run). Dat is precies wat je wilt weten voordat je tegen de CEM zegt dat een
// instructie is uitgevoerd.
//
// Zolang de schrijf-node in dry-run staat, melden we dat expliciet: dan is er niets
// naar de paal gegaan en zou "uitgevoerd" een leugen zijn.

const r = msg.payload || {}

const uitgevoerd = Boolean(r.written)
const reden = r.reason || ''
// `reason` is leesbare tekst en volgt de taal van Node-RED; `reasonCode` is de vaste
// aanduiding. Beslissen doen we op de code, zodat dit niet omvalt als de node in een
// andere taal draait.
const redenCode = r.reasonCode || ''

node.status({
  fill: uitgevoerd ? 'green' : (r.dryRun ? 'blue' : 'yellow'),
  shape: uitgevoerd ? 'dot' : 'ring',
  text: (r.dryRun ? 'dry-run: ' : '') + (r.targetMa !== undefined ? r.targetMa + ' mA' : '') + (reden ? ' · ' + reden : '')
})

// Kwam deze schrijfactie uit een S2-instructie, dan hoort de CEM te horen dat de
// modus nu echt actief is. Zonder die ModeConfirmation blijft hij wachten en denkt
// hij dat zijn instructie niet is uitgevoerd.
//
// Alleen bevestigen als er echt iets gebeurd is: in dry-run hebben we niets gedaan,
// en dan zou bevestigen een leugen zijn. Een schrijfactie die is overgeslagen omdat
// de paal al op die waarde stond telt wel: de modus is dan immers actief.
let bevestiging = null
const openstaand = flow.get('s2Openstaand')
if (msg.topic === 'dess' && openstaand && !r.dryRun && (uitgevoerd || redenCode === 'belowThreshold')) {
  bevestiging = {
    topic: 'ModeConfirmation',
    cemId: openstaand.cemId,
    payload: { confirmedOperationModeId: openstaand.id }
  }
  // Onthouden WELKE laadmodus het was. Er zijn er twee die laden - de regelbare en
  // de vaste op de bovengrens - en de leesnode meldt straks ongevraagd de actieve
  // modus. Zou die altijd de regelbare noemen terwijl de vaste actief is, dan ziet
  // Dynamic ESS een verschil dat er niet is en blijft hij instructies sturen.
  if (!r.pause) flow.set('s2LaadModus', openstaand.id)
  flow.set('s2Openstaand', null)
}

return [{
  topic: 'bevestiging',
  payload: {
    uitgevoerd,
    dryRun: Boolean(r.dryRun),
    gevraagdMa: r.requestedMa,
    doelMa: r.targetMa,
    vorigeMa: r.previousMa,
    pauze: Boolean(r.pause),
    reden,
    redenCode
  }
}, bevestiging]
