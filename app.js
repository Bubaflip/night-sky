import { getForecast, searchPlaces } from './api.js';
import { ALL_TARGETS, buildEvenings, moonEvenings, moonPhase, nextPlanet, toHours } from './evenings.js';
import { bestIndex, effectiveCloud, verdictFor } from './score.js';

const PLACE_KEY = 'night-sky:place';
const PLANETS_KEY = 'night-sky:planets';
const SCRUBBED_KEY = 'night-sky:scrubbed';
const SEARCH_DELAY_MS = 300;
const COLUMNS = ['Time', 'Go?', 'See', 'Cloud', 'Wind', 'Rain', 'Air'];
const PHASE_COUNT = 30;
// Cloud cover (0 to 1) at which each cloud drifts in front of the moon.
const CLOUD_THRESHOLDS = [0.1, 0.25, 0.4, 0.55, 0.7, 0.85];

const HALO = { radius: 160, smallest: 4.5, largest: 11.5, best: 19, maxStep: 21, maxSpread: 236 };
const SWEEP_STEP_MS = 55;
const SLOT_SECONDS = 30 * 60;
const DROP_COUNT = 34;
const RAIN_STARTS = 20;
const RAIN_HEAVY = 80;
// The ring tilts, in degrees, that Saturn was rendered at.
const RING_TILTS = [2, 7, 13, 20, 26];
const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const VERDICTS = { yes: 'Yes', maybe: 'Maybe', no: 'No' };
const BEADS = { yes: 'good', maybe: 'mixed', no: 'poor' };

const $ = (id) => document.getElementById(id);

// Text only ever enters the page through textContent, never as HTML.
const el = (tag, content = [], props = {}) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...[content].flat().map((child) => (child instanceof Node ? child : String(child))));
    return node;
};

const svg = (tag, attributes, content = []) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.entries(attributes).map(([name, value]) => node.setAttribute(name, value));
    node.append(...[content].flat());
    return node;
};

const formatter = (timeZone, options) => {
    const format = new Intl.DateTimeFormat('en-GB', { timeZone, ...options });
    return (time) => format.format(new Date(time * 1000));
};

const percent = (value) => `${Math.round(value)}%`;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

const fogRisk = ({ temperature, dewPoint }) => {
    if (temperature === null || dewPoint === null) return 'Unknown';
    const spread = temperature - dewPoint;
    return spread < 2 ? 'High' : spread < 4 ? 'Medium' : 'Low';
};

// Fast wind high up makes the air shimmer.
const airText = ({ jet }) => (jet === null ? 'Unknown' : jet < 90 ? 'Steady' : jet < 160 ? 'Fair' : 'Shaky');
const cloudText = ({ cloud }) => (cloud === null ? 'Unknown' : percent(cloud));
const windText = ({ wind }) => `${Math.round(wind)} km/h`;
const directionOf = ({ azimuth }) => COMPASS[Math.round(azimuth / 45) % 8];
// A fist held at arm's length covers about 10 degrees of sky.
const heightOf = ({ altitude }) => `${Math.round(altitude / 10)} fists up`;
const spoken = (name) => (name === 'Moon' ? 'the moon' : name);

const thingToFind = (name, { moonFraction, ringTilt }) => {
    if (name === 'Moon') {
        if (moonFraction < 0.3) return 'Can you see the dark part glowing faintly? That is light bouncing off the Earth.';
        if (moonFraction < 0.9) return 'Follow the line between light and dark. Can you find a crater full of shadow?';
        return 'It is very bright! Can you find a crater with white lines splashing out of it?';
    }
    if (name === 'Saturn') {
        return ringTilt < 9
            ? 'The rings are almost sideways. Can you see a thin line sticking out on both sides?'
            : 'Can you see the rings sticking out like little ears?';
    }
    return {
        Jupiter: 'Look for tiny dots in a line beside it. Those are its moons. How many can you count, up to four?',
        Venus: 'It has shapes like the moon does. Is it round, half or a crescent?',
        Mars: 'It is a tiny dot. What colour is it?',
    }[name];
};

