// CREAM nd COOKIE — Online Application Logic (Supabase + E2EE + WebRTC)
window._cncTabId = Math.random().toString(36).slice(2);

const MAX_FILE_BYTES = 20 * 1024 * 1024; // 20 MB

const DEFAULT_AVATAR =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="50" fill="#C88A4B"/><text x="50" y="64" font-size="48" text-anchor="middle">🍪</text></svg>`
  );

// IndexedDB fallback for local encrypted file cache
const FileDB = {
  db: null,
  async open() {
    if (this.db) return this.db;
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('cnc_files_db', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('files', { keyPath: 'id' });
      req.onsuccess = () => {
        this.db = req.result;
        resolve(this.db);
      };
      req.onerror = () => reject(req.error);
    });
  },
  async put(record) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('files', 'readwrite');
      tx.objectStore('files').put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },
  async get(id) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('files', 'readonly');
      const req = tx.objectStore('files').get(id);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  },
};

const State = {
  user: null, // { id (uuid), userId, name, avatar }
  viewMode: 'dm',
  activeServerId: null,
  activeRoomId: 'dm_cookie_crew',
  servers: [],
  dms: [
    { id: 'dm_cookie_crew', name: 'Cookie Crew (Global)', icon: '🍪' },
    { id: 'dm_cream_lounge', name: 'Cream Lounge', icon: '🥛' },
  ],
  msgSub: null,
  mediaRecorder: null,
  recChunks: [],
  recTimerInt: null,
  recSeconds: 0,
  createMode: 'server',
  chatSearchQuery: '',
  vanishMode: false,
  quietMode: localStorage.getItem('cnc_quiet_mode') === '1',
  viewingStory: null,
};

function getJsonStore(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key) || JSON.stringify(fallback));
  } catch {
    return fallback;
  }
}

function setJsonStore(key, val) {
  localStorage.setItem(key, JSON.stringify(val));
}

function getLocalProfileExtras() {
  const uid = State.user?.userId || 'guest';
  return getJsonStore(`cnc_profile_extra_${uid}`, {
    pronouns: '',
    bio: '',
    isPrivate: false,
    note: '',
  });
}

function saveLocalProfileExtras(extras) {
  const uid = State.user?.userId || 'guest';
  setJsonStore(`cnc_profile_extra_${uid}`, extras);
}

function getRoomTheme(roomId) {
  const themes = getJsonStore('cnc_room_themes', {});
  return themes[roomId] || 'default';
}

function setRoomTheme(roomId, theme) {
  const themes = getJsonStore('cnc_room_themes', {});
  themes[roomId] = theme;
  setJsonStore('cnc_room_themes', themes);
}

function applyRoomTheme() {
  const feed = document.getElementById('message-feed');
  if (!feed) return;
  feed.classList.remove('theme-strawberry', 'theme-matcha', 'theme-espresso');
  const t = getRoomTheme(State.activeRoomId);
  if (t && t !== 'default') feed.classList.add(`theme-${t}`);
  feed.classList.toggle('vanish-active', State.vanishMode);
}

function getReactionsMap() {
  return getJsonStore('cnc_reactions', {});
}

function toggleReaction(msgId, emoji) {
  const map = getReactionsMap();
  const key = `${msgId}::${emoji}`;
  const list = map[key] || [];
  const me = State.user?.userId || 'me';
  const idx = list.indexOf(me);
  if (idx >= 0) list.splice(idx, 1);
  else list.push(me);
  if (list.length === 0) delete map[key];
  else map[key] = list;
  setJsonStore('cnc_reactions', map);
}

function getStarredMessages() {
  return getJsonStore('cnc_starred', []);
}

function toggleStarMessage(item) {
  const list = getStarredMessages();
  const idx = list.findIndex((s) => s.id === item.id);
  if (idx >= 0) list.splice(idx, 1);
  else list.unshift(item);
  setJsonStore('cnc_starred', list);
  return idx < 0;
}

function isMessageStarred(msgId) {
  return getStarredMessages().some((s) => s.id === msgId);
}

// Per-room helpers: Pin, Mute, Archive, Clear, Unread
function getRoomListPref(key) {
  return getJsonStore(key, []);
}

function toggleRoomListPref(key, roomId) {
  const list = getRoomListPref(key);
  const idx = list.indexOf(roomId);
  if (idx >= 0) list.splice(idx, 1);
  else list.push(roomId);
  setJsonStore(key, list);
  return idx < 0;
}

function getClearedMap() {
  return getJsonStore('cnc_cleared_at', {});
}

function getUnreadMap() {
  return getJsonStore('cnc_unread_counts', {});
}

function clearUnread(roomId) {
  const map = getUnreadMap();
  if (map[roomId]) {
    delete map[roomId];
    setJsonStore('cnc_unread_counts', map);
  }
}

function incrementUnread(roomId) {
  const map = getUnreadMap();
  map[roomId] = (map[roomId] || 0) + 1;
  setJsonStore('cnc_unread_counts', map);
}

function getPollVotes() {
  return getJsonStore('cnc_poll_votes', {});
}

function togglePollVote(msgId, optIdx) {
  const votes = getPollVotes();
  votes[msgId] = optIdx;
  setJsonStore('cnc_poll_votes', votes);
}

function formatRichMessageText(rawText) {
  const escaped = escapeHtml(rawText);
  const withLinks = escaped.replace(
    /(https?:\/\/[^\s<]+)/g,
    '<a class="msg-row-link" href="$1" target="_blank" rel="noopener noreferrer">$1</a>'
  );
  return withLinks.replace(/@([a-z0-9_]+)/gi, '<span class="mention-chip">@$1</span>');
}

function updateRoomHeaderToggles() {
  const pinned = getRoomListPref('cnc_pinned_rooms').includes(State.activeRoomId);
  const muted = getRoomListPref('cnc_muted_rooms').includes(State.activeRoomId);
  const archived = getRoomListPref('cnc_archived_rooms').includes(State.activeRoomId);
  document.getElementById('btn-pin-chat')?.classList.toggle('active-toggle', pinned);
  const muteBtn = document.getElementById('btn-mute-chat');
  if (muteBtn) {
    muteBtn.classList.toggle('active-toggle', muted);
    muteBtn.textContent = muted ? '🔇' : '🔔';
  }
  document.getElementById('btn-archive-chat')?.classList.toggle('active-toggle', archived);
}

function toEmail(identifier) {
  const clean = identifier.trim().replace(/^@/, '').toLowerCase();
  return clean.includes('@') ? clean : `${clean}@creamndcookie.app`;
}

// AUTHENTICATION
const authScreen = document.getElementById('auth-screen');
const appShell = document.getElementById('app-shell');
const authError = document.getElementById('auth-error');

document.getElementById('tab-login').onclick = () => {
  document.getElementById('tab-login').classList.add('active');
  document.getElementById('tab-signup').classList.remove('active');
  document.getElementById('login-form').classList.remove('hidden');
  document.getElementById('signup-form').classList.add('hidden');
  authError.classList.add('hidden');
};

document.getElementById('tab-signup').onclick = () => {
  document.getElementById('tab-signup').classList.add('active');
  document.getElementById('tab-login').classList.remove('active');
  document.getElementById('signup-form').classList.remove('hidden');
  document.getElementById('login-form').classList.add('hidden');
  authError.classList.add('hidden');
};

document.getElementById('signup-form').onsubmit = async (e) => {
  e.preventDefault();
  authError.classList.add('hidden');
  const name = document.getElementById('signup-name').value.trim();
  const userId = document.getElementById('signup-userid').value.trim().replace(/^@/, '').toLowerCase();
  const password = document.getElementById('signup-password').value;
  const email = toEmail(userId);

  const { data, error } = await sb.auth.signUp({ email, password });
  if (error) {
    authError.textContent = error.message;
    authError.classList.remove('hidden');
    return;
  }

  if (data.user) {
    const photoFile = document.getElementById('signup-photo')?.files[0];
    let avatarUrl = DEFAULT_AVATAR;
    if (photoFile) {
      avatarUrl = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.readAsDataURL(photoFile);
      });
    }
    await sb.from('profiles').upsert({
      id: data.user.id,
      user_id: userId,
      display_name: name,
      avatar_url: avatarUrl,
    });
    await CreamCrypto.generateIdentityKeyPair();
    await enterApp(data.user);
  }
};

document.getElementById('login-form').onsubmit = async (e) => {
  e.preventDefault();
  authError.classList.add('hidden');
  const idInput = document.getElementById('login-identifier').value;
  const password = document.getElementById('login-password').value;
  const email = toEmail(idInput);

  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  if (error) {
    authError.textContent = error.message;
    authError.classList.remove('hidden');
    return;
  }
  await enterApp(data.user);
};

async function enterApp(authUser) {
  const { data: profile } = await sb
    .from('profiles')
    .select('*')
    .eq('id', authUser.id)
    .maybeSingle();

  const fallbackHandle = authUser.email.split('@')[0];
  if (!profile) {
    await sb.from('profiles').upsert({
      id: authUser.id,
      user_id: fallbackHandle,
      display_name: fallbackHandle,
      avatar_url: DEFAULT_AVATAR,
    });
  }
  State.user = {
    id: authUser.id,
    userId: profile?.user_id || fallbackHandle,
    name: profile?.display_name || fallbackHandle,
    avatar: profile?.avatar_url || DEFAULT_AVATAR,
  };

  authScreen.classList.add('hidden');
  appShell.classList.remove('hidden');
  renderUserPanel();
  await loadDirectMessages();
  sb.channel('public:profiles')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, async () => {
      await loadDirectMessages();
      if (State.viewMode === 'dm') renderSidebar();
    })
    .subscribe();
  await loadServers();
  renderServers();
  renderSidebar();
  renderStoriesAndNote();
  updateQuietBtn();
  sb.channel('global:unread')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, (payload) => {
      const rId = payload.new?.room_id;
      if (!rId || rId === State.activeRoomId) return;
      if (payload.new?.sender_id === State.user?.id) return;
      incrementUnread(rId);
      renderSidebar();
    })
    .subscribe();
  if (localStorage.getItem('cnc_app_pin')) {
    document.getElementById('pin-modal').classList.remove('hidden');
  }
  await switchRoom(State.activeRoomId);
}

async function loadDirectMessages(filter = '') {
  const myAiRoom = State.user ? `dm_cookie_ai_${State.user.userId}` : 'dm_cookie_ai';
  const baseDms = [
    { id: 'dm_cookie_crew', name: 'Cookie Crew (Global Group)', icon: '🍪' },
    { id: myAiRoom, name: 'Cookie AI (Private Bot)', icon: '🤖' },
  ];
  const { data: profiles } = await sb.from('profiles').select('user_id, display_name');
  const cleanFilter = filter.replace(/^@/, '');
  const friendDms = (profiles || [])
    .filter((p) => p.user_id && p.user_id !== State.user.userId)
    .filter(
      (p) =>
        !cleanFilter ||
        p.user_id.toLowerCase().includes(cleanFilter) ||
        (p.display_name || '').toLowerCase().includes(cleanFilter)
    )
    .map((p) => {
      const pair = [State.user.userId, p.user_id].sort().join('__');
      return { id: `dm_${pair}`, name: `${p.display_name} (@${p.user_id})`, icon: '💬' };
    });
  State.dms = [...baseDms, ...friendDms];
  if (cleanFilter && !friendDms.some((d) => d.name.toLowerCase().includes(`@${cleanFilter}`))) {
    const pair = [State.user.userId, cleanFilter].sort().join('__');
    State.dms.push({ id: `dm_${pair}`, name: `Chat with @${cleanFilter}`, icon: '💬' });
  }
}

document.getElementById('btn-logout').onclick = async () => {
  await sb.auth.signOut();
  State.user = null;
  appShell.classList.add('hidden');
  authScreen.classList.remove('hidden');
};

function renderUserPanel() {
  document.getElementById('current-user-name').textContent = State.user.name;
  document.getElementById('current-user-id').textContent = `@${State.user.userId}`;
  document.getElementById('current-user-avatar').src = State.user.avatar || DEFAULT_AVATAR;
}

// SERVERS & CHANNELS
async function loadServers() {
  const { data: srvs } = await sb.from('servers').select('*').order('created_at', { ascending: true });
  const { data: chs } = await sb.from('channels').select('*').order('created_at', { ascending: true });

  if (srvs && srvs.length > 0) {
    State.servers = srvs.map((s) => ({
      ...s,
      channels: (chs || []).filter((c) => c.server_id === s.id),
    }));
  } else {
    State.servers = [
      {
        id: 'srv_cookie_club',
        name: 'Cookie Club',
        icon: '🍪',
        channels: [
          { id: 'ch_general', name: 'general', type: 'text' },
          { id: 'ch_voice_lounge', name: 'Voice Lounge', type: 'voice' },
        ],
      },
    ];
  }
}

function renderServers() {
  const list = document.getElementById('server-list');
  list.innerHTML = '';
  document.getElementById('btn-home-dms').classList.toggle('active', State.viewMode === 'dm');

  State.servers.forEach((srv) => {
    const btn = document.createElement('button');
    btn.className = `server-icon ${State.viewMode === 'server' && State.activeServerId === srv.id ? 'active' : ''}`;
    btn.textContent = srv.icon || '🍪';
    btn.title = srv.name;
    btn.onclick = () => {
      State.viewMode = 'server';
      State.activeServerId = srv.id;
      const firstCh = srv.channels?.[0]?.id || 'ch_general';
      renderServers();
      renderSidebar();
      switchRoom(firstCh);
    };
    list.appendChild(btn);
  });
}

document.getElementById('btn-home-dms').onclick = () => {
  State.viewMode = 'dm';
  State.activeServerId = null;
  renderServers();
  renderSidebar();
  switchRoom(State.dms[0].id);
};

function renderSidebar() {
  const list = document.getElementById('channel-list');
  const title = document.getElementById('sidebar-title');
  list.innerHTML = '';

  if (State.viewMode === 'dm') {
    title.textContent = 'Direct Messages & Groups';
    const pinned = getRoomListPref('cnc_pinned_rooms');
    const archived = getRoomListPref('cnc_archived_rooms');
    const unread = getUnreadMap();

    const makeDmBtn = (dm) => {
      const btn = document.createElement('button');
      btn.className = `channel-item ${State.activeRoomId === dm.id ? 'active' : ''}`;
      const pinIcon = pinned.includes(dm.id) ? '📌 ' : '';
      const badge = unread[dm.id] ? `<span class="unread-badge">${unread[dm.id]}</span>` : '';
      btn.innerHTML = `<span>${dm.icon || '🍪'}</span><span>${pinIcon}${escapeHtml(dm.name)}</span>${badge}`;
      btn.onclick = () => switchRoom(dm.id);
      return btn;
    };

    const activeDms = State.dms
      .filter((d) => !archived.includes(d.id))
      .sort((a, b) => Number(pinned.includes(b.id)) - Number(pinned.includes(a.id)));
    const archivedDms = State.dms.filter((d) => archived.includes(d.id));

    const label = document.createElement('div');
    label.className = 'channel-section-label';
    label.textContent = 'Encrypted Chats';
    list.appendChild(label);
    activeDms.forEach((dm) => list.appendChild(makeDmBtn(dm)));

    if (archivedDms.length > 0) {
      const archLabel = document.createElement('div');
      archLabel.className = 'channel-section-label';
      archLabel.textContent = `Archived (${archivedDms.length})`;
      list.appendChild(archLabel);
      archivedDms.forEach((dm) => list.appendChild(makeDmBtn(dm)));
    }
  } else {
    const srv = State.servers.find((s) => s.id === State.activeServerId);
    if (!srv) return;
    title.textContent = srv.name;

    const textLabel = document.createElement('div');
    textLabel.className = 'channel-section-label';
    textLabel.textContent = 'Text Channels';
    list.appendChild(textLabel);

    (srv.channels || [])
      .filter((c) => c.type === 'text')
      .forEach((ch) => {
        const btn = document.createElement('button');
        btn.className = `channel-item ${State.activeRoomId === ch.id ? 'active' : ''}`;
        btn.innerHTML = `<span>#</span><span>${ch.name}</span>`;
        btn.onclick = () => switchRoom(ch.id);
        list.appendChild(btn);
      });

    const voiceLabel = document.createElement('div');
    voiceLabel.className = 'channel-section-label';
    voiceLabel.textContent = 'Voice & Video Channels';
    list.appendChild(voiceLabel);

    (srv.channels || [])
      .filter((c) => c.type === 'voice')
      .forEach((ch) => {
        const btn = document.createElement('button');
        btn.className = `channel-item ${State.activeRoomId === ch.id ? 'active' : ''}`;
        btn.innerHTML = `<span>🔊</span><span>${ch.name}</span>`;
        btn.onclick = () => {
          switchRoom(ch.id);
          startWebRTCCall({ video: false });
        };
        list.appendChild(btn);
      });
  }
  updateChatHeader();
}

