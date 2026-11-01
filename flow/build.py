#!/usr/bin/env python3
"""Bouwt ../examples/peblar-vrm-dess.json uit de fn_*.js-bestanden in deze map.

De indeling volgt de flow van de Victron-developer: drie groepen (virtuele lader,
metingen, aansturing) die via link-nodes aan elkaar hangen, zodat elk blok op
zichzelf te lezen is.
"""

import json
from pathlib import Path

HERE = Path(__file__).parent
UIT = HERE.parent / "examples" / "peblar-vrm-dess.json"
TAB = "peblar_vrm_tab"

# Installatiegegevens. Pas deze aan als je opstelling anders is.
PEBLAR_HOST = "192.168.88.93"
MAX_STROOM_MA = 16000          # 11 kW Peblar: 16 A per fase
EVCS_INSTANCE = 100            # device-instance van de virtuele lader (zie VRM-modus lezen)
MIN_STROOM_A = 6               # ondergrens van de laadstandaard
FASES = 3
FASESPANNING_V = 230           # moet overeenkomen met fn_modus_naar_peblar.js
VENSTER_BESTAND = "/data/peblar-state/venster.json"  # map wordt door deploy/sync.sh gemaakt

MODE_STANDBY = "7c3f0a20-0000-4000-8000-000000000001"
MODE_LADEN = "7c3f0a20-0000-4000-8000-000000000002"
TRANS_UIT = "7c3f0a20-0000-4000-8000-000000000003"
TRANS_AAN = "7c3f0a20-0000-4000-8000-000000000004"
RESOURCE_ID = "7c3f0a20-1111-4000-8000-0000000000a1"


def fn(naam: str) -> str:
    """Leest een functiebestand en vult de modus-id's in, zodat de code en de
    systeembeschrijving nooit uit elkaar kunnen lopen."""
    tekst = (HERE / f"fn_{naam}.js").read_text()
    return tekst.replace("__MODE_STANDBY__", MODE_STANDBY).replace("__MODE_LADEN__", MODE_LADEN)


def vermogensbereik(min_w_per_fase: int, max_w_per_fase: int) -> list:
    """Totaalvermogen als symmetrische driefasegrootheid.

    Moet dezelfde grootheid zijn als de meting die de virtuele lader stuurt
    (ELECTRIC.POWER.3_PHASE_SYMMETRIC); een beschrijving met andere grootheden dan
    de manager zegt te leveren mag een CEM weigeren. De getallen blijven gelijk:
    drie fasen opgeteld is wat de CEM toch al van de losse bereiken maakte.
    """
    return [{
        "commodity_quantity": "ELECTRIC.POWER.3_PHASE_SYMMETRIC",
        "start_of_range": min_w_per_fase * FASES,
        "end_of_range": max_w_per_fase * FASES,
    }]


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
            "power_ranges": vermogensbereik(MIN_STROOM_A * FASESPANNING_V,
                                            (MAX_STROOM_MA // 1000) * FASESPANNING_V),
            "abnormal_condition_only": False,
        },
    ],
    # Heen en terug mag altijd; de pauzelimiet van de Peblar (3 per 10 min) wordt
    # door de schrijf-node bewaakt, niet door S2.
    "transitions": [
        {"id": TRANS_UIT, "from": MODE_LADEN, "to": MODE_STANDBY,
         "abnormal_condition_only": False, "blocking_timers": [], "start_timers": []},
        {"id": TRANS_AAN, "from": MODE_STANDBY, "to": MODE_LADEN,
         "abnormal_condition_only": False, "blocking_timers": [], "start_timers": []},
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
     "manufacturer": "Peblar", "model": "Peblar Home", "firmwareVersion": "1.0.0",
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
        "Drie blokken:\n"
        "1. Virtuele lader - wat VRM en Dynamic ESS zien, plus de S2-resourcemanager.\n"
        "2. Metingen - de echte Peblar uitlezen en doorgeven aan de virtuele lader.\n"
        "3. Aansturing - instructies en handbediening omzetten naar een laadstroom.\n"
        "4. Gepland laden - binnen een gekozen tijdsblok laden.\n\n"
        "VOORDAT JE DIT AANZET:\n"
        "- Vul het API-token van de Peblar in bij de laadpaal-config (webinterface,\n"
        "  Geavanceerde instellingen) en zet de lokale API op ReadWrite.\n"
        "- De schrijf-node staat in DRY-RUN. Hij rekent alles door en schrijft niets.\n"
        "  Zet dat pas uit als de debug-uitvoer klopt en niets anders meer naar dezelfde\n"
        "  paal schrijft - nooit twee schrijvers tegelijk.\n"
        "\n"
        "AANPASSEN VOOR JOUW INSTALLATIE:\n"
        "- resourceId in de s2-rm-config MOET uniek zijn per installatie. Laat niet twee\n"
        "  systemen hetzelfde id gebruiken; genereer een eigen UUID.\n"
        "- host van de laadpaal, en de max. stroom (16000 mA voor 11 kW, 32000 voor 22 kW)\n"
        "  plus het aantal fasen. Die bepalen ook het vermogensbereik in de OMBC-modi.\n"
        "- de drie tijdsblokken en de naam van de schakelaar bij Gepland laden.\n"
    ),
})

