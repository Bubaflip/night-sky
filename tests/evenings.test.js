import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALL_TARGETS, buildEvenings, moonEvenings, moonPhase, nextPlanet, toHours } from '../evenings.js';
import { astronomy, hoursFrom, OVERCAST, unix } from './helpers.js';

const LONDON = { latitude: 51.51, longitude: -0.13 };
const TROMSO = { latitude: 69.65, longitude: 18.96 };
const SYDNEY = { latitude: -33.87, longitude: 151.21 };
const KOLKATA = { latitude: 22.57, longitude: 88.36 };
const build = (place, timezone, start, now, weather, targets = ALL_TARGETS) =>
    buildEvenings(astronomy, place, timezone, hoursFrom(start, weather), unix(now), targets);
const local = (timezone, time) =>
    new Intl.DateTimeFormat('en-GB', { timeZone: timezone, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(time * 1000));
const names = ({ targets }) => targets.map(({ name }) => name);

test('London in late December: Saturn, hourly slots from dusk to dawn', () => {
    const evenings = build(LONDON, 'Europe/London', '2026-12-29T00:00Z', '2026-12-29T12:00Z');
    assert.equal(evenings.length, 8);
    const { slots, best, score } = evenings[0];
    assert.equal(local('Europe/London', slots[0].time), '29/12, 17:00');
    assert.equal(local('Europe/London', slots.at(-1).time), '30/12, 07:00');
    assert.equal(slots[best].targets[0].name, 'Saturn');
    assert.ok(score >= 65);
    assert.ok(slots.slice(0, 6).every((slot) => !names(slot).includes('Moon')));
    assert.ok(slots.some((slot) => names(slot).includes('Moon')));
});

test('half moon evening: the moon comes first', () => {
    const [{ slots, best }] = build(LONDON, 'Europe/London', '2027-01-15T00:00Z', '2027-01-15T12:00Z');
    assert.equal(slots[best].targets[0].name, 'Moon');
    assert.ok(slots.some((slot) => names(slot).includes('Saturn')));
});

test('only the time left counts, and tonight lasts until dawn', () => {
    const during = build(LONDON, 'Europe/London', '2026-12-29T00:00Z', '2026-12-29T19:10Z');
    assert.equal(local('Europe/London', during[0].slots[0].time), '29/12, 19:00');
    const late = build(LONDON, 'Europe/London', '2026-12-29T00:00Z', '2026-12-30T02:10Z');
    assert.equal(local('Europe/London', late[0].slots[0].time), '30/12, 02:00');
    assert.equal(late[0].isLate, false);
    const morning = build(LONDON, 'Europe/London', '2026-12-29T00:00Z', '2026-12-30T08:30Z');
    assert.equal(morning.length, 8);
    assert.equal(local('Europe/London', morning[0].slots[0].time), '30/12, 17:00');
});

test('overcast: targets are still listed, with a low score', () => {
    const [evening] = build(LONDON, 'Europe/London', '2026-12-29T00:00Z', '2026-12-29T12:00Z', OVERCAST);
    assert.ok(evening.hasTargets);
    assert.ok(evening.score < 45);
});

test('London in July has nothing before 22:00, Tromso in June has no night at all', () => {
    const london = build(LONDON, 'Europe/London', '2027-07-04T23:00Z', '2027-07-05T12:00Z');
    assert.ok(london.every(({ slots, best, isLate }) => slots.length > 4 && (isLate || slots[best].score === 0)));
    const tromso = build(TROMSO, 'Europe/Oslo', '2027-06-19T22:00Z', '2027-06-20T12:00Z');
    assert.equal(tromso.length, 8);
    assert.ok(tromso.every(({ slots }) => slots.length === 0));
});

test('slots fall on whole local hours in summer time, in Sydney and in half-hour zones', () => {
    [
        [LONDON, 'Europe/London', '2027-03-27T00:00Z', '2027-03-27T12:00Z'],
        [SYDNEY, 'Australia/Sydney', '2027-01-14T13:00Z', '2027-01-15T03:00Z'],
        [KOLKATA, 'Asia/Kolkata', '2027-01-14T18:30Z', '2027-01-15T06:00Z'],
    ].map(([place, timezone, start, now]) => {
        const evenings = build(place, timezone, start, now);
        assert.equal(evenings.length, 8);
        assert.ok(evenings.every(({ slots }) => local(timezone, slots[0].time).endsWith(':00') && slots.some(({ time }) => local(timezone, time).endsWith('22:00'))));
    });
});

test('moon calendar: mid-January then mid-February from London', () => {
    const [january, february] = moonEvenings(astronomy, LONDON, 'Europe/London', unix('2026-12-29T12:00Z'));
    const day = (time) => local('Europe/London', time).slice(0, 5);
    assert.deepEqual([january.start, january.best, january.end].map(day), ['13/01', '15/01', '18/01']);
    assert.ok(day(february.best).endsWith('/02'));
});

test('in July the next planet is Saturn, in September', () => {
    const { name, noon } = nextPlanet(astronomy, LONDON, 'Europe/London', unix('2027-07-05T12:00Z'));
    assert.equal(name, 'Saturn');
    assert.ok(local('Europe/London', noon).slice(3, 5) === '09');
});

test('moon phase: first quarter, full and last quarter', () => {
    const phase = (iso) => Math.round(moonPhase(astronomy, new Date(iso)) * 100) / 100;
    assert.deepEqual(['2024-01-18T03:53Z', '2024-01-25T17:54Z', '2024-02-02T23:18Z'].map(phase), [0.25, 0.5, 0.75]);
});

test('rain is shifted to the hour it describes, incomplete hours are dropped', () => {
    const flat = (value) => [value, value, value];
    const hourly = {
        time: [0, 3600, 7200],
        cloud_cover: flat(0), cloud_cover_low: [0, null, 0], cloud_cover_mid: flat(0), cloud_cover_high: flat(0),
        wind_speed_10m: flat(1), wind_speed_250hPa: flat(null), relative_humidity_2m: flat(50),
        precipitation_probability: [10, 20, 30], temperature_2m: flat(1), dew_point_2m: flat(1),
    };
    assert.deepEqual(toHours(hourly).map(({ time, rain }) => [time, rain]), [[0, 20], [7200, 30]]);
});

test('moon only: planets never count, and a moon that is only up late is marked late', () => {
    const moonOnly = (now) => build(LONDON, 'Europe/London', `${now}T00:00Z`, `${now}T12:00Z`, undefined, ['Moon']);
    const [december] = moonOnly('2026-12-29');
    assert.equal(december.isLate, true);
    assert.ok(december.score >= 65);
    const [newMoon] = moonOnly('2027-01-06');
    assert.equal(newMoon.hasTargets, false);
    assert.equal(newMoon.score, 0);
    assert.ok(newMoon.slots.length > 10);
    const [january] = moonOnly('2027-01-15');
    assert.ok(january.slots.every((slot) => names(slot).every((name) => name === 'Moon')));
    assert.equal(january.score, 100);
    assert.equal(january.isLate, false);
});

test('moon times: the pass under way at sunset, or else the next one', () => {
    const at = (day) => build(LONDON, 'Europe/London', `${day}T00:00Z`, `${day}T12:00Z`)[0];
    const waxing = at('2027-01-15');
    assert.ok(waxing.moon.rise < waxing.sunset && waxing.moon.set > waxing.sunset);
    const waning = at('2026-12-29');
    assert.ok(waning.moon.rise > waning.sunset + 6 * 3600);
    [waxing, waning].map(({ moon }) => assert.ok(moon.rise < moon.highest.time && moon.highest.time < moon.set && moon.highest.altitude > 0));
});

test('positions are listed for every slot, even when the moon is down', () => {
    const [{ slots }] = build(LONDON, 'Europe/London', '2026-12-29T00:00Z', '2026-12-29T12:00Z', undefined, ['Moon']);
    assert.ok(slots.length > 0);
    assert.ok(slots.every(({ positions }) => positions[0].name === 'Moon'));
});
