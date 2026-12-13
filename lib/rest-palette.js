'use strict';

const { RestError } = require('./rest-client');

const valid = (hue, saturation) =>
    Number.isInteger(hue) &&
    hue >= 0 &&
    hue < 360 &&
    Number.isInteger(saturation) &&
    saturation >= 0 &&
    saturation <= 255;

// The API provides a shared palette. Project only complete, unambiguous entries.
/**
 * @param palette Color presets supplied by the device host
 */
function presets(palette) {
    if (!Array.isArray(palette)) {
        return [];
    }
    const result = new Map();
    for (const entry of palette) {
        const { presetId, hueFromPalette: hue, saturationFromPalette: saturation } = entry ?? {};
        if (!Number.isSafeInteger(presetId) || presetId < 0 || !valid(hue, saturation)) {
            continue;
        }
        const previous = result.get(presetId);
        if (!previous && !result.has(presetId)) {
            result.set(presetId, { presetId, hue, saturation });
        } else if (previous?.hue !== hue || previous?.saturation !== saturation) {
            result.set(presetId, null);
        }
    }
    return [...result.values()].filter(Boolean).sort((a, b) => a.presetId - b.presetId);
}

// Squared distance in the hue/saturation disk. Hue wraps at 360 degrees
// and becomes irrelevant at zero saturation. Ties use the lowest preset ID.
/**
 * @param input JSON containing integer hue and saturation
 * @param palette Color presets supplied by the device host
 */
function nearestColor(input, palette) {
    let target;
    try {
        target = JSON.parse(input);
    } catch {
        throw new RestError('REST: expected JSON with hue and saturation');
    }
    if (!valid(target?.hue, target?.saturation)) {
        throw new RestError('REST: invalid hue or saturation');
    }
    let best;
    let distance = Infinity;
    for (const candidate of presets(palette)) {
        const delta = Math.abs(target.hue - candidate.hue);
        const angle = (Math.min(delta, 360 - delta) * Math.PI) / 180;
        const d =
            target.saturation ** 2 +
            candidate.saturation ** 2 -
            2 * target.saturation * candidate.saturation * Math.cos(angle);
        if (d < distance) {
            best = candidate;
            distance = d;
        }
    }
    if (!best) {
        throw new RestError('REST: no usable color palette');
    }
    return best;
}

module.exports = { presets, nearestColor };