# --- groep 1: virtuele lader ----------------------------------------------------------
G1 = "grp_virtueel"
nodes.append({
    "id": G1, "type": "group", "z": TAB, "name": "Virtuele lader (S2 resource manager)",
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
    "id": G2, "type": "group", "z": TAB, "name": "Metingen van de echte lader",
    "style": {"label": True}, "nodes": ["peblar_read", "fn_naar_virtueel", "lk_out_metingen", "lk_out_modus", "dbg_peblar"],
    "x": 54, "y": 519, "w": 1092, "h": 202,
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
]

# --- groep 3: aansturing --------------------------------------------------------------
G3 = "grp_aansturing"
nodes.append({
    "id": G3, "type": "group", "z": TAB, "name": "Aansturing van de echte lader",
    "style": {"label": True}, "nodes": [
        "lk_in_ev_control", "lk_in_instr", "fn_handbediening", "fn_modus_s2",
        "peblar_write", "fn_bevestiging", "dbg_bevestiging", "catch_fouten", "dbg_fout",
        "in_modus", "fn_modus", "lk_out_modus_antwoord",
        "inj_laadnu_aan", "inj_laadnu_uit", "fn_laadnu", "out_vrmflags",
    ],
    "x": 54, "y": 759, "w": 1092, "h": 422,
})

nodes += [
    link_in("lk_in_ev_control", "handbediening", 130, 840, G3, ["lk_out_ev_control"], [["fn_handbediening"]]),
    link_in("lk_in_instr", "S2-instructies", 130, 940, G3, ["lk_out_instr"], [["fn_modus_s2"]]),
    function_node("fn_handbediening", "Handbediening -> Peblar", "handbediening",
                  360, 840, 1, [["peblar_write"]], G3),
    # Tweede uitgang beantwoordt een ModeRequest met de modus die de paal nu draait.
    function_node("fn_modus_s2", "S2-instructie -> Peblar", "modus_naar_peblar",
                  360, 940, 2, [["peblar_write"], ["lk_out_modus_antwoord"]], G3),
    link_out("lk_out_modus_antwoord", "modus melden", 620, 1000, G3, ["lk_in_modus_melden"]),
    {"id": "peblar_write", "type": "peblar-write", "z": TAB, "g": G3,
     "name": "Peblar: laadstroom zetten", "charger": "cfg_peblar", "action": "current",
     "unit": "mA", "dryRun": True, "writeThresholdMa": 500, "maxCurrentMa": 0,
     "minStartMa": MIN_STROOM_A * 1000, "maxPauses": 3, "pauseWindowMin": 10,
     "failSafeS": 1800, "failSafeMa": 0,
     "x": 650, "y": 890, "wires": [["fn_bevestiging"]]},
    # Tweede uitgang gaat terug naar s2-ombc: ModeConfirmation, zodat de CEM weet dat
    # zijn instructie echt is uitgevoerd in plaats van te blijven wachten.
    function_node("fn_bevestiging", "Bevestiging op terugkoppeling", "bevestiging",
                  900, 890, 2, [["dbg_bevestiging"], ["s2_ombc"]], G3),
    debug_node("dbg_bevestiging", "Bevestiging", 1000, 970, G3, status="payload.reden"),
    # Leest de modus van onze eigen virtuele lader. Service en pad moeten een keer
    # gekozen worden in de node: het device-instance verschilt per installatie en
    # verandert als je deze flow opnieuw importeert.
    {"id": "in_modus", "type": "victron-input-evcharger", "z": TAB, "g": G3,
     "name": "VRM-modus lezen", "outputs": 1, "client": "victron-client-id",
     "service": "", "path": "/Mode", "serviceObj": None, "pathObj": None,
     "initial": None, "onlyChanges": False, "roundValues": "no", "rateLimit": 0,
     "x": 200, "y": 1000, "wires": [["fn_modus"]]},
    function_node("fn_modus", "Modus onthouden", "modus_onthouden", 450, 1000, 1,
                  [["fn_venster"]], G3),

    {"id": "catch_fouten", "type": "catch", "z": TAB, "g": G3, "name": "fouten",
     "scope": ["peblar_read", "peblar_write"], "uncaught": False,
     "x": 650, "y": 1000, "wires": [["dbg_fout"]]},
    debug_node("dbg_fout", "fout", 800, 1000, G3, veld="error"),

    # "Laad nu": zet de CHARGE_NOW-vlag van Dynamic ESS. Laadt maximaal, zonder naar
    # prijzen te kijken, maar wel via de normale S2-route - handig om te zien of de
    # hele instructieketen werkt.
    {"id": "inj_laadnu_aan", "type": "inject", "z": TAB, "g": G3, "name": "laad nu AAN",
     "props": [{"p": "payload"}], "repeat": "", "crontab": "", "once": False,
     "topic": "", "payload": json.dumps({"instance": EVCS_INSTANCE, "aan": True}),
     "payloadType": "json", "x": 200, "y": 1060, "wires": [["fn_laadnu"]]},
    {"id": "inj_laadnu_uit", "type": "inject", "z": TAB, "g": G3, "name": "laad nu uit",
     "props": [{"p": "payload"}], "repeat": "", "crontab": "", "once": False,
     "topic": "", "payload": json.dumps({"instance": EVCS_INSTANCE, "aan": False}),
     "payloadType": "json", "x": 200, "y": 1110, "wires": [["fn_laadnu"]]},
    function_node("fn_laadnu", "Laad nu", "laadnu", 430, 1085, 1, [["out_vrmflags"]], G3),
    {"id": "out_vrmflags", "type": "victron-output-settings", "z": TAB, "g": G3,
     "name": "EvcsVrmFlags", "outputs": 0, "client": "victron-client-id",
     "service": "com.victronenergy.settings", "path": "/Settings/DynamicEss/EvcsVrmFlags",
     "serviceObj": None, "pathObj": None, "initial": None, "onlyChanges": False,
     "x": 680, "y": 1085, "wires": []},
]

# --- groep 4: gepland laden -----------------------------------------------------------
# Zelfvoorzienend: de virtuele schakelaar hoort bij deze groep, zodat het tijdsblok ook
# vanuit VRM en de Remote Console te kiezen is.
G4 = "grp_venster"
VENSTERS = ["23:00-07:00", "00:00-06:00", "22:00-06:00"]

nodes.append({
    "id": G4, "type": "group", "z": TAB, "name": "Gepland laden",
    "style": {"label": True}, "nodes": [
        "cmt_venster", "sw_venster", "inj_v0", "inj_v1", "inj_v2",
        "inj_venster_uit", "inj_minuut", "fn_venster", "dbg_venster",
        "json_venster", "file_venster", "inj_herstel", "file_lezen", "json_herstel",
    ],
    "x": 54, "y": 1099, "w": 1092, "h": 442,
})

nodes += [
    {"id": "cmt_venster", "type": "comment", "z": TAB, "g": G4,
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

    {"id": "sw_venster", "type": "victron-virtual-switch", "z": TAB, "g": G4,
     "name": "EV Laden venster", "outputs": 2,
     "switch_1_type": 6, "switch_1_initial": 0,
     "switch_1_label": json.dumps(VENSTERS),
     "switch_1_customname": "EV-laden Tijdsblok", "switch_1_group": "Autolader",
     "switch_1_include_measurement": False, "switch_1_rgb_color_wheel": False,
     "switch_1_cct_wheel": False, "switch_1_show_ui_input": 1,
     "switch_1_passthrough_mode": "auto_only",
     "x": 220, "y": 1210, "wires": [[], ["fn_venster"]]},

    {"id": "inj_v0", "type": "inject", "z": TAB, "g": G4, "name": "Venster " + VENSTERS[0],
     "props": [{"p": "payload"}], "repeat": "", "crontab": "", "once": False,
     "topic": "", "payload": "0", "payloadType": "num", "x": 220, "y": 1270, "wires": [["fn_venster"]]},
    {"id": "inj_v1", "type": "inject", "z": TAB, "g": G4, "name": "Venster " + VENSTERS[1],
     "props": [{"p": "payload"}], "repeat": "", "crontab": "", "once": False,
     "topic": "", "payload": "1", "payloadType": "num", "x": 220, "y": 1310, "wires": [["fn_venster"]]},
    {"id": "inj_v2", "type": "inject", "z": TAB, "g": G4, "name": "Venster " + VENSTERS[2],
     "props": [{"p": "payload"}], "repeat": "", "crontab": "", "once": False,
     "topic": "", "payload": "2", "payloadType": "num", "x": 220, "y": 1350, "wires": [["fn_venster"]]},
    {"id": "inj_venster_uit", "type": "inject", "z": TAB, "g": G4, "name": "niet gepland laden",
     "props": [{"p": "payload"}, {"p": "topic", "vt": "str"}], "repeat": "", "crontab": "", "once": False,
     "topic": "venster", "payload": "{\"actief\":false}", "payloadType": "json",
     "x": 220, "y": 1400, "wires": [["fn_venster"]]},
    {"id": "inj_minuut", "type": "inject", "z": TAB, "g": G4, "name": "elke minuut",
     "props": [{"p": "payload"}, {"p": "topic", "vt": "str"}], "repeat": "60", "crontab": "", "once": True, "onceDelay": "20",
     "topic": "tik", "payload": "", "payloadType": "date",
     "x": 220, "y": 1440, "wires": [["fn_venster"]]},

    function_node("fn_venster", "Venster -> Peblar", "venster", 520, 1310, 2,
                  [["peblar_write", "dbg_venster"], ["json_venster"]], G4),
    debug_node("dbg_venster", "venster", 790, 1380, G4, status="payload"),

    # De keuze overleeft zo een herstart van Node-RED: flowcontext staat alleen in
    # geheugen, en de schakelaar in VRM zou daarna iets anders tonen dan de flow doet.
    {"id": "json_venster", "type": "json", "z": TAB, "g": G4, "name": "",
     "action": "str", "property": "payload", "x": 790, "y": 1440, "wires": [["file_venster"]]},
    {"id": "file_venster", "type": "file", "z": TAB, "g": G4, "name": "keuze bewaren",
     "filename": VENSTER_BESTAND, "filenameType": "str", "appendNewline": True,
     "createDir": True, "overwriteFile": "true", "encoding": "none",
     "x": 950, "y": 1440, "wires": [[]]},
    {"id": "inj_herstel", "type": "inject", "z": TAB, "g": G4, "name": "keuze terughalen",
     "props": [{"p": "payload"}], "repeat": "", "crontab": "", "once": True, "onceDelay": "8",
     "topic": "", "payload": "", "payloadType": "date",
     "x": 220, "y": 1170, "wires": [["file_lezen"]]},
    {"id": "file_lezen", "type": "file in", "z": TAB, "g": G4, "name": "bewaarde keuze",
     "filename": VENSTER_BESTAND, "filenameType": "str", "format": "utf8",
     "chunk": False, "sendError": False, "encoding": "none", "allProps": False,
     "x": 440, "y": 1170, "wires": [["json_herstel"]]},
    {"id": "json_herstel", "type": "json", "z": TAB, "g": G4, "name": "",
     "action": "obj", "property": "payload", "x": 640, "y": 1170, "wires": [["fn_venster"]]},
]

UIT.parent.mkdir(parents=True, exist_ok=True)
UIT.write_text(json.dumps(nodes, indent=2, ensure_ascii=False) + "\n")
print(f"{UIT} geschreven: {len(nodes)} nodes")
