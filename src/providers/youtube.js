// YouTube Music через доступные в YouTube Data API музыкальные видео и плейлисты.
// Поток не извлекается. Видео открывается официальным IFrame Player.
const oauth = require('./oauth');
const id = 'youtube';
const name = 'YouTube Music';
const mediaHosts = ['https://i.ytimg.com/*'];
const valid = (value) => typeof value === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(value);
const api = (path, params) => oauth.get(id, path, params);
const isConnected = () => oauth.connected(id);
let cache;
let last = null;

async function status() {
  return { connected: await isConnected(), account: 'YouTube' };
}
async function login(parent) {
  cache = last = null;
  return oauth.login(id, parent);
}
async function logout() {
  cache = last = null;
  return oauth.logout(id);
}
function duration(text) {
  const match = /^P(?:(\d+)D)?T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(text);
  if (!match) return 0;
  return [86400, 3600, 60, 1].reduce((sum, scale, i) => sum + scale * Number(match[i + 1] || 0), 0) * 1000;
}
function toTrack(item) {
  if (!valid(item.id) || !item.snippet || item.status?.embeddable === false) return null;
  const { title, channelTitle, channelId, thumbnails } = item.snippet;
  const artists = channelTitle || name;
  const cover = thumbnails?.medium?.url || thumbnails?.default?.url || null;
  return {
    id: item.id, provider: id, providerName: name, title: title || name, artists,
    artistList: [{ id: channelId || item.id, name: artists }], durationMs: duration(item.contentDetails?.duration),
    album: null, albumId: null, genre: null, year: null, lyrics: null, canLike: false, canDownload: false,
    cover, coverMedium: cover, coverLarge: thumbnails?.high?.url || cover, page: 'https://music.youtube.com/watch?v=' + item.id,
  };
}

function parseLink(text) {
  const url = new URL(text);
  if (url.protocol !== 'https:' || !['youtube.com', 'www.youtube.com', 'music.youtube.com', 'youtu.be', 'm.youtube.com'].includes(url.hostname)) {
    throw new Error('Вставь ссылку YouTube Music или YouTube');
  }
  const key = url.hostname === 'youtu.be' ? url.pathname.slice(1).split('/')[0] : url.searchParams.get('v');
  if (!valid(key)) throw new Error('Нужна ссылка на конкретный трек');
  return key;
}

async function link(text) {
  const key = parseLink(text);
  if (await isConnected()) {
    const tracks = await videos([key]).catch(() => []);
    if (tracks[0]) return tracks[0];
  }
  // Для вставленной пользователем ссылки достаточно публичного oEmbed.
  const url = 'https://www.youtube.com/watch?v=' + key;
  const response = await fetch('https://www.youtube.com/oembed?' + new URLSearchParams({ url, format: 'json' }),
    { signal: AbortSignal.timeout(9000), redirect: 'error' });
  if (!response.ok) throw new Error('Видео недоступно для встраивания');
  const data = await response.json();
  return toTrack({ id: key, snippet: {
    title: data.title, channelTitle: data.author_name, thumbnails: { medium: { url: data.thumbnail_url } },
  } });
}

