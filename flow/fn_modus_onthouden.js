// Onthoudt de VRM-modus van de lader, zodat de rest van de flow weet wie er stuurt.
//
// Nodig omdat de virtuele lader zijn bedieningswaarden alleen doorgeeft als ze
// VERANDEREN. Na een herstart van Node-RED, of na het opnieuw importeren van deze
// flow, weet de flow de modus dan niet - en gokken is hier geen optie: het bepaalt
// of het tijdsblok mag sturen of juist zijn mond moet houden.

const MODI = { 0: 'Handmatig', 1: 'Automatisch', 2: 'Geplanned laden' }

const waarde = Number(msg.payload)
if (!Number.isInteger(waarde) || MODI[waarde] === undefined) {
  node.warn('onbekende modus van de lader: ' + JSON.stringify(msg.payload))
  return null
}

const vorige = flow.get('evMode')
flow.set('evMode', waarde)

node.status({ fill: 'blue', shape: 'dot', text: MODI[waarde] })

// Bij een echte wijziging de vensternode aanstoten, zodat die meteen opnieuw
// beslist in plaats van tot de volgende minuut te wachten. Hij verwacht een tik,
// geen nieuwe instelling - de modus leest hij zelf uit de flowcontext.
if (Number(vorige) === waarde) return null
return { topic: 'tik', payload: Date.now() }
