const CLOUD_CURVE = [[8, 100], [22, 85], [40, 60], [60, 30], [78, 10], [92, 0]];
const WIND_CURVE = [[3, 100], [8, 80], [13, 50], [18, 20], [25, 0]];
const HUMIDITY_CURVE = [[65, 100], [75, 70], [85, 40], [95, 10]];
const RAIN_CURVE = [[5, 100], [20, 70], [45, 30], [80, 0]];
// However good the wind and humidity are, heavy cloud limits the score.
const CLOUD_CAP = [[40, 100], [92, 25]];
const MOON_HEIGHT = [[0, 0.35], [45, 1]];
const HIGH_CLOUD_WEIGHT = 0.6;
const MAX_MOON_PENALTY = 35;
const BEST_HOURS = 3;
export const GOOD_SCORE = 65;

export const interpolate = (curve, x) => {
    if (x <= curve[0][0]) return curve[0][1];
    const next = curve.findIndex(([px]) => px >= x);
    if (next === -1) return curve.at(-1)[1];
    const [x0, y0] = curve[next - 1];
    const [x1, y1] = curve[next];
    return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
};

// Chance that at least one layer blocks the view, with thin high cloud counted for less.
export const effectiveCloud = ({ cloudLow, cloudMid, cloudHigh }) =>
    100 *
    (1 -
        (1 - cloudLow / 100) *
            (1 - cloudMid / 100) *
            (1 - (HIGH_CLOUD_WEIGHT * cloudHigh) / 100));

export const moonPenalty = ({ moonAltitude, moonFraction }) =>
    moonAltitude <= 0
        ? 0
        : MAX_MOON_PENALTY * moonFraction ** 1.5 * interpolate(MOON_HEIGHT, moonAltitude);

export const scoreHour = (hour) => {
    const cloud = effectiveCloud(hour);
    const weather =
        0.55 * interpolate(CLOUD_CURVE, cloud) +
        0.2 * interpolate(WIND_CURVE, hour.wind) +
        0.15 * interpolate(HUMIDITY_CURVE, hour.humidity) +
        0.1 * interpolate(RAIN_CURVE, hour.rain);
    const capped = Math.min(weather, interpolate(CLOUD_CAP, cloud));
    return Math.round(Math.max(0, capped - moonPenalty(hour)));
};

export const labelFor = (score) =>
    score >= 80 ? 'Excellent' : score >= GOOD_SCORE ? 'Good' : score >= 45 ? 'Mixed' : 'Poor';

const average = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

// Average of the best run of consecutive hours; null when there are no dark hours.
export const scoreNight = (hours) => {
    if (hours.length === 0) return null;
    const size = Math.min(BEST_HOURS, hours.length);
    const runs = hours
        .slice(0, hours.length - size + 1)
        .map((_, i) => average(hours.slice(i, i + size).map((hour) => hour.score)));
    return Math.round(Math.max(...runs));
};

// Longest run of good hours, as { start, end } in unix seconds; null when there is none.
export const bestWindow = (hours) =>
    hours
        .filter((hour) => hour.score >= GOOD_SCORE)
        .reduce((runs, { time }) => {
            const last = runs.at(-1);
            return last?.end === time
                ? [...runs.slice(0, -1), { start: last.start, end: time + 3600 }]
                : [...runs, { start: time, end: time + 3600 }];
        }, [])
        .reduce((best, run) => (!best || run.end - run.start > best.end - best.start ? run : best), null);