function updateChatHeader() {
  let name = State.activeRoomId;
  let icon = '#';
  if (State.viewMode === 'dm') {
    const dm = State.dms.find((d) => d.id === State.activeRoomId);
    if (dm) {
      name = dm.name;
      icon = dm.icon || '🍪';
    }
  } else {
    const srv = State.servers.find((s) => s.id === State.activeServerId);
    const ch = srv?.channels?.find((c) => c.id === State.activeRoomId);
    if (ch) {
      name = ch.name;
      icon = ch.type === 'voice' ? '🔊' : '#';
    }
  }
  document.getElementById('chat-title').textContent = name;
  document.getElementById('chat-icon').textContent = icon;
  document.getElementById('message-input').placeholder = `Message ${name} (E2EE)...`;
}

// ROOM SWITCHING & REALTIME MESSAGES
async function switchRoom(roomId) {
  if (State.vanishMode && State.activeRoomId && State.activeRoomId !== roomId) {
    State.vanishMode = false;
    document.getElementById('btn-vanish-toggle')?.classList.remove('active-toggle');
  }
  State.activeRoomId = roomId;
  clearUnread(roomId);
  const drafts = getJsonStore('cnc_drafts', {});
  const draftInput = document.getElementById('message-input');
  if (draftInput) draftInput.value = drafts[roomId] || '';
  document.querySelector('.server-rail')?.classList.remove('open');
  document.querySelector('.channel-sidebar')?.classList.remove('open');
  renderSidebar();
  updateRoomHeaderToggles();
  applyRoomTheme();
  CreamRTC.subscribeRoom(roomId);

  if (State.msgSub) {
    sb.removeChannel(State.msgSub);
  }
  State.msgSub = sb
    .channel(`msgs:${roomId}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'messages', filter: `room_id=eq.${roomId}` },
      (payload) => {
        renderMessages();
        if (
          payload.eventType === 'INSERT' &&
          payload.new?.sender_id !== State.user?.id &&
          !State.quietMode &&
          !getRoomListPref('cnc_muted_rooms').includes(roomId) &&
          document.hidden &&
          'Notification' in window &&
          Notification.permission === 'granted'
        ) {
          new Notification(`🍪 ${payload.new.sender_name || 'CREAM nd COOKIE'}`, {
            body: 'Sent you an encrypted message',
          });
        }
      }
    )
    .on('broadcast', { event: 'typing' }, ({ payload }) => {
      if (!payload || payload.userId === State.user?.userId) return;
      const el = document.getElementById('typing-indicator');
      if (!el) return;
      el.textContent = `${payload.name || 'Someone'} is typing...`;
      el.classList.remove('hidden');
      clearTimeout(window._cncTypingHideTimer);
      window._cncTypingHideTimer = setTimeout(() => el.classList.add('hidden'), 2200);
    })
    .subscribe();

  await renderMessages();
}

async function renderMessages() {
  const feed = document.getElementById('message-feed');
  feed.innerHTML = '';
  const roomId = State.activeRoomId;
  const key = await CreamCrypto.getOrCreateRoomKey(roomId);

  const { data: msgs } = await sb
    .from('messages')
    .select('*')
    .eq('room_id', roomId)
    .order('created_at', { ascending: true })
    .limit(100);

  if (!msgs || msgs.length === 0) {
    feed.innerHTML = `<div style="text-align:center;color:var(--muted-cocoa);margin-top:40px;">
      🍪 Welcome to <strong>CREAM nd COOKIE</strong>!<br/>
      All messages, voice notes, and files (up to 20MB) here are <strong>End-to-End Encrypted</strong>.
    </div>`;
    return;
  }

  const reactionsMap = getReactionsMap();
  const query = (State.chatSearchQuery || '').trim().toLowerCase();
  const clearedAt = getClearedMap()[roomId] || 0;
  const pollVotes = getPollVotes();
  let renderedCount = 0;

  for (const m of msgs) {
    if (clearedAt && new Date(m.created_at).getTime() <= clearedAt) continue;
    const row = document.createElement('div');
    row.className = `message-row ${m.sender_id === State.user.id ? 'own' : ''}`;

    let text = '';
    if (m.ciphertext && m.iv) {
      try {
        text = await CreamCrypto.decryptText(key, m.iv, m.ciphertext);
      } catch {
        text = '🔒 [Encrypted with another device key]';
      }
    }

    if (query) {
      const haystack = `${text} ${m.sender_name || ''} ${m.sender_handle || ''} ${m.file_name || ''}`.toLowerCase();
      if (!haystack.includes(query)) continue;
    }
    renderedCount++;

    const isPoll = text.startsWith('__POLL__:');
    let bodyHtml = '';
    if (isPoll) {
      try {
        const poll = JSON.parse(text.slice('__POLL__:'.length));
        const myVote = pollVotes[m.id];
        bodyHtml = `<div class="poll-card"><strong>📊 ${escapeHtml(poll.q)}</strong>${poll.opts
          .map(
            (o, i) =>
              `<button type="button" class="poll-opt-btn" data-poll-msg="${m.id}" data-poll-idx="${i}">${
                myVote === i ? '✅ ' : ''
              }${escapeHtml(o)}</button>`
          )
          .join('')}</div>`;
      } catch {
        bodyHtml = `<div class="msg-text">${formatRichMessageText(text)}</div>`;
      }
    } else if (text) {
      bodyHtml = `<div class="msg-text">${formatRichMessageText(text)}</div>`;
    }

    const timeStr = new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const ticks = m.sender_id === State.user.id ? ' ✓✓' : '';
    const starred = isMessageStarred(m.id);
    const reactHtml = ['❤️', '🍪', '😂', '🔥']
      .map((em) => {
        const count = (reactionsMap[`${m.id}::${em}`] || []).length;
        return `<button class="msg-act-btn ${count ? 'reaction-pill' : ''}" data-react="${em}">${em}${count ? ' ' + count : ''}</button>`;
      })
      .join('');

    row.innerHTML = `
      <img class="avatar" src="${m.sender_avatar || DEFAULT_AVATAR}" alt="avatar" />
      <div class="message-body">
        <div class="message-meta">
          <span class="msg-author">${escapeHtml(m.sender_name)}</span>
          <span class="msg-handle">@${escapeHtml(m.sender_handle)}</span>
          <span class="msg-time">${timeStr}${ticks}</span>
        </div>
        ${bodyHtml}
        <div class="msg-actions">
          <button class="msg-act-btn" data-reply="${escapeHtml(text || 'Attachment')}">↩️</button>
          ${reactHtml}
          ${text && !isPoll ? `<button class="msg-act-btn" data-translate="${m.id}" title="Translate">🌐</button>` : ''}
          <button class="msg-act-btn" data-star="${m.id}" title="Save / Star">${starred ? '🌟' : '⭐'}</button>
          ${m.sender_id === State.user.id && text && !isPoll ? `<button class="msg-act-btn" data-edit="${m.id}" title="Edit">✏️</button>` : ''}
          ${m.sender_id === State.user.id ? `<button class="msg-act-btn" data-del="${m.id}" title="Unsend">🗑️</button>` : ''}
        </div>
      </div>
    `;

    row.querySelectorAll('[data-poll-msg]').forEach((b) => {
      b.addEventListener('click', () => {
        togglePollVote(b.dataset.pollMsg, Number(b.dataset.pollIdx));
        renderMessages();
      });
    });
    row.querySelector('[data-translate]')?.addEventListener('click', async () => {
      const lang = prompt('Translate to language code (e.g. hi, es, fr, de, en):', 'hi');
      if (!lang) return;
      try {
        const res = await fetch(
          `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=en|${encodeURIComponent(lang.trim())}`
        );
        const json = await res.json();
        const translated = json?.responseData?.translatedText || 'Translation unavailable';
        alert(`🌐 Translation (${lang}):\n\n${translated}`);
      } catch (err) {
        alert('Translation failed: ' + err.message);
      }
    });

    // Double-tap to like with heart burst animation
    row.addEventListener('dblclick', () => {
      toggleReaction(m.id, '❤️');
      const burst = document.createElement('span');
      burst.className = 'heart-burst';
      burst.textContent = '❤️';
      row.appendChild(burst);
      setTimeout(() => {
        burst.remove();
        renderMessages();
      }, 450);
    });

    row.querySelector('[data-reply]')?.addEventListener('click', (ev) => {
      replyPrefix = `> ${ev.target.dataset.reply.slice(0, 40)}\n`;
      document.getElementById('reply-preview').textContent = `Replying: ${ev.target.dataset.reply.slice(0, 40)}`;
      document.getElementById('reply-bar').classList.remove('hidden');
      document.getElementById('message-input').focus();
    });
    row.querySelectorAll('[data-react]').forEach((b) => {
      b.addEventListener('click', () => {
        toggleReaction(m.id, b.dataset.react);
        renderMessages();
      });
    });
    row.querySelector('[data-star]')?.addEventListener('click', () => {
      toggleStarMessage({
        id: m.id,
        roomId: m.room_id,
        author: m.sender_name,
        text: text || m.file_name || 'Attachment',
        ts: m.created_at,
      });
      renderMessages();
    });
    row.querySelector('[data-edit]')?.addEventListener('click', async () => {
      const updated = prompt('Edit your message:', text);
      if (!updated || !updated.trim() || updated === text) return;
      const enc = await CreamCrypto.encryptText(key, updated.trim());
      await sb.from('messages').update({ iv: enc.iv, ciphertext: enc.ciphertext }).eq('id', m.id);
      await renderMessages();
    });
    row.querySelector('[data-del]')?.addEventListener('click', async (ev) => {
      await sb.from('messages').delete().eq('id', ev.target.dataset.del);
      await renderMessages();
    });

    if (m.file_path) {
      const attDiv = document.createElement('div');
      attDiv.className = 'msg-attachment';
      const fileRec = await FileDB.get(m.file_path);
      if (fileRec) {
        try {
          const decBuf = await CreamCrypto.decryptBytes(key, fileRec.iv, fileRec.data);
          const blob = new Blob([decBuf], { type: fileRec.mime });
          const url = URL.createObjectURL(blob);

          if (fileRec.mime.startsWith('audio/')) {
            const audio = document.createElement('audio');
            audio.controls = true;
            audio.src = url;
            attDiv.appendChild(audio);
            const speedBtn = document.createElement('button');
            speedBtn.type = 'button';
            speedBtn.className = 'voice-speed-btn';
            speedBtn.textContent = '1x';
            const speeds = [1, 1.5, 2];
            let sIdx = 0;
            speedBtn.onclick = () => {
              sIdx = (sIdx + 1) % speeds.length;
              audio.playbackRate = speeds[sIdx];
              speedBtn.textContent = `${speeds[sIdx]}x`;
            };
            attDiv.appendChild(speedBtn);
          } else if (fileRec.mime.startsWith('image/')) {
            const img = document.createElement('img');
            img.src = url;
            attDiv.appendChild(img);
          } else if (fileRec.mime.startsWith('video/')) {
            const vid = document.createElement('video');
            vid.controls = true;
            vid.src = url;
            attDiv.appendChild(vid);
          }

          const link = document.createElement('a');
          link.className = 'download-link';
          link.href = url;
          link.download = fileRec.name;
          link.textContent = `📎 ${fileRec.name} (${(fileRec.size / 1024 / 1024).toFixed(2)} MB)`;
          attDiv.appendChild(link);
        } catch {
          attDiv.textContent = '🔒 Encrypted attachment';
        }
      } else {
        attDiv.textContent = `📎 ${m.file_name || 'Attachment'}`;
      }
      row.querySelector('.message-body').appendChild(attDiv);
    }

    feed.appendChild(row);
  }
  feed.scrollTop = feed.scrollHeight;
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// SEND TEXT MESSAGE
document.getElementById('message-form').onsubmit = async (e) => {
  e.preventDefault();
  const input = document.getElementById('message-input');
  const rawText = input.value.trim();
  if (!rawText) return;
  const text = replyPrefix ? `${replyPrefix}${rawText}` : rawText;
  replyPrefix = '';
  document.getElementById('reply-bar').classList.add('hidden');
  input.value = '';
  const drafts = getJsonStore('cnc_drafts', {});
  delete drafts[State.activeRoomId];
  setJsonStore('cnc_drafts', drafts);

  const key = await CreamCrypto.getOrCreateRoomKey(State.activeRoomId);
  const enc = await CreamCrypto.encryptText(key, text);

  const { error } = await sb.from('messages').insert({
    id: 'msg_' + Date.now() + '_' + Math.random().toString(36).slice(2),
    room_id: State.activeRoomId,
    sender_id: State.user.id,
    sender_handle: State.user.userId,
    sender_name: State.user.name,
    sender_avatar: State.user.avatar,
    iv: enc.iv,
    ciphertext: enc.ciphertext,
  });
  if (error) {
    alert('Message failed to send: ' + error.message);
  } else if (State.activeRoomId === `dm_cookie_ai_${State.user.userId}`) {
    const reply = getCookieAIReply(text);
    const aiEnc = await CreamCrypto.encryptText(key, reply);
    await sb.from('messages').insert({
      id: 'msg_ai_' + Date.now(),
      room_id: State.activeRoomId,
      sender_id: State.user.id,
      sender_handle: 'cookie_ai',
      sender_name: 'Cookie AI',
      sender_avatar: DEFAULT_AVATAR,
      iv: aiEnc.iv,
      ciphertext: aiEnc.ciphertext,
    });
  }
};

function getCookieAIReply(text) {
  const t = text.toLowerCase();
  if (t.includes('hi') || t.includes('hello') || t.includes('hey')) {
    return `Hey ${State.user.name}! 🍪 Welcome to CREAM nd COOKIE. How can I help you today?`;
  }
  if (t.includes('help')) {
    return 'You can chat in Cookie Crew (Global Group), search friends by @id to chat privately, send 20MB files, record voice notes, or start voice/video/screen-share calls!';
  }
  return `🍪 Cookie AI: I received your encrypted message ("${text}"). Everything here is E2EE!`;
}

// FILE SHARING (UP TO 20MB)
document.getElementById('btn-attach-file').onclick = () => document.getElementById('file-input').click();

document.getElementById('file-input').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (file.size > MAX_FILE_BYTES) {
    alert('File exceeds the 20MB limit.');
    return;
  }

  const buf = await file.arrayBuffer();
  const key = await CreamCrypto.getOrCreateRoomKey(State.activeRoomId);
  const enc = await CreamCrypto.encryptBytes(key, buf);
  const fileId = 'file_' + Date.now() + '_' + Math.random().toString(36).slice(2);

  await FileDB.put({
    id: fileId,
    name: file.name,
    mime: file.type || 'application/octet-stream',
    size: file.size,
    iv: enc.iv,
    data: enc.data,
  });

  await sb.from('messages').insert({
    id: 'msg_' + Date.now(),
    room_id: State.activeRoomId,
    sender_id: State.user.id,
    sender_handle: State.user.userId,
    sender_name: State.user.name,
    sender_avatar: State.user.avatar,
    file_path: fileId,
    file_name: file.name,
  });
};

// VOICE MESSAGE RECORDING
const recBar = document.getElementById('voice-recording-bar');
const recTimer = document.getElementById('rec-timer');

document.getElementById('btn-record-voice').onclick = async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    State.recChunks = [];
    State.mediaRecorder = new MediaRecorder(stream);
    State.mediaRecorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) State.recChunks.push(ev.data);
    };
    State.mediaRecorder.start();
    State.recSeconds = 0;
    recTimer.textContent = '00:00';
    recBar.classList.remove('hidden');

    State.recTimerInt = setInterval(() => {
      State.recSeconds++;
      const m = String(Math.floor(State.recSeconds / 60)).padStart(2, '0');
      const s = String(State.recSeconds % 60).padStart(2, '0');
      recTimer.textContent = `${m}:${s}`;
    }, 1000);
  } catch (err) {
    alert('Microphone access denied or unavailable: ' + err.message);
  }
};

function stopRecorderTracks() {
  clearInterval(State.recTimerInt);
  recBar.classList.add('hidden');
  if (State.mediaRecorder && State.mediaRecorder.stream) {
    State.mediaRecorder.stream.getTracks().forEach((t) => t.stop());
  }
}

document.getElementById('btn-cancel-rec').onclick = () => {
  if (State.mediaRecorder && State.mediaRecorder.state !== 'inactive') State.mediaRecorder.stop();
  stopRecorderTracks();
};

document.getElementById('btn-send-rec').onclick = () => {
  if (!State.mediaRecorder) return;
  State.mediaRecorder.onstop = async () => {
    const blob = new Blob(State.recChunks, { type: 'audio/webm' });
    const buf = await blob.arrayBuffer();
    const key = await CreamCrypto.getOrCreateRoomKey(State.activeRoomId);
    const enc = await CreamCrypto.encryptBytes(key, buf);
    const fileId = 'voice_' + Date.now();

    await FileDB.put({
      id: fileId,
      name: `voice-note-${Date.now()}.webm`,
      mime: 'audio/webm',
      size: blob.size,
      iv: enc.iv,
      data: enc.data,
    });

    await sb.from('messages').insert({
      id: 'msg_' + Date.now(),
      room_id: State.activeRoomId,
      sender_id: State.user.id,
      sender_handle: State.user.userId,
      sender_name: State.user.name,
      sender_avatar: State.user.avatar,
      file_path: fileId,
      file_name: 'Voice Note',
    });
  };
  State.mediaRecorder.stop();
  stopRecorderTracks();
};

// WEBRTC CALLS & SCREEN SHARE
const callStage = document.getElementById('call-stage');
const localVideo = document.getElementById('local-video');
const remoteVideo = document.getElementById('remote-video');

CreamRTC.init(
  (remoteStream) => {
    remoteVideo.srcObject = remoteStream;
  },
  () => {
    callStage.classList.add('hidden');
    localVideo.srcObject = null;
    remoteVideo.srcObject = null;
  }
);

async function startWebRTCCall(opts) {
  try {
    const stream = await CreamRTC.startCall(State.activeRoomId, opts);
    localVideo.srcObject = stream;
    callStage.classList.remove('hidden');
  } catch (err) {
    alert('Could not start call/screen share: ' + err.message);
  }
}

document.getElementById('btn-voice-call').onclick = () => startWebRTCCall({ video: false });
document.getElementById('btn-video-call').onclick = () => startWebRTCCall({ video: true });
document.getElementById('btn-screen-share').onclick = () => startWebRTCCall({ screen: true });

document.getElementById('btn-toggle-mic').onclick = (e) => {
  const on = CreamRTC.toggleMic();
  e.target.textContent = on ? '🎙️ Mute' : '🔇 Unmute';
};

document.getElementById('btn-toggle-cam').onclick = (e) => {
  const on = CreamRTC.toggleCam();
  e.target.textContent = on ? '📷 Cam' : '📷 Cam Off';
};

document.getElementById('btn-toggle-screen').onclick = async () => {
  try {
    const screenStream = await CreamRTC.shareScreen();
    localVideo.srcObject = screenStream;
  } catch (err) {
    alert('Screen share cancelled: ' + err.message);
  }
};

document.getElementById('btn-end-call').onclick = () => CreamRTC.endCall(true);

// E2EE INFO
document.getElementById('btn-e2ee-info').onclick = async () => {
  const key = await CreamCrypto.getOrCreateRoomKey(State.activeRoomId);
  const fp = await CreamCrypto.getKeyFingerprint(key);
  alert(`🔒 End-to-End Encryption Active\n\nAlgorithm: AES-GCM 256-bit\nRoom Key Fingerprint:\n${fp}`);
};

// MODALS: PROFILE & CREATE SERVER/GROUP
document.querySelectorAll('[data-close]').forEach((btn) => {
  btn.onclick = () => document.getElementById(btn.dataset.close).classList.add('hidden');
});

function openProfileModal() {
  const extras = getLocalProfileExtras();
  document.getElementById('profile-preview-img').src = State.user.avatar || DEFAULT_AVATAR;
  document.getElementById('profile-name-input').value = State.user.name;
  document.getElementById('profile-userid-input').value = State.user.userId;
  document.getElementById('profile-pronouns-input').value = extras.pronouns || '';
  document.getElementById('profile-bio-input').value = extras.bio || '';
  document.getElementById('profile-private-input').checked = Boolean(extras.isPrivate);
  document.getElementById('profile-modal').classList.remove('hidden');
}

document.getElementById('btn-open-profile').onclick = openProfileModal;
document.getElementById('btn-open-profile-text').onclick = openProfileModal;

document.getElementById('profile-photo-input').onchange = (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    document.getElementById('profile-preview-img').src = reader.result;
  };
  reader.readAsDataURL(file);
};

document.getElementById('profile-form').onsubmit = async (e) => {
  e.preventDefault();
  const newName = document.getElementById('profile-name-input').value.trim();
  const newId = document.getElementById('profile-userid-input').value.trim().replace(/^@/, '').toLowerCase();
  const newAvatar = document.getElementById('profile-preview-img').src;
  const pronouns = document.getElementById('profile-pronouns-input').value.trim();
  const bio = document.getElementById('profile-bio-input').value.trim();
  const isPrivate = document.getElementById('profile-private-input').checked;

  await sb.from('profiles').upsert({
    id: State.user.id,
    user_id: newId,
    display_name: newName,
    avatar_url: newAvatar,
  });

  State.user.name = newName;
  State.user.userId = newId;
  State.user.avatar = newAvatar;
  saveLocalProfileExtras({ ...getLocalProfileExtras(), pronouns, bio, isPrivate });
  renderUserPanel();
  document.getElementById('profile-modal').classList.add('hidden');
};

document.getElementById('btn-create-server').onclick = () => {
  State.createMode = 'server';
  document.getElementById('create-modal-title').textContent = 'Create New Server';
  document.getElementById('create-modal').classList.remove('hidden');
};

document.getElementById('btn-create-group').onclick = () => {
  State.createMode = State.viewMode === 'dm' ? 'group' : 'channel';
  document.getElementById('create-modal-title').textContent =
    State.createMode === 'group' ? 'Create Encrypted Group' : 'Create Channel';
  document.getElementById('create-modal').classList.remove('hidden');
};

document.getElementById('create-form').onsubmit = async (e) => {
  e.preventDefault();
  const name = document.getElementById('create-name-input').value.trim();
  const icon = document.getElementById('create-icon-input').value.trim() || '🍪';

  if (State.createMode === 'server') {
    const id = 'srv_' + Date.now();
    const chId = 'ch_' + Date.now();
    await sb.from('servers').insert({ id, name, icon, owner_id: State.user.id });
    await sb.from('channels').insert({ id: chId, server_id: id, name: 'general', type: 'text' });
    await loadServers();
    State.viewMode = 'server';
    State.activeServerId = id;
    await switchRoom(chId);
  } else if (State.createMode === 'group') {
    const id = 'dm_' + Date.now();
    State.dms.push({ id, name, icon });
    await switchRoom(id);
  } else {
    const chId = 'ch_' + Date.now();
    await sb.from('channels').insert({
      id: chId,
      server_id: State.activeServerId,
      name: name.toLowerCase().replace(/\s+/g, '-'),
      type: 'text',
    });
    await loadServers();
    await switchRoom(chId);
  }

  document.getElementById('create-name-input').value = '';
  document.getElementById('create-modal').classList.add('hidden');
  renderServers();
  renderSidebar();
};

// Search friends by @id or name
const friendSearchInput = document.getElementById('friend-search-input');
if (friendSearchInput) {
  friendSearchInput.oninput = async () => {
    await loadDirectMessages(friendSearchInput.value.trim().toLowerCase());
    if (State.viewMode === 'dm') renderSidebar();
  };
}

// Mobile menu toggle
const mobileMenuBtn = document.getElementById('btn-mobile-menu');
if (mobileMenuBtn) {
  mobileMenuBtn.onclick = () => {
    document.querySelector('.server-rail').classList.toggle('open');
    document.querySelector('.channel-sidebar').classList.toggle('open');
  };
}

// Dark Chocolate Mode toggle
document.getElementById('btn-theme-toggle').onclick = (e) => {
  document.body.classList.toggle('dark-chocolate');
  e.target.textContent = document.body.classList.contains('dark-chocolate') ? '☀️' : '🌙';
};

// Sticker Picker
const stickerPicker = document.getElementById('sticker-picker');
document.getElementById('btn-stickers').onclick = () => stickerPicker.classList.toggle('hidden');
document.querySelectorAll('.sticker-btn').forEach((btn) => {
  btn.onclick = () => {
    const input = document.getElementById('message-input');
    input.value += btn.textContent;
    stickerPicker.classList.add('hidden');
    input.focus();
  };
});

// Reply bar
let replyPrefix = '';
document.getElementById('btn-cancel-reply').onclick = () => {
  replyPrefix = '';
  document.getElementById('reply-bar').classList.add('hidden');
};

// Typing Indicator & Push Notifications
let lastTypingSent = 0;
document.getElementById('message-input').addEventListener('input', () => {
  if (!State.msgSub || !State.user) return;
  const now = Date.now();
  if (now - lastTypingSent < 900) return;
  lastTypingSent = now;
  State.msgSub.send({
    type: 'broadcast',
    event: 'typing',
    payload: { name: State.user.name, userId: State.user.userId },
  });
});

// Inline Chat Search
document.getElementById('btn-chat-search')?.addEventListener('click', () => {
  const bar = document.getElementById('chat-search-bar');
  bar.classList.toggle('hidden');
  if (!bar.classList.contains('hidden')) document.getElementById('chat-search-input').focus();
});

document.getElementById('chat-search-input')?.addEventListener('input', (e) => {
  State.chatSearchQuery = e.target.value;
  renderMessages();
});

document.getElementById('btn-close-chat-search')?.addEventListener('click', () => {
  State.chatSearchQuery = '';
  document.getElementById('chat-search-input').value = '';
  document.getElementById('chat-search-bar').classList.add('hidden');
  renderMessages();
});

// Vanish Mode
document.getElementById('btn-vanish-toggle')?.addEventListener('click', (e) => {
  State.vanishMode = !State.vanishMode;
  e.currentTarget.classList.toggle('active-toggle', State.vanishMode);
  applyRoomTheme();
});

// Quiet Mode
function updateQuietBtn() {
  const btn = document.getElementById('btn-quiet-mode');
  if (!btn) return;
  btn.classList.toggle('active-toggle', State.quietMode);
  btn.textContent = State.quietMode ? '🔕' : '🔔';
}

document.getElementById('btn-quiet-mode')?.addEventListener('click', () => {
  State.quietMode = !State.quietMode;
  localStorage.setItem('cnc_quiet_mode', State.quietMode ? '1' : '0');
  updateQuietBtn();
});

// Chat Theme Picker
document.getElementById('btn-chat-theme')?.addEventListener('click', () => {
  document.getElementById('theme-modal').classList.remove('hidden');
});

document.querySelectorAll('[data-chat-theme]').forEach((btn) => {
  btn.addEventListener('click', () => {
    setRoomTheme(State.activeRoomId, btn.dataset.chatTheme);
    applyRoomTheme();
    document.getElementById('theme-modal').classList.add('hidden');
  });
});

// Starred / Saved Messages Modal
document.getElementById('btn-starred-msgs')?.addEventListener('click', () => {
  const listEl = document.getElementById('starred-list');
  const items = getStarredMessages();
  listEl.innerHTML = items.length
    ? items
        .map(
          (s) =>
            `<div class="starred-item"><strong>${escapeHtml(s.author)}</strong>: ${escapeHtml(s.text)}</div>`
        )
        .join('')
    : '<p class="subtitle">No starred messages yet. Click ⭐ on any message to save it here.</p>';
  document.getElementById('starred-modal').classList.remove('hidden');
});

// QR Profile Card
function drawProfileQR(handle) {
  const canvas = document.getElementById('qr-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#25150E';
  let seed = 0;
  for (let i = 0; i < handle.length; i++) seed = (seed * 31 + handle.charCodeAt(i)) >>> 0;
  const cells = 15;
  const size = Math.floor(canvas.width / cells);
  for (let r = 0; r < cells; r++) {
    for (let c = 0; c < cells; c++) {
      const isCorner = (r < 4 && c < 4) || (r < 4 && c >= cells - 4) || (r >= cells - 4 && c < 4);
      const bit = ((seed >> ((r * cells + c) % 24)) ^ (r * 7 + c * 13)) & 1;
      if (isCorner || bit) {
        ctx.fillRect(c * size + 2, r * size + 2, size - 3, size - 3);
      }
    }
  }
}

document.getElementById('btn-show-qr')?.addEventListener('click', () => {
  document.getElementById('qr-handle-label').textContent = `@${State.user.userId}`;
  drawProfileQR(State.user.userId);
  document.getElementById('qr-modal').classList.remove('hidden');
});

document.getElementById('btn-copy-profile-link')?.addEventListener('click', () => {
  const url = `${location.origin}${location.pathname}#dm_${State.user.userId}`;
  navigator.clipboard?.writeText(url).catch(() => {});
  alert(`Copied profile link:\n${url}`);
});

