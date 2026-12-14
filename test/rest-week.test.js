'use strict';

const assert = require('node:assert/strict');
const { describe, it } = require('mocha');
const { decode, encode, formatDay, parseDay } = require('../lib/rest-week');

const weekly = times => ({
    timerMode: 'weekly',
    weekly: times.map((time, index) => ({ time, temperaturePreset: index % 2 ? 'reduced' : 'comfort' })),
});
describe('REST thermostat week', () => {
    it('round-trips an unordered week with midnight switches', () => {
        const plan = weekly([
            9240, 9420, 9660, 9870, 600, 780, 1050, 1440, 2040, 2220, 2490, 2880, 3750, 4140, 5190, 5580, 6630, 7020,
            8070, 8460,
        ]);
        const data = decode(plan);
        assert.deepEqual(data.week.map(formatDay), [
            '10:00-13:00, 17:30-24:00',
            '10:00-13:00, 17:30-24:00',
            ...Array(4).fill('14:30-21:00'),
            '10:00-13:00, 17:00-20:30',
        ]);
        assert.deepEqual(
            encode(data).weekly,
            plan.weekly.toSorted((a, b) => a.time - b.time),
        );
    });
    it('joins Sunday and Monday, handles full weeks and respects 56 transitions', () => {
        const night = decode(weekly([10020, 45]));
        assert.equal(formatDay(night.week[0]), '00:00-00:45');
        assert.equal(formatDay(night.week[6]), '23:00-24:00');
        assert.deepEqual(encode(night).weekly, weekly([10020, 45]).weekly.reverse());
        assert.deepEqual(encode(decode(weekly([0]))), weekly([0]));
        const full = weekly(Array.from({ length: 56 }, (_, i) => Math.floor(i / 8) * 1440 + (i % 8) * 60));
        assert.deepEqual(encode(decode(full)), full);
        assert.deepEqual(encode(decode({ timerMode: 'disabled' })), { timerMode: 'disabled', weekly: [] });
    });
    it('rejects invalid times, unknown actions, overlaps and excessive switches', () => {
        for (const text of ['24:00-24:00', '00:00-24:15', '8:00-09:00', '12:05-15:00', '12:00', null]) {
            assert.throws(() => parseDay(text));
        }
        for (const times of [
            [600],
            [15, 15],
            [60, 120, 125, 240],
            [0, 10080],
            [0, 15, 30, 45, 60, 75, 90, 105, 120, 135],
        ]) {
            assert.throws(() => decode(weekly(times)));
        }
        assert.throws(() =>
            decode({ timerMode: 'weekly', weekly: [{ time: 0, temperaturePreset: 'comfort', extra: true }] }),
        );
        for (const text of ['', '10:00-09:00', '08:00-10:00,09:00-11:00', '08:00-09:00,09:00-10:00']) {
            const plan = decode(weekly([60, 120]));
            plan.week[0] = parseDay(text);
            assert.throws(() => encode(plan));
        }
    });
});
