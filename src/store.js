'use strict';
/** Tus datos, en archivos JSON dentro de la carpeta de la app (uno por lista). */
const fs = require('fs');
const path = require('path');

const KINDS = ['matches', 'teams', 'pc', 'sessions', 'cfg'];

function createStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = (k) => path.join(dir, `${k}.json`);
  return {
    dir,
    loadAll() {
      const out = {};
      for (const k of KINDS) {
        try { out[k] = JSON.parse(fs.readFileSync(file(k), 'utf8')); } catch { out[k] = k === 'cfg' ? {} : []; }
      }
      return out;
    },
    save(kind, value) {
      if (!KINDS.includes(kind)) throw new Error('Lista desconocida: ' + kind);
      const tmp = file(kind) + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(value));
      fs.renameSync(tmp, file(kind));
      return true;
    },
  };
}

module.exports = { createStore, KINDS };
