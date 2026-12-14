# node-red-contrib-peblar

Node-RED-nodes voor de **lokale REST API** van een [Peblar](https://peblar.com)-laadpaal:
status lezen en laadstroom schrijven, met de grenzen die Peblar zelf voorschrijft
ertussen.

Geen runtime-dependencies — alleen Node's eigen `http`/`https`. Dat is met opzet: zo is
installeren op een Victron GX-device een map kopiëren en herstarten, zonder npm op
Venus OS.

*[English version of this page](README.md).*

## Eisen

| | |
| --- | --- |
| Node-RED | 3.0 of nieuwer |
| Node.js | 18 of nieuwer |
| Peblar | firmware 1.6 of nieuwer, met de lokale REST API aan |
| Venus OS | alleen als je dit op een Victron GX draait én wilt dat de Vehicle Integration van VRM de accustand uit de auto leest: **3.90 of nieuwer**. |
| `@victronenergy/node-red-contrib-victron` | alleen voor de VRM/DESS-voorbeeldflow: **1.7.32 of nieuwer** (laadbediening en S2 op de virtuele EV-lader). Oudere Venus OS-images hebben een oudere versie. |

## Nodes

| Node | Doet |
| --- | --- |
| `peblar-charger` | config: host, token, TLS, time-out, max. stroom. Deelt één verbinding (en dus één snelheidsbegrenzer) met alle nodes die ernaar verwijzen. |
| `peblar lezen` | `/evinterface` + `/meter` genormaliseerd, of een ruw endpoint. Op een bericht en/of op een interval. |
| `peblar schrijven` | laadstroom of `Force1Phase`, met afkappen, schrijfdrempel, pauzelimiet, dry-run en fail-safe. |
| `peblar dess` | de hele Victron VRM / Dynamic ESS-aansturing in één node: leest de paal, voedt een `victron-virtual` EV-lader, zet S2-instructies, handbediening uit VRM en een gepland tijdsblok om in een laadstroom, en schrijft met dezelfde grenzen als `peblar schrijven`. Gebruikt door de voorbeeldflow `peblar-vrm-dess`. |

## Installeren

1. Vanuit de Node-RED-editor: **Menu → Manage palette → Install**, zoek op
   `node-red-contrib-peblar`. Herstart Node-RED daarna; de nodes staan dan onder
   **Peblar** in het palet.
2. Op de paal: webinterface → **Geavanceerde instellingen** → lokale REST API
   **aanzetten**, zet hem op **ReadWrite** (anders geeft elke schrijfactie 403), en
   kopieer het **token** van 64 tekens. De API zit op `http://<ip>/api/wlac/v1/`.
3. In Node-RED: **Import → Examples → node-red-contrib-peblar → peblar-basic** — status
   elke 10 seconden, drie knoppen (max / 10 A / pauze) naar een schrijf-node in dry-run,
   plus een catch-node. Open de meegeleverde `peblar-charger`-node en vul het IP-adres
   van de paal en het token uit stap 2 in; de rest staat al klaar om te deployen.

## Veiligheidsgrenzen in de schrijf-node

Allemaal instelbaar, met deze standaarden:

- **Dry-run staat aan.** De node rekent alles door en schrijft niets. Zet dit uit als de
  debug-uitvoer klopt.
- **Afkappen** op de max. stroom van de installatie (11 kW = 16000 mA/fase), altijd.
- **Onder 6000 mA** pauzeert de paal toch — de node maakt daar expliciet 0 mA van in
  plaats van stil op te hogen, want ophogen zou juist stroom gaan trekken.
- **Schrijfdrempel 500 mA**: kleinere verschillen gaan niet naar de paal. Een overgang
  van of naar pauze telt altijd als groot genoeg.
- **Hooguit 3 pauzes per 10 minuten** (rollend venster). Staat letterlijk zo in de
  Peblar-spec, om de relais in paal én auto te sparen. De vierde wordt geweigerd, met
  `retryAfterS` in de uitvoer.
- **Fail-safe**: komt er X seconden geen setpoint binnen, dan valt de node terug op een
  veilige waarde en stuurt een bericht met `topic: "failsafe"`. Standaard uit; zet dit
  aan zodra er een regelaar boven zit. Een bericht met `topic: "dess"` zet de klok juist
  stil: daar stuurt een energiemanager die boven de node gaat en zichzelf bewaakt.
- **Snelheidsbegrenzing**: de client houdt zich aan 5 verzoeken/s (piek 10) en probeert
  een 429 één keer opnieuw.

## Load balancing / piekbeveiliging

Venus OS begrenst de totale stroomvraag van een installatie op dit moment niet zelf.
Een energiemanager die deze nodes aanstuurt (DESS, of iets dat je er zelf op bouwt) kan
dus laadstroom opvragen zonder dat er iets controleert of de aansluiting dat gelijktijdig
met de rest van het verbruik nog aankan — de capaciteit van de aansluiting kan daardoor
overschreden worden.

Gebruik daarom voorlopig de **ingebouwde load balancing-functie op de Peblar-paal
zelf**, eventueel met een aangesloten **P1-poort of andere door Peblar ondersteunde
energiemeter**, zodat de piekbeveiliging op de paal gebeurt en niet (alleen) in deze
flow.

## Redencodes

De schrijf-node stuurt altijd een bericht, ook als er niets geschreven is. `reason` legt
in gewone taal uit waarom, in de taal waarin Node-RED draait. Daarnaast staat
`reasonCode`, een korte aanduiding die niet verandert:

| `reasonCode` | Betekenis |
| --- | --- |
| `written` | Er is naar de paal geschreven. |
| `belowThreshold` | Het verschil lag onder de schrijfdrempel. |
| `pauseLimit` | De pauzelimiet is bereikt; zie `retryAfterS`. De paal zakt intussen naar de startstroom (`fallbackMa`) en de pauze wordt opnieuw geprobeerd zodra er ruimte is. |
| `dryRun` | Dry-run staat aan, dus er is niets geschreven. |

`adjustReasonCode` zegt wat er daarvóór met de gevraagde waarde gebeurd is:
`clampedToMax`, `belowStartCurrent` of `negativeAsPause`.

**Beslis op de codes, niet op `reason`** — die tekst is vertaald.

## Eenfasig en driefasig

Driefasig kan niet onder 4140 W: 6 A is de ondergrens van de laadstandaard en die geldt
per fase. Hoeft er nog maar een paar kWh bij, dan is dat te grof — een energiemanager
die 1,5 kW wil wegzetten kan er niets mee. Op één fase begint het bij 1380 W.

Het aantal fasen en de laadstroom gaan altijd in **één** PATCH naar de paal. Na elkaar
schrijven zou betekenen dat je tussendoor op de oude fasen met de nieuwe stroom staat:
van eenfasig 16 A naar driefasig 6 A gaat dan even over driefasig 16 A, oftewel 11 kW.

Overschakelen mag tijdens het laden; de spec zegt daarover: *"If charging is already
ongoing, a switch-over from 3 to 1 phase is done automatically by the charger."*

**Niet elke Peblar kan fasen wisselen**, en de API negeert `Force1Phase` dan
*stilzwijgend*. Dat is niet onschuldig: een energiemanager plant dan 1380–3680 W in
terwijl er driefasig geladen wordt, dus drie keer zoveel. Kijk in
`payload.currentPhasesMa` van de lees-node hoeveel fasen er werkelijk stroom voeren.

## Wat de paal niet kan weten: de accustand van de auto

Een laadpaal leert niets over de accu aan de andere kant van de kabel — de
laadstandaard draagt die informatie niet. Deze nodes dus ook niet: `peblar lezen`
meldt wat de *paal* ziet (vermogen, stroom per fase, sessie-energie, of er een auto
hangt en of die stroom trekt) en niets over de auto zelf.

Dat is geen probleem zolang een energiemanager alleen hoeft te **reageren**. Dynamic
ESS kan deze paal nu al op en neer sturen, want de flow meldt hem via S2 als
aanstuurbare belasting aan, en dat alleen verschuift het laden al naar goedkope uren en
zonne-overschot.

Het is niet meer genoeg zodra hij moet **plannen**. "Om 07:00 op 80%, in de goedkoopste
uren" vraagt drie dingen die dit pakket niet kan leveren: de huidige accustand, het
doel, en een tijdstip. Die moeten uit de auto komen, langs een eigen weg:

- **De Vehicle Integration van Victron in VRM** — *Preferences → Integrations →
  Vehicles*. Die leest de accustand uit de auto: Tesla en Volvo rechtstreeks, elk ander
  merk via [Enode](https://enode.com). Betaald per VRM-site, en het vraagt een recente
  Venus OS — zie [Eisen](#eisen). Leg het naast de documentatie van Victron voordat je
  erop rekent.
- **De API van de fabrikant zelf**, waar die er is (BMW/MINI CarData, Tesla, en andere).
  Meer werk per merk, niemand ertussen en geen kosten per site.
- **Met de hand.** Een vertrektijd en een doel die je zelf invult, en de flow doet de
  rest. Dat is ongeveer wat het blok Gepland laden in `peblar-vrm-dess` doet: het kan
  de accu niet zien, dus vertel je het tijdsblok.

Zonder een van deze drie is dit *"een aanstuurbare laadpaal voor Dynamic ESS"*, niet
*"gepland laden"*.

## Op een Victron GX-device (Venus OS)

Dit geldt voor elk GX-device — Cerbo GX, Ekrano GX, Venus GX, of de GX die in een
Multi RS of Cerbo FX is ingebouwd — want ze draaien allemaal Venus OS. Node-RED op
Venus OS leest nodes uit `/data/home/nodered/.node-red`, en op recente versies is npm
aanwezig:

```sh
ssh root@<gx-device> 'cd /data/home/nodered/.node-red && npm install node-red-contrib-peblar'
ssh root@<gx-device> 'svc -t /service/node-red-venus'
```

Node-RED laadt de code van een node **alleen bij het opstarten** — op *Deploy* klikken
ververst je flows, niet deze nodes, dus na een update is een herstart nodig.

In deze repo staat ook `peblar-vrm-dess`, een flow die de paal via S2 als aanstuurbare
laadpaal in Victron VRM en Dynamic ESS zet. Alle logica zit in de node `peblar dess`,
dus een update van dit pakket via de palette manager werkt ook de aansturing bij; de
flow verbindt alleen de Victron- en S2-nodes ermee. De flow zit in het pakket
(**Import → Examples → node-red-contrib-peblar**), maar heeft ook `node-red-contrib-s2` en
`node-red-contrib-victron` nodig; hij wordt gebouwd uit [`flow/`](flow/), met uitleg in
[docs/vrm-dess-flow.nl.md](docs/vrm-dess-flow.nl.md).

**Upgraden van 0.3 naar 0.4:** `node-red-contrib-victron` 1.7.32 (Venus OS 3.90 beta 18)
heeft de virtuele EV-lader teruggebracht tot twee uitgangen: S2-berichten komen nu op
uitgang **2**, en de aparte uitgang voor laadbediening bestaat niet meer. Importeer de
nieuwe flow uit `examples/peblar-vrm-dess.json` (of hang de S2-draden met de hand van
uitgang 3 naar 2). De node leest StartStop en SetCurrent nu zelf van de lader. Zonder de
aangepaste flow rondt Dynamic ESS de S2-handshake nooit af en wordt de paal niet
tegengehouden.

## Taal

De labels in de editor, de hulptekst en de statussen van de nodes zijn er in het Engels
en het Nederlands. De editor volgt de taal die in Node-RED is ingesteld; de teksten uit
de runtime (statussen, waarschuwingen, `reason`) volgen `lang` in `settings.js`, en
anders de taal van de machine waarop Node-RED draait.

De vertalingen staan in [`nodes/locales/`](nodes/locales/) — per taal één `.json` met de
teksten en één `.html` met de hulptekst. `npm test` controleert dat elke taal precies
dezelfde sleutels heeft.

## Ontwikkelen

```sh
npm test            # 138 tests tegen een nep-Peblar op localhost, geen paal nodig
npm run flow        # examples/peblar-vrm-dess.json opnieuw bouwen uit flow/
npm run deploy      # naar een GX-device kopiëren en Node-RED herstarten ($CERBO_HOST)
```

## Bronnen

- `peblar-openapi.yaml` v1.0 (Peblar — Prodrive Technologies), developer.peblar.com.
- Geverifieerd tegen een 11 kW / 3-fase Peblar: het pad is `/evinterface` (niet
  `/ev/interface`), de header is `Authorization: <token>` **zonder** `Bearer`, en de
  spec toont `http://` — daarom staat TLS standaard uit.

## Licentie

MIT — zie [LICENSE](LICENSE).
