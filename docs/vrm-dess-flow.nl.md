# De Victron-flow: VRM, Dynamic ESS en de Cerbo

Dit zijn de aantekeningen bij `peblar-vrm-dess`, de grote voorbeeldflow die de Peblar
als aanstuurbare laadpaal in Victron VRM en Dynamic ESS zet. Die flow zit **niet** in
het npm-pakket: hij heeft `node-red-contrib-s2` en `node-red-contrib-victron` nodig.
Bouwen doe je hem met `npm run flow`, uit de bouwstenen in [`flow/`](../flow/).

## Bijwerken

Node-RED laadt de code van een node **alleen bij het opstarten**. Op *Deploy* klikken
ververst je flows, niet deze nodes — na een codewijziging is een herstart nodig.

Vanaf de Mac in een keer, inclusief tests vooraf:

```sh
npm run deploy                       # host uit $CERBO_HOST, anders root@venus.local
npm run deploy -- root@192.168.1.23   # of expliciet
NO_RESTART=1 npm run deploy          # alleen kopieren, zelf herstarten
```

Het script draait eerst `npm test` en kopieert niets als die falen. Flows en
instellingen blijven staan; alleen de nodes worden vervangen.

### Of: de Cerbo haalt het zelf van GitHub

`deploy/install-from-github.sh` draait **op** de Cerbo en haalt een tag of branch als
tarball op. Geen git nodig op Venus OS; de nieuwe versie wordt in `/data/node-red-peblar`
naast de oude uitgepakt en pas omgewisseld als dat gelukt is. De eerste keer koppelt
het script die map met `npm install` aan Node-RED, net als `npm run deploy`.

```sh
./install-from-github.sh            # laatste tag
./install-from-github.sh v0.2.0     # een bepaalde tag
./install-from-github.sh main       # ongetest werk op main
GITHUB_TOKEN=ghp_... ./install-from-github.sh   # als de repo prive is
```

De repo heet `GabeMensinga/node-red-peblar`; wijkt dat af, zet dan
`PEBLAR_REPO=<gebruiker>/<repo>`. Staat het pakket eenmaal op npm, dan is
`npm install node-red-contrib-peblar` op de Cerbo zelf de kortere weg.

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

## Overstappen van 0.2 naar 0.3

Tot en met 0.2 stond de aansturing als function-nodes in de flow, en moest je bij elke
verbetering de flow opnieuw importeren. Vanaf 0.3 zit die logica in de node
`peblar dess`, en werkt een update via de palette manager hem bij. Daarvoor moet je de
flow **nog één keer** importeren:

1. Werk het pakket bij (palette manager, of `npm run deploy`) en herstart Node-RED.
2. *Import* de nieuwe `peblar-vrm-dess.json`. Node-RED meldt dat er nodes al bestaan:
   kies **Replace**, nooit *Import copy*. De virtuele lader staat op D-Bus als
   `virtual_<node-id>`; met een kopie krijgt hij een nieuwe id, dus een nieuw
   device-instance, en dan wijzen VRM en Dynamic ESS stil naar de oude lader.
3. Verwijder de oude function-nodes, injects en de `peblar read`/`peblar write`-nodes
   uit de tab als die zijn blijven staan, en vul zo nodig het token van de laadpaal
   opnieuw in.
4. Deploy. Haal de flow niet eerst weg met een herstart ertussen: bij het opstarten
   ruimt victron-virtual de instance-reservering op van virtuele apparaten die niet
   meer bestaan.

De bewaarde vensterkeuze (`/data/peblar-state/venster.json`) blijft gewoon werken.

### "MessageType not yet implemented in EMS"

Zie je bij de S2-resourcemanager `CEM rejection: PERMANENT_ERROR` met die tekst, dan
weigert Dynamic ESS de `InstructionStatusUpdate` die de S2-nodes na elke instructie
sturen: dat berichttype kent hij (nog) niet. Het is onschuldig, de instructies zelf
komen gewoon aan.

Helemaal weg krijg je hem niet. *Skip instruction status updates* (config *S2 RM Peblar
EV-lader*, onder *Advanced*) schrapt alleen de melding STARTED; ACCEPTED stuurt
`node-red-contrib-s2` altijd, omdat de S2-specificatie dat eist. Van twee weigeringen
per instructie blijft er dan een over. In de voorbeeldflow staat het vinkje uit.

