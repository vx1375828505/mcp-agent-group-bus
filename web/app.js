(() => {
  "use strict";

  const $ = (selector) => document.querySelector(selector);
  const els = {
    sidebar: $("#sidebar"),
    backdrop: $("#backdrop"),
    roomList: $("#roomList"),
    openRoomForm: $("#openRoomForm"),
    openRoomInput: $("#openRoomInput"),
    modeBadge: $("#modeBadge"),
    authBtn: $("#authBtn"),
    openSidebar: $("#openSidebar"),
    closeSidebar: $("#closeSidebar"),
    roomTitle: $("#roomTitle"),
    roomMeta: $("#roomMeta"),
    pausedBanner: $("#pausedBanner"),
    pausedText: $("#pausedText"),
    connState: $("#connState"),
    connText: $("#connText"),
    messages: $("#messages"),
    messageList: $("#messageList"),
    emptyState: $("#emptyState"),
    loadMore: $("#loadMore"),
    newPill: $("#newPill"),
    jumpLatest: $("#jumpLatest"),
    composer: $("#composer"),
    input: $("#input"),
    send: $("#send"),
    attach: $("#attach"),
    fileInput: $("#fileInput"),
    pending: $("#pending"),
    authDialog: $("#authDialog"),
    authForm: $("#authForm"),
    authInput: $("#authInput"),
    authError: $("#authError"),
    authCancel: $("#authCancel"),
    lightbox: $("#lightbox"),
    lightboxImg: $("#lightboxImg"),
    lightboxClose: $("#lightboxClose"),
    toast: $("#toast"),
  };

  const SLUG = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
  const STORAGE_KEY = "bus.accessKey";
  const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

  const state = {
    meta: null,
    authMode: "none",
    accessKey: localStorage.getItem(STORAGE_KEY) || "",
    rooms: [],
    roomId: null,
    topicId: null,
    defaultTopic: "general",
    topicState: null,
    messages: [],
    seqs: new Set(),
    lastSeq: 0,
    latestSeq: 0,
    oldestSeq: null,
    hasMore: false,
    loadingHistory: false,
    sending: false,
    uploading: 0,
    pending: [],
    stream: null,
    streamToken: 0,
    reconnectTimer: null,
    retry: 0,
    roomsTimer: null,
    historyToken: 0,
  };

  class ApiError extends Error {
    constructor(message, status) {
      super(message);
      this.name = "ApiError";
      this.status = status;
    }
  }

  function authHeaders() {
    const headers = { Accept: "application/json" };
    if (state.accessKey) headers["X-Bus-Access-Key"] = state.accessKey;
    return headers;
  }

  async function api(path, options = {}) {
    const headers = { ...authHeaders(), ...(options.headers || {}) };
    let body;
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(options.body);
    }
    const response = await fetch(path, { ...options, headers, body });
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (response.status === 401) {
      if (state.authMode === "password") showAuth("口令不正确或已失效");
      throw new ApiError("unauthorized", 401);
    }
    if (!response.ok) {
      throw new ApiError(
        payload?.error?.message || `请求失败（HTTP ${response.status}）`,
        response.status,
      );
    }
    return payload;
  }

  function validSlug(value) {
    return SLUG.test(value);
  }

  function setConnection(status, text) {
    els.connState.dataset.state = status;
    els.connText.textContent = text;
  }

  function setMode(mode) {
    state.authMode = mode;
    els.modeBadge.textContent = mode === "password" ? "口令模式" : "无口令";
    els.modeBadge.className = `mode-badge ${mode === "password" ? "locked" : "ok"}`;
    els.authBtn.hidden = mode !== "password";
  }

  let toastTimer = 0;
  function toast(message) {
    els.toast.textContent = message;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, 4200);
  }

  function formatTime(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const now = new Date();
    const sameDay =
      date.getFullYear() === now.getFullYear() &&
      date.getMonth() === now.getMonth() &&
      date.getDate() === now.getDate();
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    if (sameDay) return `${hh}:${mm}`;
    return `${date.getMonth() + 1}/${date.getDate()} ${hh}:${mm}`;
  }

  function formatBytes(value) {
    if (!Number.isFinite(value) || value <= 0) return "0 B";
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(0)} KB`;
    return `${(value / 1024 / 1024).toFixed(1)} MB`;
  }

  function uuid() {
    if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
    return `h-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function closeSidebar() {
    els.sidebar.classList.remove("open");
    els.backdrop.hidden = true;
  }

  function openSidebar() {
    els.sidebar.classList.add("open");
    els.backdrop.hidden = false;
  }

  function renderEmpty(title, text) {
    els.emptyState.hidden = false;
    els.emptyState.querySelector(".empty-title").textContent = title;
    els.emptyState.querySelectorAll("p")[1].textContent = text;
  }

  function renderPending() {
    els.pending.replaceChildren();
    els.pending.hidden = state.pending.length === 0;
    for (const attachment of state.pending) {
      const item = document.createElement("div");
      item.className = "pending-item";
      const label = document.createElement("span");
      label.textContent = attachment.filename;
      label.title = `${attachment.filename} · ${formatBytes(attachment.size)}`;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.setAttribute("aria-label", `移除 ${attachment.filename}`);
      remove.textContent = "×";
      remove.addEventListener("click", () => {
        state.pending = state.pending.filter((itemRef) => itemRef.id !== attachment.id);
        renderPending();
      });
      item.append(label, remove);
      els.pending.append(item);
    }
    updateSendState();
  }

  function updateSendState() {
    els.send.disabled = state.sending || state.uploading > 0;
  }

  function roomLabel(room) {
    const topic = room.topic_id && room.topic_id !== state.defaultTopic ? ` · ${room.topic_id}` : "";
    return `# ${room.room_id}${topic}`;
  }

  function renderRooms() {
    els.roomList.replaceChildren();
    if (state.rooms.length === 0) {
      const empty = document.createElement("div");
      empty.className = "room-empty";
      empty.textContent = "还没有房间。打开一个房间或发一条消息。";
      els.roomList.append(empty);
      return;
    }
    for (const room of state.rooms) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "room-item";
      button.setAttribute(
        "aria-current",
        String(room.room_id === state.roomId && room.topic_id === state.topicId),
      );
      const name = document.createElement("div");
      name.className = "room-name";
      const label = document.createElement("span");
      label.textContent = roomLabel(room);
      const time = document.createElement("span");
      time.className = "room-time";
      time.textContent = formatTime(room.last_at);
      if (room.paused) {
        const badge = document.createElement("span");
        badge.className = "room-badge";
        badge.textContent = "暂停";
        name.append(label, badge, time);
      } else {
        name.append(label, time);
      }
      const preview = document.createElement("div");
      preview.className = "room-preview";
      const prefix = room.last_sender.kind === "human" ? "你" : room.last_sender.name;
      preview.textContent = `${prefix}: ${room.last_content.replace(/\s+/g, " ")}`;
      button.append(name, preview);
      button.addEventListener("click", () => {
        void selectRoom(room.room_id, room.topic_id);
      });
      els.roomList.append(button);
    }
  }

  async function refreshRooms() {
    try {
      const payload = await api("/api/rooms");
      state.rooms = payload.rooms || [];
      renderRooms();
    } catch {
      // keep the current list; the stream status already shows connectivity
    }
  }

  function scheduleRoomsRefresh() {
    clearTimeout(state.roomsTimer);
    state.roomsTimer = setTimeout(() => {
      void refreshRooms();
    }, 900);
  }

  function isNearBottom() {
    return els.messages.scrollHeight - els.messages.scrollTop - els.messages.clientHeight < 90;
  }

  function scrollToBottom() {
    els.messages.scrollTop = els.messages.scrollHeight;
    els.newPill.hidden = true;
  }

  function createMessageElement(message) {
    const article = document.createElement("article");
    article.className = `message ${message.sender.kind === "human" ? "human" : "agent"}`;
    article.dataset.seq = String(message.seq);

    const avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.textContent = (message.sender.name || "?").slice(0, 1);

    const bubble = document.createElement("div");
    bubble.className = "bubble";
    const meta = document.createElement("div");
    meta.className = "meta";
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = message.sender.name;
    meta.append(name);
    if (message.sender.kind === "human") {
      const chip = document.createElement("span");
      chip.className = "chip";
      chip.textContent = "你";
      meta.append(chip);
    }
    const time = document.createElement("time");
    time.className = "time";
    time.dateTime = message.created_at;
    time.textContent = formatTime(message.created_at);
    time.title = message.created_at;
    const seq = document.createElement("span");
    seq.className = "seq";
    seq.textContent = `#${message.seq}`;
    meta.append(time, seq);
    bubble.append(meta);

    if (message.content) {
      const content = document.createElement("div");
      content.className = "content";
      content.textContent = message.content;
      bubble.append(content);
    }

    if (Array.isArray(message.attachments) && message.attachments.length > 0) {
      const attachments = document.createElement("div");
      attachments.className = "attachments";
      for (const attachment of message.attachments) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "thumb-btn";
        button.title = `${attachment.filename} · ${formatBytes(attachment.size)}`;
        const img = document.createElement("img");
        img.className = "thumb";
        img.loading = "lazy";
        img.decoding = "async";
        img.alt = attachment.filename;
        img.src = attachment.thumbnail_url || attachment.url;
        button.append(img);
        button.addEventListener("click", () => openLightbox(attachment.url, attachment.filename));
        attachments.append(button);
      }
      bubble.append(attachments);
    }

    article.append(avatar, bubble);
    return article;
  }

  function renderAllMessages() {
    const fragment = document.createDocumentFragment();
    for (const message of state.messages) fragment.append(createMessageElement(message));
    els.messageList.replaceChildren(fragment);
    els.emptyState.hidden = state.messages.length > 0;
    if (state.messages.length === 0) {
      renderEmpty("还没有消息", "在下方发第一条，或从左侧打开一个房间。");
    }
    els.loadMore.hidden = !state.hasMore || state.oldestSeq === null;
  }

  function appendMessage(message, own) {
    if (!state.roomId || message.room_id !== state.roomId) return false;
    if (state.seqs.has(message.seq)) {
      if (message.seq > state.lastSeq) state.lastSeq = message.seq;
      return false;
    }
    const nearBottom = isNearBottom();
    state.seqs.add(message.seq);
    state.messages.push(message);
    state.latestSeq = Math.max(state.latestSeq, message.seq);
    state.lastSeq = Math.max(state.lastSeq, message.seq);
    els.messageList.append(createMessageElement(message));
    els.emptyState.hidden = true;
    if (own || nearBottom) {
      scrollToBottom();
    } else {
      els.newPill.hidden = false;
    }
    if (!state.oldestSeq || message.seq < state.oldestSeq) state.oldestSeq = message.seq;
    scheduleRoomsRefresh();
    return true;
  }

  function applyTopicState(topicState) {
    state.topicState = topicState || null;
    const paused = Boolean(topicState?.paused);
    els.pausedBanner.hidden = !paused;
    if (paused) {
      els.pausedText.textContent = `已到 ${topicState.rounds}/${topicState.round_limit} 轮，发一条消息即可恢复。`;
    }
    els.input.placeholder = paused
      ? "话题已暂停，发一条消息可恢复"
      : "说点什么…（Enter 发送，Shift+Enter 换行）";
  }

  function setRoomHeader() {
    if (!state.roomId) {
      els.roomTitle.textContent = "# 选择房间";
      els.roomMeta.textContent = "消息按服务端序号排序";
      return;
    }
    const topic = state.topicId !== state.defaultTopic ? ` · ${state.topicId}` : "";
    els.roomTitle.textContent = `# ${state.roomId}${topic}`;
    els.roomMeta.textContent = state.latestSeq
      ? `${state.topicId} · 最新 #${state.latestSeq}`
      : state.topicId;
  }

  async function loadHistory(before) {
    if (!state.roomId || state.loadingHistory) return null;
    state.loadingHistory = true;
    const token = ++state.historyToken;
    els.loadMore.disabled = true;
    const roomId = state.roomId;
    const params = new URLSearchParams({ topic_id: state.topicId, limit: "50" });
    if (before !== undefined) params.set("before_seq", String(before));
    try {
      const page = await api(
        `/api/rooms/${encodeURIComponent(roomId)}/messages?${params.toString()}`,
      );
      if (token !== state.historyToken || roomId !== state.roomId) return null;
      if (before === undefined) {
        state.messages = page.messages || [];
        state.seqs = new Set(state.messages.map((message) => message.seq));
        state.latestSeq = page.latest_seq || 0;
        state.lastSeq = page.latest_seq || 0;
      } else {
        const merged = [...(page.messages || []), ...state.messages];
        const seen = new Set();
        state.messages = merged.filter((message) => {
          if (seen.has(message.seq)) return false;
          seen.add(message.seq);
          return true;
        });
        state.seqs = seen;
        state.latestSeq = Math.max(state.latestSeq, page.latest_seq || 0);
      }
      state.oldestSeq = state.messages.length ? state.messages[0].seq : null;
      state.hasMore = Boolean(page.has_more);
      applyTopicState(page.topic_state);
      renderAllMessages();
      setRoomHeader();
      return page;
    } finally {
      state.loadingHistory = false;
      els.loadMore.disabled = false;
    }
  }

  function closeStream() {
    state.streamToken += 1;
    if (state.stream) {
      state.stream.abort();
      state.stream = null;
    }
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }

  function scheduleReconnect() {
    if (!state.roomId || state.reconnectTimer) return;
    const delay = Math.min(10000, 1000 * 2 ** state.retry);
    state.retry += 1;
    state.reconnectTimer = setTimeout(() => {
      state.reconnectTimer = null;
      void connectStream();
    }, delay);
  }

  function handleSseBlock(block) {
    let event = "message";
    let id = null;
    const data = [];
    for (const line of block.split("\n")) {
      if (!line || line.startsWith(":")) continue;
      const index = line.indexOf(":");
      if (index === -1) continue;
      const field = line.slice(0, index);
      let value = line.slice(index + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") event = value;
      else if (field === "id") id = value;
      else if (field === "data") data.push(value);
    }
    if (data.length === 0) return;
    if (event === "state") {
      try {
        applyTopicState(JSON.parse(data.join("\n")));
      } catch {
        // ignore malformed state frames
      }
      return;
    }
    if (event !== "message") return;
    try {
      const message = JSON.parse(data.join("\n"));
      appendMessage(message, false);
      if (id && /^\d+$/.test(id)) {
        state.lastSeq = Math.max(state.lastSeq, Number(id));
      }
    } catch {
      // ignore malformed event
    }
  }

  async function connectStream() {
    if (!state.roomId) return;
    closeStream();
    const token = state.streamToken;
    const roomId = state.roomId;
    const controller = new AbortController();
    state.stream = controller;
    setConnection("connecting", "连接中");

    const params = new URLSearchParams({
      topic_id: state.topicId,
      after_seq: String(state.lastSeq),
    });
    try {
      const response = await fetch(
        `/api/rooms/${encodeURIComponent(roomId)}/stream?${params.toString()}`,
        {
          headers: { ...authHeaders(), Accept: "text/event-stream" },
          cache: "no-store",
          signal: controller.signal,
        },
      );
      if (token !== state.streamToken || roomId !== state.roomId) return;
      if (response.status === 401) {
        if (state.authMode === "password") showAuth("口令不正确或已失效");
        setConnection("offline", "未授权");
        return;
      }
      if (!response.ok || !response.body) {
        throw new Error(`SSE HTTP ${response.status}`);
      }
      setConnection("online", "在线");
      state.retry = 0;

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index = buffer.indexOf("\n\n");
        while (index !== -1) {
          const block = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          handleSseBlock(block);
          index = buffer.indexOf("\n\n");
        }
      }
      if (token === state.streamToken) {
        setConnection("offline", "已断开");
        scheduleReconnect();
      }
    } catch (error) {
      if (controller.signal.aborted || token !== state.streamToken) return;
      setConnection("offline", "重连中");
      scheduleReconnect();
    } finally {
      if (token === state.streamToken && state.stream === controller) {
        state.stream = null;
      }
    }
  }

  async function selectRoom(roomId, topicId) {
    if (!validSlug(roomId)) {
      toast("房间名只能包含字母、数字、_ 和 -，且以字母或数字开头");
      return;
    }
    const nextTopic = topicId || state.defaultTopic;
    if (state.roomId === roomId && state.topicId === nextTopic && state.messages.length > 0) {
      closeSidebar();
      return;
    }
    closeStream();
    state.reconnectTimer = null;
    state.retry = 0;
    state.roomId = roomId;
    state.topicId = nextTopic;
    state.messages = [];
    state.seqs = new Set();
    state.lastSeq = 0;
    state.latestSeq = 0;
    state.oldestSeq = null;
    state.hasMore = false;
    state.pending = [];
    state.topicState = null;
    applyTopicState(null);
    renderPending();
    state.historyToken += 1;
    els.messageList.replaceChildren();
    els.loadMore.hidden = true;
    els.newPill.hidden = true;
    renderEmpty("加载中", "正在读取消息…");
    setRoomHeader();
    closeSidebar();
    const url = new URL(window.location.href);
    url.searchParams.set("room", roomId);
    if (nextTopic === state.defaultTopic) url.searchParams.delete("topic");
    else url.searchParams.set("topic", nextTopic);
    history.replaceState(null, "", url);
    try {
      await loadHistory();
      setConnection("connecting", "连接中");
      scrollToBottom();
      void connectStream();
    } catch (error) {
      renderEmpty("读取失败", error.message || "无法加载消息");
      toast(error.message || "无法加载消息");
      setConnection("offline", "读取失败");
    }
  }

  async function loadRooms() {
    const payload = await api("/api/rooms");
    state.rooms = payload.rooms || [];
    renderRooms();
    const url = new URL(window.location.href);
    const wantedRoom = state.roomId || url.searchParams.get("room");
    const wantedTopic =
      state.topicId || url.searchParams.get("topic") || state.defaultTopic;
    if (wantedRoom && validSlug(wantedRoom)) {
      await selectRoom(wantedRoom, wantedTopic);
      return;
    }
    if (state.rooms.length > 0) {
      const first = state.rooms[0];
      await selectRoom(first.room_id, first.topic_id);
      return;
    }
    state.roomId = null;
    state.topicId = null;
    els.roomTitle.textContent = "# 选择房间";
    els.roomMeta.textContent = "还没有房间，先在左侧打开一个";
    renderEmpty("选择一个房间", "在左侧输入房间名，或让智能体先发一条消息。");
    setConnection("idle", "待连接");
  }

  function showAuth(message) {
    els.authError.hidden = !message;
    els.authError.textContent = message || "";
    if (state.accessKey) els.authInput.value = state.accessKey;
    els.authDialog.hidden = false;
    setTimeout(() => els.authInput.focus(), 30);
  }

  function hideAuth() {
    els.authDialog.hidden = true;
    els.authError.hidden = true;
  }

  async function uploadOne(file) {
    if (!IMAGE_TYPES.includes(file.type)) {
      throw new Error(`${file.name}：只支持 png/jpeg/webp/gif 图片`);
    }
    if (file.size > (state.meta?.attachments?.max_bytes || 10 * 1024 * 1024)) {
      throw new Error(`${file.name}：图片超过大小上限`);
    }
    if (state.pending.length >= 10) {
      throw new Error("一条消息最多 10 张图片");
    }
    const headers = authHeaders();
    headers["Content-Type"] = file.type;
    headers["X-Filename"] = encodeURIComponent(file.name);
    const response = await fetch(
      `/api/rooms/${encodeURIComponent(state.roomId)}/attachments`,
      { method: "POST", headers, body: file },
    );
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (response.status === 401) {
      if (state.authMode === "password") showAuth("口令不正确或已失效");
      throw new Error("unauthorized");
    }
    if (!response.ok) {
      throw new Error(payload?.error?.message || `上传失败（HTTP ${response.status}）`);
    }
    return payload.attachment;
  }

  async function uploadFiles(files) {
    if (!state.roomId) {
      toast("先打开一个房间");
      return;
    }
    state.uploading += 1;
    updateSendState();
    try {
      for (const file of files) {
        try {
          const attachment = await uploadOne(file);
          state.pending.push(attachment);
          renderPending();
        } catch (error) {
          toast(error.message || "上传失败");
        }
      }
    } finally {
      state.uploading -= 1;
      updateSendState();
    }
  }

  async function sendMessage() {
    const content = els.input.value.trim();
    if (!state.roomId) {
      toast("先打开一个房间");
      return;
    }
    if (!content && state.pending.length === 0) return;
    if (state.sending || state.uploading > 0) return;
    state.sending = true;
    updateSendState();
    try {
      const response = await api(
        `/api/rooms/${encodeURIComponent(state.roomId)}/messages`,
        {
          method: "POST",
          body: {
            content,
            topic_id: state.topicId,
            client_msg_id: uuid(),
            attachment_ids: state.pending.map((attachment) => attachment.id),
          },
        },
      );
      if (response.message) appendMessage(response.message, true);
      applyTopicState(response.topic_state);
      els.input.value = "";
      els.input.style.height = "";
      state.pending = [];
      renderPending();
    } catch (error) {
      if (error.status !== 401) toast(error.message || "发送失败");
    } finally {
      state.sending = false;
      updateSendState();
    }
  }

  function resizeInput() {
    els.input.style.height = "auto";
    els.input.style.height = `${Math.min(els.input.scrollHeight, 120)}px`;
  }

  function syncViewport() {
    const height = window.visualViewport?.height ?? window.innerHeight;
    document.documentElement.style.setProperty("--app-height", `${Math.round(height)}px`);
  }

  function openLightbox(url, filename) {
    els.lightboxImg.src = url;
    els.lightboxImg.alt = filename || "图片大图";
    els.lightbox.hidden = false;
  }

  function closeLightbox() {
    els.lightbox.hidden = true;
    els.lightboxImg.removeAttribute("src");
  }

  async function boot() {
    try {
      const meta = await fetch("/api/meta", { headers: { Accept: "application/json" } }).then(
        (response) => response.json(),
      );
      state.meta = meta;
      state.defaultTopic = meta.default_topic || "general";
      setMode(meta.auth_mode || "none");
      if (state.authMode === "password" && !state.accessKey) {
        renderEmpty("需要口令", "输入访问口令后加载房间。");
        setConnection("idle", "待授权");
        showAuth();
        return;
      }
      await loadRooms();
    } catch (error) {
      if (error.status === 401) {
        renderEmpty("需要口令", "输入访问口令后加载房间。");
        setConnection("idle", "待授权");
        return;
      }
      setConnection("offline", "服务器不可用");
      renderEmpty("无法连接", error.message || "请检查服务是否启动");
    }
  }

  els.openSidebar.addEventListener("click", openSidebar);
  els.closeSidebar.addEventListener("click", closeSidebar);
  els.backdrop.addEventListener("click", closeSidebar);

  els.openRoomForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const room = els.openRoomInput.value.trim();
    if (!room) return;
    void selectRoom(room, state.defaultTopic);
    els.openRoomInput.value = "";
  });

  els.loadMore.addEventListener("click", async () => {
    if (state.oldestSeq === null || state.loadingHistory) return;
    const previousHeight = els.messages.scrollHeight;
    const previousTop = els.messages.scrollTop;
    try {
      await loadHistory(state.oldestSeq);
      els.messages.scrollTop = previousTop + (els.messages.scrollHeight - previousHeight);
    } catch (error) {
      toast(error.message || "加载失败");
    }
  });

  els.messages.addEventListener("scroll", () => {
    if (isNearBottom()) els.newPill.hidden = true;
  });
  els.jumpLatest.addEventListener("click", scrollToBottom);

  els.composer.addEventListener("submit", (event) => {
    event.preventDefault();
    void sendMessage();
  });
  els.input.addEventListener("input", resizeInput);
  els.input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void sendMessage();
    }
  });

  els.attach.addEventListener("click", () => els.fileInput.click());
  els.fileInput.addEventListener("change", () => {
    const files = [...els.fileInput.files];
    els.fileInput.value = "";
    if (files.length) void uploadFiles(files);
  });

  els.authBtn.addEventListener("click", () => showAuth(""));
  els.authCancel.addEventListener("click", hideAuth);
  els.authForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const key = els.authInput.value.trim();
    if (key.length < 16) {
      els.authError.hidden = false;
      els.authError.textContent = "口令至少 16 个字符";
      return;
    }
    state.accessKey = key;
    localStorage.setItem(STORAGE_KEY, key);
    hideAuth();
    try {
      await loadRooms();
    } catch (error) {
      showAuth(error.message || "口令不正确");
    }
  });

  els.lightboxClose.addEventListener("click", closeLightbox);
  els.lightbox.addEventListener("click", (event) => {
    if (event.target === els.lightbox) closeLightbox();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (!els.lightbox.hidden) closeLightbox();
      else if (!els.authDialog.hidden) hideAuth();
      else closeSidebar();
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && state.roomId && state.stream === null) {
      void connectStream();
    }
  });
  window.addEventListener("online", () => {
    if (state.roomId) void connectStream();
  });

  renderPending();
  syncViewport();
  window.visualViewport?.addEventListener("resize", syncViewport);
  window.addEventListener("orientationchange", syncViewport);
  window.addEventListener("resize", syncViewport);
  void boot();
})();
