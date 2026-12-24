(() => {
  'use strict';

  // Free public STUN servers for worldwide NAT traversal ($0 cost)
  const ICE_CONFIG = {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
    ],
  };

  const ROOM_PREFIX = 'framezero-';
  const syncEngine = new window.SyncEngine();

  // Application state
  const state = {
    peer: null,
    myId: null,
    myName: 'Viewer',
    roomCode: null,
    isHost: false,
    hostConn: null,           // Guest -> Host DataConnection
    guestConns: new Map(),    // Host -> Map<peerId, DataConnection>
    peers: new Map(),         // peerId -> { id, name, isHost, rttMs, fileMeta }
    playback: {
      playing: false,
      mediaTime: 0,
      atHostTime: Date.now(),
      seq: 0,
    },
    settings: {
      hostOnly: false,
    },
    localFileMeta: null,
    hostFileMeta: null,
    scheduledTimer: null,
    pingTimer: null,
    driftTimer: null,
    localObjectUrl: null,
    subtitleObjectUrl: null,
    // Voice chat
    voiceActive: false,
    localStream: null,
    voiceCalls: new Map(),
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);
  const el = {
    lobbyView: $('lobbyView'),
    theaterView: $('theaterView'),
    roomHud: $('roomHud'),
    toggleSidebarBtn: $('toggleSidebarBtn'),
    leaveRoomBtn: $('leaveRoomBtn'),
    copyInviteBtn: $('copyInviteBtn'),
    roomCodeDisplay: $('roomCodeDisplay'),
    connDot: $('connDot'),
    rttDisplay: $('rttDisplay'),
    driftDisplay: $('driftDisplay'),
    displayNameInput: $('displayNameInput'),
    createRoomBtn: $('createRoomBtn'),
    joinForm: $('joinForm'),
    joinCodeInput: $('joinCodeInput'),
    lobbyStatus: $('lobbyStatus'),
    videoShell: $('videoShell'),
    video: $('videoPlayer'),
    dropzone: $('dropzone'),
    videoFileInput: $('videoFileInput'),
    subtitleFileInput: $('subtitleFileInput'),
    urlForm: $('urlForm'),
    videoUrlInput: $('videoUrlInput'),
    reactionsLayer: $('reactionsLayer'),
    syncToast: $('syncToast'),
    syncToastText: $('syncToastText'),
    mismatchBanner: $('mismatchBanner'),
    dismissMismatchBtn: $('dismissMismatchBtn'),
    seekBar: $('seekBar'),
    playPauseBtn: $('playPauseBtn'),
    playIcon: $('playIcon'),
    pauseIcon: $('pauseIcon'),
    back10Btn: $('back10Btn'),
    fwd10Btn: $('fwd10Btn'),
    muteBtn: $('muteBtn'),
    volumeBar: $('volumeBar'),
    timeDisplay: $('timeDisplay'),
    resyncBtn: $('resyncBtn'),
    fullscreenBtn: $('fullscreenBtn'),
    loadedFileName: $('loadedFileName'),
    loadedFileHash: $('loadedFileHash'),
    controlModePill: $('controlModePill'),
    voiceBtn: $('voiceBtn'),
    voiceDot: $('voiceDot'),
    voiceLabel: $('voiceLabel'),
    voiceAudioContainer: $('voiceAudioContainer'),
    sidebar: $('sidebar'),
    chatMessages: $('chatMessages'),
    chatForm: $('chatForm'),
    chatInput: $('chatInput'),
    peerCount: $('peerCount'),
    peerList: $('peerList'),
    hostOnlyToggle: $('hostOnlyToggle'),
    telRole: $('telRole'),
    telRtt: $('telRtt'),
    telOffset: $('telOffset'),
    telDrift: $('telDrift'),
    telRate: $('telRate'),
    telMode: $('telMode'),
    calibrateBtn: $('calibrateBtn'),
    clearSubBtn: $('clearSubBtn'),
    subStatus: $('subStatus'),
  };

  // Utils
  function generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = '';
    for (let i = 0; i < 6; i++) {
      out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '00:00';
    const s = Math.floor(sec);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    })[c]);
  }

  function formatBytes(bytes) {
    if (!bytes) return '';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    let val = bytes;
    while (val >= 1024 && i < units.length - 1) {
      val /= 1024;
      i++;
    }
    return `${val.toFixed(i >= 2 ? 2 : 0)} ${units[i]}`;
  }

  function showToast(msg, durationMs = 2000) {
    el.syncToastText.textContent = msg;
    el.syncToast.hidden = false;
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => {
      el.syncToast.hidden = true;
    }, durationMs);
  }

  function setLobbyStatus(msg, isError = false) {
    el.lobbyStatus.textContent = msg;
    el.lobbyStatus.style.color = isError ? 'var(--red)' : 'var(--cyan)';
  }

  function appendChat(author, text, isSystem = false) {
    const div = document.createElement('div');
    div.className = `chat-msg${isSystem ? ' system' : ''}`;
    if (isSystem) {
      div.textContent = text;
    } else {
      const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      div.innerHTML = `<div class="author"><span>${escapeHtml(author)}</span><span class="time">${timeStr}</span></div><div>${escapeHtml(text)}</div>`;
    }
    el.chatMessages.appendChild(div);
    el.chatMessages.scrollTop = el.chatMessages.scrollHeight;
  }

  function spawnReaction(emoji) {
    const span = document.createElement('span');
    span.className = 'floating-emoji';
    span.textContent = emoji;
    span.style.left = `${12 + Math.random() * 76}%`;
    el.reactionsLayer.appendChild(span);
    setTimeout(() => span.remove(), 2300);
  }

  function canControlPlayback() {
    return state.isHost || !state.settings.hostOnly;
  }

  // Compute fast partial SHA-256 hash (first 1MB + last 1MB + total file size)
  async function fingerprintFile(file) {
    const chunkSize = 1024 * 1024;
    const head = await file.slice(0, Math.min(chunkSize, file.size)).arrayBuffer();
    const tailStart = Math.max(0, file.size - chunkSize);
    const tail = file.size > chunkSize ? await file.slice(tailStart, file.size).arrayBuffer() : new ArrayBuffer(0);
    const combined = new Uint8Array(head.byteLength + tail.byteLength + 16);
    combined.set(new Uint8Array(head), 0);
    combined.set(new Uint8Array(tail), head.byteLength);
    new DataView(combined.buffer).setFloat64(head.byteLength + tail.byteLength, file.size);

    let hashHex = '';
    if (window.crypto?.subtle) {
      const digest = await crypto.subtle.digest('SHA-256', combined);
      hashHex = Array.from(new Uint8Array(digest))
        .slice(0, 6)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } else {
      hashHex = `${file.size.toString(16)}`;
    }
    return hashHex;
  }

  // Subtitle converter (.srt -> WebVTT)
  function srtToVtt(srtText) {
    const normalized = srtText.replace(/\r+/g, '').trim();
    const vttBody = normalized.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
    return `WEBVTT\n\n${vttBody}\n`;
  }

  // UI updates
  function enterTheater() {
    el.lobbyView.hidden = true;
    el.theaterView.hidden = false;
    el.roomHud.hidden = false;
    el.toggleSidebarBtn.hidden = false;
    el.leaveRoomBtn.hidden = false;
    el.roomCodeDisplay.textContent = state.roomCode;
    el.telRole.textContent = state.isHost ? 'Host' : 'Viewer';
    el.hostOnlyToggle.disabled = !state.isHost;
    updateControlModeUI();
    renderPeers();

    const newUrl = new URL(window.location.href);
    newUrl.searchParams.set('room', state.roomCode);
    window.history.replaceState({}, '', newUrl.toString());
  }

  function updateControlModeUI() {
    el.hostOnlyToggle.checked = state.settings.hostOnly;
    el.controlModePill.textContent = state.settings.hostOnly ? 'Host controls' : 'Everyone controls';
  }

  function renderPeers() {
    const list = Array.from(state.peers.values());
    el.peerCount.textContent = String(Math.max(1, list.length));
    el.peerList.innerHTML = '';

    list.forEach((p) => {
      const card = document.createElement('div');
      card.className = 'peer-card';
      const isMe = p.id === state.myId;
      const rttLabel = p.isHost ? 'HOST' : `${Math.round(p.rttMs || 0)} ms`;
      const fileLabel = p.fileMeta ? `${p.fileMeta.hash || 'url'} · ${formatBytes(p.fileMeta.size)}` : 'No file yet';
      card.innerHTML = `
        <div>
          <div class="peer-name">
            <span>${escapeHtml(p.name)}${isMe ? ' (You)' : ''}</span>
            ${p.isHost ? '<span class="peer-role">Host</span>' : ''}
          </div>
          <div class="peer-sub">${escapeHtml(fileLabel)}</div>
        </div>
        <div class="peer-rtt">${escapeHtml(rttLabel)}</div>
      `;
      el.peerList.appendChild(card);
    });
  }

  function updateTelemetryUI() {
    const rtt = state.isHost ? 0 : Math.round(syncEngine.rttMs);
    const drift = Math.round(syncEngine.lastDriftMs);
    const offset = state.isHost ? 0 : Math.round(syncEngine.offsetMs);

    el.rttDisplay.textContent = state.isHost ? 'HOST' : `${rtt} ms RTT`;
    el.driftDisplay.textContent = `${drift >= 0 ? '+' : ''}${drift} ms drift`;
    el.telRtt.textContent = state.isHost ? '0 ms (Host)' : `${rtt} ms`;
    el.telOffset.textContent = `${offset >= 0 ? '+' : ''}${offset} ms`;
    el.telDrift.textContent = `${drift >= 0 ? '+' : ''}${drift} ms`;
    el.telRate.textContent = `${el.video.playbackRate.toFixed(3)}x`;
    el.telMode.textContent = syncEngine.driftMode;
  }

  function updatePlayButton() {
    const isPlaying = !el.video.paused && !el.video.ended;
    el.playIcon.hidden = isPlaying;
    el.pauseIcon.hidden = !isPlaying;
  }

  function checkFileMismatch() {
    if (state.isHost || !state.localFileMeta || !state.hostFileMeta) {
      el.mismatchBanner.hidden = true;
      return;
    }
    const local = state.localFileMeta;
    const host = state.hostFileMeta;
    const sizeMismatch = local.size && host.size && local.size !== host.size;
    const hashMismatch = local.hash && host.hash && local.hash !== host.hash;
    el.mismatchBanner.hidden = !(sizeMismatch || hashMismatch);
  }

  // Networking helpers
  function sendToHost(msg) {
    if (state.hostConn && state.hostConn.open) {
      state.hostConn.send(msg);
    }
  }

  function broadcastFromHost(msg, excludeId = null) {
    state.guestConns.forEach((conn, peerId) => {
      if (peerId !== excludeId && conn.open) {
        conn.send(msg);
      }
    });
  }

  function broadcastPeersList() {
    if (!state.isHost) return;
    const list = Array.from(state.peers.values());
    broadcastFromHost({ type: 'peers', peers: list });
    renderPeers();
  }

  function maxGuestRtt() {
    let max = 0;
    state.peers.forEach((p) => {
      if (!p.isHost && (p.rttMs || 0) > max) max = p.rttMs;
    });
    return max;
  }

  // Host commits an authoritative playback change with scheduled start compensation
  function hostCommitPlayback(playing, mediaTime) {
    const delayMs = playing ? syncEngine.computeScheduledStartDelayMs(maxGuestRtt()) : 0;
    const atHostTime = Date.now() + delayMs;
    state.playback = {
      playing,
      mediaTime: Math.max(0, mediaTime),
      atHostTime,
      seq: state.playback.seq + 1,
    };

    broadcastFromHost({ type: 'state', state: state.playback });
    applyPlaybackState(state.playback);
  }

  function applyPlaybackState(nextState) {
    state.playback = nextState;
    clearTimeout(state.scheduledTimer);

    if (!el.video.src) return;

    const nowHost = syncEngine.hostNow(state.isHost);
    const delayMs = nextState.atHostTime - nowHost;

    if (!nextState.playing) {
      el.video.pause();
      el.video.playbackRate = 1;
      if (Math.abs(el.video.currentTime - nextState.mediaTime) > 0.08) {
        el.video.currentTime = nextState.mediaTime;
      }
      updatePlayButton();
      return;
    }

    if (delayMs > 40) {
      el.video.pause();
      el.video.currentTime = nextState.mediaTime;
      showToast(`Starting in ${Math.round(delayMs)} ms...`, Math.max(600, delayMs));
      state.scheduledTimer = setTimeout(() => {
        el.video.currentTime = nextState.mediaTime;
        el.video.playbackRate = 1;
        el.video.play().catch(() => {
          showToast('Click video once to allow autoplay', 3000);
        });
        updatePlayButton();
      }, delayMs);
    } else {
      const target = syncEngine.computeTargetTime(nextState, state.isHost);
      if (Math.abs(el.video.currentTime - target) > 0.35) {
        el.video.currentTime = target;
      }
      el.video.play().catch(() => {
        showToast('Click video once to allow autoplay', 3000);
      });
      updatePlayButton();
    }
  }

  function requestPlaybackChange(playing, mediaTime) {
    if (!canControlPlayback()) {
      showToast('Host-only controls enabled');
      return;
    }
    if (state.isHost) {
      hostCommitPlayback(playing, mediaTime);
    } else {
      sendToHost({ type: 'control-request', playing, mediaTime });
    }
  }

  // NTP ping loop (guests -> host)
  function sendPing() {
    if (state.isHost || !state.hostConn || !state.hostConn.open) return;
    sendToHost({ type: 'ping', t0: Date.now() });
  }

  function runCalibrationBurst() {
    if (state.isHost) {
      showToast('You are the clock host');
      return;
    }
    for (let i = 0; i < 5; i++) {
      setTimeout(sendPing, i * 160);
    }
    showToast('Calibrating clock sync...');
  }

  function startTimers() {
    stopTimers();
    if (!state.isHost) {
      runCalibrationBurst();
      state.pingTimer = setInterval(sendPing, 2500);
    }
    state.driftTimer = setInterval(() => {
      if (!state.isHost && el.video.src && state.playback) {
        syncEngine.applyDriftCorrection(el.video, state.playback, false);
      } else if (state.isHost) {
        syncEngine.driftMode = el.video.paused ? 'Paused' : 'Host Clock';
        syncEngine.lastDriftMs = 0;
      }
      updateTelemetryUI();
    }, 600);
  }

  function stopTimers() {
    clearInterval(state.pingTimer);
    clearInterval(state.driftTimer);
    clearTimeout(state.scheduledTimer);
  }

  // Message handling
  function handleHostMessage(fromId, msg) {
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case 'hello': {
        state.peers.set(fromId, {
          id: fromId,
          name: String(msg.name || 'Viewer').slice(0, 24),
          isHost: false,
          rttMs: 0,
          fileMeta: msg.fileMeta || null,
        });
        const conn = state.guestConns.get(fromId);
        if (conn && conn.open) {
          conn.send({
            type: 'welcome',
            state: state.playback,
            settings: state.settings,
            hostFileMeta: state.hostFileMeta,
          });
        }
        broadcastPeersList();
        appendChat('', `${msg.name || 'Viewer'} joined the room`, true);
        broadcastFromHost({ type: 'system', text: `${msg.name || 'Viewer'} joined the room` }, fromId);
        break;
      }
      case 'ping': {
        const t1 = Date.now();
        const conn = state.guestConns.get(fromId);
        if (conn && conn.open) {
          conn.send({ type: 'pong', t0: msg.t0, t1, t2: Date.now() });
        }
        break;
      }
      case 'rtt-report': {
        const p = state.peers.get(fromId);
        if (p) {
          p.rttMs = Number(msg.rttMs) || 0;
          broadcastPeersList();
        }
        break;
      }
      case 'file-meta': {
        const p = state.peers.get(fromId);
        if (p) {
          p.fileMeta = msg.fileMeta;
          broadcastPeersList();
        }
        break;
      }
      case 'control-request': {
        if (!state.settings.hostOnly) {
          hostCommitPlayback(Boolean(msg.playing), Number(msg.mediaTime) || 0);
        }
        break;
      }
      case 'chat': {
        const sender = state.peers.get(fromId)?.name || 'Viewer';
        const text = String(msg.text || '').slice(0, 400);
        if (!text) return;
        appendChat(sender, text);
        broadcastFromHost({ type: 'chat', author: sender, text }, fromId);
        break;
      }
      case 'reaction': {
        const emoji = String(msg.emoji || '').slice(0, 4);
        if (!emoji) return;
        spawnReaction(emoji);
        broadcastFromHost({ type: 'reaction', emoji }, fromId);
        break;
      }
      case 'resync-request': {
        const conn = state.guestConns.get(fromId);
        if (conn && conn.open) {
          const currentMedia = state.playback.playing
            ? syncEngine.computeTargetTime(state.playback, true)
            : state.playback.mediaTime;
          conn.send({
            type: 'state',
            state: {
              ...state.playback,
              mediaTime: currentMedia,
              atHostTime: Date.now(),
            },
          });
        }
        break;
      }
      default:
        break;
    }
  }

  function handleGuestMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case 'welcome': {
        state.settings = msg.settings || state.settings;
        state.hostFileMeta = msg.hostFileMeta || null;
        updateControlModeUI();
        applyPlaybackState(msg.state);
        checkFileMismatch();
        startTimers();
        break;
      }
      case 'pong': {
        const t3 = Date.now();
        syncEngine.recordSample(msg.t0, msg.t1, msg.t2, t3);
        updateTelemetryUI();
        sendToHost({ type: 'rtt-report', rttMs: syncEngine.rttMs });
        break;
      }
      case 'state': {
        applyPlaybackState(msg.state);
        break;
      }
      case 'peers': {
        state.peers.clear();
        (msg.peers || []).forEach((p) => state.peers.set(p.id, p));
        renderPeers();
        break;
      }
      case 'settings': {
        state.settings = msg.settings || state.settings;
        updateControlModeUI();
        showToast(state.settings.hostOnly ? 'Host-only controls enabled' : 'Everyone can control playback');
        break;
      }
      case 'host-file-meta': {
        state.hostFileMeta = msg.fileMeta || null;
        checkFileMismatch();
        break;
      }
      case 'chat': {
        appendChat(msg.author || 'Viewer', msg.text || '');
        break;
      }
      case 'system': {
        appendChat('', msg.text || '', true);
        break;
      }
      case 'reaction': {
        spawnReaction(msg.emoji || '🔥');
        break;
      }
      default:
        break;
    }
  }

  // Create or join room
  function initVoiceCallHandler(peer) {
    peer.on('call', (call) => {
      if (state.localStream) {
        call.answer(state.localStream);
      } else {
        call.answer();
      }
      attachRemoteAudio(call);
    });
  }

  function attachRemoteAudio(call) {
    state.voiceCalls.set(call.peer, call);
    call.on('stream', (remoteStream) => {
      let audio = document.getElementById(`audio-${call.peer}`);
      if (!audio) {
        audio = document.createElement('audio');
        audio.id = `audio-${call.peer}`;
        audio.autoplay = true;
        el.voiceAudioContainer.appendChild(audio);
      }
      audio.srcObject = remoteStream;
    });
    call.on('close', () => {
      const audio = document.getElementById(`audio-${call.peer}`);
      if (audio) audio.remove();
      state.voiceCalls.delete(call.peer);
    });
  }

  function createRoom() {
    if (typeof window.Peer === 'undefined') {
      setLobbyStatus('PeerJS failed to load. Check your internet connection.', true);
      return;
    }
    state.myName = el.displayNameInput.value.trim() || 'Host';
    state.roomCode = generateRoomCode();
    state.isHost = true;
    const hostPeerId = `${ROOM_PREFIX}${state.roomCode.toLowerCase()}`;

    el.createRoomBtn.disabled = true;
    setLobbyStatus(`Creating worldwide room ${state.roomCode}...`);

    const peer = new window.Peer(hostPeerId, { config: ICE_CONFIG });
    state.peer = peer;

    peer.on('open', (id) => {
      state.myId = id;
      state.peers.set(id, {
        id,
        name: state.myName,
        isHost: true,
        rttMs: 0,
        fileMeta: state.localFileMeta,
      });
      el.connDot.className = 'dot dot-live';
      enterTheater();
      appendChat('', `Room ${state.roomCode} created. Share the link with anyone worldwide.`, true);
      startTimers();
    });

    peer.on('connection', (conn) => {
      state.guestConns.set(conn.peer, conn);
      conn.on('data', (data) => handleHostMessage(conn.peer, data));
      conn.on('close', () => {
        const leaving = state.peers.get(conn.peer);
        state.guestConns.delete(conn.peer);
        state.peers.delete(conn.peer);
        broadcastPeersList();
        if (leaving) {
          appendChat('', `${leaving.name} left the room`, true);
          broadcastFromHost({ type: 'system', text: `${leaving.name} left the room` });
        }
      });
    });

    initVoiceCallHandler(peer);

    peer.on('error', (err) => {
      console.error('Peer error:', err);
      setLobbyStatus(`Connection error: ${err.type || err.message}`, true);
      el.createRoomBtn.disabled = false;
    });
  }

  function joinRoom(rawCode) {
    if (typeof window.Peer === 'undefined') {
      setLobbyStatus('PeerJS failed to load. Check your internet connection.', true);
      return;
    }
    const code = rawCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length < 4) {
      setLobbyStatus('Please enter a valid room code.', true);
      return;
    }
    state.myName = el.displayNameInput.value.trim() || 'Viewer';
    state.roomCode = code;
    state.isHost = false;

    setLobbyStatus(`Connecting to worldwide room ${code}...`);
    const peer = new window.Peer({ config: ICE_CONFIG });
    state.peer = peer;

    peer.on('open', (id) => {
      state.myId = id;
      const hostPeerId = `${ROOM_PREFIX}${code.toLowerCase()}`;
      const conn = peer.connect(hostPeerId, { reliable: true, serialization: 'json' });
      state.hostConn = conn;

      conn.on('open', () => {
        el.connDot.className = 'dot dot-live';
        enterTheater();
        conn.send({
          type: 'hello',
          name: state.myName,
          fileMeta: state.localFileMeta,
        });
        appendChat('', `Connected to room ${code} via direct WebRTC.`, true);
      });

      conn.on('data', handleGuestMessage);

      conn.on('close', () => {
        el.connDot.className = 'dot dot-err';
        appendChat('', 'Disconnected from host.', true);
        stopTimers();
      });

      conn.on('error', (err) => {
        console.error('DataChannel error:', err);
        setLobbyStatus('Could not reach host room. Check the room code.', true);
      });
    });

    initVoiceCallHandler(peer);

    peer.on('error', (err) => {
      console.error('Peer error:', err);
      if (err.type === 'peer-unavailable') {
        setLobbyStatus(`Room "${code}" not found or host is offline.`, true);
      } else {
        setLobbyStatus(`Connection error: ${err.type || err.message}`, true);
      }
    });
  }

  function leaveRoom() {
    stopTimers();
    if (state.localStream) {
      state.localStream.getTracks().forEach((t) => t.stop());
      state.localStream = null;
      state.voiceActive = false;
    }
    state.voiceCalls.forEach((c) => c.close());
    state.voiceCalls.clear();
    if (state.peer) {
      state.peer.destroy();
      state.peer = null;
    }
    state.hostConn = null;
    state.guestConns.clear();
    state.peers.clear();
    syncEngine.reset();
    el.createRoomBtn.disabled = false;
    el.theaterView.hidden = true;
    el.roomHud.hidden = true;
    el.toggleSidebarBtn.hidden = true;
    el.leaveRoomBtn.hidden = true;
    el.lobbyView.hidden = false;
    el.chatMessages.innerHTML = '';
    setLobbyStatus('');
  }

  // Video loading
  async function loadLocalVideoFile(file) {
    if (!file) return;
    if (state.localObjectUrl) URL.revokeObjectURL(state.localObjectUrl);
    state.localObjectUrl = URL.createObjectURL(file);
    el.video.src = state.localObjectUrl;
    el.dropzone.hidden = true;
    el.loadedFileName.textContent = file.name;
    el.loadedFileHash.textContent = 'Hashing...';

    const hash = await fingerprintFile(file);
    state.localFileMeta = { name: file.name, size: file.size, hash };
    el.loadedFileHash.textContent = `${formatBytes(file.size)} · #${hash}`;

    const me = state.peers.get(state.myId);
    if (me) me.fileMeta = state.localFileMeta;

    if (state.isHost) {
      state.hostFileMeta = state.localFileMeta;
      broadcastFromHost({ type: 'host-file-meta', fileMeta: state.hostFileMeta });
      broadcastPeersList();
    } else {
      sendToHost({ type: 'file-meta', fileMeta: state.localFileMeta });
      checkFileMismatch();
    }

    el.video.addEventListener('loadedmetadata', () => {
      if (!state.isHost && state.playback) {
        applyPlaybackState(state.playback);
      }
      updatePlayButton();
    }, { once: true });

    showToast('Loaded losslessly (0 upload)');
  }

  function loadVideoUrl(url) {
    if (!url) return;
    el.video.src = url;
    el.dropzone.hidden = true;
    el.loadedFileName.textContent = url.split('/').pop() || url;
    el.loadedFileHash.textContent = 'Direct URL';
    state.localFileMeta = { name: el.loadedFileName.textContent, size: 0, hash: 'url' };
    if (state.isHost) {
      state.hostFileMeta = state.localFileMeta;
      broadcastFromHost({ type: 'host-file-meta', fileMeta: state.hostFileMeta });
      broadcastPeersList();
    } else {
      sendToHost({ type: 'file-meta', fileMeta: state.localFileMeta });
    }
  }

  async function loadSubtitleFile(file) {
    if (!file) return;
    const raw = await file.text();
    const isSrt = file.name.toLowerCase().endsWith('.srt');
    const vtt = isSrt ? srtToVtt(raw) : raw;

    el.video.querySelectorAll('track').forEach((t) => t.remove());
    if (state.subtitleObjectUrl) URL.revokeObjectURL(state.subtitleObjectUrl);

    const blob = new Blob([vtt], { type: 'text/vtt' });
    state.subtitleObjectUrl = URL.createObjectURL(blob);

    const track = document.createElement('track');
    track.kind = 'subtitles';
    track.label = file.name;
    track.srclang = 'en';
    track.src = state.subtitleObjectUrl;
    track.default = true;
    el.video.appendChild(track);
    el.subStatus.textContent = `Loaded: ${file.name}`;
    el.clearSubBtn.hidden = false;
    showToast(`Subtitles loaded: ${file.name}`);
  }

  // Voice chat toggle
  async function toggleVoice() {
    if (state.voiceActive) {
      if (state.localStream) {
        state.localStream.getTracks().forEach((t) => t.stop());
        state.localStream = null;
      }
      state.voiceCalls.forEach((c) => c.close());
      state.voiceCalls.clear();
      state.voiceActive = false;
      el.voiceDot.className = 'dot';
      el.voiceLabel.textContent = 'Join Voice';
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      state.localStream = stream;
      state.voiceActive = true;
      el.voiceDot.className = 'dot dot-live';
      el.voiceLabel.textContent = 'Leave Voice';

      // Call connected peers
      if (state.isHost) {
        state.guestConns.forEach((_, peerId) => {
          const call = state.peer.call(peerId, stream);
          if (call) attachRemoteAudio(call);
        });
      } else if (state.hostConn) {
        const call = state.peer.call(state.hostConn.peer, stream);
        if (call) attachRemoteAudio(call);
      }
      showToast('Voice chat active');
    } catch (err) {
      console.error('Voice error:', err);
      showToast('Microphone permission denied');
    }
  }

  // Event bindings
  el.createRoomBtn.addEventListener('click', createRoom);
  el.joinForm.addEventListener('submit', (e) => {
    e.preventDefault();
    joinRoom(el.joinCodeInput.value);
  });
  el.leaveRoomBtn.addEventListener('click', leaveRoom);

  el.copyInviteBtn.addEventListener('click', async () => {
    const invite = `${window.location.origin}${window.location.pathname}?room=${state.roomCode}`;
    try {
      await navigator.clipboard.writeText(invite);
      showToast('Invite link copied!');
    } catch {
      showToast(`Room code: ${state.roomCode}`);
    }
  });

  el.toggleSidebarBtn.addEventListener('click', () => {
    el.theaterView.classList.toggle('sidebar-collapsed');
  });

  // Tabs
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      tab.classList.add('active');
      const panel = $(`tab-${tab.dataset.tab}`);
      if (panel) panel.classList.add('active');
    });
  });

  // File & URL loading
  el.videoFileInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) loadLocalVideoFile(file);
  });

  el.subtitleFileInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) loadSubtitleFile(file);
  });

  el.clearSubBtn.addEventListener('click', () => {
    el.video.querySelectorAll('track').forEach((t) => t.remove());
    el.subStatus.textContent = 'No subtitles loaded.';
    el.clearSubBtn.hidden = true;
  });

  el.urlForm.addEventListener('submit', (e) => {
    e.preventDefault();
    loadVideoUrl(el.videoUrlInput.value.trim());
  });

  // Drag and drop on video shell
  ['dragenter', 'dragover'].forEach((evt) => {
    el.videoShell.addEventListener(evt, (e) => {
      e.preventDefault();
      el.videoShell.classList.add('dragover');
    });
  });
  ['dragleave', 'drop'].forEach((evt) => {
    el.videoShell.addEventListener(evt, (e) => {
      e.preventDefault();
      el.videoShell.classList.remove('dragover');
    });
  });
  el.videoShell.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    if (file.name.toLowerCase().endsWith('.srt') || file.name.toLowerCase().endsWith('.vtt')) {
      loadSubtitleFile(file);
    } else {
      loadLocalVideoFile(file);
    }
  });

  // Playback controls
  el.playPauseBtn.addEventListener('click', () => {
    if (!el.video.src) return;
    const willPlay = el.video.paused || el.video.ended;
    requestPlaybackChange(willPlay, el.video.currentTime);
  });

  el.video.addEventListener('click', () => {
    if (!el.video.src) return;
    const willPlay = el.video.paused || el.video.ended;
    requestPlaybackChange(willPlay, el.video.currentTime);
  });

  el.back10Btn.addEventListener('click', () => {
    if (!el.video.src) return;
    requestPlaybackChange(!el.video.paused, Math.max(0, el.video.currentTime - 10));
  });

  el.fwd10Btn.addEventListener('click', () => {
    if (!el.video.src) return;
    const dur = el.video.duration || el.video.currentTime + 10;
    requestPlaybackChange(!el.video.paused, Math.min(dur, el.video.currentTime + 10));
  });

  let isSeeking = false;
  el.seekBar.addEventListener('input', () => { isSeeking = true; });
  el.seekBar.addEventListener('change', () => {
    isSeeking = false;
    if (!el.video.src || !el.video.duration) return;
    const targetTime = (el.seekBar.value / 1000) * el.video.duration;
    requestPlaybackChange(!el.video.paused, targetTime);
  });

  el.video.addEventListener('timeupdate', () => {
    const cur = el.video.currentTime;
    const dur = el.video.duration || 0;
    el.timeDisplay.textContent = `${formatTime(cur)} / ${formatTime(dur)}`;
    if (!isSeeking && dur > 0) {
      el.seekBar.value = String(Math.round((cur / dur) * 1000));
    }
    updatePlayButton();
  });

  el.volumeBar.addEventListener('input', () => {
    el.video.volume = Number(el.volumeBar.value);
    el.video.muted = el.video.volume === 0;
  });

  el.muteBtn.addEventListener('click', () => {
    el.video.muted = !el.video.muted;
    el.volumeBar.value = el.video.muted ? '0' : String(el.video.volume || 1);
  });

  el.resyncBtn.addEventListener('click', () => {
    if (state.isHost) {
      hostCommitPlayback(!el.video.paused, el.video.currentTime);
      showToast('Broadcasted sync to all viewers');
    } else {
      sendToHost({ type: 'resync-request' });
      runCalibrationBurst();
    }
  });

  el.fullscreenBtn.addEventListener('click', () => {
    if (document.fullscreenElement) {
      document.exitFullscreen();
    } else {
      el.videoShell.requestFullscreen?.();
    }
  });

  el.dismissMismatchBtn.addEventListener('click', () => {
    el.mismatchBanner.hidden = true;
  });

  // Reactions
  document.querySelectorAll('.reaction-trigger').forEach((btn) => {
    btn.addEventListener('click', () => {
      const emoji = btn.dataset.emoji;
      spawnReaction(emoji);
      if (state.isHost) {
        broadcastFromHost({ type: 'reaction', emoji });
      } else {
        sendToHost({ type: 'reaction', emoji });
      }
    });
  });

  // Chat
  el.chatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = el.chatInput.value.trim();
    if (!text) return;
    el.chatInput.value = '';
    appendChat(state.myName, text);
    if (state.isHost) {
      broadcastFromHost({ type: 'chat', author: state.myName, text });
    } else {
      sendToHost({ type: 'chat', text });
    }
  });

  // Settings
  el.hostOnlyToggle.addEventListener('change', () => {
    if (!state.isHost) return;
    state.settings.hostOnly = el.hostOnlyToggle.checked;
    updateControlModeUI();
    broadcastFromHost({ type: 'settings', settings: state.settings });
  });

  el.calibrateBtn.addEventListener('click', runCalibrationBurst);
  el.voiceBtn.addEventListener('click', toggleVoice);

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (el.theaterView.hidden) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

    if (e.code === 'Space') {
      e.preventDefault();
      if (el.video.src) requestPlaybackChange(el.video.paused || el.video.ended, el.video.currentTime);
    } else if (e.code === 'ArrowLeft') {
      e.preventDefault();
      if (el.video.src) requestPlaybackChange(!el.video.paused, Math.max(0, el.video.currentTime - 5));
    } else if (e.code === 'ArrowRight') {
      e.preventDefault();
      if (el.video.src) requestPlaybackChange(!el.video.paused, Math.min(el.video.duration || 0, el.video.currentTime + 5));
    } else if (e.key.toLowerCase() === 'm') {
      el.muteBtn.click();
    } else if (e.key.toLowerCase() === 'f') {
      el.fullscreenBtn.click();
    }
  });

  // Auto-fill room code from URL (?room=XXXXXX)
  const params = new URLSearchParams(window.location.search);
  const urlRoom = params.get('room');
  if (urlRoom) {
    el.joinCodeInput.value = urlRoom.toUpperCase();
    setLobbyStatus(`Ready to join room ${urlRoom.toUpperCase()}. Enter your name and click Join Room.`);
  }
})();
