import { createRequire } from 'node:module';

export const astronomy = createRequire(import.meta.url)('../vendor/astronomy.browser.min.js');

export const CLEAR = {
    cloud: 0, cloudLow: 0, cloudMid: 0, cloudHigh: 0,
    wind: 2, humidity: 50, rain: 0, temperature: 10, dewPoint: 0, visibility: 20000,
};

export const unix = (iso) => Date.parse(iso) / 1000;

export const hoursFrom = (iso, days = 9, weather = CLEAR) =>
    Array.from({ length: days * 24 }, (_, i) => ({ ...weather, time: unix(iso) + i * 3600 }));
