#!/usr/bin/env python3
"""Schrijft /Settings/DynamicEss/EvcsVrmFlags als tekst.

Nodig omdat het `dbus`-hulpprogramma van Venus een waarde met `%` als Python-object
interpreteert: `%{"100": 1}` wordt dan een dictionary en belandt als repr-tekst in de
instelling, in plaats van als de JSON die Dynamic ESS verwacht.

Gebruik:  set-vrmflags.py '{"100": 1}'
"""

import sys

import dbus

PAD = "/Settings/DynamicEss/EvcsVrmFlags"


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2

    waarde = sys.argv[1]
    bus = dbus.SystemBus()
    obj = bus.get_object("com.victronenergy.settings", PAD)
    obj.SetValue(dbus.String(waarde), dbus_interface="com.victronenergy.BusItem")
    print(obj.GetValue(dbus_interface="com.victronenergy.BusItem"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