const eyepieceFor = (name) =>
    name === 'Moon'
        ? 'Start with the 20\u00a0mm eyepiece. The 4\u00a0mm shows more detail, but it is blurrier.'
        : 'Find it with the 20\u00a0mm eyepiece first, then try the 4\u00a0mm. It soon drifts out of view, so be quick!';

const read = (key) => {
    try {
        return JSON.parse(localStorage.getItem(key));
    } catch {
        return null;
    }
};

const save = (key, value) => {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch {
        // Storage blocked: the app works, it just will not remember this.
    }
};

const readPlace = () => {
    const place = read(PLACE_KEY);
    return Number.isFinite(place?.latitude) && Number.isFinite(place?.longitude) ? place : null;
};

const hasPlanets = () => read(PLANETS_KEY) === true;
const hasScrubbed = () => read(SCRUBBED_KEY) === true;

const state = {
    place: null,
    result: null,
    request: 0,
    searchTimer: 0,
    search: new AbortController(),
    evenings: [],
    evening: 0,
    slot: 0,
    target: null,
    upcoming: { moons: [], planet: null },
    phase: null,
    sweep: 0,
    clock: null,
    dates: null,
};

const phaseIndex = (phase) => Math.round(phase * PHASE_COUNT) % PHASE_COUNT;
const moonImage = (phase) => `img/moon-${phaseIndex(phase)}.webp`;

// Steps through the phases in between, so the shadow sweeps across the moon.
const sweepMoon = (phase) => {
    clearTimeout(state.sweep);
    const target = phaseIndex(phase);
    if (state.phase === null || matchMedia('(prefers-reduced-motion: reduce)').matches) state.phase = target;
    const step = () => {
        $('target').src = `img/moon-${state.phase}.webp`;
        if (state.phase === target) return;
        const ahead = (target - state.phase + PHASE_COUNT) % PHASE_COUNT;
        state.phase = (state.phase + (ahead <= PHASE_COUNT / 2 ? 1 : -1) + PHASE_COUNT) % PHASE_COUNT;
        state.sweep = setTimeout(step, SWEEP_STEP_MS);
    };
    step();
};

const phaseThumb = (phase) => {
    const thumb = el('span', [], { className: 'phase' });
    thumb.style.backgroundPositionX = `${(phaseIndex(phase) / (PHASE_COUNT - 1)) * 100}%`;
    return thumb;
};

const saturnImage = (tilt) =>
    `img/saturn-${RING_TILTS.reduce((a, b) => (Math.abs(b - tilt) < Math.abs(a - tilt) ? b : a))}.webp`;
const planetImage = (name, { ringTilt }) =>
    name === 'Saturn' ? saturnImage(ringTilt) : `img/${name.toLowerCase()}.webp`;

// With nothing up, the moon stays on screen but faded.
const showTarget = (name, evening) => {
    const image = $('target');
    image.className = name === null ? 'moon asleep' : name.toLowerCase();
    if (name === null || name === 'Moon') {
        image.alt = name === null ? '' : `Moon, ${percent(evening.moonFraction * 100)} lit`;
        sweepMoon(evening.moonPhase);
        return;
    }
    clearTimeout(state.sweep);
    state.phase = null;
    image.alt = name;
    image.src = planetImage(name, evening);
};

const targetThumb = (name, evening) => {
    if (name === 'Moon') return phaseThumb(evening.moonPhase);
    if (name === undefined) {
        const thumb = phaseThumb(evening.moonPhase);
        thumb.classList.add('asleep');
        return thumb;
    }
    return el('img', [], { src: planetImage(name, evening), alt: '', className: name.toLowerCase() });
};

const showWeather = (cover, rain) => {
    document.body.style.setProperty('--cover', cover.toFixed(2));
    const wet = clamp((rain - RAIN_STARTS) / (RAIN_HEAVY - RAIN_STARTS), 0, 1);
    document.body.style.setProperty('--wet', Math.sqrt(wet).toFixed(2));
    [...$('rain').children].map((drop, i) => drop.classList.toggle('falling', i < Math.ceil(wet * DROP_COUNT)));
    [...$('clouds').children].map((cloud, i) =>
        cloud.classList.toggle('in', cover >= CLOUD_THRESHOLDS[i])
    );
};

