#!/usr/bin/env python3
"""Bouwt ../examples/peblar-vrm-dess.json uit de fn_*.js-bestanden in deze map.

De indeling volgt de flow van de Victron-developer: drie groepen (virtuele lader,
metingen, aansturing) die via link-nodes aan elkaar hangen, zodat elk blok op
zichzelf te lezen is.
"""

import json
import os
from pathlib import Path

HERE = Path(__file__).parent
UIT = HERE.parent / "examples" / "peblar-vrm-dess.json"
TAB = "peblar_vrm_tab"

# Installatiegegevens. Pas deze aan als je opstelling anders is.
#
# Het adres van de paal staat bewust NIET in de repo: de flow die hier uit komt is
# openbaar, en daar hoort geen adres uit iemands thuisnetwerk in. Bouw je voor je
# eigen installatie, geef het dan mee:  PEBLAR_HOST=192.168.1.23 npm run flow
PEBLAR_HOST = os.environ.get("PEBLAR_HOST", "192.168.1.50")
MAX_STROOM_MA = 16000          # 11 kW Peblar: 16 A per fase
EVCS_INSTANCE = 100            # device-instance van de virtuele lader (zie VRM-modus lezen)
MIN_STROOM_A = 6               # ondergrens van de laadstandaard
FASES = 3
FASESPANNING_V = 230           # wordt in de functienodes ingevuld als __FASESPANNING_V__
VENSTER_BESTAND = "/data/peblar-state/venster.json"  # map wordt door deploy/sync.sh gemaakt

# De schrijf-node staat standaard in dry-run: wie dit voorbeeld voor het eerst
# importeert hoort eerst te kunnen kijken wat er zou gebeuren. Draai je dit voor een
# installatie die al live is, bouw dan met PEBLAR_DRYRUN=0 - anders staat de node na
# een import weer stil en lijkt alles stuk.
DRY_RUN = os.environ.get("PEBLAR_DRYRUN", "1") != "0"

# Kan deze paal tijdens het laden van drie fasen naar een overschakelen? Niet elke
# Peblar heeft die hardware, en de API negeert Force1Phase dan STILZWIJGEND. Melden we
# de eenfasige modi toch, dan laadt hij op driemaal het vermogen dat de energiemanager
# inplant. De leesnode controleert dit na en waarschuwt; zet dit op False zodra die
# waarschuwing komt. Je ziet het ook in de systeeminstellingen van de paal zelf.
EENFASIG = os.environ.get("PEBLAR_EENFASIG", "1") != "0"

# Welke D-Bus-diensten we uitlezen. Deze verschillen per installatie; staat er iets
# anders bij jou, kies de dienst dan in de node zelf (dat vult hetzelfde veld in).
# Zoek ze op met `dbus -y` op de GX: de netmeter heet com.victronenergy.grid.<iets>,
# en het nummer erachter is zijn /DeviceInstance.
PEBLAR_MODEL = "Peblar Business"
PEBLAR_FIRMWARE = "1.8.0"
EVCS_SERVICE = f"com.victronenergy.evcharger/{EVCS_INSTANCE}"
NETMETER_SERVICE = "com.victronenergy.grid/1"

MODE_STANDBY = "7c3f0a20-0000-4000-8000-000000000001"
MODE_LADEN = "7c3f0a20-0000-4000-8000-000000000002"
MODE_LADEN_MAX = "7c3f0a20-0000-4000-8000-000000000005"
MODE_LADEN_1F = "7c3f0a20-0000-4000-8000-000000000006"
MODE_LADEN_1F_MAX = "7c3f0a20-0000-4000-8000-000000000007"
RESOURCE_ID = "7c3f0a20-1111-4000-8000-0000000000a1"


