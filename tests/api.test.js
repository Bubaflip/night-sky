import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mock, test } from 'node:test';
import { getForecast, parseForecast, parsePlaces } from '../api.js';

const BODY = JSON.parse(readFileSync(new URL('./forecast.json', import.meta.url)));
const PLACE = { latitude: 51.48123, longitude: 0.00456 };
const HOUR = 3600 * 1000;

const createStorage = () =>
    Object.create({
        getItem(key) { return this[key] ?? null; },
        setItem(key, value) { this[key] = value; },
        removeItem(key) { delete this[key]; },
    });
const stubFetch = (respond) => mock.method(globalThis, 'fetch', async () => respond());
const succeed = () => Response.json(BODY);
const fail = () => { throw new TypeError('offline'); };

test('sends 10 variables and rounded coordinates', async () => {
    const stub = stubFetch(succeed);
    await getForecast(PLACE, { storage: createStorage(), now: 0 });
    const { searchParams } = new URL(stub.mock.calls[0].arguments[0]);
    assert.equal(searchParams.get('latitude'), '51.48');
    assert.equal(searchParams.get('longitude'), '0.00');
    assert.equal(searchParams.get('hourly').split(',').length, 10);
    mock.restoreAll();
});

test('caches for an hour, force bypasses, old places are pruned', async () => {
    const storage = createStorage();
    const stub = stubFetch(succeed);
    await getForecast(PLACE, { storage, now: 0 });
    await getForecast(PLACE, { storage, now: HOUR - 1 });
    assert.equal(stub.mock.callCount(), 1);
    await getForecast(PLACE, { storage, now: HOUR - 1, force: true });
    assert.equal(stub.mock.callCount(), 2);
    await getForecast({ latitude: 1, longitude: 1 }, { storage, now: 3 * HOUR });
    assert.deepEqual(Object.keys(storage), ['night-sky:forecast-2:1.00,1.00']);
    mock.restoreAll();
});

test('falls back to the saved forecast, and throws without one', async () => {
    const storage = createStorage();
    stubFetch(succeed);
    await getForecast(PLACE, { storage, now: 0 });
    mock.restoreAll();
    stubFetch(fail);
    const result = await getForecast(PLACE, { storage, now: 2 * HOUR });
    assert.deepEqual([result.isStale, result.savedAt], [true, 0]);
    await assert.rejects(getForecast(PLACE, { storage: createStorage() }));
    mock.restoreAll();
});

test('rejects malformed forecasts', () => {
    assert.throws(() => parseForecast({}));
    assert.throws(() => parseForecast({ ...BODY, hourly: { ...BODY.hourly, wind_speed_250hPa: [1] } }));
    const text = BODY.hourly.time.map(() => 'x');
    assert.throws(() => parseForecast({ ...BODY, hourly: { ...BODY.hourly, cloud_cover: text } }));
});

test('places: no results and bad entries are handled', () => {
    assert.deepEqual(parsePlaces({ generationtime_ms: 1 }), []);
    assert.deepEqual(
        parsePlaces({ results: [{ name: 'A', country: 'B', latitude: 1, longitude: 2 }, { name: 'C' }] }),
        [{ name: 'A, B', latitude: 1, longitude: 2 }]
    );
});
