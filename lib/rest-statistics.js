'use strict';

// FRITZ!OS supplies newest-first arrays and intervals, but no AHA sample
// timestamps. Do not refresh datatime* with a fictitious measurement time.
const statisticsValues = (stats, now = new Date()) => {
    const values = {};
    const series = (key, period) =>
        stats?.[key]?.find(
            s =>
                s.period === period &&
                s.statisticsState === 'valid' &&
                Array.isArray(s.values) &&
                s.values.every(Number.isFinite),
        );
    const write = (key, period, prefix, suffix = '', limit = Infinity) => {
        const data = series(key, period);
        if (!data) {
            return;
        }
        const samples = data.values.slice(0, limit);
        values[`${prefix}.count${suffix}`] = samples.length;
        values[`${prefix}.grid${suffix}`] = data.interval;
        values[`${prefix}.stats${suffix === 'm' ? '_months' : suffix === 'd' ? '_days' : ''}`] =
            JSON.stringify(samples);
        return samples;
    };
    write('powers', 'hour', 'power_stats');
    write('voltages', 'hour', 'voltage_stats');
    const months = write('energies', 'twoYears', 'energy_stats', 'm', 12);
    const days = write('energies', 'month', 'energy_stats', 'd', 31);
    const sum = arr => arr.reduce((a, b) => a + b, 0);
    if (months?.length) {
        values['energy_stats.energy_last12m'] = sum(months);
        values['energy_stats.energy_ytd'] = sum(months.slice(0, now.getMonth() + 1));
    }
    if (days?.length) {
        values['energy_stats.energy_last31d'] = sum(days);
        values['energy_stats.energy_dtd'] = days[0];
        values['energy_stats.energy_mtd'] = sum(days.slice(0, now.getDate()));
    }
    return values;
};
module.exports = { statisticsValues };
