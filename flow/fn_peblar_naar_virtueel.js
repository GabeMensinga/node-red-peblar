// Peblar-status -> velden van de virtuele EV-lader.
//
// De virtuele lader is wat VRM en Dynamic ESS zien. Binnen komt de genormaliseerde
// payload van peblar-read, eruit gaat het invoerformaat van de Virtual Device-node.
//
// We sturen ALTIJD alle velden mee, niet alleen de gewijzigde: na een deploy of
// herstart is de flowcontext leeg en blijft het apparaat anders half gevuld achter.
//
// Dat we hier ook SetCurrent en StartStop terugschrijven is geen lus: de node merkt
// een waarde die de flow zelf zet als 'local' en stuurt die niet opnieuw naar buiten.
// Dit is juist de terugkoppeling - VRM ziet zo wat de paal er werkelijk van maakte.

const s = msg.payload || {}

// Status-enum van de Victron EV-lader (uit evcs.js). De Peblar meldt een CP-toestand;
// die vertalen we. Let op: 7 is 'Low SOC', geen storing - niet voor fouten gebruiken.
const LOSGEKOPPELD = 0   // State A: geen auto
const VERBONDEN = 1      // State B: auto aan de kabel, niet aan het laden
const LADEN = 2          // State C/D: laadt
const CP_FOUT = 10       // 'CP input test error (shorted)'

// De enum kent geen algemene storingswaarde. Voor State E (kortsluiting naar PE of
// uitgeschakeld), State F (fout door de lader gemeld) en een onmeetbaar CP-signaal is
// 10 de dichtstbijzijnde; de echte toestand zetten we in de waarschuwing, zodat je in
// het log ziet wat de paal zelf zei.
function status (st) {
  if (st.charging) return LADEN
  if (st.connected) return VERBONDEN
  if (st.fault || st.cpState === 'unknown state') {
    node.warn('Peblar meldt ' + st.cpState + ' - doorgegeven als status ' + CP_FOUT +
      ' (de EV-lader-enum kent geen algemene storingswaarde)')
    return CP_FOUT
  }
  return LOSGEKOPPELD
}

// De paal meet per fase in mA, de EV-lader verwacht ampere. De hoogste fase is de
// waarde die ertoe doet: bij driefasig laden zijn ze vrijwel gelijk.
function hoogsteStroomA (fasen) {
  const waarden = (fasen || []).filter((v) => typeof v === 'number')
  return waarden.length === 0 ? 0 : Math.round((Math.max.apply(null, waarden) / 1000) * 10) / 10
}

function watt (v) {
  return typeof v === 'number' ? Math.round(v) : 0
}

const velden = {
  '/Ac/Power': watt(s.powerW),
  '/Ac/L1/Power': watt((s.powerPhasesW || [])[0]),
  '/Ac/L2/Power': watt((s.powerPhasesW || [])[1]),
  '/Ac/L3/Power': watt((s.powerPhasesW || [])[2]),
  // De meterstand van de paal zelf is leidend; daarom staat evcs_auto_energy uit.
  '/Ac/Energy/Forward': Math.round((s.energyTotalWh || 0) / 100) / 10,
  '/Current': hoogsteStroomA(s.currentPhasesMa),
  '/Status': status(s),
  '/SetCurrent': Math.round((s.currentLimitMa || 0) / 1000),
  '/StartStop': s.currentLimitMa > 0 ? 1 : 0,
  // Grenzen van deze installatie: 11 kW Peblar, 6-16 A per fase. Hiermee weet VRM
  // welke speelruimte er is in plaats van de standaard 6-32 A.
  '/MinCurrent': 6,
  '/MaxCurrent': 16,
  '/Connected': 1
}

node.status({
  fill: s.charging ? 'green' : (s.connected ? 'yellow' : 'grey'),
  shape: 'dot',
  text: velden['/Ac/Power'] + ' W · ' + velden['/SetCurrent'] + ' A · status ' + velden['/Status']
})

