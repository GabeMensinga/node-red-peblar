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
# Gedeeld met de peblar-dess-node: dezelfde modus-id's en grenzen, zodat de code in het
# pakket en de S2-systeembeschrijving in deze flow niet uit elkaar kunnen lopen.
C = json.loads((HERE.parent / "lib" / "dess" / "constanten.json").read_text())
MAX_STROOM_MA = C["MAX_A"] * 1000   # 11 kW Peblar: 16 A per fase
EVCS_INSTANCE = 100            # device-instance van de virtuele lader (zie VRM-modus lezen)
MIN_STROOM_A = C["MIN_A"]      # ondergrens van de laadstandaard
FASES = C["FASES"]
FASESPANNING_V = C["FASESPANNING_V"]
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

# Welke D-Bus-dienst we gebruiken. Die verschilt per installatie; staat er iets anders
# bij jou, kies de dienst dan in de node zelf (dat vult hetzelfde veld in). Zoek hem op
# met `dbus -y` op de GX; het nummer erachter is zijn /DeviceInstance.
PEBLAR_MODEL = "Peblar Business"
PEBLAR_FIRMWARE = "1.8.0"
EVCS_SERVICE = f"com.victronenergy.evcharger/{EVCS_INSTANCE}"

MODE_STANDBY = C["MODE_STANDBY"]
MODE_LADEN = C["MODE_LADEN"]
MODE_LADEN_MAX = C["MODE_LADEN_MAX"]
MODE_LADEN_1F = C["MODE_LADEN_1F"]
MODE_LADEN_1F_MAX = C["MODE_LADEN_1F_MAX"]
RESOURCE_ID = "7c3f0a20-1111-4000-8000-0000000000a1"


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
        "Drie blokken, van boven naar beneden:\n"
        "1. Virtuele lader - wat VRM en Dynamic ESS zien, plus de S2-resourcemanager.\n"
        "2. Aansturing - de node 'peblar dess' doet het werk: lezen, handbediening,\n"
        "   S2-instructies, gepland laden en schrijven. Die logica zit in het pakket\n"
        "   node-red-contrib-peblar, dus een update via de palette manager neemt hem mee;\n"
        "   deze flow hoeft daarvoor niet opnieuw geimporteerd te worden.\n"
        "3. Laad nu (test) - de knop in VRM nabootsen, om te zien wat er dan gebeurt.\n\n"
        "DE HOOFDZEKERING BEWAAKT DE PAAL ZELF, met zijn eigen lastverdeling op de\n"
        "P1-meter. Deze flow doet dat bewust niet nog eens: twee regelaars op dezelfde\n"
        "grootheid gaan elkaar achterna, en de paal regelt sneller en blijft doorregelen\n"
        "als Node-RED of de GX stilvalt. Zet de zekeringwaarde dus in de Peblar zelf.\n\n"
        "WIE STUURT ER, EN IN WELKE VOLGORDE:\n"
        "- Automatisch (Mode 1): Dynamic ESS, via S2. Die gaat boven alles. Onze\n"
        "  fail-safe staat uit; hij bewaakt zichzelf.\n"
        "- Handmatig (Mode 0): jij, via de knoppen in VRM.\n"
        "- Geplanned laden (Mode 2): het tijdsblok hieronder.\n"
        "Bij die laatste twee geldt wel de fail-safe.\n\n"
        "VOORDAT JE DIT AANZET:\n"
        "- Vul het API-token van de Peblar in bij de laadpaal-config (webinterface,\n"
        "  Geavanceerde instellingen) en zet de lokale API op ReadWrite.\n"
        "- 'peblar dess' staat in DRY-RUN. Hij rekent alles door en schrijft niets.\n"
        "  Zet dat pas uit als de debug-uitvoer klopt en niets anders meer naar dezelfde\n"
        "  paal schrijft - nooit twee schrijvers tegelijk. Bouw je dit bestand opnieuw\n"
        "  voor een installatie die al draait, gebruik dan PEBLAR_DRYRUN=0.\n"
        "\n"
        "AANPASSEN VOOR JOUW INSTALLATIE:\n"
        "- resourceId in de s2-rm-config MOET uniek zijn per installatie. Laat niet twee\n"
        "  systemen hetzelfde id gebruiken; genereer een eigen UUID.\n"
        "- host van de laadpaal, en de max. stroom (16000 mA voor 11 kW, 32000 voor 22 kW)\n"
        "  plus het aantal fasen. Die bepalen ook het vermogensbereik in de OMBC-modi.\n"
        "- de naam van de schakelaar bij Gepland laden (de tijdsblokken zitten in de node).\n"
        "- de D-Bus-dienst van de virtuele lader, bovenin build.py.\n"
    ),
})


