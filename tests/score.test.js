import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bestWindow, effectiveCloud, interpolate, labelFor, scoreHour, scoreNight } from '../score.js';
import { CLEAR } from './helpers.js';

const NO_MOON = { moonAltitude: -10, moonFraction: 1 };
const scored = (...scores) => scores.map((score, i) => ({ score, time: i * 3600 }));

test('interpolates and clamps', () => {
    const curve = [[10, 100], [20, 0]];
    assert.deepEqual([0, 10, 15, 20, 99].map((x) => interpolate(curve, x)), [100, 100, 50, 0, 0]);
});

test('perfect hour scores 100, overcast at most 25', () => {
    assert.equal(scoreHour({ ...CLEAR, ...NO_MOON }), 100);
    assert.equal(scoreHour({ ...CLEAR, ...NO_MOON, cloudLow: 100 }), 25);
});

test('more cloud never raises the score', () => {
    const scores = Array.from({ length: 101 }, (_, cloudLow) => scoreHour({ ...CLEAR, ...NO_MOON, cloudLow }));
    assert.ok(scores.every((score, i) => i === 0 || score <= scores[i - 1]));
});

test('high cloud counts for less than low cloud', () => {
    assert.equal(Math.round(effectiveCloud({ cloudLow: 0, cloudMid: 0, cloudHigh: 100 })), 60);
    assert.equal(effectiveCloud({ cloudLow: 100, cloudMid: 0, cloudHigh: 0 }), 100);
});

test('full moon costs 35 when high and nothing when set', () => {
    assert.equal(scoreHour({ ...CLEAR, moonAltitude: 60, moonFraction: 1 }), 65);
    assert.equal(scoreHour({ ...CLEAR, moonAltitude: -1, moonFraction: 1 }), 100);
});

test('night score is the best 3 consecutive hours', () => {
    assert.equal(scoreNight(scored(0, 90, 90, 90, 0)), 90);
    assert.equal(scoreNight(scored(40, 60)), 50);
    assert.equal(scoreNight([]), null);
});

test('best window is the longest run at 65 or above', () => {
    assert.deepEqual(bestWindow(scored(70, 10, 65, 80, 64)), { start: 7200, end: 14400 });
    assert.equal(bestWindow(scored(64, 10)), null);
});

test('labels change at the thresholds', () => {
    assert.deepEqual([80, 79, 65, 64, 45, 44].map(labelFor), ['Excellent', 'Good', 'Good', 'Mixed', 'Mixed', 'Poor']);
});
