window.trainerBluetooth = window.wahooBluetooth = {
    device: null,
    server: null,
    powerCharacteristic: null,
    controlPointCharacteristic: null,
    indoorBikeCharacteristic: null,
    isMock: false,
    mockInterval: null,
    mockTargetPower: 150,
    
    // Suivi précis de la cadence
    lastCrankRevs: undefined,
    lastCrankTime: undefined,
    lastCrankEventTimestamp: 0,
    lastCadenceSent: 0,
    cadenceWatchdog: null,
    
    connect: async function (dotNetHelper, useMock = false) {
        this.isMock = useMock;
        
        // Nettoyage préalable
        this.resetCadenceState();
        
        if (useMock) {
            console.log("Démarrage du mode simulation (Mock)...");
            this.mockTargetPower = 150;
            
            this.mockInterval = setInterval(() => {
                let fluctuation = (Math.random() * 0.1 - 0.05) * this.mockTargetPower;
                let current = Math.round(this.mockTargetPower + fluctuation);
                if (current < 0) current = 0;
                dotNetHelper.invokeMethodAsync('UpdatePower', current);
                
                let mockCadence = Math.round(70 + (current / 10) + (Math.random() * 4 - 2));
                dotNetHelper.invokeMethodAsync('UpdateCadence', mockCadence);
            }, 1000);
            
            return "Connecté avec succès (SIMULATEUR)";
        }

        if (!navigator.bluetooth || typeof navigator.bluetooth.requestDevice !== 'function') {
            const ua = navigator.userAgent || '';
            const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
            if (isIOS) {
                return "Bluetooth Web non supporté sur iPhone/iPad (Safari, Chrome iOS...). " +
                       "Ouvrez l'application dans le navigateur « Bluefy » (App Store) pour vous connecter au home-trainer.";
            }
            return "Bluetooth Web non supporté par ce navigateur. Utilisez Chrome ou Edge (et une connexion HTTPS).";
        }

        try {
            console.log("Requesting Bluetooth Device...");
            this.device = await navigator.bluetooth.requestDevice({
                filters: [{ services: ['cycling_power'] }, { services: ['fitness_machine'] }],
                optionalServices: ['cycling_power', 'fitness_machine']
            });

            console.log("Connecting to GATT Server...");
            this.server = await this.device.gatt.connect();

            // 1. Service Cycling Power (Watts + Cadence par révolutions de manivelle)
            try {
                console.log("Getting Cycling Power Service...");
                const cpService = await this.server.getPrimaryService('cycling_power');
                this.powerCharacteristic = await cpService.getCharacteristic('cycling_power_measurement');
                
                await this.powerCharacteristic.startNotifications();
                this.powerCharacteristic.addEventListener('characteristicvaluechanged', (event) => {
                    let value = event.target.value;
                    let flags = value.getUint16(0, true);
                    let power = value.getInt16(2, true);
                    dotNetHelper.invokeMethodAsync('UpdatePower', power);

                    // Décalage pour trouver les données de manivelle (Crank Revolution Data)
                    let offset = 4;
                    if ((flags & 1) !== 0) offset += 1; // Pedal Power Balance
                    if ((flags & 4) !== 0) offset += 2; // Accumulated Torque
                    if ((flags & 16) !== 0) offset += 6; // Wheel Revolution Data

                    if ((flags & 32) !== 0) { // Crank Revolution Data présent
                        let crankRevs = value.getUint16(offset, true);
                        let crankTime = value.getUint16(offset + 2, true);
                        let now = Date.now();
                        
                        if (this.lastCrankTime !== undefined) {
                            let timeDiff = crankTime - this.lastCrankTime;
                            if (timeDiff < 0) timeDiff += 65536; // Résolution 1/1024s (overflow 16-bit)
                            
                            let revDiff = crankRevs - this.lastCrankRevs;
                            if (revDiff < 0) revDiff += 65536;

                            if (revDiff > 0 && timeDiff > 0) {
                                // Pédalage actif détecté
                                let cadence = Math.round((revDiff * 1024 * 60) / timeDiff);
                                if (cadence > 0 && cadence < 250) {
                                    this.lastCrankEventTimestamp = now;
                                    this.lastCadenceSent = cadence;
                                    dotNetHelper.invokeMethodAsync('UpdateCadence', cadence);
                                }
                                this.lastCrankRevs = crankRevs;
                                this.lastCrankTime = crankTime;
                            } else {
                                // Pas de nouveau tour de pédale (revDiff == 0 ou timeDiff == 0)
                                let elapsed = now - this.lastCrankEventTimestamp;
                                // Si arrêt de pédalage depuis plus de 1.2s ou puissance à 0 depuis plus de 800ms
                                if (elapsed > 1200 || (power === 0 && elapsed > 800)) {
                                    if (this.lastCadenceSent !== 0) {
                                        this.lastCadenceSent = 0;
                                        dotNetHelper.invokeMethodAsync('UpdateCadence', 0);
                                    }
                                }
                            }
                        } else {
                            this.lastCrankRevs = crankRevs;
                            this.lastCrankTime = crankTime;
                            this.lastCrankEventTimestamp = now;
                        }
                    }
                });
            } catch (e) {
                console.warn("Cycling power service not available:", e);
            }

            // 2. Service Fitness Machine (FTMS) pour contrôle ERG et cadence directe si dispo
            try {
                console.log("Getting Fitness Machine Service...");
                const ftmsService = await this.server.getPrimaryService('fitness_machine');
                
                // Point de contrôle ERG
                this.controlPointCharacteristic = await ftmsService.getCharacteristic('fitness_machine_control_point');
                console.log("Requesting FTMS control...");
                await this.controlPointCharacteristic.writeValue(new Uint8Array([0x00])); // 0x00 : Request Control
                console.log("FTMS control granted.");

                // Essai d'écoute de la cadence instantanée native FTMS (indoor_bike_data)
                try {
                    this.indoorBikeCharacteristic = await ftmsService.getCharacteristic('indoor_bike_data');
                    await this.indoorBikeCharacteristic.startNotifications();
                    this.indoorBikeCharacteristic.addEventListener('characteristicvaluechanged', (evt) => {
                        let val = evt.target.value;
                        let f = val.getUint16(0, true);
                        let off = 2;
                        if ((f & 1) === 0) off += 2; // Instantaneous Speed
                        if ((f & 2) !== 0) off += 2; // Average Speed
                        if ((f & 4) !== 0) { // Instantaneous Cadence présent (0.5 RPM)
                            let instantCadence = Math.round(val.getUint16(off, true) * 0.5);
                            this.lastCrankEventTimestamp = Date.now();
                            this.lastCadenceSent = instantCadence;
                            dotNetHelper.invokeMethodAsync('UpdateCadence', instantCadence);
                        }
                    });
                    console.log("FTMS Indoor Bike Data cadence actif.");
                } catch(err) {
                    console.log("FTMS Indoor Bike Data non requis ou indisponible, calcul via CrankRevs actif.");
                }
            } catch(e) {
                console.warn("FTMS service not available:", e);
            }

            // 3. Watchdog actif : vérifie toutes les 250ms si le cycliste a arrêté de pédaler
            if (this.cadenceWatchdog) clearInterval(this.cadenceWatchdog);
            this.cadenceWatchdog = setInterval(() => {
                let now = Date.now();
                if (this.lastCrankEventTimestamp > 0 && (now - this.lastCrankEventTimestamp > 1400)) {
                    if (this.lastCadenceSent !== 0) {
                        this.lastCadenceSent = 0;
                        dotNetHelper.invokeMethodAsync('UpdateCadence', 0);
                    }
                }
            }, 250);

            console.log("Connected.");
            return "Connecté avec succès";
        } catch (error) {
            console.error("Bluetooth connection failed", error);
            return error.toString();
        }
    },

    resetCadenceState: function () {
        if (this.cadenceWatchdog) {
            clearInterval(this.cadenceWatchdog);
            this.cadenceWatchdog = null;
        }
        this.lastCrankRevs = undefined;
        this.lastCrankTime = undefined;
        this.lastCrankEventTimestamp = 0;
        this.lastCadenceSent = 0;
    },

    _isWritingPower: false,
    _pendingTargetPower: null,

    setTargetPower: async function (power) {
        if (this.isMock) {
            console.log("SIMULATEUR: Target power set to " + power + "W");
            this.mockTargetPower = power;
            return true;
        }

        if (!this.controlPointCharacteristic) {
            console.error("FTMS Control point not available.");
            return false;
        }

        this._pendingTargetPower = power;
        if (this._isWritingPower) {
            // Un envoi est déjà en cours sur le Bluetooth FTMS, la valeur en attente sera envoyée dès la fin du transfert
            return true;
        }

        this._isWritingPower = true;
        try {
            while (this._pendingTargetPower !== null) {
                const targetToSend = this._pendingTargetPower;
                this._pendingTargetPower = null;

                const buffer = new ArrayBuffer(3);
                const view = new DataView(buffer);
                view.setUint8(0, 0x05); // Op Code
                view.setInt16(1, targetToSend, true); // Power in Watts

                await this.controlPointCharacteristic.writeValue(buffer);
                console.log("Target power set to " + targetToSend + "W");
            }
            return true;
        } catch(e) {
            console.error("Failed to set target power", e);
            return false;
        } finally {
            this._isWritingPower = false;
        }
    },

    disconnect: function () {
        this.resetCadenceState();

        if (this.isMock) {
            if (this.mockInterval) clearInterval(this.mockInterval);
            console.log("SIMULATEUR: Disconnected");
            this.isMock = false;
            return;
        }
        
        if (this.device && this.device.gatt.connected) {
            this.device.gatt.disconnect();
            console.log("Disconnected");
        }
    }
};