In dry-run zie je er veel meer: de paal doet dan niet wat Dynamic ESS vraagt, dus die
herhaalt zijn instructie elke paar seconden, en elke herhaling geeft een weigering.

## De voorbeeldflow aanpassen voor je eigen installatie

`peblar-vrm-dess` zet de Peblar als aanstuurbare laadpaal in VRM en Dynamic ESS, met
gepland laden binnen een gekozen tijdsblok. Vier dingen zijn installatie-specifiek:

- **`resourceId` in de s2-rm-config moet uniek zijn per installatie.** Twee systemen met
  hetzelfde id botsen in S2. Genereer een eigen UUID.
- **Host van de laadpaal.** Die staat niet in de repo — de gegenereerde flow krijgt
  een voorbeeldadres. Geef hem mee bij het bouwen (`PEBLAR_HOST=192.168.1.23 npm run flow`,
  ook te gebruiken bij `npm run deploy`), of vul hem na een import in de laadpaal-config in.
- **Max. stroom en aantal fasen**: 16000 mA voor een 11 kW Peblar, 32000 voor 22 kW. Die
  bepalen ook het vermogensbereik van de OMBC-modi in `flow/build.py` - pas het daar aan
  en genereer de flow opnieuw, anders vertelt de resourcemanager de CEM iets onwaars.
- **De naam van de virtuele schakelaar** bij Gepland laden. De tijdsblokken zelf staan
  in `lib/dess/venster.js` (en als labels in `flow/build.py`); houd die gelijk.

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
terwijl er driefasig geladen wordt, dus drie keer zoveel. `peblar dess` controleert
daarom na hoeveel fasen er werkelijk stroom voeren en waarschuwt als dat niet klopt.
Komt die waarschuwing, bouw dan met `PEBLAR_EENFASIG=0`; de eenfasige modi worden dan
niet meer aangeboden.

## Wie stuurt er

De voorbeeldflow laat de `/Mode` van de lader bepalen wie aan zet is, en de drie
stuurders blijven van elkaar af. Twee bronnen die om de beurt iets anders schrijven
leveren een paal op die blijft schakelen.

| Mode in VRM | Stuurder | Fail-safe |
| --- | --- | --- |
| 1 Automatisch | Dynamic ESS, via S2 | nee |
| 0 Handmatig | jij, via VRM | ja |
| 2 Geplanned laden | het tijdsblok in de flow | ja |

Dynamic ESS gaat bewust boven het eigen laadalgoritme én boven het vangnet. Hij kent
het hele huis, de prijzen en de thuisbatterij; deze flow kent alleen de paal. In de
andere twee modi is er niets dat meedenkt, en daar is de fail-safe juist wel op zijn
plaats.

## De hoofdzekering

Die bewaakt de **paal zelf**, met zijn eigen lastverdeling op de P1-meter. De flow doet
dat niet nog eens, en dat is een bewuste keuze: twee regelaars op dezelfde grootheid
gaan elkaar achterna, en de Peblar regelt in zijn eigen lus — sneller, en hij blijft
doorregelen als Node-RED of de GX stilvalt. Zet de waarde van je hoofdzekering dus in
de Peblar, niet in de flow.

Reken er niet op dat Victron dit opvangt. Dynamic ESS bewaakt de hoofdzekering niet:
`GridImportLimit` is invoer voor de *planning* en geen live regeling, en de
ingangsstroomlimiet van de omvormers knijpt alleen het accu-laden af, niet een
verbruiker als de auto. Zonder lastverdeling in de paal staat er dus niets tussen.

Wat de flow wél doet is het **terugmelden**: de paal rapporteert in
`ChargeCurrentLimitActual` en `ChargeCurrentLimitSource` welke grens er werkelijk geldt
en wie hem stelt (`Dynamic load balancing` als het zijn eigen lastverdeling is). Dat is
wat er naar Dynamic ESS teruggaat, zodat die niet blijft rekenen met vermogen dat hij
nooit krijgt.
