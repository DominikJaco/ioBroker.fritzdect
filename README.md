# NOT WORKING 
# DO NOT USE 
# under construction
# umbau auf rest-api






![Logo](admin/fritzdect_logo.png)

# ioBroker.fritzdect

[![NPM version](http://img.shields.io/npm/v/iobroker.fritzdect.svg)](https://www.npmjs.com/package/iobroker.fritzdect)
[![Downloads](https://img.shields.io/npm/dm/iobroker.fritzdect.svg)](https://www.npmjs.com/package/iobroker.fritzdect)
![Number of Installations (latest)](http://iobroker.live/badges/fritzdect-installed.svg)
![Number of Installations (stable)](http://iobroker.live/badges/fritzdect-stable.svg)
[![Known Vulnerabilities](https://snyk.io/test/github/foxthefox/ioBroker.fritzdect/badge.svg)](https://snyk.io/test/github/foxthefox/ioBroker.fritzdect)

**Tests:** ![Test and Release](https://github.com/foxthefox/ioBroker.fritzdect/workflows/Test%20and%20Release/badge.svg)

Fritzbox DECT adapter for ioBroker

## Setup

IP-address and password of Fritzbox should be defined via admin page, before the first start of the instance.
The IP-address must be written with leading 'http://'

The devices are detected automatically during startup of fritzdect instance. If devices are added to the fritzbox during a running adapter instance, then please restart the adapter for object creation.

Several permissions have to be set in the fritzbox in order to interact with the adapter!

If the polling interval is set to 0 in the adapter configuration, automatic cyclic polling is disabled and updates are performed only on demand (via the `update` command).

A german explanatory doc is available here: [install_de](./docs/de/install.md)

The widget requires that also vis-metro and vis-jqui-mfd are installed

## Common Issues / Frequently Asked Questions

1.  Fritzbox returned '00000000' no login possible. possible reasons:

    The fritzbox allows only a limited number of logins in a timeframe.
    There are no appropriate user rights set in the fritzbox.
    There is a time elapsing in the fritzbox blocking the logins.
    A german doc is available here: [troubleshooting](./docs/de/troubleshooting.md)

2.  using https would result in:

          { error: { [Error: self signed certificate] code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }

    to overcome this, the option "rejectUnauthorized: false" is used in the https.request.

## Thermostat

### Fritzbox AHA API

The API of fritzbox has the following access:

- sethkrtsoll
    - 8-28°C for automatic control
    - greater 28°C (254=ON)
    - greater 28°C (253=OFF)

These settings are covered by the hkrmode and the 3 buttons. The activation lasts as long there is no other command or programmed sequence.

Additionally there is the access to:

- windowopenactiv
- boostactive

These are indications as well as commands (sethkrwindowopen,sethkrboost) and when commanded they act with the provided time limit (max. 24h).
For activation of boost/windowopen the following sequence applies:

- set the activetime to the desired value in minutes
- activate the activ (from false -> true)
- the acteendtime changes to the target
  For deactivation of boost/windowopen the following sequence applies:
- deactivate the activ (from true -> false)
- the acteendtime changes to unixtime=0

### fritzdect implementation

From the above API possibilities the thermostat has different modes in point of view of iobroker.adapter:

- auto (temperature control), to be set by hkrmode (0) or button "setmodeauto" -> the tsoll value will be used!
- night if tsoll = absenk
- comfort if tsoll = komfort
- on (full open), to be set by hkrmode (2) or button "setmodeon"
- off (full close), to be set by hkrmode (1) or button "setmodeoff"
- boost (full open for limited time), detected by feedback boostactive, can be set by boostactive (false->true)
- windowopen (full closed for defined time), detected by feedback windowopenactiv, can be set be windowopenactiv (false->true)
- holiday (temp control), detected by holidayactive
- summer (temp control), detected by summeractive

## ioBroker objects

objects in _italic_ are not part of all fritz.box configurations
objects in **bold** are datapoints from the adapter

The datapoints are created on the basis of the returned values of the Fritz AHA API. All groups or devices start wirth "DECT\_".

### devices or groups

| Object                     | Value   | settable | Description                                   | DECT2x0 | DECT3x0 | DECT400 | DECT440 | DECT500 | Blinds | Contact |
| -------------------------- | ------- | :------: | --------------------------------------------- | ------- | ------- | ------- | ------- | ------- | ------ | ------- |
| id                         | text    |    -     | internal id of device                         | DECT2x0 | DECT3x0 | DECT400 | DECT440 | DECT500 | Blinds | Contact |
| name                       | text    |    -     | name of device                                | DECT2x0 | DECT3x0 | DECT400 | DECT440 | DECT500 | Blinds | Contact |
| productname                | text    |    -     | product name                                  | DECT2x0 | DECT3x0 | DECT400 | DECT440 | DECT500 | Blinds | Contact |
| manufacturer               | text    |    -     | product manufacturer                          | DECT2x0 | DECT3x0 | DECT400 | DECT440 | DECT500 | Blinds | Contact |
| fwversion                  | text    |    -     | product FW version                            | DECT2x0 | DECT3x0 | DECT400 | DECT440 | DECT500 | Blinds | Contact |
| mode                       | text    |    -     | mode, manuell or auto                         | DECT2x0 | DECT3x0 |         |         |         |        |         |
| present                    | boolean |    -     | true/false -> connected/not available         | DECT2x0 | DECT3x0 | DECT400 | DECT440 | DECT500 | Blinds | Contact |
| _txbusy_                   | boolean |    -     | true/false -> cmd sending active/not active   | DECT2x0 | DECT3x0 | DECT400 | DECT440 | DECT500 | Blinds | Contact |
| _batterylow_               | boolean |    -     | battery status                                |         | DECT3x0 | DECT400 | DECT440 |         |        | Contact |
| _battery_                  | number  |    -     | actual capacity in %                          |         | DECT3x0 | DECT400 | DECT440 |         |        | Contact |
| state                      | boolean |   -/x    | true/false                                    | DECT2x0 |         |         |         | DECT500 | Blinds | Contact |
| power                      | number  |    -     | actual power in W                             | DECT2x0 |         |         |         |         |        |         |
| energy                     | number  |    -     | actual energy consumption in Wh               | DECT2x0 |         |         |         |         |        |         |
| _voltage_                  | number  |    -     | actual voltage in V                           | DECT2x0 |         |         |         |         |        |         |
| lock                       | boolean |    -     | UI/API lock                                   | DECT2x0 | DECT3x0 |         |         |         |        |         |
| devicelock                 | boolean |    -     | Button lock                                   | DECT2x0 | DECT3x0 |         |         |         |        |         |
| _celsius_                  | number  |    -     | actual temperature in °C                      | DECT2x0 | DECT3x0 |         | DECT440 |         |        |         |
| _offset_                   | number  |    -     | offset temperature in °C                      | DECT2x0 | DECT3x0 |         | DECT440 |         |        |         |
| _rel_humidity_             | number  |    -     | relative humidity %                           |         |         |         | DECT440 |         |        |         |
| tist                       | number  |    -     | actual temperature in °C                      |         | DECT3x0 |         |         |         |        |         |
| tsoll                      | number  |    x     | target temperature in °C                      |         | DECT3x0 |         |         |         |        |         |
| komfort                    | number  |    -     | comfort temperature in °C                     |         | DECT3x0 |         |         |         |        |         |
| absenk                     | number  |    -     | night temperature in °C                       |         | DECT3x0 |         |         |         |        |         |
| **hkrmode**                | number  |    x     | 0=AUTO/1=OFF/2=ON state of thermostat         |         | DECT3x0 |         |         |         |        |         |
| **lasttarget**             | number  |    -     | last target temperature in °C                 |         | DECT3x0 |         |         |         |        |         |
| errorcode                  | number  |    -     | errorcode                                     |         | DECT3x0 |         |         |         |        |         |
| **operationlist**          | string  |    -     | list of possible modes                        |         | DECT3x0 |         |         |         |        |         |
| **operationmode**          | string  |    -     | actual mode                                   |         | DECT3x0 |         |         |         |        |         |
| _windowopenendtime_        | time    |    -     | time when open window status ends             |         | DECT3x0 |         |         |         |        |         |
| _windowopenactiv_          | boolean |    x     | status and cmd of window open detection       |         | DECT3x0 |         |         |         |        |         |
| **windowopenactivetime**   | number  |    x     | time (minutes) when activation of window open |         | DECT3x0 |         |         |         |        |         |
| _boostactive_              | boolean |    x     | boost mode active status and cmd              |         | DECT3x0 |         |         |         |        |         |
| _boostactiveendtime_       | time    |    -     | time when boost status ends                   |         | DECT3x0 |         |         |         |        |         |
| **boostactivetime**        | number  |    x     | time (minutes) when activation of boost       |         | DECT3x0 |         |         |         |        |         |
| **adaptiveHeatingRunning** | boolean |    -     | adaptive heating status                       |         | DECT3x0 |         |         |         |        |         |
| **adaptiveHeatingActive**  | boolean |    -     | adaptive heating status                       |         | DECT3x0 |         |         |         |        |         |
| **setmodeauto**            | boolean |    x     | set Auto                                      |         | DECT3x0 |         |         |         |        |         |
| **setmodeon**              | boolean |    x     | set On                                        |         | DECT3x0 |         |         |         |        |         |
| **setmodeoff**             | boolean |    x     | set Off                                       |         | DECT3x0 |         |         |         |        |         |
| _summeractive_             | boolean |    -     | summer program status                         |         | DECT3x0 |         |         |         |        |         |
| _holidayactive_            | boolean |    -     | holiday program status                        |         | DECT3x0 |         |         |         |        |         |
| _tchange_                  | number  |    -     | temp with next change in °C                   |         | DECT3x0 |         |         |         |        |         |
| _endperiod_                | time    |    -     | time when next change is active               |         | DECT3x0 |         |         |         |        |         |
| supported_modes            | number  |    -     | supported colormodes                          |         |         |         |         | DECT500 |        |         |
| _fullcolorsupport_         | boolean |    -     | fullcolorsupport                              |         |         |         |         | DECT500 |        |         |
| _mapped_                   | boolean |    -     | indication mapped                             |         |         |         |         | DECT500 |        |         |
| _unmapped_hue_             | number  |    x     | unmapped hue value                            |         |         |         |         | DECT500 |        |         |
| _unmapped_saturation_      | number  |    x     | unmapped saturation value                     |         |         |         |         | DECT500 |        |         |
| current_mode               | number  |    -     | actual colormode                              |         |         |         |         | DECT500 |        |         |
| level                      | number  |    x     | level 0-255                                   |         |         |         |         | DECT500 | Blinds |         |
| levelpercentage            | number  |    x     | level 0-100 %                                 |         |         |         |         | DECT500 | Blinds |         |
| hue                        | number  |    x     | color 0-359                                   |         |         |         |         | DECT500 |        |         |
| saturation                 | number  |    x     | saturation 0-255                              |         |         |         |         | DECT500 |        |         |
| temperature                | number  |    x     | color temperature (white mode)                |         |         |         |         | DECT500 |        |         |
| lastpressedtimestamp       | time    |    -     | timestamp                                     |         |         | DECT400 | DECT440 |         |        | Contact |
| **blindsopen**             | boolean |    x     | target open                                   |         |         |         |         |         | Blinds |         |
| **blindsclose**            | boolean |    x     | target close                                  |         |         |         |         |         | Blinds |         |
| **blindsstop**             | boolean |    x     | target stop                                   |         |         |         |         |         | Blinds |         |
| lastalertchgtimestamp      | time    |    -     | timestamp                                     |         |         |         |         |         | Blinds |         |
| _enpositionsset_           | boolean |    -     | status configuration                          |         |         |         |         |         | Blinds |         |
| _mode_                     | text    |    -     | modus                                         |         |         |         |         |         | Blinds |         |

### stats (part of device)

| Object   | Value  | settable | Description                       |
| -------- | ------ | :------: | --------------------------------- |
| count    | number |    -     | count of the values in array      |
| grid     | number |    -     | time between values in array in s |
| datatime | number |    -     | reference timestamp for array     |
| stats    | array  |    -     | array of values                   |

Above is available for power and voltage.
Additional the energy has monthly and daily array and their belonging descriptive data.
Furthermore for energy the array values are summed up for:

- today
- last 31 days
- month to date
- last 12 month
- year to date

### groups

| Object         | Value   | settable | Description                   |
| -------------- | ------- | :------: | ----------------------------- |
| masterdeviceid | text    |    -     | internal id of group          |
| members        | text    |    -     | member id's of group          |
| masterdeviceid | boolean |    -     | cmd sending active            |
| synchronized   | boolean |    -     | devices of group are synchron |

### templates

| Object       | Value   | settable | Description                           |
| ------------ | ------- | :------: | ------------------------------------- |
| toggle       | boolean |    x     | toggle switch for template activation |
| lasttemplate | text    |    -     | last confirmed template               |

### routines

| Object | Value   | settable | Description                          |
| ------ | ------- | :------: | ------------------------------------ |
| active | boolean |    x     | toggle switch for routine activation |

## Manual Update

It is possible to trigger a manual update, for example between polling intervals or when polling is disabled.
To do this, send a message with the text "update" and no parameters to the adapter instance.
The optional callback will be executed once the update is complete.

Below is an example demonstrating how to trigger the manual update:

```javascript
sendTo('fritzdect.0', 'update', null, e => {
    if (e['result']) {
        // update successful
    } else {
        console.log(e['error']);
    }
});
```

### Diagnostic replies

For compatibility, the legacy AHA `devices` callback returns XML in `error` even on success. In REST mode, `devices` returns JSON text in `result`. Check the configured mode before parsing these replies. The manual `update` command returns `result: true` on success in both modes.

## API limitations

- Boost and WindowOpen can only be set for the next 24h. time=0 is cancelling the command
- updates to the thermostat are within a 15min range, depending on the previous communication of thermostat with fritzbox the next cycle is sooner or later, but definitely not imediately after an ioBroker intervention
- if a windowopenactiv is set on a thermostat, which is part of a group, then the whole group and its thermostats is set to windowopenactiv (function inside the FB)
- only a few color temperatures are accepted (mapped already be the API to valid ones)
- Available colors depend on the lamp. Use `getcolordefaults` for AHA presets or `colorPalette` for REST presets.

## Write only on changes to the objects

This is a new feature to write only the changes to the objects. It reduces the logging and might be useful.
If it is activated, a different feedback must be present to the actual state. Introducing a hysteresis makes not really practicable:

- if temperatures have a change, it is a change and the 0.5° step does not need a threshold
- values which are increasing over time would need an absolut threshold and not in %
- values scaled to 100 are transmitted in steps of 1, so a threshold of 1% is capturing the same steps
  otherwise it is more complex and individually to be parametrized.

## 3rd party devices (HAN-FUN, ZigBee)

These devices are split into a device and an unit (the function itself). The device has usually no interactions and therefore is not created in the adapter. The information portion and datapoints (i.e. battery status) of the device is merged into the unit. The id shown in the adapter belongs to the unit (which is not shown in the FB-App).

## Known Adapter Limitations:

- Not all FW-versions of fritz.box support all objects.
- use exclude possibility in adapter config, to disable communication related to newer functions
- some datapoints are unavailable in newer FB-FW-versions (i.e. buttons of DECT440)

## Additional lamp and blind controls

- REST color lamps with a usable palette accept a JSON string such as `{"hue":359,"saturation":200}` on `nearestColor`. The adapter selects the closest preset on the hue/saturation disk. Existing color controls are unchanged.
- For blinds, use `blindAlertActive`, `blindObstacle`, `blindOverheat` and `blindAlertMask` to distinguish alarms. AHA supplies a bit mask. REST reports named alerts. Unknown data is represented by `null`. The legacy `state` keeps its previous behavior.

## REST thermostat controls

Enable **Use Smart Home REST API (preview)** in the instance settings. AHA remains the default.
Advanced device settings are enabled by default in REST mode. The other four options are off.
Enabling an editor reads the existing schedule. Only an explicit write to `timer.apply` sends a plan.

| Option | Effect |
| --- | --- |
| Advanced device settings | Write `offset` for internal sensors (−5 to +5 °C in 0.5 °C steps), numeric `komfort` and `absenk`, `adaptiveHeatingActive` and `devicelock` where supported. The adapter verifies each write. |
| Thermostat schedules | Choose Off, Compact or Individual periods (Blockly) per instance. The editor appears on thermostats and groups reporting a compatible timer. |
| Additional timestamps | Include measurement and event timestamps, Unix mode end times, `timer.nextMode` and `timer.nextTemperature`. |
| Connection diagnostics | Include `info.lastSuccessfulPoll`, `info.failedPolls`, `info.lastError`, `isDeviceSubscribedLocally` and `lastConnectionTime`. |
| Raw data (JSON) | Include the unit snapshot `rawUnit`, `timer.weekly` in the original minute format and `timer.mode`. These are read-only and can include device identifiers and names. |

**Upgrading from rest.15** — move offset writes from `offsetSet` to `offset`. Existing objects and history remain in place. Disabled options stop updating their extra states and withdraw their write access. Enable the corresponding option for scripts that read those states. `info.connection`, `timer.nextChange` (Unix seconds), `endperiod` (local date and time) and `tchange` (°C) remain available.

### Editing a heating schedule

- **Compact** — write comfort periods to `DECT_<AIN>.timer.monday.periods`, for example `10:00-13:00, 17:30-24:00`. An empty day uses the reduced preset all day.
- **Blockly** — edit `timer.monday.period1.start`, `.end` and `.enabled`. Write `true` to `timer.monday.add` to create a disabled slot. Fill in both times and enable it. Disable an existing slot to keep its ID for scripts.
- Set `timer.enabled` to choose weekly operation or manual mode. Switching the editor off in Admin leaves the thermostat unchanged.
- Write `true` to `timer.apply` to validate, send and read back the schedule, or to `timer.discard` to reload. Check `timer.status` for `saved`, `pending`, `conflict` or `unavailable`. Edits survive polls. A restart reloads the device schedule. A conflicting external edit requires a reload.
- Use 15-minute steps. Split overnight periods at midnight. The adapter joins the two pieces before counting the four permitted switches per preset per day. Use manual mode to turn off scheduling.

See the [German guide](docs/de/install.md) for examples and migration details.

## Changelog

### 2.7.0-rest.16 (local preview)

- Add optional compact and Blockly schedule editors with explicit apply, discard and readback. Make supported thermostat settings writable directly. Replace the preview-only `offsetSet` command with `offset` and make timestamps, diagnostics and raw data optional.

### 2.7.0-rest.15 (local preview)

- Show the source and duration of REST login delays. Honor HTTP 429 Retry-After on login. Log session rights, initial poll counts and recovery. The read-only `info.lastError` reports the latest poll failure and clears on success.

### 2.7.0-rest.14 (local preview)

- Convert legacy text values for `boostactivetime` and `windowopenactivetime` to numeric minutes at startup in AHA and REST. Preserve valid per-device durations in REST mode.

### 2.7.0-rest.13 (local preview)

- Reconcile presence and writable controls after restarts, outages and capability changes. Combine consecutive queued thermostat set points. Failed commands return a state with quality 65 without retrying the write. A saved schedule for the same UID carries quality 64 when the configuration read fails.

### 2.7.0-rest.12 (local preview)

- Decode AHA blind alarm bits and REST alert names into four additional read-only states without changing legacy `state`.

### 2.7.0-rest.11 (local preview)

- Add an opt-in REST `nearestColor` JSON command and read-only `colorPalette`. Existing hue, saturation and free-color commands keep their behavior.

### 2.7.0-rest.10 (local preview)

- Audit AHA control paths and types, align channel roles, preserve blind operating modes and handle closed contacts. See the [German compatibility report](./docs/de/rest-kompatibilitaet.md).

### 2.7.0-rest.9 (local preview)

- Expose lamp modes and presets, button event times, meter directions, individual measurement times and smart meter status (#625, #708, #315, #639).

### 2.7.0-rest.8 (local preview)

- Distinguish the set point from MAX, OFF, boost and window mode without changing numeric tsoll or hkrmode semantics (#486, #797, #504).

### 2.7.0-rest.7 (local preview)

- Expose read-only thermostat schedules and next changes for individual units and groups (#798).

### 2.7.0-rest.6 (local preview)

- Count failed REST polls, record the last successful poll, limit automatic warnings and respect login block times on both challenge and response (#844, #853).

### 2.7.0-rest.5 (local preview)

- Normalize legacy thermostat targets (#322), clear inactive presets (#559), ignore one conflicting switch sample within five seconds (#308) and use the dimmer role for lamp percentages (#708).

### 2.7.0-rest.4 (local preview)

- Add an optional interactive `--offset-test` for one ungrouped thermostat. Confirm with `TEST` to change the offset by 0.5 °C, read it back, attempt to restore the original value and compare the weekly schedule. Check the original value manually if interrupted.
- Existing adapter behavior and read-only checks remain unchanged. See the [German guide](./docs/de/install.md) for the procedure.

### 2.7.0-rest.3 (local preview)

- Treat FRITZ!OS error 3001 as a permission denial. Skip alternative UID spellings for that request and keep polling other units.
- Use `node test/rest-live.js http://fritz.box USER --rights` to check session permissions without reading or controlling devices. The overview test also shows these permissions.

### 2.7.0-rest.2 (local preview)

- On HTTP 400 for a numeric DECT unit, try alternate UID spellings for GET requests. Verify the returned unit before using its path. Never retry a write.
- The read-only `--overview` check reports the lookup results for thermostat configuration and one individual unit without printing identifiers.

### 2.7.0-rest.1 (local preview)

- Enable **Use Smart Home REST API (preview)** per instance for discovery, polling, controls and diagnostics. AHA remains the default. No automatic fallback or change of host occurs.
- REST uses the existing AIN-based channels for thermostats, groups, blinds, switches, lights, sensors, meter statistics, templates and routines. REST-only states include `restUid`, `lastInfoTime`, `lastConnectionTime` and `offsetSet` for compatible thermostats.
- Test the new client without sending control commands with `node test/rest-live.js http://fritz.box USER --overview`. Omit USER for password-only gateways. See the [German guide](./docs/de/install.md) for limitations and rollback.

### 2.7.0-rest.0 (local preview)

- Use **REST devices** in the adapter's debugging section to query the physical devices once with the current session.
  The result includes the raw `lastConnectionTime` when available. It does not establish when the temperature was last measured.
  No automatic REST requests are made. Existing AHA polling, commands and states are unchanged.
- See the [German test instructions](./docs/de/install.md) for a standalone read-only check.

### 2.6.3 (npm)

- (reloxx13) Existing FRITZ!Box passwords are moved to encrypted storage at the first enabled startup. The instance restarts once. If you set a new password in Admin before the first startup, that password takes precedence. When downgrading to a version without encrypted password support, re-enter the password in the older version's configuration.
- (foxthefox, reloxx13) update to comply with repo checker
- (reloxx13) Adapter requires node.js >= 22 now
- (reloxx13) Ignore stale switch status after a command
- (reloxx13) Expose FRITZ lamp brightness as a dimmer
- (reloxx13) Accept zero in lamp color commands
- (reloxx13) Migrate the legacy energy timestamp limit in place
- (reloxx13) Preserve individual outlet names when merging multi-unit devices
- (reloxx13) Calculate year-to-date and month-to-date energy correctly
- (reloxx13) Isolate compact instances and harden polling
- (reloxx13) Normalize legacy thermostat target values
- (reloxx13) Resolve missing English and German admin labels
- (reloxx13) Fix thermostat state roles for device detection

### 2.6.2

- Fixed single-device detection, multi-unit device handling, ID state creation and statistics without a timestamp.
- Requires Node.js 20 or later.

[Older changelogs can be found there](CHANGELOG_OLD.md)

## License

[MIT License](LICENSE)

Copyright (c) 2018-2026 foxthefox <foxthefox@wysiwis.net>
