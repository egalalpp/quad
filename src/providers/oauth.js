// Авторизация настольного клиента в системном браузере. В рендерер ключи и токены не передаются.
const { dialog, shell } = require('electron');
const http = require('node:http');
const { randomBytes, createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const tokens = require('../token-store');

const settings = {
  spotify: {
    authorize: 'https://accounts.spotify.com/authorize',
    token: 'https://accounts.spotify.com/api/token',
    port: 43859, path: '/callback',
    scope: 'playlist-read-private user-library-read',
  },
  youtube: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    port: 0, path: '/',
    scope: 'https://www.googleapis.com/auth/youtube.readonly',
  },
};
const refreshing = new Map();
const generations = new Map();
const signingIn = new Set();

async function credentials(id, parent, clientId) {
  if (id === 'spotify') {
    const client = String(clientId || process.env.QUAD_SPOTIFY_CLIENT_ID || '').trim();
    if (!/^[\da-f]{32}$/i.test(client)) throw new Error('Введи Client ID приложения Spotify');
    return { client_id: client };
  }
  if (id !== 'youtube') throw new Error('Неизвестный сервис');
  const { canceled, filePaths } = await dialog.showOpenDialog(parent, {
    title: 'Выбери JSON клиента Google OAuth для компьютера',
    properties: ['openFile'], filters: [{ name: 'Google OAuth', extensions: ['json'] }],
  });
  if (canceled) return null;
  const file = filePaths[0];
  if ((await fs.stat(file)).size > 65536) throw new Error('Ожидается файл OAuth, скачанный в Google Cloud');
  const { installed } = JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  if (!installed?.client_id?.endsWith('.apps.googleusercontent.com') || !installed.client_secret) {
    throw new Error('Нужен OAuth-клиент Google типа «Приложение для ПК»');
  }
  return { client_id: installed.client_id, client_secret: installed.client_secret };
}

function requestCode(id, clientId) {
  const config = settings[id];
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(64).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return new Promise((resolve, reject) => {
    let redirect;
    const finish = (error, code) => {
      clearTimeout(timer);
      server.close();
      if (error) reject(error);
      else resolve({ code, code_verifier: verifier, redirect_uri: redirect });
    };
    const server = http.createServer((request, response) => {
      let url;
      try { url = new URL(request.url, redirect); } catch { response.writeHead(400).end(); return; }
      if (request.method !== 'GET' || url.pathname !== config.path ||
        request.headers.host !== new URL(redirect).host || url.searchParams.get('state') !== state) {
        response.writeHead(404).end();
        return;
      }
      const code = url.searchParams.get('code');
      response.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close',
        'Content-Security-Policy': "default-src 'none'", 'Referrer-Policy': 'no-referrer',
      });
      response.end(code ? 'Вернись в Quad. Эту вкладку можно закрыть.' : 'Вход отменён. Вернись в Quad.');
      finish(code ? null : new Error('Вход отменён'), code);
    });
    const timer = setTimeout(() => finish(new Error('Время входа истекло. Попробуй снова')), 180000);
    server.once('error', () => finish(new Error('Локальный порт авторизации занят')));
    server.listen(config.port, '127.0.0.1', () => {
      redirect = 'http://127.0.0.1:' + server.address().port + config.path;
      const url = new URL(config.authorize);
      url.search = new URLSearchParams({
        client_id: clientId, response_type: 'code', redirect_uri: redirect, state,
        code_challenge_method: 'S256', code_challenge: challenge, scope: config.scope,
        ...(id === 'youtube' ? { access_type: 'offline', prompt: 'consent' } : {}),
      }).toString();
      shell.openExternal(url.href).catch(finish);
    });
  });
}

async function exchange(id, client, params, generation) {
  const result = await fetch(settings[id].token, {
    method: 'POST', body: new URLSearchParams({ ...client, ...params }),
    signal: AbortSignal.timeout(20000), redirect: 'error',
  });
  if (!result.ok) throw new Error('Не удалось подтвердить вход. Проверь настройки OAuth и войди снова');
  const data = await result.json();
  if (!data.access_token || generations.get(id) !== generation) throw new Error('Вход отменён');
  const saved = {
    client, access: data.access_token, refresh: data.refresh_token || params.refresh_token,
    expires: Date.now() + (data.expires_in || 3600) * 1000,
  };
  await tokens.write(id, JSON.stringify(saved));
  return saved.access;
}
async function login(id, parent, clientId) {
  if (signingIn.has(id)) throw new Error('Вход уже открыт в браузере');
  signingIn.add(id);
  try {
    const client = await credentials(id, parent, clientId);
    if (!client) return false;
    const generation = (generations.get(id) || 0) + 1;
    generations.set(id, generation);
    const params = await requestCode(id, client.client_id);
    await exchange(id, client, { grant_type: 'authorization_code', ...params }, generation);
    return true;
  } finally { signingIn.delete(id); }
}
async function logout(id) {
  generations.set(id, (generations.get(id) || 0) + 1);
  const old = await tokens.read(id);
  await tokens.remove(id);
  if (id === 'youtube' && old) {
    const data = JSON.parse(old);
    await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST', body: new URLSearchParams({ token: data.refresh || data.access }),
      signal: AbortSignal.timeout(5000), redirect: 'error',
    }).catch(() => {});
  }
}

async function access(id, force) {
  const token = JSON.parse(await tokens.read(id));
  if (!token) throw new Error('Сначала войди в аккаунт');
  if (!force && token.expires > Date.now() + 60000) return token.access;
  if (!token.refresh) throw new Error('Войди в аккаунт заново');
  if (!refreshing.has(id)) {
    const params = { refresh_token: token.refresh, grant_type: 'refresh_token' };
    refreshing.set(id, exchange(id, token.client, params, generations.get(id)).finally(() => refreshing.delete(id)));
  }
  return refreshing.get(id);
}

async function get(id, route, params = {}) {
  const base = id === 'spotify' ? 'https://api.spotify.com/v1/' : 'https://www.googleapis.com/youtube/v3/';
  const url = base + route + '?' + new URLSearchParams(params);
  const request = async (refresh) => fetch(url, {
    headers: { Authorization: 'Bearer ' + await access(id, refresh) },
    redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  let response = await request(false);
  if (response.status === 401) response = await request(true);
  if (response.status === 429) throw new Error('Лимит запросов. Попробуй позже');
  if (response.status === 403) throw new Error('Сервис отклонил запрос. Проверь доступ приложения и квоту');
  if (!response.ok) throw new Error('Ошибка сервиса · ' + response.status);
  return response.json();
}

module.exports = { login, logout, get, connected: async (id) => Boolean(await tokens.read(id)) };
