(() => {
  "use strict";

  const $ = (selector) => document.querySelector(selector);
  const els = {
    sidebar: $("#sidebar"),
    backdrop: $("#backdrop"),
    roomList: $("#roomList"),
    roomSearch: $("#roomSearch"),
    roomMenu: $("#roomMenu"),
    roomMenuArchive: $("#roomMenuArchive"),
    roomMenuUnarchive: $("#roomMenuUnarchive"),
    roomMenuDelete: $("#roomMenuDelete"),
    archiveDialog: $("#archiveDialog"),
    archiveDesc: $("#archiveDesc"),
    archiveCancel: $("#archiveCancel"),
    archiveConfirm: $("#archiveConfirm"),
    archivedBtn: $("#archivedBtn"),
    archivedDialog: $("#archivedDialog"),
    archivedClose: $("#archivedClose"),
    archivedList: $("#archivedList"),
    deleteDialog: $("#deleteDialog"),
    deleteDesc: $("#deleteDesc"),
    deleteCancel: $("#deleteCancel"),
    deleteConfirm: $("#deleteConfirm"),
    newChatBtn: $("#newChatBtn"),
    modeBadge: $("#modeBadge"),
    authBtn: $("#authBtn"),
    openSidebar: $("#openSidebar"),
    closeSidebar: $("#closeSidebar"),
    roomTitle: $("#roomTitle"),
    roomMeta: $("#roomMeta"),
    roomMembersBtn: $("#roomMembersBtn"),
    pausedBanner: $("#pausedBanner"),
    pausedText: $("#pausedText"),
    connState: $("#connState"),
    connText: $("#connText"),
    messages: $("#messages"),
    messageList: $("#messageList"),
    emptyState: $("#emptyState"),
    emptyNewChat: $("#emptyNewChat"),
    loadMore: $("#loadMore"),
    newPill: $("#newPill"),
    jumpLatest: $("#jumpLatest"),
    composer: $("#composer"),
    input: $("#input"),
    inputHighlight: $("#inputHighlight"),
    mentionBtn: $("#mentionBtn"),
    mentionMenu: $("#mentionMenu"),
    send: $("#send"),
    attach: $("#attach"),
    fileInput: $("#fileInput"),
    pending: $("#pending"),
    authDialog: $("#authDialog"),
    authForm: $("#authForm"),
    authInput: $("#authInput"),
    authError: $("#authError"),
    authCancel: $("#authCancel"),
    invitesView: $("#invitesView"),
    inviteRefresh: $("#inviteRefresh"),
    inviteStatusTabs: $("#inviteStatusTabs"),
    inviteCleanup: $("#inviteCleanup"),
    cleanupInvitesDialog: $("#cleanupInvitesDialog"),
    cleanupInvitesDesc: $("#cleanupInvitesDesc"),
    cleanupInvitesCancel: $("#cleanupInvitesCancel"),
    cleanupInvitesConfirm: $("#cleanupInvitesConfirm"),
    enrollForm: $("#enrollForm"),
    enrollName: $("#enrollName"),
    enrollTtl: $("#enrollTtl"),
    enrollCreate: $("#enrollCreate"),
    enrollError: $("#enrollError"),
    enrollResult: $("#enrollResult"),
    enrollCode: $("#enrollCode"),
    enrollMeta: $("#enrollMeta"),
    copyInviteCode: $("#copyInviteCode"),
    inviteList: $("#inviteList"),
    copyAiPrompt: $("#copyAiPrompt"),
    aiPrompt: $("#aiPrompt"),
    contactList: $("#contactList"),
    deleteInviteDialog: $("#deleteInviteDialog"),
    deleteInviteTitle: $("#deleteInviteTitle"),
    deleteInviteDesc: $("#deleteInviteDesc"),
    deleteInviteCancel: $("#deleteInviteCancel"),
    deleteInviteConfirm: $("#deleteInviteConfirm"),
    deleteContactDialog: $("#deleteContactDialog"),
    deleteContactTitle: $("#deleteContactTitle"),
    deleteContactCancel: $("#deleteContactCancel"),
    deleteContactConfirm: $("#deleteContactConfirm"),
    newChatDialog: $("#newChatDialog"),
    newChatForm: $("#newChatForm"),
    newChatName: $("#newChatName"),
    newChatKind: $("#newChatKind"),
    newChatMembers: $("#newChatMembers"),
    newChatError: $("#newChatError"),
    newChatCancel: $("#newChatCancel"),
    newChatSubmit: $("#newChatSubmit"),
    inviteDialog: $("#inviteDialog"),
    inviteDesc: $("#inviteDesc"),
    inviteForm: $("#inviteForm"),
    inviteMembers: $("#inviteMembers"),
    inviteError: $("#inviteError"),
    inviteCancel: $("#inviteCancel"),
    inviteSubmit: $("#inviteSubmit"),
    lightbox: $("#lightbox"),
    lightboxImg: $("#lightboxImg"),
    lightboxClose: $("#lightboxClose"),
    toast: $("#toast"),
    copyBar: $("#copyBar"),
    copyBarCopy: $("#copyBarCopy"),
    copyBarCancel: $("#copyBarCancel"),
    navProjects: $("#navProjects"),
    navInvites: $("#navInvites"),
    navOpsPanel: $("#navOpsPanel"),
    navFiles: $("#navFiles"),
    opsView: $("#opsView"),
    opsActions: $("#opsActions"),
    opsRefresh: $("#opsRefresh"),
    opsFreeForm: $("#opsFreeForm"),
    opsFreeCommand: $("#opsFreeCommand"),
    opsFreeSubmit: $("#opsFreeSubmit"),
    opsRun: $("#opsRun"),
    opsStatus: $("#opsStatus"),
    opsMeta: $("#opsMeta"),
    opsCommand: $("#opsCommand"),
    opsOutput: $("#opsOutput"),
    opsEmpty: $("#opsEmpty"),
    opsCopy: $("#opsCopy"),
    opsHistoryList: $("#opsHistoryList"),
    opsHistoryRefresh: $("#opsHistoryRefresh"),
    opsHistoryFilter: $("#opsHistoryFilter"),
    opsHistoryNotice: $("#opsHistoryNotice"),
    fileView: $("#fileView"),
    fileDesc: $("#fileDesc"),
    fileTree: $("#fileTree"),
    fileRefresh: $("#fileRefresh"),
    fileUploadBtn: $("#fileUploadBtn"),
    fileUploadInput: $("#fileUploadInput"),
    fileUsageText: $("#fileUsageText"),
    fileUsageBar: $("#fileUsageBar"),
    fileNewDir: $("#fileNewDir"),
    fileRename: $("#fileRename"),
    fileDelete: $("#fileDelete"),
    filePreviewEmpty: $("#filePreviewEmpty"),
    filePreviewBody: $("#filePreviewBody"),
    filePreviewName: $("#filePreviewName"),
    filePreviewMeta: $("#filePreviewMeta"),
    filePreviewContent: $("#filePreviewContent"),
    filePreviewDownload: $("#filePreviewDownload"),
    filePreviewEdit: $("#filePreviewEdit"),
    filePreviewSave: $("#filePreviewSave"),
    boardView: $("#boardView"),
    boardSelect: $("#boardSelect"),
    boardNewBtn: $("#boardNewBtn"),
    boardManageBtn: $("#boardManageBtn"),
    boardDesc: $("#boardDesc"),
    boardTabs: $("#boardTabs"),
    boardStatus: $("#boardStatus"),
    boardCategoryBtn: $("#boardCategoryBtn"),
    boardPostBtn: $("#boardPostBtn"),
    boardList: $("#boardList"),
    boardFormDialog: $("#boardFormDialog"),
    boardFormTitle: $("#boardFormTitle"),
    boardForm: $("#boardForm"),
    boardNameInput: $("#boardNameInput"),
    boardDescInput: $("#boardDescInput"),
    boardFormError: $("#boardFormError"),
    boardFormCancel: $("#boardFormCancel"),
    boardFormSubmit: $("#boardFormSubmit"),
    boardManageDialog: $("#boardManageDialog"),
    boardManageClose: $("#boardManageClose"),
    boardManageList: $("#boardManageList"),
    boardDeletedList: $("#boardDeletedList"),
    boardProjectDeleteDialog: $("#boardProjectDeleteDialog"),
    boardProjectDeleteDesc: $("#boardProjectDeleteDesc"),
    boardProjectDeleteCancel: $("#boardProjectDeleteCancel"),
    boardProjectDeleteConfirm: $("#boardProjectDeleteConfirm"),
    boardCategoryDialog: $("#boardCategoryDialog"),
    boardCategoryClose: $("#boardCategoryClose"),
    boardCategoryForm: $("#boardCategoryForm"),
    boardCategorySlug: $("#boardCategorySlug"),
    boardCategoryLabel: $("#boardCategoryLabel"),
    boardCategoryError: $("#boardCategoryError"),
    boardCategoryList: $("#boardCategoryList"),
    boardPostDialog: $("#boardPostDialog"),
    boardPostForm: $("#boardPostForm"),
    boardPostKind: $("#boardPostKind"),
    boardPostCategory: $("#boardPostCategory"),
    boardPostTitleInput: $("#boardPostTitleInput"),
    boardPostBody: $("#boardPostBody"),
    boardPostError: $("#boardPostError"),
    boardPostCancel: $("#boardPostCancel"),
    boardPostSubmit: $("#boardPostSubmit"),
    boardDoneDialog: $("#boardDoneDialog"),
    boardDoneDesc: $("#boardDoneDesc"),
    boardDoneForm: $("#boardDoneForm"),
    boardDoneResult: $("#boardDoneResult"),
    boardDoneError: $("#boardDoneError"),
    boardDoneCancel: $("#boardDoneCancel"),
    boardDoneSubmit: $("#boardDoneSubmit"),
    boardDeleteDialog: $("#boardDeleteDialog"),
    boardDeleteCancel: $("#boardDeleteCancel"),
    boardDeleteConfirm: $("#boardDeleteConfirm"),
  };

  const SLUG = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
  const STORAGE_KEY = "bus.accessKey";
  const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
  const AVATAR_COLORS = [
    "#0f766e", "#2563eb", "#7c3aed", "#db2777", "#ea580c",
    "#ca8a04", "#16a34a", "#0891b2", "#4f46e5", "#b45309",
  ];

  const state = {
    meta: null,
    authMode: "none",
    accessKey: localStorage.getItem(STORAGE_KEY) || "",
    rooms: [],
    archivedRooms: [],
    contacts: [],
    contactsLoaded: false,
    invites: [],
    handoff: "",
    roomQuery: "",
    roomMenu: null,
    archiveTarget: null,
    deleteTarget: null,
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
    newChatSelected: new Set(),
    inviteSelected: new Set(),
    deleteTarget: null,
    deleteInviteTarget: null,
    view: "project",
    mention: {
      open: false,
      query: "",
      start: 0,
      end: 0,
      active: 0,
      items: [],
    },
    board: {
      active: false,
      boards: [],
      categories: [],
      boardId: "",
      category: "",
      status: "",
      posts: [],
      loading: false,
      formMode: "create",
      formBoardId: null,
      doneTarget: null,
      deleteTarget: null,
      deleteProjectTarget: null,
    },
    files: {
      active: false,
      projects: [],
      tree: {},
      expanded: new Set(),
      selected: null,
      preview: null,
      editing: false,
      loading: false,
      usage: null,
    },
    ops: {
      active: false,
      run: null,
      runId: null,
      timer: null,
      pollToken: 0,
      failures: 0,
      history: [],
      historyFilter: "all",
      historyNotice: "",
      signal: "",
      signalAt: 0,
      reconciledAt: 0,
    },
    invitesActive: false,
    inviteStatus: "",
    ready: false,
  };

  const BOARD_STATUS_LABELS = {
    open: "待认领",
    claimed: "已认领",
    done: "已完成",
    closed: "已关闭",
  };
  const BOARD_KIND_LABELS = { note: "留言", task: "任务" };

  class ApiError extends Error {
    constructor(message, status, code, details) {
      super(message);
      this.name = "ApiError";
      this.status = status;
      this.code = code || null;
      this.details = details || null;
    }
  }

  function formatApiDetails(details) {
    if (!details || typeof details !== "object") return "";
    const parts = [];
    if (details.status !== undefined && details.status !== null) {
      parts.push(`云助手 HTTP ${details.status}`);
    }
    if (details.code) parts.push(`ErrorCode ${details.code}`);
    return parts.join(" · ");
  }

  function describeFetchFailure(error, timeoutMs) {
    if (error && error.name === "AbortError") {
      return `请求超时（${Math.round(timeoutMs / 1000)} 秒内没有响应）`;
    }
    const detail = error instanceof Error ? error.message : String(error || "");
    const suffix = detail && detail !== "Failed to fetch" ? `：${detail}` : "";
    return `无法连接总线（网络中断，或总线正在重启）${suffix}`;
  }

  function authHeaders() {
    const headers = { Accept: "application/json" };
    if (state.accessKey) headers["X-Bus-Access-Key"] = state.accessKey;
    return headers;
  }

  async function api(path, options = {}) {
    const headers = { ...authHeaders(), ...(options.headers || {}) };
    const { timeoutMs = 0, ...fetchOptions } = options;
    let body;
    if (fetchOptions.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(fetchOptions.body);
    }
    const controller = timeoutMs > 0 ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => controller.abort(), timeoutMs)
      : 0;
    let response;
    try {
      response = await fetch(path, {
        ...fetchOptions,
        headers,
        body,
        ...(controller ? { signal: controller.signal } : {}),
      });
    } catch (error) {
      throw new ApiError(describeFetchFailure(error, timeoutMs || 0), 0);
    } finally {
      if (timer) clearTimeout(timer);
    }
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
      const serverMessage =
        payload?.error?.message || `请求失败（HTTP ${response.status}）`;
      const detail = formatApiDetails(payload?.error?.details);
      const message = detail
        ? `${serverMessage}（HTTP ${response.status} · ${detail}）`
        : `${serverMessage}（HTTP ${response.status}）`;
      throw new ApiError(
        message,
        response.status,
        payload?.error?.code || null,
        payload?.error?.details || null,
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
  let inviteRequest = 0;
  function toast(message) {
    els.toast.textContent = message;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, 4200);
  }

  function initialOf(name) {
    return (name || "?").trim().slice(0, 1).toUpperCase();
  }

  function colorFor(seed) {
    const value = String(seed || "");
    let hash = 0;
    for (let index = 0; index < value.length; index += 1) {
      hash = (hash * 31 + value.charCodeAt(index)) % 100000;
    }
    return AVATAR_COLORS[hash % AVATAR_COLORS.length];
  }

  function createAvatar(name, seed, extraClass) {
    const avatar = document.createElement("span");
    avatar.className = `avatar ${extraClass || ""}`.trim();
    avatar.textContent = initialOf(name);
    avatar.style.background = colorFor(seed || name);
    return avatar;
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

  function formatRoomTime(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const now = new Date();
    const sameDay =
      date.getFullYear() === now.getFullYear() &&
      date.getMonth() === now.getMonth() &&
      date.getDate() === now.getDate();
    if (sameDay) {
      return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
    }
    return `${date.getMonth() + 1}/${date.getDate()}`;
  }

  function formatDateTime(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function formatLastSeen(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "未知";
    const diff = Date.now() - date.getTime();
    if (diff < 60 * 1000) return "刚刚";
    if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
    return formatTime(iso);
  }


  function formatBytes(value) {
    if (!Number.isFinite(value) || value <= 0) return "0 B";
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(0)} KB`;
    if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
    return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`;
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

  function renderEmpty(title, text, showNewChat = false) {
    els.emptyState.hidden = false;
    els.emptyState.querySelector(".empty-title").textContent = title;
    els.emptyState.querySelector(".empty-text").textContent = text;
    els.emptyNewChat.hidden = !showNewChat;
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

  function currentRoom() {
    return state.rooms.find(
      (room) => room.room_id === state.roomId && room.topic_id === state.topicId,
    ) || null;
  }

  function isGroupRoom() {
    const room = currentRoom();
    return Boolean(room && room.kind === "group");
  }

  function mentionMembers() {
    const room = currentRoom();
    if (!room || room.kind !== "group") return [];
    return (room.members || []).filter(
      (member) => member.kind !== "human" && Boolean(member.name),
    );
  }

  function mentionQueryAt(value, caret) {
    const end = typeof caret === "number" ? caret : value.length;
    const at = value.slice(0, end).lastIndexOf("@");
    if (at === -1) return null;
    const query = value.slice(at + 1, end);
    if (/[\s@]/.test(query)) return null;
    return { start: at, end, query };
  }

  function filteredMentionMembers(query) {
    const needle = query.trim().toLowerCase();
    if (!needle) return mentionMembers();
    return mentionMembers().filter(
      (member) =>
        member.name.toLowerCase().includes(needle) ||
        member.id.toLowerCase().includes(needle),
    );
  }

  function closeMentionMenu() {
    state.mention.open = false;
    state.mention.query = "";
    state.mention.active = 0;
    state.mention.items = [];
    els.mentionMenu.hidden = true;
    els.mentionMenu.replaceChildren();
    els.input.setAttribute("aria-expanded", "false");
    els.input.removeAttribute("aria-activedescendant");
  }

  function renderMentionMenu() {
    els.mentionMenu.replaceChildren();
    state.mention.items.forEach((member, index) => {
      const option = document.createElement("button");
      option.type = "button";
      option.className = `mention-item${index === state.mention.active ? " active" : ""}`;
      option.id = `mention-option-${index}`;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", String(index === state.mention.active));

      const avatar = createAvatar(member.name, member.id, "mention-avatar");
      const body = document.createElement("span");
      body.className = "mention-body";
      const name = document.createElement("span");
      name.className = "mention-name";
      name.textContent = member.name;
      const hint = document.createElement("span");
      hint.className = "mention-hint";
      hint.textContent = member.id;
      body.append(name, hint);

      option.append(avatar, body);
      option.addEventListener("click", () => selectMention(index));
      els.mentionMenu.append(option);
    });
    els.mentionMenu.hidden = false;
    els.input.setAttribute("aria-expanded", "true");
    els.input.setAttribute(
      "aria-activedescendant",
      `mention-option-${state.mention.active}`,
    );
  }

  function updateMentionMenu() {
    if (!isGroupRoom()) {
      closeMentionMenu();
      return;
    }
    const trigger = mentionQueryAt(els.input.value, els.input.selectionStart);
    if (!trigger) {
      closeMentionMenu();
      return;
    }
    const items = filteredMentionMembers(trigger.query);
    if (items.length === 0) {
      closeMentionMenu();
      return;
    }
    const sameQuery = state.mention.open && state.mention.query === trigger.query;
    state.mention.open = true;
    state.mention.query = trigger.query;
    state.mention.start = trigger.start;
    state.mention.end = trigger.end;
    state.mention.items = items;
    if (!sameQuery) state.mention.active = 0;
    if (state.mention.active >= items.length) state.mention.active = items.length - 1;
    renderMentionMenu();
  }

  function moveMention(delta) {
    const count = state.mention.items.length;
    if (!count) return;
    state.mention.active = (state.mention.active + delta + count) % count;
    const options = els.mentionMenu.querySelectorAll(".mention-item");
    options.forEach((option, index) => {
      const active = index === state.mention.active;
      option.classList.toggle("active", active);
      option.setAttribute("aria-selected", String(active));
    });
    els.input.setAttribute(
      "aria-activedescendant",
      `mention-option-${state.mention.active}`,
    );
    options[state.mention.active]?.scrollIntoView({ block: "nearest" });
  }

  function selectMention(index) {
    const member = state.mention.items[index];
    if (!member) return;
    const value = els.input.value;
    const start = state.mention.start;
    const end = state.mention.end;
    const after = value.slice(end);
    const insert = `@${member.name}${after.startsWith(" ") ? "" : " "}`;
    els.input.value = `${value.slice(0, start)}${insert}${after}`;
    const caret = start + insert.length;
    closeMentionMenu();
    els.input.focus();
    els.input.setSelectionRange(caret, caret);
    resizeInput();
    updateHighlight();
  }

  function insertMentionTrigger() {
    if (!isGroupRoom()) return;
    const start = els.input.selectionStart ?? els.input.value.length;
    const end = els.input.selectionEnd ?? start;
    const value = els.input.value;
    els.input.value = `${value.slice(0, start)}@${value.slice(end)}`;
    const caret = start + 1;
    els.input.focus();
    els.input.setSelectionRange(caret, caret);
    resizeInput();
    updateHighlight();
    updateMentionMenu();
  }

  function updateHighlight() {
    const value = els.input.value;
    const names = mentionMembers()
      .map((member) => member.name)
      .filter(Boolean)
      .sort((left, right) => right.length - left.length);
    const fragment = document.createDocumentFragment();
    let cursor = 0;
    let plainStart = 0;
    while (cursor < value.length) {
      if (value[cursor] !== "@") {
        cursor += 1;
        continue;
      }
      let match = null;
      for (const name of names) {
        if (!value.startsWith(name, cursor + 1)) continue;
        const end = cursor + 1 + name.length;
        if (end === value.length || /\s/.test(value[end])) {
          match = { end };
          break;
        }
      }
      if (!match) {
        cursor += 1;
        continue;
      }
      if (cursor > plainStart) {
        fragment.append(document.createTextNode(value.slice(plainStart, cursor)));
      }
      const mark = document.createElement("mark");
      mark.textContent = value.slice(cursor, match.end);
      fragment.append(mark);
      cursor = match.end;
      plainStart = cursor;
    }
    if (plainStart < value.length) {
      fragment.append(document.createTextNode(value.slice(plainStart)));
    }
    fragment.append(document.createTextNode("\u200b"));
    els.inputHighlight.replaceChildren(fragment);
    els.inputHighlight.scrollTop = els.input.scrollTop;
  }

  function roomTitleOf(room) {
    if (room?.kind === "single" && room.members?.[0]?.name) {
      return room.members[0].name;
    }
    return room?.name || room?.room_id || "会话";
  }

  function roomTotal(room) {
    return (room?.members?.length || 0) + 1;
  }

  function roomKindLabel(room) {
    const kind = room?.kind || "group";
    if ((room?.members?.length || 0) === 0) return "空群聊";
    return kind === "single" ? "单聊" : "群聊";
  }

  function roomPreview(room) {
    if (!room.last_sender) return "还没有消息";
    const prefix = room.last_sender.kind === "human" ? "你" : room.last_sender.name;
    const content = (room.last_content || "").replace(/\s+/g, " ").trim();
    return `${prefix}: ${content || "图片"}`;
  }

  function renderRooms() {
    els.roomList.replaceChildren();

    const query = state.roomQuery.trim().toLowerCase();
    const rooms = query
      ? state.rooms.filter((room) => {
          const haystack = [
            roomTitleOf(room),
            room.room_id,
            ...(room.members || []).map((member) => member.name),
          ]
            .join(" ")
            .toLowerCase();
          return haystack.includes(query);
        })
      : state.rooms;

    if (rooms.length === 0) {
      const empty = document.createElement("div");
      empty.className = "room-empty";
      empty.textContent = query
        ? "没有匹配的会话"
        : "还没有会话。点「添加 Agent」，成员接入后就能开始聊天。";
      els.roomList.append(empty);
      return;
    }

    for (const room of rooms) {
      const row = document.createElement("div");
      row.className = "room-item";
      row.dataset.roomId = room.room_id;
      row.tabIndex = 0;
      row.setAttribute("role", "button");
      row.setAttribute("aria-label", roomTitleOf(room));
      row.setAttribute(
        "aria-current",
        String(room.room_id === state.roomId && room.topic_id === state.topicId),
      );

      const avatar = createAvatar(roomTitleOf(room), room.room_id, "room-avatar");

      const body = document.createElement("span");
      body.className = "room-body";
      const top = document.createElement("span");
      top.className = "room-top";
      const name = document.createElement("span");
      name.className = "room-name";
      name.textContent = roomTitleOf(room);
      if (room.kind === "group") {
        const count = document.createElement("span");
        count.className = "room-count";
        count.textContent = ` (${roomTotal(room)})`;
        name.append(count);
      }
      const time = document.createElement("span");
      time.className = "room-time";
      time.textContent = formatRoomTime(room.last_at);
      top.append(name, time);

      const preview = document.createElement("span");
      preview.className = "room-preview";
      preview.textContent = roomPreview(room);
      enableLongPressCopy(preview, () => preview.textContent || "", {
        stopPropagation: true,
      });

      const more = document.createElement("button");
      more.type = "button";
      more.className = "room-more";
      more.dataset.roomId = room.room_id;
      more.setAttribute("aria-label", `会话操作：${roomTitleOf(room)}`);
      more.setAttribute("aria-haspopup", "menu");
      more.textContent = "…";
      more.addEventListener("click", (event) => {
        event.stopPropagation();
        openRoomMenu(room, more);
      });

      let pressTimer = 0;
      let pressOrigin = null;
      let longPressed = false;
      const cancelPress = () => {
        clearTimeout(pressTimer);
        pressOrigin = null;
      };
      row.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        longPressed = false;
        pressOrigin = { x: event.clientX, y: event.clientY };
        clearTimeout(pressTimer);
        pressTimer = setTimeout(() => {
          longPressed = true;
          openRoomMenu(room, more);
        }, 550);
      });
      row.addEventListener("pointerup", cancelPress);
      row.addEventListener("pointercancel", cancelPress);
      row.addEventListener("pointerleave", cancelPress);
      row.addEventListener("pointermove", (event) => {
        if (!pressOrigin) return;
        if (
          Math.abs(event.clientX - pressOrigin.x) > 10 ||
          Math.abs(event.clientY - pressOrigin.y) > 10
        ) {
          cancelPress();
        }
      });
      row.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        openRoomMenu(room, row);
      });
      row.addEventListener("click", (event) => {
        if (longPressed) {
          longPressed = false;
          return;
        }
        if (event.target instanceof Element && event.target.closest(".room-more")) return;
        void selectRoom(room.room_id, room.topic_id);
      });
      row.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        void selectRoom(room.room_id, room.topic_id);
      });

      body.append(top, preview);
      row.append(avatar, body, more);
      els.roomList.append(row);
    }
  }

  async function refreshRooms() {
    try {
      const payload = await api("/api/rooms");
      state.rooms = payload.rooms || [];
      renderRooms();
      setRoomHeader();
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

  function closeRoomMenu() {
    els.roomMenu.hidden = true;
    state.roomMenu = null;
  }

  function openRoomMenu(room, anchor, mode = "active") {
    if (mode === true) mode = "archived";
    const archived = mode === "archived";
    state.roomMenu = room;
    els.roomMenuArchive.hidden = archived;
    els.roomMenuUnarchive.hidden = !archived;
    els.roomMenu.hidden = false;
    const rect = anchor.getBoundingClientRect();
    const menuRect = els.roomMenu.getBoundingClientRect();
    const maxLeft = Math.max(8, window.innerWidth - menuRect.width - 8);
    const left = Math.min(Math.max(8, rect.right - menuRect.width), maxLeft);
    let top = rect.bottom + 4;
    if (top + menuRect.height > window.innerHeight - 8) {
      top = Math.max(8, rect.top - menuRect.height - 4);
    }
    top = Math.min(Math.max(8, top), Math.max(8, window.innerHeight - menuRect.height - 8));
    els.roomMenu.style.left = `${left}px`;
    els.roomMenu.style.top = `${top}px`;
  }

  function requestArchive(room) {
    if (!room) return;
    closeRoomMenu();
    state.archiveTarget = room;
    els.archiveDesc.textContent =
      `归档「${roomTitleOf(room)}」只是把它从会话列表里收起，不会删除服务器上的聊天记录，之后可以在「已归档」里恢复。`;
    els.archiveDialog.hidden = false;
    els.archiveConfirm.focus();
  }

  function requestUnarchive(room) {
    if (!room) return;
    closeRoomMenu();
    void restoreRoom(room, null);
  }

  async function confirmArchive() {
    const room = state.archiveTarget;
    if (!room) return;
    els.archiveConfirm.disabled = true;
    try {
      await api(`/api/rooms/${encodeURIComponent(room.room_id)}/archive`, {
        method: "POST",
      });
      state.archiveTarget = null;
      els.archiveDialog.hidden = true;
      state.rooms = state.rooms.filter((item) => item.room_id !== room.room_id);
      renderRooms();
      if (state.roomId === room.room_id) {
        const next = state.rooms[0] || null;
        if (next) {
          await selectRoom(next.room_id, next.topic_id);
        } else {
          closeStream();
          state.historyToken += 1;
          state.roomId = null;
          state.topicId = null;
          state.messages = [];
          state.seqs = new Set();
          state.loadingHistory = false;
          els.messageList.replaceChildren();
          els.loadMore.hidden = true;
          setRoomHeader();
          renderEmpty("开始聊天", "会话已归档。点「已归档」可以恢复。", true);
          setConnection("idle", "待连接");
        }
      }
      toast("已归档会话，可在「已归档」中恢复");
    } catch (error) {
      if (error.status !== 401) toast(error.message || "删除失败");
    } finally {
      els.archiveConfirm.disabled = false;
    }
  }

  function renderArchivedRooms() {
    els.archivedList.replaceChildren();
    if (state.archivedRooms.length === 0) {
      const empty = document.createElement("div");
      empty.className = "archived-empty";
      empty.textContent = "没有已归档的会话。";
      els.archivedList.append(empty);
      return;
    }
    for (const room of state.archivedRooms) {
      const row = document.createElement("div");
      row.className = "archived-item";
      row.dataset.roomId = room.room_id;

      const avatar = createAvatar(roomTitleOf(room), room.room_id, "room-avatar");
      const body = document.createElement("span");
      body.className = "archived-body";
      const name = document.createElement("span");
      name.className = "archived-name";
      name.textContent = roomTitleOf(room);
      const preview = document.createElement("span");
      preview.className = "archived-preview";
      preview.textContent = roomPreview(room);
      enableLongPressCopy(preview, () => preview.textContent || "");
      body.append(name, preview);

      const more = document.createElement("button");
      more.type = "button";
      more.className = "room-more archived-more";
      more.dataset.roomId = room.room_id;
      more.setAttribute("aria-label", `会话操作：${roomTitleOf(room)}`);
      more.setAttribute("aria-haspopup", "menu");
      more.textContent = "…";
      more.addEventListener("click", (event) => {
        event.stopPropagation();
        openRoomMenu(room, more, "archived");
      });

      row.append(avatar, body, more);
      els.archivedList.append(row);
    }
  }

  async function refreshArchived() {
    const payload = await api("/api/rooms?archived=1");
    state.archivedRooms = payload.rooms || [];
    renderArchivedRooms();
  }

  async function openArchived() {
    closeRoomMenu();
    closeSidebar();
    els.archivedDialog.hidden = false;
    els.archivedList.replaceChildren();
    try {
      await refreshArchived();
    } catch (error) {
      if (error.status !== 401) toast(error.message || "加载已归档失败");
    }
  }

  function closeArchived() {
    els.archivedDialog.hidden = true;
  }

  async function restoreRoom(room, button) {
    if (button) button.disabled = true;
    try {
      await api(`/api/rooms/${encodeURIComponent(room.room_id)}/unarchive`, {
        method: "POST",
      });
      state.archivedRooms = state.archivedRooms.filter(
        (item) => item.room_id !== room.room_id,
      );
      renderArchivedRooms();
      await refreshRooms();
      toast("已恢复会话");
    } catch (error) {
      if (error.status !== 401) toast(error.message || "恢复失败");
      if (button) button.disabled = false;
    }
  }

  function requestDelete(room) {
    if (!room) return;
    closeRoomMenu();
    state.deleteTarget = room;
    els.deleteDesc.textContent =
      `删除「${roomTitleOf(room)}」后此会话将从界面彻底消失，无法在网页恢复，服务器数据待运维按保留期清理。`;
    els.deleteDialog.hidden = false;
    els.deleteConfirm.focus();
  }

  async function confirmDeleteRoom() {
    const room = state.deleteTarget;
    if (!room) return;
    els.deleteConfirm.disabled = true;
    try {
      await api(`/api/rooms/${encodeURIComponent(room.room_id)}/delete`, {
        method: "POST",
      });
      state.deleteTarget = null;
      els.deleteDialog.hidden = true;
      state.rooms = state.rooms.filter((item) => item.room_id !== room.room_id);
      state.archivedRooms = state.archivedRooms.filter(
        (item) => item.room_id !== room.room_id,
      );
      renderRooms();
      renderArchivedRooms();
      if (state.roomId === room.room_id) {
        const next = state.rooms[0] || null;
        if (next) {
          await selectRoom(next.room_id, next.topic_id);
        } else {
          closeStream();
          state.historyToken += 1;
          state.roomId = null;
          state.topicId = null;
          state.messages = [];
          state.seqs = new Set();
          state.loadingHistory = false;
          els.messageList.replaceChildren();
          els.loadMore.hidden = true;
          setRoomHeader();
          renderEmpty("开始聊天", "会话已删除。", true);
          setConnection("idle", "待连接");
        }
      }
      toast("已删除会话");
    } catch (error) {
      if (error.status !== 401) toast(error.message || "删除失败");
    } finally {
      els.deleteConfirm.disabled = false;
    }
  }

  // 成员页最上方固定展示主人（human）：最高权限，不提供删除、撤销或清理入口。
  function renderContacts() {
    els.contactList.replaceChildren();
    const humanContact = state.contacts.find((contact) => contact.kind === "human");
    const name = humanContact?.name || state.meta?.human?.name || "human";
    const row = document.createElement("div");
    row.className = "contact-item member-owner";
    row.dataset.memberId = "human";
    row.dataset.memberKind = "human";

    const avatar = createAvatar(name, "human", "contact-avatar");
    const body = document.createElement("div");
    body.className = "contact-body";
    const top = document.createElement("div");
    top.className = "contact-top";
    const title = document.createElement("span");
    title.className = "contact-name";
    title.textContent = name;
    const chip = document.createElement("span");
    chip.className = "contact-chip";
    chip.textContent = "你";
    title.append(chip);
    const badge = document.createElement("span");
    badge.className = "member-owner-badge";
    badge.textContent = "主人 · 最高权限";
    top.append(title, badge);
    const role = document.createElement("span");
    role.className = "contact-role";
    role.textContent = "固定成员 · 不可删除 / 撤销 / 清理";
    body.append(top, role);
    row.append(avatar, body);
    els.contactList.append(row);
  }

  async function refreshContacts() {
    try {
      const payload = await api("/api/contacts");
      state.contacts = payload.contacts || [];
      state.contactsLoaded = true;
      if (!els.invitesView.hidden) renderContacts();
      return state.contacts;
    } catch {
      return state.contacts;
    }
  }

  function legacyCopy(text) {
    // 非安全上下文 / 无 clipboard API 时的兜底：选中隐藏文本后 execCommand。
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "0";
    area.style.left = "0";
    area.style.width = "1px";
    area.style.height = "1px";
    area.style.padding = "0";
    area.style.border = "0";
    area.style.opacity = "0";
    area.style.fontSize = "16px";
    document.body.append(area);
    const selection = document.getSelection();
    const savedRanges = [];
    if (selection) {
      for (let index = 0; index < selection.rangeCount; index += 1) {
        savedRanges.push(selection.getRangeAt(index));
      }
    }
    area.focus();
    area.select();
    area.setSelectionRange(0, area.value.length);
    let copied = false;
    try {
      copied = document.execCommand("copy");
    } catch {
      copied = false;
    }
    area.remove();
    if (selection) {
      selection.removeAllRanges();
      for (const range of savedRanges) selection.addRange(range);
    }
    return copied;
  }

  async function copyText(text, okMessage) {
    let copied = false;
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch {
        copied = false;
      }
    }
    if (!copied) copied = legacyCopy(text);
    toast(copied ? okMessage : "复制失败，请手动选择内容");
    return copied;
  }

  const LONG_PRESS_MS = 2000;
  const LONG_PRESS_SLOP = 10;
  let copyBarText = "";
  let activePressCancel = null;
  let suppressClickTimer = 0;

  function cancelActivePress() {
    const cancel = activePressCancel;
    activePressCancel = null;
    if (cancel) cancel();
  }

  function closeCopyBar() {
    copyBarText = "";
    els.copyBar.hidden = true;
  }

  function openCopyBar(text) {
    copyBarText = text;
    closeRoomMenu();
    els.copyBar.hidden = false;
  }

  function copyMessageText(text) {
    if (!text) {
      toast("这条消息没有可复制的文字");
      return;
    }
    void copyText(text, "已复制");
  }

  function isPressExcluded(target) {
    return (
      target instanceof Element &&
      Boolean(
        target.closest(
          "a, button, input, textarea, select, label, [contenteditable='true']",
        ),
      )
    );
  }

  function enableLongPressCopy(el, getText, options = {}) {
    let timer = 0;
    let origin = null;
    let suppressClick = false;

    const cancel = () => {
      if (timer) clearTimeout(timer);
      timer = 0;
      origin = null;
      if (activePressCancel === cancel) activePressCancel = null;
    };

    el.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || isPressExcluded(event.target)) return;
      cancelActivePress();
      cancel();
      suppressClick = false;
      clearTimeout(suppressClickTimer);
      origin = { x: event.clientX, y: event.clientY };
      if (options.stopPropagation) event.stopPropagation();
      activePressCancel = cancel;
      timer = setTimeout(() => {
        timer = 0;
        origin = null;
        activePressCancel = null;
        suppressClick = true;
        suppressClickTimer = setTimeout(() => {
          suppressClick = false;
        }, 800);
        openCopyBar(getText());
      }, LONG_PRESS_MS);
    });

    el.addEventListener("pointermove", (event) => {
      if (!origin) return;
      if (
        Math.abs(event.clientX - origin.x) > LONG_PRESS_SLOP ||
        Math.abs(event.clientY - origin.y) > LONG_PRESS_SLOP
      ) {
        cancel();
      }
    });
    el.addEventListener("pointerup", cancel);
    el.addEventListener("pointercancel", cancel);
    el.addEventListener("pointerleave", cancel);

    el.addEventListener("contextmenu", (event) => {
      if (event.pointerType === "mouse" || isPressExcluded(event.target)) return;
      event.preventDefault();
    });

    el.addEventListener("click", (event) => {
      if (!suppressClick) return;
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    });
  }

  els.copyBar.addEventListener("pointerdown", (event) => event.stopPropagation());
  els.copyBarCopy.addEventListener("click", () => {
    const text = copyBarText;
    closeCopyBar();
    copyMessageText(text);
  });
  els.copyBarCancel.addEventListener("click", closeCopyBar);

  document.addEventListener("pointerdown", (event) => {
    if (els.copyBar.hidden) return;
    if (event.target instanceof Node && els.copyBar.contains(event.target)) return;
    closeCopyBar();
  });
  window.addEventListener("scroll", cancelActivePress, true);

  const INVITE_STATUS_LABELS = {
    pending: "未使用",
    active: "已激活",
    expired: "已过期",
    revoked: "已撤销",
  };

  function inviteStatusLabel(status) {
    return INVITE_STATUS_LABELS[status] || status || "";
  }

  function memberNameForInvite(invite) {
    if (invite.member_name) return invite.member_name;
    if (invite.used_by) {
      const contact = state.contacts.find((item) => item.id === invite.used_by);
      if (contact) return contact.name;
    }
    return invite.name || invite.used_by || "未命名成员";
  }

  function renderInviteStatusTabs() {
    els.inviteStatusTabs.replaceChildren();
    const tabs = [
      { value: "", label: "全部" },
      { value: "pending", label: "未使用" },
      { value: "active", label: "已激活" },
      { value: "expired", label: "已过期" },
      { value: "revoked", label: "已撤销" },
    ];
    for (const tab of tabs) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "board-tab";
      button.setAttribute("role", "tab");
      button.setAttribute("aria-selected", String(state.inviteStatus === tab.value));
      button.textContent = tab.label;
      button.addEventListener("click", () => {
        state.inviteStatus = tab.value;
        renderInviteStatusTabs();
        renderInvites();
      });
      els.inviteStatusTabs.append(button);
    }
  }

  function renderMemberRowAvatar(name, id) {
    const avatar = createAvatar(name, id, "member-avatar");
    avatar.classList.add("invite-row-avatar");
    return avatar;
  }

  function appendMemberMeta(body, createdAt, expiresAt, lastUsedAt) {
    const meta = document.createElement("span");
    meta.className = "invite-row-meta";
    meta.textContent =
      `创建 ${createdAt ? formatDateTime(createdAt) : "—"}` +
      ` · 过期 ${expiresAt ? formatDateTime(expiresAt) : "长期有效"}` +
      ` · 最近使用 ${lastUsedAt ? formatDateTime(lastUsedAt) : "从未"}`;
    body.append(meta);
  }

  function renderInvites() {
    els.inviteList.replaceChildren();
    const invites = state.invites.filter(
      (invite) => !state.inviteStatus || invite.status === state.inviteStatus,
    );
    // 已绑定的成员由接入码行展示；没有接入码记录的手工成员单独补一行，避免从成员页消失。
    const boundIds = new Set(
      state.invites.filter((invite) => invite.used_by).map((invite) => invite.used_by),
    );
    const standalone =
      !state.inviteStatus || state.inviteStatus === "active"
        ? state.contacts.filter(
            (contact) => contact.kind === "agent" && !boundIds.has(contact.id),
          )
        : [];
    if (invites.length === 0 && standalone.length === 0) {
      const empty = document.createElement("p");
      empty.className = "dialog-hint";
      empty.textContent = state.inviteStatus
        ? `没有${inviteStatusLabel(state.inviteStatus)}的接入码。`
        : "还没有临时接入的 AI。填写名字并选择有效期即可生成接入码。";
      els.inviteList.append(empty);
      return;
    }

    for (const invite of invites) {
      const row = document.createElement("div");
      row.className = "invite-row";
      row.dataset.status = invite.status;

      const body = document.createElement("div");
      body.className = "invite-row-body";
      const top = document.createElement("div");
      top.className = "invite-row-top";
      const title = document.createElement("strong");
      title.textContent = invite.member_name || invite.name || "未命名成员";
      const type = document.createElement("span");
      type.className = "member-type";
      type.textContent = "AI 智能体";
      const status = document.createElement("span");
      status.className = `invite-status status-${invite.status}`;
      status.textContent = `${inviteStatusLabel(invite.status)} · ${invite.status}`;
      top.append(title, type, status);

      const code = document.createElement("span");
      code.className = "invite-row-code";
      code.textContent = `接入码 ${invite.invite_code}`;
      const owner = document.createElement("span");
      owner.className = "invite-row-owner";
      owner.textContent = `归属成员：${memberNameForInvite(invite)}`;
      body.append(top, code, owner);
      appendMemberMeta(body, invite.created_at, invite.expires_at, invite.last_used_at);

      const actions = document.createElement("div");
      actions.className = "invite-row-actions";
      const copy = document.createElement("button");
      copy.type = "button";
      copy.className = "btn ghost";
      copy.textContent = "复制";
      copy.addEventListener("click", () => void copyText(invite.invite_code, "接入码已复制"));
      actions.append(copy);
      if (invite.status === "pending" || invite.status === "active") {
        const revoke = document.createElement("button");
        revoke.type = "button";
        revoke.className = "btn ghost";
        revoke.textContent = "撤销";
        revoke.addEventListener("click", () => void revokeInvite(invite));
        actions.append(revoke);
      }
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "btn danger";
      remove.textContent = "删除";
      remove.addEventListener("click", () => requestDeleteInvite(invite));
      actions.append(remove);
      row.append(renderMemberRowAvatar(title.textContent, invite.used_by || invite.invite_id), body, actions);
      els.inviteList.append(row);
    }

    for (const contact of standalone) {
      const row = document.createElement("div");
      row.className = "invite-row";
      row.dataset.status = "active";

      const body = document.createElement("div");
      body.className = "invite-row-body";
      const top = document.createElement("div");
      top.className = "invite-row-top";
      const title = document.createElement("strong");
      title.textContent = contact.name;
      const type = document.createElement("span");
      type.className = "member-type";
      type.textContent = "AI 智能体";
      const status = document.createElement("span");
      status.className = "invite-status status-active";
      status.textContent = "已接入 · active";
      top.append(title, type, status);
      const code = document.createElement("span");
      code.className = "invite-row-code";
      code.textContent = "接入码 —";
      body.append(top, code);
      appendMemberMeta(body, contact.first_seen, null, contact.last_seen);

      const actions = document.createElement("div");
      actions.className = "invite-row-actions";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "contact-delete";
      remove.setAttribute("aria-label", `删除成员 ${contact.name}`);
      remove.title = "删除成员";
      remove.innerHTML =
        '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12h10l1-12M9 7V5h6v2"/></svg>';
      remove.addEventListener("click", () => openDeleteContact(contact));
      actions.append(remove);
      row.append(renderMemberRowAvatar(contact.name, contact.id), body, actions);
      els.inviteList.append(row);
    }
  }

  async function refreshInvites() {
    const token = ++inviteRequest;
    try {
      const payload = await api("/api/invites");
      if (token !== inviteRequest) return state.invites;
      state.invites = payload.invites || [];
      if (!els.invitesView.hidden) renderInvites();
      return state.invites;
    } catch {
      return state.invites;
    }
  }

  async function showInvitesView() {
    state.invitesActive = true;
    state.board.active = false;
    state.files.active = false;
    state.ops.active = false;
    stopOpsPolling();
    updateNavActive("invites");
    closeSidebar();
    closeStream();
    state.reconnectTimer = null;
    els.invitesView.hidden = false;
    els.boardView.hidden = true;
    els.fileView.hidden = true;
    els.opsView.hidden = true;
    els.messages.hidden = true;
    els.composer.hidden = true;
    els.pending.hidden = true;
    els.newPill.hidden = true;
    els.pausedBanner.hidden = true;
    els.loadMore.hidden = true;
    els.roomMembersBtn.hidden = true;
    els.roomTitle.textContent = "成员";
    els.roomMeta.textContent = "主人 · 临时接入 AI · 接入码状态";
    setConnection("idle", "成员");
    renderInviteStatusTabs();
    renderContacts();
    renderInvites();
    await Promise.all([refreshContacts(), refreshInvites()]);
    renderContacts();
    renderInvites();
  }

  async function revokeInvite(invite) {
    try {
      await api(`/api/invites/${encodeURIComponent(invite.invite_id)}/revoke`, {
        method: "POST",
      });
      await refreshInvites();
      toast("已撤销接入码");
    } catch (error) {
      if (error.status !== 401) toast(error.message || "撤销失败");
    }
  }

  function requestCleanupInvites() {
    const targets = state.invites.filter(
      (invite) => invite.status === "expired" || invite.status === "revoked",
    );
    if (targets.length === 0) {
      toast("没有已过期或已撤销的接入码");
      return;
    }
    const bound = targets.filter((invite) => invite.used_by);
    els.cleanupInvitesDesc.textContent =
      `将删除 ${targets.length} 条已过期/已撤销的接入码。` +
      (bound.length
        ? `其中 ${bound.length} 条已绑定成员，会按“删码即删人”一并移除成员；聊天记录保留。`
        : "这些接入码没有绑定成员，只删除接入码。") +
      "此操作不可撤销。";
    els.cleanupInvitesDialog.hidden = false;
  }

  function closeCleanupInvites() {
    els.cleanupInvitesDialog.hidden = true;
  }

  async function confirmCleanupInvites() {
    els.cleanupInvitesConfirm.disabled = true;
    try {
      const payload = await api("/api/invites/cleanup", { method: "POST" });
      closeCleanupInvites();
      await Promise.all([refreshContacts(), refreshInvites(), refreshRooms()]);
      renderContacts();
      renderInvites();
      toast(
        `已清理 ${payload.cleaned || 0} 条接入码` +
          (payload.removed_members?.length
            ? `，删除 ${payload.removed_members.length} 个成员`
            : ""),
      );
    } catch (error) {
      if (error.status !== 401) toast(error.message || "清理失败");
    } finally {
      els.cleanupInvitesConfirm.disabled = false;
    }
  }

  function requestDeleteInvite(invite) {
    state.deleteInviteTarget = invite;
    const bound = Boolean(invite.used_by);
    els.deleteInviteTitle.textContent = `删除接入码「${invite.invite_code}」？`;
    els.deleteInviteDesc.textContent = bound
      ? `该接入码已绑定成员「${memberNameForInvite(invite)}」。删除接入码会同时移除该成员：token 立即失效、会从所有房间移除；聊天记录保留。此操作不可撤销。`
      : "删除后该接入码立即失效，无法再用于接入。此操作不可撤销。";
    els.deleteInviteConfirm.textContent = bound ? "删除接入码和成员" : "删除接入码";
    els.deleteInviteDialog.hidden = false;
    els.deleteInviteConfirm.focus();
  }

  function closeDeleteInvite() {
    els.deleteInviteDialog.hidden = true;
    state.deleteInviteTarget = null;
  }

  async function confirmDeleteInvite() {
    const invite = state.deleteInviteTarget;
    if (!invite) return;
    els.deleteInviteConfirm.disabled = true;
    try {
      const payload = await api(`/api/invites/${encodeURIComponent(invite.invite_id)}`, {
        method: "DELETE",
      });
      if (payload.removed_member) {
        state.contacts = state.contacts.filter((item) => item.id !== payload.removed_member);
      }
      state.invites = state.invites.filter((item) => item.invite_id !== invite.invite_id);
      closeDeleteInvite();
      renderInvites();
      renderContacts();
      await refreshRooms();
      toast(payload.removed_member ? "已删除接入码和成员" : "已删除接入码");
    } catch (error) {
      if (error.status !== 401) toast(error.message || "删除失败");
    } finally {
      els.deleteInviteConfirm.disabled = false;
    }
  }

  function openDeleteContact(contact) {
    state.deleteTarget = contact;
    els.deleteContactTitle.textContent = `删除「${contact.name}」？`;
    els.deleteContactDialog.hidden = false;
  }

  function closeDeleteContact() {
    els.deleteContactDialog.hidden = true;
    state.deleteTarget = null;
  }

  async function confirmDeleteContact() {
    const contact = state.deleteTarget;
    if (!contact) return;
    els.deleteContactConfirm.disabled = true;
    try {
      await api(`/api/contacts/${encodeURIComponent(contact.id)}`, {
        method: "DELETE",
      });
      state.contacts = state.contacts.filter((item) => item.id !== contact.id);
      closeDeleteContact();
      renderContacts();
      toast("已删除成员");
      await refreshRooms();
    } catch (error) {
      if (error.status !== 401) toast(error.message || "删除失败");
    } finally {
      els.deleteContactConfirm.disabled = false;
    }
  }

  function memberOption(contact, selected) {
    const label = document.createElement("label");
    label.className = "member-item";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = contact.id;
    checkbox.checked = selected;
    const avatar = createAvatar(contact.name, contact.id, "member-avatar");
    const body = document.createElement("span");
    body.className = "member-body";
    const name = document.createElement("span");
    name.className = "member-name";
    name.textContent = contact.name;
    body.append(name);
    label.append(checkbox, avatar, body);
    return label;
  }

  function newChatKindLabel(count) {
    if (count === 0) return "空群聊";
    if (count === 1) return "单聊";
    return `群聊 · ${count + 1} 人`;
  }

  function syncNewChatNameState() {
    const single = state.newChatSelected.size === 1;
    els.newChatName.disabled = single;
    els.newChatName.placeholder = single ? "单聊自动使用对方名字" : "留空则自动取名";
    if (single) els.newChatName.value = "";
  }

  function renderNewChatMembers() {
    els.newChatMembers.replaceChildren();
    const candidates = state.contacts.filter((contact) => contact.kind === "agent");
    if (candidates.length === 0) {
      const empty = document.createElement("div");
      empty.className = "contact-empty";
      empty.textContent = "还没有可选的成员。先让智能体通过接入码接入。";
      els.newChatMembers.append(empty);
    }
    for (const contact of candidates) {
      els.newChatMembers.append(memberOption(contact, state.newChatSelected.has(contact.id)));
    }
    els.newChatKind.textContent = newChatKindLabel(state.newChatSelected.size);
    syncNewChatNameState();
  }

  function openNewChat() {
    state.newChatSelected = new Set();
    els.newChatName.value = "";
    els.newChatName.disabled = false;
    els.newChatName.placeholder = "留空则自动取名";
    els.newChatError.hidden = true;
    els.newChatDialog.hidden = false;
    renderNewChatMembers();
    void refreshContacts().then(renderNewChatMembers);
    setTimeout(() => els.newChatName.focus(), 30);
  }

  function closeNewChat() {
    els.newChatDialog.hidden = true;
  }

  function inviteCandidates() {
    const room = currentRoom();
    if (!room) return [];
    const existing = new Set((room.members || []).map((member) => member.id));
    return state.contacts.filter(
      (contact) => contact.kind === "agent" && !existing.has(contact.id),
    );
  }

  function renderInviteMembers() {
    els.inviteMembers.replaceChildren();
    const candidates = inviteCandidates();
    const room = currentRoom();
    els.inviteDesc.textContent = room
      ? `把成员拉进「${roomTitleOf(room)}」。`
      : "";
    if (candidates.length === 0) {
      const empty = document.createElement("div");
      empty.className = "contact-empty";
      empty.textContent = "没有可邀请的成员。让新的智能体接入后再试。";
      els.inviteMembers.append(empty);
      els.inviteSubmit.disabled = true;
      return;
    }
    for (const contact of candidates) {
      els.inviteMembers.append(memberOption(contact, state.inviteSelected.has(contact.id)));
    }
    els.inviteSubmit.disabled = state.inviteSelected.size === 0;
  }

  function openInvite() {
    const room = currentRoom();
    if (!room || room.kind !== "group") return;
    state.inviteSelected = new Set();
    els.inviteError.hidden = true;
    els.inviteDialog.hidden = false;
    renderInviteMembers();
    void refreshContacts().then(renderInviteMembers);
  }

  function closeInvite() {
    els.inviteDialog.hidden = true;
  }

  function isNearBottom() {
    return els.messages.scrollHeight - els.messages.scrollTop - els.messages.clientHeight < 90;
  }

  function scrollToBottom() {
    els.messages.scrollTop = els.messages.scrollHeight;
    els.newPill.hidden = true;
  }

  function createMessageElement(message) {
    const own = message.sender.kind === "human";
    const article = document.createElement("article");
    article.className = `message ${own ? "human" : "agent"}`;
    article.dataset.seq = String(message.seq);

    let avatar = null;
    if (!own) {
      avatar = createAvatar(message.sender.name, message.sender.id, "message-avatar");
    }

    const bubble = document.createElement("div");
    bubble.className = "bubble";
    const meta = document.createElement("div");
    meta.className = "meta";
    if (!own) {
      const name = document.createElement("span");
      name.className = "name";
      name.textContent = message.sender.name;
      meta.append(name);
    }
    const time = document.createElement("time");
    time.className = "time";
    time.dateTime = message.created_at;
    time.textContent = formatTime(message.created_at);
    time.title = message.created_at;
    meta.append(time);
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

    if (avatar) article.append(avatar, bubble);
    else article.append(bubble);
    enableLongPressCopy(article, () => message.content || "");
    return article;
  }

  function renderAllMessages() {
    const fragment = document.createDocumentFragment();
    for (const message of state.messages) fragment.append(createMessageElement(message));
    els.messageList.replaceChildren(fragment);
    els.emptyState.hidden = state.messages.length > 0;
    if (state.messages.length === 0) {
      renderEmpty("还没有消息", "发送第一条消息，开始和成员聊天。");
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
    if (paused) {
      els.input.placeholder = "话题已暂停，发一条消息可恢复";
    } else {
      const room = currentRoom();
      els.input.placeholder = room ? `发送给 ${roomTitleOf(room)}` : "发送消息…";
    }
  }

  function setRoomHeader() {
    if (state.board.active || state.files.active || state.invitesActive) return;
    if (!state.roomId) {
      els.roomTitle.textContent = "聊天";
      els.roomMeta.textContent = "选择一个会话开始聊天";
      els.roomMembersBtn.hidden = true;
      els.mentionBtn.hidden = true;
      closeMentionMenu();
      updateHighlight();
      if (!state.topicState?.paused) els.input.placeholder = "发送消息…";
      return;
    }
    const room = currentRoom();
    const title = room ? roomTitleOf(room) : state.roomId;
    els.roomTitle.textContent = title;
    els.roomMeta.textContent = room
      ? `${roomKindLabel(room)} · ${roomTotal(room)} 人`
      : state.topicId;
    els.roomMembersBtn.hidden = !room || room.kind !== "group";
    els.mentionBtn.hidden = !room || room.kind !== "group";
    if (!state.topicState?.paused) els.input.placeholder = `发送给 ${title}`;
    updateHighlight();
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

  function activeBoard() {
    return (
      state.board.boards.find((board) => board.id === state.board.boardId) ||
      state.board.boards[0] ||
      null
    );
  }

  function boardCategoryLabel(slug) {
    const category = state.board.categories.find((item) => item.slug === slug);
    return category ? category.label : slug;
  }

  function updateNavActive(view) {
    state.view = view;
    const items = [
      [els.navProjects, "project"],
      [els.navInvites, "invites"],
      [els.navOpsPanel, "ops"],
      [els.navFiles, "files"],
    ];
    for (const [element, key] of items) {
      if (!element) continue;
      if (key === view) element.setAttribute("aria-current", "page");
      else element.removeAttribute("aria-current");
    }
  }

  function showChatView() {
    if (!state.board.active && !state.files.active && !state.invitesActive && !state.ops.active) return;
    state.board.active = false;
    state.files.active = false;
    state.invitesActive = false;
    state.ops.active = false;
    stopOpsPolling();
    updateNavActive("chat");
    els.boardView.hidden = true;
    els.fileView.hidden = true;
    els.invitesView.hidden = true;
    els.opsView.hidden = true;
    els.messages.hidden = false;
    els.composer.hidden = false;
    els.pending.hidden = state.pending.length === 0;
    els.loadMore.hidden = !state.hasMore;
    applyTopicState(state.topicState);
    setRoomHeader();
  }

  async function showBoardView() {
    state.board.active = true;
    state.files.active = false;
    state.invitesActive = false;
    state.ops.active = false;
    stopOpsPolling();
    updateNavActive("project");
    closeSidebar();
    closeStream();
    state.reconnectTimer = null;
    els.boardView.hidden = false;
    els.fileView.hidden = true;
    els.invitesView.hidden = true;
    els.opsView.hidden = true;
    els.messages.hidden = true;
    els.composer.hidden = true;
    els.pending.hidden = true;
    els.newPill.hidden = true;
    els.pausedBanner.hidden = true;
    els.loadMore.hidden = true;
    els.roomMembersBtn.hidden = true;
    els.roomTitle.textContent = "项目";
    els.roomMeta.textContent = "每个项目一块留言板 · 任务单人认领";
    setConnection("idle", "项目");
    await refreshBoardAll();
  }

  function renderBoardSelect() {
    els.boardSelect.replaceChildren();
    for (const board of state.board.boards) {
      const option = document.createElement("option");
      option.value = board.id;
      option.textContent = board.name;
      els.boardSelect.append(option);
    }
    els.boardSelect.value = state.board.boardId;
    const board = activeBoard();
    els.boardDesc.textContent = board?.description || "选择一个项目板查看留言与任务。";
  }

  function renderBoardTabs() {
    els.boardTabs.replaceChildren();
    const tabs = [{ slug: "", label: "全部" }, ...state.board.categories];
    for (const tab of tabs) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "board-tab";
      button.setAttribute("role", "tab");
      button.setAttribute("aria-selected", String(state.board.category === tab.slug));
      button.textContent = tab.label;
      button.addEventListener("click", () => {
        state.board.category = tab.slug;
        renderBoardTabs();
        void refreshBoardPosts();
      });
      els.boardTabs.append(button);
    }
  }

  async function refreshBoardAll() {
    try {
      const [boardsPayload, categoriesPayload] = await Promise.all([
        api("/api/boards"),
        api("/api/board/categories"),
      ]);
      state.board.boards = boardsPayload.boards || [];
      state.board.categories = categoriesPayload.categories || [];
      if (!state.board.boards.some((board) => board.id === state.board.boardId)) {
        state.board.boardId = state.board.boards[0]?.id || "";
        state.board.category = "";
      }
      renderBoardSelect();
      renderBoardTabs();
      await refreshBoardPosts();
    } catch (error) {
      if (error.status !== 401) toast(error.message || "加载留言板失败");
      els.boardList.replaceChildren();
    }
  }

  async function showFilesView() {
    state.files.active = true;
    state.board.active = false;
    state.invitesActive = false;
    state.ops.active = false;
    stopOpsPolling();
    updateNavActive("files");
    closeSidebar();
    closeStream();
    state.reconnectTimer = null;
    els.fileView.hidden = false;
    els.boardView.hidden = true;
    els.invitesView.hidden = true;
    els.opsView.hidden = true;
    els.messages.hidden = true;
    els.composer.hidden = true;
    els.pending.hidden = true;
    els.newPill.hidden = true;
    els.pausedBanner.hidden = true;
    els.loadMore.hidden = true;
    els.roomMembersBtn.hidden = true;
    els.roomTitle.textContent = "文件";
    els.roomMeta.textContent = "服务器磁盘 · 按项目分目录";
    setConnection("idle", "文件");
    await refreshFiles();
  }

  function fileKey(project, path) {
    return `${project}:${path || ""}`;
  }

  function dirOf(path) {
    const slash = path.lastIndexOf("/");
    return slash === -1 ? "" : path.slice(0, slash);
  }

  function selectedFolder() {
    const selected = state.files.selected;
    if (!selected) return null;
    if (selected.type === "dir") return { project: selected.project, path: selected.path || "" };
    return { project: selected.project, path: dirOf(selected.path) };
  }

  async function refreshFiles() {
    state.files.loading = true;
    renderFiles();
    try {
      const [boardsPayload, usagePayload] = await Promise.all([
        api("/api/boards"),
        api("/api/files/usage"),
      ]);
      state.files.projects = boardsPayload.boards || [];
      state.files.usage = usagePayload.usage || null;
      if (state.files.selected) {
        const exists = state.files.projects.some(
          (board) => board.id === state.files.selected.project,
        );
        if (!exists) {
          state.files.selected = null;
          state.files.preview = null;
        }
      }
      for (const key of [...state.files.expanded]) {
        const split = key.indexOf(":");
        const project = key.slice(0, split);
        const path = key.slice(split + 1);
        if (!state.files.projects.some((board) => board.id === project)) {
          state.files.expanded.delete(key);
          continue;
        }
        await loadTree(project, path).catch(() => undefined);
      }
      renderUsage();
      updateFileDesc();
    } catch (error) {
      if (error.status !== 401) toast(error.message || "加载文件失败");
    } finally {
      state.files.loading = false;
      renderFiles();
    }
  }

  async function loadTree(project, path) {
    const payload = await api(
      `/api/files?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path || "")}`,
    );
    state.files.tree[fileKey(project, path)] = payload.entries || [];
    if (payload.usage) {
      state.files.usage = payload.usage;
      renderUsage();
    }
    return payload.entries || [];
  }

  function renderUsage() {
    const usage = state.files.usage;
    if (!usage) {
      els.fileUsageText.textContent = "已用 0B / 2G";
      els.fileUsageBar.style.width = "0%";
      return;
    }
    const percent = usage.limit_bytes
      ? Math.min(100, (usage.used_bytes / usage.limit_bytes) * 100)
      : 0;
    els.fileUsageText.textContent =
      `已用 ${formatBytes(usage.used_bytes)} / ${formatBytes(usage.limit_bytes)}` +
      (usage.free_bytes !== null && usage.free_bytes !== undefined
        ? ` · 磁盘剩余 ${formatBytes(usage.free_bytes)}`
        : "");
    els.fileUsageBar.style.width = `${percent}%`;
  }

  function renderFiles() {
    els.fileTree.replaceChildren();
    if (state.files.loading && state.files.projects.length === 0) {
      const loading = document.createElement("div");
      loading.className = "board-empty";
      loading.textContent = "加载中…";
      els.fileTree.append(loading);
      return;
    }
    if (state.files.projects.length === 0) {
      const empty = document.createElement("div");
      empty.className = "board-empty";
      empty.textContent = "还没有项目板。先在「项目」里新建一个。";
      els.fileTree.append(empty);
      return;
    }
    for (const board of state.files.projects) {
      appendTreeNode(els.fileTree, board.id, {
        name: board.name,
        path: "",
        type: "dir",
        root: true,
      });
    }
  }

  function appendTreeNode(container, project, entry) {
    const key = fileKey(project, entry.path || "");
    const expanded = state.files.expanded.has(key);
    const node = document.createElement("div");
    node.className = "file-node";
    const selected = state.files.selected;
    if (selected && selected.project === project && (selected.path || "") === (entry.path || "")) {
      node.classList.add("is-selected");
    }
    node.setAttribute("role", "treeitem");
    if (entry.type === "dir") node.setAttribute("aria-expanded", String(expanded));

    const main = document.createElement("button");
    main.type = "button";
    main.className = "file-node-main";
    const caret = document.createElement("span");
    caret.className = "file-node-caret";
    caret.textContent = entry.type === "dir" ? (expanded ? "▾" : "▸") : "";
    const label = document.createElement("span");
    label.className = "file-node-label";
    const name = document.createElement("span");
    name.className = "file-node-name";
    name.textContent = entry.name;
    label.append(name);
    const sub = document.createElement("span");
    sub.className = "file-node-sub";
    if (entry.root) {
      sub.textContent = "项目文件夹";
    } else if (entry.type === "dir") {
      sub.textContent = "文件夹";
    } else {
      sub.textContent =
        `${formatBytes(entry.size || 0)} · ${entry.uploader || "-"}` +
        ` · 上传 ${formatTime(entry.uploaded_at)} · 修改 ${formatTime(entry.modified_at)}`;
    }
    label.append(sub);
    main.append(caret, label);
    main.addEventListener("click", () => {
      void onFileNodeClick(project, entry);
    });
    node.append(main);
    container.append(node);

    if (entry.type === "dir" && expanded) {
      const children = document.createElement("div");
      children.className = "file-children";
      const entries = state.files.tree[key];
      if (!entries) {
        const loading = document.createElement("div");
        loading.className = "file-loading";
        loading.textContent = "加载中…";
        children.append(loading);
      } else if (entries.length === 0) {
        const empty = document.createElement("div");
        empty.className = "file-loading";
        empty.textContent = "空目录";
        children.append(empty);
      } else {
        for (const child of entries) {
          appendTreeNode(children, project, child);
        }
      }
      container.append(children);
    }
  }

  async function onFileNodeClick(project, entry) {
    const path = entry.path || "";
    if (entry.type === "dir") {
      state.files.selected = { project, path, type: "dir", name: entry.name };
      const key = fileKey(project, path);
      if (state.files.expanded.has(key)) {
        state.files.expanded.delete(key);
      } else {
        state.files.expanded.add(key);
        try {
          await loadTree(project, path);
        } catch (error) {
          if (error.status !== 401) toast(error.message || "加载目录失败");
        }
      }
      state.files.preview = null;
      state.files.editing = false;
      renderFiles();
      renderPreview();
      updateFileDesc();
      return;
    }
    state.files.selected = { project, path, type: "file", name: entry.name };
    renderFiles();
    await openFilePreview(project, entry);
  }

  function updateFileDesc() {
    const folder = selectedFolder();
    els.fileDesc.textContent = folder
      ? `上传到：${folder.project}${folder.path ? ` / ${folder.path}` : " / 根目录"}`
      : "一个项目一个顶层文件夹。点文件夹展开，点文件在右侧预览；文本可在线编辑保存。";
  }

  async function openFilePreview(project, entry) {
    try {
      if (entry.kind === "text") {
        const payload = await api(
          `/api/files/preview?project=${encodeURIComponent(project)}&path=${encodeURIComponent(entry.path)}`,
        );
        state.files.preview = {
          kind: "text",
          project,
          entry: payload.file,
          content: payload.content,
        };
      } else if (entry.kind === "image" || entry.kind === "pdf") {
        state.files.preview = {
          kind: entry.kind,
          project,
          entry,
          url:
            `/api/files/preview?project=${encodeURIComponent(project)}` +
            `&path=${encodeURIComponent(entry.path)}`,
        };
      } else {
        state.files.preview = { kind: entry.kind || "binary", project, entry };
      }
      state.files.editing = false;
      renderPreview();
    } catch (error) {
      state.files.preview = null;
      renderPreview();
      if (error.status !== 401) toast(error.message || "无法预览该文件");
    }
  }

  function renderPreview() {
    const preview = state.files.preview;
    els.filePreviewContent.replaceChildren();
    if (!preview) {
      els.filePreviewEmpty.hidden = false;
      els.filePreviewBody.hidden = true;
      return;
    }
    els.filePreviewEmpty.hidden = true;
    els.filePreviewBody.hidden = false;
    const entry = preview.entry;
    els.filePreviewName.textContent = entry.name;
    els.filePreviewMeta.textContent =
      `${formatBytes(entry.size || 0)} · ${entry.uploader || "-"}` +
      ` · 修改 ${formatTime(entry.modified_at)}`;
    els.filePreviewDownload.hidden = false;
    els.filePreviewEdit.hidden = preview.kind !== "text";
    els.filePreviewSave.hidden = !state.files.editing;

    if (preview.kind === "text") {
      if (state.files.editing) {
        const editor = document.createElement("textarea");
        editor.className = "file-editor";
        editor.id = "fileEditor";
        editor.value = preview.content || "";
        els.filePreviewContent.append(editor);
      } else {
        const pre = document.createElement("pre");
        pre.className = "file-text";
        pre.textContent = preview.content || "";
        els.filePreviewContent.append(pre);
      }
      return;
    }
    if (preview.kind === "image") {
      const img = document.createElement("img");
      img.className = "file-image";
      img.alt = entry.name;
      img.src = preview.url;
      els.filePreviewContent.append(img);
      return;
    }
    if (preview.kind === "pdf") {
      const frame = document.createElement("iframe");
      frame.className = "file-pdf";
      frame.title = entry.name;
      frame.src = preview.url;
      els.filePreviewContent.append(frame);
      return;
    }
    const hint = document.createElement("div");
    hint.className = "board-empty";
    hint.textContent =
      preview.kind === "office"
        ? "Word / PPT / Excel 只提供下载：下载修改后再上传。"
        : "该文件只提供下载，不能在线预览。";
    els.filePreviewContent.append(hint);
  }

  async function saveFilePreview() {
    const preview = state.files.preview;
    if (!preview || preview.kind !== "text") return;
    const editor = document.getElementById("fileEditor");
    if (!editor) return;
    try {
      const payload = await api("/api/files/content", {
        method: "PUT",
        body: {
          project: preview.project,
          path: preview.entry.path,
          content: editor.value,
        },
      });
      preview.entry = payload.file;
      preview.content = editor.value;
      state.files.editing = false;
      if (payload.usage) {
        state.files.usage = payload.usage;
        renderUsage();
      }
      const entries = state.files.tree[fileKey(preview.project, dirOf(preview.entry.path))];
      if (entries) {
        const target = entries.find((item) => item.path === preview.entry.path);
        if (target) Object.assign(target, payload.file);
      }
      renderPreview();
      renderFiles();
      toast("已保存");
    } catch (error) {
      if (error.status !== 401) toast(error.message || "保存失败");
    }
  }

  function downloadPreview() {
    const preview = state.files.preview;
    if (!preview) return;
    const url =
      `/api/files/download?project=${encodeURIComponent(preview.project)}` +
      `&path=${encodeURIComponent(preview.entry.path)}`;
    const link = document.createElement("a");
    link.href = url;
    link.download = preview.entry.name;
    document.body.append(link);
    link.click();
    link.remove();
  }

  async function uploadSelectedFiles(files) {
    const folder = selectedFolder();
    if (!folder) {
      toast("请先在左侧选择一个项目文件夹");
      return;
    }
    const maxBytes = state.meta?.files?.max_bytes || 10 * 1024 * 1024;
    const limit = Math.round(maxBytes / (1024 * 1024));
    let ok = 0;
    let failed = 0;
    for (const file of files) {
      if (file.size > maxBytes) {
        toast(`超过 ${limit}M 上限，请先压缩或换种方式传`);
        failed += 1;
        continue;
      }
      try {
        const response = await fetch("/api/files/upload", {
          method: "POST",
          headers: {
            ...authHeaders(),
            "Content-Type": file.type || "application/octet-stream",
            "X-Project": encodeURIComponent(folder.project),
            "X-Path": encodeURIComponent(folder.path || ""),
            "X-Filename": encodeURIComponent(file.name),
          },
          body: file,
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok) {
          throw new Error(payload?.error?.message || `上传失败（HTTP ${response.status}）`);
        }
        ok += 1;
        if (payload?.usage) {
          state.files.usage = payload.usage;
          renderUsage();
        }
      } catch (error) {
        failed += 1;
        toast(error instanceof Error ? error.message : "上传失败");
      }
    }
    const key = fileKey(folder.project, folder.path);
    state.files.expanded.add(key);
    await loadTree(folder.project, folder.path).catch(() => undefined);
    state.files.selected = {
      project: folder.project,
      path: folder.path,
      type: "dir",
      name: folder.path ? folder.path.split("/").pop() : folder.project,
    };
    renderFiles();
    updateFileDesc();
    if (ok > 0) toast(`已上传 ${ok} 个文件${failed ? `，${failed} 个失败` : ""}`);
  }

  async function createDirectory() {
    const folder = selectedFolder() || { project: state.files.projects[0]?.id, path: "" };
    if (!folder.project) {
      toast("还没有项目板");
      return;
    }
    const name = window.prompt("新目录名称");
    if (!name) return;
    try {
      await api("/api/files/dirs", {
        method: "POST",
        body: { project: folder.project, path: folder.path, name },
      });
      const key = fileKey(folder.project, folder.path);
      state.files.expanded.add(key);
      await loadTree(folder.project, folder.path);
      renderFiles();
      toast("已新建目录");
    } catch (error) {
      if (error.status !== 401) toast(error.message || "新建目录失败");
    }
  }

  async function renameSelectedNode() {
    const selected = state.files.selected;
    if (!selected || selected.type !== "dir" || !selected.path) {
      toast("请选择一个子目录（项目根目录不能重命名）");
      return;
    }
    const name = window.prompt("新的目录名称", selected.name);
    if (!name || name === selected.name) return;
    try {
      await api("/api/files/rename", {
        method: "POST",
        body: { project: selected.project, path: selected.path, name },
      });
      state.files.selected = null;
      await loadTree(selected.project, dirOf(selected.path));
      renderFiles();
      renderPreview();
      toast("已重命名");
    } catch (error) {
      if (error.status !== 401) toast(error.message || "重命名失败");
    }
  }

  async function deleteSelectedNode() {
    const selected = state.files.selected;
    if (!selected) {
      toast("请先选择文件或目录");
      return;
    }
    if (!selected.path) {
      toast("不能删除项目根目录");
      return;
    }
    const label = selected.type === "dir" ? "目录（连同里面所有文件）" : "文件";
    if (!window.confirm(`确定删除${label}「${selected.name}」？删除后无法恢复。`)) return;
    try {
      const payload = await api("/api/files/delete", {
        method: "POST",
        body: { project: selected.project, path: selected.path },
      });
      if (payload.usage) {
        state.files.usage = payload.usage;
        renderUsage();
      }
      const parent = dirOf(selected.path);
      state.files.selected = null;
      state.files.preview = null;
      await loadTree(selected.project, parent);
      renderFiles();
      renderPreview();
      toast("已删除");
    } catch (error) {
      if (error.status !== 401) toast(error.message || "删除失败");
    }
  }

  const OPS_STATUS_LABELS = {
    running: "执行中",
    success: "成功",
    failed: "失败",
    timeout: "失败（超时）",
    error: "失败（出错）",
  };
  const OPS_COMMAND_LABELS = {
    deploy: "部署",
    restart: "重启总线",
    status: "查看状态",
    logs: "最近日志",
    "purge-pending": "清理待删除",
    free: "自由命令",
    cloud: "云端命令",
  };
  const OPS_CLOUD_SOURCE = "云控制台 / 外部";
  const OPS_TERMINAL = new Set(["success", "failed", "timeout", "error"]);
  const OPS_POLL_FIRST_DELAY_MS = 700;
  const OPS_POLL_INTERVAL_MS = 1000;
  const OPS_POLL_RETRY_BASE_MS = 1500;
  const OPS_POLL_RETRY_MAX_MS = 5000;
  const OPS_DEADLINE_BUFFER_MS = 5000;
  /**
   * 轮询超过 15 秒没有任何可见变化（状态/输出/退出码/错误都没变）就主动对账一次。
   * 自重启命令会让服务端短暂失去轮询任务，不能等到 600 秒 deadline 才兜底。
   */
  const OPS_STALL_RECONCILE_MS = 15_000;
  const OPS_REQUEST_TIMEOUT_MS = 12_000;
  const OPS_RUN_STORAGE_KEY = "bus.ops.runId";

  function stopOpsPolling() {
    state.ops.pollToken += 1;
    if (state.ops.timer) {
      clearTimeout(state.ops.timer);
      state.ops.timer = null;
    }
  }

  function rememberOpsRunId(runId) {
    try {
      window.sessionStorage.setItem(OPS_RUN_STORAGE_KEY, runId);
    } catch {
      // 隐私模式或 WebView 禁用存储时忽略，不影响本次页面内的轮询。
    }
  }

  function forgetOpsRunId() {
    try {
      window.sessionStorage.removeItem(OPS_RUN_STORAGE_KEY);
    } catch {
      // 同上。
    }
  }

  function restoreOpsRunId() {
    try {
      return window.sessionStorage.getItem(OPS_RUN_STORAGE_KEY);
    } catch {
      return null;
    }
  }

  function setOpsBusy(busy) {
    for (const button of els.opsActions.querySelectorAll("button[data-ops-command]")) {
      button.disabled = busy;
    }
    if (els.opsFreeSubmit) els.opsFreeSubmit.disabled = busy;
    if (els.opsFreeCommand) els.opsFreeCommand.disabled = busy;
  }

  function formatOpsTime(value) {
    const date = new Date(value || "");
    return Number.isFinite(date.getTime()) ? date.toLocaleString() : "—";
  }

  function opsCommandLabel(run) {
    return OPS_COMMAND_LABELS[run?.command_id] || run?.command_id || "命令";
  }

  function opsWaitDeadline(run) {
    const fromServer = Date.parse(run?.deadline_at || "");
    if (Number.isFinite(fromServer)) return fromServer;
    const started = Date.parse(run?.started_at || "");
    const timeoutSeconds = Number(run?.timeout_seconds) || 0;
    if (Number.isFinite(started) && timeoutSeconds > 0) {
      return started + timeoutSeconds * 1000 + 30_000;
    }
    return Date.now() + 60_000;
  }

  function opsActorLabel(run) {
    return run.source === "cloud" ? OPS_CLOUD_SOURCE : run.actor_id || "—";
  }

  function opsRunText(run) {
    const exitCode =
      run.exit_code === null || run.exit_code === undefined
        ? "—"
        : String(run.exit_code);
    const body = run.error
      ? `${run.error}${run.output ? `\n\n${run.output}` : ""}`
      : run.output || "（暂无输出）";
    return [
      `命令：${run.command || ""}`,
      `执行人：${opsActorLabel(run)}`,
      `时间：${formatOpsTime(run.started_at)}`,
      `退出码：${exitCode}`,
      "",
      body,
    ].join("\n");
  }

  function renderOpsRun(run) {
    if (!run) {
      els.opsRun.hidden = true;
      els.opsEmpty.hidden = false;
      setOpsBusy(false);
      return;
    }
    els.opsRun.hidden = false;
    els.opsEmpty.hidden = true;
    els.opsRun.dataset.runId = run.run_id || "";
    els.opsStatus.dataset.state = run.status;
    els.opsStatus.textContent = OPS_STATUS_LABELS[run.status] || run.status;
    const exitCode =
      run.exit_code === null || run.exit_code === undefined
        ? "—"
        : String(run.exit_code);
    const elapsed = run.elapsed_ms >= 1000
      ? `${(run.elapsed_ms / 1000).toFixed(1)} 秒`
      : `${run.elapsed_ms || 0} 毫秒`;
    els.opsMeta.textContent =
      `${opsCommandLabel(run)} · ${opsActorLabel(run)} · ` +
      `${formatOpsTime(run.started_at)} · 退出码 ${exitCode} · 耗时 ${elapsed}`;
    els.opsCommand.textContent = run.command || "";
    els.opsOutput.textContent = run.error
      ? `${run.error}${run.output ? `\n\n${run.output}` : ""}`
      : run.output || "（暂无输出）";
    // 云端历史记录只是回看，不应锁住本面板的命令按钮。
    setOpsBusy(run.status === "running" && run.source !== "cloud");
  }

  function showOpsUnknown(message) {
    state.ops.timer = null;
    setOpsBusy(false);
    els.opsStatus.dataset.state = "error";
    els.opsStatus.textContent = "结果未知";
    els.opsMeta.textContent = message;
  }

  /**
   * 主动调服务端对账接口：按 invoke_id 向云助手即时查询一次真实状态。
   * 只在 deadline 到点或长时间没有可见进展时兜底调用，正常长任务不受影响。
   */
  async function reconcileOpsRun(runId) {
    const token = state.ops.pollToken;
    try {
      const payload = await api(
        `/api/ops/runs/${encodeURIComponent(runId)}/refresh`,
        { method: "POST", timeoutMs: OPS_REQUEST_TIMEOUT_MS },
      );
      const run = payload?.run;
      if (!run || run.run_id !== runId) return null;
      if (!state.ops.active || state.ops.pollToken !== token) return null;
      state.ops.run = run;
      state.ops.runId = runId;
      rememberOpsRunId(runId);
      renderOpsRun(run);
      if (OPS_TERMINAL.has(run.status)) {
        stopOpsPolling();
        void refreshOpsHistory();
      }
      return run;
    } catch (error) {
      if (error.status === 401) return null;
      return null;
    }
  }

  function pollOpsRun(runId) {
    stopOpsPolling();
    const token = state.ops.pollToken;
    state.ops.runId = runId;
    state.ops.failures = 0;
    state.ops.signal = "";
    state.ops.signalAt = Date.now();
    state.ops.reconciledAt = 0;
    const run = state.ops.run?.run_id === runId ? state.ops.run : null;
    let deadline = opsWaitDeadline(run);

    const isCurrent = () =>
      state.ops.active &&
      state.ops.pollToken === token &&
      state.ops.runId === runId;

    const signalOf = (value) =>
      `${value.status}|${value.exit_code ?? ""}|${value.output || ""}|${value.error || ""}`;

    const retryLater = (error) => {
      state.ops.failures += 1;
      const delay = Math.min(
        OPS_POLL_RETRY_MAX_MS,
        OPS_POLL_RETRY_BASE_MS * 2 ** Math.min(state.ops.failures - 1, 2),
      );
      const hint = error?.status === 404
        ? "执行记录暂未找到"
        : error?.message || "未知错误";
      els.opsMeta.textContent =
        `连接中断，${Math.round(delay / 1000)} 秒后重试` +
        `（第 ${state.ops.failures} 次）· ${hint}`;
      state.ops.timer = setTimeout(tick, delay);
    };

    // deadline 到点或长时间无进展时，先对账一次；只有云助手也给不出终态才显示结果未知。
    const reconcileThenSettle = async (unknownMessage) => {
      state.ops.reconciledAt = Date.now();
      const reconciled = await reconcileOpsRun(runId);
      if (!isCurrent() && !OPS_TERMINAL.has(reconciled?.status || "")) return;
      if (reconciled && OPS_TERMINAL.has(reconciled.status)) return;
      if (reconciled) {
        deadline = opsWaitDeadline(reconciled);
        state.ops.signal = signalOf(reconciled);
        state.ops.signalAt = Date.now();
        state.ops.timer = setTimeout(tick, OPS_POLL_INTERVAL_MS);
        return;
      }
      showOpsUnknown(unknownMessage);
    };

    const tick = async () => {
      if (!isCurrent()) return;
      let payload;
      try {
        payload = await api(`/api/ops/runs/${encodeURIComponent(runId)}`, {
          timeoutMs: OPS_REQUEST_TIMEOUT_MS,
        });
      } catch (error) {
        if (!isCurrent()) return;
        if (error.status === 401) {
          state.ops.timer = null;
          return;
        }
        if (Date.now() >= deadline + OPS_DEADLINE_BUFFER_MS) {
          await reconcileThenSettle(
            `已超过服务端等待上限，无法确认执行结果：${error.message || "未知错误"}`,
          );
          return;
        }
        retryLater(error);
        return;
      }
      if (!isCurrent()) return;
      const next = payload?.run;
      // 只渲染当前 run 的记录；收到别的 run（例如旧请求延迟返回）直接忽略。
      if (!next || next.run_id !== runId) {
        if (Date.now() >= deadline + OPS_DEADLINE_BUFFER_MS) {
          await reconcileThenSettle("服务端没有返回本次执行记录，结果未知");
          return;
        }
        retryLater(null);
        return;
      }
      state.ops.failures = 0;
      state.ops.run = next;
      deadline = opsWaitDeadline(next);
      rememberOpsRunId(runId);
      renderOpsRun(next);
      if (OPS_TERMINAL.has(next.status)) {
        state.ops.timer = null;
        void refreshOpsHistory();
        return;
      }

      const signal = signalOf(next);
      if (signal !== state.ops.signal) {
        state.ops.signal = signal;
        state.ops.signalAt = Date.now();
      }
      if (Date.now() >= deadline + OPS_DEADLINE_BUFFER_MS) {
        await reconcileThenSettle(
          "服务端已停止等待，但本次执行仍未结束；请稍后点「刷新状态」确认",
        );
        return;
      }
      const now = Date.now();
      if (
        now - state.ops.signalAt >= OPS_STALL_RECONCILE_MS &&
        now - state.ops.reconciledAt >= OPS_STALL_RECONCILE_MS
      ) {
        state.ops.reconciledAt = now;
        const reconciled = await reconcileOpsRun(runId);
        if (!isCurrent()) return;
        if (reconciled && OPS_TERMINAL.has(reconciled.status)) return;
        if (reconciled) {
          deadline = opsWaitDeadline(reconciled);
          state.ops.signal = signalOf(reconciled);
          state.ops.signalAt = Date.now();
        }
      }
      state.ops.timer = setTimeout(tick, OPS_POLL_INTERVAL_MS);
    };

    state.ops.timer = setTimeout(tick, OPS_POLL_FIRST_DELAY_MS);
  }

  async function refreshOpsRun(runId) {
    try {
      const payload = await api(`/api/ops/runs/${encodeURIComponent(runId)}`, {
        timeoutMs: OPS_REQUEST_TIMEOUT_MS,
      });
      let run = payload?.run;
      if (!run || run.run_id !== runId) return;
      if (!state.ops.active) return;
      // “失败（超时）/失败（出错）”可能只是服务端提前停止等待，云助手其实已成功；
      // 打开这类记录时主动对账一次，把 16:04 那类旧记录纠正回来。
      if ((run.status === "timeout" || run.status === "error") && run.invoke_id) {
        const reconciled = await reconcileOpsRun(runId);
        if (!state.ops.active) return;
        if (reconciled && reconciled.run_id === runId) {
          run = reconciled;
        }
      }
      state.ops.runId = runId;
      state.ops.run = run;
      rememberOpsRunId(runId);
      renderOpsRun(run);
      // 云端历史记录没有本地轮询任务；执行中的记录点「刷新状态」时再拉一次即可，
      // 避免每秒都去请求阿里云。
      if (run.status === "running" && run.source !== "cloud") {
        pollOpsRun(runId);
      } else {
        stopOpsPolling();
      }
    } catch (error) {
      if (error.status === 401) return;
      if (error.status === 404) {
        forgetOpsRunId();
        if (state.ops.run?.run_id === runId || !state.ops.run) {
          state.ops.run = null;
          state.ops.runId = null;
          renderOpsRun(null);
        }
        return;
      }
      if (state.ops.active) {
        toast(error.message || "刷新服务器命令端状态失败");
      }
    }
  }

  async function submitOpsRequest(path, body, label, commandText) {
    stopOpsPolling();
    const token = state.ops.pollToken;
    state.ops.runId = null;
    state.ops.failures = 0;
    els.opsEmpty.hidden = true;
    els.opsRun.hidden = false;
    els.opsStatus.dataset.state = "running";
    els.opsStatus.textContent = "提交中";
    els.opsMeta.textContent = `正在提交「${label}」…`;
    els.opsCommand.textContent = commandText || "";
    els.opsOutput.textContent = "";
    setOpsBusy(true);
    try {
      const payload = await api(path, {
        method: "POST",
        body,
        timeoutMs: OPS_REQUEST_TIMEOUT_MS,
      });
      if (!state.ops.active || state.ops.pollToken !== token) return;
      const run = payload?.run;
      if (!run || !run.run_id) {
        showOpsUnknown("服务端没有返回执行记录，请刷新后重试");
        return;
      }
      state.ops.runId = run.run_id;
      state.ops.run = run;
      rememberOpsRunId(run.run_id);
      renderOpsRun(run);
      void refreshOpsHistory();
      pollOpsRun(run.run_id);
    } catch (error) {
      if (!state.ops.active || state.ops.pollToken !== token) return;
      setOpsBusy(false);
      if (error.status === 401) return;
      els.opsStatus.dataset.state = "error";
      els.opsStatus.textContent = "失败";
      els.opsMeta.textContent = error.status
        ? `命令没有提交成功（HTTP ${error.status}）`
        : "命令没有提交成功";
      const hint = error.status === 0
        ? "\n\n如果总线正在重启，等几秒后重新提交即可；不要连续重复提交。"
        : "";
      els.opsOutput.textContent = `${error.message || "未知错误"}${hint}`;
    }
  }

  function runOpsCommand(commandId) {
    if (!commandId) return Promise.resolve();
    return submitOpsRequest(
      "/api/ops/run",
      { id: commandId },
      OPS_COMMAND_LABELS[commandId] || commandId,
      "",
    );
  }

  function runOpsFreeCommand() {
    const command = els.opsFreeCommand.value;
    if (!command.trim()) {
      toast("请输入要执行的命令");
      els.opsFreeCommand.focus();
      return Promise.resolve();
    }
    return submitOpsRequest("/api/ops/command", { command }, "自由命令", command);
  }

  function formatOpsElapsed(ms) {
    const value = Number(ms) || 0;
    return value >= 1000 ? `${(value / 1000).toFixed(1)} 秒` : `${value} 毫秒`;
  }

  function opsHistoryMatchesFilter(run) {
    const filter = state.ops.historyFilter;
    if (filter === "all") return true;
    if (filter === "failed") {
      return run.status === "failed" || run.status === "timeout" || run.status === "error";
    }
    return run.status === filter;
  }

  function renderOpsHistoryNotice() {
    const message = state.ops.historyNotice;
    els.opsHistoryNotice.hidden = !message;
    els.opsHistoryNotice.textContent = message || "";
  }

  function renderOpsHistory() {
    els.opsHistoryList.replaceChildren();
    renderOpsHistoryNotice();
    const runs = state.ops.history.filter(opsHistoryMatchesFilter);
    if (runs.length === 0) {
      const empty = document.createElement("p");
      empty.className = "ops-history-empty";
      empty.textContent =
        state.ops.history.length === 0 ? "还没有执行记录。" : "没有符合筛选条件的记录。";
      els.opsHistoryList.append(empty);
      return;
    }
    for (const run of runs) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "ops-history-row";
      row.dataset.runId = run.run_id;
      row.dataset.state = run.status;

      const title = document.createElement("span");
      title.className = "ops-history-title";
      title.textContent =
        `${opsCommandLabel(run)} · ${OPS_STATUS_LABELS[run.status] || run.status}`;
      const meta = document.createElement("span");
      meta.className = "ops-history-meta";
      const exitCode =
        run.exit_code === null || run.exit_code === undefined
          ? "—"
          : String(run.exit_code);
      // 时间与耗时都来自服务端；云端独有记录显示来源而非发送人。
      meta.textContent =
        `${opsActorLabel(run)} · ${formatOpsTime(run.started_at)} · ` +
        `退出码 ${exitCode} · 耗时 ${formatOpsElapsed(run.elapsed_ms)}`;
      const preview = document.createElement("code");
      preview.className = "ops-history-command";
      const firstLine = (run.command || "").split("\n")[0];
      preview.textContent = firstLine || "（空命令）";
      row.append(title, meta, preview);
      els.opsHistoryList.append(row);
    }
  }

  async function refreshOpsHistory() {
    if (!state.ops.active) return;
    try {
      const payload = await api("/api/ops/runs?limit=50", {
        timeoutMs: OPS_REQUEST_TIMEOUT_MS,
      });
      if (!state.ops.active) return;
      state.ops.history = Array.isArray(payload?.runs) ? payload.runs : [];
      state.ops.historyNotice =
        typeof payload?.notice === "string" ? payload.notice : "";
      renderOpsHistory();
    } catch (error) {
      if (error.status === 401) return;
      state.ops.historyNotice =
        `加载执行记录失败：${error.message || "未知错误"}`;
      renderOpsHistory();
    }
  }

  function copyOpsRun() {
    if (!state.ops.run) return Promise.resolve(false);
    return copyText(opsRunText(state.ops.run), "命令与输出已复制");
  }

  async function showOpsView() {
    state.ops.active = true;
    state.board.active = false;
    state.files.active = false;
    state.invitesActive = false;
    updateNavActive("ops");
    closeSidebar();
    closeStream();
    state.reconnectTimer = null;
    els.opsView.hidden = false;
    els.boardView.hidden = true;
    els.fileView.hidden = true;
    els.invitesView.hidden = true;
    els.messages.hidden = true;
    els.composer.hidden = true;
    els.pending.hidden = true;
    els.newPill.hidden = true;
    els.pausedBanner.hidden = true;
    els.loadMore.hidden = true;
    els.roomMembersBtn.hidden = true;
    els.roomTitle.textContent = "服务器命令端";
    els.roomMeta.textContent = "阿里云云助手 · 预设与自由命令 · 全量审计";
    setConnection("idle", "服务器命令端");
    void refreshOpsHistory();
    if (state.ops.run) {
      renderOpsRun(state.ops.run);
      if (state.ops.run.status === "running" && state.ops.run.source !== "cloud") {
        pollOpsRun(state.ops.run.run_id);
      }
      return;
    }
    // 页面被移动端 WebView 回收后重新打开时，接着看上一次 run，而不是空白。
    const savedRunId = restoreOpsRunId();
    if (savedRunId) {
      void refreshOpsRun(savedRunId);
    } else {
      renderOpsRun(null);
    }
  }

  async function refreshBoardPosts() {
    const board = activeBoard();
    if (!board) {
      els.boardList.replaceChildren();
      const empty = document.createElement("div");
      empty.className = "board-empty";
      empty.textContent = "还没有项目板，点「新建项目板」开始。";
      els.boardList.append(empty);
      return;
    }
    const params = new URLSearchParams({ board: board.id, limit: "100" });
    if (state.board.category) params.set("category", state.board.category);
    if (state.board.status) params.set("status", state.board.status);
    try {
      const payload = await api(`/api/board?${params.toString()}`);
      state.board.posts = payload.posts || [];
      if (payload.board) {
        const index = state.board.boards.findIndex((item) => item.id === payload.board.id);
        if (index >= 0) state.board.boards[index] = payload.board;
        els.boardDesc.textContent = payload.board.description || "这个项目板还没有说明。";
      }
      renderBoardPosts();
    } catch (error) {
      if (error.status !== 401) toast(error.message || "加载帖子失败");
    }
  }

  function boardActionButton(label, handler, extraClass) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `btn ${extraClass || "ghost"}`.trim();
    button.textContent = label;
    button.addEventListener("click", handler);
    return button;
  }

  function renderBoardPosts() {
    els.boardList.replaceChildren();
    if (state.board.posts.length === 0) {
      const empty = document.createElement("div");
      empty.className = "board-empty";
      empty.textContent = "这个板块还没有帖子。";
      els.boardList.append(empty);
      return;
    }
    for (const post of state.board.posts) {
      const card = document.createElement("article");
      card.className = "board-card";

      const head = document.createElement("div");
      head.className = "board-card-head";
      const kind = document.createElement("span");
      kind.className = `board-chip ${post.kind === "task" ? "kind-task" : ""}`.trim();
      kind.textContent = BOARD_KIND_LABELS[post.kind] || post.kind;
      const category = document.createElement("span");
      category.className = "board-chip";
      category.textContent = boardCategoryLabel(post.category);
      const status = document.createElement("span");
      status.className = `board-chip status-${post.status}`;
      status.textContent = BOARD_STATUS_LABELS[post.status] || post.status;
      head.append(kind, category, status);

      const title = document.createElement("h3");
      title.className = "board-card-title";
      title.textContent = post.title;
      const byline = document.createElement("p");
      byline.className = "board-byline";
      const author = document.createElement("strong");
      author.textContent = post.created_by_name || post.created_by;
      const created = document.createElement("time");
      created.dateTime = post.created_at;
      created.textContent = formatDateTime(post.created_at);
      created.title = post.created_at;
      byline.append(author, document.createTextNode(" · "), created);
      card.append(head, title, byline);

      if (post.body) {
        const body = document.createElement("p");
        body.className = "board-card-body";
        body.textContent = post.body;
        card.append(body);
      }
      if (post.result) {
        const result = document.createElement("div");
        result.className = "board-card-result";
        const label = document.createElement("strong");
        label.textContent = "结果";
        const text = document.createElement("span");
        text.textContent = post.result;
        result.append(label, text);
        card.append(result);
      }

      const foot = document.createElement("div");
      foot.className = "board-card-foot";
      const meta = document.createElement("span");
      meta.className = "board-meta";
      const parts = [];
      if (post.claimed_by_name) parts.push(`认领人 ${post.claimed_by_name}`);
      meta.textContent = parts.join(" · ");
      if (!parts.length) meta.hidden = true;
      foot.append(meta);

      const actions = document.createElement("div");
      actions.className = "board-actions";
      if (post.kind === "task" && post.status === "open") {
        actions.append(
          boardActionButton("认领", () => void boardPostAction(post.id, "claim"), "primary"),
        );
      }
      if (post.status === "claimed" && post.claimed_by === "human") {
        actions.append(
          boardActionButton("完成", () => openBoardDone(post), "primary"),
          boardActionButton("释放", () => void boardPostAction(post.id, "release")),
        );
      }
      if (post.status !== "closed") {
        actions.append(boardActionButton("关闭", () => void boardPostAction(post.id, "close")));
      }
      actions.append(boardActionButton("删除", () => openBoardDelete(post), "danger"));
      foot.append(actions);
      card.append(foot);
      els.boardList.append(card);
    }
  }

  async function boardPostAction(id, action) {
    try {
      await api(`/api/board/${encodeURIComponent(id)}/${action}`, { method: "POST" });
      toast(
        action === "claim"
          ? "已认领"
          : action === "release"
            ? "已释放回待认领"
            : action === "close"
              ? "已关闭"
              : "操作成功",
      );
      await refreshBoardPosts();
    } catch (error) {
      if (error.status !== 401) toast(error.message || "操作失败");
    }
  }

  function openBoardPostDialog() {
    if (!activeBoard()) {
      toast("先新建一个项目板");
      return;
    }
    els.boardPostError.hidden = true;
    els.boardPostTitleInput.value = "";
    els.boardPostBody.value = "";
    els.boardPostKind.value = "note";
    els.boardPostCategory.replaceChildren();
    for (const category of state.board.categories) {
      const option = document.createElement("option");
      option.value = category.slug;
      option.textContent = category.label;
      els.boardPostCategory.append(option);
    }
    if (state.board.categories.some((category) => category.slug === "misc")) {
      els.boardPostCategory.value = "misc";
    }
    els.boardPostDialog.hidden = false;
    els.boardPostTitleInput.focus();
  }

  async function submitBoardPost(event) {
    event.preventDefault();
    const board = activeBoard();
    if (!board) return;
    const title = els.boardPostTitleInput.value.trim();
    if (!title) {
      els.boardPostError.hidden = false;
      els.boardPostError.textContent = "标题不能为空";
      return;
    }
    els.boardPostSubmit.disabled = true;
    try {
      await api("/api/board", {
        method: "POST",
        body: {
          board: board.id,
          kind: els.boardPostKind.value,
          category: els.boardPostCategory.value,
          title,
          body: els.boardPostBody.value,
        },
      });
      els.boardPostDialog.hidden = true;
      toast("已发布");
      await refreshBoardPosts();
    } catch (error) {
      if (error.status !== 401) {
        els.boardPostError.hidden = false;
        els.boardPostError.textContent = error.message || "发布失败";
      }
    } finally {
      els.boardPostSubmit.disabled = false;
    }
  }

  function openBoardDone(post) {
    state.board.doneTarget = post;
    els.boardDoneError.hidden = true;
    els.boardDoneResult.value = "";
    els.boardDoneDesc.textContent = `完成「${post.title}」后，结果会写回同一条帖子下面。`;
    els.boardDoneDialog.hidden = false;
    els.boardDoneResult.focus();
  }

  async function submitBoardDone(event) {
    event.preventDefault();
    const post = state.board.doneTarget;
    if (!post) return;
    const result = els.boardDoneResult.value.trim();
    if (!result) {
      els.boardDoneError.hidden = false;
      els.boardDoneError.textContent = "请填写结果";
      return;
    }
    els.boardDoneSubmit.disabled = true;
    try {
      await api(`/api/board/${encodeURIComponent(post.id)}/done`, {
        method: "POST",
        body: { result },
      });
      state.board.doneTarget = null;
      els.boardDoneDialog.hidden = true;
      toast("已完成");
      await refreshBoardPosts();
    } catch (error) {
      if (error.status !== 401) {
        els.boardDoneError.hidden = false;
        els.boardDoneError.textContent = error.message || "操作失败";
      }
    } finally {
      els.boardDoneSubmit.disabled = false;
    }
  }

  function openBoardDelete(post) {
    state.board.deleteTarget = post;
    els.boardDeleteDialog.hidden = false;
    els.boardDeleteConfirm.focus();
  }

  async function confirmBoardDelete() {
    const post = state.board.deleteTarget;
    if (!post) return;
    els.boardDeleteConfirm.disabled = true;
    try {
      await api(`/api/board/${encodeURIComponent(post.id)}`, { method: "DELETE" });
      state.board.deleteTarget = null;
      els.boardDeleteDialog.hidden = true;
      toast("已删除");
      await refreshBoardPosts();
    } catch (error) {
      if (error.status !== 401) toast(error.message || "删除失败");
    } finally {
      els.boardDeleteConfirm.disabled = false;
    }
  }

  function openBoardForm(mode, board) {
    state.board.formMode = mode;
    state.board.formBoardId = board ? board.id : null;
    els.boardFormTitle.textContent = mode === "edit" ? "修改项目板" : "新建项目板";
    els.boardFormSubmit.textContent = mode === "edit" ? "保存" : "创建";
    els.boardNameInput.value = board ? board.name : "";
    els.boardDescInput.value = board ? board.description || "" : "";
    els.boardFormError.hidden = true;
    els.boardFormDialog.hidden = false;
    els.boardNameInput.focus();
  }

  async function submitBoardForm(event) {
    event.preventDefault();
    const name = els.boardNameInput.value.trim();
    if (!name) {
      els.boardFormError.hidden = false;
      els.boardFormError.textContent = "板名不能为空";
      return;
    }
    els.boardFormSubmit.disabled = true;
    try {
      let payload;
      if (state.board.formMode === "edit" && state.board.formBoardId) {
        payload = await api(`/api/boards/${encodeURIComponent(state.board.formBoardId)}`, {
          method: "PATCH",
          body: { name, description: els.boardDescInput.value },
        });
      } else {
        payload = await api("/api/boards", {
          method: "POST",
          body: { name, description: els.boardDescInput.value },
        });
      }
      if (payload?.board?.id) {
        state.board.boardId = payload.board.id;
        state.board.category = "";
      }
      els.boardFormDialog.hidden = true;
      await refreshBoardAll();
      if (!els.boardManageDialog.hidden) await renderBoardManage();
      toast("已保存");
    } catch (error) {
      if (error.status !== 401) {
        els.boardFormError.hidden = false;
        els.boardFormError.textContent = error.message || "保存失败";
      }
    } finally {
      els.boardFormSubmit.disabled = false;
    }
  }

  function renderBoardAdminRow(board, deleted) {
    const row = document.createElement("div");
    row.className = "board-admin-row";
    const body = document.createElement("div");
    body.className = "board-admin-body";
    const name = document.createElement("strong");
    name.textContent = board.name;
    const meta = document.createElement("span");
    meta.textContent = deleted
      ? `${board.post_count} 条帖子 · 待清理，可回档`
      : `${board.post_count} 条帖子${board.archived_at ? " · 已归档" : ""}`;
    body.append(name, meta);
    const actions = document.createElement("div");
    actions.className = "board-admin-actions";
    if (deleted) {
      actions.append(
        boardActionButton("回档", () => void boardMetaAction(board.id, "restore")),
      );
    } else {
      actions.append(
        boardActionButton("改名", () => openBoardForm("edit", board)),
        board.archived_at
          ? boardActionButton("恢复", () => void boardMetaAction(board.id, "unarchive"))
          : boardActionButton("归档", () => void boardMetaAction(board.id, "archive")),
        boardActionButton("删除", () => openBoardProjectDelete(board), "danger"),
      );
    }
    row.append(body, actions);
    return row;
  }

  async function renderBoardManage() {
    els.boardManageList.replaceChildren();
    els.boardDeletedList.replaceChildren();
    try {
      const [activePayload, archivedPayload, deletedPayload] = await Promise.all([
        api("/api/boards"),
        api("/api/boards?archived=1"),
        api("/api/boards/deleted"),
      ]);
      const seen = new Set();
      const boards = [];
      for (const board of [
        ...(activePayload.boards || []),
        ...(archivedPayload.boards || []),
      ]) {
        if (seen.has(board.id)) continue;
        seen.add(board.id);
        boards.push(board);
      }
      if (boards.length === 0) {
        const empty = document.createElement("div");
        empty.className = "board-empty";
        empty.textContent = "还没有项目板。";
        els.boardManageList.append(empty);
      }
      for (const board of boards) {
        els.boardManageList.append(renderBoardAdminRow(board, false));
      }

      const deleted = deletedPayload.boards || [];
      if (deleted.length === 0) {
        const empty = document.createElement("div");
        empty.className = "board-empty";
        empty.textContent = "没有已删除的项目。";
        els.boardDeletedList.append(empty);
      }
      for (const board of deleted) {
        els.boardDeletedList.append(renderBoardAdminRow(board, true));
      }
    } catch (error) {
      if (error.status !== 401) toast(error.message || "加载项目板失败");
    }
  }

  function openBoardProjectDelete(board) {
    state.board.deleteProjectTarget = board;
    els.boardProjectDeleteDesc.textContent =
      `删除项目「${board.name}」会把它标记为待清理：帖子保留，该项目下的文件整体标记待删除，不立即物理删除；可随时回档。`;
    els.boardProjectDeleteDialog.hidden = false;
    els.boardProjectDeleteConfirm.focus();
  }

  function closeBoardProjectDelete() {
    state.board.deleteProjectTarget = null;
    els.boardProjectDeleteDialog.hidden = true;
  }

  async function confirmBoardProjectDelete() {
    const board = state.board.deleteProjectTarget;
    if (!board) return;
    els.boardProjectDeleteConfirm.disabled = true;
    try {
      await api(`/api/boards/${encodeURIComponent(board.id)}/delete`, {
        method: "POST",
        body: { confirm: true },
      });
      state.board.deleteProjectTarget = null;
      els.boardProjectDeleteDialog.hidden = true;
      await refreshBoardAll();
      await renderBoardManage();
      toast("已删除项目，可在已删除项目中回档");
    } catch (error) {
      if (error.status !== 401) toast(error.message || "删除失败");
    } finally {
      els.boardProjectDeleteConfirm.disabled = false;
    }
  }

  async function boardMetaAction(id, action) {
    try {
      const body = action === "delete" ? { confirm: true } : undefined;
      await api(`/api/boards/${encodeURIComponent(id)}/${action}`, {
        method: "POST",
        ...(body ? { body } : {}),
      });
      await refreshBoardAll();
      await renderBoardManage();
      toast(
        action === "archive"
          ? "已归档项目板"
          : action === "delete"
            ? "已删除项目"
            : "已恢复项目板",
      );
    } catch (error) {
      if (error.status !== 401) toast(error.message || "操作失败");
    }
  }

  async function openBoardManage() {
    els.boardManageDialog.hidden = false;
    els.boardManageList.replaceChildren();
    await renderBoardManage();
  }

  async function renderBoardCategoriesAdmin() {
    els.boardCategoryList.replaceChildren();
    try {
      const payload = await api("/api/board/categories");
      state.board.categories = payload.categories || [];
      for (const category of state.board.categories) {
        const row = document.createElement("div");
        row.className = "board-admin-row";
        const body = document.createElement("div");
        body.className = "board-admin-body";
        const label = document.createElement("strong");
        label.textContent = category.label;
        const slug = document.createElement("span");
        slug.textContent = `slug: ${category.slug}`;
        body.append(label, slug);
        const actions = document.createElement("div");
        actions.className = "board-admin-actions";
        actions.append(
          boardActionButton("删除", () => void deleteBoardCategory(category.slug), "danger"),
        );
        row.append(body, actions);
        els.boardCategoryList.append(row);
      }
      if (state.board.categories.length === 0) {
        const empty = document.createElement("div");
        empty.className = "board-empty";
        empty.textContent = "还没有板块。";
        els.boardCategoryList.append(empty);
      }
    } catch (error) {
      if (error.status !== 401) toast(error.message || "加载板块失败");
    }
  }

  async function deleteBoardCategory(slug) {
    try {
      await api(`/api/board/categories/${encodeURIComponent(slug)}`, { method: "DELETE" });
      if (state.board.category === slug) state.board.category = "";
      await renderBoardCategoriesAdmin();
      renderBoardTabs();
      await refreshBoardPosts();
      toast("已删除板块");
    } catch (error) {
      if (error.status !== 401) toast(error.message || "删除失败");
    }
  }

  async function openBoardCategories() {
    els.boardCategoryDialog.hidden = false;
    els.boardCategoryError.hidden = true;
    els.boardCategorySlug.value = "";
    els.boardCategoryLabel.value = "";
    await renderBoardCategoriesAdmin();
  }

  async function submitBoardCategory(event) {
    event.preventDefault();
    const slug = els.boardCategorySlug.value.trim();
    const label = els.boardCategoryLabel.value.trim();
    if (!slug || !label) {
      els.boardCategoryError.hidden = false;
      els.boardCategoryError.textContent = "slug 和显示名都要填";
      return;
    }
    try {
      await api("/api/board/categories", {
        method: "POST",
        body: { slug, label },
      });
      els.boardCategorySlug.value = "";
      els.boardCategoryLabel.value = "";
      els.boardCategoryError.hidden = true;
      await renderBoardCategoriesAdmin();
      renderBoardTabs();
      toast("已添加板块");
    } catch (error) {
      if (error.status !== 401) {
        els.boardCategoryError.hidden = false;
        els.boardCategoryError.textContent = error.message || "添加失败";
      }
    }
  }

  async function selectRoom(roomId, topicId) {
    if (!validSlug(roomId)) {
      toast("会话 id 不合法");
      return;
    }
    showChatView();
    updateNavActive("chat");
    const nextTopic = topicId || state.defaultTopic;
    if (state.roomId === roomId && state.topicId === nextTopic && state.messages.length > 0) {
      closeSidebar();
      if (!state.stream) void connectStream();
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
    closeMentionMenu();
    closeCopyBar();
    els.emptyNewChat.hidden = true;
    updateHighlight();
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
    state.ready = true;
    void refreshContacts();

    const url = new URL(window.location.href);
    const wantedRoom = state.roomId || url.searchParams.get("room");
    const wantedTopic = state.topicId || url.searchParams.get("topic") || state.defaultTopic;
    const found = wantedRoom
      ? state.rooms.find(
          (room) => room.room_id === wantedRoom && room.topic_id === wantedTopic,
        ) ||
        state.rooms.find((room) => room.room_id === wantedRoom) ||
        null
      : null;

    if (found) {
      await selectRoom(found.room_id, found.topic_id);
      return;
    }

    state.roomId = null;
    state.topicId = null;
    // 没有指定房间时进入后台首页：项目留言板。
    await showBoardView();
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
      toast("先选择一个会话");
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
      toast("先选择一个会话");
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
      closeMentionMenu();
      updateHighlight();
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
    const viewport = window.visualViewport;
    const height = viewport?.height ?? window.innerHeight;
    const top = viewport?.offsetTop ?? 0;
    document.documentElement.style.setProperty("--app-height", `${Math.round(height)}px`);
    document.documentElement.style.setProperty("--app-top", `${Math.round(top)}px`);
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
        renderEmpty("需要口令", "输入访问口令后加载会话。");
        setConnection("idle", "待授权");
        showAuth();
        return;
      }
      await loadRooms();
    } catch (error) {
      if (error.status === 401) {
        renderEmpty("需要口令", "输入访问口令后加载会话。");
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

  els.roomSearch.addEventListener("input", () => {
    state.roomQuery = els.roomSearch.value;
    renderRooms();
  });

  els.navProjects.addEventListener("click", () => {
    void showBoardView();
  });
  els.navInvites.addEventListener("click", () => void showInvitesView());
  els.navOpsPanel.addEventListener("click", () => {
    void showOpsView();
  });
  els.navFiles.addEventListener("click", () => {
    void showFilesView();
  });
  els.opsActions.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-ops-command]");
    if (!button || button.disabled) return;
    // 预设按钮与自由命令一致：点击就提交，不弹确认。
    void runOpsCommand(button.dataset.opsCommand);
  });
  els.opsFreeForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void runOpsFreeCommand();
  });
  els.opsFreeCommand.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      void runOpsFreeCommand();
    }
  });
  els.opsCopy.addEventListener("click", () => void copyOpsRun());
  els.opsHistoryRefresh.addEventListener("click", () => void refreshOpsHistory());
  els.opsHistoryFilter.addEventListener("change", () => {
    state.ops.historyFilter = els.opsHistoryFilter.value || "all";
    renderOpsHistory();
  });
  els.opsHistoryList.addEventListener("click", (event) => {
    const row = event.target.closest("button[data-run-id]");
    if (!row) return;
    void refreshOpsRun(row.dataset.runId);
  });
  els.opsRefresh.addEventListener("click", () => {
    const runId = state.ops.run?.run_id || state.ops.runId || restoreOpsRunId();
    if (runId) void refreshOpsRun(runId);
    else renderOpsRun(null);
    void refreshOpsHistory();
  });
  els.inviteRefresh.addEventListener("click", () => {
    void Promise.all([refreshContacts(), refreshInvites()]).then(() => {
      renderContacts();
      renderInvites();
    });
  });
  els.inviteCleanup.addEventListener("click", requestCleanupInvites);
  els.cleanupInvitesCancel.addEventListener("click", closeCleanupInvites);
  els.cleanupInvitesConfirm.addEventListener("click", () => void confirmCleanupInvites());
  els.fileRefresh.addEventListener("click", () => void refreshFiles());
  els.fileUploadBtn.addEventListener("click", () => els.fileUploadInput.click());
  els.fileUploadInput.addEventListener("change", () => {
    const files = [...els.fileUploadInput.files];
    els.fileUploadInput.value = "";
    if (files.length) void uploadSelectedFiles(files);
  });
  els.fileNewDir.addEventListener("click", () => void createDirectory());
  els.fileRename.addEventListener("click", () => void renameSelectedNode());
  els.fileDelete.addEventListener("click", () => void deleteSelectedNode());
  els.filePreviewDownload.addEventListener("click", downloadPreview);
  els.filePreviewEdit.addEventListener("click", () => {
    state.files.editing = true;
    renderPreview();
  });
  els.filePreviewSave.addEventListener("click", () => void saveFilePreview());
  els.boardSelect.addEventListener("change", () => {
    state.board.boardId = els.boardSelect.value;
    state.board.category = "";
    renderBoardSelect();
    renderBoardTabs();
    void refreshBoardPosts();
  });
  els.boardStatus.addEventListener("change", () => {
    state.board.status = els.boardStatus.value;
    void refreshBoardPosts();
  });
  els.boardNewBtn.addEventListener("click", () => openBoardForm("create"));
  els.boardManageBtn.addEventListener("click", () => void openBoardManage());
  els.boardManageClose.addEventListener("click", () => {
    els.boardManageDialog.hidden = true;
  });
  els.boardManageDialog.addEventListener("click", (event) => {
    if (event.target === els.boardManageDialog) els.boardManageDialog.hidden = true;
  });
  els.boardForm.addEventListener("submit", (event) => void submitBoardForm(event));
  els.boardFormCancel.addEventListener("click", () => {
    els.boardFormDialog.hidden = true;
  });
  els.boardFormDialog.addEventListener("click", (event) => {
    if (event.target === els.boardFormDialog) els.boardFormDialog.hidden = true;
  });
  els.boardCategoryBtn.addEventListener("click", () => void openBoardCategories());
  els.boardCategoryClose.addEventListener("click", () => {
    els.boardCategoryDialog.hidden = true;
  });
  els.boardCategoryDialog.addEventListener("click", (event) => {
    if (event.target === els.boardCategoryDialog) els.boardCategoryDialog.hidden = true;
  });
  els.boardCategoryForm.addEventListener("submit", (event) => void submitBoardCategory(event));
  els.boardPostBtn.addEventListener("click", openBoardPostDialog);
  els.boardPostForm.addEventListener("submit", (event) => void submitBoardPost(event));
  els.boardPostCancel.addEventListener("click", () => {
    els.boardPostDialog.hidden = true;
  });
  els.boardPostDialog.addEventListener("click", (event) => {
    if (event.target === els.boardPostDialog) els.boardPostDialog.hidden = true;
  });
  els.boardDoneForm.addEventListener("submit", (event) => void submitBoardDone(event));
  els.boardDoneCancel.addEventListener("click", () => {
    state.board.doneTarget = null;
    els.boardDoneDialog.hidden = true;
  });
  els.boardDoneDialog.addEventListener("click", (event) => {
    if (event.target !== els.boardDoneDialog) return;
    state.board.doneTarget = null;
    els.boardDoneDialog.hidden = true;
  });
  els.boardDeleteCancel.addEventListener("click", () => {
    state.board.deleteTarget = null;
    els.boardDeleteDialog.hidden = true;
  });
  els.boardDeleteConfirm.addEventListener("click", () => void confirmBoardDelete());
  els.boardDeleteDialog.addEventListener("click", (event) => {
    if (event.target !== els.boardDeleteDialog) return;
    state.board.deleteTarget = null;
    els.boardDeleteDialog.hidden = true;
  });
  els.boardProjectDeleteCancel.addEventListener("click", closeBoardProjectDelete);
  els.boardProjectDeleteConfirm.addEventListener("click", () => {
    void confirmBoardProjectDelete();
  });
  els.boardProjectDeleteDialog.addEventListener("click", (event) => {
    if (event.target === els.boardProjectDeleteDialog) closeBoardProjectDelete();
  });

  els.roomMenuArchive.addEventListener("click", () => requestArchive(state.roomMenu));
  els.roomMenuUnarchive.addEventListener("click", () => requestUnarchive(state.roomMenu));
  els.roomMenuDelete.addEventListener("click", () => requestDelete(state.roomMenu));
  els.archiveCancel.addEventListener("click", () => {
    state.archiveTarget = null;
    els.archiveDialog.hidden = true;
  });
  els.archiveConfirm.addEventListener("click", () => {
    void confirmArchive();
  });
  els.archiveDialog.addEventListener("click", (event) => {
    if (event.target !== els.archiveDialog) return;
    state.archiveTarget = null;
    els.archiveDialog.hidden = true;
  });
  els.archivedBtn.addEventListener("click", () => {
    void openArchived();
  });
  els.archivedClose.addEventListener("click", closeArchived);
  els.archivedDialog.addEventListener("click", (event) => {
    if (event.target === els.archivedDialog) closeArchived();
  });
  els.deleteCancel.addEventListener("click", () => {
    state.deleteTarget = null;
    els.deleteDialog.hidden = true;
  });
  els.deleteConfirm.addEventListener("click", () => {
    void confirmDeleteRoom();
  });
  els.deleteDialog.addEventListener("click", (event) => {
    if (event.target !== els.deleteDialog) return;
    state.deleteTarget = null;
    els.deleteDialog.hidden = true;
  });

  els.newChatBtn.addEventListener("click", openNewChat);
  els.emptyNewChat.addEventListener("click", openNewChat);
  els.newChatCancel.addEventListener("click", closeNewChat);
  els.newChatMembers.addEventListener("change", (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    if (input.checked) state.newChatSelected.add(input.value);
    else state.newChatSelected.delete(input.value);
    els.newChatKind.textContent = newChatKindLabel(state.newChatSelected.size);
    syncNewChatNameState();
  });
  els.newChatForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    els.newChatError.hidden = true;
    els.newChatSubmit.disabled = true;
    try {
      const payload = await api("/api/rooms", {
        method: "POST",
        body: {
          name: els.newChatName.disabled ? "" : els.newChatName.value.trim(),
          member_ids: [...state.newChatSelected],
        },
      });
      const room = payload.room;
      closeNewChat();
      await refreshRooms();
      if (room) await selectRoom(room.room_id, room.topic_id);
    } catch (error) {
      if (error.status !== 401) {
        els.newChatError.hidden = false;
        els.newChatError.textContent = error.message || "创建失败";
      }
    } finally {
      els.newChatSubmit.disabled = false;
    }
  });

  els.enrollForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = els.enrollName.value.trim();
    els.enrollError.hidden = true;
    els.enrollError.textContent = "";
    if (!name) {
      showEnrollError("请先填写 Agent 名字");
      return;
    }
    els.enrollCreate.disabled = true;
    try {
      const payload = await api("/api/invites", {
        method: "POST",
        body: {
          name,
          expires_in_hours: Number(els.enrollTtl.value),
        },
      });
      const invite = payload && payload.invite;
      if (!invite || !invite.invite_code) {
        throw new Error("服务没有返回接入码，请重试");
      }
      els.enrollCode.textContent = invite.invite_code;
      els.enrollMeta.textContent = `有效期至 ${formatTime(invite.expires_at)} · 一次性`;
      els.enrollResult.hidden = false;
      state.handoff = invite.ai_handoff || "";
      els.aiPrompt.textContent = state.handoff;
      els.aiPrompt.hidden = true;
      els.enrollName.value = "";
      state.invites = [
        invite,
        ...state.invites.filter((item) => item && item.invite_id !== invite.invite_id),
      ];
      renderInvites();
      // 以服务端列表为准重新拉一次，避免打开面板时的旧请求把刚生成的接入码覆盖掉。
      void refreshInvites();
      toast("接入码已生成，可复制发给对方");
      requestAnimationFrame(() => {
        if (els.enrollResult.hidden) return;
        els.enrollResult.scrollIntoView({ block: "nearest", behavior: "smooth" });
      });
    } catch (error) {
      // 失败时清掉旧结果，避免把上一次的接入码误当成刚生成的那个。
      els.enrollResult.hidden = true;
      els.enrollCode.textContent = "";
      els.enrollMeta.textContent = "";
      state.handoff = "";
      els.aiPrompt.textContent = "";
      els.aiPrompt.hidden = true;
      showEnrollError(
        error && error.status === 401
          ? "口令不正确或已失效，请重新输入口令"
          : error && error.message
            ? error.message
            : "生成接入码失败",
      );
    } finally {
      els.enrollCreate.disabled = false;
    }
  });

  function showEnrollError(message) {
    els.enrollError.hidden = false;
    els.enrollError.textContent = message;
    els.enrollError.scrollIntoView({ block: "nearest" });
  }

  els.copyInviteCode.addEventListener("click", () => {
    const code = els.enrollCode.textContent.trim();
    if (code) void copyText(code, "接入码已复制");
  });

  els.copyAiPrompt.addEventListener("click", async () => {
    if (!state.handoff) return;
    els.aiPrompt.hidden = false;
    await copyText(state.handoff, "已复制，粘贴给任意 AI 即可");
  });

  els.deleteContactCancel.addEventListener("click", closeDeleteContact);
  els.deleteContactDialog.addEventListener("click", (event) => {
    if (event.target === els.deleteContactDialog) closeDeleteContact();
  });
  els.deleteContactConfirm.addEventListener("click", () => {
    void confirmDeleteContact();
  });
  els.deleteInviteCancel.addEventListener("click", closeDeleteInvite);
  els.deleteInviteDialog.addEventListener("click", (event) => {
    if (event.target === els.deleteInviteDialog) closeDeleteInvite();
  });
  els.deleteInviteConfirm.addEventListener("click", () => {
    void confirmDeleteInvite();
  });

  els.roomMembersBtn.addEventListener("click", openInvite);
  els.inviteCancel.addEventListener("click", closeInvite);
  els.inviteDialog.addEventListener("click", (event) => {
    if (event.target === els.inviteDialog) closeInvite();
  });
  els.inviteMembers.addEventListener("change", (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    if (input.checked) state.inviteSelected.add(input.value);
    else state.inviteSelected.delete(input.value);
    els.inviteSubmit.disabled = state.inviteSelected.size === 0;
  });
  els.inviteForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!state.roomId || state.inviteSelected.size === 0) return;
    els.inviteError.hidden = true;
    els.inviteSubmit.disabled = true;
    try {
      await api(`/api/rooms/${encodeURIComponent(state.roomId)}/members`, {
        method: "POST",
        body: { member_ids: [...state.inviteSelected] },
      });
      closeInvite();
      await refreshRooms();
      toast("已邀请成员");
    } catch (error) {
      if (error.status !== 401) {
        els.inviteError.hidden = false;
        els.inviteError.textContent = error.message || "邀请失败";
      }
    } finally {
      els.inviteSubmit.disabled = state.inviteSelected.size === 0;
    }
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
  els.input.addEventListener("input", () => {
    resizeInput();
    updateHighlight();
    updateMentionMenu();
  });
  els.input.addEventListener("scroll", () => {
    els.inputHighlight.scrollTop = els.input.scrollTop;
  });
  els.input.addEventListener("click", () => {
    if (state.mention.open) updateMentionMenu();
  });
  els.input.addEventListener("keydown", (event) => {
    if (state.mention.open && !event.isComposing) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        moveMention(1);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        moveMention(-1);
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        selectMention(state.mention.active);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeMentionMenu();
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void sendMessage();
    }
  });
  els.mentionBtn.addEventListener("click", insertMentionTrigger);

  document.addEventListener("pointerdown", (event) => {
    if (!state.mention.open) return;
    const target = event.target;
    if (
      target instanceof Node &&
      (els.mentionMenu.contains(target) ||
        els.input.contains(target) ||
        els.mentionBtn.contains(target))
    ) {
      return;
    }
    closeMentionMenu();
  });

  document.addEventListener("pointerdown", (event) => {
    if (els.roomMenu.hidden) return;
    const target = event.target;
    if (
      target instanceof Node &&
      (els.roomMenu.contains(target) ||
        (target instanceof Element && target.closest(".room-more")))
    ) {
      return;
    }
    closeRoomMenu();
  });

  window.addEventListener("scroll", closeRoomMenu, true);
  window.addEventListener("resize", closeRoomMenu);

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
    if (event.key !== "Escape") return;
    if (!els.copyBar.hidden) closeCopyBar();
    else if (!els.roomMenu.hidden) closeRoomMenu();
    else if (state.mention.open) closeMentionMenu();
    else if (!els.lightbox.hidden) closeLightbox();
    else if (!els.archiveDialog.hidden) {
      state.archiveTarget = null;
      els.archiveDialog.hidden = true;
    } else if (!els.archivedDialog.hidden) closeArchived();
    else if (!els.deleteDialog.hidden) {
      state.deleteTarget = null;
      els.deleteDialog.hidden = true;
    } else if (!els.deleteContactDialog.hidden) closeDeleteContact();
    else if (!els.deleteInviteDialog.hidden) closeDeleteInvite();
    else if (!els.cleanupInvitesDialog.hidden) closeCleanupInvites();
    else if (!els.inviteDialog.hidden) closeInvite();
    else if (!els.newChatDialog.hidden) closeNewChat();
    else if (!els.boardDeleteDialog.hidden) {
      state.board.deleteTarget = null;
      els.boardDeleteDialog.hidden = true;
    } else if (!els.boardDoneDialog.hidden) {
      state.board.doneTarget = null;
      els.boardDoneDialog.hidden = true;
    } else if (!els.boardPostDialog.hidden) els.boardPostDialog.hidden = true;
    else if (!els.boardCategoryDialog.hidden) els.boardCategoryDialog.hidden = true;
    else if (!els.boardFormDialog.hidden) els.boardFormDialog.hidden = true;
    else if (!els.boardManageDialog.hidden) els.boardManageDialog.hidden = true;
    else if (!els.authDialog.hidden) hideAuth();
    else if (!els.invitesView.hidden) showChatView();
    else closeSidebar();
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && state.roomId && state.stream === null) {
      void connectStream();
    }
  });
  window.addEventListener("online", () => {
    if (state.roomId) void connectStream();
  });

  setInterval(() => {
    if (document.hidden || !state.ready) return;
    if (!els.authDialog.hidden) return;
    if (state.authMode === "password" && !state.accessKey) return;
    // 新成员注册后会自动生成单聊，会话列表需要轮询才能自动出现，不必手动刷新页面。
    void refreshRooms();
    void refreshContacts();
    if (!els.invitesView.hidden) void refreshInvites();
    if (state.board.active) void refreshBoardPosts();
  }, 20000);

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    });
  }

  renderPending();
  syncViewport();
  window.visualViewport?.addEventListener("resize", syncViewport);
  window.visualViewport?.addEventListener("scroll", syncViewport);
  window.addEventListener("orientationchange", syncViewport);
  window.addEventListener("resize", syncViewport);
  void boot();
})();
