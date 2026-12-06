// Peblar onbereikbaar -> virtuele lader.
//
// Mislukt een lezing (paal offline, verkeerd token), dan zouden VRM en Dynamic ESS
// anders de laatste waarden blijven zien: vermogen, 'laden' en verbonden. Dan plant
// de energiemanager met een lader die er niet is. Dus melden we hem weg.
node.status({ fill: 'red', shape: 'ring', text: 'onbereikbaar ' + new Date().toLocaleTimeString() })
return {
  payload: {
    '/Ac/Power': 0,
    '/Ac/L1/Power': 0,
    '/Ac/L2/Power': 0,
    '/Ac/L3/Power': 0,
    '/Current': 0,
    // /Status bewust niet: victron-virtual begint een nieuwe laadsessie zodra de status van
    // Disconnected (0) naar iets anders gaat. Een enkele mislukte lezing zou zo een lopende
    // sessie in VRM in tweeen knippen. /Connected 0 en 0 W zeggen genoeg.
    '/Connected': 0
  }
}
