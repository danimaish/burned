'use strict';
/**
 * Escucha lo que el servidor de Pokémon Showdown manda a la pestaña Jugar (el mismo protocolo
 * que guardan las replays) leyendo los frames del websocket con el depurador de Chromium.
 * Lo único que manda por su cuenta es /savereplay al acabar una partida (para guardar la replay).
 */

const SHOWDOWN_URL = 'https://play.pokemonshowdown.com/';

/** Separa un frame del websocket en mensajes (SockJS `a["…","…"]` o texto crudo). */
function splitFrame(payload) {
  if (typeof payload !== 'string' || !payload) return [];
  if (payload.startsWith('a[')) {
    try { return JSON.parse(payload.slice(1)); } catch { return []; }
  }
  if (payload === 'o' || payload === 'h' || payload.startsWith('c[')) return [];
  return [payload];
}

/** Estado del puente, independiente de Electron para poder probarlo. */
class Tracker {
  constructor({ onUser = () => {}, onLines = () => {}, onFinished = () => {}, onReplay = () => {}, log = () => {}, finishDelay = 4000 } = {}) {
    this.log = log;
    this.onUser = onUser;
    this.onReplay = onReplay;
    this.onLines = onLines;
    this.onFinished = onFinished;
    this.finishDelay = finishDelay;
    this.user = '';
    this.rooms = new Map();
  }

  frame(payload) {
    for (const msg of splitFrame(payload)) this.message(msg);
  }

  message(msg) {
    const rp = String(msg).match(/replay\.pokemonshowdown\.com\/([a-z0-9]+-[a-z0-9-]+)/i);
    if (rp) { this.log(`enlace de replay: ${rp[1]}`); this.onReplay({ id: rp[1].toLowerCase() }); }
    let lines = String(msg).split('\n');
    let roomId = '';
    if (lines[0].startsWith('>')) {
      roomId = lines[0].slice(1).trim();
      lines = lines.slice(1);
    }
    if (!roomId.startsWith('battle-')) {
      for (const line of lines) {
        if (!line.startsWith('|updateuser|')) continue;
        const parts = line.split('|');
        const name = (parts[2] || '').trim().replace(/^[^\w\s]/, '').trim();
        const named = parts[3] === '1';
        const user = named ? name : '';
        if (user !== this.user) {
          this.log(`usuario: ${user || '(sin nombre)'}`);
          this.user = user;
          this.onUser(user);
        }
      }
      return;
    }
    let room = this.rooms.get(roomId);
    const fresh = [];
    for (const line of lines) {
      if (line.startsWith('|init|battle')) {
        this.log(`sala abierta: ${roomId}`);
        room = { lines: [], finished: false, timer: null };
        this.rooms.set(roomId, room);
        continue;
      }
      if (!room) continue;
      if (line.startsWith('|deinit')) {
        if (room.finished && room.timer) { clearTimeout(room.timer); this.finish(roomId, room); }
        this.rooms.delete(roomId);
        return;
      }
      if (line.startsWith('|request|')) continue;
      room.lines.push(line);
      fresh.push(line);
      if (!room.finished && (line.startsWith('|win|') || line === '|tie' || line.startsWith('|tie|'))) {
        room.finished = true;
        this.log(`fin de partida en ${roomId}: ${line}`);
        // El Elo llega unos segundos después del |win|: se espera antes de cerrar la partida.
        room.timer = setTimeout(() => this.finish(roomId, room), this.finishDelay);
      }
    }
    if (room && fresh.length) this.onLines({ roomId, lines: fresh });
  }

  finish(roomId, room) {
    if (room.sent) return;
    room.sent = true;
    room.timer = null;
    this.log(`partida enviada a Burned: ${roomId} (${room.lines.length} líneas, usuario ${this.user || '?'})`);
    this.onFinished({ roomId, user: this.user, log: room.lines.join('\n') });
  }
}

/** Conecta el Tracker con el <webview> de la pestaña Jugar. */
async function attach(contents, tracker) {
  try {
    if (!contents.getURL()) await contents.loadURL('about:blank');
    let frames = 0;
    const listen = async () => {
      if (contents.isDestroyed()) return;
      if (!contents.debugger.isAttached()) contents.debugger.attach('1.3');
      await contents.debugger.sendCommand('Network.enable');
      tracker.log('escuchando Showdown');
    };
    contents.debugger.on('message', (_e, method, params) => {
      if (method === 'Network.webSocketCreated') tracker.log(`websocket: ${params?.url || ''}`);
      if (method === 'Network.webSocketFrameReceived') {
        if (++frames % 500 === 1) tracker.log(`frames recibidos: ${frames}`);
        tracker.frame(params?.response?.payloadData ?? '');
      }
    });
    // Si el depurador se suelta (recarga, cambio de proceso…), se vuelve a enganchar.
    contents.debugger.on('detach', (_e, reason) => {
      tracker.log(`depurador suelto (${reason}), reenganchando`);
      setTimeout(() => listen().catch((e) => tracker.log('no se pudo reenganchar: ' + e.message)), 1000);
    });
    await listen();
  } catch (e) {
    tracker.log('No se pudo escuchar Showdown: ' + (e && e.message || e));
  }
  await contents.loadURL(SHOWDOWN_URL).catch(() => {});
}

/**
 * Mete un equipo en el Teambuilder de Showdown (carpeta «Burned») usando el propio cliente.
 * Se ejecuta dentro de la página de Showdown.
 */
function teamScript(name, paste, format) {
  return `(() => {
    try {
      const S = window.Storage, a = window.app;
      if (!S || typeof S.importTeam !== 'function' || !a) return { ok: false, motivo: 'Showdown aún está cargando.' };
      const sets = S.importTeam(${JSON.stringify(paste)});
      if (!sets || !sets.length) return { ok: false, motivo: 'Showdown no ha entendido el equipo.' };
      const packed = S.packTeam(sets);
      const name = ${JSON.stringify(name)};
      const list = S.teams || [];
      let t = list.find(x => x.folder === 'Burned' && x.name === name);
      if (t) { t.team = packed; t.format = ${JSON.stringify(format)}; }
      else { t = { name, format: ${JSON.stringify(format)}, team: packed, folder: 'Burned', iconCache: '' }; list.unshift(t); }
      if (typeof S.saveTeams === 'function') S.saveTeams(); else if (typeof S.saveAllTeams === 'function') S.saveAllTeams();
      if (a.rooms && a.rooms.teambuilder && a.rooms.teambuilder.update) a.rooms.teambuilder.update();
      return { ok: true };
    } catch (e) { return { ok: false, motivo: String(e && e.message || e) }; }
  })()`;
}

/** Pide al servidor que suba la replay de una sala de combate (como el botón «Upload and share replay»). */
function saveReplayScript(roomId) {
  return `(() => {
    try {
      const a = window.app;
      if (!a || typeof a.send !== 'function') return false;
      a.send('/savereplay', ${JSON.stringify(String(roomId))});
      return true;
    } catch (e) { return false; }
  })()`;
}

module.exports = { SHOWDOWN_URL, splitFrame, Tracker, attach, teamScript, saveReplayScript };