def fn(naam: str) -> str:
    """Leest een functiebestand en vult de modus-id's in, zodat de code en de
    systeembeschrijving nooit uit elkaar kunnen lopen."""
    tekst = (HERE / f"fn_{naam}.js").read_text()
    # Langste sleutel eerst, anders eet __MODE_LADEN__ de voorkant van de andere op.
    for sleutel, waarde in sorted({
        "__MODE_STANDBY__": MODE_STANDBY,
        "__MODE_LADEN__": MODE_LADEN,
        "__MODE_LADEN_MAX__": MODE_LADEN_MAX,
        "__MODE_LADEN_1F__": MODE_LADEN_1F,
        "__MODE_LADEN_1F_MAX__": MODE_LADEN_1F_MAX,
        # Ook de getallen waarmee de vermogensbereiken gerekend zijn. Een functienode
        # die de factor binnen een bereik terugrekent MOET met dezelfde grenzen werken
        # als de systeembeschrijving, anders meldt hij de CEM een factor die niet klopt.
        "__MIN_A__": str(MIN_STROOM_A),
        "__MAX_A__": str(MAX_STROOM_MA // 1000),
        "__FASESPANNING_V__": str(FASESPANNING_V),
        "__FASES__": str(FASES),
    }.items(), key=lambda kv: -len(kv[0])):
        tekst = tekst.replace(sleutel, waarde)
    return tekst


def vermogensbereik(min_totaal_w: float, max_totaal_w: float) -> list:
    """Een bereik in totaalvermogen, als symmetrische driefasegrootheid.

    Moet dezelfde grootheid zijn als de meting die de virtuele lader stuurt
    (ELECTRIC.POWER.3_PHASE_SYMMETRIC); een beschrijving met andere grootheden dan
    de manager zegt te leveren mag een CEM weigeren. Ook de eenfasige modi melden
    hun totaal in deze grootheid - dat is wat de energiemanager aan het net ziet,
    en een andere grootheid zou hij kunnen weigeren.
    """
    return [{
        "commodity_quantity": "ELECTRIC.POWER.3_PHASE_SYMMETRIC",
        "start_of_range": round(min_totaal_w),
        "end_of_range": round(max_totaal_w),
    }]


MAX_STROOM_A = MAX_STROOM_MA // 1000
W_3F_MIN = MIN_STROOM_A * FASESPANNING_V * FASES    # 4140 W
W_3F_MAX = MAX_STROOM_A * FASESPANNING_V * FASES    # 11040 W
W_1F_MIN = MIN_STROOM_A * FASESPANNING_V            # 1380 W
W_1F_MAX = MAX_STROOM_A * FASESPANNING_V            # 3680 W


ALLE_MODI = [MODE_STANDBY, MODE_LADEN, MODE_LADEN_MAX] + (
    [MODE_LADEN_1F, MODE_LADEN_1F_MAX] if EENFASIG else [])

SYSTEEMBESCHRIJVING = {
    "operationModes": [
        {
            "id": MODE_STANDBY,
            "diagnostic_label": "Standby/off",
            "power_ranges": vermogensbereik(0, 0),
            "abnormal_condition_only": False,
        },
        {
            "id": MODE_LADEN,
            "diagnostic_label": "Laden",
            "power_ranges": vermogensbereik(W_3F_MIN, W_3F_MAX),
            "abnormal_condition_only": False,
        },
        # Dezelfde bovengrens, maar als VAST vermogen in plaats van een bereik.
        #
        # Dynamic ESS klemt zijn setpoint niet op het bereik dat wij melden: een
        # bereikmodus komt alleen in aanmerking als het setpoint er precies binnen
        # valt (p_min <= setpoint <= p_max in evcs_delegate._approach_setpoint).
        # Vraagt hij meer dan wij kunnen - "laad nu" rekent met 3 x 32 A = 22080 W -
        # dan valt onze laadmodus af en blijft alleen Standby over. Die wint dan op
        # het kleinste verschil, en omdat we daar al in staan stuurt hij zelfs geen
        # instructie: er gebeurt niets, zonder melding.
        #
        # Een vaste modus doet wel mee in die verschilvergelijking. Bij 22080 W is
        # het verschil hier 11040 W tegen 22080 W voor Standby, dus wint deze. Blijft
        # het setpoint binnen ons bereik, dan wint de bereikmodus hierboven gewoon,
        # want die krijgt verschil 0. Zo blijft een echt schema fijnregelbaar.
        {
            "id": MODE_LADEN_MAX,
            "diagnostic_label": "Laden maximaal",
            "power_ranges": vermogensbereik(W_3F_MAX, W_3F_MAX),
            "abnormal_condition_only": False,
        },
    ] + ([
        # Eenfasig. Driefasig kan niet onder 4140 W - 6 A is de ondergrens van de
        # laadstandaard en die geldt per fase - en dat is te grof als er nog maar een
        # paar kWh bij hoeft. Op een fase begint het bij 1380 W.
        #
        # Overschakelen mag tijdens het laden: "If charging is already ongoing, a
        # switch-over from 3 to 1 phase is done automatically by the charger."
        {
            "id": MODE_LADEN_1F,
            "diagnostic_label": "Laden op 1 fase",
            "power_ranges": vermogensbereik(W_1F_MIN, W_1F_MAX),
            "abnormal_condition_only": False,
        },
        # Dicht het gat tussen eenfasig vol (3680 W) en driefasig minimaal (4140 W).
        # Zonder deze modus valt een setpoint daartussen in geen enkel bereik, en dan
        # wint Standby op het kleinste verschil: dan laadt hij niet.
        {
            "id": MODE_LADEN_1F_MAX,
            "diagnostic_label": "Laden op 1 fase, maximaal",
            "power_ranges": vermogensbereik(W_1F_MAX, W_1F_MAX),
            "abnormal_condition_only": False,
        },
    ] if EENFASIG else []),
    # Van elke modus naar elke andere, want Dynamic ESS zoekt alleen in de modi die
    # vanaf de actieve bereikbaar zijn. De pauzelimiet van de Peblar (3 per 10 min)
    # wordt door de schrijf-node bewaakt, niet door S2.
    "transitions": [
        {"id": f"7c3f0a20-0000-4000-8000-0000000001{i:02d}", "from": van, "to": naar,
         "abnormal_condition_only": False, "blocking_timers": [], "start_timers": []}
        for i, (van, naar) in enumerate(
            (a, b)
            for a in ALLE_MODI
            for b in ALLE_MODI
            if a != b
        )
    ],
    "timers": [],
}


def function_node(nid, naam, bestand, x, y, uitgangen, wires, groep):
    return {
        "id": nid, "type": "function", "z": TAB, "g": groep, "name": naam,
        "func": fn(bestand), "outputs": uitgangen, "timeout": 0, "initialize": "",
        "finalize": "", "libs": [], "x": x, "y": y, "wires": wires,
    }


def debug_node(nid, naam, x, y, groep, veld="payload", status=None, aan=True):
    n = {
        "id": nid, "type": "debug", "z": TAB, "g": groep, "name": naam, "active": aan,
        "tosidebar": True, "console": False, "tostatus": bool(status),
        "complete": veld, "targetType": "msg", "x": x, "y": y, "wires": [],
    }
    if status:
        n["statusVal"] = status
        n["statusType"] = "auto"
    return n


def link_out(nid, naam, x, y, groep, naar):
    return {"id": nid, "type": "link out", "z": TAB, "g": groep, "name": naam,
            "mode": "link", "links": naar, "x": x, "y": y, "wires": []}


def link_in(nid, naam, x, y, groep, vanaf, wires):
    return {"id": nid, "type": "link in", "z": TAB, "g": groep, "name": naam,
            "links": vanaf, "x": x, "y": y, "wires": wires}


nodes = []

# --- configuratienodes (geen tab) -----------------------------------------------------
nodes += [
    {"id": "cfg_peblar", "type": "peblar-charger", "name": "Peblar", "host": PEBLAR_HOST,
     "useTls": False, "rejectUnauthorized": True, "timeoutMs": 5000,
     "maxCurrentMa": MAX_STROOM_MA},
    {"id": "cfg_rm", "type": "s2-rm-config", "name": "S2 RM Peblar EV-lader",
     "resourceId": RESOURCE_ID, "rmName": "Peblar EV-lader", "roles": "ENERGY_CONSUMER",
     "controlTypes": "OPERATION_MODE_BASED_CONTROL", "serialNumber": "",
     # Informatief: dit meldt de resourcemanager over zichzelf aan de energiemanager.
     # Het echte model en de firmwareversie staan in /system - druk op "systeeminfo
     # opvragen" in de groep Metingen en vul ze hier in als ze afwijken.
     "manufacturer": "Peblar", "model": PEBLAR_MODEL, "firmwareVersion": PEBLAR_FIRMWARE,
     "instructionPollIntervalMs": 2000, "skipInstructionStatus": False,
     # Moet overeenkomen met s2_measurement_type van de virtuele lader: die stuurt een
     # symmetrische driefasemeting (een waarde), geen drie losse fasen.
     "providesPowerMeasurement": "3_PHASE_SYMMETRIC", "providesForecast": False},
    {"id": "cfg_ombc", "type": "s2-ombc-config", "name": "OMBC Peblar",
     "systemDescription": json.dumps(SYSTEEMBESCHRIJVING)},
]

# --- tab ------------------------------------------------------------------------------
nodes.append({
    "id": TAB, "type": "tab", "label": "Peblar via VRM", "disabled": False,
    "info": (
        "De Peblar als aanstuurbare laadpaal in VRM en Dynamic ESS.\n\n"
        "Zes blokken, van boven naar beneden:\n"
        "1. Virtuele lader - wat VRM en Dynamic ESS zien, plus de S2-resourcemanager.\n"
        "2. Metingen - de echte Peblar uitlezen en doorgeven aan de virtuele lader.\n"
        "3. Aansturing - instructies en handbediening omzetten naar een laadstroom.\n"
        "4. Gepland laden - binnen een gekozen tijdsblok laden.\n"
        "5. Lastverdeling - de laadstroom afstemmen op wat de hoofdzekering overlaat.\n"
        "6. Laad nu (test) - de knop in VRM nabootsen, om te zien wat er dan gebeurt.\n\n"
        "WIE STUURT ER, EN IN WELKE VOLGORDE:\n"
        "- Automatisch (Mode 1): Dynamic ESS, via S2. Die gaat boven alles. Wij klemmen\n"
        "  niet en onze fail-safe staat uit; hij bewaakt zichzelf.\n"
        "- Handmatig (Mode 0): jij, via de knoppen in VRM.\n"
        "- Geplanned laden (Mode 2): het tijdsblok hieronder.\n"
        "Bij die laatste twee gelden wel de lastverdeling en de fail-safe.\n\n"
        "VOORDAT JE DIT AANZET:\n"
        "- Vul het API-token van de Peblar in bij de laadpaal-config (webinterface,\n"
        "  Geavanceerde instellingen) en zet de lokale API op ReadWrite.\n"
        "- De schrijf-node staat in DRY-RUN. Hij rekent alles door en schrijft niets.\n"
        "  Zet dat pas uit als de debug-uitvoer klopt en niets anders meer naar dezelfde\n"
        "  paal schrijft - nooit twee schrijvers tegelijk. Bouw je dit bestand opnieuw\n"
        "  voor een installatie die al draait, gebruik dan PEBLAR_DRYRUN=0.\n"
        "\n"
        "AANPASSEN VOOR JOUW INSTALLATIE:\n"
        "- resourceId in de s2-rm-config MOET uniek zijn per installatie. Laat niet twee\n"
        "  systemen hetzelfde id gebruiken; genereer een eigen UUID.\n"
        "- host van de laadpaal, en de max. stroom (16000 mA voor 11 kW, 32000 voor 22 kW)\n"
        "  plus het aantal fasen. Die bepalen ook het vermogensbereik in de OMBC-modi.\n"
        "- de drie tijdsblokken en de naam van de schakelaar bij Gepland laden.\n"
        "- de D-Bus-diensten bovenin build.py: de virtuele lader en de netmeter.\n"
        "- bij Lastverdeling: de waarde van je hoofdzekering bovenin de node\n"
        "  'Ruimte op de zekering'.\n"
    ),
})

# --- groep 1: virtuele lader ----------------------------------------------------------
G1 = "grp_virtueel"
nodes.append({
    "id": G1, "type": "group", "z": TAB, "name": "1. Virtuele lader (S2 resource manager)",
    "style": {"label": True}, "nodes": [
        "lk_in_metingen", "virtual_evcs", "dbg_ev_control", "dbg_s2_comm",
        "lk_out_ev_control", "s2_rm", "s2_ombc", "dbg_s2_instr", "lk_out_instr",
        "fn_cem", "lk_in_modus_melden",
    ],
    "x": 54, "y": 59, "w": 1092, "h": 422,
})

nodes += [
    link_in("lk_in_metingen", "metingen", 130, 160, G1, ["lk_out_metingen"], [["virtual_evcs"]]),
    {"id": "virtual_evcs", "type": "victron-virtual", "z": TAB, "g": G1,
     "name": "Peblar EV-lader", "device": "evcs", "outputs": 3,
     "default_values": True, "enable_s2support": True,
     "s2_measurement_type": "3_PHASE_SYMMETRIC",
     "evcs_position": 0, "evcs_nrofphases": FASES, "evcs_phasesetting": 1,
     "evcs_auto_energy": False, "evcs_charging_control": True, "evcs_auto_session": True,
     # Uitgang 1 = doorgeefluik van de invoer (ongebruikt), 2 = laadbediening vanuit VRM,
     # 3 = S2. Die volgorde ligt vast in evcs.js: met laadbediening aan komt S2 op index 2,
     # en de node MOET drie uitgangen hebben, anders wordt S2 stilletjes niet ingeschakeld.
     "x": 360, "y": 160, "wires": [[], ["lk_out_ev_control", "dbg_ev_control"], ["s2_rm", "dbg_s2_comm", "fn_cem"]]},
    link_out("lk_out_ev_control", "EV: control", 650, 120, G1, ["lk_in_ev_control"]),
    debug_node("dbg_ev_control", "EV: control", 870, 120, G1, status="payload"),
    debug_node("dbg_s2_comm", "S2: communication", 890, 200, G1, status="payload.command", aan=False),

    {"id": "s2_rm", "type": "s2-rm", "z": TAB, "g": G1, "name": "S2: Peblar EV-lader",
     "rmConfig": "cfg_rm", "cem": "", "x": 360, "y": 340,
     "wires": [["virtual_evcs"], ["s2_ombc"]]},
    # `version` bepaalt het gedrag van de node. Node-RED vult defaults NIET aan bij
    # een import, dus zonder dit veld valt hij terug op oud gedrag: een ModeRequest
    # met lege payload in plaats van { message, modes }.
    {"id": "s2_ombc", "type": "s2-ombc", "z": TAB, "g": G1, "name": "",
     "version": "0.9.7", "ombcConfig": "cfg_ombc", "x": 620, "y": 400,
     "wires": [["lk_out_instr", "dbg_s2_instr"], ["s2_rm"]]},
    link_out("lk_out_instr", "S2: instructies", 650, 340, G1, ["lk_in_instr"]),
    function_node("fn_cem", "CEM onthouden", "cem_onthouden", 620, 250, 1, [[]], G1),
    link_in("lk_in_modus_melden", "modus melden", 400, 460, G1, ["lk_out_modus", "lk_out_modus_antwoord"], [["s2_ombc"]]),
    debug_node("dbg_s2_instr", "S2 instructions", 880, 400, G1, status="payload"),
]

# --- groep 2: metingen ----------------------------------------------------------------
G2 = "grp_metingen"
nodes.append({
    "id": G2, "type": "group", "z": TAB, "name": "2. Metingen van de echte lader",
    "style": {"label": True}, "nodes": ["peblar_read", "fn_naar_virtueel", "lk_out_metingen",
                                        "lk_out_modus", "dbg_peblar", "inj_systeem",
                                        "peblar_systeem", "dbg_systeem"],
    "x": 54, "y": 519, "w": 1092, "h": 242,
})

nodes += [
    {"id": "peblar_read", "type": "peblar-read", "z": TAB, "g": G2,
     "name": "Peblar: status elke 10 s", "charger": "cfg_peblar", "resource": "state",
     "intervalS": 10, "x": 230, "y": 600, "wires": [["fn_naar_virtueel", "dbg_peblar"]]},
    # Tweede uitgang meldt de actieve bedrijfsmodus aan de energiemanager. Zonder dat
    # weet die niet in welke modus we staan en stuurt hij geen instructies.
    function_node("fn_naar_virtueel", "Peblar -> virtuele lader", "peblar_naar_virtueel",
                  560, 600, 2, [["lk_out_metingen"], ["lk_out_modus"]], G2),
    link_out("lk_out_modus", "modus melden", 830, 660, G2, ["lk_in_modus_melden"]),
    link_out("lk_out_metingen", "metingen", 830, 600, G2, ["lk_in_metingen"]),
    debug_node("dbg_peblar", "Peblar: status", 830, 670, G2, status="payload.cpState", aan=False),

    # Eenmalige diagnose. Hierin staat of deze paal fasen kan wisselen: zo niet, dan
    # negeert hij Force1Phase stilzwijgend en kloppen de eenfasige modi niet. Druk hem
    # een keer in en kijk in het debugvenster wat er bij de fasen staat.
    {"id": "inj_systeem", "type": "inject", "z": TAB, "g": G2, "name": "systeeminfo opvragen",
     "props": [{"p": "payload"}], "repeat": "", "crontab": "", "once": False,
     "topic": "", "payload": "", "payloadType": "date",
     "x": 200, "y": 700, "wires": [["peblar_systeem"]]},
    {"id": "peblar_systeem", "type": "peblar-read", "z": TAB, "g": G2,
     "name": "Peblar: systeeminfo", "charger": "cfg_peblar", "resource": "system",
     "intervalS": 0, "x": 460, "y": 700, "wires": [["dbg_systeem"]]},
    debug_node("dbg_systeem", "Peblar: systeeminfo", 760, 700, G2, status="payload"),
]

# --- groep 3: aansturing --------------------------------------------------------------
G3 = "grp_aansturing"
G4 = "grp_laadnu"   # de laad-nu-nodes staan hieronder, maar horen bij hun eigen groep
nodes.append({
    "id": G3, "type": "group", "z": TAB, "name": "3. Aansturing van de echte lader",
    "style": {"label": True}, "nodes": [
        "lk_in_ev_control", "lk_in_instr", "lk_in_laadvraag", "inj_hartslag", "fn_handbediening",
        "fn_modus_s2", "fn_begrenzer", "peblar_write", "fn_bevestiging",
        "dbg_bevestiging", "catch_fouten", "dbg_fout",
        "in_modus", "fn_modus", "lk_out_modus_antwoord",
    ],
    "x": 54, "y": 759, "w": 1092, "h": 422,
})

nodes += [
    link_in("lk_in_ev_control", "handbediening", 130, 840, G3, ["lk_out_ev_control"], [["fn_handbediening"]]),
    link_in("lk_in_instr", "S2-instructies", 130, 940, G3, ["lk_out_instr"], [["fn_modus_s2"]]),
    link_in("lk_in_laadvraag", "laadvraag", 130, 1000, G3,
            ["lk_out_venster", "lk_out_last"], [["fn_begrenzer"]]),
    # Alles wat naar de paal gaat komt hier langs: een plek waar de hoofdzekering
    # de bovengrens legt, zodat geen van de drie stuurders dat zelf hoeft te weten.
    function_node("fn_begrenzer", "Lastverdeling toepassen", "begrenzer",
                  620, 890, 1, [["peblar_write"]], G3),
    # Dynamic ESS herhaalt een ongewijzigd setpoint niet, dus zonder dit zou de
    # fail-safe van de schrijf-node een lopende laadsessie na een half uur afbreken.
    # De begrenzer geeft de laatste laadvraag alleen door als de energiemanager nog
    # een levensteken geeft; blijft dat uit, dan doet de fail-safe gewoon zijn werk.
    {"id": "inj_hartslag", "type": "inject", "z": TAB, "g": G3, "name": "elke 5 min: hartslag",
     "props": [{"p": "payload"}, {"p": "topic", "vt": "str"}],
     "repeat": "300", "crontab": "", "once": True, "onceDelay": "30",
     "topic": "hartslag", "payload": "", "payloadType": "date",
     "x": 150, "y": 1080, "wires": [["fn_begrenzer"]]},
    function_node("fn_handbediening", "Handbediening -> Peblar", "handbediening",
                  360, 840, 1, [["fn_begrenzer"]], G3),
    # Tweede uitgang beantwoordt een ModeRequest met de modus die de paal nu draait.
    function_node("fn_modus_s2", "S2-instructie -> Peblar", "modus_naar_peblar",
                  360, 940, 2, [["fn_begrenzer"], ["lk_out_modus_antwoord"]], G3),
    link_out("lk_out_modus_antwoord", "modus melden", 620, 1000, G3, ["lk_in_modus_melden"]),
    {"id": "peblar_write", "type": "peblar-write", "z": TAB, "g": G3,
     "name": "Peblar: laadstroom zetten", "charger": "cfg_peblar", "action": "current",
     "unit": "mA", "dryRun": DRY_RUN, "writeThresholdMa": 500, "maxCurrentMa": 0,
     "minStartMa": MIN_STROOM_A * 1000, "maxPauses": 3, "pauseWindowMin": 10,
     "failSafeS": 900, "failSafeMa": 0,
     "x": 650, "y": 890, "wires": [["fn_bevestiging"]]},
    # Tweede uitgang gaat terug naar s2-ombc: ModeConfirmation, zodat de CEM weet dat
    # zijn instructie echt is uitgevoerd in plaats van te blijven wachten. Dat zit in
    # blok 1, dus via een link-node - een draad daarheen kruist de halve tab.
    function_node("fn_bevestiging", "Bevestiging op terugkoppeling", "bevestiging",
                  900, 890, 2, [["dbg_bevestiging"], ["lk_out_bevestiging"]], G3),
    debug_node("dbg_bevestiging", "Bevestiging", 1000, 970, G3, status="payload.reden"),
    # Leest de modus van onze eigen virtuele lader.
    {"id": "in_modus", "type": "victron-input-evcharger", "z": TAB, "g": G3,
     "name": "VRM-modus lezen", "outputs": 1, "client": "victron-client-id",
     "service": EVCS_SERVICE, "path": "/Mode", "serviceObj": None, "pathObj": None,
     "initial": None, "onlyChanges": False, "roundValues": "no", "rateLimit": 0,
     "x": 200, "y": 1000, "wires": [["fn_modus"]]},
    # Gepland laden moet weten in welke modus we staan; dat blok zit verderop, dus ook
    # hier een link-node in plaats van een draad dwars door de tab.
    function_node("fn_modus", "Modus onthouden", "modus_onthouden", 450, 1000, 1,
                  [["lk_out_modus_venster"]], G3),

    {"id": "catch_fouten", "type": "catch", "z": TAB, "g": G3, "name": "fouten",
     "scope": ["peblar_read", "peblar_write"], "uncaught": False,
     "x": 650, "y": 1000, "wires": [["dbg_fout"]]},
    debug_node("dbg_fout", "fout", 800, 1000, G3, veld="error"),

    # "Laad nu": zet de CHARGE_NOW-vlag van Dynamic ESS. Laadt maximaal, zonder naar
    # prijzen te kijken, maar wel via de normale S2-route - handig om te zien of de
    # hele instructieketen werkt.
    {"id": "inj_laadnu_aan", "type": "inject", "z": TAB, "g": G4, "name": "laad nu AAN",
     "props": [{"p": "payload"}], "repeat": "", "crontab": "", "once": False,
     "topic": "", "payload": json.dumps({"instance": EVCS_INSTANCE, "aan": True}),
     "payloadType": "json", "x": 200, "y": 1060, "wires": [["fn_laadnu"]]},
    {"id": "inj_laadnu_uit", "type": "inject", "z": TAB, "g": G4, "name": "laad nu uit",
     "props": [{"p": "payload"}], "repeat": "", "crontab": "", "once": False,
     "topic": "", "payload": json.dumps({"instance": EVCS_INSTANCE, "aan": False}),
     "payloadType": "json", "x": 200, "y": 1110, "wires": [["fn_laadnu"]]},
    function_node("fn_laadnu", "Laad nu", "laadnu", 420, 1210, 1, [["exec_vrmflags"]], G4),
    # De Settings-node van Victron kent alleen een vaste lijst paden (CGwacs, LEDs,
    # SystemSetup); /Settings/DynamicEss/EvcsVrmFlags zit daar niet bij. En het
    # dbus-hulpprogramma leest `%{"100": 1}` als een Python-dictionary, waarna de repr
    # ervan in de instelling belandt. Vandaar dit kleine script, dat de waarde als
    # tekst wegschrijft.
    {"id": "exec_vrmflags", "type": "exec", "z": TAB, "g": G4,
     "name": "EvcsVrmFlags schrijven",
     "command": "python3 /data/node-red-peblar/bin/set-vrmflags.py",
     "addpay": "payload", "append": "", "useSpawn": "false", "timer": "10",
     "winHide": False, "oldrc": False, "x": 690, "y": 1210,
     "wires": [["dbg_laadnu"], [], []]},
    debug_node("dbg_laadnu", "laad nu", 950, 1210, G4, status="payload"),
]

# --- groep 4: laad nu -----------------------------------------------------------------
nodes.append({
    "id": G4, "type": "group", "z": TAB, "name": "6. Laad nu (test)",
    "style": {"label": True},
    "nodes": ["inj_laadnu_aan", "inj_laadnu_uit", "fn_laadnu", "exec_vrmflags", "dbg_laadnu"],
    "x": 54, "y": 1139, "w": 1200, "h": 162,
})

# --- groep 5: gepland laden -----------------------------------------------------------
# Zelfvoorzienend: de virtuele schakelaar hoort bij deze groep, zodat het tijdsblok ook
# vanuit VRM en de Remote Console te kiezen is.
G5 = "grp_venster"
VENSTERS = ["23:00-07:00", "00:00-06:00", "22:00-06:00"]

nodes.append({
    "id": G5, "type": "group", "z": TAB, "name": "4. Gepland laden",
    "style": {"label": True}, "nodes": [
        "cmt_venster", "sw_venster", "inj_v0", "inj_v1", "inj_v2",
        "inj_venster_uit", "inj_minuut", "fn_venster", "dbg_venster", "lk_out_venster",
        "json_venster", "file_venster", "inj_herstel", "file_lezen", "json_herstel",
    ],
    "x": 54, "y": 1099, "w": 1092, "h": 442,
})

nodes += [
    {"id": "cmt_venster", "type": "comment", "z": TAB, "g": G5,
     "name": "Kies een tijdsblok om binnen te laden",
     "info": (
         "De schakelaar hieronder verschijnt in VRM en op de Remote Console, zodat je het\n"
         "tijdsblok ook zonder Node-RED kunt kiezen.\n\n"
         "Een blok kiezen zet gepland laden aan; 'niet gepland laden' zet het weer uit.\n"
         "Binnen het blok laadt hij op de ingestelde stroom (standaard 16 A), erbuiten\n"
         "pauzeert hij. De beslissing valt elke minuut opnieuw.\n\n"
         "Staat de lader in VRM op Auto, dan doet dit blok niets: dan bepaalt de\n"
         "energiemanager zelf wanneer er geladen wordt."
     ),
     "x": 330, "y": 1140, "wires": []},

    {"id": "sw_venster", "type": "victron-virtual-switch", "z": TAB, "g": G5,
     "name": "EV Laden venster", "outputs": 2,
     "switch_1_type": 6, "switch_1_initial": 0,
     "switch_1_label": json.dumps(VENSTERS),
     "switch_1_customname": "EV-laden Tijdsblok", "switch_1_group": "Autolader",
     "switch_1_include_measurement": False, "switch_1_rgb_color_wheel": False,
     "switch_1_cct_wheel": False, "switch_1_show_ui_input": 1,
     "switch_1_passthrough_mode": "auto_only",
     "x": 220, "y": 1210, "wires": [[], ["fn_venster"]]},

    {"id": "inj_v0", "type": "inject", "z": TAB, "g": G5, "name": "Venster " + VENSTERS[0],
     "props": [{"p": "payload"}], "repeat": "", "crontab": "", "once": False,
     "topic": "", "payload": "0", "payloadType": "num", "x": 220, "y": 1270, "wires": [["fn_venster"]]},
    {"id": "inj_v1", "type": "inject", "z": TAB, "g": G5, "name": "Venster " + VENSTERS[1],
     "props": [{"p": "payload"}], "repeat": "", "crontab": "", "once": False,
     "topic": "", "payload": "1", "payloadType": "num", "x": 220, "y": 1310, "wires": [["fn_venster"]]},
    {"id": "inj_v2", "type": "inject", "z": TAB, "g": G5, "name": "Venster " + VENSTERS[2],
     "props": [{"p": "payload"}], "repeat": "", "crontab": "", "once": False,
     "topic": "", "payload": "2", "payloadType": "num", "x": 220, "y": 1350, "wires": [["fn_venster"]]},
    {"id": "inj_venster_uit", "type": "inject", "z": TAB, "g": G5, "name": "niet gepland laden",
     "props": [{"p": "payload"}, {"p": "topic", "vt": "str"}], "repeat": "", "crontab": "", "once": False,
     "topic": "venster", "payload": "{\"actief\":false}", "payloadType": "json",
     "x": 220, "y": 1400, "wires": [["fn_venster"]]},
    {"id": "inj_minuut", "type": "inject", "z": TAB, "g": G5, "name": "elke minuut",
     "props": [{"p": "payload"}, {"p": "topic", "vt": "str"}], "repeat": "60", "crontab": "", "once": True, "onceDelay": "20",
     "topic": "tik", "payload": "", "payloadType": "date",
     "x": 220, "y": 1440, "wires": [["fn_venster"]]},

    function_node("fn_venster", "Venster -> Peblar", "venster", 520, 1310, 2,
                  [["lk_out_venster", "dbg_venster"], ["json_venster"]], G5),
    link_out("lk_out_venster", "laadvraag", 790, 1310, G5, ["lk_in_laadvraag"]),
    debug_node("dbg_venster", "venster", 790, 1380, G5, status="payload"),

    # De keuze overleeft zo een herstart van Node-RED: flowcontext staat alleen in
    # geheugen, en de schakelaar in VRM zou daarna iets anders tonen dan de flow doet.
    {"id": "json_venster", "type": "json", "z": TAB, "g": G5, "name": "",
     "action": "str", "property": "payload", "x": 790, "y": 1440, "wires": [["file_venster"]]},
    {"id": "file_venster", "type": "file", "z": TAB, "g": G5, "name": "keuze bewaren",
     "filename": VENSTER_BESTAND, "filenameType": "str", "appendNewline": True,
     "createDir": True, "overwriteFile": "true", "encoding": "none",
     "x": 950, "y": 1440, "wires": [[]]},
    {"id": "inj_herstel", "type": "inject", "z": TAB, "g": G5, "name": "keuze terughalen",
     "props": [{"p": "payload"}], "repeat": "", "crontab": "", "once": True, "onceDelay": "8",
     "topic": "", "payload": "", "payloadType": "date",
     "x": 220, "y": 1170, "wires": [["file_lezen"]]},
    {"id": "file_lezen", "type": "file in", "z": TAB, "g": G5, "name": "bewaarde keuze",
     "filename": VENSTER_BESTAND, "filenameType": "str", "format": "utf8",
     "chunk": False, "sendError": False, "encoding": "none", "allProps": False,
     "x": 440, "y": 1170, "wires": [["json_herstel"]]},
    {"id": "json_herstel", "type": "json", "z": TAB, "g": G5, "name": "",
     "action": "obj", "property": "payload", "x": 640, "y": 1170, "wires": [["fn_venster"]]},
]

# --- groep 6: lastverdeling -----------------------------------------------------------
# De Peblar kan zijn eigen lastverdeling alleen als vaste instelling aan, niet dynamisch.
# Daarom meten we de netstroom zelf en geven we de auto de ruimte die overblijft.
G6 = "grp_last"

nodes.append({
    "id": G6, "type": "group", "z": TAB, "name": "5. Lastverdeling (hoofdzekering bewaken)",
    "style": {"label": True}, "nodes": [
        "cmt_last", "gm_l1", "gm_l2", "gm_l3", "fn_last", "lk_out_last", "dbg_last",
    ],
    "x": 54, "y": 1839, "w": 1092, "h": 242,
})

# De naam van elke meter-node wordt zijn msg.topic; daar leest de rekennode de fase uit.
# Hernoem je ze, houd dan "L1", "L2" en "L3" erin staan.
def netmeter(nid, fase, y):
    return {"id": nid, "type": "victron-input-gridmeter", "z": TAB, "g": G6,
            "name": f"Net {fase} (A)", "outputs": 1, "client": "victron-client-id",
            "service": NETMETER_SERVICE, "path": f"/Ac/{fase}/Current", "serviceObj": None, "pathObj": None,
            "initial": None, "onlyChanges": False, "roundValues": "no", "rateLimit": 2,
            "x": 200, "y": y, "wires": [["fn_last"]]}


nodes += [
    {"id": "cmt_last", "type": "comment", "z": TAB, "g": G6,
     "name": "Controleer of dit je netmeter is",
     "info": (
         "De drie nodes hieronder lezen de stroom per fase van je netmeter. Er staat al\n"
         "een dienst ingevuld; klopt die niet voor jouw installatie, kies hem dan in de\n"
         "node zelf.\n\n"
         "Zolang er geen meting binnenkomt klemt de begrenzer niets af en werkt de flow\n"
         "precies zoals daarvoor. Zet in fn_lastverdeling de waarde van je hoofdzekering;\n"
         "hij staat op 25 A per fase met 2 A marge.\n\n"
         "Dit geldt voor Handmatig en Geplanned laden. In Automatisch gaat Dynamic ESS\n"
         "voor: die kent het hele huis en de prijzen, en zou van slag raken als wij zijn\n"
         "setpoint stilletjes afknijpen."
     ),
     "x": 400, "y": 1880, "wires": []},
    netmeter("gm_l1", "L1", 1940),
    netmeter("gm_l2", "L2", 1990),
    netmeter("gm_l3", "L3", 2040),
    function_node("fn_last", "Ruimte op de zekering", "lastverdeling", 520, 1990, 1,
                  [["lk_out_last", "dbg_last"]], G6),
    link_out("lk_out_last", "laadvraag", 800, 1990, G6, ["lk_in_laadvraag"]),
    debug_node("dbg_last", "lastverdeling", 800, 2040, G6, status="payload.maxA"),
]


# --- plattegrond ----------------------------------------------------------------------
# Alle posities op een plek, zodat het overzichtelijk blijft als er iets bij komt.
# Groepen liggen in vaste banen onder elkaar; binnen een groep staan de bronnen links,
# de bewerkingen in het midden en de apparaten en debugs rechts.

# Per groep: (y, hoogte). De volgorde hieronder is de volgorde op het scherm; G4 staat
# onderaan omdat het een testblok is en niet tussen het echte werk hoort.
GROEPEN = {
    G1: (40, 420),
    G2: (500, 220),
    G3: (760, 420),
    G5: (1220, 460),
    G6: (1720, 240),
    G4: (2000, 180),
}

POSITIES = {
    # groep 1 - virtuele lader
    "lk_in_metingen": (150, 120), "virtual_evcs": (420, 160),
    "lk_out_ev_control": (740, 100), "dbg_ev_control": (950, 100),
    "dbg_s2_comm": (950, 160), "fn_cem": (740, 220),
    "s2_rm": (420, 300), "s2_ombc": (700, 380),
    "lk_out_instr": (950, 300), "dbg_s2_instr": (950, 380),
    "lk_in_modus_melden": (150, 380),
    # groep 2 - metingen
    "peblar_read": (200, 560), "fn_naar_virtueel": (500, 580),
    "lk_out_metingen": (790, 560), "lk_out_modus": (790, 620), "dbg_peblar": (980, 560),
    "inj_systeem": (200, 690), "peblar_systeem": (460, 690), "dbg_systeem": (760, 690),
    # groep 3 - aansturing: links de drie stuurders, in het midden de begrenzer,
    # rechts de paal en de terugkoppeling.
    "lk_in_ev_control": (150, 850), "fn_handbediening": (400, 850),
    "lk_in_instr": (150, 920), "fn_modus_s2": (400, 920),
    "lk_in_laadvraag": (150, 990), "inj_hartslag": (150, 1150),
    "fn_begrenzer": (650, 880), "peblar_write": (880, 880),
    "fn_bevestiging": (880, 960), "dbg_bevestiging": (1080, 960),
    "lk_out_modus_antwoord": (650, 1030),
    "in_modus": (150, 1090), "fn_modus": (400, 1090),
    "catch_fouten": (650, 1150), "dbg_fout": (880, 1150),
    # G4 = blok 6 - laad nu (test), onderaan de tab
    "inj_laadnu_aan": (170, 2060), "inj_laadnu_uit": (170, 2120),
    "fn_laadnu": (430, 2090), "exec_vrmflags": (700, 2090), "dbg_laadnu": (960, 2090),
    # G5 = blok 4 - gepland laden
    "cmt_venster": (400, 1260),
    "inj_herstel": (170, 1310), "file_lezen": (430, 1310), "json_herstel": (700, 1310),
    "sw_venster": (170, 1380),
    "inj_v0": (170, 1440), "inj_v1": (170, 1490), "inj_v2": (170, 1540),
    "inj_venster_uit": (170, 1590), "inj_minuut": (170, 1640),
    "fn_venster": (520, 1490), "lk_out_venster": (800, 1490), "dbg_venster": (800, 1570),
    "json_venster": (800, 1440), "file_venster": (1000, 1440),
    # G6 = blok 5 - lastverdeling
    "cmt_last": (400, 1760),
    "gm_l1": (200, 1820), "gm_l2": (200, 1870), "gm_l3": (200, 1920),
    "fn_last": (520, 1870), "lk_out_last": (800, 1820), "dbg_last": (800, 1920),
}

# De oversteekjes tussen de blokken. Een link-node doet hetzelfde als een draad, maar
# tekent geen lijn dwars door de groepen die ertussen liggen.
nodes += [
    link_out("lk_out_bevestiging", "bevestiging", 1080, 1000, G3, ["lk_in_bevestiging"]),
    link_in("lk_in_bevestiging", "bevestiging", 420, 380, G1, ["lk_out_bevestiging"],
            [["s2_ombc"]]),
    link_out("lk_out_modus_venster", "modus", 650, 1090, G3, ["lk_in_modus_venster"]),
    link_in("lk_in_modus_venster", "modus", 330, 1440, G5, ["lk_out_modus_venster"],
            [["fn_venster"]]),
]

for gid, nid in ((G1, "lk_in_bevestiging"), (G3, "lk_out_bevestiging"),
                 (G3, "lk_out_modus_venster"), (G5, "lk_in_modus_venster")):
    for n in nodes:
        if n["id"] == gid:
            n["nodes"].append(nid)

# Een korte uitleg bovenin elk blok, zodat je niet in de code hoeft te duiken om te zien
# wat er gebeurt en waarom. Gepland laden en Lastverdeling hebben er al een.
TOELICHTING = {
    G1: ("cmt_virtueel", "Wat VRM en Dynamic ESS van ons zien", 250, 60, (
        "De virtuele lader is wat er in VRM verschijnt; de resourcemanager ernaast biedt\n"
        "Dynamic ESS de bedrijfsmodi aan waaruit hij mag kiezen.\n\n"
        "Waarom er van elke laadstand twee zijn, een bereik en een vaste: Dynamic ESS\n"
        "klemt zijn setpoint NIET op wat wij melden. Een bereikmodus komt alleen in\n"
        "aanmerking als het setpoint er precies binnen valt. Vraagt hij meer dan wij\n"
        "kunnen - 'laad nu' rekent met 3 x 32 A - dan valt die modus af, wint Standby op\n"
        "het kleinste verschil, en omdat we daar al in staan stuurt hij zelfs geen\n"
        "instructie. Er gebeurt dan niets, zonder melding. De vaste modi vangen dat op."
    )),
    G2: ("cmt_metingen", "De echte paal uitlezen, elke 10 seconden", 250, 520, (
        "De tweede uitgang meldt de ACTIEVE bedrijfsmodus terug aan de energiemanager.\n"
        "Zonder dat weet Dynamic ESS niet in welke modus we staan en stuurt hij geen\n"
        "instructies - dan lijkt alles te werken terwijl er niets gebeurt.\n\n"
        "De knop 'systeeminfo opvragen' beantwoordt in een klik of deze paal tijdens het\n"
        "laden van drie fasen naar een kan schakelen. Kan hij dat niet, dan negeert de API\n"
        "Force1Phase STILZWIJGEND en laadt hij op driemaal het ingeplande vermogen. Zet\n"
        "EENFASIG bovenin build.py dan op False."
    )),
    G3: ("cmt_aansturing", "Wie mag er sturen, en wat begrenst dat", 250, 790, (
        "Drie stuurders komen hier binnen: de handbediening uit VRM, de S2-instructies van\n"
        "Dynamic ESS, en het tijdsblok van gepland laden. Welke het wordt hangt af van de\n"
        "modus die VRM meldt; die lezen we onderin dit blok uit.\n\n"
        "DYNAMIC ESS GAAT BOVEN ONS EIGEN ALGORITME. In Automatisch klemt de begrenzer\n"
        "niet en blijft de fail-safe uit: die bewaakt zichzelf, en onze vangnetten zouden\n"
        "zijn planning alleen maar in de weg zitten. De lastverdeling en de fail-safe\n"
        "gelden dus alleen bij handmatig en gepland laden.\n\n"
        "De hartslag elke 5 minuten houdt de laadstroom in stand. Dynamic ESS herhaalt een\n"
        "ongewijzigd setpoint namelijk niet, en zonder hartslag zou de fail-safe daar een\n"
        "stille sessie in zien."
    )),
    G4: ("cmt_laadnu", "Alleen om te testen", 250, 2020, (
        "Bootst de knop 'laad nu' in VRM na, door de vlaggen te schrijven die VRM daarvoor\n"
        "gebruikt. Handig om te zien wat Dynamic ESS dan vraagt en welke modus hij kiest.\n\n"
        "Dit blok hoort niet bij het dagelijks gebruik; in VRM zelf zit dezelfde knop."
    )),
}

for gid, (nid, naam, x, y, uitleg) in TOELICHTING.items():
    nodes.append({"id": nid, "type": "comment", "z": TAB, "g": gid, "name": naam,
                  "info": uitleg, "x": x, "y": y, "wires": []})
    for n in nodes:
        if n["id"] == gid:
            n["nodes"].insert(0, nid)


for n in nodes:
    if n["id"] in POSITIES:
        n["x"], n["y"] = POSITIES[n["id"]]
    if n["id"] in GROEPEN:
        n["y"], n["h"] = GROEPEN[n["id"]]
        n["x"], n["w"] = 54, 1200

UIT.parent.mkdir(parents=True, exist_ok=True)
UIT.write_text(json.dumps(nodes, indent=2, ensure_ascii=False) + "\n")
print(f"{UIT} geschreven: {len(nodes)} nodes")
