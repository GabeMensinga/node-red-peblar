# node-red-contrib-peblar

Node-RED nodes for the **local REST API** of a [Peblar](https://peblar.com) EV charger:
read its state, set the charge current, with the limits Peblar itself prescribes in
between.

No runtime dependencies — only Node's own `http`/`https`. That is deliberate: it makes
installing on a Victron GX device a matter of copying a folder and restarting, without
needing npm on Venus OS.

*[Nederlandse versie van deze pagina](README.nl.md).*

## Requirements

| | |
| --- | --- |
| Node-RED | 3.0 or newer |
| Node.js | 18 or newer |
| Peblar | firmware 1.6 or newer, with the local REST API enabled |
| Venus OS | only if you run this on a Victron GX and want VRM's Vehicle Integration to read the car's state of charge: **3.90 or newer**. |
| `@victronenergy/node-red-contrib-victron` | only for the VRM/DESS example flow: **1.7.32 or newer** (EV charger charging control and S2 on the virtual EV charger). Older Venus OS images ship an older version. |

## Nodes

| Node | What it does |
| --- | --- |
| `peblar-charger` | Config node: host, token, TLS, timeout, max. current. Shares one connection (and so one rate limiter) with every node that points at it. |
| `peblar read` | `/evinterface` + `/meter`, normalised, or one raw endpoint. On a message and/or on an interval. |
| `peblar write` | Charge current or `Force1Phase`, with clamping, a write threshold, a pause limit, dry run and a fail-safe. |
| `peblar dess` | The whole Victron VRM / Dynamic ESS control in one node: reads the charger, feeds a `victron-virtual` EV charger, turns S2 instructions, manual control from VRM and a scheduled time window into a charge current, and writes with the same limits as `peblar write`. Used by the `peblar-vrm-dess` example flow. |

## Install

1. From the Node-RED editor: **Menu → Manage palette → Install**, search for
   `node-red-contrib-peblar`. Restart Node-RED afterwards; the nodes then appear under
   **Peblar** in the palette.
2. On the charger: web interface → **Advanced settings** → turn the local REST API
   **on**, set it to **ReadWrite** (otherwise every write returns 403), and copy the
   **64-character token**. The API lives at `http://<ip>/api/wlac/v1/`.
3. In Node-RED: **Import → Examples → node-red-contrib-peblar → peblar-basic** — state
   every 10 seconds, three buttons (max / 10 A / pause) into a write node in dry run,
   plus a catch node. Open the `peblar-charger` node it comes with and fill in the
   charger's IP address and the token from step 2; everything else is ready to deploy.

## Safety limits in the write node

All configurable, with these defaults:

- **Dry run is on.** The node works everything out and writes nothing. Turn it off once
  the debug output looks right.
- **Clamping** to the installation's max. current (11 kW = 16000 mA/phase), always.
- **Below 6000 mA** the charger pauses anyway — the node turns that into an explicit
  0 mA instead of quietly raising it, because raising it would start drawing current.
- **Write threshold 500 mA**: smaller differences never reach the charger. A transition
  into or out of a pause always counts as big enough.
- **At most 3 pauses per 10 minutes** (rolling window). This is literally in the Peblar
  spec, to spare the relays in both charger and vehicle. The fourth is refused, with
  `retryAfterS` in the output.
- **Fail-safe**: if no setpoint arrives for X seconds, the node falls back to a safe
  value and sends a message with `topic: "failsafe"`. Off by default; turn it on as soon
  as a controller sits above the node. A message with `topic: "dess"` stops that clock
  instead: there an energy manager is steering, one that sits above the node and watches
  itself.
- **Rate limiting**: the client stays within 5 requests/s (burst 10) and retries a 429
  once.

## Load balancing / peak shaving

Venus OS does not currently cap an installation's total power demand itself. An energy
manager driving these nodes (DESS, or something you build on top) can request charge
current without anything checking whether the connection can still take that alongside
the rest of the load at the same time — the capacity of the grid connection can be
exceeded as a result.

For now, use the **built-in load balancing feature on the Peblar charger itself**,
optionally with a connected **P1 port or another energy meter Peblar supports**, so peak
protection happens on the charger instead of (only) in this flow.

## Reason codes

The write node always emits a message, also when it wrote nothing. `reason` explains why
in plain language and follows the language Node-RED runs in. Next to it sits
`reasonCode`, a short identifier that never changes:

| `reasonCode` | Meaning |
| --- | --- |
| `written` | The charger was written to. |
| `belowThreshold` | The difference was under the write threshold. |
| `pauseLimit` | The pause limit was reached; see `retryAfterS`. The charger drops to the start current meanwhile (`fallbackMa`) and the pause is retried once there is room. |
| `dryRun` | Dry run is on, so nothing was written. |

`adjustReasonCode` says what happened to the requested value before that:
`clampedToMax`, `belowStartCurrent` or `negativeAsPause`.

**Decide on the codes, not on `reason`** — that text is translated.

## Single phase and three phase

Three-phase charging cannot go below 4140 W: 6 A is the floor of the charging standard
and it applies per phase. If only a few kWh are still needed, that is too coarse — an
energy manager trying to place 1.5 kW can do nothing with it. On one phase it starts at
1380 W.

Phase count and charge current always go to the charger in **one** PATCH. Writing them
one after another means you sit on the old phase count with the new current in between:
going from single-phase 16 A to three-phase 6 A would pass through three-phase 16 A, or
11 kW.

Switching while charging is allowed; the spec says: *"If charging is already ongoing, a
switch-over from 3 to 1 phase is done automatically by the charger."*

**Not every Peblar can switch phases**, and the API then ignores `Force1Phase`
*silently*. That is not harmless: an energy manager would plan 1380–3680 W while the
charger is charging three-phase, which is three times as much. Check
`payload.currentPhasesMa` from the read node to see how many phases actually carry
current.

## What the charger cannot know: the vehicle's state of charge

A charger learns nothing about the battery on the other side of the cable — the
standard charging interface does not carry it. These nodes are no exception:
`peblar read` reports what the *charger* sees (power, current per phase, session
energy, whether a vehicle is connected and drawing current) and nothing about the car.

That is fine as long as an energy manager only has to **react**. Dynamic ESS can steer
this charger up and down right now, because the flow registers it as a controllable
load over S2, and that alone already shifts charging towards cheap hours and solar
surplus.

It stops being enough the moment you want it to **plan**. "Be at 80% by 07:00, using
the cheapest hours" needs three things this package cannot supply: the current state of
charge, the target, and a deadline. Those have to come from the vehicle, over a
separate route:

- **Victron's Vehicle Integration in VRM** — *Preferences → Integrations → Vehicles*.
  It reads the state of charge from the car: Tesla and Volvo directly, every other brand
  through [Enode](https://enode.com). Paid per VRM site, and it needs a recent Venus
  OS — see [Requirements](#requirements). Check it against Victron's documentation
  before counting on it.
- **The manufacturer's own API**, where one exists (BMW/MINI CarData, Tesla, and
  others). More work per brand, nobody in between and no per-site fee.
- **By hand.** A departure time and a target you enter yourself, with the flow doing
  the rest. That is roughly what the scheduled-charging block in `peblar-vrm-dess`
  does: it cannot see the battery, so you tell it the window instead.

Without one of these, read the setup as *"a controllable charger for Dynamic ESS"*,
not as *"planned EV charging"*.

## On a Victron GX device (Venus OS)

This covers any GX device — Cerbo GX, Ekrano GX, Venus GX, or the GX built into a Multi
RS or Cerbo FX — since they all run Venus OS. Node-RED on Venus OS reads nodes from
`/data/home/nodered/.node-red`, and npm is available on recent versions:

```sh
ssh root@<gx-device> 'cd /data/home/nodered/.node-red && npm install node-red-contrib-peblar'
ssh root@<gx-device> 'svc -t /service/node-red-venus'
```

Node-RED only loads node code **at startup** — clicking *Deploy* refreshes your flows,
not these nodes, so a restart is needed after an upgrade.

This repository also holds `peblar-vrm-dess`, a flow that registers the charger as a
controllable EV charger in Victron VRM and Dynamic ESS over S2. All its logic lives in the
`peblar dess` node, so updating this package through the palette manager updates the
control too; the flow itself only wires the Victron and S2 nodes to it. The flow is not
shipped in the npm package, because it needs `node-red-contrib-s2` and
`node-red-contrib-victron` as well: see [`examples/peblar-vrm-dess.json`](examples/peblar-vrm-dess.json) and
[`flow/`](flow/) in the repository, with notes (in Dutch) in
[docs/vrm-dess-flow.nl.md](docs/vrm-dess-flow.nl.md).

**Upgrading from 0.3 to 0.4:** `node-red-contrib-victron` 1.7.32 (Venus OS 3.90 beta 18)
changed the virtual EV charger to two outputs: S2 messages now leave on output **2**, and
the separate charging-control output is gone. Import the new flow from
`examples/peblar-vrm-dess.json` (or move the S2 wires from output 3 to output 2 by hand).
The node now reads StartStop and SetCurrent from the charger itself. Without the rewired
flow, Dynamic ESS never completes its S2 handshake and the charger is not held back.

## Language

The editor labels, the help text and the node statuses are available in English and
Dutch. The editor follows the language set in Node-RED; runtime messages (statuses,
warnings, `reason`) follow the `lang` setting in `settings.js`, which defaults to the
locale of the machine Node-RED runs on.

Translations live in [`nodes/locales/`](nodes/locales/) — one `.json` with the strings
and one `.html` with the help text per language. A pull request with another language is
welcome; `npm test` checks that every language has exactly the same keys.

## Development

```sh
npm test            # 138 tests against a fake Peblar on localhost, no charger needed
npm run flow        # rebuild examples/peblar-vrm-dess.json from flow/
npm run deploy      # rsync to a GX device and restart Node-RED (host in $CERBO_HOST)
```

## Sources

- `peblar-openapi.yaml` v1.0 (Peblar — Prodrive Technologies), developer.peblar.com.
- Verified against an 11 kW / 3-phase Peblar: the path is `/evinterface` (not
  `/ev/interface`), the header is `Authorization: <token>` **without** `Bearer`, and the
  spec shows `http://` — which is why TLS is off by default.

## License

MIT — see [LICENSE](LICENSE).
