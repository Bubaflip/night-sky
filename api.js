const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const SEARCH_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const CACHE_PREFIX = 'night-sky:forecast-2:';
const MAX_AGE_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 15000;

// Open-Meteo bills more than 10 variables as extra calls, so keep this list at 10.
const VARIABLES = [
    'cloud_cover',
    'cloud_cover_low',
    'cloud_cover_mid',
    'cloud_cover_high',
    'wind_speed_10m',
    'relative_humidity_2m',
    'precipitation_probability',
    'temperature_2m',
    'dew_point_2m',
    'wind_speed_250hPa',
];

const isNumber = Number.isFinite;

const fetchJson = async (url, params, signal) => {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const response = await fetch(`${url}?${new URLSearchParams(params)}`, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
    });
    if (!response.ok) throw new Error(`Request failed with status ${response.status}`);
    return response.json();
};

export const parseForecast = (body) => {
    const time = body?.hourly?.time;
    const isValid =
        typeof body?.timezone === 'string' &&
        Array.isArray(time) &&
        time.length > 0 &&
        time.every(isNumber) &&
        VARIABLES.every((name) => {
            const values = body.hourly[name];
            return (
                Array.isArray(values) &&
                values.length === time.length &&
                values.every((value) => value === null || isNumber(value))
            );
        });
    if (!isValid) throw new Error('Unexpected forecast response');
    return { timezone: body.timezone, hourly: body.hourly };
};

export const parsePlaces = (body) =>
    (Array.isArray(body?.results) ? body.results : [])
        .filter(
            ({ name, latitude, longitude }) =>
                typeof name === 'string' && isNumber(latitude) && isNumber(longitude)
        )
        .map(({ name, admin1, country, latitude, longitude }) => ({
            name: [name, admin1, country].filter((part) => typeof part === 'string').join(', '),
            latitude,
            longitude,
        }));

const cacheKey = ({ latitude, longitude }) =>
    `${CACHE_PREFIX}${latitude.toFixed(2)},${longitude.toFixed(2)}`;

const readCache = (key, storage) => {
    try {
        return JSON.parse(storage.getItem(key));
    } catch {
        return null;
    }
};

const writeCache = (key, entry, storage, now) => {
    try {
        Object.keys(storage)
            .filter((other) => other.startsWith('night-sky:forecast') && other !== key)
            .filter((other) => !(now - readCache(other, storage)?.savedAt < MAX_AGE_MS))
            .map((other) => storage.removeItem(other));
        storage.setItem(key, JSON.stringify(entry));
    } catch {
        // Storage full or blocked: the forecast still shows, it is just not saved.
    }
};

// Resolves to { forecast, savedAt, isStale }. isStale means the request failed and this is the saved copy.
export const getForecast = async (
    place,
    { force = false, storage = localStorage, now = Date.now() } = {}
) => {
    const key = cacheKey(place);
    const saved = readCache(key, storage);
    if (!force && saved && now - saved.savedAt < MAX_AGE_MS) return { ...saved, isStale: false };
    try {
        const body = await fetchJson(FORECAST_URL, {
            latitude: place.latitude.toFixed(2),
            longitude: place.longitude.toFixed(2),
            hourly: VARIABLES.join(','),
            forecast_days: 9,
            timezone: 'auto',
            timeformat: 'unixtime',
        });
        const entry = { forecast: parseForecast(body), savedAt: now };
        writeCache(key, entry, storage, now);
        return { ...entry, isStale: false };
    } catch (error) {
        if (saved) return { ...saved, isStale: true };
        throw error;
    }
};

export const searchPlaces = async (name, signal) =>
    parsePlaces(await fetchJson(SEARCH_URL, { name, count: 6, language: 'en', format: 'json' }, signal));