window.workoutScreen = {
    wakeLock: null,
    wakeLockRequested: false,
    _visibilityBound: false,

    requestWakeLock: async function () {
        this.wakeLockRequested = true;
        try {
            if ('wakeLock' in navigator) {
                if (!this.wakeLock || this.wakeLock.released) {
                    this.wakeLock = await navigator.wakeLock.request('screen');
                    this.wakeLock.addEventListener('release', () => {
                        console.log('Screen Wake Lock relâché');
                    });
                    console.log('Screen Wake Lock actif : écran maintenu allumé.');
                }
            } else {
                console.warn('Screen Wake Lock API non supportée sur ce navigateur.');
            }
        } catch (err) {
            console.warn('Screen Wake Lock refusé ou erreur:', err);
        }

        if (!this._visibilityBound) {
            this._visibilityBound = true;
            document.addEventListener('visibilitychange', async () => {
                if (this.wakeLockRequested && document.visibilityState === 'visible') {
                    await this.requestWakeLock();
                }
            });
        }
    },

    releaseWakeLock: function () {
        this.wakeLockRequested = false;
        if (this.wakeLock !== null) {
            try {
                this.wakeLock.release();
            } catch (e) { }
            this.wakeLock = null;
            console.log('Screen Wake Lock désactivé.');
        }
    },

    lockLandscape: async function () {
        try {
            if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
                await document.documentElement.requestFullscreen();
            }
            if (screen.orientation && screen.orientation.lock) {
                await screen.orientation.lock("landscape");
            }
        } catch (e) {
            console.warn("Orientation lock not supported or denied:", e);
        }
    },
    unlockOrientation: async function () {
        try {
            if (screen.orientation && screen.orientation.unlock) {
                screen.orientation.unlock();
            }
            if (document.exitFullscreen && document.fullscreenElement) {
                await document.exitFullscreen();
            }
        } catch (e) { }
    },
    scrollToActiveStep: function (elementId) {
        setTimeout(() => {
            const container = document.getElementById('workout-steps-container');
            const el = document.getElementById(elementId);
            if (container && el) {
                const containerRect = container.getBoundingClientRect();
                const elRect = el.getBoundingClientRect();
                const targetTop = container.scrollTop + (elRect.top - containerRect.top) - 6;
                container.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
            } else if (el) {
                el.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        }, 40);
    },
    toggleFullscreen: async function () {
        try {
            if (!document.fullscreenElement) {
                if (document.documentElement.requestFullscreen) {
                    await document.documentElement.requestFullscreen();
                }
                if (screen.orientation && screen.orientation.lock) {
                    await screen.orientation.lock("landscape");
                }
                return true;
            } else {
                if (document.exitFullscreen) {
                    await document.exitFullscreen();
                }
                if (screen.orientation && screen.orientation.unlock) {
                    screen.orientation.unlock();
                }
                return false;
            }
        } catch (e) {
            console.warn("Fullscreen toggle error:", e);
            return !!document.fullscreenElement;
        }
    },
    isFullscreen: function () {
        return !!document.fullscreenElement;
    }
};

