import { getForecast, searchPlaces } from './api.js';
import { labelFor } from './score.js';
import { buildNights, toHours } from './sky.js';

const PLACE_KEY = 'night-sky:place';
const SEARCH_DELAY_MS = 300;
const COLUMNS = ['Time', 'Score', 'Cloud', 'Wind', 'Humidity', 'Rain', 'Dew risk', 'Visibility', 'Moon'];

const $ = (id) => document.getElementById(id);

// Text only ever enters the page through textContent, never as HTML.
const el = (tag, content = [], props = {}) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...[content].flat().map((child) => (child instanceof Node ? child : String(child))));
    return node;
};

const formatter = (timeZone, options) => {
    const format = new Intl.DateTimeFormat('en-GB', { timeZone, ...options });
    return (time) => format.format(new Date(time * 1000));
};

const percent = (value) => `${Math.round(value)}%`;

const dewRisk = ({ temperature, dewPoint }) => {
    if (temperature === null || dewPoint === null) return 'n/a';
    const spread = temperature - dewPoint;
    return spread < 2 ? 'High' : spread < 4 ? 'Medium' : 'Low';
};

const hourCells = (hour, clock) => [
    clock(hour.time),
    hour.score,
    hour.cloud === null ? 'n/a' : percent(hour.cloud),
    `${Math.round(hour.wind)} km/h`,
    percent(hour.humidity),
    percent(hour.rain),
    dewRisk(hour),
    hour.visibility === null ? 'n/a' : `${Math.round(hour.visibility / 1000)} km`,
    hour.moonAltitude > 0 ? `${Math.round(hour.moonAltitude)}° up` : 'Set',
];

const hoursTable = (hours, clock) =>
    el(
        'div',
        el('table', [
            el('thead', el('tr', COLUMNS.map((name) => el('th', name, { scope: 'col' })))),
            el(
                'tbody',
                hours.map((hour) =>
                    el(
                        'tr',
                        hourCells(hour, clock).map((cell, i) =>
                            i === 0 ? el('th', cell, { scope: 'row' }) : el('td', cell)
                        )
                    )
                )
            ),
        ]),
        { className: 'scroll', tabIndex: 0 }
    );

const scoreText = ({ score }) =>
    score === null ? 'No real darkness' : `${score}/100, ${labelFor(score)}`;

const nightDetails = (night, clock) => [
    ...(night.score === null
        ? []
        : [
              el(
                  'p',
                  night.window
                      ? `Best window: ${clock(night.window.start)}–${clock(night.window.end)}`
                      : 'No good window'
              ),
          ]),
    el('p', `Moon: ${percent(night.moonFraction * 100)} lit`),
    ...(night.hours.length > 0 ? [hoursTable(night.hours, clock)] : []),
];

const render = ({ forecast, savedAt, isStale }, place) => {
    const clock = formatter(forecast.timezone, { hour: '2-digit', minute: '2-digit' });
    const day = formatter(forecast.timezone, { weekday: 'short', day: 'numeric', month: 'short' });
    const [tonight, ...later] = buildNights(
        globalThis.Astronomy,
        place,
        toHours(forecast.hourly),
        Date.now() / 1000
    );
    if (!tonight) throw new Error('The saved forecast is too old');

    $('forecast').replaceChildren(
        el('section', [
            el('h2', `Tonight, ${day(tonight.evening)}: ${scoreText(tonight)}`),
            ...nightDetails(tonight, clock),
        ]),
        el('section', [
            el('h2', 'Next nights'),
            ...later.map((night) =>
                el('details', [
                    el('summary', `${day(night.evening)}: ${scoreText(night)}`),
                    ...nightDetails(night, clock),
                ])
            ),
        ])
    );

    const saved = new Date(savedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
    $('updated').textContent = `Updated ${saved} (your time). Forecast times are local to the place (${forecast.timezone}).`;
    $('status').textContent = isStale ? `Could not update. Showing the old forecast saved ${saved}.` : '';
};

const readPlace = () => {
    try {
        const place = JSON.parse(localStorage.getItem(PLACE_KEY));
        return Number.isFinite(place?.latitude) && Number.isFinite(place?.longitude) ? place : null;
    } catch {
        return null;
    }
};

const savePlace = (place) => {
    try {
        localStorage.setItem(PLACE_KEY, JSON.stringify(place));
    } catch {
        // Storage blocked: the app works, it just will not remember the place.
    }
};

const state = { place: null, request: 0, searchTimer: 0, search: new AbortController() };

const load = async ({ force = false } = {}) => {
    const { place } = state;
    if (!place) return;
    state.request += 1;
    const { request } = state;
    $('status').textContent = 'Loading…';
    try {
        const result = await getForecast(place, { force });
        // A newer request (another place, or a refresh) owns the screen now.
        if (request === state.request) render(result, place);
    } catch (error) {
        if (request !== state.request) return;
        console.error(error);
        $('forecast').replaceChildren();
        $('updated').textContent = '';
        $('status').textContent = 'Could not load the forecast. Check your connection, then tap Refresh.';
    }
};

const cancelSearch = () => {
    clearTimeout(state.searchTimer);
    state.search.abort();
};

const setPlace = (place) => {
    cancelSearch();
    state.place = place;
    savePlace(place);
    $('place').textContent = place.name;
    $('search').value = '';
    $('results').replaceChildren();
    $('refresh').hidden = false;
    $('forecast').replaceChildren();
    $('updated').textContent = '';
    load();
};

const round = (value) => Math.round(value * 100) / 100;

const HANDLE_LOCATE = () => {
    $('status').textContent = 'Finding your location…';
    navigator.geolocation.getCurrentPosition(
        ({ coords }) => {
            const latitude = round(coords.latitude);
            const longitude = round(coords.longitude);
            setPlace({ name: `My location (${latitude}, ${longitude})`, latitude, longitude });
        },
        ({ code }) => {
            $('status').textContent =
                code === 1
                    ? 'Location access is off. Allow it in iPhone Settings, or search for a city.'
                    : 'Could not find your location. Try again, or search for a city.';
        },
        { timeout: 15000, maximumAge: 10 * 60 * 1000 }
    );
};

const showResults = (places) =>
    $('results').replaceChildren(
        ...(places.length > 0
            ? places.map((place) =>
                  el('li', el('button', place.name, { type: 'button', onclick: () => setPlace(place) }))
              )
            : [el('li', 'No city found')])
    );

const HANDLE_SEARCH = () => {
    cancelSearch();
    const name = $('search').value.trim();
    if (name.length < 2) {
        $('results').replaceChildren();
        return;
    }
    const controller = new AbortController();
    state.search = controller;
    state.searchTimer = setTimeout(async () => {
        try {
            const places = await searchPlaces(name, controller.signal);
            if (!controller.signal.aborted) showResults(places);
        } catch {
            if (!controller.signal.aborted) {
                $('results').replaceChildren(el('li', 'Search failed. Check your connection.'));
            }
        }
    }, SEARCH_DELAY_MS);
};

$('locate').addEventListener('click', HANDLE_LOCATE);
$('refresh').addEventListener('click', () => load({ force: true }));
$('search').addEventListener('input', HANDLE_SEARCH);
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') load();
});

const remembered = readPlace();
if (remembered) setPlace(remembered);
