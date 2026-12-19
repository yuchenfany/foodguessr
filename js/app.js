/* FoodGuessr: see a dish, pick its country of origin on the map. */
(() => {
  'use strict';

  const ROUNDS = 5;
  const MAX_POINTS = 5000;
  const HINT_COST = 1000;
  const ROUND_SECONDS = 45;
  const EARTH_KM = 6371;
  let W = 960, H = 500; // map size in px, kept equal to the svg's box by layout()
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const $ = id => document.getElementById(id);
  const fmt = n => Math.round(n).toLocaleString('en-US');
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const store = {
    get(key, fallback) {
      try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
    },
  };

  const settings = { sound: store.get('fg-sound', true), timer: store.get('fg-timer', true) };

  let dishes = [];
  const countries = new Map();   // key -> { key, name, feature, centroid, neighbors:Set }
  const byName = new Map();      // lower-case name -> key
  let game = null;               // { queue, index, total, rounds: [] }
  let round = null;              // { dish, pick, hints:Set, done, arc, deadline }
  let world = null;              // every country, for fitting the projection

  // ---------- sound: small synthesised effects, no audio files ----------
  const sound = {
    ctx: null,
    tone(freq, at, dur, type = 'triangle', gain = 0.12, slideTo = null) {
      const t = this.ctx.currentTime + at;
      const osc = this.ctx.createOscillator();
      const amp = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
      amp.gain.setValueAtTime(0.0001, t);
      amp.gain.exponentialRampToValueAtTime(gain, t + 0.012);
      amp.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(amp).connect(this.ctx.destination);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    },
    play(name) {
      if (!settings.sound) return;
      try {
        this.ctx ??= new (window.AudioContext || window.webkitAudioContext)();
        if (this.ctx.state === 'suspended') this.ctx.resume();
        const n = (...a) => this.tone(...a);
        switch (name) {
          case 'pick': n(620, 0, 0.07); n(880, 0.05, 0.08); break;
          case 'hint': n(700, 0, 0.09, 'sine'); n(520, 0.08, 0.14, 'sine'); break;
          case 'tick': n(1100, 0, 0.04, 'square', 0.04); break;
          case 'correct': [523, 659, 784, 1047].forEach((f, i) => n(f, i * 0.09, 0.22)); n(1319, 0.36, 0.4, 'sine', 0.1); break;
          case 'close': n(523, 0, 0.16); n(659, 0.12, 0.26); break;
          case 'wrong': n(300, 0, 0.22, 'sawtooth', 0.07, 190); n(200, 0.2, 0.34, 'sawtooth', 0.07, 120); break;
          case 'timeup': [0, 0.16, 0.32].forEach(at => n(330, at, 0.12, 'square', 0.06)); break;
          case 'next': n(440, 0, 0.06, 'sine'); n(660, 0.05, 0.09, 'sine'); break;
          case 'final': [523, 523, 659, 784, 659, 784, 1047].forEach((f, i) => n(f, i * 0.12, i === 6 ? 0.6 : 0.16)); break;
        }
      } catch { /* audio unavailable: play silently */ }
    },
  };

  // ---------- small animation helpers ----------
  function countTo(el, from, to, prefix = '', ms = 800) {
    if (reducedMotion || from === to) { el.textContent = prefix + fmt(to); return; }
    const t0 = performance.now();
    el.textContent = prefix + fmt(from);
    const step = now => {
      const p = Math.min(1, (now - t0) / ms);
      el.textContent = prefix + fmt(from + (to - from) * (1 - Math.pow(1 - p, 3)));
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function replay(el, cls) { // restart a CSS animation
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
  }

  function confetti() {
    if (reducedMotion) return;
    const canvas = $('confetti');
    const ctx = canvas.getContext('2d');
    canvas.width = innerWidth;
    canvas.height = innerHeight;
    canvas.hidden = false;
    const colors = ['#d6322b', '#f4b400', '#1c8a4d', '#ff8a3d', '#ffffff'];
    const parts = Array.from({ length: 110 }, () => ({
      x: innerWidth / 2 + (Math.random() - 0.5) * 240,
      y: innerHeight * 0.4,
      vx: (Math.random() - 0.5) * 16,
      vy: -Math.random() * 14 - 4,
      size: Math.random() * 7 + 5,
      rot: Math.random() * 6,
      spin: (Math.random() - 0.5) * 0.5,
      color: colors[Math.floor(Math.random() * colors.length)],
    }));
    const t0 = performance.now();
    const LIFE = 1900;
    const draw = now => {
      const age = now - t0;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.globalAlpha = Math.max(0, 1 - Math.pow(age / LIFE, 3));
      for (const p of parts) {
        p.vy += 0.4; p.vx *= 0.99;
        p.x += p.vx; p.y += p.vy; p.rot += p.spin;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 3, p.size, p.size * 0.66);
        ctx.restore();
      }
      if (age < LIFE) requestAnimationFrame(draw); else canvas.hidden = true;
    };
    requestAnimationFrame(draw);
  }

  function renderBest() {
    const best = store.get('fg-best', 0);
    $('best').hidden = !best;
    $('best-value').textContent = fmt(best);
  }

  // ---------- map ----------
  const svg = d3.select('#map');
  const layer = svg.append('g');
  const projection = d3.geoMercator();
  const path = d3.geoPath(projection);
  const zoom = d3.zoom()
    .scaleExtent([1, 40])
    .on('zoom', e => {
      layer.attr('transform', e.transform);
      layer.selectAll('.dot').attr('r', 3.5 / Math.sqrt(e.transform.k));
    });
  svg.call(zoom).on('dblclick.zoom', null);

  // Area-weighted centre of a country's largest landmass, so far-off territories don't drag it away.
  function mainCentroid(feature) {
    const g = feature.geometry;
    if (g.type !== 'MultiPolygon') return d3.geoCentroid(g);
    let best = null, bestArea = -1;
    for (const coordinates of g.coordinates) {
      const poly = { type: 'Polygon', coordinates };
      const area = d3.geoArea(poly);
      if (area > bestArea) { bestArea = area; best = poly; }
    }
    return d3.geoCentroid(best);
  }

  function buildMap(topology) {
    const geoms = topology.objects.countries.geometries;
    const neighbors = topojson.neighbors(geoms);
    const features = topojson.feature(topology, topology.objects.countries).features;
    const keyOf = f => f.id ?? f.properties.name;

    features.forEach((feature, i) => {
      if (feature.id === '010') return; // Antarctica: no kitchens
      const key = keyOf(feature);
      countries.set(key, {
        key,
        name: feature.properties.name,
        feature,
        centroid: mainCentroid(feature),
        neighbors: new Set(neighbors[i].map(j => keyOf(features[j]))),
      });
    });

    const list = [...countries.values()];
    world = { type: 'FeatureCollection', features: list.map(c => c.feature) };

    layer.selectAll('path.country')
      .data(list, c => c.key)
      .join('path')
      .attr('class', 'country')
      .call(bindCountry);

    // Countries too small to hit at world scale (under roughly 28,000 km²) get a clickable dot.
    const tiny = list.filter(c => d3.geoArea(c.feature) < 0.0007);
    layer.selectAll('circle.dot')
      .data(tiny, c => c.key)
      .join('circle')
      .attr('class', 'dot')
      .attr('r', 3.5)
      .call(bindCountry);

    layer.append('path').attr('class', 'arc');
    layout();
    new ResizeObserver(() => requestAnimationFrame(layout)).observe(svg.node());

    const names = list.map(c => c.name).sort((a, b) => a.localeCompare(b));
    $('country-list').innerHTML = names.map(n => `<option value="${esc(n)}"></option>`).join('');
    for (const c of list) byName.set(c.name.toLowerCase(), c.key);
  }

  // Fit the world to the map's box. Runs at start and whenever the box changes size.
  function layout() {
    const box = svg.node().getBoundingClientRect();
    if (!world || box.width < 50 || box.height < 50) return;
    if (Math.abs(box.width - W) < 1 && Math.abs(box.height - H) < 1 && layout.done) return;
    layout.done = true;
    W = box.width; H = box.height;
    svg.attr('viewBox', `0 0 ${W} ${H}`);
    projection.fitExtent([[8, 8], [W - 8, H - 8]], world);
    layer.selectAll('path.country').attr('d', c => path(c.feature));
    layer.selectAll('circle.dot')
      .attr('cx', c => projection(c.centroid)[0])
      .attr('cy', c => projection(c.centroid)[1]);
    layer.select('.arc').interrupt().attr('d', round?.arc ? path(round.arc) : null);
    zoom.translateExtent([[0, 0], [W, H]]);
    svg.call(zoom.transform, d3.zoomIdentity);
  }

  function bindCountry(sel) {
    const hover = $('hover-name');
    sel
      .on('click', (event, c) => { if (!round.done) pick(c.key); })
      .on('pointerenter', (event, c) => { hover.textContent = c.name; hover.hidden = false; })
      .on('pointerleave', () => { hover.hidden = true; });
  }

  function marks(key) {
    return layer.selectAll('.country, .dot').filter(c => c.key === key);
  }

  function clearMarks() {
    layer.selectAll('.country, .dot').classed('picked wrong answer', false);
    layer.select('.arc').interrupt().attr('d', null);
  }

  function zoomTo(transform) {
    (reducedMotion ? svg : svg.transition().duration(900)).call(zoom.transform, transform);
  }

  function frame([[x0, y0], [x1, y1]], maxK) {
    const k = Math.max(1, Math.min(maxK, 0.75 / Math.max((x1 - x0) / W, (y1 - y0) / H)));
    return d3.zoomIdentity.translate(W / 2, H / 2).scale(k).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
  }

  // ---------- timer ----------
  let timerId = null;

  function stopTimer() {
    clearInterval(timerId);
    timerId = null;
  }

  function startTimer() {
    stopTimer();
    const on = settings.timer && !round.done;
    $('clock').hidden = !on;
    $('timebar').hidden = !on;
    if (!on) return;
    round.deadline = Date.now() + ROUND_SECONDS * 1000;
    round.lastTick = null;
    tick();
    timerId = setInterval(tick, 100);
  }

  function tick() {
    const left = Math.max(0, round.deadline - Date.now());
    const secs = Math.ceil(left / 1000);
    const clock = $('clock');
    clock.textContent = `0:${String(secs).padStart(2, '0')}`;
    clock.classList.toggle('low', secs <= 10);
    $('timebar-fill').style.transform = `scaleX(${left / (ROUND_SECONDS * 1000)})`;
    $('timebar-fill').classList.toggle('low', secs <= 10);
    if (secs <= 10 && secs > 0 && secs !== round.lastTick) {
      round.lastTick = secs;
      sound.play('tick');
      replay(clock, 'beat');
    }
    if (left <= 0) {
      round.timedOut = true;
      finishRound();
    }
  }

  // ---------- game ----------
  function newGame() {
    // Prefer dishes this browser hasn't served yet.
    let seen = store.get('fg-seen', []).filter(id => dishes.some(d => d.id === id));
    let fresh = dishes.filter(d => !seen.includes(d.id));
    if (fresh.length < ROUNDS) { seen = []; fresh = dishes.slice(); }
    const queue = d3.shuffle(fresh).slice(0, ROUNDS);
    store.set('fg-seen', [...seen, ...queue.map(d => d.id)]);

    game = { queue, index: 0, total: 0, rounds: [] };
    $('score').textContent = '0';
    renderBest();
    startRound();
  }

  function startRound() {
    stopTimer();
    round = { dish: game.queue[game.index], pick: null, hints: new Set(), done: false };
    const mine = round;
    clearMarks();
    svg.classed('locked', false);
    zoomTo(d3.zoomIdentity);

    // The clock starts once the photo is on screen (or after 3 s if it is slow).
    const photo = $('photo');
    const begin = () => {
      if (round !== mine || mine.started) return;
      mine.started = true;
      photo.classList.add('ready');
      startTimer();
    };
    photo.classList.remove('ready');
    photo.onload = photo.onerror = begin;
    setTimeout(begin, 3000);
    photo.removeAttribute('src');
    photo.src = round.dish.image;
    const next = game.queue[game.index + 1];
    if (next) new Image().src = next.image; // warm the cache

    $('clock').hidden = !settings.timer;
    $('clock').classList.remove('low');
    $('clock').textContent = `0:${ROUND_SECONDS}`;
    $('timebar').hidden = !settings.timer;
    $('timebar-fill').style.transform = 'scaleX(1)';
    $('timebar-fill').classList.remove('low');

    $('country-search').value = '';
    $('guess-btn').disabled = true;
    $('guessbar').hidden = false;
    renderPips();
    renderQuestion();
    replay($('panel'), 'enter');
  }

  function worth() {
    return MAX_POINTS - HINT_COST * round.hints.size;
  }

  function renderPips() {
    $('pips').innerHTML = game.queue.map((d, i) => {
      const played = game.rounds[i];
      const cls = played ? (played.correct ? 'perfect' : 'done') : i === game.index ? 'now' : '';
      const label = played ? `Round ${i + 1}: ${fmt(played.points)} points` : `Round ${i + 1}`;
      return `<li class="${cls}" title="${label}"><span class="sr-only">${label}</span></li>`;
    }).join('');
  }

  function renderQuestion(justRevealed) {
    const { dish, hints } = round;
    const hint = (id, label, body) => hints.has(id)
      ? `<div class="hint-box${id === justRevealed ? ' pop' : ''}"><p class="eyebrow">${label}</p>${body}</div>`
      : `<button type="button" class="hint-btn" data-hint="${id}"><span>Show ${label.toLowerCase()}</span><span class="cost">−${fmt(HINT_COST)} pts</span></button>`;

    $('worth').textContent = `Worth up to ${fmt(worth())} points`;
    $('panel').innerHTML = `
      <p class="eyebrow">Round ${game.index + 1} of ${ROUNDS}</p>
      <h1>Where does this dish come from?</h1>
      <p class="muted">Pick a country on the map, then press Guess. Stuck? Hints cost points.</p>
      <div class="hints">
        ${hint('ingredients', 'Ingredients', `<ul class="chips">${dish.ingredients.map(i => `<li>${esc(i)}</li>`).join('')}</ul>`)}
        ${hint('description', 'Description', `<p>${esc(dish.desc)}</p>`)}
      </div>`;
  }

  function pick(key) {
    if (round.done || !countries.has(key)) return;
    if (round.pick) marks(round.pick).classed('picked', false);
    round.pick = key;
    marks(key).classed('picked', true).filter('.country').raise();
    layer.selectAll('.dot').raise();
    $('country-search').value = countries.get(key).name;
    $('guess-btn').disabled = false;
    replay($('guess-btn'), 'nudge');
    sound.play('pick');
  }

  function score(pickKey, dish) {
    const guess = countries.get(pickKey);
    if (dish.countries.includes(pickKey)) return { correct: true, points: worth(), km: 0, target: guess, bordering: false };

    // Measure to the closest of the accepted countries.
    let target = null, km = Infinity;
    for (const key of dish.countries) {
      const c = countries.get(key);
      const d = d3.geoDistance(guess.centroid, c.centroid) * EARTH_KM;
      if (d < km) { km = d; target = c; }
    }
    // Overseas territories create far-flung borders (France meets Brazil in Guiana); those don't count.
    const bordering = km < 4500 && dish.countries.some(key => guess.neighbors.has(key));
    let share = 0.8 * Math.exp(-km / 2500);
    if (bordering) share = Math.max(share, 0.6);
    return { correct: false, points: Math.round(worth() * share / 10) * 10, km, target, bordering };
  }

  // Ends the round with the current pick, or with no guess if the clock ran out first.
  function finishRound() {
    if (round.done) return;
    round.done = true;
    stopTimer();
    $('timebar').hidden = true;
    $('clock').hidden = true;

    const { dish } = round;
    const answers = dish.countries.map(key => countries.get(key));
    const guess = round.pick ? countries.get(round.pick) : null;
    const result = guess
      ? score(round.pick, dish)
      : { correct: false, points: 0, km: null, target: answers[0], bordering: false };

    const before = game.total;
    game.total += result.points;
    game.rounds[game.index] = { dish, guess: guess ? guess.name : null, ...result };
    countTo($('score'), before, game.total);
    renderPips();

    // Paint the map: every accepted country in green, a wrong pick in red.
    svg.classed('locked', true);
    if (guess) marks(round.pick).classed('picked', false).classed('wrong', !result.correct);
    for (const a of answers) marks(a.key).classed('answer', true).filter('.country').raise();
    layer.selectAll('.dot').raise();
    layer.select('.arc').raise();

    // Frame all accepted countries, plus the guess.
    const pts = [...answers, ...(guess ? [guess] : [])].map(c => projection(c.centroid));
    let pad = 50;
    if (answers.length === 1 && (!guess || result.correct)) {
      const b = path.bounds(answers[0].feature);
      pad = Math.max(b[1][0] - b[0][0], b[1][1] - b[0][1], 40);
    }
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    zoomTo(frame([[Math.min(...xs) - pad, Math.min(...ys) - pad], [Math.max(...xs) + pad, Math.max(...ys) + pad]], 6));

    if (guess && !result.correct) {
      const from = guess.centroid, to = result.target.centroid;
      round.arc = { type: 'LineString', coordinates: [from, to] };
      const arc = layer.select('.arc');
      if (reducedMotion) {
        arc.attr('d', path(round.arc));
      } else {
        const along = d3.geoInterpolate(from, to);
        arc.transition().delay(350).duration(800)
          .attrTween('d', () => t => path({ type: 'LineString', coordinates: [from, along(Math.max(t, 0.001))] }));
      }
    }

    if (result.correct) { sound.play('correct'); confetti(); }
    else if (!guess) sound.play('timeup');
    else sound.play(result.bordering ? 'close' : 'wrong');

    $('guessbar').hidden = true;
    $('worth').textContent = '';
    const last = game.index === ROUNDS - 1;
    const verdict = result.correct
      ? `<span class="badge good">Correct</span>`
      : `<span class="badge">${!guess ? 'Time is up' : result.bordering ? 'Next door' : 'Not quite'}</span>`;
    let detail = '';
    if (!guess) {
      detail = `<p class="muted">The clock ran out before you picked a country.</p>`;
    } else if (!result.correct) {
      detail = `<p class="muted">You picked ${esc(guess.name)}, about ${fmt(Math.round(result.km / 10) * 10)} km from ${esc(result.target.name)}${result.bordering ? ', which shares a border' : ''}.${round.timedOut ? ' The clock ran out, so your pick was locked in.' : ''}</p>`;
    }
    const accepted = answers.length > 1
      ? `<p class="muted">Any of these counts: ${answers.map(a => esc(a.name)).join(', ')}.</p>`
      : '';

    $('panel').innerHTML = `
      <div class="verdict-row">${verdict}<span class="points" id="points">+0</span></div>
      <h2>${esc(dish.name)}</h2>
      <p class="origin">${esc(dish.origin)}</p>
      ${detail}
      ${accepted}
      <p>${esc(dish.desc)}</p>
      <p class="fact">${esc(dish.fact)}</p>
      <ul class="chips">${dish.ingredients.map(i => `<li>${esc(i)}</li>`).join('')}</ul>
      <button type="button" class="primary" id="next-btn">${last ? 'See final score' : 'Next dish'}</button>
      <p class="credit">
        ${dish.article ? `<a href="${esc(dish.article)}" target="_blank" rel="noopener">Read about ${esc(dish.name)} on Wikipedia</a><br>` : ''}
        Photo: ${esc(dish.credit.author)}, ${esc(dish.credit.license)},
        <a href="${esc(dish.credit.source)}" target="_blank" rel="noopener">${esc(dish.credit.site || 'Wikimedia Commons')}</a>
      </p>`;
    replay($('panel'), 'enter');
    countTo($('points'), 0, result.points, '+');
    $('next-btn').focus({ preventScroll: true });
  }

  function nextRound() {
    if (game.index === ROUNDS - 1) return showResults();
    sound.play('next');
    game.index += 1;
    startRound();
    document.querySelector('.plate').scrollTop = 0;
    if (matchMedia('(max-width: 820px)').matches) scrollTo({ top: 0, behavior: reducedMotion ? 'auto' : 'smooth' });
  }

  function showResults() {
    const max = ROUNDS * MAX_POINTS;
    const share = game.total / max;
    const verdict =
      share >= 0.9 ? 'Head chef of the world. Your passport must be full.' :
      share >= 0.7 ? 'Seasoned traveller. You clearly eat your way around.' :
      share >= 0.45 ? 'Curious eater. A few more trips and you will have it.' :
      share >= 0.2 ? 'Hungry tourist. The map is big and so is the menu.' :
      'Lost at the buffet. Try the hints next time.';
    const previous = store.get('fg-best', 0);
    const record = game.total > previous;
    if (record) store.set('fg-best', game.total);
    renderBest();

    $('results-title').innerHTML = `<span id="results-total">0</span> <small>/ ${fmt(max)}</small>`;
    $('results-verdict').textContent = verdict;
    $('recap').innerHTML = game.rounds.map((r, i) => `
      <li style="--i:${i}">
        <img src="${esc(r.dish.image)}" alt="">
        <div><div class="name">${esc(r.dish.name)}</div><div class="where">${esc(r.dish.origin)}${r.correct ? '' : ` · you said ${esc(r.guess ?? 'nothing')}`}</div></div>
        <div class="pts">${fmt(r.points)}</div>
      </li>`).join('');
    const best = $('results-best');
    best.classList.toggle('record', record);
    best.textContent = record
      ? (previous ? `New personal best! You beat ${fmt(previous)}.` : 'New personal best!')
      : game.total === previous ? `You matched your personal best of ${fmt(previous)}.`
      : `Personal best: ${fmt(previous)}`;
    $('results').showModal();
    countTo($('results-total'), 0, game.total, '', 1200);
    sound.play('final');
    if (record || share >= 0.7) confetti();
  }

  // ---------- wiring ----------
  $('panel').addEventListener('click', e => {
    const hintBtn = e.target.closest('[data-hint]');
    if (hintBtn && !round.done) {
      round.hints.add(hintBtn.dataset.hint);
      sound.play('hint');
      renderQuestion(hintBtn.dataset.hint);
      replay($('worth'), 'pop');
    }
    if (e.target.id === 'next-btn') nextRound();
  });

  $('guessbar').addEventListener('submit', e => {
    e.preventDefault();
    trySearch();
    if (round.pick) finishRound();
  });

  function trySearch() {
    const key = byName.get($('country-search').value.trim().toLowerCase());
    if (!key || key === round.pick || round.done) return;
    pick(key);
    const c = countries.get(key);
    const b = path.bounds(c.feature);
    const [x, y] = projection(c.centroid);
    const span = Math.max(b[1][0] - b[0][0], b[1][1] - b[0][1], 30);
    zoomTo(frame([[x - span, y - span], [x + span, y + span]], 10));
  }
  $('country-search').addEventListener('input', trySearch);

  $('zoom-in').addEventListener('click', () => svg.transition().duration(reducedMotion ? 0 : 250).call(zoom.scaleBy, 1.8));
  $('zoom-out').addEventListener('click', () => svg.transition().duration(reducedMotion ? 0 : 250).call(zoom.scaleBy, 1 / 1.8));
  $('zoom-reset').addEventListener('click', () => zoomTo(d3.zoomIdentity));

  function syncToggles() {
    $('sound-toggle').setAttribute('aria-pressed', settings.sound);
    $('sound-toggle').title = settings.sound ? 'Sound is on' : 'Sound is off';
    $('timer-toggle').setAttribute('aria-pressed', settings.timer);
    $('timer-toggle').title = settings.timer ? `Timer is on: ${ROUND_SECONDS} seconds a round` : 'Timer is off';
  }
  $('sound-toggle').addEventListener('click', () => {
    settings.sound = !settings.sound;
    store.set('fg-sound', settings.sound);
    syncToggles();
    sound.play('pick');
  });
  $('timer-toggle').addEventListener('click', () => {
    settings.timer = !settings.timer;
    store.set('fg-timer', settings.timer);
    syncToggles();
    if (round && !round.done) startTimer(); // off: stop the clock; on: a fresh clock for this round
  });
  syncToggles();
  renderBest();

  $('play-again').addEventListener('click', () => { $('results').close(); newGame(); });
  $('results').addEventListener('cancel', e => e.preventDefault()); // Escape would leave a finished game on screen

  // ---------- boot ----------
  const getJson = url => fetch(url).then(r => { if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.json(); });
  Promise.all([getJson('data/dishes.json?v=202612182204'), getJson('vendor/countries-50m.json')])
    .then(([dishData, topology]) => {
      buildMap(topology);
      // Accept only countries the map knows; drop a dish if none are left.
      dishes = dishData
        .map(d => ({ ...d, countries: d.countries.filter(key => countries.has(key)) }))
        .filter(d => d.countries.length);
      newGame();
    })
    .catch(err => {
      console.error(err);
      $('panel').innerHTML = `<h1>The kitchen is closed</h1><p class="muted">The game data did not load. If you opened this file directly, serve the folder instead: <code>npx serve</code> or <code>python3 -m http.server</code>.</p>`;
    });
})();