# --- groep 1: virtuele lader ----------------------------------------------------------
# De id's van de Victron-nodes blijven ALTIJD gelijk. victron-virtual registreert zich op
# D-Bus als virtual_<node-id>; een andere id is voor VRM en Dynamic ESS een andere lader.
G1 = "grp_virtueel"
G2 = "grp_aansturing"
G4 = "grp_laadnu"
VENSTERS = ["23:00-07:00", "00:00-06:00", "22:00-06:00"]

nodes += [
    {"id": "virtual_evcs", "type": "victron-virtual", "z": TAB, "g": G1,
     "name": "Peblar EV-lader", "device": "evcs", "outputs": 3,
     "default_values": True, "enable_s2support": True,
     "s2_measurement_type": "3_PHASE_SYMMETRIC",
     "evcs_position": 0, "evcs_nrofphases": FASES, "evcs_phasesetting": 1,
     "evcs_auto_energy": False, "evcs_charging_control": True, "evcs_auto_session": True,
     # Uitgang 1 = doorgeefluik van de invoer (ongebruikt), 2 = laadbediening vanuit VRM,
     # 3 = S2. Die volgorde ligt vast in evcs.js: met laadbediening aan komt S2 op index 2,
     # en de node MOET drie uitgangen hebben, anders wordt S2 stilletjes niet ingeschakeld.
     "x": 380, "y": 160,
     "wires": [[], ["peblar_dess", "dbg_ev_control"], ["s2_rm", "dbg_s2_comm", "peblar_dess"]]},
    debug_node("dbg_ev_control", "EV: control", 700, 120, G1, status="payload"),
    debug_node("dbg_s2_comm", "S2: communication", 700, 200, G1, status="payload.command", aan=False),
    {"id": "s2_rm", "type": "s2-rm", "z": TAB, "g": G1, "name": "S2: Peblar EV-lader",
     "rmConfig": "cfg_rm", "cem": "", "x": 380, "y": 280,
     "wires": [["virtual_evcs"], ["s2_ombc"]]},
    # `version` bepaalt het gedrag van de node. Node-RED vult defaults NIET aan bij
    # een import, dus zonder dit veld valt hij terug op oud gedrag: een ModeRequest
    # met lege payload in plaats van { message, modes }.
    {"id": "s2_ombc", "type": "s2-ombc", "z": TAB, "g": G1, "name": "",
     "version": "0.9.7", "ombcConfig": "cfg_ombc", "x": 640, "y": 340,
     "wires": [["peblar_dess", "dbg_s2_instr"], ["s2_rm"]]},
    debug_node("dbg_s2_instr", "S2 instructions", 900, 340, G1, status="payload"),
]

