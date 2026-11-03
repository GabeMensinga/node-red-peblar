# node-red-contrib-peblar

Node-RED-nodes voor de **lokale REST API** van een Peblar-laadpaal: status lezen en
laadstroom schrijven, met de grenzen die Peblar zelf voorschrijft ertussen.

Geen runtime-dependencies — alleen Node's eigen `http`/`https`. Dat is met opzet: zo is
installeren op een Victron Cerbo GX een map kopiëren en herstarten, zonder npm op
Venus OS.

## Nodes

| Node | Doet |
| --- | --- |
| `peblar-charger` | config: host, token, TLS, time-out, max. stroom. Deelt één verbinding (en dus één snelheidsbegrenzer) met alle nodes. |
| `peblar lezen` | `/evinterface` + `/meter` genormaliseerd, of een ruw endpoint. Op een bericht en/of op een interval. |
| `peblar schrijven` | laadstroom of `Force1Phase`, met afkappen, schrijfdrempel, pauzelimiet, dry-run en fail-safe. |

## Vooraf, op de paal

1. Webinterface → **Geavanceerde instellingen** → lokale REST API **aanzetten**.
2. Zet hem op **ReadWrite** (anders geeft elke schrijfactie 403).
3. Kopieer het **token** van 64 tekens.

Firmware 1.6 of nieuwer. De API zit op `http://<ip>/api/wlac/v1/`.

## Installeren

Op een gewone Node-RED:

```sh
cd ~/.node-red
npm install /pad/naar/node-red-peblar
```

Op een Cerbo GX (Venus OS), zonder npm:

```sh
scp -r node-red-peblar root@<cerbo>:/data/home/nodered/.node-red/node_modules/node-red-contrib-peblar
ssh root@<cerbo> 'svc -t /service/node-red-venus'
```

Daarna staan de nodes onder **Peblar** in het palet.

## Bijwerken

Node-RED laadt de code van een node **alleen bij het opstarten**. Op *Deploy* klikken
ververst je flows, niet deze nodes — na een codewijziging is een herstart nodig.

Vanaf de Mac in een keer, inclusief tests vooraf:

```sh
npm run deploy                       # host uit $CERBO_HOST, anders root@venus.local
npm run deploy -- root@192.168.88.10 # of expliciet
NO_RESTART=1 npm run deploy          # alleen kopieren, zelf herstarten
```

Het script draait eerst `npm test` en kopieert niets als die falen. Flows en
instellingen blijven staan; alleen de nodes worden vervangen.

### Of: de Cerbo haalt het zelf van GitHub

`deploy/install-from-github.sh` draait **op** de Cerbo en haalt een tag of branch als
tarball op. Geen git en geen npm nodig op Venus OS; de nieuwe versie wordt ernaast
uitgepakt en pas omgewisseld als dat gelukt is.

```sh
./install-from-github.sh            # laatste op main
./install-from-github.sh v0.2.0     # een tag
GITHUB_TOKEN=ghp_... ./install-from-github.sh   # als de repo prive is
```

Dit staat klaar voor later: er is nog geen repo op GitHub, dus pas bruikbaar zodra die
er is (zet dan `PEBLAR_REPO=<gebruiker>/<repo>` als de naam afwijkt).

Andersom — een GitHub Action die naar de Cerbo pusht — werkt niet zonder tunnel: het
toestel zit achter NAT en is niet van buiten bereikbaar. Ophalen vanaf het toestel is
daarom niet alleen makkelijker maar ook veiliger.

### Versienummer ophogen

```sh
npm version patch   # 0.1.0 -> 0.1.1, maakt meteen een git-commit en -tag
npm version minor   # nieuwe mogelijkheid erbij
npm version major   # iets werkt anders dan eerst
```

Het nummer komt uit `package.json`. In Node-RED zie je het terug onder
**Menu → Manage palette → Nodes**; handig om te controleren of de nieuwe versie
echt geladen is na een herstart.

## Token buiten de flow houden

Vul in het tokenveld `${PEBLAR_TOKEN}` in; de node leest dan die omgevingsvariabele.
Op Venus OS zet je die in het servicescript van Node-RED. Vul je het token gewoon in,
dan bewaart Node-RED het versleuteld in `flows_cred.json` — niet in de flow-export.

## De voorbeeldflow aanpassen voor je eigen installatie

`peblar-vrm-dess` zet de Peblar als aanstuurbare laadpaal in VRM en Dynamic ESS, met
gepland laden binnen een gekozen tijdsblok. Vier dingen zijn installatie-specifiek:

- **`resourceId` in de s2-rm-config moet uniek zijn per installatie.** Twee systemen met
  hetzelfde id botsen in S2. Genereer een eigen UUID.
