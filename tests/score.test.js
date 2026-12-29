import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bestIndex, effectiveCloud, interpolate, scoreTarget, scoreWeather, verdictFor } from '../score.js';
import { CLEAR, OVERCAST } from './helpers.js';

const target = (name, altitude = 40) => ({ name, altitude });

test('interpolates and clamps', () => {
    const curve = [[10, 100], [20, 0]];
    assert.deepEqual([0, 10, 15, 20, 99].map((x) => interpolate(curve, x)), [100, 100, 50, 0, 0]);
});

test('perfect weather is 100, overcast at most 20', () => {
    assert.equal(Math.round(scoreWeather(CLEAR)), 100);
    assert.equal(Math.round(scoreWeather(OVERCAST)), 20);
});

test('more cloud never raises the score', () => {
    const scores = Array.from({ length: 101 }, (_, cloudLow) => scoreWeather({ ...CLEAR, cloudLow }));
    assert.ok(scores.every((score, i) => i === 0 || score <= scores[i - 1]));
});

test('high cloud counts for less than low cloud', () => {
    assert.equal(Math.round(effectiveCloud({ cloudLow: 0, cloudMid: 0, cloudHigh: 100 })), 60);
    assert.equal(effectiveCloud({ cloudLow: 100, cloudMid: 0, cloudHigh: 0 }), 100);
});

test('a half moon beats a full moon, which beats Jupiter and Saturn', () => {
    const half = scoreTarget(target('Moon'), CLEAR, 0.25);
    assert.equal(half, 100);
    assert.ok(half > scoreTarget(target('Moon'), CLEAR, 0.5));
    const full = scoreTarget(target('Moon'), CLEAR, 0.5);
    assert.ok(full > scoreTarget(target('Jupiter'), CLEAR, 0.5));
    assert.ok(full > scoreTarget(target('Saturn'), CLEAR, 0.5));
});

test('a clear evening is yes for moon, Jupiter and Saturn, and only maybe for Mars alone', () => {
    const verdicts = ['Moon', 'Jupiter', 'Saturn', 'Mars'].map((name) => verdictFor(scoreTarget(target(name), CLEAR, 0.5)));
    assert.deepEqual(verdicts, ['yes', 'yes', 'yes', 'maybe']);
});

test('overcast is always no', () => {
    assert.equal(verdictFor(scoreTarget(target('Moon'), OVERCAST, 0.25)), 'no');
});

test('shaky air hurts Saturn more than the moon; low targets lose points', () => {
    const shaky = { ...CLEAR, jet: 220 };
    const loss = (name) => scoreTarget(target(name), CLEAR, 0.25) - scoreTarget(target(name), shaky, 0.25);
    assert.ok(loss('Saturn') > loss('Moon'));
    assert.ok(scoreTarget(target('Saturn', 16), CLEAR, 0) < scoreTarget(target('Saturn', 40), CLEAR, 0));
    assert.ok(scoreTarget(target('Saturn'), { ...CLEAR, jet: null }, 0) > 0);
});

test('best index is the earliest of the highest scores', () => {
    assert.equal(bestIndex([10, 90, 40, 90].map((score) => ({ score }))), 1);
});

test('strong wind turns a clear moon evening into maybe, then no', () => {
    const verdicts = [15, 33, 45].map((wind) => verdictFor(scoreTarget(target('Moon'), { ...CLEAR, wind }, 0.25)));
    assert.deepEqual(verdicts, ['yes', 'maybe', 'no']);
});
