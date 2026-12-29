import { getForecast, searchPlaces } from './api.js?v=4';
import { ALL_TARGETS, buildEvenings, moonEvenings, moonPhase, nextPlanet, toHours } from './evenings.js?v=4';
import { bestIndex, effectiveCloud, verdictFor } from './score.js?v=4';

const PLACE_KEY = 'night-sky:place';
const PLANETS_KEY = 'night-sky:planets';
const SCRUBBED_KEY = 'night-sky:scrubbed';
const SEARCH_DELAY_MS = 300;
const PHASE_COUNT = 30;
// Cloud cover (0 to 1) at which each cloud drifts in front of the moon.
const CLOUD_THRESHOLDS = [0.1, 0.25, 0.4, 0.55, 0.7, 0.85];

const HALO = { radius: 160, smallest: 4.5, largest: 11.5, best: 19, maxStep: 21, maxSpread: 236 };
const SWEEP_STEP_MS = 55;
const DROP_COUNT = 34;
const RAIN_STARTS = 20;
const RAIN_HEAVY = 80;
// The ring tilts, in degrees, that Saturn was rendered at.
const RING_TILTS = [2, 7, 13, 20, 26];
const COMPASS_SHORT = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const VERDICTS = { yes: 'Good', maybe: 'Fair', no: 'Poor' };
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

const dewRisk = ({ temperature, dewPoint }) => {
    if (temperature === null || dewPoint === null) return 'Unknown';
    const spread = temperature - dewPoint;
    return spread < 2 ? 'High' : spread < 4 ? 'Medium' : 'Low';
};

// Fast wind high up makes the air shimmer, which blurs the view.
const seeingText = ({ jet }) => (jet === null ? 'Unknown' : jet < 90 ? 'Good' : jet < 160 ? 'Fair' : 'Poor');
const cloudText = ({ cloud }) => (cloud === null ? 'Unknown' : percent(cloud));
const windText = ({ wind }) => `${Math.round(wind)} km/h`;
const compass = (names, azimuth) => names[Math.round(azimuth / 45) % 8];
const directionOf = ({ azimuth }) => compass(COMPASS, azimuth);
const heightOf = ({ altitude }) => `${Math.round(altitude)}°`;
const positionText = (position) =>
    position.altitude < 0 ? 'Down' : `${heightOf(position)} ${compass(COMPASS_SHORT, position.azimuth)}`;
const spoken = (name) => (name === 'Moon' ? 'the moon' : name);

const whatToExpect = (name, { moonFraction, ringTilt }) => {
    if (name === 'Moon') {
        if (moonFraction < 0.3) return 'Look along the terminator, the line between light and dark, for craters. The dark side may show earthshine.';
        if (moonFraction < 0.9) return 'Shadows are longest along the terminator, the line between light and dark, so craters stand out most there.';
        return 'There are few shadows, so craters look flat. Look for the bright rays around Tycho and Copernicus.';
    }
    return {
        Saturn: `The rings are tilted ${Math.round(ringTilt)}°${ringTilt < 9 ? ', so they look thin' : ''}.`,
        Jupiter: 'Up to four moons show as dots in a line beside it.',
        Venus: 'It shows a phase, like the moon.',
        Mars: 'It is too small to show any detail in this telescope.',
    }[name];
};

const eyepieceFor = (name) =>
    name === 'Moon'
        ? 'Start with the 20\u00a0mm eyepiece. The 4\u00a0mm shows more detail, but is softer.'
        : 'Centre it with the 20\u00a0mm eyepiece, then switch to the 4\u00a0mm. It drifts out of view quickly.';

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

// Angle of each hour in degrees clockwise from the top, starting on the left.
const haloAngles = (count) => {
    const step = count > 1 ? Math.min(HALO.maxStep, HALO.maxSpread / (count - 1)) : 0;
    return Array.from({ length: count }, (_, i) => (i - (count - 1) / 2) * step);
};

const onHalo = (angle, radius) => {
    const radians = (angle * Math.PI) / 180;
    return [Math.sin(radians) * radius, -Math.cos(radians) * radius].map((value) => value.toFixed(1));
};

const haloLabel = (angle, text, radius = HALO.radius - 4) => {
    const [x, y] = onHalo(angle, radius);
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
    const midnight = slots.findIndex(({ time }) => state.clock(time) === '00:00');
    return $('halo').replaceChildren(
        ...windows,
        ...beads,
        // With only a time or two left, the labels would sit on top of the beads.
        ...(slots.length > 2
            ? [
                  haloLabel(-edge - 16, state.clock(slots[0].time)),
                  haloLabel(edge + 16, state.clock(slots.at(-1).time)),
              ]
            : []),
        ...(midnight > 0 && midnight < slots.length - 1 && midnight !== best ? [haloLabel(angles[midnight], '00:00', HALO.radius + 27)] : []),
        svg('text', { id: 'chosen-time', y: 154 }),
        svg('text', { id: 'chosen-note', y: 174 }),
        arc(-edge - 6, edge + 6, { class: 'grip' })
    );
};