window.tronHighway = {
    canvas: null,
    ctx: null,
    animId: null,
    lastTime: 0,
    travelZ: 0,
    width: 0,
    height: 0,
    _resizeHandler: null,

    // Valeurs d'état lissées pour transitions douces
    targetSpeed: 25,
    currentSpeed: 25,
    targetHorizonYRatio: 0.55,
    currentHorizonYRatio: 0.55,
    nextHorizonYRatio: 0.55,
    targetColor: "#2563eb",
    currentColor: [37, 99, 235],
    targetRgb: [37, 99, 235],
    nextRgb: [37, 99, 235],
    finDeZoneBlend: 0,
    smoothRemaining: 999,
    cadence: 0,
    power: 0,
    isRunning: false,
    slopePercent: 0,
    targetWatts: 0,
    remainingSeconds: 999,

    init: function (canvasId) {
        this.dispose();
        this.canvas = document.getElementById(canvasId);
        if (!this.canvas) return;
        this.ctx = this.canvas.getContext('2d');
        if (!this.ctx) return;

        this.resize();
        this._resizeHandler = () => this.resize();
        window.addEventListener('resize', this._resizeHandler);

        this.lastTime = performance.now();
        const renderLoop = (time) => {
            this.render(time);
            this.animId = requestAnimationFrame(renderLoop);
        };
        this.animId = requestAnimationFrame(renderLoop);
    },

    resize: function () {
        if (!this.canvas) return;
        const rect = this.canvas.getBoundingClientRect();
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        this.width = rect.width;
        this.height = rect.height;
        this.canvas.width = Math.max(10, Math.floor(rect.width * dpr));
        this.canvas.height = Math.max(10, Math.floor(rect.height * dpr));
        if (this.ctx) {
            this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }
    },

    update: function (speedKmh, cadence, targetRatio, currentPower, isRunning, zoneColorHex, targetWatts, remainingSeconds, nextRatio, nextZoneColorHex) {
        this.cadence = cadence || 0;
        this.power = currentPower || 0;
        this.isRunning = isRunning;
        this.targetWatts = targetWatts || 0;
        const newRem = (remainingSeconds !== undefined) ? remainingSeconds : 999;
        if (Math.abs(newRem - this.smoothRemaining) > 1.5 || newRem > this.remainingSeconds) {
            this.smoothRemaining = newRem;
        }
        this.remainingSeconds = newRem;

        // Vitesse d'animation : réelle ou basée sur cadence
        let spd = speedKmh || 0;
        if (spd <= 0 && cadence > 0) spd = cadence * 0.35;
        if (spd <= 0 && isRunning) spd = 10;
        if (!isRunning) spd = 0;
        this.targetSpeed = spd;

        // Pente calculée d'après l'effort (ratio FTP)
        const ratio = Math.max(0.4, Math.min(targetRatio || 1.0, 1.8));
        this.slopePercent = Math.round((ratio - 0.75) * 12 * 10) / 10;

        // L'horizon s'élève lors des fortes montées / efforts élevés
        const horizonNorm = 0.58 - (ratio - 0.5) * 0.22;
        this.targetHorizonYRatio = Math.max(0.26, Math.min(0.68, horizonNorm));

        const nRatio = Math.max(0.4, Math.min((nextRatio !== undefined ? nextRatio : ratio), 1.8));
        const nextHorizonNorm = 0.58 - (nRatio - 0.5) * 0.22;
        this.nextHorizonYRatio = Math.max(0.26, Math.min(0.68, nextHorizonNorm));

        // Teinte de la zone actuelle et de la zone suivante
        if (zoneColorHex) {
            this.targetColor = zoneColorHex;
            this.targetRgb = this.hexToRgb(zoneColorHex);
        }
        if (nextZoneColorHex) {
            this.nextRgb = this.hexToRgb(nextZoneColorHex);
        } else {
            this.nextRgb = this.targetRgb.slice();
        }
    },

    hexToRgb: function (hex) {
        hex = (hex || "#2563eb").replace('#', '');
        if (hex.length === 3) {
            hex = hex.split('').map(c => c + c).join('');
        }
        const num = parseInt(hex, 16);
        return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
    },

    render: function (now) {
        if (!this.ctx || !this.width || !this.height) return;

        const dt = Math.min((now - this.lastTime) / 1000, 0.1);
        this.lastTime = now;

        const W = this.width;
        const H = this.height;
        const ctx = this.ctx;

        // Décompte continu fluide pour le fondu des 5 dernières secondes
        if (this.isRunning && this.remainingSeconds <= 5 && this.remainingSeconds > 0) {
            this.smoothRemaining = Math.max(0, this.smoothRemaining - dt);
            // Garde smoothRemaining cohérent avec remainingSeconds
            if (this.smoothRemaining > this.remainingSeconds) {
                this.smoothRemaining = this.remainingSeconds;
            } else if (this.remainingSeconds - this.smoothRemaining > 1.05) {
                this.smoothRemaining = this.remainingSeconds - 0.95;
            }
        } else {
            this.smoothRemaining = this.remainingSeconds;
        }

        const isFinDeZone = this.isRunning && this.remainingSeconds > 0 && this.remainingSeconds <= 5;
        // Blend d'état fin de zone (évite tout saut brusque de géométrie 3D)
        this.finDeZoneBlend += ((isFinDeZone ? 1.0 : 0.0) - this.finDeZoneBlend) * Math.min(dt * 2.5, 1);

        // Progression du fondu vers le palier suivant (de 0.0 à 5s jusqu'à 1.0 à 0s)
        const nextStepFade = isFinDeZone
            ? Math.max(0, Math.min(1, (5.0 - this.smoothRemaining) / 5.0))
            : 0;

        // Horizon cible combiné (fondu progressif vers le relief du prochain palier)
        const effectiveTargetHorizon = this.targetHorizonYRatio * (1 - nextStepFade * 0.85) + this.nextHorizonYRatio * (nextStepFade * 0.85);

        // Couleur cible combinée (fondu progressif vers la couleur du prochain palier)
        const effectiveTargetRgb = [
            this.targetRgb[0] * (1 - nextStepFade * 0.75) + this.nextRgb[0] * (nextStepFade * 0.75),
            this.targetRgb[1] * (1 - nextStepFade * 0.75) + this.nextRgb[1] * (nextStepFade * 0.75),
            this.targetRgb[2] * (1 - nextStepFade * 0.75) + this.nextRgb[2] * (nextStepFade * 0.75)
        ];

        // Lissage dynamique des variables (effet d'inertie sportive très doux)
        this.currentSpeed += (this.targetSpeed - this.currentSpeed) * Math.min(dt * 3.0, 1);
        this.currentHorizonYRatio += (effectiveTargetHorizon - this.currentHorizonYRatio) * Math.min(dt * 1.8, 1);
        for (let i = 0; i < 3; i++) {
            this.currentColor[i] += (effectiveTargetRgb[i] - this.currentColor[i]) * Math.min(dt * 2.2, 1);
        }
        const [r, g, b] = this.currentColor.map(v => Math.round(v));
        const zoneCol = `rgb(${r},${g},${b})`;
        const zoneColAlpha = (a) => `rgba(${r},${g},${b},${a})`;

        // Couleur d'horizon (qui prend d'abord la couleur du prochain palier pour annoncer ce qui arrive au loin)
        const horizonMix = Math.min(1, nextStepFade * 1.15);
        const hr = Math.round(r * (1 - horizonMix) + this.nextRgb[0] * horizonMix);
        const hg = Math.round(g * (1 - horizonMix) + this.nextRgb[1] * horizonMix);
        const hb = Math.round(b * (1 - horizonMix) + this.nextRgb[2] * horizonMix);
        const horizonCol = `rgb(${hr},${hg},${hb})`;
        const horizonColAlpha = (a) => `rgba(${hr},${hg},${hb},${a})`;

        // Avance sur la route
        this.travelZ += this.currentSpeed * 2.2 * dt;

        const hy = H * this.currentHorizonYRatio;
        const cx = W / 2;

        // 1. Fond sombre néon
        ctx.clearRect(0, 0, W, H);
        const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
        bgGrad.addColorStop(0, '#04060d');
        bgGrad.addColorStop(Math.max(0, Math.min(1, hy / H)), '#090e1f');
        bgGrad.addColorStop(1, '#05070f');
        ctx.fillStyle = bgGrad;
        ctx.fillRect(0, 0, W, H);

        // 2. Halo d'horizon (fondu avec la couleur du palier à venir)
        const sunRadius = Math.min(W * 0.16, 75);
        const sunGrad = ctx.createRadialGradient(cx, hy, 2, cx, hy, sunRadius * 1.6);
        sunGrad.addColorStop(0, horizonColAlpha(0.35));
        sunGrad.addColorStop(0.5, horizonColAlpha(0.1));
        sunGrad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = sunGrad;
        ctx.beginPath();
        ctx.arc(cx, hy, sunRadius * 1.6, 0, Math.PI * 2);
        ctx.fill();

        // Ligne d'horizon néon
        ctx.save();
        ctx.strokeStyle = horizonColAlpha(0.85);
        ctx.lineWidth = 2;
        ctx.shadowColor = horizonCol;
        ctx.shadowBlur = 10;
        ctx.beginPath();
        ctx.moveTo(0, hy);
        ctx.lineTo(W, hy);
        ctx.stroke();
        ctx.restore();

        // 3. Montagnes filaires à l'horizon (qui grandissent avec la difficulté)
        const mountainHeight = (0.7 - this.currentHorizonYRatio) * (H * 0.85);
        if (mountainHeight > 5) {
            ctx.save();
            ctx.strokeStyle = horizonColAlpha(0.32);
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(0, hy);
            ctx.lineTo(W * 0.10, hy - mountainHeight * 0.65);
            ctx.lineTo(W * 0.19, hy - mountainHeight * 1.05);
            ctx.lineTo(W * 0.28, hy - mountainHeight * 0.4);
            ctx.lineTo(W * 0.38, hy);
            ctx.moveTo(W * 0.62, hy);
            ctx.lineTo(W * 0.72, hy - mountainHeight * 0.45);
            ctx.lineTo(W * 0.81, hy - mountainHeight * 1.0);
            ctx.lineTo(W * 0.90, hy - mountainHeight * 0.6);
            ctx.lineTo(W, hy);
            ctx.stroke();
            ctx.restore();
        }

        // 4. Projection perspective 3D
        const camH = 1.0;
        const groundH = Math.max(H - hy, 20);
        const zNear = 25;
        const zFar = 500;
        const focal = (groundH * zNear) / camH;
        const roadWorldW = 1.35;

        const project = (worldX, worldZ) => {
            const zSafe = Math.max(worldZ, 1);
            const scale = focal / zSafe;
            const screenX = cx + (worldX * scale * (W / H) * 0.5);
            const screenY = hy + (camH * scale);
            return { x: screenX, y: screenY, scale: scale };
        };

        // Fonction utilitaire de couleur selon la profondeur Z (le nouveau palier arrive depuis l'horizon vers le cycliste)
        const colorAtDepth = (z, alpha) => {
            if (nextStepFade <= 0.01) return zoneColAlpha(alpha);
            const zNorm = (z - zNear) / (zFar - zNear); // 0 près de soi, 1 à l'horizon
            // Onde de transition qui avance de l'horizon (zNorm=1) vers le premier plan (zNorm=0)
            const waveFront = 1.0 - nextStepFade;
            const localNextMix = Math.max(0, Math.min(1, (zNorm - waveFront + 0.35) / 0.55));
            const cr = Math.round(r * (1 - localNextMix) + this.nextRgb[0] * localNextMix);
            const cg = Math.round(g * (1 - localNextMix) + this.nextRgb[1] * localNextMix);
            const cb = Math.round(b * (1 - localNextMix) + this.nextRgb[2] * localNextMix);
            return `rgba(${cr},${cg},${cb},${alpha})`;
        };

        // 5. Grille latérale (rayons du sol)
        ctx.save();
        ctx.strokeStyle = zoneColAlpha(0.18);
        ctx.lineWidth = 1;
        const numRays = 8;
        for (let i = 1; i <= numRays; i++) {
            const rayX = (W / numRays) * i;
            ctx.beginPath();
            ctx.moveTo(cx, hy);
            ctx.lineTo(rayX, H);
            ctx.stroke();
        }

        // 6. Ruban de la route (remplissage dégradé sombre du loin vers le près)
        const pTopLeft = project(-roadWorldW / 2, zFar);
        const pTopRight = project(roadWorldW / 2, zFar);
        const pBottomLeft = project(-roadWorldW / 2, zNear);
        const pBottomRight = project(roadWorldW / 2, zNear);

        const roadGrad = ctx.createLinearGradient(0, hy, 0, H);
        roadGrad.addColorStop(0, horizonColAlpha(0.12));
        roadGrad.addColorStop(1, zoneColAlpha(0.22));
        ctx.fillStyle = roadGrad;
        ctx.beginPath();
        ctx.moveTo(pTopLeft.x, pTopLeft.y);
        ctx.lineTo(pTopRight.x, pTopRight.y);
        ctx.lineTo(pBottomRight.x, pBottomRight.y);
        ctx.lineTo(pBottomLeft.x, pBottomLeft.y);
        ctx.closePath();
        ctx.fill();

        // 7. Barreaux horizontaux animés (rungs de la grille Tron)
        const lineSpacing = 18;
        const offset = this.travelZ % lineSpacing;

        ctx.lineWidth = 1.5;
        for (let z = zFar - offset; z >= zNear; z -= lineSpacing) {
            const pL = project(-roadWorldW / 2, z);
            const pR = project(roadWorldW / 2, z);

            if (pL.y < hy || pL.y > H) continue;

            const depthRatio = (pL.y - hy) / groundH;
            const alpha = Math.min(1, Math.max(0.1, depthRatio * depthRatio * 1.2));

            // Barreau sur la route avec fondu de profondeur
            ctx.strokeStyle = colorAtDepth(z, alpha * 0.85);
            ctx.beginPath();
            ctx.moveTo(pL.x, pL.y);
            ctx.lineTo(pR.x, pR.y);
            ctx.stroke();

            // Rallonges latérales hors de la route
            ctx.strokeStyle = colorAtDepth(z, alpha * 0.22);
            ctx.beginPath();
            ctx.moveTo(0, pL.y);
            ctx.lineTo(pL.x, pL.y);
            ctx.moveTo(pR.x, pR.y);
            ctx.lineTo(W, pR.y);
            ctx.stroke();
        }

        // 8. Rails néon extérieurs avec dégradé de transition
        const railGrad = ctx.createLinearGradient(0, hy, 0, H);
        railGrad.addColorStop(0, horizonCol);
        railGrad.addColorStop(1, zoneCol);

        ctx.shadowColor = zoneCol;
        ctx.shadowBlur = 12;
        ctx.lineWidth = 3;
        ctx.strokeStyle = railGrad;

        // Rail gauche
        ctx.beginPath();
        ctx.moveTo(pTopLeft.x, pTopLeft.y);
        ctx.lineTo(pBottomLeft.x, pBottomLeft.y);
        ctx.stroke();

        // Rail droit
        ctx.beginPath();
        ctx.moveTo(pTopRight.x, pTopRight.y);
        ctx.lineTo(pBottomRight.x, pBottomRight.y);
        ctx.stroke();

        // Micro-rails intérieurs Tron
        ctx.lineWidth = 1;
        ctx.shadowBlur = 4;
        const pInnerTopL = project(-roadWorldW * 0.44, zFar);
        const pInnerTopR = project(roadWorldW * 0.44, zFar);
        const pInnerBotL = project(-roadWorldW * 0.44, zNear);
        const pInnerBotR = project(roadWorldW * 0.44, zNear);

        ctx.beginPath();
        ctx.moveTo(pInnerTopL.x, pInnerTopL.y);
        ctx.lineTo(pInnerBotL.x, pInnerBotL.y);
        ctx.moveTo(pInnerTopR.x, pInnerTopR.y);
        ctx.lineTo(pInnerBotR.x, pInnerBotR.y);
        ctx.stroke();

        // Ligne centrale en tirets animée
        ctx.setLineDash([14, 18]);
        ctx.lineDashOffset = -this.travelZ * 1.5;
        ctx.lineWidth = 2;
        ctx.strokeStyle = zoneColAlpha(0.75);
        ctx.beginPath();
        ctx.moveTo(cx, hy);
        ctx.lineTo(cx, H);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();

        // 9. Portiques / Arches cybernétiques (Losanges Tron sans saut brutal de géométrie)
        // Espacement constant (130) pour que les arches ne se téléportent jamais au passage à 5s
        const archSpacing = 130;
        const archOffset = this.travelZ % archSpacing;
        const fz = this.finDeZoneBlend;
        const archWorldH = 0.95 + fz * 0.42; // Grandit en fondu fluide
        const archWorldW = roadWorldW * (1.15 + fz * 0.45); // S'élargit en fondu fluide
        const pulseWave = 0.5 + 0.5 * Math.sin(now * 0.012); // Pulsation sinusoïdale douce au lieu d'un clignotement brutal

        for (let z = zFar - archOffset; z >= zNear; z -= archSpacing) {
            const pBaseL = project(-archWorldW / 2, z);
            const pBaseR = project(archWorldW / 2, z);

            const scale = focal / Math.max(z, 1);
            const archTopY = hy - (archWorldH * scale);

            if (pBaseL.y < hy || pBaseL.y > H + 50) continue;

            const depthRatio = Math.min(1, Math.max(0.1, (pBaseL.y - hy) / groundH));
            const chamfer = (pBaseR.x - pBaseL.x) * (0.18 + fz * 0.08);
            const archColor = colorAtDepth(z, depthRatio * 0.9);

            ctx.save();
            if (fz > 0.05) {
                const whiteMix = fz * pulseWave * 0.75;
                ctx.strokeStyle = whiteMix > 0.45 ? `rgba(255,255,255,${0.65 + whiteMix * 0.35})` : archColor;
                ctx.shadowColor = horizonCol;
                ctx.shadowBlur = Math.min(22, 6 + depthRatio * (10 + fz * 10));
                ctx.lineWidth = Math.max(1.5, depthRatio * (3.5 + fz * 2.2 * pulseWave));
            } else {
                ctx.strokeStyle = archColor;
                ctx.shadowColor = zoneCol;
                ctx.shadowBlur = Math.min(14, 4 + depthRatio * 10);
                ctx.lineWidth = Math.max(1.5, depthRatio * 3.5);
            }

            // Losange / Arche filaire hexagonale
            ctx.beginPath();
            ctx.moveTo(pBaseL.x, pBaseL.y);
            ctx.lineTo(pBaseL.x, archTopY + chamfer);
            ctx.lineTo(pBaseL.x + chamfer, archTopY);
            ctx.lineTo(pBaseR.x - chamfer, archTopY);
            ctx.lineTo(pBaseR.x, archTopY + chamfer);
            ctx.lineTo(pBaseR.x, pBaseR.y);
            ctx.stroke();

            // Double contour intérieur en fondu progressif pendant les 5 dernières secondes
            if (fz > 0.05) {
                const innerGap = (pBaseR.x - pBaseL.x) * 0.08;
                ctx.strokeStyle = colorAtDepth(z, depthRatio * fz * 0.85);
                ctx.lineWidth = Math.max(1.0, depthRatio * 2.2 * fz);
                ctx.beginPath();
                ctx.moveTo(pBaseL.x + innerGap, pBaseL.y);
                ctx.lineTo(pBaseL.x + innerGap, archTopY + chamfer + innerGap * 0.5);
                ctx.lineTo(pBaseL.x + chamfer, archTopY + innerGap * 0.8);
                ctx.lineTo(pBaseR.x - chamfer, archTopY + innerGap * 0.8);
                ctx.lineTo(pBaseR.x - innerGap, archTopY + chamfer + innerGap * 0.5);
                ctx.lineTo(pBaseR.x - innerGap, pBaseR.y);
                ctx.stroke();
            }

            ctx.restore();
        }

        // 10. Indicateurs HUD sur la ligne d'horizon (Pente au milieu gauche, Puissance cible au milieu droit)
        ctx.save();
        const hudFontSize = Math.max(18, Math.min(26, Math.round(W * 0.038)));
        ctx.font = `bold ${hudFontSize}px monospace`;
        ctx.shadowColor = zoneCol;
        ctx.shadowBlur = 10;
        ctx.fillStyle = zoneColAlpha(0.95);
        ctx.textAlign = 'center';

        // Au milieu gauche : Pente (ex: ▲ +5.5%)
        const slopeTxt = (this.slopePercent >= 0 ? `▲ +${this.slopePercent}%` : `▼ ${this.slopePercent}%`);
        ctx.fillText(slopeTxt, W * 0.22, Math.max(28, hy - 12));

        // Au milieu droit : Puissance demandée (ex: 210 W)
        if (this.targetWatts > 0) {
            ctx.fillText(`${this.targetWatts} W`, W * 0.78, Math.max(28, hy - 12));
        }

        // Compte à rebours fin de palier EN HAUT DU GRAPHISME (au-dessus de la 3D, sans sablier et plus gros)
        if (isFinDeZone) {
            const countFontSize = Math.max(40, Math.min(68, Math.round(W * 0.075)));
            ctx.font = `900 ${countFontSize}px monospace`;
            ctx.textBaseline = 'top';
            ctx.fillStyle = '#ffffff';
            ctx.shadowColor = horizonCol;
            ctx.shadowBlur = 20;
            const topY = Math.max(44, Math.round(H * 0.10));
            ctx.fillText(`${Math.ceil(this.remainingSeconds)}s`, cx, topY);
        }
        ctx.restore();
    },

    dispose: function () {
        if (this.animId) {
            cancelAnimationFrame(this.animId);
            this.animId = null;
        }
        if (this._resizeHandler) {
            window.removeEventListener('resize', this._resizeHandler);
            this._resizeHandler = null;
        }
        this.canvas = null;
        this.ctx = null;
    }
};

