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

node.status({
  fill: uitgevoerd ? 'green' : (r.dryRun ? 'blue' : 'yellow'),
  shape: uitgevoerd ? 'dot' : 'ring',
  text: (r.dryRun ? 'dry-run: ' : '') + (r.targetMa !== undefined ? r.targetMa + ' mA' : '') + (reden ? ' · ' + reden : '')
})

return {
  topic: 'bevestiging',
  payload: {
    uitgevoerd,
    dryRun: Boolean(r.dryRun),
    gevraagdMa: r.requestedMa,
    doelMa: r.targetMa,
    vorigeMa: r.previousMa,
    pauze: Boolean(r.pause),
    reden
  }
}
