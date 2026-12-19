/* FoodGuessr: see a dish, pick its country of origin on the map. */
(() => {
  'use strict';

  const ROUNDS = 5;
  const MAX_POINTS = 5000;
  const HINT_COST = 1000;
  let W = 960, H = 500; // map size in px, kept equal to the svg's box by layout()
  const EARTH_KM = 6371;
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

  let dishes = [];
  const countries = new Map();   // key -> { key, name, feature, centroid, neighbors:Set }
  const byName = new Map();      // lower-case name -> key
  let game = null;               // { queue, index, total, rounds: [] }
  let round = null;              // { dish, pick, hints:Set, done, arc }
  let world = null;              // every country, for fitting the projection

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
    layer.select('.arc').attr('d', round?.arc ? path(round.arc) : null);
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
    layer.select('.arc').attr('d', null);
  }

  function zoomTo(transform) {
    (reducedMotion ? svg : svg.transition().duration(900)).call(zoom.transform, transform);
  }

  function frame([[x0, y0], [x1, y1]], maxK) {
    const k = Math.max(1, Math.min(maxK, 0.75 / Math.max((x1 - x0) / W, (y1 - y0) / H)));
    return d3.zoomIdentity.translate(W / 2, H / 2).scale(k).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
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
    startRound();
  }

  function startRound() {
    round = { dish: game.queue[game.index], pick: null, hints: new Set(), done: false };
    clearMarks();
    svg.classed('locked', false);
    zoomTo(d3.zoomIdentity);

    const photo = $('photo');
    photo.removeAttribute('src');
    photo.src = round.dish.image;
    const next = game.queue[game.index + 1];
    if (next) new Image().src = next.image; // warm the cache

    $('country-search').value = '';
    $('country-search').disabled = false;
    $('guess-btn').disabled = true;
    $('guessbar').hidden = false;
    renderPips();
    renderQuestion();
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

  function renderQuestion() {
    const { dish, hints } = round;
    const hint = (id, label, body) => hints.has(id)
      ? `<div class="hint-box"><p class="eyebrow">${label}</p>${body}</div>`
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
    const bordering = dish.countries.some(key => guess.neighbors.has(key));
    let share = 0.8 * Math.exp(-km / 2500);
    if (bordering) share = Math.max(share, 0.6);
    return { correct: false, points: Math.round(worth() * share / 10) * 10, km, target, bordering };
  }

  function submitGuess() {
    if (round.done || !round.pick) return;
    const { dish } = round;
    const guess = countries.get(round.pick);
    const result = score(round.pick, dish);
    round.done = true;

    game.total += result.points;
    game.rounds[game.index] = { dish, guess: guess.name, ...result };
    $('score').textContent = fmt(game.total);
    renderPips();

    // Paint the map.
    svg.classed('locked', true);
    marks(round.pick).classed('picked', false).classed('wrong', !result.correct);
    for (const key of dish.countries) marks(key).classed('answer', true).filter('.country').raise();
    layer.selectAll('.dot').raise();
    layer.select('.arc').raise();
    if (result.correct) {
      const [x, y] = projection(result.target.centroid);
      const b = path.bounds(result.target.feature);
      const span = Math.max(b[1][0] - b[0][0], b[1][1] - b[0][1], 40);
      zoomTo(frame([[x - span, y - span], [x + span, y + span]], 6));
    } else {
      const line = { type: 'LineString', coordinates: [guess.centroid, result.target.centroid] };
      round.arc = line;
      layer.select('.arc').attr('d', path(line));
      const b = path.bounds(line);
      zoomTo(frame([[b[0][0] - 20, b[0][1] - 20], [b[1][0] + 20, b[1][1] + 20]], 8));
    }

    $('guessbar').hidden = true;
    $('worth').textContent = '';
    const last = game.index === ROUNDS - 1;
    const verdict = result.correct
      ? `<span class="badge good">Correct</span>`
      : `<span class="badge">${result.bordering ? 'Next door' : 'Not quite'}</span>`;
    const detail = result.correct
      ? ''
      : `<p class="muted">You picked ${esc(guess.name)}, about ${fmt(Math.round(result.km / 10) * 10)} km from ${esc(result.target.name)}${result.bordering ? ', which shares a border' : ''}.</p>`;

    $('panel').innerHTML = `
      <div class="verdict-row">${verdict}<span class="points">+${fmt(result.points)}</span></div>
      <h2>${esc(dish.name)}</h2>
      <p class="origin">${esc(dish.origin)}</p>
      ${detail}
      <p>${esc(dish.desc)}</p>
      <p class="fact">${esc(dish.fact)}</p>
      <ul class="chips">${dish.ingredients.map(i => `<li>${esc(i)}</li>`).join('')}</ul>
      <button type="button" class="primary" id="next-btn">${last ? 'See final score' : 'Next dish'}</button>
      <p class="credit">
        <a href="${esc(dish.article)}" target="_blank" rel="noopener">Read about ${esc(dish.name)} on Wikipedia</a><br>
        Photo: ${esc(dish.credit.author)}, ${esc(dish.credit.license)},
        <a href="${esc(dish.credit.source)}" target="_blank" rel="noopener">Wikimedia Commons</a>
      </p>`;
    $('next-btn').focus({ preventScroll: true });
  }

  function nextRound() {
    if (game.index === ROUNDS - 1) return showResults();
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
    const best = Math.max(store.get('fg-best', 0), game.total);
    store.set('fg-best', best);

    $('results-title').innerHTML = `${fmt(game.total)} <small>/ ${fmt(max)}</small>`;
    $('results-verdict').textContent = verdict;
    $('recap').innerHTML = game.rounds.map(r => `
      <li>
        <img src="${esc(r.dish.image)}" alt="">
        <div><div class="name">${esc(r.dish.name)}</div><div class="where">${esc(r.dish.origin)}${r.correct ? '' : ` · you said ${esc(r.guess)}`}</div></div>
        <div class="pts">${fmt(r.points)}</div>
      </li>`).join('');
    $('results-best').textContent = game.total >= best ? 'That is your best score on this device.' : `Your best on this device: ${fmt(best)}`;
    $('results').showModal();
  }

  // ---------- wiring ----------
  $('panel').addEventListener('click', e => {
    const hintBtn = e.target.closest('[data-hint]');
    if (hintBtn && !round.done) { round.hints.add(hintBtn.dataset.hint); renderQuestion(); }
    if (e.target.id === 'next-btn') nextRound();
  });

  $('guessbar').addEventListener('submit', e => {
    e.preventDefault();
    trySearch();
    submitGuess();
  });

  function trySearch() {
    const key = byName.get($('country-search').value.trim().toLowerCase());
    if (!key || key === round.pick || round.done) return Boolean(key);
    pick(key);
    const c = countries.get(key);
    const b = path.bounds(c.feature);
    const [x, y] = projection(c.centroid);
    const span = Math.max(b[1][0] - b[0][0], b[1][1] - b[0][1], 30);
    zoomTo(frame([[x - span, y - span], [x + span, y + span]], 10));
    return true;
  }
  $('country-search').addEventListener('input', () => {
    if (!trySearch() && !byName.has($('country-search').value.trim().toLowerCase())) {
      // Typed text no longer names the picked country: keep the pick but don't mislead.
      $('guess-btn').disabled = !round.pick;
    }
  });

  $('zoom-in').addEventListener('click', () => svg.transition().duration(reducedMotion ? 0 : 250).call(zoom.scaleBy, 1.8));
  $('zoom-out').addEventListener('click', () => svg.transition().duration(reducedMotion ? 0 : 250).call(zoom.scaleBy, 1 / 1.8));
  $('zoom-reset').addEventListener('click', () => zoomTo(d3.zoomIdentity));

  $('play-again').addEventListener('click', () => { $('results').close(); newGame(); });
  $('results').addEventListener('cancel', e => e.preventDefault()); // Escape would leave a finished game on screen

  // ---------- boot ----------
  const getJson = url => fetch(url).then(r => { if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.json(); });
  Promise.all([getJson('data/dishes.json'), getJson('vendor/countries-50m.json')])
    .then(([dishData, topology]) => {
      buildMap(topology);
      dishes = dishData.filter(d => d.countries.every(key => countries.has(key)));
      newGame();
    })
    .catch(err => {
      console.error(err);
      $('panel').innerHTML = `<h1>The kitchen is closed</h1><p class="muted">The game data did not load. If you opened this file directly, serve the folder instead: <code>npx serve</code> or <code>python3 -m http.server</code>.</p>`;
    });
})();
