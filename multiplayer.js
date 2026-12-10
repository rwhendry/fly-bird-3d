(() => {
  const fields = ['x', 'y', 'z', 'roll', 'pitch', 'yaw', 'wl', 'wr'];
  const roomFromHash = () => location.hash.match(/^#room-([a-z0-9]{4,8})$/)?.[1] || 'public';
  const pick = words => words[Math.floor(Math.random() * words.length)];
  const newName = () => pick(['Brave', 'Little', 'Dusky', 'Windward', 'Golden', 'Wandering']) +
    ' ' + pick(['Swift', 'Beacon', 'Gull', 'Petrel', 'Skylark']) + ' ' + (10 + Math.floor(Math.random() * 90));
  const integer = (value, max = 2147483647) => Math.min(max, Math.max(0, Math.round(value)));

  window.createSwiftMultiplayer = function (game) {
    const config = window.SWIFT_SUPABASE;
    if (!config?.url?.trim() || !config?.anonKey?.trim()) return null;
    const { $, store, scene, dateKey, homeAt } = game;
    const pilots = new Map();
    let name = store.get('swift-pilot');
    if (!name || name.length < 2 || name.length > 24) name = newName();
    store.set('swift-pilot', name);

    let client, id, connection, retry, room = roomFromHash(), lastSend = -Infinity;
    let takeoffAt = 0, resultVersion = 0, lastRun;
    const ignoreFailure = () => {};
    const status = $('onlineStatus');
    const hud = $('hudFlying');
    const board = $('dailyBest');

    function discardGhost(pilot) {
      if (!pilot.ghost) return;
      const { rig, label, materials } = pilot.ghost;
      scene.remove(rig);
      label.material.map.dispose();
      label.material.dispose();
      materials.forEach(material => material.dispose());
      pilot.ghost = null;
    }

    function removePilot(key) {
      const pilot = pilots.get(key);
      if (pilot) discardGhost(pilot);
      pilots.delete(key);
    }

    function clearPilots() {
      for (const key of pilots.keys()) removePilot(key);
    }

    function updateCount() {
      const current = connection;
      if (!current?.ready) return;
      const count = Object.values(current.channel.presenceState())
        .filter(entries => entries.some(entry => entry.state === 'flying')).length;
      const text = count + (count === 1 ? ' swift flying' : ' swifts flying');
      status.textContent = 'Room ' + room + ' · ' + text;
      hud.textContent = text;
      hud.hidden = false;
    }

    function presence() {
      const current = connection;
      if (!current?.ready) return;
      current.channel.track({ name, ...game.status(), joined_at: current.joined }).catch(ignoreFailure);
    }

    function receive(packet) {
      if (!packet || typeof packet.id !== 'string' || packet.id.length > 64 || packet.id === id ||
          typeof packet.name !== 'string' || !Number.isFinite(packet.t) ||
          !fields.every(key => Number.isFinite(packet[key]))) return;
      let pilot = pilots.get(packet.id);
      if (!pilot) {
        pilot = { samples: [] };
        pilots.set(packet.id, pilot);
      }
      const previous = pilot.samples.at(-1);
      if (previous && packet.t < previous.t && previous.t - packet.t < 3000) return;
      const now = performance.now();
      if (previous && (Math.abs(previous.z - packet.z) > 20 || now - previous.at > 1000)) pilot.samples.length = 0;
      pilot.samples.push({ ...packet, name: packet.name.slice(0, 24), at: now });
      if (pilot.samples.length > 8) pilot.samples.shift();
    }

    function makeGhost(key, pilot, name) {
      const bird = game.bird().clone();
      const rig = new THREE.Group();
      const materials = [];
      const scarf = new THREE.Color().setHSL((game.hashStr(key) >>> 0) % 360 / 360, 0.8, 0.55);
      bird.traverse(object => {
        if (!object.isMesh) return;
        let part = object;
        while (part && !part.name.startsWith('scarf')) part = part.parent;
        const clone = original => {
          const material = original.clone();
          Object.assign(material, { transparent: true, opacity: 0.45, depthWrite: false });
          if (part && material.color) material.color.copy(scarf);
          materials.push(material);
          return material;
        };
        object.material = Array.isArray(object.material) ? object.material.map(clone) : clone(object.material);
      });
      const canvas = document.createElement('canvas');
      canvas.width = 512;
      canvas.height = 80;
      const ctx = canvas.getContext('2d');
      ctx.font = '600 38px system-ui';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.strokeStyle = '#11182d';
      ctx.lineWidth = 5;
      ctx.fillStyle = '#fff8ef';
      ctx.strokeText(name, 256, 40, 492);
      ctx.fillText(name, 256, 40, 492);
      const label = new THREE.Sprite(new THREE.SpriteMaterial({
        map: new THREE.CanvasTexture(canvas), depthWrite: false, opacity: 0.85
      }));
      label.position.y = 1.65;
      label.scale.set(6.4, 1, 1);
      // Keep the name upright while the bird banks.
      rig.add(bird, label);
      scene.add(rig);
      pilot.ghost = { name, rig, bird, label, materials, left: bird.getObjectByName('wing_L'), right: bird.getObjectByName('wing_R') };
    }

    function frame(now) {
      if (!connection?.ready) return;
      const local = game.position();
      if (game.status().state === 'flying' && now - lastSend >= 100) {
        lastSend = now;
        broadcast('pos', { ...local, t: Date.now() });
      }
      if (!pilots.size || !game.bird()) return;
      for (const [key, pilot] of pilots) {
        if (now - pilot.samples.at(-1).at > 3000) removePilot(key);
      }
      const distance = pilot => {
        const p = pilot.samples.at(-1);
        return (p.x - local.x) ** 2 + (p.y - local.y) ** 2 + (p.z - local.z) ** 2;
      };
      const nearest = new Set([...pilots.values()].sort((a, b) => distance(a) - distance(b)).slice(0, 12));
      for (const [key, pilot] of pilots) {
        if (!nearest.has(pilot)) {
          discardGhost(pilot);
          continue;
        }
        const samples = pilot.samples;
        const target = now - 120;
        while (samples.length > 2 && samples[1].at <= target) samples.shift();
        const [a, b = a] = samples;
        const fraction = b.at > a.at ? Math.max(0, Math.min(1, (target - a.at) / (b.at - a.at))) : 0;
        const value = field => a[field] + (b[field] - a[field]) * fraction;
        if (pilot.ghost?.name !== b.name) {
          discardGhost(pilot);
          makeGhost(key, pilot, b.name);
        }
        const { rig, bird, left, right } = pilot.ghost;
        rig.position.set(value('x'), value('y'), value('z'));
        bird.rotation.set(value('pitch'), value('yaw'), value('roll'));
        left.rotation.z = -0.34 + 1.25 * Math.max(0, Math.min(1, value('wl')));
        right.rotation.z = 0.34 - 1.25 * Math.max(0, Math.min(1, value('wr')));
      }
    }

    function broadcast(event, payload) {
      if (!connection?.ready) return;
      connection.channel.send({ type: 'broadcast', event, payload: { id, name, ...payload } }).catch(ignoreFailure);
    }

    async function leaderboard(run) {
      if (!client || !id || !run) return;
      const { data, error } = await client.from('daily_best').select('user_id,name,score')
        .eq('room', run.room).eq('course_date', dateKey)
        .order('score', { ascending: false }).order('created_at').order('id').limit(5);
      if (error || run.version !== resultVersion || run.room !== room) return;
      $('dailyTitle').textContent = 'Today in ' + room;
      $('dailyRows').replaceChildren(...data.map(row => {
        const item = document.createElement('li');
        const score = document.createElement('span');
        item.textContent = row.name;
        score.textContent = row.score;
        item.append(score);
        item.classList.toggle('own', row.user_id === id);
        return item;
      }));
      board.hidden = false;
    }

    function takeoff() {
      takeoffAt = performance.now();
      lastSend = -Infinity;
      resultVersion++;
      lastRun = null;
      board.hidden = true;
      presence();
    }

    async function save(run) {
      if (!id) return;
      await client.from('runs').insert(run.row);
      await leaderboard(run);
    }

    function crash({ score, beats, distance, chapter }) {
      presence();
      broadcast('down', { score });
      const row = {
        name, room, course_date: dateKey,
        score: integer(score, 500), beats: integer(beats, 20000),
        distance: integer(distance), duration_ms: integer(performance.now() - takeoffAt),
        chapter_reached: score >= homeAt ? 4 : chapter
      };
      lastRun = { row, room, version: ++resultVersion };
      save(lastRun).catch(ignoreFailure);
    }

    function joinRoom() {
      const old = connection;
      connection = null;
      if (old) client.removeChannel(old.channel).catch(ignoreFailure);
      clearPilots();
      hud.hidden = true;
      status.textContent = 'Room ' + room + ' · Connecting…';
      if (!id) return;
      const channel = client.channel('flight:' + room + ':' + dateKey, {
        config: { presence: { key: id }, broadcast: { self: false } }
      });
      const current = { channel, ready: false, joined: new Date().toISOString() };
      connection = current;
      channel
        .on('presence', { event: 'sync' }, () => { if (connection === current) updateCount(); })
        .on('presence', { event: 'leave' }, ({ key, currentPresences }) => {
          if (connection === current && currentPresences.length === 0) removePilot(key);
        })
        .on('broadcast', { event: 'pos' }, ({ payload }) => {
          if (connection === current && current.ready) receive(payload);
        })
        .on('broadcast', { event: 'down' }, ({ payload }) => {
          if (connection === current) removePilot(payload?.id);
        })
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'runs', filter: 'room=eq.' + room }, ({ new: run }) => {
          if (connection !== current || run.user_id === id || run.course_date !== dateKey) return;
          const feed = $('flightFeed');
          feed.textContent = run.name + (run.score >= homeAt ? ' made it home' :
            ' flew ' + run.score + (run.score === 1 ? ' window' : ' windows'));
          game.restart(feed, 'go');
        })
        .subscribe(event => {
          if (connection !== current) return;
          current.ready = event === 'SUBSCRIBED';
          if (current.ready) {
            presence();
            updateCount();
          } else {
            clearPilots();
            hud.hidden = true;
            status.textContent = 'Room ' + room + ' · Reconnecting…';
            if (event === 'CLOSED') {
              setTimeout(() => { if (connection === current) joinRoom(); }, 2000);
            }
          }
        });
    }

    async function authenticate() {
      retry = null;
      try {
        const session = await client.auth.getSession();
        const login = session.data?.session ? session : await client.auth.signInAnonymously();
        id = login.data?.session?.user?.id;
        if (!id) throw login.error || new Error('Anonymous session unavailable');
        joinRoom();
        if (lastRun) save(lastRun).catch(ignoreFailure);
      } catch {
        status.textContent = 'Room ' + room + ' · Online play unavailable';
        retry = setTimeout(authenticate, 15000);
      }
    }

    function enable() {
      try {
        client = window.supabase.createClient(config.url, config.anonKey);
      } catch {
        return;
      }
      $('pilotName').textContent = name;
      $('onlineTools').hidden = false;
      $('rerollName').addEventListener('click', () => {
        let next;
        do { next = newName(); } while (next === name);
        name = next;
        store.set('swift-pilot', name);
        $('pilotName').textContent = name;
        presence();
      });
      function syncRoom() {
        const next = roomFromHash();
        if (next === room) return;
        room = next;
        board.hidden = true;
        $('inviteLink').hidden = true;
        joinRoom();
      }
      addEventListener('hashchange', syncRoom);
      $('friendRoom').addEventListener('click', async () => {
        const code = Array.from(crypto.getRandomValues(new Uint8Array(8)), byte => (byte % 36).toString(36)).join('');
        location.hash = 'room-' + code;
        syncRoom();
        const link = location.href;
        try {
          await navigator.clipboard.writeText(link);
          if (location.href === link) {
            $('flightFeed').textContent = 'Invite link copied';
            game.restart($('flightFeed'), 'go');
          }
        } catch {
          if (location.href !== link) return;
          $('inviteLink').textContent = link;
          $('inviteLink').hidden = false;
        }
      });
      status.textContent = 'Room ' + room + ' · Connecting…';
      addEventListener('online', () => {
        if (!id && retry) {
          clearTimeout(retry);
          retry = null;
          authenticate();
        }
      });
      authenticate();
    }

    if (window.supabase?.createClient) enable();
    else {
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.js';
      script.onload = enable;
      document.head.append(script);
    }
    return { frame, presence, takeoff, crash };
  };
})();