// Instagram Notes & 24h Stories (localStorage, auto-expire after 24h)
function getActiveStories() {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  const list = getJsonStore('cnc_stories', []).filter((s) => s.ts > cutoff);
  setJsonStore('cnc_stories', list);
  return list;
}

function renderStoriesAndNote() {
  const noteLabel = document.getElementById('my-note-label');
  if (noteLabel && State.user) {
    const extras = getLocalProfileExtras();
    noteLabel.textContent = extras.note ? extras.note.slice(0, 14) : 'Your Note';
    noteLabel.title = extras.note || 'Click to set a 60-character note';
  }
  const storiesList = document.getElementById('stories-list');
  if (!storiesList) return;
  const stories = getActiveStories();
  storiesList.innerHTML = '';
  stories.forEach((st) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'story-bubble';
    btn.innerHTML = `
      <span class="story-ring ${st.closeFriends ? 'close-friends' : ''}">
        <img src="${st.avatar || DEFAULT_AVATAR}" alt="story" />
      </span>
      <span class="story-name">${escapeHtml(st.authorName)}</span>
    `;
    btn.onclick = () => {
      State.viewingStory = st;
      document.getElementById('story-view-author').textContent = `${st.authorName} (@${st.userId})${st.closeFriends ? ' • 💚 Close Friends' : ''}`;
      document.getElementById('story-view-body').innerHTML = `
        ${st.photo ? `<img src="${st.photo}" alt="Story photo" />` : ''}
        <p>${escapeHtml(st.caption || '')}</p>
      `;
      document.getElementById('story-view-modal').classList.remove('hidden');
    };
    storiesList.appendChild(btn);
  });
}

