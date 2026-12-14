'use strict';
const { online } = require('./rest-model');

const byInterface = {
    thermostatInterface: [
        'tsoll',
        'hkrmode',
        'setmodeauto',
        'setmodeon',
        'setmodeoff',
        'offset',
        'komfort',
        'absenk',
        'adaptiveHeatingActive',
        'devicelock',
        'boostactive',
        'windowopenactiv',
    ],
    onOffInterface: ['state'],
    blindInterface: ['blindsopen', 'blindsclose', 'blindsstop'],
    levelControlInterface: ['level', 'levelpercentage'],
    colorControlInterface: ['temperature', 'hue', 'saturation', 'unmapped_hue', 'unmapped_saturation', 'nearestColor'],
};
const bindings = new Map(Object.entries(byInterface).flatMap(([name, keys]) => keys.map(key => [key, name])));
const controls = new Set([...bindings.keys(), 'boostactivetime', 'windowopenactivetime']);

const supportsColor = (color, dp) => {
    const modes = color?.supportedColorModes;
    // Some firmware does not advertise capabilities. Keep existing controls
    // on those units, but respect every explicit capability list.
    if (!Array.isArray(modes)) {
        return dp !== 'nearestColor';
    }
    return modes.includes(dp === 'temperature' ? 'temperature' : 'hueSaturation');
};
const available = (channel, dp) => {
    const name = bindings.get(dp);
    // Local duration settings and template/routine actions are not unit commands.
    if (!name) {
        return true;
    }
    const i = channel.item.interfaces?.[name];
    if (i?.temperatureRangeLock?.isTemperatureLock && (dp === 'setmodeon' || dp === 'setmodeoff')) {
        return false;
    }
    return (
        online(channel) &&
        i?.state === 'valid' &&
        !i.isLockedDeviceApi &&
        (name !== 'colorControlInterface' || supportsColor(i, dp))
    );
};

module.exports = { controls, available, supportsColor };
