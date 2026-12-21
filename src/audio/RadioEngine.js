// Serverless Mathematical UTC Sync RadioEngine for hopRadio (Zero Hugging Face, 24/7 Always-On)
// Every listener hears the exact same second of the exact same track computed from Date.now().

export const radio = new class RadioEngine {
    constructor() {
        this.basePath = (import.meta?.env?.BASE_URL || '/hopRadio/').replace(/\/?$/, '/');
        this.playlist = [];
        this.totalDuration = 0;

        this.audio = null;
        this.isPlaying = false;
        this.shouldBePlaying = false;
        this.volume = 0.7;
        this.currentQuality = '320';
        this.currentTrackIndex = -1;
        this.currentTrack = null;
        this.nextTrack = null;

        // Offline mode support (kept 100% compatible with App.jsx)
        this.isOffline = false;
        this.offlinePlaylist = [];
        this.offlineIndex = 0;

        // UI Hooks
        this.onPlay = null;
        this.onLoadStart = null;
        this.onTrackChange = null;
        this.onQualityChange = null;
        this.onNextTrackUpdate = null;
        this.onBufferingChange = null;
        this.onNetworkStats = null;
        this.onAudioOutputChange = null;

        // Web Audio Analyser for canvas visualizer
        this.context = null;
        this.analyser = null;
        this.sourceNode = null;
        this.dataArray = null;
        this.currentOutputDevice = null;

        this._initialized = false;
        this._metaInterval = null;
        this._statsInterval = null;
        this.sessionTotalBytes = 0;
    }

    async init() {
        if (this._initialized) return;
        this._initialized = true;

        try {
            const res = await fetch(`${this.basePath}playlist.json?v=3`);
            if (res.ok) {
                const data = await res.json();
                this.playlist = Array.isArray(data.tracks) ? data.tracks : [];
                this.totalDuration = Number(data.totalDuration || 0);
            }
        } catch (err) {
            console.error('RadioEngine: failed to load playlist.json', err);
        }

        this._ensureAudioElement();
        this._syncMetadataOnly();

        // Keep track title/next-track synced even before Play is pressed
        this._metaInterval = setInterval(() => {
            if (!this.isOffline) this._syncMetadataOnly();
        }, 3000);

        if (this.onQualityChange) this.onQualityChange(this.currentQuality);
    }

    _ensureAudioElement() {
        if (this.audio) return;
        const audio = new Audio();
        audio.crossOrigin = 'anonymous';
        audio.preload = 'auto';
        audio.volume = this.volume;

        audio.addEventListener('waiting', () => {
            if (this.shouldBePlaying && this.onBufferingChange) this.onBufferingChange(true);
        });
        audio.addEventListener('playing', () => {
            this.isPlaying = true;
            if (this.onBufferingChange) this.onBufferingChange(false);
            if (this.onPlay) this.onPlay();
        });
        audio.addEventListener('pause', () => {
            if (!this.shouldBePlaying) this.isPlaying = false;
        });
        audio.addEventListener('ended', () => {
            if (!this.shouldBePlaying) return;
            if (this.isOffline) {
                this.playNextOffline();
            } else {
                this._loadLivePosition(true);
            }
        });
        audio.addEventListener('error', () => {
            if (!this.shouldBePlaying) return;
            console.warn('RadioEngine: audio error, advancing/resyncing in 1.5s');
            setTimeout(() => {
                if (this.shouldBePlaying) {
                    if (this.isOffline) this.playNextOffline();
                    else this._loadLivePosition(true);
                }
            }, 1500);
        });

        this.audio = audio;
    }

    _initAudioGraph() {
        if (this.context || !this.audio) return;
        try {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (!AudioCtx) return;
            this.context = new AudioCtx();
            this.analyser = this.context.createAnalyser();
            this.analyser.fftSize = 256;
            this.analyser.smoothingTimeConstant = 0.82;
            this.dataArray = new Uint8Array(this.analyser.frequencyBinCount);
            this.sourceNode = this.context.createMediaElementSource(this.audio);
            this.sourceNode.connect(this.analyser);
            this.analyser.connect(this.context.destination);
        } catch (err) {
            console.warn('RadioEngine: WebAudio visualizer init skipped:', err.message);
        }
    }

    resumeContext() {
        if (!this.context) this._initAudioGraph();
        if (this.context && this.context.state === 'suspended') {
            this.context.resume().catch(() => {});
        }
    }

    getLivePosition(nowMs = Date.now()) {
        if (!this.playlist.length || !this.totalDuration) return null;
        const cycleSec = (nowMs / 1000) % this.totalDuration;
        let acc = 0;
        for (let i = 0; i < this.playlist.length; i++) {
            const dur = Number(this.playlist[i].duration || 180);
            if (cycleSec < acc + dur) {
                const nextIdx = (i + 1) % this.playlist.length;
                return {
                    index: i,
                    track: this.playlist[i],
                    nextTrack: this.playlist[nextIdx],
                    offset: Math.max(0, cycleSec - acc)
                };
            }
            acc += dur;
        }
        return {
            index: 0,
            track: this.playlist[0],
            nextTrack: this.playlist[1 % this.playlist.length],
            offset: 0
        };
    }

    _syncMetadataOnly() {
        const pos = this.getLivePosition();
        if (!pos) return;
        const changed = !this.currentTrack || this.currentTrack.file !== pos.track.file;
        this.currentTrack = pos.track;
        this.nextTrack = pos.nextTrack;
        if (changed) {
            if (this.onTrackChange) this.onTrackChange({ title: pos.track.title, artist: pos.track.artist });
            if (this.onNextTrackUpdate && pos.nextTrack) {
                this.onNextTrackUpdate({ title: pos.nextTrack.title, artist: pos.nextTrack.artist });
            }
        }
    }

    _trackUrl(file) {
        const clean = file.startsWith('tracks/') ? file : `tracks/${file}`;
        const encoded = clean.split('/').map(encodeURIComponent).join('/');
        return `${this.basePath}${encoded}`;
    }

    _loadLivePosition(autoPlay = true) {
        const pos = this.getLivePosition();
        if (!pos || !this.audio) return;

        this.currentTrackIndex = pos.index;
        this.currentTrack = pos.track;
        this.nextTrack = pos.nextTrack;

        if (this.onTrackChange) this.onTrackChange({ title: pos.track.title, artist: pos.track.artist });
        if (this.onNextTrackUpdate && pos.nextTrack) {
            this.onNextTrackUpdate({ title: pos.nextTrack.title, artist: pos.nextTrack.artist });
        }
        if (this.onLoadStart) this.onLoadStart();
        if (this.onBufferingChange) this.onBufferingChange(true);

        const targetUrl = this._trackUrl(pos.track.file);
        const targetOffset = pos.offset;

        const seekAndPlay = () => {
            try {
                if (Number.isFinite(this.audio.duration) && targetOffset < this.audio.duration - 1) {
                    this.audio.currentTime = targetOffset;
                }
            } catch {}
            if (autoPlay && this.shouldBePlaying) {
                this.audio.play().catch((err) => {
                    console.warn('RadioEngine: play() blocked or failed:', err.message);
                });
            }
        };

        this.audio.onloadedmetadata = () => {
            this.audio.onloadedmetadata = null;
            seekAndPlay();
        };
        this.audio.src = targetUrl;
        this.audio.load();
    }

    play() {
        this._ensureAudioElement();
        this.resumeContext();
        this.shouldBePlaying = true;
        if (this.isOffline && this.offlinePlaylist.length) {
            this.audio.play().catch(() => {});
        } else {
            this._loadLivePosition(true);
        }
        this._startStatsTicker();
    }

    pause() {
        this.shouldBePlaying = false;
        this.isPlaying = false;
        if (this.audio) this.audio.pause();
        if (this.onBufferingChange) this.onBufferingChange(false);
        this._stopStatsTicker();
    }

    reconnect() {
        this.shouldBePlaying = true;
        if (this.isOffline) {
            if (this.audio) this.audio.play().catch(() => {});
        } else {
            this._loadLivePosition(true);
        }
    }

    setVolume(val) {
        this.volume = Math.min(1, Math.max(0, Number(val)));
        if (this.audio) this.audio.volume = this.volume;
    }

    setQuality(q) {
        this.currentQuality = q === '192' ? '192' : '320';
        if (this.onQualityChange) this.onQualityChange(this.currentQuality);
    }

    async selectAudioOutput() {
        if (!navigator.mediaDevices || typeof navigator.mediaDevices.selectAudioOutput !== 'function') return;
        try {
            const dev = await navigator.mediaDevices.selectAudioOutput();
            if (this.audio && typeof this.audio.setSinkId === 'function') {
                await this.audio.setSinkId(dev.deviceId);
                this.currentOutputDevice = dev;
                if (this.onAudioOutputChange) this.onAudioOutputChange(dev);
            }
        } catch {}
    }

    getAudioData() {
        if (!this.analyser || !this.dataArray) return null;
        this.analyser.getByteFrequencyData(this.dataArray);
        return this.dataArray;
    }

    _startStatsTicker() {
        this._stopStatsTicker();
        this._statsInterval = setInterval(() => {
            if (!this.isPlaying) return;
            this.sessionTotalBytes += 24000; // ~192 kbps approx estimate
            if (this.onNetworkStats) {
                this.onNetworkStats({
                    bitrate: this.currentQuality === '192' ? 192 : 320,
                    totalBytes: this.sessionTotalBytes,
                    buffered: this.audio?.buffered?.length ? 10 : 0
                });
            }
        }, 1000);
    }

    _stopStatsTicker() {
        if (this._statsInterval) {
            clearInterval(this._statsInterval);
            this._statsInterval = null;
        }
    }

    // Offline Mode Helpers
    playOffline(tracks) {
        this.isOffline = true;
        this.offlinePlaylist = Array.isArray(tracks) ? tracks : [];
        this.offlineIndex = 0;
        this.shouldBePlaying = true;
        this._playOfflineIndex(0);
    }

    _playOfflineIndex(idx) {
        if (!this.offlinePlaylist.length) return;
        this.offlineIndex = (idx + this.offlinePlaylist.length) % this.offlinePlaylist.length;
        const item = this.offlinePlaylist[this.offlineIndex];
        const next = this.offlinePlaylist[(this.offlineIndex + 1) % this.offlinePlaylist.length];
        if (this.onTrackChange) this.onTrackChange({ title: item.title, artist: item.artist });
        if (this.onNextTrackUpdate && next) this.onNextTrackUpdate({ title: next.title, artist: next.artist });
        this._ensureAudioElement();
        this.audio.src = item.download_url || this._trackUrl(item.file);
        this.audio.play().catch(() => {});
    }

    playNextOffline() {
        this._playOfflineIndex(this.offlineIndex + 1);
    }

    playPrevOffline() {
        this._playOfflineIndex(this.offlineIndex - 1);
    }

    switchToLive() {
        this.isOffline = false;
        if (this.shouldBePlaying) this._loadLivePosition(true);
        else this._syncMetadataOnly();
    }
}();
