#!/usr/bin/env python3
"""Zet of wist de CHARGE_NOW-vlag van onze virtuele lader in EvcsVrmFlags.

Nodig omdat het `dbus`-hulpprogramma van Venus een waarde met `%` als Python-object
interpreteert: `%{"100": 1}` wordt dan een dictionary en belandt als repr-tekst in de
instelling, in plaats van de JSON die Dynamic ESS verwacht.

Het device-instance lezen we van de virtuele lader zelf: victron-virtual vraagt 100
aan, maar krijgt een ander nummer als 100 al bezet is. En we lezen de huidige vlaggen
eerst, zodat die van andere laders blijven staan.

Gebruik:
  set-vrmflags.py 1            CHARGE_NOW aan
  set-vrmflags.py 0            CHARGE_NOW uit
  set-vrmflags.py check 100    exit 1 met melding als de lader een ander instance heeft
"""

import json
import sys

import dbus

PAD = "/Settings/DynamicEss/EvcsVrmFlags"
BUSITEM = "com.victronenergy.BusItem"
# victron-virtual: com.victronenergy.<type>.virtual_<node-id>; node-id uit flow/build.py.
VOORKEUR = "com.victronenergy.evcharger.virtual_virtual_evcs"
CHARGE_NOW = 1


def lees(bus, dienst, pad):
    return bus.get_object(dienst, pad).GetValue(dbus_interface=BUSITEM)


def ons_instance(bus) -> int:
    namen = [str(n) for n in bus.list_names()]
    if VOORKEUR in namen:
        dienst = VOORKEUR
    else:
        # Node-id gewijzigd bij importeren: dan alleen raden als er precies een is.
        virtueel = [n for n in namen if n.startswith("com.victronenergy.evcharger.virtual_")]
        if len(virtueel) != 1:
            raise SystemExit(f"virtuele lader niet eenduidig gevonden: {virtueel}")
        dienst = virtueel[0]
    return int(lees(bus, dienst, "/DeviceInstance"))


def main() -> int:
    args = sys.argv[1:]
    bus = dbus.SystemBus()
    instance = ons_instance(bus)

    if len(args) == 2 and args[0] == "check":
        if instance != int(args[1]):
            print(f"De virtuele lader heeft device-instance {instance}, de flow leest {args[1]}. "
                  f"Zet EVCS_INSTANCE = {instance} in flow/build.py en bouw de flow opnieuw; "
                  "anders ziet 'VRM-modus lezen' niets en voert de flow geen S2-instructies uit.",
                  file=sys.stderr)
            return 1
        print(f"device-instance {instance} klopt")
        return 0

    if len(args) != 1 or args[0] not in ("0", "1"):
        print(__doc__)
        return 2

    instelling = bus.get_object("com.victronenergy.settings", PAD)
    try:
        vlaggen = json.loads(str(instelling.GetValue(dbus_interface=BUSITEM)) or "{}")
        if not isinstance(vlaggen, dict):
            vlaggen = {}
    except ValueError:
        vlaggen = {}

    if args[0] == "1":
        vlaggen[str(instance)] = CHARGE_NOW
    else:
        vlaggen.pop(str(instance), None)

    instelling.SetValue(dbus.String(json.dumps(vlaggen)), dbus_interface=BUSITEM)
    print(instelling.GetValue(dbus_interface=BUSITEM))
    return 0


if __name__ == "__main__":
    sys.exit(main())
