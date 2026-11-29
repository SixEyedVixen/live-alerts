// @name Live Alerts Bridge
// @description Bridges Discord Phoenix (Sunbird) voice state, speaking indicators, incoming calls, and unread DMs to Live Alerts (localhost-only)
// @version 1.0.0
// @author SixEyedVixen
// @enabled true

declare const phoenix: any;

(function () {
    const BRIDGE_PORT = 6469;
    const HTTP_BASE = `http://127.0.0.1:${BRIDGE_PORT}`;
    const WS_URL = `ws://127.0.0.1:${BRIDGE_PORT}/ws`;

    const phx: any = typeof phoenix !== "undefined" ? phoenix : (globalThis as any).phoenix;
    if (!phx) {
        return;
    }

    const logInfo = (msg: string) => {
        try {
            phx.log?.info?.(`[LiveAlertsBridge] ${msg}`);
        } catch {
            // ignore logging failures
        }
    };

    const logWarn = (msg: string) => {
        try {
            phx.log?.warn?.(`[LiveAlertsBridge] ${msg}`);
        } catch {
            // ignore logging failures
        }
    };

    type BridgeCommand = {
        cmd: string;
        channelId?: string;
    };

    let ws: any = null;
    let wsConnected = false;
    let lastConnectAttempt = 0;
    let backoffMs = 2000;
    let pollTimer: any = null;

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
    const membersMap = new Map<string, { id: string; name: string; speaking: boolean; mute: boolean; deaf: boolean }>();
    let unreadCount = 0;

    function getFetch(): any {
        if (typeof fetch === "function") return fetch;
        if (typeof phx.fetch === "function") return phx.fetch.bind(phx);
        return null;
    }

    function sendHttpEvent(payload: Record<string, unknown>) {
        const fn = getFetch();
        if (!fn) return;
        try {
            fn(`${HTTP_BASE}/event`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
            })
                .then((res: any) => (res && typeof res.json === "function" ? res.json() : null))
                .then((data: any) => {
                    backoffMs = 2000;
                    if (data && Array.isArray(data.commands)) {
                        for (const c of data.commands) {
                            handleInboundCommand(c);
                        }
                    }
                })
                .catch(() => {
                    backoffMs = Math.min(backoffMs * 2, 15000);
                });
        } catch {
            // Dynamic Island is closed or in Deep Sleep
        }
    }

    function pollCommands() {
        if (wsConnected) return;
        const fn = getFetch();
        if (!fn) return;
        const now = Date.now();
        if (now - lastConnectAttempt < backoffMs) return;
        lastConnectAttempt = now;

        try {
            fn(`${HTTP_BASE}/poll`, { method: "GET" })
                .then((res: any) => (res && typeof res.json === "function" ? res.json() : null))
                .then((data: any) => {
                    backoffMs = 2000;
                    if (data && Array.isArray(data.commands)) {
                        for (const c of data.commands) {
                            handleInboundCommand(c);
                        }
                    }
                })
                .catch(() => {
                    backoffMs = Math.min(backoffMs * 2, 15000);
                });
        } catch {
            // ignore
        }
    }

    function sendPayload(payload: Record<string, unknown>) {
        if (ws && wsConnected && ws.readyState === 1) {
            try {
                ws.send(JSON.stringify(payload));
                return;
            } catch {
                wsConnected = false;
            }
        }
        sendHttpEvent(payload);
    }

    function connectWebSocket() {
        const WS = (globalThis as any).WebSocket ?? phx.WebSocket;
        if (typeof WS !== "function") {
            // Runtime has no WebSocket; HTTP POST/poll fallback stays active
            return;
        }
        if (ws && (ws.readyState === 0 || ws.readyState === 1)) {
            return;
        }
        try {
            ws = new WS(WS_URL);
            ws.onopen = () => {
                wsConnected = true;
                backoffMs = 2000;
                logInfo("WebSocket connected to Live Alerts");
                sendPayload({ type: "hello", client: "phoenix-sunbird", version: "1.0.0" });
                pushVoiceSnapshot();
            };
            ws.onmessage = (evt: any) => {
                try {
                    const msg = JSON.parse(String(evt?.data ?? evt ?? "{}"));
                    if (msg && typeof msg.cmd === "string") {
                        handleInboundCommand(msg);
                    }
                } catch {
                    // ignore malformed inbound frame
                }
            };
            ws.onclose = () => {
                wsConnected = false;
                ws = null;
            };
            ws.onerror = () => {
                wsConnected = false;
            };
        } catch {
            wsConnected = false;
        }
    }

    function handleInboundCommand(c: BridgeCommand) {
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

    function pushVoiceSnapshot() {
        sendPayload({
            type: "voice_state",
            connected: voiceState.connected,
            channelName: voiceState.channelName,
            guildName: voiceState.guildName,
            selfMute: voiceState.selfMute,
            selfDeaf: voiceState.selfDeaf,
            members: Array.from(membersMap.values()).slice(0, 8),
        });
    }

    function resolveSelfId(): string {
        if (selfUserId) return selfUserId;
        try {
            const u = phx.user?.getCurrentUser?.() ?? phx.users?.getCurrentUser?.() ?? phx.currentUser;
            if (u?.id) selfUserId = String(u.id);
        } catch {
            // ignore
        }
        return selfUserId;
    }

    function resolveChannelMeta(channelId: string): { channelName: string; guildName: string } {
        let channelName = "";
        let guildName = "";
        try {
            const ch = phx.channels?.getChannel?.(channelId) ?? phx.stores?.ChannelStore?.getChannel?.(channelId);
            if (ch) {
                channelName = String(ch.name || (ch.rawRecipients?.[0]?.username ? `@${ch.rawRecipients[0].username}` : "") || "Voice");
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

    function resolveDisplayName(userId: string, fallbackMember?: any): string {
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

    function subscribeGateway(camelName: string, upperName: string, handler: (data: any) => void) {
        const gw = phx.gateway;
        if (!gw) return;
        try {
            const signal = gw[camelName] ?? gw[upperName];
            if (signal) {
                if (typeof signal.addListener === "function") {
                    signal.addListener(handler);
                    return;
                }
                if (typeof signal.subscribe === "function") {
                    signal.subscribe(handler);
                    return;
                }
                if (typeof signal.on === "function") {
                    signal.on(handler);
                    return;
                }
                if (typeof signal === "function") {
                    signal(handler);
                    return;
                }
            }
            if (typeof gw.on === "function") {
                gw.on(upperName, handler);
                gw.on(camelName, handler);
            } else if (typeof gw.addEventListener === "function") {
                gw.addEventListener(upperName, handler);
            }
        } catch (err) {
            logWarn(`Failed subscribing to ${camelName}: ${String(err)}`);
        }
    }

    // 1. Voice state changes (join, leave, channel member sync, self mute/deafen)
    subscribeGateway("voiceStateUpdate", "VOICE_STATE_UPDATE", (ev: any) => {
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
                const channelChanged = voiceState.channelId !== String(chanId);
                if (channelChanged) membersMap.clear();
                const meta = resolveChannelMeta(String(chanId));
                voiceState = {
                    connected: true,
                    channelId: String(chanId),
                    channelName: meta.channelName || "Voice Channel",
                    guildName: meta.guildName,
                    selfMute: Boolean(ev.self_mute ?? ev.selfMute),
                    selfDeaf: Boolean(ev.self_deaf ?? ev.selfDeaf),
                };
                membersMap.set(myId, {
                    id: myId,
                    name: resolveDisplayName(myId, ev.member),
                    speaking: false,
                    mute: voiceState.selfMute || Boolean(ev.mute),
                    deaf: voiceState.selfDeaf || Boolean(ev.deaf),
                });
            }
            pushVoiceSnapshot();
            return;
        }

        if (!voiceState.connected || !voiceState.channelId) return;

        if (String(chanId) === voiceState.channelId && userId) {
            const prev = membersMap.get(userId);
            membersMap.set(userId, {
                id: userId,
                name: resolveDisplayName(userId, ev.member),
                speaking: prev?.speaking ?? false,
                mute: Boolean(ev.self_mute ?? ev.selfMute ?? ev.mute),
                deaf: Boolean(ev.self_deaf ?? ev.selfDeaf ?? ev.deaf),
            });
            pushVoiceSnapshot();
        } else if (userId && membersMap.has(userId)) {
            membersMap.delete(userId);
            pushVoiceSnapshot();
        }
    });

    // 2. Speaking indicator updates
    subscribeGateway("speaking", "SPEAKING", (ev: any) => {
        if (!ev) return;
        const userId = String(ev.user_id ?? ev.userId ?? "");
        const speaking = Boolean(ev.speaking);
        if (!userId) return;
        const m = membersMap.get(userId);
        if (m) m.speaking = speaking;
        sendPayload({ type: "speaking", userId, speaking });
    });

    // 3. Incoming calls (DM / Group ringing)
    subscribeGateway("callCreate", "CALL_CREATE", (ev: any) => {
        if (!ev) return;
        const chanId = String(ev.channel_id ?? ev.channelId ?? "");
        const meta = resolveChannelMeta(chanId);
        const caller = String(ev.caller_name ?? meta.channelName ?? "Incoming Call").replace(/^@/, "");
        const myId = resolveSelfId();
        const ringingList: any[] = Array.isArray(ev.ringing) ? ev.ringing : [];
        const isRingingMe = ringingList.length === 0 || !myId || ringingList.map(String).includes(myId);
        if (!isRingingMe) return;

        sendPayload({
            type: "incoming_call",
            active: true,
            caller,
            channelId: chanId,
        });
    });

    subscribeGateway("callUpdate", "CALL_UPDATE", (ev: any) => {
        if (!ev) return;
        const chanId = String(ev.channel_id ?? ev.channelId ?? "");
        const myId = resolveSelfId();
        const ringingList: any[] = Array.isArray(ev.ringing) ? ev.ringing : [];
        if (myId && !ringingList.map(String).includes(myId)) {
            sendPayload({ type: "incoming_call", active: false, channelId: chanId });
        }
    });

    subscribeGateway("callDelete", "CALL_DELETE", (ev: any) => {
        const chanId = String(ev?.channel_id ?? ev?.channelId ?? "");
        sendPayload({ type: "incoming_call", active: false, channelId: chanId });
    });

    // 4. Unread DM & mention previews
    subscribeGateway("messageCreate", "MESSAGE_CREATE", (ev: any) => {
        const msg = ev?.message ?? ev;
        if (!msg) return;
        const myId = resolveSelfId();
        const authorId = String(msg.author?.id ?? "");
        if (myId && authorId === myId) return;

        const isDm = !msg.guild_id && !msg.guildId;
        const mentionsMe =
            Boolean(myId && Array.isArray(msg.mentions) && msg.mentions.some((m: any) => String(m.id) === myId)) ||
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
    sendPayload({ type: "hello", client: "phoenix-sunbird", version: "1.0.0" });
    connectWebSocket();

    pollTimer = setInterval(() => {
        if (!wsConnected) {
            connectWebSocket();
            pollCommands();
        }
    }, 1000);

    // Optional unload hook if Sunbird supports plugin teardown
    if (typeof phx.onUnload === "function") {
        phx.onUnload(() => {
            if (pollTimer !== null) clearInterval(pollTimer);
            try {
                ws?.close?.();
            } catch {
                // ignore
            }
        });
    }

    logInfo("Live Alerts Sunbird bridge initialized (127.0.0.1:" + BRIDGE_PORT + ")");
})();
