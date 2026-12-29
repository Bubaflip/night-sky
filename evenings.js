import { bestIndex, scoreTarget, verdictFor } from './score.js?v=4';

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const EVENING_ENDS = 22;
// Used only where the sun is already down all day.
const POLAR_NIGHT_STARTS = 16;
const POLAR_NIGHT_ENDS = 24 + 8;
const EVENING_COUNT = 8;
const CALENDAR_DAYS = 120;
const PLANET_SEARCH_DAYS = 240;
const LOWEST = 15;

// How far the sun must be below the horizon before each target shows up well.
const SUN_LIMITS = { Moon: 0, Venus: -3, Jupiter: -4, Saturn: -6, Mars: -6 };
export const ALL_TARGETS = Object.keys(SUN_LIMITS);

// Moon phases with long shadows across the craters, up in the evening.
const GOOD_MOON = { from: 0.16, best: 0.25, to: 0.36 };

const horizontal = (astronomy, body, time, observer) => {
    const date = new Date(time * 1000);
    const { ra, dec } = astronomy.Equator(body, date, observer, true, true);
    return astronomy.Horizon(date, observer, ra, dec, 'normal');
};

// 0 is new, 0.25 first quarter, 0.5 full, 0.75 last quarter.
export const moonPhase = (astronomy, date) => astronomy.MoonPhase(date) / 360;

const offsetFrom = (timezone) => {
    const format = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone, hourCycle: 'h23',
        year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    return (time) => {
        const parts = Object.fromEntries(format.formatToParts(new Date(time * 1000)).map(({ type, value }) => [type, Number(value)]));
        const shown = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) / 1000;
        // The clock drops fractions of a second, so round them away.
        return Math.round(shown - time);
    };
};

// Turns a day number into that evening's times. Days are counted from solar noon, so time zones and
// clock changes cannot shift them.
const createCalendar = (astronomy, { latitude, longitude }, timezone) => {
    const observer = new astronomy.Observer(latitude, longitude, 0);
    const offsetAt = offsetFrom(timezone);
    const shift = (longitude / 15) * HOUR - DAY / 2;
    const dayOf = (time) => Math.floor((time + shift) / DAY);
    const noonOf = (day) => day * DAY - shift;

    const clockTime = (day, hour) => {
        const noon = noonOf(day);
        const midnight = Math.floor((noon + offsetAt(noon)) / DAY) * DAY;
        const guess = midnight + hour * HOUR;
        return guess - offsetAt(guess - offsetAt(noon));
    };

    const sunsetOf = (day) => {
        const sunset = astronomy.SearchRiseSet('Sun', observer, -1, new Date(noonOf(day) * 1000), 0.6);
        return sunset ? sunset.date.getTime() / 1000 : null;
    };

    // Half an hour before sunrise, which also keeps the telescope well away from the sun.
    const dawnOf = (day) => {
        const from = sunsetOf(day) ?? clockTime(day, EVENING_ENDS);
        const sunrise = astronomy.SearchRiseSet('Sun', observer, 1, new Date(from * 1000), 1);
        return sunrise ? sunrise.date.getTime() / 1000 - 30 * MINUTE : clockTime(day, POLAR_NIGHT_ENDS);
    };

    // Every whole hour from half an hour after sunset until dawn.
    const slotTimes = (day) => {
        const evening = clockTime(day, EVENING_ENDS);
        const sunset = sunsetOf(day);
        const isDark = horizontal(astronomy, 'Sun', evening, observer).altitude < 0;
        if (!sunset && !isDark) return [];
        const start = sunset ? sunset + 30 * MINUTE : clockTime(day, POLAR_NIGHT_STARTS);
        const first = evening - Math.floor((evening - start) / HOUR) * HOUR;
        return Array.from({ length: Math.max(0, Math.floor((dawnOf(day) - first) / HOUR) + 1) }, (_, i) => first + i * HOUR);
    };

    const eveningTimes = (day) => slotTimes(day).filter((time) => time <= clockTime(day, EVENING_ENDS));

    const positionOf = (name, time) => {
        const { altitude, azimuth } = horizontal(astronomy, name, time, observer);
        return { name, altitude, azimuth };
    };

    // The moon's rise, highest point and set: the pass under way at sunset, or else the next one.
    const moonTimes = (day) => {
        const from = sunsetOf(day) ?? clockTime(day, POLAR_NIGHT_STARTS);
        const search = (direction, time, days) => {
            const found = astronomy.SearchRiseSet('Moon', observer, direction, new Date(time * 1000), days);
            return found ? found.date.getTime() / 1000 : null;
        };
        const lastRise = search(1, from, -1.1);
        const lastSet = search(-1, from, -1.1);
        const isUp = lastRise !== null && (lastSet === null || lastRise > lastSet);
        const rise = isUp ? lastRise : search(1, from, 1.1);
        if (rise === null) return { rise, highest: null, set: search(-1, from, 1.1) };
        const { time, hor } = astronomy.SearchHourAngle('Moon', observer, 0, new Date(rise * 1000));
        return {
            rise,
            highest: { time: time.date.getTime() / 1000, altitude: hor.altitude },
            set: search(-1, rise + MINUTE, 1.1),
        };
    };

    const visibleAt = (time, names) => {
        const sun = horizontal(astronomy, 'Sun', time, observer).altitude;
        return names
            .filter((name) => sun < SUN_LIMITS[name])
            .map((name) => positionOf(name, time))
            .filter(({ altitude }) => altitude >= LOWEST);
    };

    return { dayOf, noonOf, sunsetOf, moonTimes, positionOf, slotTimes, eveningTimes, dawnOf, visibleAt, endOf: (day) => clockTime(day, EVENING_ENDS) };
};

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
            jet: hourly.wind_speed_250hPa[i],
            humidity: hourly.relative_humidity_2m[i],
            // Open-Meteo reports rain probability for the preceding hour, so this hour's is the next value.
            rain: hourly.precipitation_probability[i + 1] ?? hourly.precipitation_probability[i],
            temperature: hourly.temperature_2m[i],
            dewPoint: hourly.dew_point_2m[i],
        }))
        .filter((hour) => REQUIRED.every((key) => hour[key] !== null));

