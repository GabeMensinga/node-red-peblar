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
  '/Current': hoogsteStroomA(s.currentPhasesMa),
  '/Status': status(s),
  '/SetCurrent': Math.round((s.currentLimitMa || 0) / 1000),
  '/StartStop': s.currentLimitMa > 0 ? 1 : 0,
  // Grenzen van deze installatie: 11 kW Peblar, 6-16 A per fase. Hiermee weet VRM
  // welke speelruimte er is in plaats van de standaard 6-32 A.
  '/MinCurrent': __MIN_A__,
  '/MaxCurrent': __MAX_A__,
  '/Connected': 1
}

// De meterstand van de paal zelf is leidend; daarom staat evcs_auto_energy uit. Ontbreekt
// hij in een lezing, dan het veld weglaten: een 0 ziet VRM als een teller die terugvalt, en
// dan rekent het bij de volgende echte stand alles sinds de vorige verankering als één
// kwartier laden (eerder gezien als een nep-staaf van 61,8 kWh).
if (typeof s.energyTotalWh === 'number') velden['/Ac/Energy/Forward'] = Math.round(s.energyTotalWh / 100) / 10

node.status({
  fill: s.charging ? 'green' : (s.connected ? 'yellow' : 'grey'),
  shape: 'dot',
  text: velden['/Ac/Power'] + ' W · ' + velden['/SetCurrent'] + ' A · status ' + velden['/Status']
})

// De vensternode vergelijkt zijn besluit met deze waarde: zo merkt hij het als
// iets anders de paal ondertussen heeft aangezet.
flow.set('peblarLimietMa', s.currentLimitMa)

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
const MODE_LADEN_MAX = '__MODE_LADEN_MAX__'
const MODE_LADEN_1F = '__MODE_LADEN_1F__'
const MODE_LADEN_1F_MAX = '__MODE_LADEN_1F_MAX__'
const MIN_A = __MIN_A__
const MAX_A = __MAX_A__

// WELKE GRENS GELDT ER WERKELIJK?
//
// Wij schrijven ChargeCurrentLimit, maar dat is niet de grens waarop geladen wordt. De
// paal begrenst daar zelf overheen, en sinds de hoofdzekering door zijn eigen
// lastverdeling op de P1-meter wordt bewaakt is dat geen uitzondering meer maar de
// normale gang van zaken: vol huis, auto terug. Andere bronnen doen hetzelfde
// (installatielimiet, kabel, temperatuur).
//
// ChargeCurrentLimitActual hoort te zeggen wat er na al die bronnen overblijft, en
// ChargeCurrentLimitSource wie de grens stelt. Rekenden we alleen met wat WIJ schreven,
// dan zou de OMBC.Status "vol vermogen in deze modus" blijven melden terwijl de auto de
// helft krijgt, en blijft Dynamic ESS plannen met vermogen dat hij nooit krijgt.
//
// MAAR: dat veld blind overnemen mag niet. Op deze paal stond ChargeCurrentLimitActual
// op 0 terwijl hij op 16 A laadde (gemeten 2026-11-08: /Status 2, /Current 15,2 A,
// 10794 W, onze eigen limiet 16000 mA). Overnemen betekende standby melden midden in
// een laadsessie, en dan weet de energiemanager niet eens meer dat wij verbruiken. Het
// veld is dus niet op elke firmware "de laagste van alle begrenzers".
//
// Daarom is wat WIJ schreven de basis, en nemen we alleen terug als de paal expliciet
// zegt dat een ANDERE bron hem verder knijpt. Dan staat er een bronnaam bij
// (`Dynamic load balancing` voor de lastverdeling op de P1-meter) en is limitedByUs
// false. Zegt hij niets, of noemt hij onszelf, dan geldt onze eigen limiet.
//
// LET OP: de client zet een ontbrekend veld op null, en Number(null) is 0, niet NaN.
// Rechtstreeks door Number() halen zou een paal zonder dit veld dus als "begrensd op
// 0 mA" lezen. Vandaar getal().
const getal = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v))
const geschrevenMa = getal(s.currentLimitMa)
const actueelMa = getal(s.currentLimitActualMa)

const anderBegrenst =
  s.limitedByUs === false &&
  typeof s.currentLimitSource === 'string' && s.currentLimitSource !== '' &&
  Number.isFinite(actueelMa) && Number.isFinite(geschrevenMa) &&
  actueelMa < geschrevenMa &&
  // Laatste vangnet: meldt de paal dat hij laadt, dan is een grens van 0 onzin.
  // Liever een cyclus achterlopen dan standby melden terwijl er stroom loopt.
  !(s.charging === true && actueelMa <= 0)

const grensMa = anderBegrenst ? actueelMa : geschrevenMa

// Twee modi laden: de regelbare en de vaste op de bovengrens. Op de bovengrens kunnen
// het er allebei zijn; die knoop hakken we door met de laatste bevestigde instructie.
// Noemden we hier altijd de regelbare, dan zou Dynamic ESS na een instructie voor de
// vaste modus een verschil blijven zien en instructies blijven herhalen.
//
// Dezelfde berekening als in fn_bevestiging.js, met dezelfde grenzen: de factor loopt
// lineair over het vermogensbereik van een modus, en binnen een vast aantal fasen is
// vermogen lineair in de stroom. Het verschil zit in de INVOER - daar wat we vroegen
// (is de instructie uitgevoerd?), hier wat de paal werkelijk toelaat (wat draaien we
// nu?). Sinds de paal zelf begrenst lopen die twee uiteen, en dat is de bedoeling.
function werkelijkeModus (ma, eenFase) {
  if (!(ma > 0)) return { id: MODE_STANDBY, factor: 1 }
  const stroomA = ma / 1000
  if (stroomA >= MAX_A) {
    const vast = eenFase ? MODE_LADEN_1F_MAX : MODE_LADEN_MAX
    const regelbaar = eenFase ? MODE_LADEN_1F : MODE_LADEN
    return { id: flow.get('s2LaadModus') === regelbaar ? regelbaar : vast, factor: 1 }
  }
  const breedte = MAX_A - MIN_A
  const ruw = breedte > 0 ? (stroomA - MIN_A) / breedte : 1
  return {
    id: eenFase ? MODE_LADEN_1F : MODE_LADEN,
    factor: Math.min(1, Math.max(0, Math.round(ruw * 1000) / 1000))
  }
}

const werkelijk = werkelijkeModus(grensMa, Boolean(flow.get('gevraagd1Fase')))
const huidigeModus = werkelijk.id
const huidigeFactor = werkelijk.factor

// Knijpt de paal zelf af, dan hoort dat in het log te staan - maar alleen bij de
// omslag, niet elke tien seconden. Zonder deze regel zie je in VRM een lagere
// laadstroom dan gevraagd zonder dat ergens staat wie hem terugnam.
const paalKnijpt = anderBegrenst
if (paalKnijpt !== Boolean(flow.get('paalKnijpt'))) {
  flow.set('paalKnijpt', paalKnijpt)
  if (paalKnijpt) {
    node.warn('de paal begrenst zelf op ' + actueelMa + ' mA (' +
      (s.currentLimitSource || 'onbekende bron') + '); wij vroegen ' + geschrevenMa +
      ' mA. Dat is gemeld aan de energiemanager.')
  } else {
    node.warn('de paal begrenst niet meer zelf; onze laadstroom geldt weer')
  }
}

const cemId = flow.get('cemId')
let bevestiging = null

// Melden bij elke wisseling van modus OF factor: wordt er binnen dezelfde modus minder
// geladen, dan verandert alleen de factor, en juist dat moet de CEM weten.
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
