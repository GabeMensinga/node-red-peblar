// Terugkoppeling van de Peblar -> S2.
//
// De schrijf-node levert een verslag: is er geschreven, wat was het doel, wat was
// de vorige waarde, en waarom er eventueel niets gebeurde (drempel, pauzelimiet,
// dry-run). Dat is precies wat je wilt weten voordat je tegen de CEM zegt dat een
// instructie is uitgevoerd.
//
// Zolang de schrijf-node in dry-run staat, melden we dat expliciet: dan is er niets
// naar de paal gegaan en zou "uitgevoerd" een leugen zijn.
//
// We bevestigen de modus die de paal WERKELIJK draait, niet de modus die gevraagd is.
// Dat verschil ontstaat zodra er minder geladen wordt dan gevraagd - doordat de begrenzer
// op het bereik van de paal klemt, of doordat de Peblar zelf terugneemt voor zijn
// lastverdeling op de P1-meter. Juist dat laatste zien we hier pas. De s2-ombc-node
// vult `factor` met 1 als wij er geen meesturen, dus zonder dit zou elke bevestiging
// "vol vermogen in deze modus" betekenen en blijft Dynamic ESS rekenen met vermogen dat
// nooit geleverd is. Een OMBC.Status hoort de actieve modus en factor te melden; dat is
// in S2 precies het kanaal om te zeggen dat je minder levert dan gevraagd.

// De modus-id's en de grenzen waarmee de vermogensbereiken in de systeembeschrijving
// gerekend zijn. build.py vult beide in vanuit dezelfde bron, dus pas ze daar aan.
const MODE_STANDBY = '__MODE_STANDBY__'
const MODE_LADEN = '__MODE_LADEN__'
const MODE_LADEN_MAX = '__MODE_LADEN_MAX__'
const MODE_LADEN_1F = '__MODE_LADEN_1F__'
const MODE_LADEN_1F_MAX = '__MODE_LADEN_1F_MAX__'
const MIN_A = __MIN_A__
const MAX_A = __MAX_A__

// Welke modus draait de paal werkelijk, en op welke factor?
//
// De factor loopt lineair over het vermogensbereik van een modus, en binnen een vast
// aantal fasen is vermogen lineair in de stroom (P = A x V x fasen). Terugrekenen over
// de stroom geeft dus exact dezelfde factor als terugrekenen over het vermogen, zonder
// dat we de spanning hoeven te kennen.
//
// De twee vaste modi (de bovengrens als vast vermogen) hebben een bereik met breedte
// nul; daar zegt een factor niets. Leveren we minder dan de bovengrens, dan draaien we
// dus niet die vaste modus maar de regelbare, en dat melden we ook zo. Dynamic ESS ziet
// dan een andere modus dan hij vroeg en kan zijn planning bijstellen - dat is het hele
// doel van deze terugkoppeling.
function werkelijkeModus (doelMa, eenFase) {
  if (!(doelMa > 0)) return { id: MODE_STANDBY, factor: 1 }
  const stroomA = doelMa / 1000
  if (stroomA >= MAX_A) return { id: eenFase ? MODE_LADEN_1F_MAX : MODE_LADEN_MAX, factor: 1 }
  const breedte = MAX_A - MIN_A
  const ruw = breedte > 0 ? (stroomA - MIN_A) / breedte : 1
  return {
    id: eenFase ? MODE_LADEN_1F : MODE_LADEN,
    factor: Math.min(1, Math.max(0, Math.round(ruw * 1000) / 1000))
  }
}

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
// Wat de paal werkelijk draait rekenen we ALTIJD uit, ook bij handbediening of een
// tijdsblok. Twee andere nodes melden de actieve modus ongevraagd aan de CEM - bij een
// herverbinding en bij een moduswissel - en die moeten hetzelfde antwoord geven als wij.
// Daarom is dit de enige plek waar het uitgerekend wordt; de rest leest het hier op.
const eenFase = r.force1Phase === undefined
  ? Boolean(flow.get('gevraagd1Fase'))
  : Boolean(r.force1Phase)
const werkelijk = werkelijkeModus(r.targetMa, eenFase)
const echtGebeurd = !r.dryRun && (uitgevoerd || redenCode === 'belowThreshold')

if (echtGebeurd && !r.pause) {
  flow.set('s2LaadModus', werkelijk.id)
  flow.set('s2LaadFactor', werkelijk.factor)
}

let bevestiging = null
const openstaand = flow.get('s2Openstaand')
if (msg.topic === 'dess' && openstaand && echtGebeurd) {
  bevestiging = {
    topic: 'ModeConfirmation',
    cemId: openstaand.cemId,
    payload: { id: werkelijk.id, factor: werkelijk.factor }
  }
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
    redenCode,
    gemeldeModus: bevestiging ? bevestiging.payload.id : null,
    gemeldeFactor: bevestiging ? bevestiging.payload.factor : null
  }
}, bevestiging]
