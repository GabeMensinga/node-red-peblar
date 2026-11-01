// Peblar-status -> velden van de virtuele EVCS.
//
// De virtuele lader is wat VRM en Dynamic ESS zien. Alles wat hier binnenkomt is
// de genormaliseerde payload van de peblar-read-node; alles wat eruit gaat is het
// invoerformaat van de Victron Virtual Device-node.
//
// Net als bij de CarData-flow sturen we ALTIJD alle velden mee, niet alleen de
// gewijzigde: na een deploy of herstart is de flowcontext leeg en blijft het
// apparaat anders half gevuld achter.

const s = msg.payload || {}

// Status-enum van de Victron EVCS. 0/1/2 zijn de drie die wij kunnen onderscheiden
// uit de CP-toestand van de Peblar; de overige waarden (wachten op zon, op RFID,
// op start) horen bij functies die wij niet gebruiken.
const STATUS_LOSGEKOPPELD = 0
const STATUS_VERBONDEN = 1
const STATUS_LADEN = 2
const STATUS_FOUT = 7

function status (st) {
  if (st.fault) return STATUS_FOUT
  if (st.charging) return STATUS_LADEN
  if (st.connected) return STATUS_VERBONDEN
  return STATUS_LOSGEKOPPELD
}

// De paal meet per fase in mA; de EVCS verwacht ampere. We nemen de hoogste fase:
// bij driefasig laden zijn ze vrijwel gelijk, en bij een scheve belasting is de
// hoogste de waarde die ertoe doet.
function hoogsteStroomA (fasen) {
  const waarden = (fasen || []).filter((v) => typeof v === 'number')
  if (waarden.length === 0) return 0
  return Math.round((Math.max.apply(null, waarden) / 1000) * 10) / 10
}

const velden = {
  '/Ac/Power': s.powerW || 0,
  '/Ac/Energy/Forward': Math.round((s.energyTotalWh || 0) / 100) / 10, // Wh -> kWh, 1 decimaal
  '/Current': hoogsteStroomA(s.currentPhasesMa),
  '/Status': status(s),
  '/SetCurrent': Math.round((s.currentLimitMa || 0) / 1000),
  '/StartStop': s.currentLimitMa > 0 ? 1 : 0,
  '/Connected': 1
}

node.status({
  fill: s.charging ? 'green' : (s.connected ? 'yellow' : 'grey'),
  shape: 'dot',
  text: Math.round(velden['/Ac/Power']) + ' W · ' + velden['/SetCurrent'] + ' A · status ' + velden['/Status']
})

msg.payload = velden
return msg