// Angle of each half hour in degrees clockwise from the top, starting on the left.
const haloAngles = (count) => {
    const step = count > 1 ? Math.min(HALO.maxStep, HALO.maxSpread / (count - 1)) : 0;
    return Array.from({ length: count }, (_, i) => (i - (count - 1) / 2) * step);
};

const onHalo = (angle, radius) => {
    const radians = (angle * Math.PI) / 180;
    return [Math.sin(radians) * radius, -Math.cos(radians) * radius].map((value) => value.toFixed(1));
};

const haloLabel = (angle, text) => {
    const [x, y] = onHalo(angle, HALO.radius - 4);
    return svg('text', { x, y, dy: 5 }, text);
};

const arc = (from, to, attributes) => {
    const [startX, startY] = onHalo(from, HALO.radius);
    const [endX, endY] = onHalo(to, HALO.radius);
    const large = to - from > 180 ? 1 : 0;
    return svg('path', {
        ...attributes,
        d: `M${startX} ${startY} A${HALO.radius} ${HALO.radius} 0 ${large} 1 ${endX} ${endY}`,
    });
};

const showHalo = ({ slots, best }) => {
    const angles = haloAngles(slots.length);
    if (angles.length === 0) return $('halo').replaceChildren();
    const scores = slots.map(({ score }) => score);
    const highest = Math.max(...scores);
    // At least 25 points apart, so an evening that is equally good throughout does not look uneven.
    const lowest = Math.min(...scores, highest - 25);
    const beads = slots.map((slot, i) => {
        const [x, y] = onHalo(angles[i], HALO.radius);
        const verdict = verdictFor(slot.score);
        const isBest = i === best && slot.score > 0;
        // Sized against the evening's own range, so the better times stand out on a poor one too.
        const radius = isBest
            ? HALO.best
            : HALO.smallest + ((HALO.largest - HALO.smallest) * (slot.score - lowest)) / (highest - lowest);
        const bead = svg('g', { class: 'bead', transform: `translate(${x} ${y})` }, [
            svg('circle', { r: (radius + 4).toFixed(1) }),
            svg('image', {
                href: `img/bead-${BEADS[verdict]}.webp`,
                x: -radius, y: -radius, width: 2 * radius, height: 2 * radius,
            }),
            ...(isBest ? [svg('text', { class: verdict, dy: 5 }, state.clock(slot.time))] : []),
        ]);
        bead.style.setProperty('--i', i);
        return bead;
    });
    // Runs of times that are worth going out for.
    const windows = slots
        .map(({ score }, i) => ({ i, isYes: verdictFor(score) === 'yes' }))
        .filter(({ isYes }) => isYes)
        .reduce((runs, { i }) => {
            const last = runs.at(-1);
            return last?.at(-1) === i - 1 ? [...runs.slice(0, -1), [...last, i]] : [...runs, [i]];
        }, [])
        .map((run) => arc(angles[run[0]] - 0.1, angles[run.at(-1)] + 0.1, { class: 'window' }));
    const edge = angles.at(-1);
    return $('halo').replaceChildren(
        ...windows,
        ...beads,
        // With only a time or two left, the labels would sit on top of the beads.
        ...(slots.length > 2
            ? [
                  haloLabel(-edge - 16, state.clock(slots[0].time)),
                  haloLabel(edge + 16, state.clock(slots.at(-1).time + SLOT_SECONDS)),
              ]
            : []),
        svg('text', { id: 'chosen-time', y: 154 }),
        svg('text', { id: 'chosen-note', y: 174 }),
        arc(-edge - 6, edge + 6, { class: 'grip' })
    );
};

const phaseName = (phase) =>
    phase < 0.03 || phase > 0.97 ? 'New moon'
    : phase < 0.21 || phase > 0.79 ? 'Crescent moon'
    : phase < 0.29 || phase > 0.71 ? 'Half moon'
    : phase < 0.47 || phase > 0.53 ? 'Nearly full moon'
    : 'Full moon';

