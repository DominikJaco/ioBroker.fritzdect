'use strict';

// Older instance settings and saved duration states can contain numeric text.
// Empty strings, null and booleans must never become zero-minute durations.
const durationMinutes = (value, fallback = 5) => {
    const minutes = typeof value === 'string' && value.trim() ? Number(value) : value;
    return Number.isFinite(minutes) && minutes >= 0 && minutes <= 1440 ? minutes : fallback;
};

module.exports = { durationMinutes };