const phaseName = (phase) =>
    phase < 0.03 || phase > 0.97 ? 'New moon'
    : phase < 0.22 ? 'Waxing crescent'
    : phase < 0.28 ? 'First quarter'
    : phase < 0.47 ? 'Waxing gibbous'
    : phase < 0.53 ? 'Full moon'
    : phase < 0.72 ? 'Waning gibbous'
    : phase < 0.78 ? 'Last quarter'
    : 'Waning crescent';

const fact = (name, value) => el('div', [el('dt', name), el('dd', value)]);

const showGuide = (evening, { weather, targets }) => {
    const target = targets.find(({ name }) => name === state.target);
    const direction = target && directionOf(target);
    $('guide-title').textContent = target ? `Observing ${spoken(target.name)}` : 'Nothing up at this time';
    $('guide-body').replaceChildren(
        ...(target
            ? [
                  el('dl', [
                      fact('Direction', direction[0].toUpperCase() + direction.slice(1)),
                      fact('Height', heightOf(target)),
                      fact('At', $('chosen-time').textContent),
                  ], { className: 'look' }),
                  el('p', whatToExpect(target.name, evening), { className: 'find' }),
                  el('p', `${eyepieceFor(target.name)} The telescope shows everything upside down.`, { className: 'tip' }),
              ]
            : [el('p', 'Choose another time or evening.', { className: 'find' })]),
        el('dl', [
            fact('Cloud', cloudText(weather)),
            fact('Rain', percent(weather.rain)),
            fact('Wind', windText(weather)),
            fact('Seeing', seeingText(weather)),
            fact('Dew risk', dewRisk(weather)),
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

// One row per hour of forecast, showing where the chosen target is.
const showTable = ({ slots }) => {
    const name = state.target ?? 'Moon';
    $('table').replaceChildren(
        el('table', [
            el('thead', el('tr', ['Time', 'View', name, 'Cloud', 'Rain', 'Wind', 'Temp'].map((text) => el('th', text, { scope: 'col' })))),
            el('tbody', slots.map((slot, i) => {
                const { time, weather, positions } = slot;
                const score = scoreAt(slot, name);
                const verdict = verdictFor(score);
                return el('tr', [
                    el('th', state.clock(time), { scope: 'row' }),
                    ...[
                        score >= 0 ? VERDICTS[verdict] : '–',
                        positionText(positions.find((position) => position.name === name)),
                        cloudText(weather),
                        percent(weather.rain),
                        windText(weather),
                        weather.temperature === null ? '–' : `${Math.round(weather.temperature)}°`,
                    ].map((cell) => el('td', cell)),
                ], { className: `${verdict}${i === state.slot ? ' chosen' : ''}` });
            })),
        ])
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
        showTable(evening);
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
    const position = slot.positions.find(({ name }) => name === (state.target ?? 'Moon'));
    const note = isBest ? bestNote : `${position.name} ${positionText(position).replace('Down', 'is down')}`;
    [...$('halo').querySelectorAll('.bead')].map((bead, i) => bead.classList.toggle('chosen', i === index));
    $('chosen-time').textContent = time;
    $('chosen-note').textContent = note;
    $('slot').value = index;
    $('slot').setAttribute('aria-valuetext', `${time}, ${VERDICTS[verdictFor(slot.score)]}, ${state.target ?? 'nothing up'}, ${cloudText(slot.weather)} cloud`);
    showTarget(state.target, evening);
    showTargets(evening);
    showGuide(evening, slot);
    showTable(evening);
    showWeather((slot.weather.cloud ?? 0) / 100, slot.weather.rain);
};

const eveningName = (index) => (index === 0 ? 'Tonight' : state.dates.weekday(state.evenings[index].noon));

const nextYes = (from) => {
    const index = state.evenings.findIndex(({ score }, i) => i > from && verdictFor(score) === 'yes');
    if (index !== -1) return `Next good night: ${eveningName(index)}`;
    const next = state.upcoming.moons.find(({ start }) => start > state.evenings.at(-1).noon);
    const isMoonDue = state.upcoming.moons[0]?.start <= state.evenings.at(-1).noon;
    return next && !isMoonDue && !hasPlanets()
        ? `Next good moon evening: ${state.dates.day(next.start)}`
        : 'No clear night in the forecast yet';
};

// Adds the weekday when a time falls on another date than the evening itself.
const eveningTime = (time, { noon }) =>
    state.dates.day(time) === state.dates.day(noon) ? state.clock(time) : `${state.dates.short(time)} ${state.clock(time)}`;

// Why there is no moon to see between dusk and dawn.
const moonAbsence = (evening) => {
    const { moon: { rise, set }, dawn, sunset, noon } = evening;
    const at = (time) => `at ${state.clock(time)}${state.dates.day(time) === state.dates.day(noon) ? '' : ` on ${state.dates.weekday(time)}`}`;
    if (rise !== null && rise >= dawn) return `The moon rises ${at(rise)}`;
    if (set !== null && sunset !== null && set < sunset + 90 * 60) return `The moon sets ${at(set)}`;
    return 'The moon stays below 15° while it is dark';
};

const showMoonTimes = (evening) => {
    const { moon: { rise, highest, set }, sunset } = evening;
    const timeOr = (time) => (time === null ? 'None' : eveningTime(time, evening));
    $('moon-times').replaceChildren(
        fact('Moonrise', timeOr(rise)),
        fact(highest ? `Highest, ${heightOf(highest)}` : 'Highest', timeOr(highest?.time ?? null)),
        fact('Moonset', timeOr(set))
    );
    $('moon-times').hidden = false;
    $('moon-phase').textContent = [
        `${phaseName(evening.moonPhase)}, ${percent(evening.moonFraction * 100)} lit`,
        ...(sunset === null ? [] : [`Sunset ${state.clock(sunset)}`]),
    ].join('. ');
};

// The main thing in the way of a good view.
const problemWith = ({ weather, targets }) => {
    if (weather.rain >= 45) return 'rain is likely';
    if (effectiveCloud(weather) >= 30) return 'it is cloudy';
    if (weather.wind >= 20) return 'it is windy';
    if (targets[0].name === 'Mars') return 'Mars is only a dot';
    return targets[0].altitude < 25 ? 'it is low in the sky' : 'the seeing is poor';
};

const answerFor = (evening, index) => {
    const verdict = verdictFor(evening.score);
    const day = index === 0 ? 'tonight' : `on ${eveningName(index)}`;
    const when = `${evening.isLate && verdict !== 'no' ? 'late ' : ''}${day}`;
    if (!evening.hasTargets && !hasPlanets()) return [`No moon ${when}`, `${moonAbsence(evening)}. ${nextYes(index)}`];
    if (!evening.hasTargets) {
        const isQuiet = state.evenings.every(({ hasTargets }) => !hasTargets);
        return [`Nothing up ${when}`, isQuiet ? 'Nothing is up while it is dark this week' : `Nothing is up while it is dark. ${nextYes(index)}`];
    }
    const slot = evening.slots[evening.best];
    const reason = problemWith(slot);
    const title = `${VERDICTS[verdict]} ${when}`;
    if (verdict === 'no') return [title, `${reason[0].toUpperCase()}${reason.slice(1)}. ${nextYes(index)}`];
    const [target] = slot.targets;
    const where = `${target.name} best at ${state.clock(slot.time)}, ${heightOf(target)} up in the ${directionOf(target)}`;
    return [title, verdict === 'yes' ? where : `${where}, but ${reason}`];
};

const showEvening = (index, slotTime, target) => {
    const evening = state.evenings[index];
    state.evening = index;
    const [answer, advice] = answerFor(evening, index);
    $('verdict').textContent = answer;
    $('advice').textContent = advice;
    [...$('nights').children].map((button, i) => button.setAttribute('aria-pressed', i === index));

    const hasSlots = evening.slots.length > 0;
    $('slot').hidden = !hasSlots;
    $('slot').max = Math.max(0, evening.slots.length - 1);
    $('hint').hidden = evening.slots.length < 2 || hasScrubbed();
    $('hours').hidden = !hasSlots;
    showMoonTimes(evening);
    $('guide').hidden = !hasSlots;
    showHalo(evening);
    const kept = evening.slots.findIndex(({ time }) => time === slotTime);
    showSlot(hasSlots ? (kept >= 0 ? kept : evening.best) : -1, target ?? null);
};

const eveningButton = (evening, index) => {
    const verdict = verdictFor(evening.score);
    const target = evening.slots[evening.best]?.targets[0]?.name;
    const isLate = evening.isLate && verdict !== 'no';
    const label = isLate ? 'Late' : evening.hasTargets ? VERDICTS[verdict] : 'None';
    return el(
        'button',
        [
            el('span', index === 0 ? 'Tonight' : state.dates.short(evening.noon)),
            targetThumb(target, evening),
            el('b', label),
        ],
        {
            type: 'button',
            className: verdict,
            ariaLabel: `${eveningName(index)}, ${target ? `${VERDICTS[verdict]}${isLate ? ' late' : ''}, ${target}` : 'nothing up'}`,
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
    [$('hours'), $('moon-times'), $('guide'), $('upcoming'), $('planets-row'), $('safety'), $('retry')].map((node) => Object.assign(node, { hidden: true }));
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
    $('verdict').textContent = 'Moon and telescope forecast';
    $('advice').textContent = 'Moon times and viewing conditions, hour by hour, for the next 8 nights';
    $('start').hidden = false;
}