const noteFor = (evening) => (state.target === 'Moon' ? phaseName(evening.moonPhase) : (state.target ?? 'Nothing up'));

const fact = (name, value) => el('div', [el('dt', name), el('dd', value)]);

const showGuide = (evening, { weather, targets }) => {
    const target = targets.find(({ name }) => name === state.target);
    const direction = target && directionOf(target);
    $('guide-title').textContent = target ? `How to find ${spoken(target.name)}` : 'Nothing to point at yet';
    $('guide-body').replaceChildren(
        ...(target
            ? [
                  el('dl', [
                      fact('Look', direction[0].toUpperCase() + direction.slice(1)),
                      fact('Height', heightOf(target)),
                      fact('At', $('chosen-time').textContent),
                  ], { className: 'look' }),
                  el('p', thingToFind(target.name, evening), { className: 'find' }),
                  el('p', `${eyepieceFor(target.name)} The telescope flips the picture, so things look upside down.`, { className: 'tip' }),
              ]
            : [el('p', 'Slide to another time, or try another evening.', { className: 'find' })]),
        el('dl', [
            fact('Cloud', cloudText(weather)),
            fact('Rain', percent(weather.rain)),
            fact('Wind', windText(weather)),
            fact('Air', airText(weather)),
            fact('Lens fog', fogRisk(weather)),
        ], { className: 'weather' })
    );
};

const scoreAt = ({ targets }, name) => targets.find((target) => target.name === name)?.score ?? -1;

// Lists everything up at some point this evening. Choosing one that is not up now jumps to its best time.
const showTargets = (evening) => {
    const names = ALL_TARGETS.filter((name) => evening.slots.some((slot) => scoreAt(slot, name) >= 0));
    const choose = (name) => {
        const isUp = scoreAt(evening.slots[state.slot], name) >= 0;
        const best = bestIndex(evening.slots.map((slot) => ({ score: scoreAt(slot, name) })));
        showSlot(isUp ? state.slot : best, name);
    };
    $('targets').replaceChildren(
        ...(names.length > 1
            ? names.map((name) => {
                  const button = el('button', name, { type: 'button', onclick: () => choose(name) });
                  button.setAttribute('aria-pressed', name === state.target);
                  return button;
              })
            : [])
    );
};

// Keeps the chosen target while sliding, for as long as it is up.
const showSlot = (index, wanted = state.target) => {
    const evening = state.evenings[state.evening];
    const slot = evening.slots[index];
    state.slot = index;
    if (!slot) {
        state.target = null;
        $('targets').replaceChildren();
        showTarget(null, evening);
        // Nothing to slide through, but the sky still shows the evening's weather.
        const weather = evening.slots[Math.floor(evening.slots.length / 2)]?.weather;
        showWeather((weather?.cloud ?? 0) / 100, weather?.rain ?? 0);
        return;
    }
    const isUp = slot.targets.some(({ name }) => name === wanted);
    state.target = isUp ? wanted : (slot.targets[0]?.name ?? null);
    const time = state.clock(slot.time);
    const isBest = index === evening.best && slot.score > 0;
    const bestNote = verdictFor(slot.score) === 'no' ? 'Best chance' : 'Best time';
    const note = isBest ? bestNote : noteFor(evening);
    [...$('halo').querySelectorAll('.bead')].map((bead, i) => bead.classList.toggle('chosen', i === index));
    $('chosen-time').textContent = time;
    $('chosen-note').textContent = note;
    $('slot').value = index;
    $('slot').setAttribute('aria-valuetext', `${time}, ${VERDICTS[verdictFor(slot.score)]}, ${state.target ?? 'nothing up'}, ${cloudText(slot.weather)} cloud`);
    showTarget(state.target, evening);
    showTargets(evening);
    showGuide(evening, slot);
    showWeather((slot.weather.cloud ?? 0) / 100, slot.weather.rain);
};

const slotRow = ({ time, weather, targets, score }) => {
    const verdict = verdictFor(score);
    return el(
        'tr',
        [
            el('th', state.clock(time), { scope: 'row' }),
            ...[
                VERDICTS[verdict],
                targets.map(({ name }) => name).join(', ') || 'Nothing',
                cloudText(weather),
                windText(weather),
                percent(weather.rain),
                airText(weather),
            ].map((cell) => el('td', cell)),
        ],
        { className: verdict }
    );
};

