# node-red-contrib-peblar

Node-RED-nodes voor de **lokale REST API** van een [Peblar](https://peblar.com)-laadpaal:
status lezen en laadstroom schrijven, met de grenzen die Peblar zelf voorschrijft
ertussen.

Geen runtime-dependencies — alleen Node's eigen `http`/`https`. Dat is met opzet: zo is
installeren op een Victron Cerbo GX een map kopiëren en herstarten, zonder npm op
Venus OS.

*[English version of this page](README.md).*

## Nodes

| Node | Doet |
| --- | --- |
| `peblar-charger` | config: host, token, TLS, time-out, max. stroom. Deelt één verbinding (en dus één snelheidsbegrenzer) met alle nodes die ernaar verwijzen. |
| `peblar lezen` | `/evinterface` + `/meter` genormaliseerd, of een ruw endpoint. Op een bericht en/of op een interval. |
| `peblar schrijven` | laadstroom of `Force1Phase`, met afkappen, schrijfdrempel, pauzelimiet, dry-run en fail-safe. |

## Vooraf, op de paal

1. Webinterface → **Geavanceerde instellingen** → lokale REST API **aanzetten**.
2. Zet hem op **ReadWrite** (anders geeft elke schrijfactie 403).
3. Kopieer het **token** van 64 tekens.

Firmware 1.6 of nieuwer. De API zit op `http://<ip>/api/wlac/v1/`.

## Installeren

Vanuit de Node-RED-editor: **Menu → Manage palette → Install**, zoek op
`node-red-contrib-peblar`.

Of vanaf de opdrachtregel:

```sh
cd ~/.node-red
npm install node-red-contrib-peblar
```

Herstart Node-RED daarna. De nodes staan dan onder **Peblar** in het palet.

## Voorbeeld

**Import → Examples → node-red-contrib-peblar → peblar-basic**: status elke 10 seconden,
drie knoppen (max / 10 A / pauze) naar een schrijf-node in dry-run, plus een catch-node.

## Token buiten de flow houden

Vul in het tokenveld `${PEBLAR_TOKEN}` in; de node leest dan die omgevingsvariabele.
Vul je het token gewoon in, dan bewaart Node-RED het versleuteld in `flows_cred.json` —
niet in de flow-export.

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

## Redencodes

De schrijf-node stuurt altijd een bericht, ook als er niets geschreven is. `reason` legt
in gewone taal uit waarom, in de taal waarin Node-RED draait. Daarnaast staat
`reasonCode`, een korte aanduiding die niet verandert:

| `reasonCode` | Betekenis |
| --- | --- |
| `written` | Er is naar de paal geschreven. |
| `belowThreshold` | Het verschil lag onder de schrijfdrempel. |
| `pauseLimit` | De pauzelimiet is bereikt; zie `retryAfterS`. |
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

## Op een Victron Cerbo GX (Venus OS)

Node-RED op Venus OS leest nodes uit `/data/home/nodered/.node-red`, en op recente
versies is npm aanwezig:

```sh
ssh root@<cerbo> 'cd /data/home/nodered/.node-red && npm install node-red-contrib-peblar'
ssh root@<cerbo> 'svc -t /service/node-red-venus'
```

Node-RED laadt de code van een node **alleen bij het opstarten** — op *Deploy* klikken
ververst je flows, niet deze nodes, dus na een update is een herstart nodig.

In deze repo staat ook `peblar-vrm-dess`, een grotere flow die de paal via S2 als
aanstuurbare laadpaal in Victron VRM en Dynamic ESS zet. Die zit niet in het
npm-pakket, want hij heeft ook `node-red-contrib-s2` en `node-red-contrib-victron`
nodig: zie [docs/vrm-dess-flow.nl.md](docs/vrm-dess-flow.nl.md).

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
npm test            # 45 tests tegen een nep-Peblar op localhost, geen paal nodig
npm run flow        # examples/peblar-vrm-dess.json opnieuw bouwen uit flow/
npm run deploy      # naar een Cerbo kopiëren en Node-RED herstarten ($CERBO_HOST)
```

## Bronnen

- `peblar-openapi.yaml` v1.0 (Peblar — Prodrive Technologies), developer.peblar.com.
- Geverifieerd tegen een 11 kW / 3-fase Peblar: het pad is `/evinterface` (niet
  `/ev/interface`), de header is `Authorization: <token>` **zonder** `Bearer`, en de
  spec toont `http://` — daarom staat TLS standaard uit.

## Licentie

MIT — zie [LICENSE](LICENSE).
