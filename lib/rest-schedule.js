'use strict';

const { isDeepStrictEqual: equal } = require('node:util');
const { bool } = require('./rest-commands');
const { readUnit } = require('./rest-unit');
const { available } = require('./rest-controls');
const { days, quarter, parseDay, formatDay, decode, encode, check } = require('./rest-week');

// Keep the slot number of an unchanged period. This also keeps disabled
// slots available after a restart without restoring an uncommitted draft.
const arrange = (plan, hint) => {
    if (!hint) {
        return structuredClone(plan);
    }
    const week = plan.week.map((periods, day) => {
        const slots = hint.week[day].map(p => ({ ...p, enabled: false }));
        const unmatched = [];
        for (const p of periods) {
            const matches = s => !s.enabled && s.start === p.start && s.end === p.end;
            const match = slots.find((s, i) => hint.week[day][i].enabled && matches(s)) ?? slots.find(matches);
            if (match) {
                match.enabled = true;
            } else {
                unmatched.push(p);
            }
        }
        for (const p of unmatched) {
            const index = slots.findIndex((s, i) => !s.enabled && hint.week[day][i].enabled);
            const free = index < 0 ? slots.findIndex(s => !s.enabled) : index;
            slots[free < 0 ? slots.length : free] = { ...p };
        }
        return slots;
    });
    return { enabled: plan.enabled, week };
};
const storedLayout = async (adapter, key) => {
    const week = [];
    for (const day of days) {
        const slots = [];
        for (let n = 1; n <= 5; n++) {
            const prefix = `${key}.timer.${day}.period${n}.`;
            const start = (await adapter.getStateAsync(`${prefix}start`))?.val;
            if (typeof start !== 'string') {
                break;
            }
            const end = (await adapter.getStateAsync(`${prefix}end`))?.val;
            const enabled = (await adapter.getStateAsync(`${prefix}enabled`))?.val;
            slots.push({ start, end: typeof end === 'string' ? end : '', enabled: enabled === true });
        }
        week.push(slots);
    }
    return { week };
};

const unlocked = (channel, config) =>
    available(channel, 'tsoll') && !config?.interfaces?.thermostatInterface?.lockedDeviceApiEnabled;
const refresh = async (adapter, channel, config, same, detailed) => {
    let editor = channel.editor;
    let actual;
    if (config?.timer) {
        try {
            actual = decode(config.timer);
        } catch {
            // Unknown firmware actions must never be dropped by an edit.
        }
    }
    if (!actual && !editor) {
        return;
    }
    if (!editor) {
        const hint = detailed && same ? await storedLayout(adapter, channel.key) : undefined;
        editor = channel.editor = { detailed, draft: arrange(actual, hint), base: actual, dirty: false };
    }
    editor.actual = actual;
    editor.writable = !!actual && unlocked(channel, config);
    if (actual && !editor.dirty && !equal(actual, editor.base)) {
        editor.draft = arrange(actual, editor.draft);
        editor.base = actual;
    }
};
const editorFields = editor => {
    const { writable, draft, detailed, dirty, base, actual } = editor;
    const field = (val, role = 'text') => ({ val, type: typeof val, role, write: writable });
    const button = () => field(false, 'button');
    const status = !writable ? 'unavailable' : !dirty ? 'saved' : !equal(base, actual) ? 'conflict' : 'pending';
    const result = {
        enabled: field(draft.enabled, 'switch'),
        apply: button(),
        discard: button(),
        status: { ...field(status), write: false },
    };
    for (const [i, day] of days.entries()) {
        const periods = draft.week[i];
        if (!detailed) {
            result[`${day}.periods`] = field(formatDay(periods));
            continue;
        }
        result[`${day}.add`] = button();
        for (const [index, period] of periods.entries()) {
            const path = `${day}.period${index + 1}`;
            result[`${path}.start`] = field(period.start);
            result[`${path}.end`] = field(period.end);
            result[`${path}.enabled`] = field(period.enabled, 'switch');
        }
    }
    return result;
};
const edit = (editor, dp, input) => {
    const draft = editor.draft;
    if (dp === 'enabled') {
        draft.enabled = bool(input);
    } else {
        const [day, action, field] = dp.split('.');
        const index = days.indexOf(day);
        const periods = draft.week[index];
        check(periods, 'unknown day');
        if (action === 'periods' && !editor.detailed) {
            const parsed = parseDay(input);
            check(parsed.length <= 5, 'too many periods');
            draft.week[index] = parsed;
        } else if (action === 'add' && editor.detailed) {
            if (!bool(input)) {
                return;
            }
            // A fifth visible piece is possible if comfort carries over
            // from yesterday. The actual limit is checked on the whole week.
            check(periods.length < 5, 'reuse a disabled period');
            periods.push({ start: '', end: '', enabled: false });
        } else {
            const period = periods[Number(action.slice(6)) - 1];
            check(editor.detailed && period && ['enabled', 'start', 'end'].includes(field), 'unknown period');
            if (field === 'enabled') {
                period.enabled = bool(input);
            } else {
                quarter(input, field === 'end');
                period[field] = input;
            }
        }
    }
    editor.dirty = true;
};
const scheduleCommand = async (api, channel, dp, input) => {
    const editor = channel.editor;
    check(editor?.writable, 'unavailable');
    if (!['apply', 'discard'].includes(dp)) {
        if (!editor.dirty) {
            editor.saved = structuredClone(editor.draft);
        }
        edit(editor, dp, input);
        return;
    }
    if (!bool(input)) {
        return;
    }
    const { unit } = await readUnit(api, channel, 'overview');
    const fresh = { ...channel, item: unit };
    const { unit: config, path } = await readUnit(api, channel, 'configuration');
    check(unlocked(fresh, config), 'locked');
    const current = decode(config.timer);
    editor.actual = current;
    let confirmed = config.timer;
    if (dp === 'apply' && editor.dirty) {
        check(equal(current, editor.base), 'changed externally, discard and reload');
        const timer = encode(editor.draft);
        const expected = decode(timer);
        if (!equal(current, expected)) {
            const changed = !equal(current.week, expected.week);
            check(!changed || timer.weekly.length, 'cannot clear every period, disable the timer instead');
            // A mode-only edit does not replace the stored weekly list.
            await api(path, 'PUT', { timer: changed ? timer : { timerMode: timer.timerMode } });
            confirmed = (await readUnit(api, channel, 'configuration')).unit.timer;
            editor.actual = decode(confirmed);
            check(equal(expected, editor.actual), 'not confirmed, discard and reload');
        }
    }
    editor.base = editor.actual;
    if (dp === 'discard' && editor.dirty) {
        for (const [i, slots] of editor.draft.week.entries()) {
            while (editor.saved.week[i].length < slots.length) {
                editor.saved.week[i].push({ start: '', end: '', enabled: false });
            }
        }
        editor.draft = editor.saved;
    }
    editor.draft = arrange(editor.actual, editor.draft);
    delete editor.saved;
    editor.dirty = false;
    return confirmed;
};
module.exports = { refresh, editorFields, scheduleCommand };