# --- groep 2: aansturing --------------------------------------------------------------
nodes += [
    {"id": "peblar_dess", "type": "peblar-dess", "z": TAB, "g": G2,
     "name": "Peblar DESS-sturing", "charger": "cfg_peblar", "dryRun": DRY_RUN,
     "intervalS": 10, "writeThresholdMa": 500, "minStartMa": MIN_STROOM_A * 1000,
     "maxPauses": 3, "pauseWindowMin": 10, "failSafeS": 900, "failSafeMa": 0,
     "hartslagS": 300, "vensterBestand": VENSTER_BESTAND,
     "x": 640, "y": 560,
     "wires": [["virtual_evcs"], ["s2_ombc"], ["dbg_verslag"]]},
    debug_node("dbg_verslag", "verslag", 900, 560, G2, status="payload.reden"),

    # Leest de modus van onze eigen virtuele lader. Geen herkenbare vorm, dus een rol.
    {"id": "in_modus", "type": "victron-input-evcharger", "z": TAB, "g": G2,
     "name": "VRM-modus lezen", "outputs": 1, "client": "victron-client-id",
     "service": EVCS_SERVICE, "path": "/Mode", "serviceObj": None, "pathObj": None,
     "initial": None, "onlyChanges": False, "roundValues": "no", "rateLimit": 0,
     "x": 170, "y": 500, "wires": [["chg_modus"]]},
    {"id": "chg_modus", "type": "change", "z": TAB, "g": G2, "name": "rol: vrm-modus",
     "rules": [{"t": "set", "p": "rol", "pt": "msg", "to": "vrm-modus", "tot": "str"}],
     "x": 400, "y": 500, "wires": [["peblar_dess"]]},

    # Gepland laden: de schakelaar verschijnt in VRM en op de Remote Console.
    {"id": "sw_venster", "type": "victron-virtual-switch", "z": TAB, "g": G2,
     "name": "EV Laden venster", "outputs": 2,
     "switch_1_type": 6, "switch_1_initial": 0,
     "switch_1_label": json.dumps(VENSTERS),
     "switch_1_customname": "EV-laden Tijdsblok", "switch_1_group": "Autolader",
     "switch_1_include_measurement": False, "switch_1_rgb_color_wheel": False,
     "switch_1_cct_wheel": False, "switch_1_show_ui_input": 1,
     "switch_1_passthrough_mode": "auto_only",
     "x": 170, "y": 580, "wires": [[], ["chg_venster"]]},
    {"id": "chg_venster", "type": "change", "z": TAB, "g": G2, "name": "rol: venster",
     "rules": [{"t": "set", "p": "rol", "pt": "msg", "to": "venster", "tot": "str"}],
     "x": 400, "y": 580, "wires": [["peblar_dess"]]},
] + [
    {"id": nid, "type": "inject", "z": TAB, "g": G2, "name": naam,
     "props": [{"p": "payload"}, {"p": "rol", "v": "venster", "vt": "str"}],
     "repeat": "", "crontab": "", "once": False, "topic": "",
     "payload": waarde, "payloadType": soort, "x": 170, "y": y, "wires": [["peblar_dess"]]}
    for nid, naam, waarde, soort, y in (
        ("inj_v0", "Venster " + VENSTERS[0], "0", "num", 640),
        ("inj_v1", "Venster " + VENSTERS[1], "1", "num", 680),
        ("inj_v2", "Venster " + VENSTERS[2], "2", "num", 720),
        ("inj_venster_uit", "niet gepland laden", '{"actief":false}', "json", 760),
    )
] + [
    # Eenmalige diagnose: kan deze paal tijdens het laden van drie fasen naar een?
    {"id": "inj_systeem", "type": "inject", "z": TAB, "g": G2, "name": "systeeminfo opvragen",
     "props": [{"p": "payload"}], "repeat": "", "crontab": "", "once": False,
     "topic": "", "payload": "", "payloadType": "date",
     "x": 640, "y": 680, "wires": [["peblar_systeem"]]},
    {"id": "peblar_systeem", "type": "peblar-read", "z": TAB, "g": G2,
     "name": "Peblar: systeeminfo", "charger": "cfg_peblar", "resource": "system",
     "intervalS": 0, "x": 880, "y": 680, "wires": [["dbg_systeem"]]},
    debug_node("dbg_systeem", "Peblar: systeeminfo", 1060, 680, G2, status="payload"),
    {"id": "catch_fouten", "type": "catch", "z": TAB, "g": G2, "name": "fouten",
     "scope": ["peblar_dess"], "uncaught": False,
     "x": 640, "y": 760, "wires": [["dbg_fout"]]},
    debug_node("dbg_fout", "fout", 880, 760, G2, veld="error"),
]

# --- groep 4: laad nu (test) ----------------------------------------------------------
nodes += [
    {"id": "inj_laadnu_aan", "type": "inject", "z": TAB, "g": G4, "name": "laad nu AAN",
     "props": [{"p": "payload"}], "repeat": "", "crontab": "", "once": False,
     "topic": "", "payload": "1",
     "payloadType": "str", "x": 170, "y": 900, "wires": [["exec_vrmflags"]]},
    {"id": "inj_laadnu_uit", "type": "inject", "z": TAB, "g": G4, "name": "laad nu uit",
     "props": [{"p": "payload"}], "repeat": "", "crontab": "", "once": False,
     "topic": "", "payload": "0",
     "payloadType": "str", "x": 170, "y": 940, "wires": [["exec_vrmflags"]]},
    # De Settings-node van Victron kent alleen een vaste lijst paden; EvcsVrmFlags zit
    # daar niet bij. Het script zoekt zelf het device-instance van de virtuele lader op
    # en laat de vlaggen van andere laders staan.
    {"id": "exec_vrmflags", "type": "exec", "z": TAB, "g": G4,
     "name": "EvcsVrmFlags schrijven",
     "command": "python3 /data/node-red-peblar/bin/set-vrmflags.py",
     "addpay": "payload", "append": "", "useSpawn": "false", "timer": "10",
     "winHide": False, "oldrc": False, "x": 500, "y": 920,
     "wires": [["dbg_laadnu"], [], []]},
    debug_node("dbg_laadnu", "laad nu", 900, 920, G4, status="payload"),
    # victron-virtual vraagt instance EVCS_INSTANCE aan, maar krijgt een ander nummer als
    # dat bezet is. Dan ziet 'VRM-modus lezen' niets; deze controle meldt dat bij het starten.
    {"id": "inj_instance", "type": "inject", "z": TAB, "g": G4, "name": "bij start: instance controleren",
     "props": [{"p": "payload"}], "repeat": "", "crontab": "", "once": True, "onceDelay": "20",
     "topic": "", "payload": f"check {EVCS_INSTANCE}", "payloadType": "str",
     "x": 200, "y": 990, "wires": [["exec_instance"]]},
    {"id": "exec_instance", "type": "exec", "z": TAB, "g": G4,
     "name": "instance controleren",
     "command": "python3 /data/node-red-peblar/bin/set-vrmflags.py",
     "addpay": "payload", "append": "", "useSpawn": "false", "timer": "10",
     "winHide": False, "oldrc": False, "x": 500, "y": 990,
     "wires": [[], ["dbg_instance"], []]},
    debug_node("dbg_instance", "instance klopt niet", 900, 990, G4, status="payload"),
]