- **Host van de laadpaal**, in de laadpaal-config.
- **Max. stroom en aantal fasen**: 16000 mA voor een 11 kW Peblar, 32000 voor 22 kW. Die
  bepalen ook het vermogensbereik van de OMBC-modi in `flow/build.py` - pas het daar aan
  en genereer de flow opnieuw, anders vertelt de resourcemanager de CEM iets onwaars.
- **De tijdsblokken** en de naam van de virtuele schakelaar bij Gepland laden.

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

## Eenfasig en driefasig

Driefasig kan niet onder 4140 W: 6 A is de ondergrens van de laadstandaard en die geldt
per fase. Hoeft er nog maar een paar kWh bij, dan is dat te grof — een energiemanager
die 1,5 kW wil wegzetten kan er niets mee. Op één fase begint het bij 1380 W.

De flow meldt daarom vijf bedrijfsmodi aan de energiemanager, en schakelt zelf mee:

| Modus | Vermogen | Fasen |
| --- | --- | --- |
| Standby/off | 0 W | — |
| Laden op 1 fase | 1380–3680 W | 1 |
| Laden op 1 fase, maximaal | 3680 W | 1 |
| Laden | 4140–11040 W | 3 |
| Laden maximaal | 11040 W | 3 |

De twee vaste modi zijn er omdat Dynamic ESS een setpoint niet op het gemelde bereik
klemt: een bereikmodus doet alleen mee als het setpoint er precies binnen valt. Zonder
"Laden op 1 fase, maximaal" valt alles tussen 3680 en 4140 W in geen enkel bereik en
wint Standby, en zonder "Laden maximaal" geldt dat voor alles boven 11040 W — waaronder
de 22080 W waarmee "laad nu" rekent. `test/flow.test.js` loopt het hele bereik af en
controleert dat er nergens meer een gat zit.

Het aantal fasen en de laadstroom gaan altijd in **één** PATCH naar de paal. Na elkaar
schrijven zou betekenen dat je tussendoor op de oude fasen met de nieuwe stroom staat:
van eenfasig 16 A naar driefasig 6 A gaat dan even over driefasig 16 A, oftewel 11 kW.

Overschakelen mag tijdens het laden; de spec zegt daarover: *"If charging is already
ongoing, a switch-over from 3 to 1 phase is done automatically by the charger."*

**Niet elke Peblar kan fasen wisselen**, en de API negeert `Force1Phase` dan
*stilzwijgend*. Dat is niet onschuldig: de energiemanager plant dan 1380–3680 W in
terwijl er driefasig geladen wordt, dus drie keer zoveel. De leesnode controleert
daarom na hoeveel fasen er werkelijk stroom voeren en waarschuwt als dat niet klopt.
Komt die waarschuwing, bouw dan met `PEBLAR_EENFASIG=0`; de eenfasige modi worden dan
niet meer aangeboden.

## Wie stuurt er

De voorbeeldflow laat de `/Mode` van de lader bepalen wie aan zet is, en de drie
stuurders blijven van elkaar af. Twee bronnen die om de beurt iets anders schrijven
leveren een paal op die blijft schakelen.

| Mode in VRM | Stuurder | Lastverdeling | Fail-safe |
| --- | --- | --- | --- |
| 1 Automatisch | Dynamic ESS, via S2 | nee | nee |
| 0 Handmatig | jij, via VRM | ja | ja |
| 2 Geplanned laden | het tijdsblok in de flow | ja | ja |

Dynamic ESS gaat bewust boven het eigen laadalgoritme én boven de vangnetten. Hij kent
het hele huis, de prijzen en de thuisbatterij; deze flow kent alleen de paal. Knijpt de
lastverdeling zijn setpoint af, dan rekent hij met vermogen dat hij nooit krijgt en
loopt zijn planning scheef. In de andere twee modi is er niets dat meedenkt, en daar
zijn die vangnetten juist wel op hun plaats.

## Voorbeeld

Import → Examples → node-red-contrib-peblar → **peblar-basis**: status elke 10 seconden,
drie knoppen (max / 10 A / pauze) naar een schrijf-node in dry-run, plus een catch-node.

## Testen

```sh
npm test
```

26 tests tegen een nep-Peblar op localhost; er is geen laadpaal nodig.

## Bronnen

- `peblar-openapi.yaml` v1.0 (Peblar — Prodrive Technologies), developer.peblar.com.
- Geverifieerd tegen een 11 kW / 3-fase Peblar: het pad is `/evinterface` (niet
  `/ev/interface`), de header is `Authorization: <token>` **zonder** `Bearer`, en de
  spec toont `http://` — daarom staat TLS standaard uit.