// De vensternode vergelijkt zijn besluit met deze waarde: zo merkt hij het als
// iets anders de paal ondertussen heeft aangezet.
flow.set('peblarLimietMa', s.currentLimitMa)
// De lastverdeling rekent vanaf wat de auto NU werkelijk trekt, niet vanaf de
// ingestelde limiet: trekt hij minder dan is toegestaan, dan is die limiet niet
// bindend en zou rekenen met de limiet ruimte laten zien die er niet is.
flow.set('peblarStroomA', velden['/Current'])

// --- Doet de paal wat we vroegen qua fasen? -------------------------------------------
// Force1Phase wordt stilzwijgend genegeerd door een paal die geen fasen kan wisselen
// (zo staat het in de Peblar-documentatie). Dat is niet onschuldig: we melden de
// energiemanager dan een bereik van 1380-3680 W terwijl er driefasig geladen wordt,
// oftewel drie keer zoveel. Daarom meten we het na in plaats van het aan te nemen.
const gevraagd1Fase = flow.get('gevraagd1Fase')
if (gevraagd1Fase !== null && gevraagd1Fase !== undefined && s.charging) {
  const ladendeFasen = (s.currentPhasesMa || [])
    .filter(v => typeof v === 'number' && v > 1000).length
  const werkt = gevraagd1Fase ? ladendeFasen <= 1 : ladendeFasen > 1
  if (flow.get('eenfaseWerkt') !== werkt) {
    flow.set('eenfaseWerkt', werkt)
    if (!werkt && gevraagd1Fase) {
      node.warn('gevraagd om op 1 fase te laden, maar er loopt stroom over ' + ladendeFasen +
        ' fasen. Deze paal kan de fasen niet wisselen; zet EENFASIG op False in ' +
        'flow/build.py en bouw de flow opnieuw, anders laadt hij op driemaal het ' +
        'vermogen dat Dynamic ESS inplant.')
    }
  }
}

// --- Modus melden aan de energiemanager ----------------------------------------------
// De CEM stuurt pas instructies als hij weet in welke bedrijfsmodus wij staan, en wij
// melden dat normaal pas nadat we een instructie hebben uitgevoerd. Dat is een kip-en-ei
// waar niets uit komt. Daarom melden we de modus die we FEITELIJK draaien, afgeleid uit
// de laadlimiet van de paal, telkens als die verandert.
const MODE_STANDBY = '__MODE_STANDBY__'
const MODE_LADEN = '__MODE_LADEN__'

// Twee modi laden: de regelbare en de vaste op de bovengrens. Welke van de twee
// actief is weten we niet uit de laadstroom - op 16 A kunnen het er allebei zijn -
// dus nemen we die van de laatste bevestigde instructie. Noemden we hier altijd de
// regelbare, dan zou Dynamic ESS na een instructie voor de vaste modus een verschil
// blijven zien en instructies blijven herhalen.
//
// De factor hoort er net zo goed bij: zonder vult de s2-ombc-node hem met 1, en dan
// melden we vol vermogen terwijl de begrenzer misschien net heeft afgeknepen voor de
// hoofdzekering. Beide waarden komen uit de bevestigingsnode, die ze na elke
// schrijfactie bijwerkt.
const laadModus = flow.get('s2LaadModus') || MODE_LADEN
const laadFactor = Number(flow.get('s2LaadFactor'))
const laadt = s.currentLimitMa > 0
const huidigeModus = laadt ? laadModus : MODE_STANDBY
const huidigeFactor = laadt && Number.isFinite(laadFactor) ? laadFactor : 1
const cemId = flow.get('cemId')
let bevestiging = null

// Melden bij elke wisseling van modus OF factor: knijpt de begrenzer binnen dezelfde
// modus af, dan verandert alleen de factor, en juist dat moet de CEM weten.
if (cemId && (flow.get('gemeldeModus') !== huidigeModus || flow.get('gemeldeFactor') !== huidigeFactor)) {
  flow.set('gemeldeModus', huidigeModus)
  flow.set('gemeldeFactor', huidigeFactor)
  bevestiging = {
    topic: 'ModeConfirmation',
    cemId,
    payload: { id: huidigeModus, factor: huidigeFactor }
  }
}

msg.payload = velden
return [msg, bevestiging]
