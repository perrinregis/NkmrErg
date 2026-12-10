window.workoutVisualizer = {
    containerId: null,
    containerEl: null,
    settings: {
        mode: 'landscape3d',
        environment: 'alpine',
        quality: 'auto',
        cameraMode: 'chase'
    },
    activeMode: null,
    engine3d: null,
    lastState: null,
    loadingToken: 0,
    _modulePromise: null,

    normalizeSettings: function (raw) {
        const s = raw || {};
        const mode = (s.mode || s.Mode || 'landscape3d').toLowerCase();
        const environment = (s.environment || s.Environment || 'alpine').toLowerCase();
        const quality = (s.quality || s.Quality || 'auto').toLowerCase();
        const cameraMode = (s.cameraMode || s.CameraMode || 'chase').toLowerCase();
        return {
            mode: mode === 'tron' ? 'tron' : 'landscape3d',
            environment: ['alpine', 'sunset', 'desert'].includes(environment) ? environment : 'alpine',
            quality: ['auto', 'eco', 'high'].includes(quality) ? quality : 'auto',
            cameraMode: cameraMode === 'firstperson' ? 'firstperson' : 'chase'
        };
    },

    isWebGLSupported: function () {
        try {
            const testCanvas = document.createElement('canvas');
            return !!(window.WebGLRenderingContext && (testCanvas.getContext('webgl2') || testCanvas.getContext('webgl') || testCanvas.getContext('experimental-webgl')));
        } catch (e) {
            return false;
        }
    },

    init: async function (containerId, rawSettings) {
        this.dispose();
        this.containerId = containerId;
        this.containerEl = document.getElementById(containerId);
        this.settings = this.normalizeSettings(rawSettings);
        return await this.applyMode(this.settings);
    },

    setSettings: async function (rawSettings) {
        const prev = this.settings;
        const next = this.normalizeSettings(rawSettings);
        this.settings = next;

        if (!this.containerEl && this.containerId) {
            this.containerEl = document.getElementById(this.containerId);
        }
        if (!this.containerEl) return this.activeMode || 'tron';

        // Changement de mode ou changement de qualité 3D -> réinitialisation complète
        if (next.mode !== this.activeMode || (next.mode === 'landscape3d' && next.quality !== prev.quality)) {
            return await this.applyMode(next);
        }

        // Changement à chaud de décor ou de caméra en 3D
        if (this.activeMode === 'landscape3d' && this.engine3d) {
            this.engine3d.applyOptions(next);
        }
        return this.activeMode;
    },

    applyMode: async function (settings) {
        if (!this.containerEl) return 'tron';
        const token = ++this.loadingToken;
        this.disposeEnginesOnly();

        if (settings.mode === 'landscape3d' && this.isWebGLSupported()) {
            try {
                if (!this._modulePromise) {
                    this._modulePromise = import('./landscape3d.js');
                }
                const mod = await this._modulePromise;
                if (token !== this.loadingToken || !this.containerEl) return this.activeMode || 'tron';

                this.engine3d = mod.createLandscapeEngine(
                    this.containerEl,
                    settings,
                    () => {
                        console.warn('WebGL indisponible ou contexte perdu, bascule vers le mode Tron.');
                        this.fallbackToTron();
                    }
                );
                this.activeMode = 'landscape3d';
                if (this.lastState) {
                    this.engine3d.update(this.lastState);
                }
                return 'landscape3d';
            } catch (err) {
                console.warn('Échec chargement moteur 3D, fallback vers Tron :', err);
                this._modulePromise = null;
            }
        }

        return this.startTron();
    },

    startTron: function () {
        if (!this.containerEl) return 'tron';
        this.disposeEnginesOnly();

        const canvas = document.createElement('canvas');
        canvas.id = 'tron-highway-canvas';
        canvas.className = 'w-full h-full block pointer-events-none';
        this.containerEl.innerHTML = '';
        this.containerEl.appendChild(canvas);

        if (window.tronHighway) {
            window.tronHighway.init('tron-highway-canvas');
        }
        this.activeMode = 'tron';
        if (this.lastState) {
            this.pushToTron(this.lastState);
        }
        return 'tron';
    },

    fallbackToTron: function () {
        this.loadingToken++;
        this.startTron();
    },

    pushToTron: function (state) {
        if (!window.tronHighway || !state) return;
        window.tronHighway.update(
            state.speedKmh,
            state.cadence,
            state.targetRatio,
            state.power,
            state.isRunning,
            state.zoneColor,
            state.targetWatts,
            state.remainingSeconds,
            state.nextRatio,
            state.nextZoneColor
        );
    },

    update: function (state) {
        if (!state) return;
        this.lastState = state;
        if (this.activeMode === 'landscape3d' && this.engine3d) {
            this.engine3d.update(state);
        } else if (this.activeMode === 'tron') {
            this.pushToTron(state);
        }
    },

    disposeEnginesOnly: function () {
        if (this.engine3d) {
            try { this.engine3d.dispose(); } catch (e) { }
            this.engine3d = null;
        }
        if (window.tronHighway) {
            try { window.tronHighway.dispose(); } catch (e) { }
        }
        if (this.containerEl) {
            this.containerEl.innerHTML = '';
        }
        this.activeMode = null;
    },

    dispose: function () {
        this.loadingToken++;
        this.disposeEnginesOnly();
        this.containerEl = null;
        this.lastState = null;
    }
};
