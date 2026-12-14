'use strict';

const { RestError } = require('./rest-client');

const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const dayLength = 96; // quarter hours
const weekLength = 7 * dayLength;
const check = (ok, reason) => {
    if (!ok) {
        throw new RestError(`REST: schedule ${reason}`);
    }
};
const clock = slot => [Math.floor(slot / 4), (slot % 4) * 15].map(n => String(n).padStart(2, '0')).join(':');
const quarter = (text, end = false) => {
    if (end && text === '24:00') {
        return dayLength;
    }
    check(
        typeof text === 'string' && /^([01]\d|2[0-3]):(00|15|30|45)$/.test(text),
        'requires HH:mm in 15-minute steps',
    );
    return Number(text.slice(0, 2)) * 4 + Number(text.slice(3)) / 15;
};
const parseDay = input => {
    check(typeof input === 'string' && input.length <= 100, 'invalid day');
    if (!input.trim()) {
        return [];
    }
    return input.split(',').map(part => {
        const pair = part.trim().split(/\s*-\s*/);
        check(pair.length === 2, 'expected HH:mm-HH:mm');
        quarter(pair[0]);
        quarter(pair[1], true);
        return { start: pair[0], end: pair[1], enabled: true };
    });
};
const formatDay = periods =>
    periods
        .filter(p => p.enabled)
        .map(p => `${p.start}-${p.end}`)
        .join(', ');

// A period already active at midnight is not a switch. Count transitions
// after joining adjacent days, including Sunday -> Monday.
const validate = points => {
    check(Array.isArray(points) && points.length <= 56, 'invalid weekly list');
    const counts = new Map();
    for (const point of points) {
        check(point && Object.keys(point).every(key => ['time', 'temperaturePreset'].includes(key)), 'unknown action');
        const { time, temperaturePreset } = point;
        check(Number.isInteger(time) && time >= 0 && time < 10080 && time % 15 === 0, 'invalid time');
        check(['comfort', 'reduced'].includes(temperaturePreset), 'unknown preset');
        const key = Math.floor(time / 1440) + temperaturePreset;
        const n = (counts.get(key) || 0) + 1;
        check(n <= 4, 'allows four switches per preset per day');
        counts.set(key, n);
    }
    const sorted = [...points].sort((a, b) => a.time - b.time);
    if (sorted.length === 1) {
        check(sorted[0].time === 0 && sorted[0].temperaturePreset === 'comfort', 'invalid single switch');
    } else {
        for (const [index, point] of sorted.entries()) {
            const previous = sorted.at(index - 1);
            check(
                point.time !== previous.time && point.temperaturePreset !== previous.temperaturePreset,
                'invalid sequence',
            );
        }
    }
    return sorted;
};
const decode = timer => {
    check(['disabled', 'weekly'].includes(timer?.timerMode), 'mode unavailable');
    const points = validate(timer.weekly === undefined && timer.timerMode === 'disabled' ? [] : timer.weekly);
    let comfort = points.at(-1)?.temperaturePreset === 'comfort';
    let index = 0;
    const week = days.map((_, day) => {
        const periods = [];
        for (let slot = 0; slot < dayLength; slot++) {
            if (points[index]?.time === (day * dayLength + slot) * 15) {
                comfort = points[index++].temperaturePreset === 'comfort';
            }
            if (comfort) {
                if (!slot || periods.at(-1)?.end !== clock(slot)) {
                    periods.push({ start: clock(slot), end: '', enabled: true });
                }
                periods[periods.length - 1].end = clock(slot + 1);
            }
        }
        return periods;
    });
    return { enabled: timer.timerMode === 'weekly', week };
};
const encode = plan => {
    const slots = new Uint8Array(weekLength);
    for (const [day, periods] of plan.week.entries()) {
        for (const period of periods) {
            if (!period.enabled) {
                continue;
            }
            const start = quarter(period.start);
            const end = quarter(period.end, true);
            check(start < end, 'start must precede end');
            const from = day * dayLength + start;
            const to = day * dayLength + end;
            check(!slots.subarray(from, to).includes(1), 'periods overlap');
            check(!(start && slots[from - 1]) && !(end < dayLength && slots[to]), 'join adjacent periods');
            slots.fill(1, from, to);
        }
    }
    const points = [];
    for (const [index, active] of slots.entries()) {
        if (active !== slots.at(index - 1)) {
            points.push({ time: index * 15, temperaturePreset: active ? 'comfort' : 'reduced' });
        }
    }
    if (!points.length && slots[0]) {
        points.push({ time: 0, temperaturePreset: 'comfort' });
    }
    check(!plan.enabled || points.length, 'requires at least one comfort period');
    return { timerMode: plan.enabled ? 'weekly' : 'disabled', weekly: validate(points) };
};

module.exports = { days, quarter, parseDay, formatDay, decode, encode, check };