document.getElementById('btn-add-note')?.addEventListener('click', () => {
  const extras = getLocalProfileExtras();
  const note = prompt('Share a short Note (up to 60 chars):', extras.note || '');
  if (note === null) return;
  saveLocalProfileExtras({ ...extras, note: note.trim().slice(0, 60) });
  renderStoriesAndNote();
});

document.getElementById('btn-add-story')?.addEventListener('click', () => {
  document.getElementById('story-modal').classList.remove('hidden');
});

document.getElementById('story-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const caption = document.getElementById('story-text-input').value.trim();
  const closeFriends = document.getElementById('story-close-friends').checked;
  const photoFile = document.getElementById('story-photo-input').files[0];
  let photo = '';
  if (photoFile) {
    photo = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsDataURL(photoFile);
    });
  }
  if (!caption && !photo) return;
  const stories = getActiveStories();
  stories.unshift({
    id: 'st_' + Date.now(),
    userId: State.user.userId,
    authorName: State.user.name,
    avatar: State.user.avatar,
    caption,
    photo,
    closeFriends,
    ts: Date.now(),
  });
  setJsonStore('cnc_stories', stories);
  document.getElementById('story-text-input').value = '';
  document.getElementById('story-photo-input').value = '';
  document.getElementById('story-modal').classList.add('hidden');
  renderStoriesAndNote();
});