const eveningName = (index) => (index === 0 ? 'Tonight' : state.dates.weekday(state.evenings[index].noon));

const nextYes = (from) => {
    const index = state.evenings.findIndex(({ score }, i) => i > from && verdictFor(score) === 'yes');
    if (index !== -1) return `Next good one: ${eveningName(index)}`;
    const next = state.upcoming.moons.find(({ start }) => start > state.evenings.at(-1).noon);
    const isMoonDue = state.upcoming.moons[0]?.start <= state.evenings.at(-1).noon;
    return next && !isMoonDue && !hasPlanets()
        ? `Next good moon: ${state.dates.day(next.start)}`
        : 'No clear evening in the forecast yet';
};

// Why there is no moon to see between sunset and 22:00.
const moonAbsence = (phase) =>
    phase > 0.92 || phase < 0.12 ? 'It is too close to the sun'
    : phase > 0.52 ? 'It rises too late'
    : 'It stays too low';

// The main thing in the way of a good view.
const problemWith = ({ weather, targets }) => {
    if (weather.rain >= 45) return 'rain is likely';
    if (effectiveCloud(weather) >= 30) return 'it is cloudy';
    if (weather.wind >= 20) return 'it is windy';
    if (targets[0].name === 'Mars') return 'Mars is only a dot';
    return targets[0].altitude < 25 ? 'it is low in the sky' : 'the air is shaky';
};

const answerFor = (evening, index) => {
    const name = eveningName(index);
    const verdict = verdictFor(evening.score);
    const not = index === 0 ? 'Not tonight' : `Not on ${name}`;
    if (!evening.hasTargets && !hasPlanets()) {
        const title = index === 0 ? 'No moon tonight' : `No moon on ${name}`;
        return [title, `${moonAbsence(evening.moonPhase)}. ${nextYes(index)}`];
    }
    if (!evening.hasTargets) {
        const isQuiet = state.evenings.every(({ hasTargets }) => !hasTargets);
        return [not, isQuiet ? 'Nothing is up before 22:00 this week' : `Nothing is up before 22:00. ${nextYes(index)}`];
    }
    const slot = evening.slots[evening.best];
    const reason = problemWith(slot);
    if (verdict === 'no') return [not, `${reason[0].toUpperCase()}${reason.slice(1)}. ${nextYes(index)}`];
    const [target] = slot.targets;
    const where = `${name} at ${state.clock(slot.time)}, look ${directionOf(target)}`;
    return verdict === 'yes'
        ? [`Yes, ${spoken(target.name)}`, where]
        : [`Maybe ${spoken(target.name)}`, `${where}, but ${reason}`];
};

const showEvening = (index, slotTime, target) => {
    const evening = state.evenings[index];
    state.evening = index;
    const [answer, advice] = answerFor(evening, index);
    $('verdict').textContent = answer;
    $('advice').textContent = advice;
    [...$('nights').children].map((button, i) => button.setAttribute('aria-pressed', i === index));

    const hasSlots = evening.hasTargets;
    $('slot').hidden = !hasSlots;
    $('slot').max = Math.max(0, evening.slots.length - 1);
    $('hint').hidden = evening.slots.length < 2 || !hasSlots || hasScrubbed();
    $('every-slot').hidden = !hasSlots;
    $('guide').hidden = !hasSlots;
    $('table').replaceChildren(
        el('table', [
            el('thead', el('tr', COLUMNS.map((name) => el('th', name, { scope: 'col' })))),
            el('tbody', evening.slots.map(slotRow)),
        ])
    );
    showHalo(hasSlots ? evening : { slots: [] });
    const kept = evening.slots.findIndex(({ time }) => time === slotTime);
    showSlot(hasSlots ? (kept >= 0 ? kept : evening.best) : -1, target ?? null);
};

