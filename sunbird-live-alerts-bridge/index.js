// @name Live Alerts Bridge
// @description Bridges Discord Phoenix (Sunbird) voice state, speaking indicators, incoming calls, and unread DMs to Live Alerts (localhost-only)
// @version 1.0.0
// @author SixEyedVixen
// @enabled true

(function () {
    const BRIDGE_PORT = 6469;
    const HTTP_BASE = `http://127.0.0.1:${BRIDGE_PORT}`;
    const WS_URL = `ws://127.0.0.1:${BRIDGE_PORT}/ws`;

    const phx = typeof phoenix !== "undefined" ? phoenix : globalThis.phoenix;
    if (!phx) {
        return;
    }

    const logInfo = (msg) => {
        try {
            phx.log?.info?.(`[LiveAlertsBridge] ${msg}`);
        } catch {
            // ignore logging failures
        }
    };

    const logWarn = (msg) => {
        try {
            phx.log?.warn?.(`[LiveAlertsBridge] ${msg}`);
        } catch {
            // ignore logging failures
        }
    };

    let ws = null;
    let wsConnected = false;
    let nextConnectAttemptAt = 0;
    let backoffMs = 2000;
    const MAX_BACKOFF_MS = 30000;
    let pollTimer = null;
    let voicePushTimer = null;
    let httpInFlight = false;
    let unloaded = false;
    const cleanups = [];

    // Resolve fetch and WebSocket constructors once instead of re-binding on every event
    const fetchFn =
        typeof fetch === "function"
            ? fetch
            : typeof phx.fetch === "function"
              ? phx.fetch.bind(phx)
              : null;
    const WsCtor = globalThis.WebSocket ?? phx.WebSocket ?? null;
    const hasWebSocket = typeof WsCtor === "function";
    const resolveTimerFn = (name) => {
        const g = typeof globalThis !== "undefined" ? globalThis : null;
        if (g && typeof g[name] === "function") return g[name].bind(g);
        if (typeof phx[name] === "function") return phx[name].bind(phx);
        return null;
    };
    const setIntervalFn = typeof setInterval === "function" ? setInterval : resolveTimerFn("setInterval");
    const clearIntervalFn = typeof clearInterval === "function" ? clearInterval : resolveTimerFn("clearInterval");
    const setTimeoutFn = typeof setTimeout === "function" ? setTimeout : resolveTimerFn("setTimeout");
    const clearTimeoutFn = typeof clearTimeout === "function" ? clearTimeout : resolveTimerFn("clearTimeout");

    // Local voice tracking state so incremental VOICE_STATE_UPDATE events produce complete snapshots
    let selfUserId = "";
    let voiceState = {
        connected: false,
        channelId: "",
        channelName: "",
        guildName: "",
        selfMute: false,
        selfDeaf: false,
    };
    const membersMap = new Map();
    let unreadCount = 0;

    function bumpBackoff() {
        backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
        nextConnectAttemptAt = Date.now() + backoffMs;
    }

    function resetBackoff() {
        backoffMs = 2000;
        nextConnectAttemptAt = 0;
    }

    function processCommandList(data) {
        if (data && Array.isArray(data.commands)) {
            for (let i = 0; i < data.commands.length; ++i) {
                handleInboundCommand(data.commands[i]);
            }
        }
    }

    function sendHttpEvent(payload, urgent = false) {
        if (!fetchFn || unloaded) return;
        const now = Date.now();
        // When Live Alerts is closed or deep-sleeping, avoid piling up doomed HTTP requests
        if (!urgent && now < nextConnectAttemptAt) return;
        try {
            fetchFn(`${HTTP_BASE}/event`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
            })
                .then((res) => (res && typeof res.json === "function" ? res.json() : null))
                .then((data) => {
                    resetBackoff();
                    processCommandList(data);
                })
                .catch(() => {
                    bumpBackoff();
                });
        } catch {
            // Live Alerts is closed or in Deep Sleep
            bumpBackoff();
        }
    }

    function pollCommands() {
        if (wsConnected || !fetchFn || httpInFlight || unloaded) return;
        const now = Date.now();
        if (now < nextConnectAttemptAt) return;
        nextConnectAttemptAt = now + backoffMs;
        httpInFlight = true;

        try {
            fetchFn(`${HTTP_BASE}/poll`, { method: "GET" })
                .then((res) => (res && typeof res.json === "function" ? res.json() : null))
                .then((data) => {
                    httpInFlight = false;
                    resetBackoff();
                    processCommandList(data);
                })
                .catch(() => {
                    httpInFlight = false;
                    bumpBackoff();
                });
        } catch {
            httpInFlight = false;
            bumpBackoff();
        }
    }

    function sendPayload(payload, urgent = false) {
        if (unloaded) return;
        if (!wsConnected && hasWebSocket && !setIntervalFn) {
            connectWebSocket();
        }
        if (ws && wsConnected && ws.readyState === 1) {
            try {
                ws.send(JSON.stringify(payload));
                return;
            } catch {
                wsConnected = false;
            }
        }
        sendHttpEvent(payload, urgent);
    }

    function connectWebSocket() {
        if (!hasWebSocket || unloaded) {
            // Runtime has no WebSocket; HTTP POST/poll fallback stays active
            return;
        }
        if (ws && (ws.readyState === 0 || ws.readyState === 1)) {
            return;
        }
        const now = Date.now();
        if (now < nextConnectAttemptAt) {
            return;
        }
        nextConnectAttemptAt = now + backoffMs;

        try {
            const socket = new WsCtor(WS_URL);
            ws = socket;
            socket.onopen = () => {
                if (unloaded) {
                    try {
                        socket.close?.();
                    } catch {
                        // ignore
                    }
                    return;
                }
                wsConnected = true;
                resetBackoff();
                logInfo("WebSocket connected to Live Alerts");
                sendPayload({ type: "hello", client: "phoenix-sunbird", version: "1.0.0" }, true);
                pushVoiceSnapshot(true);
            };
            socket.onmessage = (evt) => {
                try {
                    const msg = JSON.parse(String(evt?.data ?? evt ?? "{}"));
                    if (msg && typeof msg.cmd === "string") {
                        handleInboundCommand(msg);
                    }
                } catch {
                    // ignore malformed inbound frame
                }
            };
            socket.onclose = () => {
                const wasOpen = wsConnected;
                wsConnected = false;
                if (ws === socket) ws = null;
                if (wasOpen) {
                    // Closed cleanly or entered Deep Sleep: start backoff cleanly
                    nextConnectAttemptAt = Date.now() + backoffMs;
                } else {
                    bumpBackoff();
                }
            };
            socket.onerror = () => {
                wsConnected = false;
            };
        } catch {
            wsConnected = false;
            bumpBackoff();
        }
    }

    function handleInboundCommand(c) {
        if (!c || !c.cmd) return;
        const voiceApi = phx.voice ?? phx.rtc ?? phx.calls ?? null;
        try {
            switch (c.cmd) {
                case "toggle_mute":
                    if (voiceApi?.toggleSelfMute) voiceApi.toggleSelfMute();
                    else if (voiceApi?.setSelfMute) voiceApi.setSelfMute(!voiceState.selfMute);
                    break;
                case "toggle_deafen":
                    if (voiceApi?.toggleSelfDeaf) voiceApi.toggleSelfDeaf();
                    else if (voiceApi?.setSelfDeaf) voiceApi.setSelfDeaf(!voiceState.selfDeaf);
                    break;
                case "disconnect_voice":
                    if (voiceApi?.disconnect) voiceApi.disconnect();
                    else if (voiceApi?.leave) voiceApi.leave();
                    else if (voiceApi?.selectVoiceChannel) voiceApi.selectVoiceChannel(null);
                    break;
                case "accept_call":
                    if (voiceApi?.acceptCall) voiceApi.acceptCall(c.channelId);
                    else if (voiceApi?.joinCall) voiceApi.joinCall(c.channelId);
                    else if (voiceApi?.selectVoiceChannel && c.channelId) voiceApi.selectVoiceChannel(c.channelId);
                    break;
                case "decline_call":
                    if (voiceApi?.declineCall) voiceApi.declineCall(c.channelId);
                    else if (voiceApi?.stopRinging) voiceApi.stopRinging(c.channelId);
                    break;
            }
        } catch (err) {
            logWarn(`Command '${c.cmd}' failed: ${String(err)}`);
        }
    }

    function emitVoiceSnapshotNow() {
        if (voicePushTimer !== null) {
            clearTimeoutFn?.(voicePushTimer);
            voicePushTimer = null;
        }
        const members = [];
        for (const m of membersMap.values()) {
            members.push(m);
            if (members.length >= 8) break;
        }
        sendPayload({
            type: "voice_state",
            connected: voiceState.connected,
            channelName: voiceState.channelName,
            guildName: voiceState.guildName,
            selfMute: voiceState.selfMute,
            selfDeaf: voiceState.selfDeaf,
            members,
        });
    }

    function pushVoiceSnapshot(immediate = false) {
        if (immediate || !setTimeoutFn) {
            emitVoiceSnapshotNow();
            return;
        }
        // Coalesce rapid member-sync bursts when joining a populated voice channel
        if (voicePushTimer !== null) return;
        voicePushTimer = setTimeoutFn(() => {
            voicePushTimer = null;
            emitVoiceSnapshotNow();
        }, 40);
    }

    function resolveSelfId() {
        if (selfUserId) return selfUserId;
        try {
            const u = phx.user?.getCurrentUser?.() ?? phx.users?.getCurrentUser?.() ?? phx.currentUser;
            if (u?.id) selfUserId = String(u.id);
        } catch {
            // ignore
        }
        return selfUserId;
    }

    function resolveChannelMeta(channelId) {
        let channelName = "";
        let guildName = "";
        try {
            const ch = phx.channels?.getChannel?.(channelId) ?? phx.stores?.ChannelStore?.getChannel?.(channelId);
            if (ch) {
                channelName = String(
                    ch.name || (ch.rawRecipients?.[0]?.username ? `@${ch.rawRecipients[0].username}` : "") || "Voice"
                );
                if (ch.guild_id || ch.guildId) {
                    const gId = ch.guild_id ?? ch.guildId;
                    const g = phx.guilds?.getGuild?.(gId) ?? phx.stores?.GuildStore?.getGuild?.(gId);
                    if (g?.name) guildName = String(g.name);
                } else {
                    guildName = "Direct Call";
                }
            }
        } catch {
            // ignore lookup error
        }
        return { channelName, guildName };
    }

    function resolveDisplayName(userId, fallbackMember) {
        if (fallbackMember?.nick) return String(fallbackMember.nick);
        if (fallbackMember?.user?.global_name) return String(fallbackMember.user.global_name);
        if (fallbackMember?.user?.username) return String(fallbackMember.user.username);
        try {
            const u = phx.users?.getUser?.(userId) ?? phx.stores?.UserStore?.getUser?.(userId);
            if (u) return String(u.globalName ?? u.global_name ?? u.username ?? userId);
        } catch {
            // ignore
        }
        return userId ? `User ${userId.slice(-4)}` : "Unknown";
    }

    function subscribeGateway(camelName, upperName, handler) {
        const gw = phx.gateway;
        if (!gw) return;
        try {
            const signal = gw[camelName] ?? gw[upperName];
            if (signal) {
                if (typeof signal.addListener === "function") {
                    const ret = signal.addListener(handler);
                    if (typeof ret === "function") cleanups.push(ret);
                    else if (typeof signal.removeListener === "function") cleanups.push(() => signal.removeListener(handler));
                    return;
                }
                if (typeof signal.subscribe === "function") {
                    const sub = signal.subscribe(handler);
                    if (typeof sub === "function") cleanups.push(sub);
                    else if (sub && typeof sub.unsubscribe === "function") cleanups.push(() => sub.unsubscribe());
                    return;
                }
                if (typeof signal.on === "function") {
                    signal.on(handler);
                    if (typeof signal.off === "function") cleanups.push(() => signal.off(handler));
                    return;
                }
                if (typeof signal === "function") {
                    const ret = signal(handler);
                    if (typeof ret === "function") cleanups.push(ret);
                    return;
                }
            }
            if (typeof gw.on === "function") {
                gw.on(upperName, handler);
                gw.on(camelName, handler);
                if (typeof gw.off === "function") {
                    cleanups.push(() => {
                        gw.off(upperName, handler);
                        gw.off(camelName, handler);
                    });
                } else if (typeof gw.removeListener === "function") {
                    cleanups.push(() => {
                        gw.removeListener(upperName, handler);
                        gw.removeListener(camelName, handler);
                    });
                }
            } else if (typeof gw.addEventListener === "function") {
                gw.addEventListener(upperName, handler);
                if (typeof gw.removeEventListener === "function") {
                    cleanups.push(() => gw.removeEventListener(upperName, handler));
                }
            }
        } catch (err) {
            logWarn(`Failed subscribing to ${camelName}: ${String(err)}`);
        }
    }

    function listContainsId(list, targetId) {
        for (let i = 0; i < list.length; ++i) {
            if (String(list[i]) === targetId) return true;
        }
        return false;
    }

    // 1. Voice state changes (join, leave, channel member sync, self mute/deafen)
    subscribeGateway("voiceStateUpdate", "VOICE_STATE_UPDATE", (ev) => {
        if (!ev) return;
        const myId = resolveSelfId();
        const userId = String(ev.user_id ?? ev.userId ?? "");
        const chanId = ev.channel_id ?? ev.channelId ?? "";

        if (myId && userId === myId) {
            if (!chanId) {
                voiceState = {
                    connected: false,
                    channelId: "",
                    channelName: "",
                    guildName: "",
                    selfMute: Boolean(ev.self_mute ?? ev.selfMute),
                    selfDeaf: Boolean(ev.self_deaf ?? ev.selfDeaf),
                };
                membersMap.clear();
            } else {
                const chanStr = String(chanId);
                const channelChanged = voiceState.channelId !== chanStr;
                if (channelChanged) membersMap.clear();
                const meta = channelChanged
                    ? resolveChannelMeta(chanStr)
                    : { channelName: voiceState.channelName, guildName: voiceState.guildName };
                voiceState = {
                    connected: true,
                    channelId: chanStr,
                    channelName: meta.channelName || "Voice Channel",
                    guildName: meta.guildName,
                    selfMute: Boolean(ev.self_mute ?? ev.selfMute),
                    selfDeaf: Boolean(ev.self_deaf ?? ev.selfDeaf),
                };
                const prevSelf = membersMap.get(myId);
                membersMap.set(myId, {
                    id: myId,
                    name: prevSelf?.name || resolveDisplayName(myId, ev.member),
                    speaking: prevSelf?.speaking ?? false,
                    mute: voiceState.selfMute || Boolean(ev.mute),
                    deaf: voiceState.selfDeaf || Boolean(ev.deaf),
                });
            }
            pushVoiceSnapshot(true);
            return;
        }

        if (!voiceState.connected || !voiceState.channelId) return;

        if (String(chanId) === voiceState.channelId && userId) {
            const prev = membersMap.get(userId);
            const name = resolveDisplayName(userId, ev.member);
            const mute = Boolean(ev.self_mute ?? ev.selfMute ?? ev.mute);
            const deaf = Boolean(ev.self_deaf ?? ev.selfDeaf ?? ev.deaf);
            if (prev && prev.name === name && prev.mute === mute && prev.deaf === deaf) {
                return;
            }
            membersMap.set(userId, {
                id: userId,
                name,
                speaking: prev?.speaking ?? false,
                mute,
                deaf,
            });
            pushVoiceSnapshot(false);
        } else if (userId && membersMap.has(userId)) {
            membersMap.delete(userId);
            pushVoiceSnapshot(false);
        }
    });

    // 2. Speaking indicator updates
    subscribeGateway("speaking", "SPEAKING", (ev) => {
        if (!ev) return;
        const userId = String(ev.user_id ?? ev.userId ?? "");
        const speaking = Boolean(ev.speaking);
        if (!userId) return;
        const m = membersMap.get(userId);
        if (m) {
            if (m.speaking === speaking) return;
            m.speaking = speaking;
        }
        sendPayload({ type: "speaking", userId, speaking });
    });

    // 3. Incoming calls (DM / Group ringing)
    subscribeGateway("callCreate", "CALL_CREATE", (ev) => {
        if (!ev) return;
        const chanId = String(ev.channel_id ?? ev.channelId ?? "");
        const myId = resolveSelfId();
        const ringingList = Array.isArray(ev.ringing) ? ev.ringing : [];
        const isRingingMe = ringingList.length === 0 || !myId || listContainsId(ringingList, myId);
        if (!isRingingMe) return;

        const meta = resolveChannelMeta(chanId);
        const caller = String(ev.caller_name ?? meta.channelName ?? "Incoming Call").replace(/^@/, "");

        sendPayload(
            {
                type: "incoming_call",
                active: true,
                caller,
                channelId: chanId,
            },
            true
        );
    });

    subscribeGateway("callUpdate", "CALL_UPDATE", (ev) => {
        if (!ev) return;
        const chanId = String(ev.channel_id ?? ev.channelId ?? "");
        const myId = resolveSelfId();
        const ringingList = Array.isArray(ev.ringing) ? ev.ringing : [];
        if (myId && !listContainsId(ringingList, myId)) {
            sendPayload({ type: "incoming_call", active: false, channelId: chanId }, true);
        }
    });

    subscribeGateway("callDelete", "CALL_DELETE", (ev) => {
        const chanId = String(ev?.channel_id ?? ev?.channelId ?? "");
        sendPayload({ type: "incoming_call", active: false, channelId: chanId }, true);
    });

    // 4. Unread DM & mention previews
    subscribeGateway("messageCreate", "MESSAGE_CREATE", (ev) => {
        const msg = ev?.message ?? ev;
        if (!msg) return;
        const myId = resolveSelfId();
        const authorId = String(msg.author?.id ?? "");
        if (myId && authorId === myId) return;

        const isDm = !msg.guild_id && !msg.guildId;
        const mentionsMe =
            Boolean(myId && Array.isArray(msg.mentions) && msg.mentions.some((m) => String(m.id) === myId)) ||
            Boolean(msg.mention_everyone);

        if (!isDm && !mentionsMe) return;

        unreadCount += 1;
        const author = String(msg.author?.global_name ?? msg.author?.username ?? "Discord");
        const content = String(msg.content ?? "").trim() || (msg.attachments?.length ? "[Attachment]" : "New message");
        const chanId = String(msg.channel_id ?? msg.channelId ?? "");
        const meta = chanId ? resolveChannelMeta(chanId) : { channelName: "", guildName: "" };

        sendPayload({
            type: "unread",
            count: unreadCount,
            lastAuthor: author,
            lastChannel: meta.channelName,
            preview: content.slice(0, 120),
        });
    });

    subscribeGateway("messageAck", "MESSAGE_ACK", () => {
        if (unreadCount > 0) {
            unreadCount = 0;
            sendPayload({ type: "unread", count: 0, lastAuthor: "", lastChannel: "", preview: "" });
        }
    });

    // Initial connection + reconnect / command poll loop
    if (hasWebSocket) {
        connectWebSocket();
    } else {
        sendPayload({ type: "hello", client: "phoenix-sunbird", version: "1.0.0" }, true);
    }

    if (setIntervalFn) {
        pollTimer = setIntervalFn(() => {
            if (!wsConnected) {
                if (hasWebSocket) {
                    connectWebSocket();
                } else {
                    pollCommands();
                }
            }
        }, 2000);
    }

    // Optional unload hook if Sunbird supports plugin teardown
    if (typeof phx.onUnload === "function") {
        phx.onUnload(() => {
            unloaded = true;
            if (pollTimer !== null) {
                clearIntervalFn?.(pollTimer);
                pollTimer = null;
            }
            if (voicePushTimer !== null) {
                clearTimeoutFn?.(voicePushTimer);
                voicePushTimer = null;
            }
            for (const fn of cleanups) {
                try {
                    fn();
                } catch {
                    // ignore
                }
            }
            cleanups.length = 0;
            try {
                ws?.close?.();
            } catch {
                // ignore
            }
            ws = null;
            wsConnected = false;
        });
    }

    logInfo("Live Alerts Sunbird bridge initialized (127.0.0.1:" + BRIDGE_PORT + ")");
})();