const RANKS = { no: 0, maybe: 1, yes: 2 };
const rankOf = (slot) => RANKS[verdictFor(slot?.score ?? 0)];

// The best time up to 22:00, unless only a later one is worth it. Once the evening is over, every hour left counts.
const chooseBest = (slots, ends) => {
    const evening = slots.filter(({ time }) => time <= ends);
    if (evening.length === 0) return { best: bestIndex(slots), isLate: false };
    const early = bestIndex(evening);
    const late = evening.length + bestIndex(slots.slice(evening.length));
    const isLate =
        rankOf(slots[late]) > rankOf(slots[early]) || (slots[early].score === 0 && slots[late]?.score > 0);
    return { best: isLate ? late : early, isLate };
};

// Tonight and the 7 nights after it, looking only for the named targets. Each has hourly slots listing what is up, most rewarding first.
export const buildEvenings = (astronomy, place, timezone, hours, now, names) => {
    const calendar = createCalendar(astronomy, place, timezone);
    const today = calendar.dayOf(now);
    const lastSlot = calendar.slotTimes(today).at(-1);
    const isOver = now >= (lastSlot === undefined ? calendar.endOf(today) : lastSlot + HOUR);
    const firstDay = isOver ? today + 1 : today;
    const lastTime = hours.at(-1)?.time ?? 0;

    return Array.from({ length: EVENING_COUNT }, (_, i) => firstDay + i)
        .filter((day) => calendar.endOf(day) <= lastTime + HOUR)
        .map((day) => {
            const middle = new Date(calendar.endOf(day) * 1000 - 2 * HOUR * 1000);
            const phase = moonPhase(astronomy, middle);
            const slots = calendar
                .slotTimes(day)
                .filter((time) => time + HOUR > now)
                .map((time) => ({ time, weather: hours.find((hour) => hour.time <= time && time < hour.time + HOUR) }))
                .filter(({ weather }) => weather)
                .map(({ time, weather }) => {
                    const targets = calendar
                        .visibleAt(time, names)
                        .map((target) => ({ ...target, score: scoreTarget(target, weather, phase) }))
                        .sort((a, b) => b.score - a.score);
                    const positions = names.map((name) => calendar.positionOf(name, time));
                    return { time, weather, targets, positions, score: targets[0]?.score ?? 0 };
                });
            const { best, isLate } = chooseBest(slots, calendar.endOf(day));
            return {
                noon: calendar.noonOf(day),
                dawn: calendar.dawnOf(day),
                sunset: calendar.sunsetOf(day),
                moon: calendar.moonTimes(day),
                slots,
                best,
                isLate,
                score: slots[best]?.score ?? 0,
                hasTargets: slots.some(({ targets }) => targets.length > 0),
                moonPhase: phase,
                moonFraction: astronomy.Illumination('Moon', middle).phase_fraction,
                ringTilt: Math.abs(astronomy.Illumination('Saturn', middle).ring_tilt),
            };
        });
};

// The next runs of evenings with a well-lit moon up before the evening ends, whatever the weather.
export const moonEvenings = (astronomy, place, timezone, now) => {
    const calendar = createCalendar(astronomy, place, timezone);
    const today = calendar.dayOf(now);
    return Array.from({ length: CALENDAR_DAYS }, (_, i) => today + i)
        .filter((day) => calendar.endOf(day) > now)
        .map((day) => ({ day, phase: moonPhase(astronomy, new Date((calendar.endOf(day) - 2 * HOUR) * 1000)) }))
        .filter(({ phase }) => phase >= GOOD_MOON.from && phase <= GOOD_MOON.to)
        .filter(({ day }) => calendar.eveningTimes(day).some((time) => calendar.visibleAt(time, ['Moon']).length > 0))
        .reduce((runs, item) => {
            const last = runs.at(-1);
            return last?.at(-1).day === item.day - 1 ? [...runs.slice(0, -1), [...last, item]] : [...runs, [item]];
        }, [])
        .slice(0, 2)
        .map((run) => {
            const distance = ({ phase }) => Math.abs(phase - GOOD_MOON.best);
            const best = run.reduce((a, b) => (distance(b) < distance(a) ? b : a));
            return {
                start: calendar.noonOf(run[0].day),
                end: calendar.noonOf(run.at(-1).day),
                best: calendar.noonOf(best.day),
                phase: best.phase,
            };
        });
};

// The first evening Jupiter or Saturn can be seen again, for the summer gap.
export const nextPlanet = (astronomy, place, timezone, now) => {
    const calendar = createCalendar(astronomy, place, timezone);
    const today = calendar.dayOf(now);
    const day = Array.from({ length: PLANET_SEARCH_DAYS }, (_, i) => today + i).find((candidate) =>
        calendar.eveningTimes(candidate).some((time) => calendar.visibleAt(time, ['Jupiter', 'Saturn']).length > 0)
    );
    if (day === undefined) return null;
    const found = calendar.eveningTimes(day).flatMap((time) => calendar.visibleAt(time, ['Jupiter', 'Saturn']));
    return { name: found[0].name, noon: calendar.noonOf(day) };
};