window.workoutHost = {
    peer: null,
    conn: null,
    peerId: null,
    remoteUrl: null,
    dotNetHelper: null,
    qrInstance: null,

    init: function (dotNetHelper) {
        this.dotNetHelper = dotNetHelper;
        if (this.peer && !this.peer.destroyed) {
            if (this.peer.disconnected) {
                this.peer.reconnect();
            }
            if (this.peerId && this.remoteUrl && this.dotNetHelper) {
                this.dotNetHelper.invokeMethodAsync('OnHostPeerReady', this.peerId, this.remoteUrl);
            }
            return;
        }

        // PIN persistant : le même code est réutilisé d'une séance à l'autre,
        // ce qui permet au smartphone de se reconnecter sans rescanner le QR Code.
        let sessionPin = null;
        try { sessionPin = localStorage.getItem('nkmrHostPin'); } catch (e) {}
        if (!sessionPin || !/^\d{6}$/.test(sessionPin)) {
            sessionPin = Math.floor(100000 + Math.random() * 900000).toString();
            try { localStorage.setItem('nkmrHostPin', sessionPin); } catch (e) {}
        }
        const hostId = "nkmr-" + sessionPin;

        try {
            this.peer = new Peer(hostId, {
                debug: 1,
                pingInterval: 5000,
                config: {
                    iceServers: [
                        { urls: 'stun:stun.l.google.com:19302' },
                        { urls: 'stun:stun1.l.google.com:19302' },
                        { urls: 'stun:stun2.l.google.com:19302' },
                        { urls: 'stun:stun.cloudflare.com:3478' }
                    ]
                }
            });

            this.peer.on('open', (id) => {
                this._idRetries = 0;
                this.peerId = id;
                const pin = id.replace('nkmr-', '');
                const base = window.location.origin + window.location.pathname.replace(/\/workout-player.*/, '');
                this.remoteUrl = base + (base.endsWith('/') ? '' : '/') + "remote?session=" + pin + "#" + id;
                console.log("WorkoutHost PeerJS ouvert :", id, "PIN :", pin, "URL télécommande :", this.remoteUrl);
                if (this.dotNetHelper) {
                    this.dotNetHelper.invokeMethodAsync('OnHostPeerReady', id, this.remoteUrl);
                }
            });

            this.peer.on('disconnected', () => {
                console.log("Host PeerJS déconnecté, reconnexion...");
                if (this.peer && !this.peer.destroyed) {
                    this.peer.reconnect();
                }
            });

            this.peer.on('connection', (connection) => {
                console.log("Connexion reçue d'un smartphone compagnon !");
                this.conn = connection;

                const setupConn = () => {
                    console.log("Canal de données compagnon ouvert !");
                    if (this.dotNetHelper) {
                        this.dotNetHelper.invokeMethodAsync('OnCompanionConnected');
                    }
                };

                if (connection.open) {
                    setupConn();
                } else {
                    connection.on('open', setupConn);
                }

                connection.on('data', (data) => {
                    console.log("Commande reçue du smartphone :", data);
                    if (data && data.action === 'getState') {
                        if (this.dotNetHelper) {
                            this.dotNetHelper.invokeMethodAsync('OnRequestState');
                        }
                    } else if (this.dotNetHelper && data) {
                        this.dotNetHelper.invokeMethodAsync('OnRemoteCommand', JSON.stringify(data));
                    }
                });

                connection.on('close', () => {
                    console.log("Smartphone compagnon déconnecté.");
                    if (this.conn === connection) {
                        this.conn = null;
                        if (this.dotNetHelper) {
                            this.dotNetHelper.invokeMethodAsync('OnCompanionDisconnected');
                        }
                    }
                });

                connection.on('error', (err) => {
                    console.warn("Erreur connexion compagnon :", err);
                });
            });

            this.peer.on('error', (err) => {
                console.warn("Erreur PeerJS Host :", err);
                if (err && err.type === 'unavailable-id') {
                    // L'ID peut encore être réservé quelques secondes sur le serveur (rechargement de page).
                    // On réessaie le même PIN, puis on en génère un nouveau si ça persiste.
                    const host = window.workoutHost;
                    host._idRetries = (host._idRetries || 0) + 1;
                    if (host._idRetries > 5) {
                        try { localStorage.removeItem('nkmrHostPin'); } catch (e) {}
                        host._idRetries = 0;
                    }
                    setTimeout(() => {
                        try { if (host.peer) host.peer.destroy(); } catch (e) {}
                        host.peer = null;
                        if (host.dotNetHelper) {
                            host.init(host.dotNetHelper);
                        }
                    }, 2000);
                }
            });
        } catch (e) {
            console.error("Impossible d'initialiser PeerJS Host :", e);
        }
    },

    generateQrCode: function (containerId, text) {
        const tryRender = (attempts) => {
            const el = document.getElementById(containerId);
            if (!el) {
                if (attempts > 0) setTimeout(() => tryRender(attempts - 1), 80);
                return;
            }
            if (typeof QRCode === 'undefined') return;
            el.innerHTML = "";
            this.qrInstance = new QRCode(el, {
                text: text,
                width: 190,
                height: 190,
                colorDark: "#000000",
                colorLight: "#ffffff",
                correctLevel: QRCode.CorrectLevel.M
            });
        };
        tryRender(5);
    },

    sendState: function (stateJson) {
        if (this.conn && this.conn.open) {
            try {
                this.conn.send(JSON.parse(stateJson));
            } catch (e) {
                console.warn("Erreur envoi état au smartphone :", e);
            }
        }
    },

    dispose: function () {
        if (this.conn) {
            try { this.conn.close(); } catch (e) {}
            this.conn = null;
        }
        if (this.peer) {
            try { this.peer.destroy(); } catch (e) {}
            this.peer = null;
        }
        this.qrInstance = null;
        this.dotNetHelper = null;
    }
};