document.getElementById('btn-story-reply')?.addEventListener('click', () => {
  const st = State.viewingStory;
  document.getElementById('story-view-modal').classList.add('hidden');
  if (!st || st.userId === State.user.userId) return;
  const pair = [State.user.userId, st.userId].sort().join('__');
  State.viewMode = 'dm';
  switchRoom(`dm_${pair}`);
  const input = document.getElementById('message-input');
  input.value = `Replied to your story: `;
  input.focus();
});

if ('Notification' in window && Notification.permission === 'default') {
  Notification.requestPermission().catch(() => {});
}

// Drafts Auto-Save per room
const msgInputEl = document.getElementById('message-input');
msgInputEl?.addEventListener('input', () => {
  const drafts = getJsonStore('cnc_drafts', {});
  drafts[State.activeRoomId] = msgInputEl.value;
  setJsonStore('cnc_drafts', drafts);
});

// Export Chat (.txt)
document.getElementById('btn-export-chat')?.addEventListener('click', () => {
  const rows = Array.from(document.querySelectorAll('#message-feed .message-row'));
  const lines = rows.map((r) => {
    const author = r.querySelector('.msg-author')?.textContent || 'User';
    const time = r.querySelector('.msg-time')?.textContent || '';
    const txt = r.querySelector('.msg-text')?.textContent || '[Attachment]';
    return `[${time}] ${author}: ${txt}`;
  });
  const blob = new Blob([lines.join('\n') || 'No messages'], { type: 'text/plain' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `cream-nd-cookie-${State.activeRoomId}.txt`;
  a.click();
});

// Font Size & Compact Mode Toggle (cycles Normal -> Large -> Compact)
let displaySizeMode = 0;
document.getElementById('btn-font-size')?.addEventListener('click', () => {
  const feed = document.getElementById('message-feed');
  displaySizeMode = (displaySizeMode + 1) % 3;
  feed.style.fontSize = displaySizeMode === 1 ? '17px' : '';
  feed.classList.toggle('compact-mode', displaySizeMode === 2);
});

// Helper to send encrypted text to a room
async function sendEncryptedTextToRoom(roomId, plainText) {
  const key = await CreamCrypto.getOrCreateRoomKey(roomId);
  const enc = await CreamCrypto.encryptText(key, plainText);
  const { error } = await sb.from('messages').insert({
    id: 'msg_' + Date.now() + '_' + Math.random().toString(36).slice(2),
    room_id: roomId,
    sender_id: State.user.id,
    sender_handle: State.user.userId,
    sender_name: State.user.name,
    sender_avatar: State.user.avatar,
    iv: enc.iv,
    ciphertext: enc.ciphertext,
  });
  if (error) alert('Failed to send: ' + error.message);
}

// Pin, Mute, Archive, Clear Chat
document.getElementById('btn-pin-chat')?.addEventListener('click', () => {
  toggleRoomListPref('cnc_pinned_rooms', State.activeRoomId);
  updateRoomHeaderToggles();
  renderSidebar();
});

document.getElementById('btn-mute-chat')?.addEventListener('click', () => {
  toggleRoomListPref('cnc_muted_rooms', State.activeRoomId);
  updateRoomHeaderToggles();
});

document.getElementById('btn-archive-chat')?.addEventListener('click', () => {
  toggleRoomListPref('cnc_archived_rooms', State.activeRoomId);
  updateRoomHeaderToggles();
  renderSidebar();
});

document.getElementById('btn-clear-chat')?.addEventListener('click', () => {
  if (!confirm('Clear your view of this chat?')) return;
  const map = getClearedMap();
  map[State.activeRoomId] = Date.now();
  setJsonStore('cnc_cleared_at', map);
  renderMessages();
});

// Shared Media & Links Modal
document.getElementById('btn-shared-media')?.addEventListener('click', async () => {
  const listEl = document.getElementById('media-list');
  const { data: msgs } = await sb
    .from('messages')
    .select('*')
    .eq('room_id', State.activeRoomId)
    .order('created_at', { ascending: false })
    .limit(100);
  const key = await CreamCrypto.getOrCreateRoomKey(State.activeRoomId);
  const items = [];
  for (const m of msgs || []) {
    if (m.file_name) {
      items.push(`<div class="starred-item">📎 <strong>${escapeHtml(m.file_name)}</strong> — ${escapeHtml(m.sender_name)}</div>`);
    }
    if (m.ciphertext && m.iv) {
      try {
        const t = await CreamCrypto.decryptText(key, m.iv, m.ciphertext);
        const urls = t.match(/https?:\/\/[^\s]+/g);
        if (urls) {
          urls.forEach((u) => {
            items.push(`<div class="starred-item">🔗 <a class="msg-row-link" href="${escapeHtml(u)}" target="_blank" rel="noopener noreferrer">${escapeHtml(u)}</a></div>`);
          });
        }
      } catch {}
    }
  }
  listEl.innerHTML = items.length ? items.join('') : '<p class="subtitle">No shared files or links in this chat yet.</p>';
  document.getElementById('media-modal').classList.remove('hidden');
});

// Polls
document.getElementById('btn-poll')?.addEventListener('click', () => {
  document.getElementById('poll-modal').classList.remove('hidden');
});

document.getElementById('poll-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = document.getElementById('poll-question').value.trim();
  const o1 = document.getElementById('poll-opt1').value.trim();
  const o2 = document.getElementById('poll-opt2').value.trim();
  await sendEncryptedTextToRoom(State.activeRoomId, `__POLL__:${JSON.stringify({ q, opts: [o1, o2] })}`);
  document.getElementById('poll-modal').classList.add('hidden');
  e.target.reset();
});

// Location Sharing
document.getElementById('btn-location')?.addEventListener('click', () => {
  if (!navigator.geolocation) {
    alert('Geolocation is not supported on this device.');
    return;
  }
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      const { latitude, longitude } = pos.coords;
      const url = `https://www.openstreetmap.org/?mlat=${latitude}&mlon=${longitude}#map=15/${latitude}/${longitude}`;
      await sendEncryptedTextToRoom(State.activeRoomId, `📍 Shared Location: ${url}`);
    },
    (err) => alert('Location permission denied: ' + err.message)
  );
});