# --- groepen en toelichting -----------------------------------------------------------
TOELICHTING = {
    G1: ("cmt_virtueel", "Wat VRM en Dynamic ESS van ons zien", 250, 80, (
        "De virtuele lader is wat er in VRM verschijnt; de resourcemanager ernaast biedt\n"
        "Dynamic ESS de bedrijfsmodi aan waaruit hij mag kiezen.\n\n"
        "Waarom er van elke laadstand twee zijn, een bereik en een vaste: Dynamic ESS\n"
        "klemt zijn setpoint NIET op wat wij melden. Een bereikmodus komt alleen in\n"
        "aanmerking als het setpoint er precies binnen valt. Vraagt hij meer dan wij\n"
        "kunnen - 'laad nu' rekent met 3 x 32 A - dan valt die modus af, wint Standby op\n"
        "het kleinste verschil, en omdat we daar al in staan stuurt hij zelfs geen\n"
        "instructie. Er gebeurt dan niets, zonder melding. De vaste modi vangen dat op.\n\n"
        "Verander de id van 'Peblar EV-lader' nooit: VRM en Dynamic ESS zien dan een\n"
        "nieuwe lader. Kies bij een herimport altijd 'Replace', niet 'Import copy'."
    )),
    G2: ("cmt_aansturing", "Wie mag er sturen", 250, 460, (
        "'Peblar DESS-sturing' leest de paal elke 10 seconden, voedt de virtuele lader, en\n"
        "zet de handbediening uit VRM, de S2-instructies van Dynamic ESS en het tijdsblok\n"
        "van gepland laden om in een laadstroom. Welke stuurder het wordt hangt af van de\n"
        "modus in VRM:\n"
        "- Automatisch: Dynamic ESS. Valt die stil, dan valt de paal na 15 min terug.\n"
        "- Handmatig: de knoppen in VRM.\n"
        "- Geplanned laden: het tijdsblok, te kiezen met de schakelaar of de knoppen.\n\n"
        "De hoofdzekering bewaakt de Peblar zelf, met zijn lastverdeling op de P1-meter.\n"
        "De logica zit in het pakket; een update via de palette manager neemt hem mee."
    )),
    G4: ("cmt_laadnu", "Alleen om te testen", 250, 860, (
        "Bootst de knop 'laad nu' in VRM na, door de vlaggen te schrijven die VRM daarvoor\n"
        "gebruikt. Handig om te zien wat Dynamic ESS dan vraagt en welke modus hij kiest.\n\n"
        "Dit blok hoort niet bij het dagelijks gebruik; in VRM zelf zit dezelfde knop."
    )),
}
GROEPEN = {  # id: (naam, y, hoogte)
    G1: ("1. Virtuele lader (S2 resource manager)", 40, 360),
    G2: ("2. Aansturing", 420, 380),
    G4: ("3. Laad nu (test)", 820, 220),
}

for gid, (nid, naam, x, y, uitleg) in TOELICHTING.items():
    nodes.append({"id": nid, "type": "comment", "z": TAB, "g": gid, "name": naam,
                  "info": uitleg, "x": x, "y": y, "wires": []})

for gid, (naam, y, h) in GROEPEN.items():
    nodes.append({"id": gid, "type": "group", "z": TAB, "name": naam, "style": {"label": True},
                  "nodes": [n["id"] for n in nodes if n.get("g") == gid],
                  "x": 54, "y": y, "w": 1200, "h": h})

UIT.parent.mkdir(parents=True, exist_ok=True)
UIT.write_text(json.dumps(nodes, indent=2, ensure_ascii=False) + "\n")
print(f"{UIT} geschreven: {len(nodes)} nodes")
