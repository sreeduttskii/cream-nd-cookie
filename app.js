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
    const label = document.createElement('div');
    label.className = 'channel-section-label';
    label.textContent = 'Encrypted Chats';
    list.appendChild(label);

    State.dms.forEach((dm) => {
      const btn = document.createElement('button');
      btn.className = `channel-item ${State.activeRoomId === dm.id ? 'active' : ''}`;
      btn.innerHTML = `<span>${dm.icon || '🍪'}</span><span>${dm.name}</span>`;
      btn.onclick = () => switchRoom(dm.id);
      list.appendChild(btn);
    });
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
  document.querySelector('.server-rail')?.classList.remove('open');
  document.querySelector('.channel-sidebar')?.classList.remove('open');
  renderSidebar();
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
  let renderedCount = 0;

  for (const m of msgs) {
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
        ${text ? `<div class="msg-text">${escapeHtml(text)}</div>` : ''}
        <div class="msg-actions">
          <button class="msg-act-btn" data-reply="${escapeHtml(text || 'Attachment')}">↩️</button>
          ${reactHtml}
          <button class="msg-act-btn" data-star="${m.id}" title="Save / Star">${starred ? '🌟' : '⭐'}</button>
          ${m.sender_id === State.user.id && text ? `<button class="msg-act-btn" data-edit="${m.id}" title="Edit">✏️</button>` : ''}
          ${m.sender_id === State.user.id ? `<button class="msg-act-btn" data-del="${m.id}" title="Unsend">🗑️</button>` : ''}
        </div>
      </div>
    `;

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
