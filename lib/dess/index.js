'use strict'

// De logica van de VRM/DESS-aansturing, als losse stukken in function-node-vorm
// (msg, node, flow, context). Ze stonden eerder als function-nodes in de voorbeeldflow;
// nu zitten ze in het pakket, zodat een update via npm ze meeneemt.
//
// Elk stuk heeft sjabloonsleutels (__MODE_LADEN__, __MAX_A__ ...) die hier worden
// ingevuld, uit dezelfde constanten waarmee flow/build.py de S2-systeembeschrijving
// bouwt. Zo kunnen code en beschrijving niet uit elkaar lopen.

const fs = require('node:fs')
const path = require('node:path')
const CONSTANTEN = require('./constanten.json')

const NAMEN = ['begrenzer', 'bevestiging', 'cem_onthouden', 'handbediening', 'modus_naar_peblar',
  'modus_onthouden', 'peblar_naar_virtueel', 'peblar_onbereikbaar', 'venster']

/** De broncode van een stuk, met de sleutels ingevuld. */
function bron (naam, waarden) {
  const w = Object.assign({}, CONSTANTEN, waarden || {})
  let tekst = fs.readFileSync(path.join(__dirname, naam + '.js'), 'utf8')
  // Langste sleutel eerst, anders eet __MODE_LADEN__ de voorkant van de andere op.
  for (const sleutel of Object.keys(w).sort((a, b) => b.length - a.length)) {
    tekst = tekst.split('__' + sleutel + '__').join(String(w[sleutel]))
  }
  return tekst
}

/** Een stuk als functie (msg, node, flow, context) => wat een function-node teruggeeft. */
function laad (naam, waarden) {
  // eslint-disable-next-line no-new-func
  return new Function('msg', 'node', 'flow', 'context', bron(naam, waarden))
}

module.exports = { laad, bron, NAMEN, CONSTANTEN }
