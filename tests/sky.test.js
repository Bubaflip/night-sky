import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildNights, toHours } from '../sky.js';
import { astronomy, CLEAR, hoursFrom, unix } from './helpers.js';

const LONDON = { latitude: 51.51, longitude: -0.13 };
const TROMSO = { latitude: 69.65, longitude: 18.96 };
const SYDNEY = { latitude: -33.87, longitude: 151.21 };
const nights = (place, start, now) => buildNights(astronomy, place, hoursFrom(start), unix(now));
const iso = (time) => new Date(time * 1000).toISOString().slice(0, 16);

test('London in winter: 8 nights, darkness either side of midnight', () => {
    const result = nights(LONDON, '2026-12-29T00:00Z', '2026-12-29T15:00Z');
    assert.equal(result.length, 8);
    assert.equal(iso(result[0].hours[0].time), '2026-12-29T17:00');
    assert.equal(iso(result[0].hours.at(-1).time), '2026-12-30T06:00');
    assert.ok(result.every((night) => night.hours.length >= 13));
});

test('at 2 a.m. tonight is the night in progress, hours left only', () => {
    const [night] = nights(LONDON, '2026-12-29T00:00Z', '2026-12-29T02:10Z');
    assert.equal(iso(night.hours[0].time), '2026-12-29T02:00');
    assert.equal(iso(night.evening).slice(0, 10), '2026-12-28');
});

test('at 9 a.m. tonight is the coming evening', () => {
    const [night] = nights(LONDON, '2026-12-29T00:00Z', '2026-12-29T09:00Z');
    assert.equal(iso(night.evening).slice(0, 10), '2026-12-29');
});

test('Tromso in June has no darkness and no score', () => {
    const result = nights(TROMSO, '2026-06-19T22:00Z', '2026-06-20T12:00Z');
    assert.equal(result.length, 8);
    assert.ok(result.every((night) => night.score === null && night.hours.length === 0));
});

test('Sydney: the night sits in UTC daytime', () => {
    const result = nights(SYDNEY, '2026-06-19T14:00Z', '2026-06-20T03:00Z');
    assert.equal(result.length, 8);
    assert.equal(iso(result[0].hours[0].time), '2026-06-20T08:00');
});

test('clock-change night has unbroken hours', () => {
    const [night] = nights(LONDON, '2026-10-23T23:00Z', '2026-10-24T15:00Z');
    assert.ok(night.hours.every((hour, i) => i === 0 || hour.time - night.hours[i - 1].time === 3600));
    assert.equal(night.window.end - night.window.start, night.hours.length * 3600);
});

test('rain is shifted to the hour it describes, incomplete hours are dropped', () => {
    const hourly = {
        time: [0, 3600, 7200],
        cloud_cover: [0, 0, 0],
        cloud_cover_low: [0, null, 0],
        cloud_cover_mid: [0, 0, 0],
        cloud_cover_high: [0, 0, 0],
        wind_speed_10m: [1, 1, 1],
        relative_humidity_2m: [50, 50, 50],
        precipitation_probability: [10, 20, 30],
        temperature_2m: [1, 1, 1],
        dew_point_2m: [1, 1, 1],
        visibility: [1, 1, 1],
    };
    assert.deepEqual(toHours(hourly).map(({ time, rain }) => [time, rain]), [[0, 20], [7200, 30]]);
    assert.ok(Object.keys(CLEAR).every((key) => key in toHours(hourly)[0]));
});
