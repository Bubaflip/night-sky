import { bestWindow, scoreHour, scoreNight } from './score.js';

const HOUR = 3600;
const DAY = 24 * HOUR;
const DARK_SUN_ALTITUDE = -12;
const NIGHT_COUNT = 8;

const altitude = (astronomy, body, date, observer) => {
    const { ra, dec } = astronomy.Equator(body, date, observer, true, true);
    return astronomy.Horizon(date, observer, ra, dec, 'normal').altitude;
};

// A night runs from solar noon to solar noon, so it never depends on clock changes or time zones.
const solarShift = (longitude) => (longitude / 15) * HOUR - DAY / 2;
const nightKey = (time, longitude) => Math.floor((time + solarShift(longitude)) / DAY);

const REQUIRED = ['cloudLow', 'cloudMid', 'cloudHigh', 'wind', 'humidity', 'rain'];

export const toHours = (hourly) =>
    hourly.time
        .map((time, i) => ({
            time,
            cloud: hourly.cloud_cover[i],
            cloudLow: hourly.cloud_cover_low[i],
            cloudMid: hourly.cloud_cover_mid[i],
            cloudHigh: hourly.cloud_cover_high[i],
            wind: hourly.wind_speed_10m[i],
            humidity: hourly.relative_humidity_2m[i],
            // Open-Meteo reports rain probability for the preceding hour, so this hour's is the next value.
            rain: hourly.precipitation_probability[i + 1] ?? hourly.precipitation_probability[i],
            temperature: hourly.temperature_2m[i],
            dewPoint: hourly.dew_point_2m[i],
            visibility: hourly.visibility[i],
        }))
        .filter((hour) => REQUIRED.every((key) => hour[key] !== null));

// Tonight (or the night in progress) and the 7 after it, with scored dark hours still to come.
export const buildNights = (astronomy, { latitude, longitude }, hours, now) => {
    const observer = new astronomy.Observer(latitude, longitude, 0);
    const currentKey = nightKey(now, longitude);

    const darkHours = hours
        .filter((hour) => hour.time + HOUR > now)
        .map((hour) => ({ ...hour, middle: new Date((hour.time + HOUR / 2) * 1000) }))
        .filter(({ middle }) => altitude(astronomy, 'Sun', middle, observer) < DARK_SUN_ALTITUDE)
        .map(({ middle, ...hour }) => {
            const withMoon = {
                ...hour,
                moonAltitude: altitude(astronomy, 'Moon', middle, observer),
                moonFraction: astronomy.Illumination('Moon', middle).phase_fraction,
            };
            return { ...withMoon, score: scoreHour(withMoon) };
        });

    const hoursOf = (key) => darkHours.filter((hour) => nightKey(hour.time + HOUR / 2, longitude) === key);
    const noonOf = (key) => key * DAY - solarShift(longitude);

    // Past the middle of the night with no darkness left, "tonight" means the coming evening.
    const isOver = now > noonOf(currentKey) + DAY / 2 && hoursOf(currentKey).length === 0;
    const firstKey = isOver ? currentKey + 1 : currentKey;
    const lastTime = hours.at(-1)?.time ?? 0;

    return Array.from({ length: NIGHT_COUNT }, (_, i) => firstKey + i)
        .filter((key) => noonOf(key) + DAY / 2 <= lastTime)
        .map((key) => {
            const nightHours = hoursOf(key);
            const middle = new Date((noonOf(key) + DAY / 2) * 1000);
            return {
                evening: noonOf(key),
                hours: nightHours,
                score: scoreNight(nightHours),
                window: bestWindow(nightHours),
                moonFraction: astronomy.Illumination('Moon', middle).phase_fraction,
            };
        });
};