window.workoutRemote = {
    peer: null,
    conn: null,
    dotNetHelper: null,
    targetHostId: null,

    connect: function (dotNetHelper, hostId) {
        this.dispose();
        this.dotNetHelper = dotNetHelper;
        this.targetHostId = hostId;

        try {
            this.peer = new Peer({
                debug: 1,
                pingInterval: 5000,
                config: {
                    iceServers: [
                        { urls: 'stun:stun.l.google.com:19302' },
                        { urls: 'stun:stun1.l.google.com:19302' },
                        { urls: 'stun:stun2.l.google.com:19302' },
                        { urls: 'stun:stun.cloudflare.com:3478' }
                    ]
                }
            });

            this.peer.on('open', (id) => {
                console.log("Remote PeerJS ouvert avec id :", id);
                this.setupConnection(hostId);
            });

            this.peer.on('disconnected', () => {
                console.log("Remote PeerJS déconnecté, reconnexion...");
                if (this.peer && !this.peer.destroyed) {
                    this.peer.reconnect();
                }
            });

            this.peer.on('error', (err) => {
                console.warn("Erreur PeerJS Télécommande :", err);
                if (this.dotNetHelper) {
                    let msg = "Erreur de connexion";
                    if (err.type === 'peer-unavailable') {
                        msg = "Séance introuvable (" + hostId + "). Vérifiez que la séance est active sur le PC.";
                    } else if (err.type === 'network') {
                        msg = "Problème réseau. Vérifiez votre connexion internet.";
                    }
                    this.dotNetHelper.invokeMethodAsync('OnRemoteError', msg);
                }
            });
        } catch (e) {
            console.error("Erreur lancement télécommande :", e);
        }
    },

    setupConnection: function (hostId) {
        if (!this.peer || this.peer.destroyed) return;
        console.log("Tentative de connexion à l'hôte :", hostId);

        const conn = this.peer.connect(hostId);
        this.conn = conn;

        const onOpen = () => {
            console.log("Connecté avec succès à l'hôte PC !");
            if (this.dotNetHelper) {
                this.dotNetHelper.invokeMethodAsync('OnConnectedToHost');
            }
            conn.send({ action: "getState" });
        };

        if (conn.open) {
            onOpen();
        } else {
            conn.on('open', onOpen);
        }

        conn.on('data', (data) => {
            if (this.dotNetHelper && data) {
                this.dotNetHelper.invokeMethodAsync('OnStateReceived', JSON.stringify(data));
            }
        });

        conn.on('close', () => {
            console.log("Connexion avec l'hôte PC fermée.");
            if (this.conn === conn && this.dotNetHelper) {
                this.dotNetHelper.invokeMethodAsync('OnDisconnectedFromHost');
            }
        });

        conn.on('error', (err) => {
            console.warn("Erreur de connexion télécommande :", err);
        });
    },

    sendCommand: function (cmdJson) {
        if (this.conn && this.conn.open) {
            try {
                this.conn.send(JSON.parse(cmdJson));
                if ('vibrate' in navigator) {
                    navigator.vibrate(35);
                }
            } catch (e) {
                console.warn("Erreur envoi commande au PC :", e);
            }
        }
    },

    dispose: function () {
        if (this.conn) {
            try { this.conn.close(); } catch (e) {}
            this.conn = null;
        }
        if (this.peer) {
            try { this.peer.destroy(); } catch (e) {}
            this.peer = null;
        }
        this.dotNetHelper = null;
    }
};