const eveningButton = (evening, index) => {
    const verdict = verdictFor(evening.score);
    const target = evening.slots[evening.best]?.targets[0]?.name;
    return el(
        'button',
        [
            el('span', index === 0 ? 'Tonight' : state.dates.short(evening.noon)),
            targetThumb(target, evening),
            el('b', VERDICTS[verdict]),
        ],
        {
            type: 'button',
            className: verdict,
            ariaLabel: `${eveningName(index)}, ${VERDICTS[verdict]}, ${target ?? 'nothing up'}`,
            onclick: () => showEvening(index),
        }
    );
};

const showUpcoming = () => {
    const { moons, planet } = state.upcoming;
    const range = ({ start, end }) => state.dates.long.formatRange(new Date(start * 1000), new Date(end * 1000)).replace(/\s–\s/, '–');
    const lines = [
        ...moons.map((run) =>
            el('p', [
                phaseThumb(run.phase),
                el('span', run.start === run.end ? state.dates.day(run.start) : `${range(run)}, best around ${state.dates.day(run.best)}`),
            ])
        ),
        ...(planet
            ? [el('p', [
                  el('img', [], { src: planetImage(planet.name, { ringTilt: 13 }), alt: '' }),
                  el('span', `${planet.name} is back from ${state.dates.day(planet.noon)}`),
              ])]
            : []),
    ];
    $('upcoming-body').replaceChildren(...lines);
    $('upcoming').hidden = lines.length === 0;
};

const render = (result, place) => {
    const { forecast, savedAt, isStale } = result;
    const { timezone } = forecast;
    const now = Date.now() / 1000;
    const evenings = buildEvenings(globalThis.Astronomy, place, timezone, toHours(forecast.hourly), now, hasPlanets() ? ALL_TARGETS : ['Moon']);
    if (evenings.length === 0) throw new Error('The saved forecast is too old');

    // Coming back to the app keeps the evening, time and target that were on screen.
    const previous = state.evenings[state.evening];
    const kept = evenings.findIndex(({ noon }) => noon === previous?.noon);
    const keptTime = kept >= 0 ? previous.slots[state.slot]?.time : undefined;
    const keptTarget = kept >= 0 ? state.target : null;

    state.result = result;
    state.evenings = evenings;
    state.clock = formatter(timezone, { hour: '2-digit', minute: '2-digit' });
    state.dates = {
        short: formatter(timezone, { weekday: 'short' }),
        weekday: formatter(timezone, { weekday: 'long' }),
        day: formatter(timezone, { day: 'numeric', month: 'long' }),
        long: new Intl.DateTimeFormat('en-GB', { timeZone: timezone, day: 'numeric', month: 'long' }),
    };
    state.upcoming = {
        moons: moonEvenings(globalThis.Astronomy, place, timezone, now),
        planet: !hasPlanets() || evenings.some(({ hasTargets }) => hasTargets)
            ? null
            : nextPlanet(globalThis.Astronomy, place, timezone, now),
    };
    document.body.classList.toggle('south', place.latitude < 0);
    $('nights').replaceChildren(...evenings.map(eveningButton));
    showEvening(Math.max(0, kept), keptTime, keptTarget);
    showUpcoming();
    evenings.map(({ moonPhase: phase }) => Object.assign(new Image(), { src: moonImage(phase) }));

    const saved = new Date(savedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
    $('updated').textContent = `Updated ${saved}, your time. Forecast times are local to the place.`;
    $('planets-row').hidden = false;
    $('safety').hidden = false;
    $('retry').hidden = !isStale;
    $('status').textContent = isStale ? `Could not update. Showing the old forecast from ${saved}.` : '';
};

const clearForecast = () => {
    state.evenings = [];
    [$('halo'), $('nights'), $('targets'), $('guide-body'), $('upcoming-body'), $('table')].map((node) => node.replaceChildren());
    [$('verdict'), $('advice'), $('updated')].map((node) => Object.assign(node, { textContent: '' }));
    $('slot').hidden = true;
    $('hint').hidden = true;
    [$('every-slot'), $('guide'), $('upcoming'), $('planets-row'), $('safety'), $('retry')].map((node) => Object.assign(node, { hidden: true }));
    $('target').className = 'moon';
    sweepMoon(moonPhase(globalThis.Astronomy, new Date()));
    showWeather(0, 0);
};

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
        clearForecast();
        $('retry').hidden = false;
        $('status').textContent = 'Could not load the forecast. Tap Refresh to try again.';
    }
};

