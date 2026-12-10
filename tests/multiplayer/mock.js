// BroadcastChannel-style messaging across isolated browser contexts.
class Relay {
  constructor(topic) {
    this.socket = new WebSocket(window.mockRelay + '/' + encodeURIComponent(topic));
    this.socket.onmessage = event => this.onmessage?.({ data: JSON.parse(event.data) });
    this.ready = new Promise(resolve => this.socket.addEventListener('open', resolve, { once: true }));
  }
  async postMessage(data) {
    await this.ready;
    this.socket.send(JSON.stringify(data));
  }
  async close() {
    await this.ready;
    this.socket.close();
  }
}

window.supabase = {
  createClient() {
    let session = null;
    return {
      auth: {
        async getSession() { return { data: { session }, error: null }; },
        async signInAnonymously() {
          session = { user: { id: crypto.randomUUID() } };
          return { data: { session, user: session.user }, error: null };
        }
      },
      from(table) {
        if (table === 'runs') return {
          async insert(row) {
            const { data, error } = await window.mockInsert(session?.user.id, row);
            if (!error) {
              const bus = new Relay('mock:runs');
              bus.postMessage(data);
              bus.close();
            }
            return { data: null, error };
          }
        };
        if (table !== 'daily_best') throw new Error('Unexpected table ' + table);
        const filters = {};
        const order = [];
        const query = {
          select(columns) { query.columns = columns.split(','); return query; },
          eq(key, value) { filters[key] = value; return query; },
          order(key, { ascending = true } = {}) { order.push([key, ascending]); return query; },
          async limit(max) {
            const rows = await window.mockBest(filters, order, max);
            return { data: rows.map(row => Object.fromEntries(query.columns.map(key => [key, row[key]]))), error: null };
          }
        };
        return query;
      },
      channel(name, { config }) {
        const key = config.presence.key;
        const bus = new Relay('mock:' + name);
        const changes = new Relay('mock:runs');
        const presence = {};
        const handlers = [];
        let local;
        const emit = (type, event, payload) => {
          for (const handler of handlers) {
            if (handler.type === type && handler.filter.event === event) handler.fn(payload);
          }
        };
        bus.onmessage = ({ data }) => {
          if (data.type === 'hello' && local) bus.postMessage({ type: 'track', key, local });
          if (data.type === 'track') {
            presence[data.key] = [data.local];
            emit('presence', 'sync');
          }
          if (data.type === 'leave') {
            const leftPresences = presence[data.key] || [];
            emit('presence', 'leave', { key: data.key, currentPresences: [], leftPresences });
            delete presence[data.key];
            emit('presence', 'sync');
          }
          if (data.type === 'broadcast') {
            const before = window.countSwiftGhosts();
            emit('broadcast', data.event, { payload: data.payload });
            if (data.event === 'down') window.mockDown = [before, window.countSwiftGhosts()];
          }
        };
        changes.onmessage = ({ data }) => {
          for (const { type, filter, fn } of handlers) {
            if (type === 'postgres_changes' && filter.event === 'INSERT' && filter.schema === 'public' &&
                filter.table === 'runs' && filter.filter === 'room=eq.' + data.room) fn({ new: data });
          }
        };
        return {
          on(type, filter, fn) { handlers.push({ type, filter, fn }); return this; },
          subscribe(cb) {
            Promise.all([bus.ready, changes.ready]).then(() => {
              bus.postMessage({ type: 'hello' });
              cb('SUBSCRIBED');
            });
            return this;
          },
          async track(value) {
            local = value;
            presence[key] = [value];
            bus.postMessage({ type: 'track', key, local });
            queueMicrotask(() => emit('presence', 'sync'));
            return 'ok';
          },
          presenceState() { return presence; },
          async send(message) {
            bus.postMessage(message);
            if (config.broadcast.self) emit('broadcast', message.event, { payload: message.payload });
            return 'ok';
          },
          close() {
            bus.postMessage({ type: 'leave', key });
            bus.close();
            changes.close();
          }
        };
      },
      async removeChannel(channel) { channel.close(); return 'ok'; }
    };
  }
};