async function videos(ids) {
  if (!ids.length) return [];
  const page = await api('videos', { part: 'snippet,contentDetails,status', id: ids.join(',') });
  const items = new Map(page.items.map((item) => [item.id, toTrack(item)]));
  return ids.map((key) => items.get(key)).filter(Boolean);
}
async function readLikes(offset) {
  const tracks = [];
  let pageToken = offset || undefined;
  let pages = 0;
  do {
    const page = await api('videos', { part: 'snippet,contentDetails,status', myRating: 'like', maxResults: 50,
      ...(pageToken ? { pageToken } : {}) });
    tracks.push(...page.items.filter((item) => item.snippet?.categoryId === '10').map(toTrack).filter(Boolean));
    pageToken = page.nextPageToken;
    pages++;
    if (pages >= 4) break;
  } while (pageToken);
  return { tracks, nextOffset: pageToken ?? null };
}
function likePage(offset = 0) {
  if (!cache || Date.now() - cache.at > 15 * 60000) {
    cache = { at: Date.now(), pages: new Map(), tracks: new Map() };
  }
  const db = cache;
  if (!db.pages.has(offset)) {
    db.pages.set(offset, readLikes(offset).then((page) => {
      for (const track of page.tracks) db.tracks.set(track.id, track);
      return page;
    }).catch((error) => { db.pages.delete(offset); throw error; }));
  }
  return db.pages.get(offset);
}
async function likes() {
  await likePage();
  return [...(cache?.tracks.values() ?? [])];
}
const likedIds = async () => (await likes()).map((t) => t.id);
const setLiked = async () => { throw new Error('Лайками YouTube можно управлять в YouTube Music'); };
async function library() {
  const tracks = await likes().catch(() => []);
  const more = (await likePage().catch(() => null))?.nextOffset;
  const list = [{ provider: id, id: 'liked', title: 'Музыка из лайков YouTube', count: tracks.length,
    subtitle: more ? 'Музыкальные видео из твоих лайков' : undefined }];
  let pageToken;
  do {
    const page = await api('playlists', { part: 'snippet,contentDetails', mine: true, maxResults: 50,
      ...(pageToken ? { pageToken } : {}) }).catch(() => null);
    if (!page) break;
    list.push(...page.items.map((item) => ({
      provider: id, group: 'playlists', id: 'playlist:' + item.id, title: item.snippet.title,
      count: item.contentDetails.itemCount, providerName: name,
    })));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return list;
}
async function collection(collectionId, offset) {
  if (collectionId === 'liked') return likePage(offset);
  if (collectionId.startsWith('artist:')) {
    const channel = collectionId.slice(7);
    return { tracks: (await likes()).filter((t) => t.artistList[0].id === channel), nextOffset: null };
  }
  if (!/^playlist:[\w-]{1,128}$/.test(collectionId)) throw new Error('Неверный плейлист YouTube');
  const page = await api('playlistItems', { part: 'contentDetails', maxResults: 50,
    playlistId: collectionId.slice(9), ...(offset ? { pageToken: offset } : {}) });
  const tracks = await videos(page.items.map((item) => item.contentDetails.videoId).filter(valid));
  return { tracks, nextOffset: page.nextPageToken ?? null };
}

async function search(text, full) {
  const query = text.trim().toLowerCase();
  let tracks;
  if (full !== true) {
    tracks = (await likes()).filter((t) => (t.title + ' ' + t.artists).toLowerCase().includes(query));
  } else if (last?.query === query && Date.now() - last.at < 15 * 60000) {
    tracks = last.tracks;
  } else {
    const result = await api('search', { q: text, type: 'video', part: 'snippet', videoCategoryId: '10',
      videoEmbeddable: 'true', maxResults: 20 });
    tracks = await videos(result.items.map((item) => item.id.videoId).filter(valid));
    last = { query, tracks, at: Date.now() };
  }
  return { best: null, tracks: tracks.slice(0, 30), artists: [], albums: [] };
}

async function randomTracks(count, skip = new Set()) {
  const items = (await likes()).filter((t) => !skip.has('youtube:' + t.id));
  for (let i = 0; i < Math.min(items.length, count); i++) {
    const j = i + Math.floor(Math.random() * (items.length - i));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items.slice(0, count);
}
async function similarTracks(key) {
  const list = await likes();
  const artist = list.find((t) => t.id === key)?.artists;
  return list.filter((t) => t.artists === artist && t.id !== key);
}
async function artist(channel) {
  const { tracks } = await collection('artist:' + channel);
  return { title: tracks[0]?.artists || name, kind: 'artist', provider: id, collectionId: 'artist:' + channel,
    subtitle: 'Из твоих лайков YouTube', id: channel };
}
async function artistCovers(ids) {
  const channels = ids.filter((key) => /^UC[\w-]{22}$/.test(key));
  if (!channels.length) return {};
  const page = await api('channels', { part: 'snippet', id: channels.join(',') });
  return Object.fromEntries((page.items ?? []).map((item) => [item.id, item.snippet?.thumbnails?.default?.url]));
}
async function artistNeighbours(channel) {
  const { tracks } = await collection('artist:' + channel);
  return { popular: tracks, similarArtistIds: [] };
}
async function streamUrl(videoId) {
  if (!valid(videoId)) throw new Error('Неверный идентификатор YouTube');
  return { videoId, quality: 'YouTube', preview: false };
}
module.exports = { id, name, mediaHosts, valid, link, status, isConnected, login, logout, search,
  artist, artistCovers, artistNeighbours, similarTracks, likedIds, setLiked, library, collection, randomTracks, streamUrl };