// Contact Card Sharing
document.getElementById('btn-contact')?.addEventListener('click', async () => {
  const handle = prompt('Enter friend @id to share as a contact card:');
  if (!handle) return;
  const clean = handle.trim().replace(/^@/, '').toLowerCase();
  await sendEncryptedTextToRoom(State.activeRoomId, `👤 Contact Card: @${clean} — message them in Direct Messages!`);
});

// Scheduled Messages
document.getElementById('btn-schedule')?.addEventListener('click', () => {
  document.getElementById('schedule-modal').classList.remove('hidden');
});

document.getElementById('schedule-form')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = document.getElementById('sched-text').value.trim();
  const mins = Math.max(1, Number(document.getElementById('sched-mins').value) || 1);
  const targetRoom = State.activeRoomId;
  document.getElementById('schedule-modal').classList.add('hidden');
  e.target.reset();
  alert(`⏰ Message scheduled to send in ${mins} minute(s) while this tab stays open.`);
  setTimeout(() => {
    sendEncryptedTextToRoom(targetRoom, text);
  }, mins * 60 * 1000);
});

// App Lock (4-digit PIN)
document.getElementById('btn-app-lock')?.addEventListener('click', () => {
  const existing = localStorage.getItem('cnc_app_pin');
  if (existing) {
    document.getElementById('pin-modal-desc').textContent = 'Enter your 4-digit PIN to unlock.';
    document.getElementById('pin-modal').classList.remove('hidden');
  } else {
    const pin = prompt('Set a 4-digit App Lock PIN:');
    if (pin && /^\d{4}$/.test(pin)) {
      localStorage.setItem('cnc_app_pin', pin);
      alert('App Lock PIN set! Click 🔒 anytime to lock.');
    }
  }
});

