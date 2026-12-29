const CLOUD_CURVE = [[8, 100], [22, 88], [40, 65], [60, 35], [78, 12], [92, 0]];
const WIND_CURVE = [[8, 100], [15, 75], [25, 35], [40, 0]];
const HUMIDITY_CURVE = [[75, 100], [90, 60], [100, 30]];
const RAIN_CURVE = [[5, 100], [20, 70], [45, 30], [80, 0]];
// However good the rest is, heavy cloud or strong wind limits the score.
const CLOUD_CAP = [[40, 100], [92, 20]];
// A small tabletop telescope shakes too much in strong wind (km/h).
const WIND_CAP = [[20, 100], [40, 40]];
const HIGH_CLOUD_WEIGHT = 0.6;

// Fast wind 10 km up makes the air shimmer, which blurs planets much more than the moon (km/h).
const JET_CURVE = [[70, 1], [200, 0.8]];
const MOON_JET_CURVE = [[70, 1], [200, 0.95]];
const HEIGHT_CURVE = [[15, 0.7], [30, 1]];
// How rewarding each target is in a small telescope.
const PLANET_WORTH = { Jupiter: 0.9, Saturn: 0.85, Venus: 0.75, Mars: 0.55 };
// The moon by phase: best around half, when shadows make the craters stand out; dazzling when full.
const MOON_WORTH = [[0.02, 0.4], [0.08, 0.85], [0.14, 1], [0.4, 1], [0.5, 0.92], [0.6, 1], [0.86, 1], [0.92, 0.85], [0.98, 0.4]];

export const YES_SCORE = 65;
export const MAYBE_SCORE = 45;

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

export const scoreWeather = (weather) => {
    const cloud = effectiveCloud(weather);
    const total =
        0.65 * interpolate(CLOUD_CURVE, cloud) +
        0.15 * interpolate(WIND_CURVE, weather.wind) +
        0.05 * interpolate(HUMIDITY_CURVE, weather.humidity) +
        0.15 * interpolate(RAIN_CURVE, weather.rain);
    return Math.min(total, interpolate(CLOUD_CAP, cloud), interpolate(WIND_CAP, weather.wind));
};

export const scoreTarget = ({ name, altitude }, weather, moonPhase) => {
    const isMoon = name === 'Moon';
    const worth = isMoon ? interpolate(MOON_WORTH, moonPhase) : PLANET_WORTH[name];
    const steadiness = interpolate(isMoon ? MOON_JET_CURVE : JET_CURVE, weather.jet ?? 130);
    return Math.round(scoreWeather(weather) * worth * steadiness * interpolate(HEIGHT_CURVE, altitude));
};

export const verdictFor = (score) =>
    score >= YES_SCORE ? 'yes' : score >= MAYBE_SCORE ? 'maybe' : 'no';

// Index of the highest score, the earliest one if several tie.
export const bestIndex = (slots) =>
    slots.reduce((best, { score }, i) => (score > slots[best].score ? i : best), 0);
