import { createRequire } from 'node:module';

export const astronomy = createRequire(import.meta.url)('../vendor/astronomy.browser.min.js');

export const CLEAR = {
    cloud: 0, cloudLow: 0, cloudMid: 0, cloudHigh: 0,
    wind: 4, jet: 60, humidity: 60, rain: 0, temperature: 10, dewPoint: 0,
};
export const OVERCAST = { ...CLEAR, cloud: 100, cloudLow: 100 };

export const unix = (iso) => Date.parse(iso) / 1000;

export const hoursFrom = (iso, weather = CLEAR, days = 9) =>
    Array.from({ length: days * 24 }, (_, i) => ({ ...weather, time: unix(iso) + i * 3600 }));