document.getElementById('pin-form')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const entered = document.getElementById('pin-input').value;
  if (entered === localStorage.getItem('cnc_app_pin')) {
    document.getElementById('pin-input').value = '';
    document.getElementById('pin-modal').classList.add('hidden');
  } else {
    alert('Incorrect PIN');
  }
});

// Keyboard Shortcuts (Ctrl+K search, Esc close modals)
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    document.getElementById('friend-search-input')?.focus();
  } else if (e.key === 'Escape') {
    document.querySelectorAll('.modal:not(#pin-modal)').forEach((m) => m.classList.add('hidden'));
  }
});

// 3D Cookie Catcher Mini-Game (HTML5 3D Perspective Projection)
let gameAnimId = null;
document.getElementById('btn-game-3d')?.addEventListener('click', () => {
  document.getElementById('game-modal').classList.remove('hidden');
  start3DCookieGame();
});

document.getElementById('btn-close-game')?.addEventListener('click', () => {
  cancelAnimationFrame(gameAnimId);
});

function start3DCookieGame() {
  const canvas = document.getElementById('game-3d-canvas');
  const ctx = canvas.getContext('2d');
  const hud = document.getElementById('game-score-label');

  // 12x12 Arena Map (1 = wall, 0 = open)
  const map = [
    [1,1,1,1,1,1,1,1,1,1,1,1],
    [1,0,0,0,0,0,0,0,0,0,0,1],
    [1,0,1,1,0,0,0,0,1,1,0,1],
    [1,0,1,0,0,0,0,0,0,1,0,1],
    [1,0,0,0,0,1,1,0,0,0,0,1],
    [1,0,0,0,0,1,1,0,0,0,0,1],
    [1,0,1,0,0,0,0,0,0,1,0,1],
    [1,0,1,1,0,0,0,0,1,1,0,1],
    [1,0,0,0,0,0,0,0,0,0,0,1],
    [1,1,1,1,1,1,1,1,1,1,1,1],
  ];

  let px = 2.5, py = 2.5, dir = 0, hp = 100, kills = 0, ammo = 12, muzzle = 0;
  const keys = {};
  const enemies = [
    { x: 9.5, y: 2.5, hp: 3 },
    { x: 9.5, y: 7.5, hp: 3 },
    { x: 2.5, y: 7.5, hp: 3 },
    { x: 6.5, y: 2.5, hp: 3 },
  ];

  const updateHud = () => {
    hud.textContent = `Kills: ${kills} | HP: ${hp} | Ammo: ${ammo}/12 | WASD Move, Mouse Aim, Click Shoot, R Reload`;
  };

  window.onkeydown = (e) => {
    keys[e.key.toLowerCase()] = true;
    if (e.key.toLowerCase() === 'r') {
      ammo = 12;
      updateHud();
    }
  };
  window.onkeyup = (e) => { keys[e.key.toLowerCase()] = false; };

  canvas.onmousemove = (e) => {
    const rect = canvas.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width - 0.5;
    dir += nx * 0.12;
  };

  canvas.onclick = () => {
    if (ammo <= 0 || hp <= 0) return;
    ammo--;
    muzzle = 4;
    // Hitscan check against enemies near center crosshair
    enemies.forEach((en) => {
      const dx = en.x - px, dy = en.y - py;
      const dist = Math.hypot(dx, dy);
      let angleDiff = Math.atan2(dy, dx) - dir;
      while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
      while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;
      if (Math.abs(angleDiff) < 0.16 && dist < 8) {
        en.hp--;
        if (en.hp <= 0) {
          kills++;
          en.x = 2 + Math.random() * 8;
          en.y = 2 + Math.random() * 6;
          en.hp = 3;
        }
      }
    });
    updateHud();
  };

  function loop() {
    if (document.getElementById('game-modal').classList.contains('hidden')) return;
    const speed = 0.06;
    let nx = px, ny = py;
    if (keys['w'] || keys['arrowup']) { nx += Math.cos(dir) * speed; ny += Math.sin(dir) * speed; }
    if (keys['s'] || keys['arrowdown']) { nx -= Math.cos(dir) * speed; ny -= Math.sin(dir) * speed; }
    if (keys['a']) { nx += Math.sin(dir) * speed; ny -= Math.cos(dir) * speed; }
    if (keys['d']) { nx -= Math.sin(dir) * speed; ny += Math.cos(dir) * speed; }
    if (keys['arrowleft']) dir -= 0.05;
    if (keys['arrowright']) dir += 0.05;
    if (map[Math.floor(py)]?.[Math.floor(nx)] === 0) px = nx;
    if (map[Math.floor(ny)]?.[Math.floor(px)] === 0) py = ny;

    // Sky & Floor
    ctx.fillStyle = '#25150E';
    ctx.fillRect(0, 0, canvas.width, canvas.height / 2);
    ctx.fillStyle = '#3A2218';
    ctx.fillRect(0, canvas.height / 2, canvas.width, canvas.height / 2);

    // 3D Raycasting Walls
    const fov = Math.PI / 3;
    const rays = 120;
    const colW = canvas.width / rays;
    const zBuf = [];
    for (let i = 0; i < rays; i++) {
      const ra = dir - fov / 2 + (i / rays) * fov;
      let dist = 0.1;
      while (dist < 12) {
        const rx = px + Math.cos(ra) * dist;
        const ry = py + Math.sin(ra) * dist;
        if (map[Math.floor(ry)]?.[Math.floor(rx)] === 1) break;
        dist += 0.05;
      }
      const corrDist = dist * Math.cos(ra - dir);
      zBuf[i] = corrDist;
      const wallH = Math.min(canvas.height, canvas.height / corrDist);
      const shade = Math.max(40, Math.floor(212 - corrDist * 18));
      ctx.fillStyle = `rgb(${shade}, ${Math.floor(shade * 0.65)}, ${Math.floor(shade * 0.35)})`;
      ctx.fillRect(i * colW, (canvas.height - wallH) / 2, colW + 1, wallH);
    }

    // Move & Render 3D Enemy Bots
    enemies.forEach((en) => {
      const dx = px - en.x, dy = py - en.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 1.2) {
        en.x += (dx / dist) * 0.015;
        en.y += (dy / dist) * 0.015;
      } else if (Math.random() < 0.02 && hp > 0) {
        hp = Math.max(0, hp - 5);
        updateHud();
      }
      let ang = Math.atan2(en.y - py, en.x - px) - dir;
      while (ang > Math.PI) ang -= Math.PI * 2;
      while (ang < -Math.PI) ang += Math.PI * 2;
      if (Math.abs(ang) < fov / 1.5) {
        const sx = (0.5 + ang / fov) * canvas.width;
        const size = Math.min(180, 140 / dist);
        const rayIdx = Math.floor(sx / colW);
        if (!zBuf[rayIdx] || dist < zBuf[rayIdx]) {
          ctx.font = `${Math.floor(size)}px sans-serif`;
          ctx.textAlign = 'center';
          ctx.fillText('🍪', sx, canvas.height / 2 + size * 0.35);
        }
      }
    });

    // Crosshair & Muzzle Flash
    ctx.strokeStyle = '#FFF8EE';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(canvas.width / 2 - 10, canvas.height / 2);
    ctx.lineTo(canvas.width / 2 + 10, canvas.height / 2);
    ctx.moveTo(canvas.width / 2, canvas.height / 2 - 10);
    ctx.lineTo(canvas.width / 2, canvas.height / 2 + 10);
    ctx.stroke();

    if (muzzle > 0) {
      muzzle--;
      ctx.fillStyle = 'rgba(255, 210, 90, 0.7)';
      ctx.beginPath();
      ctx.arc(canvas.width / 2, canvas.height - 20, 26, 0, Math.PI * 2);
      ctx.fill();
    }

    if (hp <= 0) {
      ctx.fillStyle = 'rgba(0,0,0,0.7)';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#FFF8EE';
      ctx.font = 'bold 28px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`GAME OVER — Kills: ${kills}`, canvas.width / 2, canvas.height / 2);
      return;
    }
    gameAnimId = requestAnimationFrame(loop);
  }
  cancelAnimationFrame(gameAnimId);
  updateHud();
  loop();
}

// Minimal snowfall + ice cream & cookie background animation
setInterval(() => {
  const treats = ['❄️', '❄️', '🍦', '🍨', '🍪'];
  const el = document.createElement('div');
  el.className = 'falling-treat';
  el.textContent = treats[Math.floor(Math.random() * treats.length)];
  el.style.left = Math.random() * 100 + 'vw';
  el.style.fontSize = el.textContent === '❄️' ? '14px' : '18px';
  el.style.opacity = '0.25';
  el.style.animationDuration = 7 + Math.random() * 4 + 's';
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 11500);
}, 2200);

// INIT SESSION
(async () => {
  const { data } = await sb.auth.getSession();
  if (data?.session?.user) {
    await enterApp(data.session.user);
  }
})();