const cancelSearch = () => {
    clearTimeout(state.searchTimer);
    state.search.abort();
};

const setPlace = (place) => {
    cancelSearch();
    state.place = place;
    save(PLACE_KEY, place);
    $('place').textContent = place.name;
    $('place').hidden = false;
    $('start').hidden = true;
    $('refresh').hidden = false;
    $('finder').close();
    clearForecast();
    load();
};

const round = (value) => Math.round(value * 100) / 100;

const HANDLE_LOCATE = () => {
    $('finder').close();
    $('status').textContent = 'Finding your location…';
    navigator.geolocation.getCurrentPosition(
        ({ coords }) => {
            const latitude = round(coords.latitude);
            const longitude = round(coords.longitude);
            setPlace({ name: `My location`, latitude, longitude });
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

const openFinder = () => {
    $('search').value = '';
    $('results').replaceChildren();
    $('finder').showModal();
    $('search').focus();
};

const HANDLE_SCRUB_END = () => {
    if (hasScrubbed()) return;
    $('hint').hidden = true;
    save(SCRUBBED_KEY, true);
};

const HANDLE_SCRUB = (event) => {
    if (!event.target.closest('.grip') || (event.type === 'pointermove' && event.buttons === 0)) return;
    event.target.setPointerCapture(event.pointerId);
    const box = $('halo').getBoundingClientRect();
    const x = event.clientX - box.left - box.width / 2;
    const y = event.clientY - box.top - box.height / 2;
    const angle = (Math.atan2(x, -y) * 180) / Math.PI;
    const distances = haloAngles(state.evenings[state.evening].slots.length).map((ray) => Math.abs(ray - angle));
    const nearest = distances.indexOf(Math.min(...distances));
    if (nearest !== state.slot) showSlot(nearest);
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
$('start-locate').addEventListener('click', HANDLE_LOCATE);
$('start-search').addEventListener('click', openFinder);
$('place').addEventListener('click', openFinder);
$('close').addEventListener('click', () => $('finder').close());
$('finder').addEventListener('close', cancelSearch);
$('finder').addEventListener('click', ({ target }) => target === $('finder') && $('finder').close());
$('halo').addEventListener('pointerdown', HANDLE_SCRUB);
$('halo').addEventListener('pointermove', HANDLE_SCRUB);
$('halo').addEventListener('pointerup', HANDLE_SCRUB_END);
$('slot').addEventListener('input', ({ target }) => showSlot(Number(target.value)));
$('refresh').addEventListener('click', () => load({ force: true }));
$('retry').addEventListener('click', () => load({ force: true }));
$('planets').checked = hasPlanets();
$('planets').addEventListener('change', ({ target }) => {
    save(PLANETS_KEY, target.checked);
    state.target = null;
    render(state.result, state.place);
});
$('search').addEventListener('input', HANDLE_SEARCH);
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') load();
});

$('rain').replaceChildren(
    ...Array.from({ length: DROP_COUNT }, (_, i) => {
        const drop = el('img', [], { src: 'img/drop.webp', alt: '' });
        // Even columns with a random start, so drops never line up.
        drop.style.setProperty('--x', `${(((i * 0.618) % 1) * 97).toFixed(1)}%`);
        drop.style.setProperty('--y', `${(Math.random() * 90).toFixed(1)}%`);
        drop.style.setProperty('--time', `${(1.2 + Math.random() * 0.8).toFixed(2)}s`);
        drop.style.setProperty('--delay', `${(-2 * Math.random()).toFixed(2)}s`);
        return drop;
    })
);
document.body.classList.add('rise');
clearForecast();
const remembered = readPlace();
if (remembered) {
    setPlace(remembered);
} else {
    $('verdict').textContent = 'Can we see the moon?';
    $('advice').textContent = 'The best evenings to point your telescope at the moon';
    $('start').hidden = false;
}
