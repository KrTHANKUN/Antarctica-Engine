const {
    app,
    BrowserWindow,
    ipcMain,
    powerSaveBlocker,
    globalShortcut,
    dialog
} = require('electron');
const koffi = require('koffi');
const fs = require('fs');
const path = require('path');
const os = require('os');
const dgram = require('dgram');

// ==========================================
// 🟢 [AE Native] Cemuhook DSU UDP 서버 (127.0.0.1:26760, Zero-GC)
// ==========================================
const DSU_PORT = 26760;
const DSU_SERVER_ID = 0xAE202601;
const DSU_MAC = [0xAE, 0x00, 0x00, 0x00, 0x00, 0x01];
const DSU_CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    DSU_CRC_TABLE[i] = c >>> 0;
}
function dsuCrc32(buf) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) {
        crc = DSU_CRC_TABLE[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
    }
    return (~crc) >>> 0;
}
function finalizeDsuPacket(buf) {
    buf.writeUInt32LE(0, 8);
    buf.writeUInt32LE(dsuCrc32(buf), 8);
}

let dsuServer = null;
let dsuState = 'OFF'; // 'OFF' | 'READY' | 'STREAMING' | 'PORT_BUSY'
const dsuClients = new Map();
const dsuBufRing = Array.from({ length: 4 }, () => Buffer.alloc(100));
let dsuBufRingIdx = 0;

function broadcastDsuStatus() {
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('dsu-udp-status', {
            state: dsuState,
            clients: dsuClients.size,
            port: DSU_PORT
        });
    }
}

function writeDsuSharedInfo(buf, slot, connected) {
    buf.writeUInt8(slot, 20);
    buf.writeUInt8(connected ? 2 : 0, 21); // 2=Connected
    buf.writeUInt8(connected ? 2 : 0, 22); // 2=Full Gyro
    buf.writeUInt8(connected ? 1 : 0, 23); // 1=USB
    for (let i = 0; i < 6; i++) buf.writeUInt8(connected ? DSU_MAC[i] : 0, 24 + i);
    buf.writeUInt8(connected ? 0x05 : 0x00, 30); // 0x05=Full
}

function startDsuServer() {
    if (dsuServer) return;
    try {
        const sock = dgram.createSocket('udp4');
        sock.on('error', (err) => {
            console.warn(`⚠️ [DSU UDP] 소켓 오류 (${err.code || err.message})`);
            dsuState = (err.code === 'EADDRINUSE') ? 'PORT_BUSY' : 'OFF';
            try { sock.close(); } catch (e) {}
            if (dsuServer === sock) dsuServer = null;
            dsuClients.clear();
            broadcastDsuStatus();
        });
        sock.on('listening', () => {
            dsuState = 'READY';
            console.log(`📡 [DSU UDP] Cemuhook 서버 가동 (127.0.0.1:${DSU_PORT})`);
            broadcastDsuStatus();
        });
        sock.on('message', (msg, rinfo) => {
            if (msg.length < 20 || msg.toString('ascii', 0, 4) !== 'DSUC') return;
            const msgType = msg.readUInt32LE(16);
            const padAttached = !!(controller && SDL_GameControllerGetAttached(controller) === 1);

            if (msgType === 0x100000) {
                const resp = Buffer.alloc(22);
                resp.write('DSUS', 0, 4, 'ascii');
                resp.writeUInt16LE(1001, 4);
                resp.writeUInt16LE(6, 6);
                resp.writeUInt32LE(DSU_SERVER_ID, 12);
                resp.writeUInt32LE(0x100000, 16);
                resp.writeUInt16LE(1001, 20);
                finalizeDsuPacket(resp);
                sock.send(resp, rinfo.port, rinfo.address);
            } else if (msgType === 0x100001 && msg.length >= 24) {
                const cnt = Math.min(4, Math.max(0, msg.readInt32LE(20)));
                for (let i = 0; i < cnt && (24 + i) < msg.length; i++) {
                    const slot = msg.readUInt8(24 + i);
                    const resp = Buffer.alloc(32);
                    resp.write('DSUS', 0, 4, 'ascii');
                    resp.writeUInt16LE(1001, 4);
                    resp.writeUInt16LE(16, 6);
                    resp.writeUInt32LE(DSU_SERVER_ID, 12);
                    resp.writeUInt32LE(0x100001, 16);
                    writeDsuSharedInfo(resp, slot, slot === 0 && padAttached);
                    resp.writeUInt8(0, 31);
                    finalizeDsuPacket(resp);
                    sock.send(resp, rinfo.port, rinfo.address);
                }
            } else if (msgType === 0x100002 && msg.length >= 28) {
                const key = `${rinfo.address}:${rinfo.port}`;
                const existing = dsuClients.get(key);
                if (existing) {
                    existing.lastSeen = Date.now();
                } else {
                    dsuClients.set(key, { address: rinfo.address, port: rinfo.port, lastSeen: Date.now(), pktNum: 0 });
                    if (dsuState !== 'STREAMING') {
                        dsuState = 'STREAMING';
                        broadcastDsuStatus();
                    }
                }
            }
        });
        sock.bind(DSU_PORT, '127.0.0.1');
        dsuServer = sock;
    } catch (e) {
        dsuState = 'OFF';
        broadcastDsuStatus();
    }
}

function stopDsuServer() {
    dsuClients.clear();
    if (dsuServer) {
        try { dsuServer.close(); } catch (e) {}
        dsuServer = null;
    }
    if (dsuState !== 'OFF') {
        dsuState = 'OFF';
        broadcastDsuStatus();
    }
}

function syncDsuServerState() {
    const inPad = (currentAppMode === 'PAD' || currentAppMode === 'VIRTUAL');
    const outM = CONFIG.OUTPUT_MODE || 'KEYMOUSE';
    const dseM = CONFIG.DSE_GYRO_MODE || (CONFIG.NATIVE_GYRO_PASSTHROUGH ? 'NATIVE' : 'STICK');
    const needDsu = inPad && (outM === 'DSU_UDP' || (outM === 'DSE_VIRTUAL' && dseM === 'NATIVE' && CONFIG.DSU_UDP_ENABLE === true));
    if (needDsu) startDsuServer();
    else stopDsuServer();
}

function sendDsuMotionFrame(tickNow, filtX, filtY, filtZ, lsX, lsY, rsX, rsY, l2Axis, r2Axis, f0Touch, f0X, f0Y, f1Touch, f1X, f1Y) {
    if (!dsuServer || dsuClients.size === 0 || !controller) return;
    const now = Date.now();
    let pruned = false;
    for (const [k, c] of dsuClients.entries()) {
        if (now - c.lastSeen > 5000) { dsuClients.delete(k); pruned = true; }
    }
    if (dsuClients.size === 0) {
        if (pruned && dsuState === 'STREAMING') { dsuState = 'READY'; broadcastDsuStatus(); }
        return;
    }

    const buf = dsuBufRing[dsuBufRingIdx++ & 3];
    buf.fill(0);
    buf.write('DSUS', 0, 4, 'ascii');
    buf.writeUInt16LE(1001, 4);
    buf.writeUInt16LE(84, 6);
    buf.writeUInt32LE(DSU_SERVER_ID, 12);
    buf.writeUInt32LE(0x100002, 16);
    writeDsuSharedInfo(buf, 0, true);
    buf.writeUInt8(1, 31);

    const bShare = SDL_GameControllerGetButton(controller, 4) === 1;
    const bOpt   = SDL_GameControllerGetButton(controller, 6) === 1;
    const bL3    = SDL_GameControllerGetButton(controller, 7) === 1;
    const bR3    = SDL_GameControllerGetButton(controller, 8) === 1;
    const bL1    = SDL_GameControllerGetButton(controller, 9) === 1;
    const bR1    = SDL_GameControllerGetButton(controller, 10) === 1;
    const bUp    = SDL_GameControllerGetButton(controller, 11) === 1;
    const bDown  = SDL_GameControllerGetButton(controller, 12) === 1;
    const bLeft  = SDL_GameControllerGetButton(controller, 13) === 1;
    const bRight = SDL_GameControllerGetButton(controller, 14) === 1;
    const bCross = getPadButton(0) === 1;
    const bCirc  = getPadButton(1) === 1;
    const bSq    = getPadButton(2) === 1;
    const bTri   = getPadButton(3) === 1;
    const bPS    = SDL_GameControllerGetButton(controller, 5) === 1;
    const bTouch = SDL_GameControllerGetButton(controller, 20) === 1;
    const l2u8   = clamp8Bit((l2Axis / 32767.0) * 255.0);
    const r2u8   = clamp8Bit((r2Axis / 32767.0) * 255.0);

    let btn1 = 0;
    if (bShare) btn1 |= 0x01; if (bL3) btn1 |= 0x02; if (bR3) btn1 |= 0x04; if (bOpt) btn1 |= 0x08;
    if (bUp) btn1 |= 0x10; if (bRight) btn1 |= 0x20; if (bDown) btn1 |= 0x40; if (bLeft) btn1 |= 0x80;
    let btn2 = 0;
    if (l2u8 > 10) btn2 |= 0x01; if (r2u8 > 10) btn2 |= 0x02; if (bL1) btn2 |= 0x04; if (bR1) btn2 |= 0x08;
    if (bTri) btn2 |= 0x10; if (bCirc) btn2 |= 0x20; if (bCross) btn2 |= 0x40; if (bSq) btn2 |= 0x80;

    buf.writeUInt8(btn1, 36);
    buf.writeUInt8(btn2, 37);
    buf.writeUInt8(bPS ? 1 : 0, 38);
    buf.writeUInt8(bTouch ? 1 : 0, 39);
    buf.writeUInt8(clamp8Bit(128.0 + (lsX / 32767.0) * 127.0), 40);
    buf.writeUInt8(clamp8Bit(128.0 - (lsY / 32767.0) * 127.0), 41);
    buf.writeUInt8(clamp8Bit(128.0 + (rsX / 32767.0) * 127.0), 42);
    buf.writeUInt8(clamp8Bit(128.0 - (rsY / 32767.0) * 127.0), 43);

    buf.writeUInt8(bLeft ? 255 : 0, 44);  buf.writeUInt8(bDown ? 255 : 0, 45);
    buf.writeUInt8(bRight ? 255 : 0, 46); buf.writeUInt8(bUp ? 255 : 0, 47);
    buf.writeUInt8(bSq ? 255 : 0, 48);    buf.writeUInt8(bCross ? 255 : 0, 49);
    buf.writeUInt8(bCirc ? 255 : 0, 50);  buf.writeUInt8(bTri ? 255 : 0, 51);
    buf.writeUInt8(bR1 ? 255 : 0, 52);    buf.writeUInt8(bL1 ? 255 : 0, 53);
    buf.writeUInt8(r2u8, 54);             buf.writeUInt8(l2u8, 55);

    if (f0Touch) {
        buf.writeUInt8(1, 56); buf.writeUInt8(0, 57);
        buf.writeUInt16LE(Math.round(f0X * 1919), 58); buf.writeUInt16LE(Math.round(f0Y * 1079), 60);
    }
    if (f1Touch) {
        buf.writeUInt8(1, 62); buf.writeUInt8(1, 63);
        buf.writeUInt16LE(Math.round(f1X * 1919), 64); buf.writeUInt16LE(Math.round(f1Y * 1079), 66);
    }

    buf.writeBigUInt64LE(BigInt(Math.round(tickNow * 1000)), 68);
    // 🟢 Cemuhook 표준 좌표계 (Accel: G, Gyro: deg/s)
    const invG = 1.0 / 9.80665;
    buf.writeFloatLE(hasAccelSensor ? (-accelValues[0] * invG) : 0.0, 76);
    buf.writeFloatLE(hasAccelSensor ? (-accelValues[1] * invG) : -1.0, 80);
    buf.writeFloatLE(hasAccelSensor ? (-accelValues[2] * invG) : 0.0, 84);
    buf.writeFloatLE(filtX, 88);   // Pitch (+Up)
    buf.writeFloatLE(-filtY, 92);  // Yaw (+CW/Right)
    buf.writeFloatLE(-filtZ, 96);  // Roll (+CW/Right)

    for (const c of dsuClients.values()) {
        buf.writeUInt32LE((c.pktNum++) >>> 0, 32);
        finalizeDsuPacket(buf);
        dsuServer.send(buf, c.port, c.address);
    }
}

ipcMain.handle('get-dsu-status', () => ({ state: dsuState, clients: dsuClients.size, port: DSU_PORT }));

const {
    SerialPort
} = require('serialport');
const { exec, execSync, execFile, execFileSync } = require('child_process');

// 🟢 [Fair-Play Guard] 경쟁 FPS 감지 시 스틱 자이로 자동 차단
const STICK_GYRO_BLOCKLIST = [
    { exe: 'discovery.exe', name: 'The Finals' },
    { exe: 'discovery-win64-shipping.exe', name: 'The Finals' },
    { exe: 'cod.exe', name: 'Call of Duty' },
    { exe: 'cod22-cod.exe', name: 'Call of Duty' },
    { exe: 'modernwarfare.exe', name: 'Call of Duty' },
    { exe: 'r5apex.exe', name: 'Apex Legends' },
    { exe: 'r5apex_dx12.exe', name: 'Apex Legends' }
];

let blockedStickGyroGame = null;
let stickGuardTimer = null;
let isScanningGuard = false;

function broadcastStickGuardStatus() {
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('stick-gyro-guard', { blockedGame: blockedStickGyroGame });
    }
}

function pollStickGyroGuard() {
    if (isScanningGuard) return;
    if (currentAppMode !== 'PAD' && currentAppMode !== 'VIRTUAL') {
        if (blockedStickGyroGame !== null) {
            blockedStickGyroGame = null;
            broadcastStickGuardStatus();
        }
        return;
    }

    isScanningGuard = true;
    execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 2000 }, (err, stdout) => {
        isScanningGuard = false;
        if (err || !stdout) return;

        const lower = stdout.toLowerCase();
        let found = null;
        for (let i = 0; i < STICK_GYRO_BLOCKLIST.length; i++) {
            if (lower.includes(`"${STICK_GYRO_BLOCKLIST[i].exe}"`)) {
                found = STICK_GYRO_BLOCKLIST[i].name;
                break;
            }
        }

        if (found !== blockedStickGyroGame) {
            blockedStickGyroGame = found;
            if (found) {
                global.gyroOverflowX = 0;
                global.gyroOverflowY = 0;
                console.log(`🛡️ [Fair-Play Guard] ${found} 감지 -> 스틱 자이로 자동 차단`);
            } else {
                console.log(`🛡️ [Fair-Play Guard] 차단 해제`);
            }
            broadcastStickGuardStatus();
        }
    });
}

// 💥 [핵심 픽스 1] 앱이 켜지자마자 무조건 가상 패드부터 다 죽여서 SDL 엔진의 오작동(가로채기)을 완벽 차단!
try { execSync('taskkill /F /IM usbip.exe'); } catch (e) {}

// 🟢 [1단계: OS 스케줄링 & 1ms 타이머 고정] 게임 포커스 시 백그라운드 타이머 늘어짐 원천 차단
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
try { os.setPriority(0, os.constants.priority.PRIORITY_HIGH); } catch (e) {}

let timeEndPeriod = null;
let powerBlockerId = null;
try {
    const winmm = koffi.load('winmm.dll');
    const timeBeginPeriod = winmm.func('uint32 __stdcall timeBeginPeriod(uint32 uPeriod)');
    timeEndPeriod = winmm.func('uint32 __stdcall timeEndPeriod(uint32 uPeriod)');
    timeBeginPeriod(1);
} catch (e) {}

process.on('uncaughtException', (err) => {
    console.error("🔥 [방어됨] 윈도우 USB 강제 끊김 에러 무시:", err.message);
});
let gyroPort = null;
let mousePort = null;

function getActiveKbmDonglePort() {
    if (gyroPort && gyroPort.isOpen) return gyroPort;
    if (mousePort && mousePort.isOpen) return mousePort;
    return null;
}

// COM_PORT 지우고 아래 이름표로 대체합니다.
const TARGET_PRODUCT = "ANTARCTICA_ENGINE";
let mouseFwInfo = { verified: false, legacy: false, major: 0, minor: 0, versionStr: null };
let mouseAuthChallenge = 0;
let mouseConnGen = 0;

function supportsExtendedTuningPacket() {
    if (!mouseFwInfo.verified) return false;
    return (mouseFwInfo.major * 100 + mouseFwInfo.minor) >= 107;
}

function supportsMouseSpacePacket() {
    if (!mouseFwInfo.verified) return false;
    return (mouseFwInfo.major * 100 + mouseFwInfo.minor) >= 110;
}

function supportsMouseClickDampPacket() {
    if (!mouseFwInfo.verified) return false;
    return (mouseFwInfo.major > 1) || (mouseFwInfo.major === 1 && mouseFwInfo.minor >= 166);
}

function getBundledMouseFirmware() {
    const candidates = app.isPackaged
        ? [path.join(process.resourcesPath, 'AEmouse.ino.uf2')]
        : [path.join(__dirname, 'AEmouse.ino.uf2'), path.join(__dirname, 'resources', 'AEmouse.ino.uf2')];

    for (const filePath of candidates) {
        if (!fs.existsSync(filePath)) continue;
        try {
            const raw = fs.readFileSync(filePath);
            const blockCount = Math.floor(raw.length / 512);
            const chunks = [];
            for (let i = 0; i < blockCount; i++) {
                const off = i * 512;
                if (raw.readUInt32LE(off) === 0x0A324655) {
                    const payloadSize = Math.min(256, raw.readUInt32LE(off + 16) || 256);
                    chunks.push(raw.subarray(off + 32, off + 32 + payloadSize));
                }
            }
            const flatText = Buffer.concat(chunks).toString('latin1');
            const m = flatText.match(/AE_MOUSE_FW_VER:(\d+)\.(\d+)/);
            if (!m) {
                console.warn(`⚠️ [FW] ${filePath} 내부에서 AE_MOUSE_FW_VER 태그를 찾지 못했습니다.`);
            }
            const major = m ? parseInt(m[1], 10) : 1;
            const minor = m ? parseInt(m[2], 10) : 1;
            const verStr = `${major}.${String(minor).padStart(2, '0')}`;
            console.log(`📦 [FW] 내장 UF2 감지: ${filePath} (v${verStr}) | 동글 현재: ${mouseFwInfo.versionStr || (mouseFwInfo.legacy ? 'LEGACY' : '미응답')}`);
            return {
                path: filePath,
                major,
                minor,
                versionStr: verStr
            };
        } catch (e) {
            console.warn("⚠️ 내장 UF2 파싱 실패:", e.message);
        }
    }
    return null;
}

let eepromSaveTimer = null;
let lastIpcSendTime = 0;
const IPC_INTERVAL = 16;
let lastStickSend = 0;
let lastHapticIpcSend = 0; // 🟢 [신규] 햅틱 오실로스코프 IPC 타이머
let isAntarcticaDongleActive = false;
let mainWindow;
let engineInterval;
let wasConnected = true;
global.kbQueue = [];
let lastX = 0,
    lastY = 0;
let isTouchLeft = false;
let isTouchRight = false;
let isTouchAny = false;
let isTouchLowerLeft = false;
let isTouchLowerRight = false;
let lastTouchSide = 'left';
let currentMouseButtons = 0;
let currentMouseWheel = 0; // 🟢 신규: 휠 스크롤 누적 변수
let isWriting = false; // 시리얼 포트 중복 전송 방지용 플래그
let physMousePauseUntil = 0; // 🟢 동글 물리 마우스 활성 시 자이로 시리얼 송신 차단 타이머
let lastDongleGyroSend = 0;  // 🟢 500Hz(2ms) 시리얼 송신 제한 타이머
let lastSentMouseButtons = -1;
let currentAppMode = 'HOME';
const tState = Buffer.alloc(1);
const tX = Buffer.alloc(4);
const tY = Buffer.alloc(4);
const tP = Buffer.alloc(4);
const tState2 = Buffer.alloc(1);
const tX2 = Buffer.alloc(4);
const tY2 = Buffer.alloc(4);
const tP2 = Buffer.alloc(4);

// 🟢 [신규] 절대 뚫리지 않는 8비트/16비트 강제 변환 엔진 (루프 밖으로 분리)
function clamp8Bit(val) {
    if (isNaN(val)) return 128;
    let v = Math.round(val);
    if (v < 0) return 0;
    if (v > 255) return 255;
    return v;
}

function clamp16Bit(val) {
    if (isNaN(val)) return 0;
    let v = Math.round(val);
    if (v < -32768) return -32768;
    if (v > 32767) return 32767;
    return v;
}

// 🟢 [루프 외부 격리] 1000Hz 메모리 릭(GC 스터터링)을 막기 위해 밖으로 꺼낸 데드존 연산기
// 🟢 [2단계: Zero-GC 풀] 1000Hz 루프 힙 할당 제거용 재사용 객체 & 8슬롯 시리얼 링버퍼
const cleanLBuf = { x: 0, y: 0 };
const cleanRBuf = { x: 0, y: 0 };
const viiDsState = {
    LX: 0, LY: 0, RX: 0, RY: 0,
    Buttons: 0, DPad: 0, L2: 0, R2: 0,
    Touch1X: 0, Touch1Y: 0, Touch1Active: 0,
    Touch2X: 0, Touch2Y: 0, Touch2Active: 0,
    GyroX: 0, GyroY: 0, GyroZ: 0,
    AccelX: 0, AccelY: 8192, AccelZ: 0
};
const viiX360State = {
    Buttons: 0, LT: 0, RT: 0,
    LX: 0, LY: 0, RX: 0, RY: 0,
    Reserved: [0, 0, 0, 0, 0, 0]
};
const mousePktRing = Array.from({ length: 8 }, () => {
    const b = Buffer.alloc(9);
    b[0] = 0xFE; b[1] = 0xEF; b[2] = 0x4D;
    return b;
});
let mousePktRingIdx = 0;
let lastHapticTick = 0;

// 🟢 최소화/숨김 시 시각화 IPC 완전 중단, 백그라운드(듀얼모니터 등) 시 10Hz로 절감
function getUiIpcInterval() {
    if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible() || mainWindow.isMinimized()) return Infinity;
    return mainWindow.isFocused() ? 16 : 100;
}

// 🟢 [신규] Zero-GC 독립 아날로그 스틱 파이프라인 (스냅백 → 내부/외부 DZ → 파인튜닝 + 중앙복귀 래칭 바이패스)
function createStickPipeState() {
    return {
        prevMag: 0.0,
        peakMag: 0.0,
        peakX: 0.0,
        peakY: 0.0,
        releaseMs: 0.0,
        suppressMs: 0.0,
        suppressPeakX: 0.0,
        suppressPeakY: 0.0,
        bypassLatched: false,
        peakSpeedPctMs: 0.0,
        peakHoldMs: 0.0,
        rcLpfX: 0.0,
        rcLpfY: 0.0,
        outX: 0.0,
        outY: 0.0,
        prevOutX: 0.0,
        prevOutY: 0.0,
        rawPct: 0.0,
        outPct: 0.0
    };
}
const lsPipeState = createStickPipeState();
const rsPipeState = createStickPipeState();

// 🟢 [ARCADE FIGHT] Zero-GC 버튼 발동 시간(0~6ms 디바운스) 상태 배열
const arcBtnPressStart = new Float64Array(24);
const arcBtnPrevRaw = new Uint8Array(24);

function evalArcadeButton(slot, rawPressed, tickNow) {
    const debMs = Math.max(0, Math.min(6, Number(CONFIG.ARCADE_BTN_DEBOUNCE_MS) || 0));
    if (debMs <= 0) return rawPressed ? 1 : 0;
    if (rawPressed) {
        if (!arcBtnPrevRaw[slot]) {
            arcBtnPressStart[slot] = tickNow;
            arcBtnPrevRaw[slot] = 1;
        }
        return (tickNow - arcBtnPressStart[slot]) >= debMs ? 1 : 0;
    }
    arcBtnPrevRaw[slot] = 0;
    return 0;
}

// 🟢 [ARCADE FIGHT] Zero-GC 8방향 마이크로 스위치 에뮬레이터
const arcadeStickState = {
    dirX: 0,
    dirY: 0,
    numpad: 5,
    peakMag: 0,
    peakX: 0,
    peakY: 0,
    releaseMs: 0,
    suppressMs: 0,
    suppressPeakX: 0,
    suppressPeakY: 0
};

function processArcadeStick(rawX, rawY, dt) {
    const st = arcadeStickState;
    let nx = Math.max(-1.0, Math.min(1.0, rawX / 32767.0));
    let ny = Math.max(-1.0, Math.min(1.0, rawY / 32767.0));
    const normMag = Math.min(1.0, Math.sqrt(nx * nx + ny * ny));

    // 1. 스냅백 컷 (중립 복귀 시 반대 방향 튕김 차단)
    const snapMs = Math.max(0, Math.min(40, Number(CONFIG.ARCADE_SNAPBACK_MS) || 0));
    if (snapMs > 0) {
        if (normMag >= 0.65) {
            st.peakMag = normMag; st.peakX = nx; st.peakY = ny; st.releaseMs = 0;
        } else if (st.peakMag >= 0.65) {
            st.releaseMs += dt;
            if (st.releaseMs > 45.0) {
                st.peakMag = 0;
            } else {
                const dot = nx * st.peakX + ny * st.peakY;
                if (dot < -0.02 && normMag <= 0.45) {
                    st.suppressMs = snapMs;
                    st.suppressPeakX = st.peakX;
                    st.suppressPeakY = st.peakY;
                    st.peakMag = 0;
                }
            }
        }
        if (st.suppressMs > 0) {
            st.suppressMs = Math.max(0, st.suppressMs - dt);
            const dotSup = nx * st.suppressPeakX + ny * st.suppressPeakY;
            if (dotSup < 0 && normMag <= 0.45) { nx = 0; ny = 0; }
            else if (normMag > 0.45) { st.suppressMs = 0; }
        }
    } else {
        st.peakMag = 0; st.suppressMs = 0;
    }

    const shape = CONFIG.ARCADE_DZ_SHAPE || 'SQUARE';
    const onTh = Math.max(0.10, Math.min(0.85, (Number(CONFIG.ARCADE_DZ_SIZE) || 35) / 100.0));
    const hyst = Math.max(0.0, Math.min(0.20, (Number(CONFIG.ARCADE_HYSTERESIS) || 0) / 100.0));
    const offTh = Math.max(0.05, onTh - hyst);

    if (shape === 'CROSS') {
        // 4-Way 독립 마이크로 스위치 (X축 / Y축 개별 히스테리시스)
        const ax = Math.abs(nx), ay = Math.abs(ny);
        if (st.dirX === 0) {
            if (ax >= onTh) st.dirX = nx > 0 ? 1 : -1;
        } else {
            if (ax < offTh) st.dirX = 0;
            else if (nx * st.dirX < 0) st.dirX = (ax >= onTh) ? (nx > 0 ? 1 : -1) : 0;
        }
        if (st.dirY === 0) {
            if (ay >= onTh) st.dirY = ny > 0 ? 1 : -1;
        } else {
            if (ay < offTh) st.dirY = 0;
            else if (ny * st.dirY < 0) st.dirY = (ay >= onTh) ? (ny > 0 ? 1 : -1) : 0;
        }
    } else {
        const ax = Math.abs(nx), ay = Math.abs(ny);
        let d = 0;
        if (shape === 'CIRCLE') d = Math.sqrt(nx * nx + ny * ny);
        else if (shape === 'OCTAGON') d = Math.max(ax, ay, (ax + ay) * 0.70710678);
        else d = Math.max(ax, ay); // SQUARE

        const wasActive = (st.dirX !== 0 || st.dirY !== 0);
        const isActive = wasActive ? (d >= offTh) : (d >= onTh);

        if (!isActive) {
            st.dirX = 0;
            st.dirY = 0;
        } else {
            const diagDeg = Math.max(15, Math.min(65, Number(CONFIG.ARCADE_DIAG_ANGLE) || 45));
            const cardHalf = (90.0 - diagDeg) * 0.5;
            const deg = Math.atan2(ny, nx) * RAD_TO_DEG;
            const absDeg = Math.abs(deg);

            if (absDeg <= cardHalf) { st.dirX = 1; st.dirY = 0; }
            else if (absDeg >= 180.0 - cardHalf) { st.dirX = -1; st.dirY = 0; }
            else if (Math.abs(deg - 90.0) <= cardHalf) { st.dirX = 0; st.dirY = 1; }
            else if (Math.abs(deg + 90.0) <= cardHalf) { st.dirX = 0; st.dirY = -1; }
            else if (deg > 0) { st.dirX = (deg < 90.0) ? 1 : -1; st.dirY = 1; }
            else { st.dirX = (deg > -90.0) ? 1 : -1; st.dirY = -1; }
        }
    }

    // 철권/격투게임 텐키 표기 (1~9, 5=N)
    st.numpad = (1 - st.dirY) * 3 + (st.dirX + 2);
    return st;
}

let lastStickPipeT = performance.now();

function resetStickPipeState(st) {
    st.prevMag = 0.0; st.peakMag = 0.0; st.peakX = 0.0; st.peakY = 0.0;
    st.releaseMs = 0.0; st.suppressMs = 0.0; st.suppressPeakX = 0.0; st.suppressPeakY = 0.0;
    st.bypassLatched = false; st.peakSpeedPctMs = 0.0; st.peakHoldMs = 0.0;
    st.rcLpfX = 0.0; st.rcLpfY = 0.0;
    st.outX = 0.0; st.outY = 0.0; st.prevOutX = 0.0; st.prevOutY = 0.0; st.rawPct = 0.0; st.outPct = 0.0;
}

function processStickPipeline(rawX, rawY, dt, innerDzPct, outerPct, finePow, fineRangePct, bypassSpeed, snapbackMs, negRcStr, negRcMs, curveMode, customLut, st) {
    let nx = rawX / 32767.0;
    let ny = rawY / 32767.0;
    let normMag = Math.sqrt(nx * nx + ny * ny);
    if (normMag > 1.0) normMag = 1.0;

    // 0. 바이패스 피크 속도 HUD 감쇠 타이머 (데드존 복귀 후에도 1초간 확인 가능)
    if (st.peakHoldMs > 0.0) {
        st.peakHoldMs -= dt;
    } else if (st.peakSpeedPctMs > 0.0) {
        st.peakSpeedPctMs = Math.max(0.0, st.peakSpeedPctMs - (dt * 0.005));
    }

    // 1. 스냅백 억제 (0 = 완전 바이패스)
    if (snapbackMs > 0) {
        if (normMag >= 0.65) {
            st.peakMag = normMag;
            st.peakX = nx;
            st.peakY = ny;
            st.releaseMs = 0.0;
        } else if (st.peakMag >= 0.65) {
            st.releaseMs += dt;
            if (st.releaseMs > 45.0) {
                st.peakMag = 0.0;
            } else {
                const dot = nx * st.peakX + ny * st.peakY;
                if (dot < -0.02 && normMag <= 0.45) {
                    st.suppressMs = snapbackMs;
                    st.suppressPeakX = st.peakX;
                    st.suppressPeakY = st.peakY;
                    st.peakMag = 0.0;
                }
            }
        }

        if (st.suppressMs > 0.0) {
            st.suppressMs = Math.max(0.0, st.suppressMs - dt);
            const dotSup = nx * st.suppressPeakX + ny * st.suppressPeakY;
            if (dotSup < 0.0 && normMag <= 0.45) {
                rawX = 0; rawY = 0;
            } else if (normMag > 0.45) {
                st.suppressMs = 0.0;
            }
        }
    } else {
        st.peakMag = 0.0;
        st.suppressMs = 0.0;
    }

    // 2. 내부 / 외부 데드존(%) 원형 정규화 (이너 + 아우터 <= 95% 보장)
    const innerPct = Math.max(0.0, Math.min(50.0, Number(innerDzPct) || 0.0));
    const outerClamped = Math.max(0.0, Math.min(90.0, Math.min(95.0 - innerPct, Number(outerPct) || 0.0)));
    const innerDz = (innerPct / 100.0) * 32767.0;
    const outerMax = ((100.0 - outerClamped) / 100.0) * 32767.0;
    const mag = Math.sqrt(rawX * rawX + rawY * rawY);
    st.rawPct = Math.min(100.0, (mag / 32767.0) * 100.0);

    if (mag <= innerDz) {
        st.bypassLatched = false;
        st.prevMag = 0.0;
        st.rcLpfX = 0.0;
        st.rcLpfY = 0.0;
        st.outX = 0.0;
        st.outY = 0.0;
        st.outPct = 0.0;
        return st;
    }

    const ux = rawX / mag;
    const uy = rawY / mag;
    const norm = Math.min(1.0, (mag - innerDz) / Math.max(1.0, outerMax - innerDz));

    // 3. 엄지 튕김 속도 바이패스 (발동 시 중앙 복귀까지 래칭 유지 -> 홀드 단차 0%)
    const deltaPct = (norm - st.prevMag) * 100.0;
    const speedPctMs = (dt > 0.0) ? (deltaPct / dt) : 0.0;
    st.prevMag = norm;

    if (speedPctMs > st.peakSpeedPctMs) {
        st.peakSpeedPctMs = speedPctMs;
        st.peakHoldMs = 1000.0;
    }

    if (bypassSpeed <= 0.0 || norm <= 0.02) {
        st.bypassLatched = false;
    } else if (speedPctMs >= bypassSpeed) {
        st.bypassLatched = true;
    }

    // 4. 스틱 곡선 (Standard Soft-Linear 또는 Custom Multi-Point LUT O(1) 조회)
    let outNorm = norm;
    if (!st.bypassLatched) {
        if ((curveMode === 'CUSTOM_LINEAR' || curveMode === 'CUSTOM_SMOOTH') && customLut) {
            const fIdx = norm * 255.0;
            const idx = fIdx | 0;
            if (idx >= 255) {
                outNorm = customLut[255];
            } else {
                const frac = fIdx - idx;
                outNorm = customLut[idx] * (1.0 - frac) + customLut[idx + 1] * frac;
            }
        } else {
            const pow = Math.max(-1.0, Math.min(1.0, Number(finePow) || 0.0));
            const rangeNorm = Math.max(0.0, Math.min(1.0, (Number(fineRangePct) || 0.0) / 100.0));
            if (Math.abs(pow) > 0.001 && rangeNorm > 0.005 && norm < rangeNorm) {
                const t = norm / rangeNorm;
                const startVal = 1.0 - pow;
                const mult = startVal + pow * (t * t * (3.0 - 2.0 * t));
                outNorm = Math.min(1.0, norm * mult);
            }
        }
    }

    let outX = ux * outNorm;
    let outY = uy * outNorm;

    // 5. 네거티브 RC (초동 플릭·방향 전환 오버드라이브, 중앙 복귀 시 역튐 차단)
    const rcK = Math.max(0.0, Math.min(1.5, Number(negRcStr) || 0.0));
    if (rcK > 0.001) {
        const rcTau = Math.max(5.0, Math.min(100.0, Number(negRcMs) || 25.0));
        const rcAlpha = 1.0 - Math.exp(-dt / rcTau);
        st.rcLpfX += rcAlpha * (outX - st.rcLpfX);
        st.rcLpfY += rcAlpha * (outY - st.rcLpfY);

        let bx = outX + rcK * (outX - st.rcLpfX);
        let by = outY + rcK * (outY - st.rcLpfY);
        if (outX * bx < 0) bx = 0.0;
        if (outY * by < 0) by = 0.0;

        const bMag = Math.sqrt(bx * bx + by * by);
        if (bMag > 1.0) { bx /= bMag; by /= bMag; }
        outX = bx;
        outY = by;
        outNorm = Math.min(1.0, bMag);
    } else {
        st.rcLpfX = 0.0;
        st.rcLpfY = 0.0;
    }

    st.outX = outX;
    st.outY = outY;
    st.outPct = outNorm * 100.0;
    return st;
}

// 🟢 [통합 안티-데드존] 정규화 벡터(-1.0 ~ 1.0)에 % 단위 안티-데드존 1회 적용
function applyAntiDeadzoneVec(nx, ny, antiPct, out) {
    const target = out || { x: 0, y: 0 };
    const magSq = nx * nx + ny * ny;
    if (magSq <= 1e-8) {
        target.x = 0;
        target.y = 0;
        return target;
    }
    const rawMag = Math.sqrt(magSq);
    const mag = Math.min(1.0, rawMag);
    const antiNorm = Math.max(0.0, Math.min(0.95, (Number(antiPct) || 0.0) / 100.0));
    const finalMag = Math.min(1.0, (antiNorm > 0.0) ? (antiNorm + mag * (1.0 - antiNorm)) : mag);
    const scale = finalMag / rawMag;
    target.x = nx * scale;
    target.y = ny * scale;
    return target;
}
// ★ 중복을 피하기 위해 여기서 하나로 딱 정의해 줍니다! (파일 이름은 원하시는 대로 하셔도 됩니다)
const configPath = path.join(app.getPath('userData'), 'antarctica_config.json');

// ==========================================
// [0. SDL2 & Win32 API 로드]
// ==========================================
// 빌드 후 외부 resources 폴더에서 DLL을 찾거나, 개발 중에는 루트에서 찾음
const libName = app.isPackaged ?
    path.join(path.dirname(process.execPath), 'SDL2.dll') :
    path.join(__dirname, 'SDL2.dll');

function loadNativeDllSafe(dllPath, label) {
    try {
        return koffi.load(dllPath);
    } catch (err) {
        const msg = `${label} 로드 실패:\n${dllPath}\n\n오류: ${err.message}\n\n[해결 방법]\n1. Windows 보안(백신)에서 앱 폴더 예외 처리\n2. Microsoft Visual C++ 2015-2022 재배포 패키지(x64) 설치`;
        try { fs.writeFileSync(path.join(app.getPath('userData'), 'boot_error.log'), msg); } catch (e) {}
        app.whenReady().then(() => {
            dialog.showErrorBox('Antarctica Engine 부팅 오류', msg);
            app.quit();
        });
        throw err;
    }
}

const sdl2 = loadNativeDllSafe(libName, 'SDL2.dll');
const viiperLibName = app.isPackaged ? 
    path.join(path.dirname(process.execPath), 'libVIIPER.dll') : 
    path.join(__dirname, 'libVIIPER.dll');

const viiperLib = loadNativeDllSafe(viiperLibName, 'libVIIPER.dll');


// ==========================================
// 🟢 [신규] WASAPI 루프백 네이티브 DLL 로드
// ==========================================
const audioDllPath = app.isPackaged ? 
    path.join(path.dirname(process.execPath), 'AntarcticaAudio.dll') : 
    path.join(__dirname, 'AntarcticaAudio.dll');

let wasapiAvailable = false;
let Loopback_Init = null;
let Loopback_InitProcess = null;
let Loopback_Read = null;
let Loopback_Stop = null;
let DSHaptic_Start = null;
let DSHaptic_Stop = null;
let DSHaptic_GetCallbackPtr = null;
let DSHaptic_ReadState = null;
let DSHaptic_ResetHidOutput = null;
let DSHaptic_GetDSOutputCallbackPtr = null;
let DSHaptic_GetX360RumbleCallbackPtr = null;
let DSHaptic_ReadHidOutput = null;
let DSHaptic_SetSpeakerGain = null;
let DSHaptic_SetHapticTuning = null;

const dsHapticStateBuf = Buffer.alloc(16);
const dsHapticIntView = new Int32Array(dsHapticStateBuf.buffer, dsHapticStateBuf.byteOffset, 4);
const dsHidOutBuf = Buffer.alloc(32);
let dsAudioEnvL = 0.0;
let dsAudioEnvR = 0.0;
let wiredAudioHapticUntil = 0;
let loggedFirstHidOut = false;
let loggedFirstAudioOut = false;

const viiperLogPath = path.join(app.getPath('userData'), 'viiper_debug.log');
try { fs.writeFileSync(viiperLogPath, `=== ANTARCTICA VIIPER LOG (${new Date().toISOString()}) ===\n`); } catch (e) {}
function writeViiperLog(msg) {
    console.log(msg);
    try { fs.appendFileSync(viiperLogPath, `[${new Date().toLocaleTimeString()}] ${msg}\n`); } catch (e) {}
}

try {
    if (fs.existsSync(audioDllPath)) {
        const audioLib = koffi.load(audioDllPath);
        Loopback_Init = audioLib.func('int Loopback_Init()');
        try { Loopback_InitProcess = audioLib.func('int Loopback_InitProcess(uint32 pid)'); } catch (e0) {}
        // 🟢 _Out_ 제거: C++로 Node Buffer의 실제 포인터를 직공
        Loopback_Read = audioLib.func('int Loopback_Read(void* outSamples, int maxSamples)');
        Loopback_Stop = audioLib.func('void Loopback_Stop()');
        try {
            DSHaptic_Start = audioLib.func('int DSHaptic_Start()');
            DSHaptic_Stop = audioLib.func('void DSHaptic_Stop()');
            DSHaptic_GetCallbackPtr = audioLib.func('void* DSHaptic_GetCallbackPtr()');
            DSHaptic_ReadState = audioLib.func('void DSHaptic_ReadState(void* out4)');
            DSHaptic_ResetHidOutput = audioLib.func('void DSHaptic_ResetHidOutput()');
            DSHaptic_GetDSOutputCallbackPtr = audioLib.func('void* DSHaptic_GetDSOutputCallbackPtr()');
            DSHaptic_GetX360RumbleCallbackPtr = audioLib.func('void* DSHaptic_GetX360RumbleCallbackPtr()');
            DSHaptic_ReadHidOutput = audioLib.func('void DSHaptic_ReadHidOutput(void* out32)');
            try {
                DSHaptic_SetSpeakerGain = audioLib.func('void DSHaptic_SetSpeakerGain(float gain)');
                DSHaptic_SetHapticTuning = audioLib.func('void DSHaptic_SetHapticTuning(float gain, float lowGain, float highGain, float balance)');
            } catch (e3) {}
            writeViiperLog("🔊 [DSHaptic] AntarcticaAudio.dll 4ch 햅틱 브릿지 로드 성공");
        } catch (e2) {
            writeViiperLog("⚠️ [DSHaptic] 구버전 AntarcticaAudio.dll (DSHaptic 심볼 없음)");
        }
        wasapiAvailable = true;
        console.log("🔊 [WASAPI] AntarcticaAudio.dll 로드 성공");
    }
} catch (e) {
    console.warn("⚠️ [WASAPI] DLL 로드 실패, SDL 캡처만 활성화:", e.message);
}

let isWasapiRunning = false;
// 🟢 8192바이트 Node 버퍼와 동일 메모리를 공유하는 Float32 뷰
const wasapiAudioBuffer = Buffer.alloc(2048 * 4);
const wasapiFloatView = new Float32Array(wasapiAudioBuffer.buffer, wasapiAudioBuffer.byteOffset, 2048);

// 1. C++ 구조체 정의
const USBServerConfig = koffi.struct('USBServerConfig', {
    addr: 'string',
    connection_timeout_ms: 'uint64',
    device_handler_connect_timeout_ms: 'uint64',
    write_batch_flush_interval_ms: 'uint32'
});

const DSDeviceState = koffi.struct('DSDeviceState', {
    LX: 'int8', LY: 'int8', RX: 'int8', RY: 'int8',
    Buttons: 'uint32', DPad: 'uint8', L2: 'uint8', R2: 'uint8',
    Touch1X: 'uint16', Touch1Y: 'uint16', Touch1Active: 'uint8',
    Touch2X: 'uint16', Touch2Y: 'uint16', Touch2Active: 'uint8',
    GyroX: 'int16', GyroY: 'int16', GyroZ: 'int16',
    AccelX: 'int16', AccelY: 'int16', AccelZ: 'int16'
});

// 2. 포인터 타입 및 💡콜백 바인딩 (VIIPER v0.9.0-30+ 순수 C++ 직통 규격)
const USBServerHandle = koffi.alias('USBServerHandle', 'uintptr');
const DSDeviceHandle = koffi.alias('DSDeviceHandle', 'uintptr');
const SetDualSenseOutputCallback = viiperLib.func('uint8 SetDualSenseOutputCallback(DSDeviceHandle handle, void* cb)');

// X360 C++ 바인딩 (Device 접미사 제거 반영)
const Xbox360DeviceState = koffi.struct('Xbox360DeviceState', {
    Buttons: 'uint32',
    LT: 'uint8', RT: 'uint8',
    LX: 'int16', LY: 'int16', RX: 'int16', RY: 'int16',
    Reserved: koffi.array('uint8', 6)
});
const Xbox360DeviceHandle = koffi.alias('Xbox360DeviceHandle', 'uintptr');
const CreateXbox360 = viiperLib.func('uint8 CreateXbox360(USBServerHandle serverHandle, _Out_ Xbox360DeviceHandle* outDeviceHandle, uint32 busID, uint8 autoAttachLocalhost, uint16 idVendor, uint16 idProduct, uint8 xinputSubType)');
const SetXbox360DeviceState = viiperLib.func('uint8 SetXbox360DeviceState(Xbox360DeviceHandle handle, Xbox360DeviceState state)');
const SetXbox360RumbleCallback = viiperLib.func('uint8 SetXbox360RumbleCallback(Xbox360DeviceHandle handle, void* cb)');
const RemoveDualSense = viiperLib.func('uint8 RemoveDualSense(DSDeviceHandle handle)');
const RemoveXbox360 = viiperLib.func('uint8 RemoveXbox360(Xbox360DeviceHandle handle)');
let viiX360Handle = null;

// 🟢 [어댑티브 트리거 캐시] 8ms 루프에서 C++ 버퍼를 읽어 물리 패드 송출
const dsEffectBuf = Buffer.alloc(47);
const pendingR2Buf = Buffer.alloc(11);
const pendingL2Buf = Buffer.alloc(11);
const lastSentR2Buf = Buffer.alloc(11, 0xFF);
const lastSentL2Buf = Buffer.alloc(11, 0xFF);
let pendingR2Dirty = false;
let pendingL2Dirty = false;
let hasSentTriggerEffect = false;

// 3. C++ 함수들 바인딩 (Device 접미사 제거 반영, logCallback은 NULL 전달 가능)
const NewUSBServer = viiperLib.func('uint8 NewUSBServer(USBServerConfig* config, _Out_ USBServerHandle* outHandle, void* logCallback)');
const CreateUSBBus = viiperLib.func('uint8 CreateUSBBus(USBServerHandle handle, _Out_ uint32* busID)');
const CreateDualSense = viiperLib.func('uint8 CreateDualSense(USBServerHandle serverHandle, _Out_ DSDeviceHandle* outDeviceHandle, uint32 busID, uint8 autoAttachLocalhost, uint16 idVendor, uint16 idProduct, void* meta)');
const CreateDualSenseEdge = viiperLib.func('uint8 CreateDualSenseEdge(USBServerHandle serverHandle, _Out_ DSDeviceHandle* outDeviceHandle, uint32 busID, uint8 autoAttachLocalhost, uint16 idVendor, uint16 idProduct, void* meta)');
const CreateDualSenseEdgeFull = viiperLib.func('uint8 CreateDualSenseEdgeFull(USBServerHandle serverHandle, _Out_ DSDeviceHandle* outDeviceHandle, uint32 busID, uint8 autoAttachLocalhost, uint16 idVendor, uint16 idProduct, void* meta)');
const SetDualSenseFullAudioOutputCallback = viiperLib.func('uint8 SetDualSenseFullAudioOutputCallback(DSDeviceHandle handle, void* cb)');
const SetDualSenseDeviceState = viiperLib.func('uint8 SetDualSenseDeviceState(DSDeviceHandle handle, DSDeviceState state)');
const CloseUSBServer = viiperLib.func('uint8 CloseUSBServer(USBServerHandle handle)');

// 🟢 네이티브 포인터 변수
let viiServerHandle = null;
let viiDsHandle = null;

// 🟢 [Pro 수술] 기존 포트의 숨통을 완벽하게 끊어버리는 파괴 함수
function safelyDestroyPort(port) {
    if (port) {
        port.removeAllListeners();
        if (port.isOpen) {
            port.close();
        }
        if (typeof port.destroy === 'function') {
            port.destroy();
        }
    }
}

ipcMain.on('switch-mode', (event, mode) => {
    currentAppMode = mode;
    lastStickSend = 0;
    if (mode !== 'MOUSE') clearM360Hotkey(true);
    
    // 🟢 모드 전환 시 터치패드 및 눌려있던 키/마우스 버튼 고착 완벽 리셋
    isTpTouching = false;
    activeSwipeKey = null;
    if (mode === 'HOME' || mode === 'MOUSE') {
        releaseAllMappedKeys();
    }

    if (mode === 'MOUSE') {
        hidHideReleaseAll(false);
        connectToViiper('KEYMOUSE');
        // 🟢 AEmouse.ino의 gyro_streaming(500ms) 해제 및 Overlapped I/O 충돌 방지
        if (mousePort && mousePort.isOpen) {
            setTimeout(() => {
                if (currentAppMode !== 'MOUSE' || !mousePort || !mousePort.isOpen) return;
                sendMousePacketToDongle();
                setTimeout(() => {
                    if (currentAppMode === 'MOUSE' && mousePort && mousePort.isOpen) {
                        sendMouseKeymapToDongle();
                    }
                }, 80);
            }, 550);
        }
    }
    else if (mode === 'PAD' || mode === 'VIRTUAL') {
        if (!controller || SDL_GameControllerGetAttached(controller) === 0) {
            startEngine();
        } else {
            broadcastDeviceName();
            if (CONFIG.HIDHIDE_ENABLE) hidHideApplyTarget();
        }
        connectToViiper(CONFIG.OUTPUT_MODE);
        applyForceAdaptiveTriggers(true);
        if (gyroPort && gyroPort.isOpen) sendW1000PacketToDongle();
    } 
    else if (mode === 'ARCADE') {
        if (!controller || SDL_GameControllerGetAttached(controller) === 0) {
            startEngine();
        } else {
            broadcastDeviceName();
            if (CONFIG.HIDHIDE_ENABLE) hidHideApplyTarget();
        }
        connectToViiper(CONFIG.ARCADE_OUTPUT_MODE || 'KEYMOUSE');
        applyForceAdaptiveTriggers(true);
    }
    else {
        // 🟢 가상패드가 활성화된 상태에서 HOME 복귀 시, USBIP/VIIPER 커널 꼬임 원천 차단을 위해 안전 재시작
        if (viiServerHandle || viiDsHandle || viiX360Handle) {
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('home-relaunching');
            }
            CONFIG.BOOT_INTO_DASHBOARD = false;
            CONFIG.BOOT_INTO_ARCADE = false;
            saveSettings(true);
            cleanup();
            setTimeout(() => {
                app.relaunch();
                app.quit();
            }, 800);
            return;
        }


        // 🟢 일반 모드(KBM/동글/마우스) HOME 진입 시 즉시 해제
        hidHideReleaseAll(false);
        if (controller) {
            try { SDL_GameControllerRumble(controller, 0, 0, 0); } catch(e){}
        }
        connectToViiper('HOME'); 
    }
    syncDsuServerState();
});

// [통합 서버 관리자] 극한으로 심플해진 기동 엔진 (재시작 시 1번만 실행됨)
let isViiperSwapping = false;
let pendingViiperMode = null; 
let viiBusId = 0;
let viiperGen = 0;
let lastViiperCloseTime = 0;

function connectToViiper(mode) {
    const myGen = ++viiperGen;

    // 🟢 기존에 살아있는 VIIPER USB 서버가 있다면 먼저 닫아서 3240 포트 중복 바인딩 에러 차단!
    resetAdaptiveTriggers();
    if (DSHaptic_Stop) { try { DSHaptic_Stop(); } catch (e) {} }
    if (DSHaptic_ResetHidOutput) { try { DSHaptic_ResetHidOutput(); } catch (e) {} }
    dsAudioEnvL = 0.0;
    dsAudioEnvR = 0.0;
    loggedFirstHidOut = false;
    loggedFirstAudioOut = false;
    viiDsHandle = null;
    viiX360Handle = null;
    try {
        if (viiServerHandle) {
            CloseUSBServer(viiServerHandle);
            viiServerHandle = null;
            lastViiperCloseTime = Date.now();
        }
    } catch (e) {}

    // 💥 [핵심 보강] 가상 패드가 아닌 모드(KBM, HOME 등)로 갈 때는 가상 선을 완벽히 뽑아냅니다.
    if (mode !== 'DSE_VIRTUAL' && mode !== 'X360_VIRTUAL') {
        exec(`taskkill /F /IM usbip.exe`);
        return;
    }

    // 🟢 직전에 가상패드를 닫았다면 윈도우 USBIP 커널이 1-1 장치를 완전히 해제할 때까지 최소 1200ms 대기
    const elapsedSinceClose = Date.now() - lastViiperCloseTime;
    const waitMs = (lastViiperCloseTime > 0 && elapsedSinceClose < 1200) ? (1200 - elapsedSinceClose) : 0;

    setTimeout(() => {
        if (myGen !== viiperGen) return;
        console.log(`[VIIPER-DLL] 🚀 가상 패드 기동 시도... (${mode})`);

        exec(`taskkill /F /IM usbip.exe`, () => {
            if (myGen !== viiperGen) return;
            let config = { addr: "127.0.0.1:3240", connection_timeout_ms: 30000n, device_handler_connect_timeout_ms: 5000n, write_batch_flush_interval_ms: 1 };
        let serverHandlePtr = [0]; 
        if (NewUSBServer(config, serverHandlePtr, null) === 0) {
            console.error("[VIIPER-DLL] ❌ 서버 생성 실패"); return;
        }
        viiServerHandle = serverHandlePtr[0];
        let busIdPtr = [0]; 
        CreateUSBBus(viiServerHandle, busIdPtr); 
        const viiBusId = busIdPtr[0];

        setTimeout(() => {
            // 💥 [스마트 경로 탐색기] 1. C드라이브 기본 경로 탐색 -> 2. 앱 폴더 내부 탐색
            const defaultInstallPath = "C:\\Program Files\\USBip\\usbip.exe";
            const bundledPath = app.isPackaged ? path.join(process.resourcesPath, 'usbip.exe') : path.join(__dirname, 'usbip.exe');
            
            let usbipPath = 'usbip.exe'; // 최후의 보루 (환경 변수 의존)
            if (fs.existsSync(defaultInstallPath)) {
                usbipPath = defaultInstallPath;
                console.log("[Engine] C드라이브에서 USBIP를 찾았습니다:", usbipPath);
            } else if (fs.existsSync(bundledPath)) {
                usbipPath = bundledPath;
                console.log("[Engine] 앱 폴더에서 USBIP를 찾았습니다:", usbipPath);
            }

            // 파워쉘 명령어 (경로에 띄어쓰기가 있어도 작동하도록 홑따옴표('')로 감싸기)
            const attachCmd = `Start-Process -FilePath '${usbipPath}' -ArgumentList 'attach', '-r', '127.0.0.1', '-b', '1-1' -Verb RunAs`;
            
            if (mode === 'DSE_VIRTUAL') {
                let dsHandlePtr = [0];
                const useFullAudio = !!(DSHaptic_Start && DSHaptic_GetCallbackPtr);
                let wiredMode = 0;
                if (useFullAudio) {
                    // 🟢 가상 장치 attach 전에 물리 듀얼센스 4ch 오디오 장치를 먼저 확보 (루프백 방지)
                    wiredMode = DSHaptic_Start();
                    applyDSHapticTuningToDll();
                    writeViiperLog(`[DSHaptic] 초기화 완료 -> ${wiredMode === 1 ? '유선 4ch 네이티브 직송 모드' : '무선(BT) ch2/ch3 럼블 변환 모드'}`);
                    wakeDualSenseSpeaker();
                }

                const createFn = useFullAudio ? CreateDualSenseEdgeFull : CreateDualSenseEdge;
                createFn.async(viiServerHandle, dsHandlePtr, viiBusId, 0, 0, 0, null, (err, devRes) => {
                    if (err || devRes === 0) {
                        writeViiperLog(`🔥 [에러] DSE 가상 장치 생성 실패: ${err}`);
                    } else {
                        viiDsHandle = dsHandlePtr[0];
                        if (DSHaptic_GetDSOutputCallbackPtr) {
                            SetDualSenseOutputCallback(viiDsHandle, DSHaptic_GetDSOutputCallbackPtr());
                        }
                        if (useFullAudio) {
                            SetDualSenseFullAudioOutputCallback(viiDsHandle, DSHaptic_GetCallbackPtr());
                            writeViiperLog(`[VIIPER-FULL] CreateDualSenseEdgeFull + 순수 C++ HID/오디오 콜백 연결 완료`);
                        }
                        exec(`powershell.exe -NoProfile -Command "${attachCmd}"`);
                    }
                });
            } else if (mode === 'X360_VIRTUAL') {
                let xHandlePtr = [0];
                CreateXbox360.async(viiServerHandle, xHandlePtr, viiBusId, 0, 0, 0, 1, (err, devRes) => {
                    if (err || devRes === 0) {
                        console.error("🔥 [에러] X360 가상 장치 생성 실패. Viiper DLL을 확인하세요:", err);
                    } else {
                        viiX360Handle = xHandlePtr[0];
                        if (DSHaptic_GetX360RumbleCallbackPtr) {
                            SetXbox360RumbleCallback(viiX360Handle, DSHaptic_GetX360RumbleCallbackPtr());
                        }
                        exec(`powershell.exe -NoProfile -Command "${attachCmd}"`);
                    }
                });
            }
        }, 500);
        });
    }, waitMs);
}

// 🟢 함수 파라미터 맨 끝에 gX, gY, gZ 를 받을 수 있게 구멍을 뚫어줍니다.
function sendToViiper(lx, ly, rx, ry, l2, r2, b1, b2, b3, b4, touchActive, gX, gY, gZ, aX, aY, aZ) {
    if (!viiDsHandle) return;

    let cleanB1 = b1 & 0xF0; 
    let buttons32 = cleanB1 | (b2 << 8) | (b3 << 16);
    
    let hat = b1 & 0x0F;
    let dpadFlags = 0;
    if (hat === 0) dpadFlags = 1; else if (hat === 1) dpadFlags = 1 | 8; 
    else if (hat === 2) dpadFlags = 8; else if (hat === 3) dpadFlags = 2 | 8; 
    else if (hat === 4) dpadFlags = 2; else if (hat === 5) dpadFlags = 2 | 4; 
    else if (hat === 6) dpadFlags = 4; else if (hat === 7) dpadFlags = 1 | 4; 

    viiDsState.LX = Math.max(-128, Math.min(127, lx - 128));
    viiDsState.LY = Math.max(-128, Math.min(127, ly - 128));
    viiDsState.RX = Math.max(-128, Math.min(127, rx - 128));
    viiDsState.RY = Math.max(-128, Math.min(127, ry - 128));
    viiDsState.Buttons = buttons32;
    viiDsState.DPad = dpadFlags;
    viiDsState.L2 = l2;
    viiDsState.R2 = r2;
    viiDsState.Touch1X = global.last_TouchX || 0;
    viiDsState.Touch1Y = global.last_TouchY || 0;
    viiDsState.Touch1Active = touchActive ? 1 : 0;
    viiDsState.GyroX = gX || 0;
    viiDsState.GyroY = gY || 0;
    viiDsState.GyroZ = gZ || 0;
    if (aX !== undefined) {
        viiDsState.AccelX = aX;
        viiDsState.AccelY = aY;
        viiDsState.AccelZ = aZ;
    }

    SetDualSenseDeviceState(viiDsHandle, viiDsState);
}

// 1. 저장 로직: 파일 저장 + 메모리 동기화
let isEEPROMSaving = false;     

function executePerfectSaveSequence() {
    saveSettings(); // PC 설정 파일(JSON)은 무조건 즉시 저장
    console.log("✅ 1/3 PC 파일 저장 완료.");

    if (!isAntarcticaDongleActive) return;

    if (currentAppMode === 'MOUSE') {
        if (mousePort && mousePort.isOpen) {
            sendMousePacketToDongle();
            setTimeout(() => sendMouseKeymapToDongle(), 70);

            // 🟢 튜닝(0x54) + 키맵(0x5D/0x5E) 전송 후 240ms 뒤 'YSAV' 플래시 커밋
            setTimeout(() => {
                if (!mousePort || !mousePort.isOpen) return;

                const savePacket = Buffer.alloc(4);
                savePacket.writeUInt8(0x59, 0); // Y
                savePacket.writeUInt8(0x53, 1); // S
                savePacket.writeUInt8(0x41, 2); // A
                savePacket.writeUInt8(0x56, 3); // V
                mousePort.write(savePacket);

                console.log("✅ 2/3 마우스 세팅(0x54)·키맵(0x5D) 및 플래시 저장(0x59) 전송 완료.");

            }, 240);
        }
    } 
    else if (currentAppMode === 'PAD' || currentAppMode === 'VIRTUAL' || currentAppMode === 'ARCADE') {
        isEEPROMSaving = true; 
        if (gyroPort && gyroPort.isOpen) {
            sendW1000PacketToDongle();
            console.log("✅ 2/3 자이로 필터 세팅(0x53) 전송 완료.");
        }
        setTimeout(() => {
            isEEPROMSaving = false;
            console.log("🚀 자이로 탭 세이브 종료. (1000Hz 통신 재개)");
        }, 100);
    }
}

// UI에서 [SAVE] 눌렀을 때
ipcMain.on('save-config', (event, configData) => {
    try {
        const kmSnap = configData && configData._activePadKeymap ? configData._activePadKeymap : null;
        if (configData && configData._activePadKeymap) delete configData._activePadKeymap;
        Object.assign(CONFIG, configData);
        if (currentAppMode === 'ARCADE') {
            if (kmSnap) CONFIG.ARCADE_KEYMAP = deepClone(kmSnap);
        } else {
            syncWorkingToActivePadProfile(kmSnap);
        }
        executePerfectSaveSequence();
    } catch (err) {}
});

let CONFIG = {
    M_USE_ACCEL: false,
    M_REAL_DPI: 1600,
    M_BASE_Y: 1.0,
    M_MICRO_X: 1.0,
    M_MICRO_Y: 1.0,
    M_CAP_X: 1.0,
    M_CAP_Y: 1.0,
    M_ACCEL_WEIGHT: 1.0,
    M_P_ORDER: 2.0,
    M_ANGLE_OFFSET: 0.0,
    M_ANGLE_SNAP: 0.0,
    M_SPACE_MODE: "LOCAL",
    M_VEC_STRENGTH: 0.35,
    M_CDAMP_ENABLE: false,
    M_CDAMP_X_PCT: 0,
    M_CDAMP_Y_PCT: 80,
    M_CDAMP_MS: 15,
    M_CDAMP_MASK: 31,
    M_CDAMP_RELEASE: false,

    M_FRICTION: 0.0,
    M_SMOOTHING: 0.3,
    HW_GATE: 0.0,
    LOCAL_GATE: 1.5,
    GATE_STRENGTH: 0.0,
    MODE: "ALWAYS_ON",
    BUTTON_TYPE: "AXIS",
    BUTTON_ID: 4,
    TRIGGER_THRESHOLD: 10000,
    USE_STICK_MOUSE: true,
    STICK_SENS: 25.0,
    
    LS_DEADZONE: 4.5,
    RS_DEADZONE: 4.5,
    LS_OUTER_DEADZONE: 0.0,
    RS_OUTER_DEADZONE: 0.0,
    LS_ANTI_DEADZONE: 0.0,
    RS_ANTI_DEADZONE: 0.0,
    LS_FINE_POWER: 0.0,
    RS_FINE_POWER: 0.0,
    LS_FINE_RANGE: 0,
    RS_FINE_RANGE: 0,
    LS_BYPASS_SPEED: 0.0,
    RS_BYPASS_SPEED: 0.0,
    LS_SNAPBACK_MS: 0,
    RS_SNAPBACK_MS: 0,
    LS_NEG_RC: 0.0,
    LS_NEG_RC_MS: 25,
    RS_NEG_RC: 0.0,
    RS_NEG_RC_MS: 25,
    LS_CURVE_MODE: 'STANDARD',
    RS_CURVE_MODE: 'STANDARD',
    LS_CDAMP_ENABLE: false,
    LS_CDAMP_PCT: 80,
    LS_CDAMP_MS: 15,
    RS_CDAMP_ENABLE: false,
    RS_CDAMP_PCT: 80,
    RS_CDAMP_MS: 15,
    LS_8WAY_SHAPE: 'OFF',
    LS_8WAY_DIAG: 45,
    RS_8WAY_SHAPE: 'OFF',
    RS_8WAY_DIAG: 45,
    LS_CUSTOM_POINTS: [{ x: 25, y: 25 }, { x: 50, y: 50 }, { x: 75, y: 75 }],
    RS_CUSTOM_POINTS: [{ x: 25, y: 25 }, { x: 50, y: 50 }, { x: 75, y: 75 }],
    RS_ANTI_UNIFIED: true,
    STICK_DZ_PCT_UNIFIED: true,

    STICK_THRESHOLD: 3276,
    STICK_DISABLES_GYRO: true,
    STICK_OFF_THRESHOLD: 0,
    STICK_ANTI_DEADZONE: 0.0,
    USE_FILTER: true,
    USE_STABILIZER: false,
    STABILIZER_STRENGTH: 0.6,
    DPI: 1600,
    GYRO_SCALER_V2: true,
    FILTER_MODE: "AE",
    HAPTIC_ENABLE: false,
    HAPTIC_BLEND_GAME_RUMBLE: true, // 🟢 게임 진동 + 햅틱 동시 합성 여부
    HAPTIC_NATIVE_DUCK: 60,
    HAPTIC_CAPTURE_TARGET: "ALL",
    NS_BUTTON_SWAP: false,           // 🟢 닌텐도 AB / XY 스왑 여부
    GYRO_HALF_SCALE: false,          // 🟢 서드파티 DS4 2배 스케일 보정 (0.5x)
    TP_SWIPE_PADDLE: false,          // 🟢 터치패드 4방향 스와이프 -> Paddle 1~4 변환 (세이버 플러스 등)
    HAPTIC_GAIN: 1.0,
    HAPTIC_LOW_GAIN: 1.0,
    HAPTIC_HIGH_GAIN: 1.0,
    HAPTIC_THRESHOLD: 0.35,
    HAPTIC_LOW_TH: 0.35,
    HAPTIC_HIGH_TH: 0.25,
    HAPTIC_MULTIPLIER: 1500,
    HAPTIC_S1: 0.08,
    HAPTIC_S2: 0.08,
    HAPTIC_DURATION: 25,
    HAPTIC_DEVICE: "WASAPI",
    POLLING_RATE: 1000,
    GYRO_SPACE: "PLAYER", // 'LOCAL' | 'PLAYER' | 'WORLD' | 'SOFT_HORIZON' | 'ANATOMICAL'
    ANATOMICAL_UX: [0, 1, 0],
    ANATOMICAL_UY: [1, 0, 0],
    SOFT_HORIZON_MAX_DEG: 35,
    MOUSE_X_SRC: "1",
    MOUSE_Y_SRC: "0",
    INVERT_X: false,
    INVERT_Y: false,
    DEADZONES: {
        0: 0.0,
        1: 0.0,
        2: 0.0,
    },
    TARGET_CONTROLLER: "auto",
    DS4_SENSITIVITY: 5.0,
    NATIVE_GYRO_PASSTHROUGH: false,
    DSE_GYRO_MODE: "STICK",
    NATIVE_GYRO_SENS: 1.0,
    NATIVE_GYRO_Y_SCALE: 1.0,
    NATIVE_GYRO_DEADZONE: 0.0,
    NATIVE_GYRO_ANTI_DEADZONE: 0.0,
    NATIVE_1TO1_LOCK: true,
    DSU_UDP_ENABLE: false,

    GYRO_ANTI_DEADZONE: 3.5,
    
    // 🎯 [자이로 마우스 & PC 엔진 출고값: AE 필터 ON + 수치 0 / LUT Bypass]
    M_USE_EASY_FINE: false,
    M_FINE_TYPE: "LINEAR",
    M_FINE_POWER: 0.0,
    M_FINE_OFFSET: 0.0,
    M_SMOOTH_RANGE: 0.0,
    M_TREMOR_SUPPRESSION: 0.5,
    JITTER_ADAPT_INSTANT: true,
    JITTER_ADAPT_COND: true,
    JITTER_ADAPT_STRENGTH: 0.12,
    RUMBLE_DAMP_ENABLE: true,
    RUMBLE_DAMP_STRENGTH: 0.15,
    LUT_SIZE: 0,              // 마우스 자이로 LUT (Raw Bypass)
    DS4_LUT_SIZE: 0,          // 🟢 가상 패드 스틱 자이로 LUT (Raw Bypass)
    M_LUT_SIZE: 0,            // 에임허브 동글 LUT (Raw Bypass)

    // 🎯 [하드웨어 동글 전용 AE 필터 출고값: 수치 0]
    M_FILTER_FULL: 0.0,
    M_FILTER_OFF: 0.0,
    M_MIN_WEIGHT: 0.0,
    M_STAB_POWER: 0.0,

    // 🎯 [하드웨어 동글 전용 파인 튜닝 출고값: 수치 0]
    M_HW_FINE_TYPE: "LINEAR",
    M_HW_FINE_POWER: 0.0,
    M_HW_FINE_OFFSET: 0.0,
    M_HW_SMOOTH_RANGE: 0.0,

    // 🎯 [가상 패드 자이로 출고값: 수치 0]
    DS4_USE_ADV_GYRO: false,
    DS4_FINE_TYPE: "LINEAR",
    DS4_FINE_POWER: 0.0,
    DS4_FINE_OFFSET: 0.0,
    DS4_SMOOTH_RANGE: 0.0,
    DS4_MAX_TILT: 127.0,
    DS4_DAMPING: 0.275,
    DS4_MAX_BUFFER: 255.0,
    DS4_RESPONSE_GAMMA: 1.0,
    DS4_NEG_RC: 0.0,
    DS4_NEG_RC_MS: 25,

    // 🟢 게임패드 Hold 판정 시간(ms) & 마우스 통합 프로필/하드웨어 키맵
    PAD_HOLD_MS: 250,
    MOUSE_ACTIVE_PROFILE: "A",
    MOUSE_PROFILE_NAMES: { A: "Profile A", B: "Profile B", C: "Profile C" },
    MOUSE_PROFILES: null,
    MOUSE_KEYMAP: { enabled: false, holdMs: 250, rules: [] },

    // 🟢 Virtual DualSense 햅틱 브릿지 튜닝 출고값 (현재 동작 100% 동일)
    DS_SPEAKER_GAIN: 2.0,
    DS_HAPTIC_GAIN: 1.0,
    DS_HAPTIC_LOW_GAIN: 1.0,
    DS_HAPTIC_HIGH_GAIN: 1.0,
    DS_HAPTIC_BALANCE: 0.0,
    DS_BT_HAPTIC_GAIN: 1.8,
    DS_BT_HAPTIC_TH: 300,
    DS_NATIVE_RUMBLE_GAIN: 1.5,
    DS_ADAPTIVE_TRIGGER: true,
    DS_FORCE_L2_MODE: 'OFF',
    DS_FORCE_L2_START: 20,
    DS_FORCE_L2_FORCE: 100,
    DS_FORCE_R2_MODE: 'OFF',
    DS_FORCE_R2_START: 20,
    DS_FORCE_R2_FORCE: 100,

    // 🟢 버튼 클릭 순간 X/Y 비대칭 댐핑 (Button-Press Click Damping)
    BTN_YDAMP_ENABLE: true,
    BTN_YDAMP_PCT: 100,
    BTN_XDAMP_PCT: 100,
    BTN_YDAMP_MS: 11,
    BTN_YDAMP_FACE: true,
    BTN_YDAMP_BUMPER: true,
    BTN_YDAMP_TRIGGER: true,
    BTN_YDAMP_DPAD: true,
    BTN_YDAMP_EXTRA: true,
    BTN_YDAMP_RELEASE: false,

    // 🟢 게임패드 6슬롯 통합 프로필 (P1~P6)
    PAD_ACTIVE_PROFILE: "P1",
    PAD_PROFILES: null,

    // 🟢 ARCADE FIGHT 전용 출력 모드 & 재부팅 복귀 플래그
    ARCADE_OUTPUT_MODE: 'KEYMOUSE',
    BOOT_INTO_ARCADE: false,
    ARCADE_DZ_SHAPE: 'SQUARE',   // 'CIRCLE' | 'SQUARE' | 'OCTAGON' | 'CROSS'
    ARCADE_DZ_SIZE: 35,          // 10 ~ 85 (%)
    ARCADE_HYSTERESIS: 6,        // 0 ~ 20 (%)
    ARCADE_DIAG_ANGLE: 45,       // 15 ~ 65 (deg)
    ARCADE_SNAPBACK_MS: 0,       // 0 ~ 40 (ms)
    ARCADE_STICK_OUT: 'DPAD',    // 'DPAD' | 'ANALOG' | 'BOTH'
    ARCADE_BTN_DEBOUNCE_MS: 0,   // 0 ~ 6 (ms)
    ARCADE_HAIR_TRIGGER_PCT: 15, // 0(OFF) ~ 90 (%)
    ARCADE_SOCD_MODE: 'NEUTRAL', // 'NEUTRAL' | 'UP_PRIORITY' | 'OFF'
    ARCADE_KEYMAP: null,         // 아케이드 전용 독립 키맵 저장소


    // 🟢 HidHide 자동 숨김 설정 & 크래시 복구용 소유 목록
    HIDHIDE_ENABLE: false,
    HIDHIDE_MODE: 'INSTANT', // 'INSTANT' | 'PERSISTENT'
    _HIDHIDE_OWNED: []
};

function applyDSHapticTuningToDll() {
    if (DSHaptic_SetSpeakerGain) {
        try { DSHaptic_SetSpeakerGain(Number(CONFIG.DS_SPEAKER_GAIN ?? 2.0)); } catch (e) {}
    }
    if (DSHaptic_SetHapticTuning) {
        try {
            DSHaptic_SetHapticTuning(
                Number(CONFIG.DS_HAPTIC_GAIN ?? 1.0),
                Number(CONFIG.DS_HAPTIC_LOW_GAIN ?? 1.0),
                Number(CONFIG.DS_HAPTIC_HIGH_GAIN ?? 1.0),
                Number(CONFIG.DS_HAPTIC_BALANCE ?? 0.0)
            );
        } catch (e) {}
    }
}

let CALIBRATION = {
    filterFull: 0.32,
    filterOff: 0.64,
    minWeight: 0.06,
    stabilizePower: 0.875,
    deadzone: 0.0,
    angle_snapping: 0.0,
    gyroVecDamp: 0.50,
    gyroVecMode: 2,
    yScale: 1.0,
    lutStart: 1.0,
    capSens: 1.0,
    gyroAccelEnable: false,
    offsetX: 0.0,
    offsetY: 0.0,
    slopeX: 0.0,
    slopeY: 0.0,
    accelWeight: 1.0
};
let M_FINE_LUT_SIZE = 0;
let DS4_FINE_LUT_SIZE = 0;
let gyroFineLut = new Float32Array(0); // 마우스 자이로용
let ds4FineLut = new Float32Array(0);  // 가상 패드 스틱 자이로용
const lsCustomLut = new Float32Array(256);
const rsCustomLut = new Float32Array(256);

function bakeStickCustomLut(rawPoints, mode, outLut) {
    const pts = [{ x: 0, y: 0 }];
    if (Array.isArray(rawPoints)) {
        const clean = rawPoints
            .filter(p => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)))
            .map(p => ({
                x: Math.max(0.01, Math.min(0.99, Number(p.x) / 100.0)),
                y: Math.max(0.0, Math.min(1.0, Number(p.y) / 100.0))
            }))
            .sort((a, b) => a.x - b.x);
        for (const p of clean) {
            if (p.x - pts[pts.length - 1].x >= 0.01) pts.push(p);
        }
    }
    pts.push({ x: 1, y: 1 });

    const n = pts.length;
    const m = new Float64Array(n);

    if (mode === 'CUSTOM_SMOOTH' && n > 2) {
        // Fritsch-Carlson 단조 큐빅 스플라인 (오버슈트/출렁임 원천 차단)
        const d = new Float64Array(n - 1);
        const h = new Float64Array(n - 1);
        for (let i = 0; i < n - 1; i++) {
            h[i] = Math.max(1e-6, pts[i + 1].x - pts[i].x);
            d[i] = (pts[i + 1].y - pts[i].y) / h[i];
        }
        m[0] = d[0];
        m[n - 1] = d[n - 2];
        for (let i = 1; i < n - 1; i++) {
            if (d[i - 1] * d[i] <= 0) m[i] = 0;
            else {
                const w1 = 2 * h[i] + h[i - 1];
                const w2 = h[i] + 2 * h[i - 1];
                m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
            }
        }
        for (let i = 0; i < n - 1; i++) {
            if (Math.abs(d[i]) < 1e-6) {
                m[i] = 0; m[i + 1] = 0;
            } else {
                const a = m[i] / d[i];
                const b = m[i + 1] / d[i];
                const s = Math.hypot(a, b);
                if (s > 3.0) {
                    const tau = 3.0 / s;
                    m[i] = tau * a * d[i];
                    m[i + 1] = tau * b * d[i];
                }
            }
        }
    }

    let seg = 0;
    for (let i = 0; i < 256; i++) {
        const x = i / 255.0;
        while (seg < n - 2 && x > pts[seg + 1].x) seg++;
        const x0 = pts[seg].x, y0 = pts[seg].y;
        const x1 = pts[seg + 1].x, y1 = pts[seg + 1].y;
        const dx = Math.max(1e-6, x1 - x0);
        const t = Math.max(0, Math.min(1, (x - x0) / dx));

        let y;
        if (mode === 'CUSTOM_SMOOTH' && n > 2) {
            const t2 = t * t, t3 = t2 * t;
            const h00 = 2 * t3 - 3 * t2 + 1;
            const h10 = t3 - 2 * t2 + t;
            const h01 = -2 * t3 + 3 * t2;
            const h11 = t3 - t2;
            y = h00 * y0 + h10 * dx * m[seg] + h01 * y1 + h11 * dx * m[seg + 1];
        } else {
            y = y0 + (y1 - y0) * t;
        }
        outLut[i] = Math.max(0.0, Math.min(1.0, y));
    }
}

function updateStickCustomLUTs() {
    bakeStickCustomLut(CONFIG.LS_CUSTOM_POINTS, CONFIG.LS_CURVE_MODE || 'STANDARD', lsCustomLut);
    bakeStickCustomLut(CONFIG.RS_CUSTOM_POINTS, CONFIG.RS_CURVE_MODE || 'STANDARD', rsCustomLut);
}

function updateGyroLUTs() {
    // 1. 마우스 자이로 LUT 굽기 (Power > 0 && Range > 0 시 자동 512 LUT, 아니면 자동 Raw Bypass)
    const mFineType = CONFIG.M_FINE_TYPE || "LINEAR";
    const uiFinePower = CONFIG.M_FINE_POWER !== undefined ? parseFloat(CONFIG.M_FINE_POWER) : 0.0;
    const mOffset = CONFIG.M_FINE_OFFSET !== undefined ? parseFloat(CONFIG.M_FINE_OFFSET) : 0.0;
    const mRange = CONFIG.M_SMOOTH_RANGE !== undefined ? parseFloat(CONFIG.M_SMOOTH_RANGE) : 0.0;

    if (uiFinePower > 0.001 && mRange > 0.001) {
        const mTargetSize = 512;
        if (M_FINE_LUT_SIZE !== mTargetSize) {
            M_FINE_LUT_SIZE = mTargetSize;
            gyroFineLut = new Float32Array(M_FINE_LUT_SIZE);
        }
        const mStartVal = 1.0 - uiFinePower;
        const mExponent = uiFinePower * 2.0;
        const mEffRange = Math.max(0.001, mRange - mOffset);

        for (let i = 0; i < M_FINE_LUT_SIZE; i++) {
            const currentSpeed = (i / (M_FINE_LUT_SIZE - 1)) * mRange;
            let val;
            if (currentSpeed <= mOffset) {
                val = mStartVal;
            } else {
                const norm = Math.min(1.0, (currentSpeed - mOffset) / mEffRange);
                if (mFineType === "LINEAR") val = mStartVal + (uiFinePower * norm);
                else if (mFineType === "SOFT_LINEAR") val = mStartVal + (uiFinePower * (norm * norm * (3.0 - 2.0 * norm)));
                else val = mStartVal + (uiFinePower * Math.pow(norm, mExponent));
            }
            gyroFineLut[i] = isFinite(val) ? val : 0.0;
        }
    } else {
        M_FINE_LUT_SIZE = 0;
    }

    // 2. 가상 패드 스틱 자이로 LUT 굽기 (Power > 0 && Range > 0 시 자동 512 LUT, 아니면 자동 Raw Bypass)
    const ds4FineType = CONFIG.DS4_FINE_TYPE || "LINEAR";
    const ds4UiPower = CONFIG.DS4_FINE_POWER !== undefined ? parseFloat(CONFIG.DS4_FINE_POWER) : 0.0;
    const ds4Offset = CONFIG.DS4_FINE_OFFSET !== undefined ? parseFloat(CONFIG.DS4_FINE_OFFSET) : 0.0;
    const ds4Range = CONFIG.DS4_SMOOTH_RANGE !== undefined ? parseFloat(CONFIG.DS4_SMOOTH_RANGE) : 0.0;

    if (ds4UiPower > 0.001 && ds4Range > 0.001) {
        const ds4TargetSize = 512;
        if (DS4_FINE_LUT_SIZE !== ds4TargetSize) {
            DS4_FINE_LUT_SIZE = ds4TargetSize;
            ds4FineLut = new Float32Array(DS4_FINE_LUT_SIZE);
        }
        const ds4StartVal = 1.0 - ds4UiPower;
        const ds4Exponent = ds4UiPower * 2.0;
        const ds4EffRange = Math.max(0.001, ds4Range - ds4Offset);

        for (let i = 0; i < DS4_FINE_LUT_SIZE; i++) {
            const currentSpeed = (i / (DS4_FINE_LUT_SIZE - 1)) * ds4Range;
            let val;
            if (currentSpeed <= ds4Offset) {
                val = ds4StartVal;
            } else {
                const norm = Math.min(1.0, (currentSpeed - ds4Offset) / ds4EffRange);
                if (ds4FineType === "LINEAR") val = ds4StartVal + (ds4UiPower * norm);
                else if (ds4FineType === "SOFT_LINEAR") val = ds4StartVal + (ds4UiPower * (norm * norm * (3.0 - 2.0 * norm)));
                else val = ds4StartVal + (ds4UiPower * Math.pow(norm, ds4Exponent));
            }
            ds4FineLut[i] = isFinite(val) ? val : 0.0;
        }
    } else {
        DS4_FINE_LUT_SIZE = 0;
    }
    updateStickCustomLUTs();
}

// 🟢 [리플레이서 철학 반영] 각 모드의 독립 LUT 크기로 바이패스 판정
function getUltraFineMultiplier(speed, smoothRange, lutArray, lutSize) {
    if (!lutSize || lutSize <= 0) return 1.0;
    if (smoothRange <= 0.001 || speed >= smoothRange) return 1.0;

    const inv_step = (lutSize - 1) / smoothRange;
    const f_idx = speed * inv_step;
    const idx = f_idx | 0;

    if (idx >= lutSize - 1) return 1.0;
    const frac = f_idx - idx;

    return lutArray[idx] * (1.0 - frac) + lutArray[idx + 1] * frac;
}

// 🟢 [신규] 현재 연결된 컨트롤러 이름을 UI로 전송하는 헬퍼 함수
function broadcastDeviceName() {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    
    if (controller && SDL_GameControllerGetAttached(controller) === 1) {
        // SDL2를 통해 디바이스 하드웨어 이름을 가져옵니다 (예: "DualSense Wireless Controller")
        const name = SDL_GameControllerName(controller);
        mainWindow.webContents.send('device-name', name ? name : "UNKNOWN DEVICE");
    } else {
        mainWindow.webContents.send('device-name', "NO CONTROLLER");
    }
    broadcastBatteryLevel(true);
}
// [신규 추가] 자이로 전용 리니어 데드존 리커버리 함수 (스무스 융합 곡선 적용!)
function applyGyroDeadzone(val, dz) {
    const absVal = Math.abs(val);
    
    // 1. 데드존 내부: 완벽히 차단 (미세 떨림 억제)
    if (absVal <= dz) return 0;
    
    // 2. 데드존 직후 구간 (dz ~ dz * 2):
    // 빢빢함(각도 손실)을 없애기 위해, 원본 속도를 향해 S자 곡선으로 부드럽게 가속하며 합류합니다.
    if (absVal < dz * 2) {
        // 진행률 (0.0 ~ 1.0)
        const ratio = (absVal - dz) / dz;
        // S자 곡선 이징 (부드럽게 출발해서 100% 원본 궤도에 안착)
        const smoothRatio = ratio * ratio * (3 - 2 * ratio);
        return Math.sign(val) * (absVal * smoothRatio);
    }
    
    // 3. 고속 구간: 데드존 간섭 완전 해제! 
    // 100% 원본 속도 반환 (각도 증발 완벽 방지 = 빢빢함 제로)
    return val;
}
// [신규 추가] 소스 코드(0,1,2,3,4)에 따라 센서 값을 읽어오고 데드존까지 처리해주는 통합 함수
// [수정본] 인자로 gyroValues와 bias를 직접 넘겨받습니다.
// 숫자/문자 타입 에러를 방지하기 위해 String() 처리도 추가했습니다.
// [신규 추가] 소스 코드(0,1,2,3,4)에 따라 센서 값을 읽어오고 데드존까지 처리해주는 통합 함수
function getProcessedAxisValue(srcStr, currentGyro, currentBias) {
    const src = String(srcStr); 
    const gScale = CONFIG.GYRO_HALF_SCALE ? 0.5 : 1.0;

    // 💡 [단위 픽스] UI의 1.0을 1.0 deg/s로 정확히 일치시키기 위해 RAD_TO_DEG 로 나눕니다.
    // 3: Yaw + Roll
    if (src === "3") {
        let dzYaw = (CONFIG.DEADZONES ? CONFIG.DEADZONES[1] : 0) / RAD_TO_DEG;
        let dzRoll = (CONFIG.DEADZONES ? CONFIG.DEADZONES[2] : 0) / RAD_TO_DEG;
        let valYaw = applyGyroDeadzone((currentGyro[1] - currentBias[1]) * gScale, dzYaw);
        let valRoll = applyGyroDeadzone((currentGyro[2] - currentBias[2]) * gScale, dzRoll);
        return valYaw + valRoll;
    }
    // 4: Yaw + Inverted Roll
    else if (src === "4") {
        let dzYaw = (CONFIG.DEADZONES ? CONFIG.DEADZONES[1] : 0) / RAD_TO_DEG;
        let dzRoll = (CONFIG.DEADZONES ? CONFIG.DEADZONES[2] : 0) / RAD_TO_DEG;
        let valYaw = applyGyroDeadzone((currentGyro[1] - currentBias[1]) * gScale, dzYaw);
        let valRoll = applyGyroDeadzone((currentGyro[2] - currentBias[2]) * gScale, dzRoll);
        return valYaw - valRoll;
    }
    // 0, 1, 2: 단일 축 
    else {
        let idx = parseInt(src || "0");
        let dz = (CONFIG.DEADZONES ? CONFIG.DEADZONES[idx] : 0) / RAD_TO_DEG;
        let val = (currentGyro[idx] - currentBias[idx]) * gScale;
        return applyGyroDeadzone(val, dz);
    }
}

// 🟢 [상태 변수] 엔벨로프 및 네이티브 럼블 블렌드 캐시
let stage1 = 0;
let stage2 = 0;
let envLow = 0.0;     // 좌측 모터 감속 엔벨로프
let envHigh = 0.0;    // 우측 모터 감속 엔벨로프
let lastSentLow = -1;
let lastSentHigh = -1;
let lastRumbleSendTime = 0; // 🟢 지속 진동 끊김 방지용 리프레시 타이머

// 🟢 게임 네이티브 럼블(동글 0x56 패킷 및 가상패드 진동) 캐시
let nativeRumbleLow = 0;
let nativeRumbleHigh = 0;
let nativeRumbleUntil = 0;
let lastWasapiRetryTime = 0;
let currentWasapiPid = 0;
let lastAutoPidCheck = 0;
let lastAutoAttemptedPid = 0;
let isWasapiSwitching = false;

function getForegroundPid() {
    if (!GetForegroundWindow || !GetWindowThreadProcessId) return 0;
    try {
        const hwnd = GetForegroundWindow();
        if (!hwnd) return 0;
        const pidOut = [0];
        GetWindowThreadProcessId(hwnd, pidOut);
        return pidOut[0] || 0;
    } catch (e) { return 0; }
}

function initWasapiTarget(pid = 0) {
    if (!wasapiAvailable || !Loopback_Init) return false;
    if (isWasapiRunning && Loopback_Stop) {
        try { Loopback_Stop(); } catch (e) {}
        isWasapiRunning = false;
    }
    const targetPid = Number(pid) || 0;
    const sr = (targetPid > 0 && Loopback_InitProcess) ? Loopback_InitProcess(targetPid) : Loopback_Init();
    if (sr > 0) {
        isWasapiRunning = true;
        currentWasapiPid = targetPid;
        console.log(`🔊 [WASAPI] 캡처 시작 (${targetPid > 0 ? 'PID:' + targetPid : '시스템 전체'}, ${sr}Hz)`);
        return true;
    }
    if (targetPid > 0) {
        const srFallback = Loopback_Init();
        if (srFallback > 0) {
            isWasapiRunning = true;
            currentWasapiPid = 0;
            return true;
        }
    }
    return false;
}

function applyHapticCaptureTarget() {
    const targetDevice = (CONFIG.HAPTIC_DEVICE && CONFIG.HAPTIC_DEVICE !== "") ? CONFIG.HAPTIC_DEVICE : "WASAPI";
    if (targetDevice !== "WASAPI" || !wasapiAvailable) return;
    if (isWasapiSwitching) {
        setTimeout(applyHapticCaptureTarget, 100);
        return;
    }
    lastAutoAttemptedPid = 0;
    const tgt = CONFIG.HAPTIC_CAPTURE_TARGET || "ALL";
    if (tgt === "ALL") {
        initWasapiTarget(0);
    } else if (tgt === "AUTO") {
        const fg = getForegroundPid();
        initWasapiTarget((fg > 0 && fg !== process.pid) ? fg : 0);
    } else if (tgt.startsWith("PID:")) {
        const p = parseInt(tgt.slice(4), 10) || 0;
        initWasapiTarget(p);
    }
}

function initWasapiTargetAsync(pid = 0) {
    if (!wasapiAvailable || !Loopback_InitProcess || isWasapiSwitching) return;
    isWasapiSwitching = true;
    const targetPid = Number(pid) || 0;
    Loopback_InitProcess.async(targetPid, (err, sr) => {
        isWasapiSwitching = false;
        if (!err && sr > 0) {
            isWasapiRunning = true;
            currentWasapiPid = targetPid;
            console.log(`🔊 [WASAPI] 캡처 전환 (${targetPid > 0 ? 'PID:' + targetPid : '시스템 전체'}, ${sr}Hz)`);
        } else if (targetPid > 0) {
            initWasapiTarget(0);
        }
    });
}

ipcMain.handle('get-audio-processes', () => {
    return new Promise((resolve) => {
        const cmd = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-Process | Where-Object { $_.MainWindowTitle -ne '' -and $_.Id -ne ${process.pid} } | Select-Object Id, ProcessName, MainWindowTitle | ConvertTo-Json -Compress`;
        execFile('powershell.exe', ['-NoProfile', '-Command', cmd], { windowsHide: true, encoding: 'utf8', timeout: 3000 }, (err, stdout) => {
            if (err || !stdout || !stdout.trim()) return resolve([]);
            try {
                const parsed = JSON.parse(stdout.trim());
                const arr = Array.isArray(parsed) ? parsed : [parsed];
                resolve(arr.map(x => ({
                    pid: x.Id,
                    name: x.ProcessName,
                    title: x.MainWindowTitle
                })));
            } catch (e) { resolve([]); }
        });
    });
});


function updateHaptic(hapticDt = 1.0) {
    const isEngineActive = (currentAppMode === 'PAD' || currentAppMode === 'VIRTUAL' || currentAppMode === 'ARCADE');

    // 🟢 홈 화면, 마우스 탭, 또는 캘리브레이션 중에는 모터 즉시 정지 및 오디오 버퍼만 비움
    if (!controller || !isEngineActive || isCaling) {
        if (isWasapiRunning && Loopback_Read) Loopback_Read(wasapiAudioBuffer, 2048);
        else if (audioDevice > 0) SDL_DequeueAudio(audioDevice, audioBuffer, audioBuffer.length);

        envLow = 0.0; envHigh = 0.0; stage1 = 0; stage2 = 0;
        rumbleActivePeak = 0.0;
        if (lastSentLow !== 0 || lastSentHigh !== 0) {
            if (controller) {
                try { SDL_GameControllerRumble(controller, 0, 0, 0); } catch (e) {}
            }
            lastSentLow = 0; lastSentHigh = 0;
        }
        return;
    }

    let peakEnergy = 0;
    let peakTreble = 0;
    const shouldProcessAudio = Boolean(CONFIG.HAPTIC_ENABLE);

    // 🟢 [완벽 분리] 저음/고음 전용 독립 Gain 및 Threshold 바인딩 (하위 호환 유지)
    const lowGain = CONFIG.HAPTIC_LOW_GAIN ?? CONFIG.HAPTIC_GAIN ?? 1.0;
    const highGain = CONFIG.HAPTIC_HIGH_GAIN ?? CONFIG.HAPTIC_GAIN ?? 1.0;
    const lowTh = CONFIG.HAPTIC_LOW_TH ?? CONFIG.HAPTIC_THRESHOLD ?? 0.35;
    const highTh = CONFIG.HAPTIC_HIGH_TH ?? 0.25;

    const multiplier = CONFIG.HAPTIC_MULTIPLIER ?? 1500;
    const s1 = CONFIG.HAPTIC_S1 ?? 0.08;
    const s2 = CONFIG.HAPTIC_S2 ?? 0.08;
    const baseDuration = CONFIG.HAPTIC_DURATION ?? 25;

    // 🟢 0. [AUTO 모드] 500ms 주기로 활성 창 PID 비동기 추적 (1000Hz 루프 멈춤 0ms)
    if (shouldProcessAudio && isWasapiRunning && !isWasapiSwitching && CONFIG.HAPTIC_CAPTURE_TARGET === 'AUTO') {
        const nowAuto = Date.now();
        if (nowAuto - lastAutoPidCheck >= 500) {
            lastAutoPidCheck = nowAuto;
            const fgPid = getForegroundPid();
            if (fgPid > 0 && fgPid !== process.pid && fgPid !== currentWasapiPid && fgPid !== lastAutoAttemptedPid) {
                lastAutoAttemptedPid = fgPid;
                initWasapiTargetAsync(fgPid);
            }
        }
    }

    // 🟢 1. [상시 큐 드레인 및 샘플 분석] WASAPI 우선, SDL 폴백
    if (isWasapiRunning && !isWasapiSwitching && Loopback_Read) {
        const samplesRead = Loopback_Read(wasapiAudioBuffer, 2048);
        if (samplesRead < 0) {
            const nowRetry = Date.now();
            if (nowRetry - lastWasapiRetryTime > 1500) {
                lastWasapiRetryTime = nowRetry;
                initWasapiTarget(currentWasapiPid);
            }
        } else if (shouldProcessAudio && samplesRead > 0) {
            for (let i = 0; i < samplesRead; i++) {
                const currentSample = wasapiFloatView[i];

                stage1 = stage1 + s1 * (currentSample - stage1);
                stage2 = stage2 + s2 * (stage1 - stage2);

                const bass = stage2;
                const treble = currentSample - stage2;

                const energy = Math.abs(bass);
                const sharp = Math.abs(treble);

                if (energy > peakEnergy) peakEnergy = energy;
                if (sharp > peakTreble) peakTreble = sharp;
            }
        }
    } else if (audioDevice > 0) {
        const bytesRead = SDL_DequeueAudio(audioDevice, audioBuffer, audioBuffer.length);
        if (shouldProcessAudio && bytesRead > 0) {
            for (let i = 0; i < bytesRead; i += 4) {
                const left = audioBuffer.readInt16LE(i) / 32768.0;
                const right = audioBuffer.readInt16LE(i + 2) / 32768.0;
                const currentSample = (left + right) / 2.0;

                stage1 = stage1 + s1 * (currentSample - stage1);
                stage2 = stage2 + s2 * (stage1 - stage2);

                const bass = stage2;
                const treble = currentSample - stage2;

                const energy = Math.abs(bass);
                const sharp = Math.abs(treble);

                if (energy > peakEnergy) peakEnergy = energy;
                if (sharp > peakTreble) peakTreble = sharp;
            }
        }
    }

    let audioMagLow = 0;
    let audioMagHigh = 0;

    if (shouldProcessAudio) {
        let targetLow = 0.0;
        let targetHigh = 0.0;
        const masterScale = multiplier / 1000.0;

        if (peakEnergy > lowTh) {
            const normLow = (peakEnergy - lowTh) / Math.max(0.05, 1.0 - lowTh);
            targetLow = Math.min(1.0, Math.pow(normLow, 0.8) * lowGain * masterScale);
        }
        if (peakTreble > highTh) {
            const normHigh = (peakTreble - highTh) / Math.max(0.05, 1.0 - highTh);
            targetHigh = Math.min(1.0, Math.pow(normHigh, 0.8) * highGain * masterScale);
        }

        const lowDecay = Math.pow(0.92, hapticDt);
        const highDecay = Math.pow(0.85, hapticDt);

        if (targetLow > envLow) envLow = targetLow;
        else envLow *= lowDecay;

        if (targetHigh > envHigh) envHigh = targetHigh;
        else envHigh *= highDecay;

        if (envLow < 0.005) envLow = 0.0;
        if (envHigh < 0.005) envHigh = 0.0;

        audioMagLow = Math.floor(envLow * 65535);
        audioMagHigh = Math.floor(envHigh * 65535);
    } else {
        envLow = 0.0;
        envHigh = 0.0;
        stage1 = 0;
        stage2 = 0;
    }

    // 🟢 4. [네이티브 럼블 & VIIPER Full 4ch 오디오 햅틱 처리]
    const now = Date.now();
    let currentNativeLow = 0;
    let currentNativeHigh = 0;

    if (now < nativeRumbleUntil) {
        currentNativeLow = nativeRumbleLow;
        currentNativeHigh = nativeRumbleHigh;
    } else {
        nativeRumbleLow = 0;
        nativeRumbleHigh = 0;
    }

    let wiredNativeAudioActive = false;
    let wiredAudioPeakNorm = 0.0;
    if (viiDsHandle && DSHaptic_ReadState) {
        DSHaptic_ReadState(dsHapticStateBuf);
        const wiredActive = dsHapticIntView[0];
        const peakL = dsHapticIntView[1]; // ch2 좌 햅틱 (0~32768)
        const peakR = dsHapticIntView[2]; // ch3 우 햅틱 (0~32768)
        const pktCount = dsHapticIntView[3];
        if (wiredActive === 1) {
            wiredAudioPeakNorm = Math.min(1.0, Math.max(peakL, peakR) / 32768.0);
        }

        if (!loggedFirstAudioOut && (peakL > 200 || peakR > 200)) {
            loggedFirstAudioOut = true;
            writeViiperLog(`[VIIPER-AUDIO-OUT] 게임 4ch 오디오 햅틱 파형 최초 수신! wired=${wiredActive}, peakL=${peakL}, peakR=${peakR}`);
        }

        if (wiredActive === 1) {
            // 유선: 실제 햅틱 파형(ch2/ch3)이 들어올 때만 500ms간 HID 럼블 간섭 차단
            if (peakL > 200 || peakR > 200) wiredAudioHapticUntil = now + 500;
            wiredNativeAudioActive = (now < wiredAudioHapticUntil);
            dsAudioEnvL = 0.0;
            dsAudioEnvR = 0.0;
        } else {
            // 무선(BT): 배경음 없는 순수 ch2/ch3 햅틱 파형만 좌/우 모터로 변환
            const btTh = Number(CONFIG.DS_BT_HAPTIC_TH ?? 300);
            const btGain = Number(CONFIG.DS_BT_HAPTIC_GAIN ?? 1.8);
            const normL = peakL > btTh ? Math.min(1.0, (peakL / 32768.0) * btGain) : 0.0;
            const normR = peakR > btTh ? Math.min(1.0, (peakR / 32768.0) * btGain) : 0.0;
            const decay = Math.pow(0.88, hapticDt);
            dsAudioEnvL = (normL > dsAudioEnvL) ? normL : (dsAudioEnvL * decay);
            dsAudioEnvR = (normR > dsAudioEnvR) ? normR : (dsAudioEnvR * decay);
            if (dsAudioEnvL < 0.01) dsAudioEnvL = 0.0;
            if (dsAudioEnvR < 0.01) dsAudioEnvR = 0.0;

            currentNativeLow = Math.max(currentNativeLow, Math.floor(dsAudioEnvL * 65535));
            currentNativeHigh = Math.max(currentNativeHigh, Math.floor(dsAudioEnvR * 65535));
        }
    }

    // 유선 네이티브 4ch 오디오 햅틱 활성 중 + WASAPI EQ OFF 시 HID 럼블 전송 생략 (보이스코일 보호)
    if (wiredNativeAudioActive && !shouldProcessAudio) {
        rumbleActivePeak = wiredAudioPeakNorm;
        return;
    }

    let magLow = 0, magHigh = 0;
    let effAudioLow = audioMagLow, effAudioHigh = audioMagHigh;
    if (shouldProcessAudio) {
        if (CONFIG.HAPTIC_BLEND_GAME_RUMBLE !== false) {
            // [모드 1] 햅틱 ON + 게임 네이티브 진동 동시 합성 (네이티브 발생 시 오디오 햅틱 자동 덕킹)
            const duckPct = Math.max(0, Math.min(100, Number(CONFIG.HAPTIC_NATIVE_DUCK ?? 60)));
            const hasNative = (currentNativeLow > 1000 || currentNativeHigh > 1000);
            const audioDuckMult = hasNative ? (1.0 - duckPct / 100.0) : 1.0;

            effAudioLow = Math.floor(audioMagLow * audioDuckMult);
            effAudioHigh = Math.floor(audioMagHigh * audioDuckMult);
            magLow = Math.min(65535, Math.max(effAudioLow, currentNativeLow));
            magHigh = Math.min(65535, Math.max(effAudioHigh, currentNativeHigh));
        } else {
            // [모드 2] 햅틱 ON + 게임 네이티브 진동 제외 (Haptic Only)
            magLow = audioMagLow;
            magHigh = audioMagHigh;
        }
    } else {
        // [모드 3] 햅틱 OFF: 순수 게임 네이티브 진동 100% 바이패스
        effAudioLow = 0; effAudioHigh = 0;
        magLow = currentNativeLow;
        magHigh = currentNativeHigh;
    }
    rumbleActivePeak = Math.min(1.0, Math.max(wiredAudioPeakNorm, Math.max(magLow, magHigh) / 65535.0));

    // 🟢 5. 모터 제어 명령 발송 (변화량이 크거나, 지속 진동 시 20ms마다 리프레시하여 끊김 방지)
    if (magLow > 1000 || magHigh > 1000) {
        if (
            Math.abs(magLow - lastSentLow) > 1000 ||
            Math.abs(magHigh - lastSentHigh) > 1000 ||
            (now - lastRumbleSendTime > 20)
        ) {
            let dynamicDuration = baseDuration;
            if (currentNativeLow > effAudioLow || currentNativeHigh > effAudioHigh) {
                // 인게임 네이티브 진동이 주도할 때는 최소 100ms 지속시간 보장
                dynamicDuration = Math.max(baseDuration, 100);
            } else if (magLow > magHigh) {
                dynamicDuration = baseDuration + Math.floor(envLow * 40);
            } else {
                dynamicDuration = Math.min(baseDuration, 15) + Math.floor(envHigh * 10);
            }

            SDL_GameControllerRumble(controller, magLow, magHigh, dynamicDuration);
            lastSentLow = magLow;
            lastSentHigh = magHigh;
            lastRumbleSendTime = now;
        }
    } else {
        if (lastSentLow !== 0 || lastSentHigh !== 0) {
            SDL_GameControllerRumble(controller, 0, 0, 0);
            lastSentLow = 0;
            lastSentHigh = 0;
        }
    }

    // 🟢 햅틱 실시간 오실로스코프 UI 전송 (약 60Hz 스로틀링)
    // 🟢 햅틱 실시간 오실로스코프 UI 전송 (창 상태별 가변 스로틀링)
    const hapticUiInt = getUiIpcInterval();
    if (shouldProcessAudio && hapticUiInt !== Infinity) {
        const nowMs = performance.now();
        if (nowMs - lastHapticIpcSend > hapticUiInt) {
            mainWindow.webContents.send('haptic-meter', {
                low: peakEnergy,
                high: peakTreble,
                envLow: envLow,
                envHigh: envHigh
            });
            lastHapticIpcSend = nowMs;
        }
    }
}

// 다른 sdl2.func 선언들과 같은 위치에 추가하세요
const SDL_GameControllerName = sdl2.func('const char* SDL_GameControllerName(void* gamecontroller)');
const SDL_GameControllerNameForIndex = sdl2.func('const char* SDL_GameControllerNameForIndex(int joystick_index)');
const SDL_Init = sdl2.func('int SDL_Init(uint32 flags)');
const SDL_SetHint = sdl2.func('int SDL_SetHint(const char* name, const char* value)');
const SDL_GameControllerOpen = sdl2.func('void* SDL_GameControllerOpen(int device_index)');
const SDL_GameControllerSetSensorEnabled = sdl2.func('int SDL_GameControllerSetSensorEnabled(void* controller, int sensor, int enabled)');
const SDL_GameControllerGetSensorData = sdl2.func('int SDL_GameControllerGetSensorData(void* controller, int sensor, _Out_ float* data, int num_values)');
const SDL_GameControllerGetTouchpadFinger = sdl2.func('int SDL_GameControllerGetTouchpadFinger(void* controller, int touchpad, int finger, uint8* state, float* x, float* y, float* pressure)');
const SDL_GameControllerUpdate = sdl2.func('void SDL_GameControllerUpdate()');
const SDL_GameControllerGetAxis = sdl2.func('int16 SDL_GameControllerGetAxis(void* controller, int axis)');
const SDL_GameControllerGetButton = sdl2.func('uint8 SDL_GameControllerGetButton(void* controller, int button)');
const SDL_GameControllerGetAttached = sdl2.func('int SDL_GameControllerGetAttached(void* controller)');
const SDL_GameControllerClose = sdl2.func('void SDL_GameControllerClose(void* gamecontroller)');
const SDL_NumJoysticks = sdl2.func('int SDL_NumJoysticks()');
let SDL_GameControllerPath = null;
let SDL_GameControllerGetVendor = null;
let SDL_GameControllerGetProduct = null;
try {
    SDL_GameControllerPath = sdl2.func('const char* SDL_GameControllerPath(void* gamecontroller)');
    SDL_GameControllerGetVendor = sdl2.func('uint16 SDL_GameControllerGetVendor(void* gamecontroller)');
    SDL_GameControllerGetProduct = sdl2.func('uint16 SDL_GameControllerGetProduct(void* gamecontroller)');
} catch (e) {
    console.warn("⚠️ [SDL2] Controller Path/VID/PID API 미지원:", e.message);
}

// ==========================================
// 🟢 [HidHide] 자동 앱 예외 등록 · 타겟 컨트롤러 동적 숨김/원복 매니저
// ==========================================
let hidHideQueue = Promise.resolve();
let hidHideOwnedIds = new Set();
let hidHideAdminCached = null;
let hidHideStatus = {
    installed: false,
    isAdmin: false,
    state: 'NOT_INSTALLED', // NOT_INSTALLED | NEED_ADMIN | CLIENT_OPEN | STANDBY | CLOAKED | NO_TARGET | ERROR
    hiddenCount: 0,
    detail: ''
};

function findHidHideCliPath() {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const candidates = [
        path.join(pf, 'Nefarius Software Solutions', 'HidHide', 'x64', 'HidHideCLI.exe'),
        path.join(pf, 'Nefarius Software Solutions e.U.', 'HidHide', 'x64', 'HidHideCLI.exe'),
        'C:\\Program Files\\Nefarius Software Solutions\\HidHide\\x64\\HidHideCLI.exe'
    ];
    for (const p of candidates) {
        if (fs.existsSync(p)) return p;
    }
    return null;
}

function isRunningAsAdmin() {
    if (hidHideAdminCached !== null) return hidHideAdminCached;
    try {
        execFileSync('net', ['session'], { windowsHide: true, stdio: 'ignore', timeout: 1500 });
        hidHideAdminCached = true;
    } catch (e) {
        hidHideAdminCached = false;
    }
    return hidHideAdminCached;
}

function isHidHideClientRunning() {
    try {
        const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq HidHideClient.exe', '/NH'], {
            windowsHide: true, encoding: 'utf8', timeout: 1500
        });
        return /HidHideClient\.exe/i.test(out || '');
    } catch (e) {
        return false;
    }
}

function broadcastHidHideStatus() {
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('hidhide-status', hidHideStatus);
    }
}

function runHidHideCliSync(args) {
    const cli = findHidHideCliPath();
    if (!cli) return { ok: false, code: 'NOT_INSTALLED', out: '', err: '' };
    try {
        const out = execFileSync(cli, args, {
            windowsHide: true,
            encoding: 'utf8',
            input: '',
            timeout: 2500
        });
        return { ok: true, code: 'OK', out: out || '', err: '' };
    } catch (e) {
        const msg = `${e.stdout || ''} ${e.stderr || ''} ${e.message || ''}`;
        if (/0x0005|Access is denied|액세스가 거부/i.test(msg)) {
            const clientOpen = isHidHideClientRunning();
            return { ok: false, code: clientOpen ? 'CLIENT_OPEN' : (isRunningAsAdmin() ? 'CLIENT_OPEN' : 'NEED_ADMIN'), out: '', err: msg.trim() };
        }
        return { ok: false, code: 'ERROR', out: e.stdout || '', err: msg.trim() };
    }
}

function runHidHideCliAsync(args) {
    return new Promise((resolve) => {
        const cli = findHidHideCliPath();
        if (!cli) return resolve({ ok: false, code: 'NOT_INSTALLED', out: '', err: '' });
        const child = execFile(cli, args, { windowsHide: true, encoding: 'utf8', timeout: 4000 }, (err, stdout, stderr) => {
            if (!err) return resolve({ ok: true, code: 'OK', out: stdout || '', err: stderr || '' });
            const msg = `${err.killed ? '[TIMEOUT] ' : ''}${stdout || ''} ${stderr || ''} ${err.message || ''}`;
            if (/0x0005|Access is denied|액세스가 거부/i.test(msg)) {
                const clientOpen = isHidHideClientRunning();
                return resolve({ ok: false, code: clientOpen ? 'CLIENT_OPEN' : (isRunningAsAdmin() ? 'CLIENT_OPEN' : 'NEED_ADMIN'), out: '', err: msg.trim() });
            }
            resolve({ ok: false, code: 'ERROR', out: stdout || '', err: msg.trim() });
        });
        // 🟢 핵심: stdin을 즉시 닫아(EOF) HidHideCLI 스크립트 모드 무한 대기 차단
        if (child && child.stdin) {
            try { child.stdin.end(); } catch (e) {}
        }
    });
}


function enqueueHidHide(taskFn) {
    hidHideQueue = hidHideQueue.then(taskFn).catch((e) => {
        writeViiperLog(`⚠️ [HidHide] 큐 예외: ${e.message}`);
    });
    return hidHideQueue;
}

// SDL 경로(\\?\hid#...#{guid}) -> Windows Device Instance Path(HID\...) 변환 (USB & BT 모두 대응)
function sdlPathToInstanceId(sdlPath) {
    if (!sdlPath || typeof sdlPath !== 'string') return null;
    let p = sdlPath.trim();
    if (p.startsWith('\\\\?\\')) p = p.slice(4);
    const guidIdx = p.lastIndexOf('#{');
    if (guidIdx > 0) p = p.slice(0, guidIdx);
    if (!p.toUpperCase().startsWith('HID#')) return null;
    return p.replace(/#/g, '\\').toUpperCase();
}

function parseHidHideGamingJson(raw) {
    const found = [];
    if (!raw) return found;
    const startIdx = raw.search(/[\[\{]/);
    if (startIdx < 0) return found;
    let parsed;
    try {
        parsed = JSON.parse(raw.slice(startIdx));
    } catch (e) {
        return found;
    }
    const walk = (node, parentContainer) => {
        if (!node) return;
        if (Array.isArray(node)) {
            for (const item of node) walk(item, parentContainer);
            return;
        }
        if (typeof node === 'object') {
            const container = node.baseContainerDeviceInstancePath || parentContainer || '';
            if (typeof node.deviceInstancePath === 'string' && node.deviceInstancePath.length > 0) {
                found.push({
                    deviceInstancePath: node.deviceInstancePath,
                    baseContainerDeviceInstancePath: container,
                    present: node.present !== false,
                    friendlyName: node.friendlyName || node.product || ''
                });
            }
            for (const k of Object.keys(node)) {
                if (typeof node[k] === 'object') walk(node[k], container);
            }
        }
    };
    walk(parsed, '');
    return found;
}

function isVirtualControllerEntry(entry) {
    const combined = `${entry.deviceInstancePath || ''} ${entry.baseContainerDeviceInstancePath || ''} ${entry.friendlyName || ''}`.toUpperCase();
    return combined.includes('USBIP') || combined.includes('VIIPER') || combined.includes('VIGEM') || combined.startsWith('ROOT\\');
}

async function resolveTargetHidHideIds() {
    if (!controller || SDL_GameControllerGetAttached(controller) === 0) return { ok: true, ids: [] };

    const rawPath = SDL_GameControllerPath ? SDL_GameControllerPath(controller) : null;
    const targetInstId = sdlPathToInstanceId(rawPath);
    const vid = SDL_GameControllerGetVendor ? SDL_GameControllerGetVendor(controller) : 0;
    const pid = SDL_GameControllerGetProduct ? SDL_GameControllerGetProduct(controller) : 0;

    const listRes = await runHidHideCliAsync(['--dev-gaming']);
    if (!listRes.ok) return { ok: false, code: listRes.code, err: listRes.err, ids: [] };

    const allDevices = parseHidHideGamingJson(listRes.out).filter(d => d.present && !isVirtualControllerEntry(d));
    const matched = new Set();

    // 1순위: SDL 경로와 100% 일치하는 장치 (+ 동일 물리 컨테이너의 게이밍 HID 인터페이스)
    if (targetInstId) {
        const exact = allDevices.find(d => d.deviceInstancePath.toUpperCase() === targetInstId);
        if (exact) {
            matched.add(exact.deviceInstancePath);
            if (exact.baseContainerDeviceInstancePath) {
                const cUp = exact.baseContainerDeviceInstancePath.toUpperCase();
                for (const d of allDevices) {
                    if (d.baseContainerDeviceInstancePath && d.baseContainerDeviceInstancePath.toUpperCase() === cUp) {
                        matched.add(d.deviceInstancePath);
                    }
                }
            }
        } else {
            // --dev-gaming 목록에 안 잡히는 특수 패드도 SDL이 준 정확한 HID 인스턴스 ID로 직접 숨김
            matched.add(targetInstId);
        }
    }

    // 2순위(폴백): SDL 경로가 xinput# 등으로 온 경우 VID+PID 매칭 (가상 패드 제외됨)
    if (matched.size === 0 && vid > 0 && pid > 0) {
        const vHex = vid.toString(16).toUpperCase().padStart(4, '0');
        const pHex = pid.toString(16).toUpperCase().padStart(4, '0');
        for (const d of allDevices) {
            const up = d.deviceInstancePath.toUpperCase();
            const vidMatch = up.includes(`VID_${vHex}`) || up.includes(`VID&0002${vHex}`) || up.includes(`VID&0001${vHex}`);
            const pidMatch = up.includes(`PID_${pHex}`) || up.includes(`PID&${pHex}`);
            if (vidMatch && pidMatch) {
                matched.add(d.deviceInstancePath);
            }
        }
    }

    return { ok: true, ids: Array.from(matched) };
}

function hidHideRegisterAppBoot() {
    const cli = findHidHideCliPath();
    const admin = isRunningAsAdmin();
    hidHideStatus.installed = !!cli;
    hidHideStatus.isAdmin = admin;

    if (!cli) {
        hidHideStatus.state = 'NOT_INSTALLED';
        hidHideStatus.detail = '';
        broadcastHidHideStatus();
        return;
    }

    const isPersistent = (CONFIG.HIDHIDE_ENABLE === true && CONFIG.HIDHIDE_MODE === 'PERSISTENT');

    // 1. Instant 모드일 때만 이전 비정상 종료 잔여 숨김 원복 (Persistent는 유지)
    if (Array.isArray(CONFIG._HIDHIDE_OWNED) && CONFIG._HIDHIDE_OWNED.length > 0) {
        if (isPersistent) {
            for (const id of CONFIG._HIDHIDE_OWNED) hidHideOwnedIds.add(id);
        } else {
            for (const id of CONFIG._HIDHIDE_OWNED) {
                runHidHideCliSync(['--dev-unhide', id]);
            }
            CONFIG._HIDHIDE_OWNED = [];
            saveSettings(true);
        }
    }

    // 2. 안타티카 실행 파일 자동 예외 등록 + 화이트리스트(--inv-off) 보장
    enqueueHidHide(async () => {
        const r1 = await runHidHideCliAsync(['--app-reg', process.execPath]);
        if (!r1.ok) {
            hidHideStatus.state = r1.code;
            hidHideStatus.detail = r1.err;
            writeViiperLog(`⚠️ [HidHide] 앱 자동 등록 실패 (${r1.code}): ${r1.err}`);
            broadcastHidHideStatus();
            return;
        }
        await runHidHideCliAsync(['--inv-off']);
        if (isPersistent && hidHideOwnedIds.size > 0) {
            hidHideStatus.state = 'CLOAKED';
            hidHideStatus.hiddenCount = hidHideOwnedIds.size;
            hidHideStatus.detail = Array.from(hidHideOwnedIds)[0];
        } else {
            hidHideStatus.state = 'STANDBY';
            hidHideStatus.hiddenCount = 0;
            hidHideStatus.detail = process.execPath;
        }
        writeViiperLog(`🛡️ [HidHide] 앱 자동 예외 등록 완료: ${process.execPath}`);
        broadcastHidHideStatus();
    });
}

function hidHideApplyTarget() {
    const cli = findHidHideCliPath();
    hidHideStatus.installed = !!cli;
    hidHideStatus.isAdmin = isRunningAsAdmin();

    if (!cli) {
        hidHideStatus.state = 'NOT_INSTALLED';
        broadcastHidHideStatus();
        return;
    }
    if (!CONFIG.HIDHIDE_ENABLE || (currentAppMode !== 'PAD' && currentAppMode !== 'VIRTUAL' && currentAppMode !== 'ARCADE')) {
        hidHideReleaseAll(false);
        return;
    }

    enqueueHidHide(async () => {
        if (!CONFIG.HIDHIDE_ENABLE || (currentAppMode !== 'PAD' && currentAppMode !== 'VIRTUAL' && currentAppMode !== 'ARCADE')) return;

        // 1. 앱 예외 등록 & 역화이트리스트 보장 (자신 차단 방지)
        const regRes = await runHidHideCliAsync(['--app-reg', process.execPath]);
        if (!regRes.ok) {
            hidHideStatus.state = regRes.code;
            hidHideStatus.detail = regRes.err;
            writeViiperLog(`⚠️ [HidHide] 예외 등록 실패 (${regRes.code}): ${regRes.err}`);
            broadcastHidHideStatus();
            return;
        }
        await runHidHideCliAsync(['--inv-off']);

        // 2. 타겟 물리 컨트롤러 ID 추출
        const resolved = await resolveTargetHidHideIds();
        if (!resolved.ok) {
            hidHideStatus.state = resolved.code;
            hidHideStatus.detail = resolved.err;
            broadcastHidHideStatus();
            return;
        }
        if (!CONFIG.HIDHIDE_ENABLE || (currentAppMode !== 'PAD' && currentAppMode !== 'VIRTUAL' && currentAppMode !== 'ARCADE')) return;
        const targetIds = resolved.ids;

        // 3. 기존에 숨겼던 장치 중 새 타겟에 없는 것은 해제
        for (const oldId of Array.from(hidHideOwnedIds)) {
            if (!targetIds.includes(oldId)) {
                await runHidHideCliAsync(['--dev-unhide', oldId]);
                hidHideOwnedIds.delete(oldId);
            }
        }

        if (targetIds.length === 0) {
            CONFIG._HIDHIDE_OWNED = [];
            saveSettings();
            hidHideStatus.state = 'NO_TARGET';
            hidHideStatus.hiddenCount = 0;
            hidHideStatus.detail = '연결된 물리 컨트롤러 없음';
            broadcastHidHideStatus();
            return;
        }

        // 4. 타겟 컨트롤러 숨김 + 클로킹 ON
        for (const id of targetIds) {
            const hRes = await runHidHideCliAsync(['--dev-hide', id]);
            if (hRes.ok) {
                hidHideOwnedIds.add(id);
                writeViiperLog(`🛡️ [HidHide] 타겟 숨김 적용: ${id}`);
            } else {
                hidHideStatus.state = hRes.code;
                hidHideStatus.detail = hRes.err;
                broadcastHidHideStatus();
                return;
            }
        }

        const cloakRes = await runHidHideCliAsync(['--cloak-on']);
        if (!cloakRes.ok) {
            hidHideStatus.state = cloakRes.code;
            hidHideStatus.detail = cloakRes.err;
            broadcastHidHideStatus();
            return;
        }

        CONFIG._HIDHIDE_OWNED = Array.from(hidHideOwnedIds);
        saveSettings();

        hidHideStatus.state = 'CLOAKED';
        hidHideStatus.hiddenCount = hidHideOwnedIds.size;
        hidHideStatus.detail = targetIds[0];
        broadcastHidHideStatus();
    });
}

function hidHideReleaseAll(sync = false, force = false) {
    // 🟢 지속(PERSISTENT) 모드이고 강제 해제가 아니면 HOME/종료/끊김 시 숨김 유지
    if (!force && CONFIG.HIDHIDE_ENABLE && CONFIG.HIDHIDE_MODE === 'PERSISTENT') {
        return;
    }

    const cli = findHidHideCliPath();
    hidHideStatus.installed = !!cli;
    hidHideStatus.isAdmin = isRunningAsAdmin();

    if (!cli) {
        hidHideOwnedIds.clear();
        CONFIG._HIDHIDE_OWNED = [];
        hidHideStatus.state = 'NOT_INSTALLED';
        hidHideStatus.hiddenCount = 0;
        broadcastHidHideStatus();
        return;
    }

    if (sync) {
        const toUnhide = new Set([
            ...Array.from(hidHideOwnedIds),
            ...(Array.isArray(CONFIG._HIDHIDE_OWNED) ? CONFIG._HIDHIDE_OWNED : [])
        ]);
        hidHideOwnedIds.clear();
        CONFIG._HIDHIDE_OWNED = [];
        if (toUnhide.size === 0) return;
        for (const id of toUnhide) {
            const res = runHidHideCliSync(['--dev-unhide', id]);
            writeViiperLog(`🔓 [HidHide] 동기 숨김 해제 (${res.code}): ${id}`);
        }
        saveSettings(true);
        hidHideStatus.state = 'STANDBY';
        hidHideStatus.hiddenCount = 0;
        return;
    }

    enqueueHidHide(async () => {
        const toUnhide = new Set([
            ...Array.from(hidHideOwnedIds),
            ...(Array.isArray(CONFIG._HIDHIDE_OWNED) ? CONFIG._HIDHIDE_OWNED : [])
        ]);
        hidHideOwnedIds.clear();
        CONFIG._HIDHIDE_OWNED = [];

        if (toUnhide.size === 0) {
            if (hidHideStatus.state === 'CLOAKED' || hidHideStatus.state === 'NO_TARGET') {
                hidHideStatus.state = 'STANDBY';
                hidHideStatus.hiddenCount = 0;
                broadcastHidHideStatus();
            }
            return;
        }

        for (const id of toUnhide) {
            const res = await runHidHideCliAsync(['--dev-unhide', id]);
            writeViiperLog(`🔓 [HidHide] 숨김 해제 (${res.code}): ${id}`);
            if (!res.ok) {
                hidHideStatus.state = res.code;
                hidHideStatus.detail = res.err;
                broadcastHidHideStatus();
                return;
            }
        }
        saveSettings();
        hidHideStatus.state = 'STANDBY';
        hidHideStatus.hiddenCount = 0;
        broadcastHidHideStatus();
    });
}

ipcMain.handle('get-hidhide-status', () => {
    const cli = findHidHideCliPath();
    hidHideStatus.installed = !!cli;
    hidHideStatus.isAdmin = isRunningAsAdmin();
    if (!cli) hidHideStatus.state = 'NOT_INSTALLED';
    return hidHideStatus;
});

ipcMain.on('hidhide-recheck', () => {
    hidHideAdminCached = null;
    if (CONFIG.HIDHIDE_ENABLE && (currentAppMode === 'PAD' || currentAppMode === 'VIRTUAL' || currentAppMode === 'ARCADE')) {
        hidHideApplyTarget();
    } else {
        hidHideRegisterAppBoot();
    }
});
let SDL_GameControllerGetJoystick = null;
let SDL_JoystickCurrentPowerLevel = null;
try {
    SDL_GameControllerGetJoystick = sdl2.func('void* SDL_GameControllerGetJoystick(void* gamecontroller)');
    SDL_JoystickCurrentPowerLevel = sdl2.func('int SDL_JoystickCurrentPowerLevel(void* joystick)');
} catch (e) {
    console.warn("⚠️ [SDL2] 배터리 잔량 API 미지원:", e.message);
}

let lastBatteryCheck = 0;
let lastSentBatteryLevel = -99;

function broadcastBatteryLevel(force = false) {
    if (!mainWindow || mainWindow.isDestroyed()) return;

    let level = -2; // -2: 미연결 (숨김)
    if (controller && SDL_GameControllerGetAttached(controller) === 1) {
        level = -1; // -1: UNKNOWN
        if (SDL_GameControllerGetJoystick && SDL_JoystickCurrentPowerLevel) {
            try {
                const joy = SDL_GameControllerGetJoystick(controller);
                if (joy) level = SDL_JoystickCurrentPowerLevel(joy);
            } catch (e) {}
        }
    }

    if (force || level !== lastSentBatteryLevel) {
        lastSentBatteryLevel = level;
        mainWindow.webContents.send('battery-status', { level });
    }
}
// --- 여기서부터 삭제 후 아래 내용 붙여넣기 ---
const SDL_GameControllerRumble = sdl2.func('int SDL_GameControllerRumble(void* gamecontroller, uint16 low_frequency_rumble, uint16 high_frequency_rumble, uint32 duration_ms)');
let SDL_GameControllerSendEffect = null;
try {
    SDL_GameControllerSendEffect = sdl2.func('int SDL_GameControllerSendEffect(void* gamecontroller, const void* data, int size)');
} catch (e) {
    console.warn("⚠️ [SDL2] SDL_GameControllerSendEffect 미지원:", e.message);
}

function resetAdaptiveTriggers() {
    pendingR2Dirty = false;
    pendingL2Dirty = false;
    lastSentR2Buf.fill(0xFF);
    lastSentL2Buf.fill(0xFF);
    if (!hasSentTriggerEffect) return;
    hasSentTriggerEffect = false;
    if (!controller || !SDL_GameControllerSendEffect) return;
    try {
        dsEffectBuf.fill(0);
        dsEffectBuf[0] = 0x04 | 0x08; // R2 + L2
        dsEffectBuf[10] = 0x05;       // DS_TRIGGER_MODE_OFF
        dsEffectBuf[21] = 0x05;       // DS_TRIGGER_MODE_OFF
        SDL_GameControllerSendEffect(controller, dsEffectBuf, 47);
    } catch (e) {}
}

function wakeDualSenseSpeaker() {
    if (!controller || !SDL_GameControllerSendEffect) return;
    const ctrlName = (SDL_GameControllerName(controller) || "").toUpperCase();
    if (!ctrlName.includes('DUALSENSE') && !ctrlName.includes('EDGE') && !ctrlName.includes('PS5')) return;
    try {
        const spkWakeBuf = Buffer.alloc(47, 0);
        spkWakeBuf[0] = 0x10 | 0x20 | 0x80; // valid_flag0: 헤드폰/스피커 볼륨 + 오디오 컨트롤
        spkWakeBuf[1] = 0x02;               // valid_flag1: power_save_control(오디오/햅틱 뮤트 해제) 허용
        spkWakeBuf[4] = 0x50;               // volume_headphone
        spkWakeBuf[5] = 0x64;               // volume_speaker: 100 (최대 0x64)
        spkWakeBuf[7] = 0x30;               // audio_control: 내장 스피커 출력 경로 활성화
        spkWakeBuf[9] = 0x00;               // power_save_control: 스피커/햅틱 음소거 해제
        const res = SDL_GameControllerSendEffect(controller, spkWakeBuf, 47);
        writeViiperLog(`🔊 [DS-SPK] 내장 스피커 앰프 활성화 패킷 전송 (res=${res})`);
    } catch (e) {}
}

function isPhysicalDualSense() {
    if (!controller) return false;
    const n = (SDL_GameControllerName(controller) || "").toUpperCase();
    return n.includes('DUALSENSE') || n.includes('EDGE') || n.includes('PS5');
}

function buildForceTriggerBuf(mode, startPct, forcePct, outBuf) {
    outBuf.fill(0);
    const start = Math.max(0, Math.min(255, Math.round((Number(startPct ?? 20) / 100) * 255)));
    const force = Math.max(0, Math.min(255, Math.round((Number(forcePct ?? 100) / 100) * 255)));
    if (mode === 'HARD_STOP') {
        outBuf[0] = 0x01; // Continuous Resistance
        outBuf[1] = start;
        outBuf[2] = force;
    } else if (mode === 'CLICKY') {
        outBuf[0] = 0x02; // Section Resistance (짧은 턱 -> 딸깍)
        outBuf[1] = start;
        outBuf[2] = Math.min(255, start + 28);
        outBuf[3] = force;
    } else if (mode === 'VIBRATION') {
        outBuf[0] = 0x06; // Vibration Resistance
        outBuf[1] = start;
        outBuf[2] = force;
        outBuf[3] = 30;   // 30Hz 진동
    } else {
        outBuf[0] = 0x05; // OFF
    }
}

function applyForceAdaptiveTriggers(forceResend = false) {
    if (!controller || !SDL_GameControllerSendEffect || !isPhysicalDualSense()) return;
    const mL2 = CONFIG.DS_FORCE_L2_MODE || 'OFF';
    const mR2 = CONFIG.DS_FORCE_R2_MODE || 'OFF';
    if (forceResend) {
        lastSentL2Buf.fill(0xFF);
        lastSentR2Buf.fill(0xFF);
    }
    if (mL2 !== 'OFF' || forceResend) {
        buildForceTriggerBuf(mL2, CONFIG.DS_FORCE_L2_START, CONFIG.DS_FORCE_L2_FORCE, pendingL2Buf);
        pendingL2Dirty = true;
    }
    if (mR2 !== 'OFF' || forceResend) {
        buildForceTriggerBuf(mR2, CONFIG.DS_FORCE_R2_START, CONFIG.DS_FORCE_R2_FORCE, pendingR2Buf);
        pendingR2Dirty = true;
    }
    flushAdaptiveTriggers();
}

function pollViiperHidOutput() {
    if ((!viiDsHandle && !viiX360Handle) || !DSHaptic_ReadHidOutput) return;
    DSHaptic_ReadHidOutput(dsHidOutBuf);
    const flags = dsHidOutBuf[0];
    if (flags === 0) return;

    if (!loggedFirstHidOut) {
        loggedFirstHidOut = true;
        writeViiperLog(`[VIIPER-HID-OUT] C++ 직통 최초 수신! flags=0x${flags.toString(16)}, Rumble=(${dsHidOutBuf[1]},${dsHidOutBuf[2]}), TrigR2=${dsHidOutBuf[3]}, TrigL2=${dsHidOutBuf[14]}`);
    }

    if (flags & 0x01) {
        const rGain = Number(CONFIG.DS_NATIVE_RUMBLE_GAIN ?? 1.5);
        nativeRumbleLow = Math.min(65535, Math.floor(dsHidOutBuf[1] * 257 * rGain));
        nativeRumbleHigh = Math.min(65535, Math.floor(dsHidOutBuf[2] * 257 * rGain));
        nativeRumbleUntil = (nativeRumbleLow > 0 || nativeRumbleHigh > 0) ? (Date.now() + 1500) : 0;
    }
    if ((flags & 0x02) && (CONFIG.DS_FORCE_R2_MODE || 'OFF') === 'OFF' && CONFIG.DS_ADAPTIVE_TRIGGER !== false) {
        dsHidOutBuf.copy(pendingR2Buf, 0, 3, 14);
        pendingR2Dirty = true;
    }
    if ((flags & 0x04) && (CONFIG.DS_FORCE_L2_MODE || 'OFF') === 'OFF' && CONFIG.DS_ADAPTIVE_TRIGGER !== false) {
        dsHidOutBuf.copy(pendingL2Buf, 0, 14, 25);
        pendingL2Dirty = true;
    }
}

function flushAdaptiveTriggers() {
    const hasForce = (CONFIG.DS_FORCE_L2_MODE && CONFIG.DS_FORCE_L2_MODE !== 'OFF') ||
                     (CONFIG.DS_FORCE_R2_MODE && CONFIG.DS_FORCE_R2_MODE !== 'OFF');
    if (CONFIG.DS_ADAPTIVE_TRIGGER === false && !hasForce && !hasSentTriggerEffect) {
        pendingR2Dirty = false;
        pendingL2Dirty = false;
        return;
    }
    if (!controller || !SDL_GameControllerSendEffect || isCaling) return;
    if (!pendingR2Dirty && !pendingL2Dirty) return;

    let flags = 0;
    dsEffectBuf.fill(0);

    if (pendingR2Dirty) {
        pendingR2Dirty = false;
        if (!pendingR2Buf.equals(lastSentR2Buf)) {
            flags |= 0x04; // DS_OUTPUT_UPDATE1_TRIGGER_R2
            pendingR2Buf.copy(dsEffectBuf, 10);
            pendingR2Buf.copy(lastSentR2Buf, 0);
        }
    }
    if (pendingL2Dirty) {
        pendingL2Dirty = false;
        if (!pendingL2Buf.equals(lastSentL2Buf)) {
            flags |= 0x08; // DS_OUTPUT_UPDATE1_TRIGGER_L2
            pendingL2Buf.copy(dsEffectBuf, 21);
            pendingL2Buf.copy(lastSentL2Buf, 0);
        }
    }

    if (flags !== 0) {
        dsEffectBuf[0] = flags;
        try {
            SDL_GameControllerSendEffect(controller, dsEffectBuf, 47);
            hasSentTriggerEffect = true;
        } catch (e) {}
    }
}

// 오디오 장치 정보 및 제어 함수 선언
const SDL_GetNumAudioDevices = sdl2.func('int SDL_GetNumAudioDevices(int iscapture)');
const SDL_GetAudioDeviceName = sdl2.func('const char* SDL_GetAudioDeviceName(int index, int iscapture)');
const SDL_OpenAudioDevice = sdl2.func('uint32 SDL_OpenAudioDevice(const char* device, int iscapture, const void* desired, void* obtained, int allowed_changes)');
const SDL_DequeueAudio = sdl2.func('uint32 SDL_DequeueAudio(uint32 dev, void* data, uint32 len)');
const SDL_PauseAudioDevice = sdl2.func('void SDL_PauseAudioDevice(uint32 dev, int pause_on)');
const SDL_CloseAudioDevice = sdl2.func('void SDL_CloseAudioDevice(uint32 dev)');

// [추가] Renderer에서 장치 목록을 요청할 때 응답하는 핸들러
ipcMain.handle('get-audio-list', () => {
    const count = SDL_GetNumAudioDevices(1); // 1: 녹음/캡처 장치
    let devices = [];
    for (let i = 0; i < count; i++) {
        devices.push(SDL_GetAudioDeviceName(i, 1));
    }
    return devices;
});
// --- 여기까지 교체 ---
let audioDevice = 0;
const audioBuffer = Buffer.alloc(4096);
// SDL2 오디오 제어 함수들 추가
const SDL_QueueAudio = sdl2.func('int SDL_QueueAudio(uint32 dev, const void* data, uint32 len)');

// 제네릭 모드용 진동 실행 함수
function applyGenericHaptic(intensity) {
    if (!controller || !CONFIG.HAPTIC_ENABLE) return;

    // 소리 크기(0~1.0)를 SDL 진동 범위(0~65535)로 변환
    const magnitude = Math.min(65535, Math.floor(intensity * 65535 * CONFIG.HAPTIC_GAIN));

    // 왼쪽(저주파), 오른쪽(고주파) 모터에 신호 전송 (100ms 동안 유지)
    SDL_GameControllerRumble(controller, magnitude, magnitude, 100);
}
// --- 기존 코드 ---
const user32 = koffi.load('user32.dll');
const mouse_event = user32.func('void __stdcall mouse_event(uint32 dwFlags, int32 dx, int32 dy, uint32 dwData, size_t dwExtraInfo)');
const MOUSEEVENTF_LEFTDOWN   = 0x0002;
const MOUSEEVENTF_LEFTUP     = 0x0004;
const MOUSEEVENTF_RIGHTDOWN  = 0x0008;
const MOUSEEVENTF_RIGHTUP    = 0x0010;
const MOUSEEVENTF_MIDDLEDOWN = 0x0020;
const MOUSEEVENTF_MIDDLEUP   = 0x0040;
const MOUSEEVENTF_XDOWN      = 0x0080; // 측면 버튼용
const MOUSEEVENTF_XUP        = 0x0100; // 측면 버튼용
const MOUSEEVENTF_WHEEL      = 0x0800; // 🟢 신규: 마우스 휠 상수

const XBUTTON1 = 0x0001; // MouseX1
const XBUTTON2 = 0x0002; // MouseX2

// 👇👇 [여기에 추가] 키보드 이벤트 API 및 가상 키(VK) 사전 👇👇
const keybd_event = user32.func('void __stdcall keybd_event(uint8 bVk, uint8 bScan, uint32 dwFlags, size_t dwExtraInfo)');
const KEYEVENTF_KEYUP = 0x0002;
const GetForegroundWindow = user32.func('void* __stdcall GetForegroundWindow()');
const GetWindowThreadProcessId = user32.func('uint32 __stdcall GetWindowThreadProcessId(void* hWnd, _Out_ uint32* lpdwProcessId)');
// [수정] 마우스 제어 상수 전체 세트

// 많이 쓰는 키 위주로 맵핑 (필요시 추가)
// 많이 쓰는 키 및 방향키 맵핑 사전 (직관적 명시 스타일)
// 많이 쓰는 키 및 방향키 맵핑 사전 (직관적 명시 스타일)
const VK_MAP = {
    // 알파벳 (KeyA ~ KeyZ)
    'KeyA': 0x41, 'KeyB': 0x42, 'KeyC': 0x43, 'KeyD': 0x44, 'KeyE': 0x45,
    'KeyF': 0x46, 'KeyG': 0x47, 'KeyH': 0x48, 'KeyI': 0x49, 'KeyJ': 0x4A,
    'KeyK': 0x4B, 'KeyL': 0x4C, 'KeyM': 0x4D, 'KeyN': 0x4E, 'KeyO': 0x4F,
    'KeyP': 0x50, 'KeyQ': 0x51, 'KeyR': 0x52, 'KeyS': 0x53, 'KeyT': 0x54,
    'KeyU': 0x55, 'KeyV': 0x56, 'KeyW': 0x57, 'KeyX': 0x58, 'KeyY': 0x59, 'KeyZ': 0x5A,

    // 숫자 (Digit1 ~ Digit0) 및 예외 처리
    'Digit1': 0x31, 'Digit2': 0x32, 'Digit3': 0x33, 'Digit4': 0x34, 'Digit5': 0x35,
    'Digit6': 0x36, 'Digit7': 0x37, 'Digit8': 0x38, 'Digit9': 0x39, 'Digit0': 0x30,
    'Key1': 0x31, 'Key2': 0x32, 'Key3': 0x33, 'Key4': 0x34, 'Key5': 0x35,
    'Key6': 0x36, 'Key7': 0x37, 'Key8': 0x38, 'Key9': 0x39, 'Key0': 0x30,

    // 🟢 [신규 추가] 기호 키 
    'Minus': 0xBD, 'Equal': 0xBB,        // - =
    'BracketLeft': 0xDB, 'BracketRight': 0xDD, // [ ]
    'Semicolon': 0xBA, 'Quote': 0xDE,          // ; '
    'Comma': 0xBC, 'Period': 0xBE, 'Slash': 0xBF, // , . /

    // 🟢 [신규 추가] 펑션 키 및 특수 캡쳐 키
    'F1': 0x70, 'F2': 0x71, 'F3': 0x72, 'F4': 0x73, 'F5': 0x74, 'F6': 0x75,
    'F7': 0x76, 'F8': 0x77, 'F9': 0x78, 'F10': 0x79, 'F11': 0x7A, 'F12': 0x7B,
    'PrintScreen': 0x2C, // 캡쳐

    // 특수키 및 모디파이어
    'Space': 0x20,
    'ShiftLeft': 0xA0, 'ShiftRight': 0xA1,
    'ControlLeft': 0xA2, 'ControlRight': 0xA3,
    'AltLeft': 0xA4, 'AltRight': 0xA5,
    'Tab': 0x09,
    'Escape': 0x1B,
    'Enter': 0x0D,
    'Backspace': 0x08,
    'CapsLock': 0x14,

    // 방향키 및 확장/넘패드 키
    'ArrowUp': 0x26, 'ArrowDown': 0x28, 'ArrowLeft': 0x25, 'ArrowRight': 0x27,
    'Backquote': 0xC0, 'Backslash': 0xDC,
    'Insert': 0x2D, 'Home': 0x24, 'PageUp': 0x21, 'End': 0x23, 'PageDown': 0x22,
    'Numpad0': 0x60, 'Numpad1': 0x61, 'Numpad2': 0x62, 'Numpad3': 0x63, 'Numpad4': 0x64,
    'Numpad5': 0x65, 'Numpad6': 0x66, 'Numpad7': 0x67, 'Numpad8': 0x68, 'Numpad9': 0x69,
    'NumpadMultiply': 0x6A, 'NumpadAdd': 0x6B, 'NumpadSubtract': 0x6D, 'NumpadDecimal': 0x6E, 'NumpadDivide': 0x6F, 'NumpadEnter': 0x0D
};

// ==========================================
// 🟢 [하드웨어 전송용] USB 표준 HID 키보드 코드 사전
// ==========================================
const HID_MAP = {
    'KeyA': 0x04, 'KeyB': 0x05, 'KeyC': 0x06, 'KeyD': 0x07, 'KeyE': 0x08,
    'KeyF': 0x09, 'KeyG': 0x0A, 'KeyH': 0x0B, 'KeyI': 0x0C, 'KeyJ': 0x0D,
    'KeyK': 0x0E, 'KeyL': 0x0F, 'KeyM': 0x10, 'KeyN': 0x11, 'KeyO': 0x12,
    'KeyP': 0x13, 'KeyQ': 0x14, 'KeyR': 0x15, 'KeyS': 0x16, 'KeyT': 0x17,
    'KeyU': 0x18, 'KeyV': 0x19, 'KeyW': 0x1A, 'KeyX': 0x1B, 'KeyY': 0x1C, 'KeyZ': 0x1D,
    'Digit1': 0x1E, 'Digit2': 0x1F, 'Digit3': 0x20, 'Digit4': 0x21, 'Digit5': 0x22,
    'Digit6': 0x23, 'Digit7': 0x24, 'Digit8': 0x25, 'Digit9': 0x26, 'Digit0': 0x27,
    'Enter': 0x28, 'Escape': 0x29, 'Backspace': 0x2A, 'Tab': 0x2B, 'Space': 0x2C,
    'Minus': 0x2D, 'Equal': 0x2E, 'BracketLeft': 0x2F, 'BracketRight': 0x30,
    'Semicolon': 0x33, 'Quote': 0x34, 'Comma': 0x36, 'Period': 0x37, 'Slash': 0x38,
    'F1': 0x3A, 'F2': 0x3B, 'F3': 0x3C, 'F4': 0x3D, 'F5': 0x3E, 'F6': 0x3F,
    'F7': 0x40, 'F8': 0x41, 'F9': 0x42, 'F10': 0x43, 'F11': 0x44, 'F12': 0x45,
    'PrintScreen': 0x46, 'CapsLock': 0x39,
    'ArrowRight': 0x4F, 'ArrowLeft': 0x50, 'ArrowDown': 0x51, 'ArrowUp': 0x52,
    'Backquote': 0x35, 'Backslash': 0x31,
    'Insert': 0x49, 'Home': 0x4A, 'PageUp': 0x4B, 'End': 0x4D, 'PageDown': 0x4E,
    'NumLock': 0x53, 'NumpadDivide': 0x54, 'NumpadMultiply': 0x55, 'NumpadSubtract': 0x56,
    'NumpadAdd': 0x57, 'NumpadEnter': 0x58,
    'Numpad1': 0x59, 'Numpad2': 0x5A, 'Numpad3': 0x5B, 'Numpad4': 0x5C, 'Numpad5': 0x5D,
    'Numpad6': 0x5E, 'Numpad7': 0x5F, 'Numpad8': 0x60, 'Numpad9': 0x61, 'Numpad0': 0x62, 'NumpadDecimal': 0x63
};

const MODIFIER_MAP = {
    'ControlLeft': 0x01, 'ShiftLeft': 0x02, 'AltLeft': 0x04, 'MetaLeft': 0x08,
    'ControlRight': 0x10, 'ShiftRight': 0x20, 'AltRight': 0x40, 'MetaRight': 0x80
};

// 키보드 동시입력 상태를 저장하는 버퍼
let currentModifiers = 0;
let pressedHidKeys = new Set();

// 🟢 [세이버 플러스] 터치패드 4방향 스와이프 -> Paddle-1~4(16~19) 변환 상태 (Zero-GC, 2손가락 동시 입력 지원)
const saberFingers = [
    { active: false, startX: 0, startY: 0, paddleIdx: -1 },
    { active: false, startX: 0, startY: 0, paddleIdx: -1 }
];
const saberPaddles = new Uint8Array(4); // 0:L4(P1), 1:R4(P2), 2:L5(P3), 3:R5(P4)

function resetSaberPaddles() {
    saberFingers[0].active = false; saberFingers[0].paddleIdx = -1;
    saberFingers[1].active = false; saberFingers[1].paddleIdx = -1;
    saberPaddles.fill(0);
}

function updateSaberFinger(slot, touching, x, y) {
    const f = saberFingers[slot];
    if (!touching) {
        f.active = false;
        f.paddleIdx = -1;
        return;
    }
    if (!f.active) {
        f.active = true;
        f.startX = x;
        f.startY = y;
        f.paddleIdx = -1;
    } else if (f.paddleIdx === -1) {
        const dx = x - f.startX;
        const dy = y - f.startY;
        const absX = Math.abs(dx);
        const absY = Math.abs(dy);
        if (absX >= 0.005 || absY >= 0.005) {
            if (absX >= absY) f.paddleIdx = (dx > 0) ? 0 : 1; // X+: L4(Paddle-1), X-: R4(Paddle-2)
            else f.paddleIdx = (dy > 0) ? 2 : 3;              // Y+: L5(Paddle-3), Y-: R5(Paddle-4)
        }
    }
    if (f.paddleIdx >= 0) saberPaddles[f.paddleIdx] = 1;
}

// 🟢 [신규] 닌텐도 ABXY 스왑 + 스와이프 패들 처리 헬퍼
function getPadButton(btnId) {
    if (!controller) return 0;
    if (CONFIG.TP_SWIPE_PADDLE && btnId >= 16 && btnId <= 19) {
        if (saberPaddles[btnId - 16] === 1) return 1;
    }
    if (CONFIG.NS_BUTTON_SWAP) {
        if (btnId === 0) return SDL_GameControllerGetButton(controller, 1); // Cross ↔ Circle (B ↔ A)
        if (btnId === 1) return SDL_GameControllerGetButton(controller, 0);
        if (btnId === 2) return SDL_GameControllerGetButton(controller, 3); // Square ↔ Triangle (Y ↔ X)
        if (btnId === 3) return SDL_GameControllerGetButton(controller, 2);
    }
    return SDL_GameControllerGetButton(controller, btnId);
}
// UI에서 보내주는 패드 이름과 SDL 버튼 인덱스 매칭표
const PAD_BTN_IDX = {
    'Cross': 0, 'Circle': 1, 'Square': 2, 'Triangle': 3,
    'Share': 4, 'PS': 5, 'Options': 6, 'L3': 7, 'R3': 8,
    'L1': 9, 'R1': 10, 'D-Up': 11, 'D-Down': 12, 'D-Left': 13, 'D-Right': 14,
    
    // 🟢 [추가] 백버튼(패들) 및 기타 확장 버튼 하위 호환용 명시
    'B15': 15, 'B16': 16, 'B17': 17, 'B18': 18, 'B19': 19, 'B20': 20,
    
    // 🟢 [추가] UI에서 예쁜 이름으로 넘겨줄 때를 대비한 사전 등록
    'Mic/Capture': 15, 'Paddle-1': 16, 'Paddle-2': 17, 'Paddle-3': 18, 'Paddle-4': 19, 'TouchClick': 20
};


// ==========================================
// [3. 물리 엔진 파라미터]
// ==========================================
const RAD_TO_DEG = 180 / Math.PI;
const GYRO_DEG_PER_INCH = 11.25; // 90° / 8 = 11.25° 회전당 설정 DPI 도트 그물 배치
const GYRO_BASE_DPI = 1600.0;    // 에임허브 마우스와 동일한 1600 DPI 속도 정규화 기준
const NATIVE_GYRO_LSB_PER_DPS = 16.384; // DualSense 16-bit ±2000 deg/s 순정 1:1 스케일
const NATIVE_UI_SPD_SCALE = GYRO_BASE_DPI / GYRO_DEG_PER_INCH / 1000.0;

// ==========================================
// [4. 엔진 핵심 변수 및 필터 클래스]
// ==========================================
let controller = null,
    isCal = false,
    isCaling = false,
    gyroEnabled = false;
let masterGyroState = false;
let bias = [0, 0, 0];
let rightStickBias = { x: 0, y: 0 };
let stickSamplesRx = [];
let stickSamplesRy = [];
let accX = 0,
    accY = 0,
    lastBtnState = 0,
    lastT = performance.now();
let samples = [];

let smoothedDt = 1.0; // 시간 스무딩용 누적 변수
const gyroValues = new Float32Array(3);
const accelValues = new Float32Array(3);

// 🟢 [3DoF Gyro Space] Zero-GC 중력 벡터 상보 필터 상태
let hasAccelSensor = false;
let gravInit = false;
let gravX = 0.0, gravY = 1.0, gravZ = 0.0;
const gyroAxisBuf = { x: 0.0, y: 0.0 };

function updateGravityVector(wx, wy, wz, dtMs, useDynamicGating = false) {
    if (!hasAccelSensor || !controller) return false;
    const dtSec = dtMs * 0.001;

    // 1. 자이로 각속도로 기존 중력 벡터 예측 회전 (g_pred = g - (w x g) * dt)
    if (gravInit) {
        const cx = wy * gravZ - wz * gravY;
        const cy = wz * gravX - wx * gravZ;
        const cz = wx * gravY - wy * gravX;
        gravX -= cx * dtSec;
        gravY -= cy * dtSec;
        gravZ -= cz * dtSec;
    }

    // 2. 가속도계(SDL_SENSOR_ACCEL = 1) 읽기 & 1G 부근일 때만 부드럽게 보정 (진동/충격 오염 방지)
    if (SDL_GameControllerGetSensorData(controller, 1, accelValues, 3) === 0) {
        const ax = accelValues[0], ay = accelValues[1], az = accelValues[2];
        const aMag = Math.sqrt(ax * ax + ay * ay + az * az);
        if (aMag > 7.5 && aMag < 12.0) {
            const nx = ax / aMag, ny = ay / aMag, nz = az / aMag;
            if (!gravInit) {
                gravX = nx; gravY = ny; gravZ = nz;
                gravInit = true;
            } else {
                let alpha = 1.0 - Math.exp(-dtMs / 150.0);
                // 🟢 Soft-Horizon 동적 게이팅: 고속 플릭 시 원심력 오염 차단 (α -> 0)
                if (useDynamicGating) {
                    const wMagDeg = Math.sqrt(wx * wx + wy * wy + wz * wz) * RAD_TO_DEG;
                    const ratio = wMagDeg / 40.0;
                    alpha *= Math.exp(-(ratio * ratio));
                }
                gravX += alpha * (nx - gravX);
                gravY += alpha * (ny - gravY);
                gravZ += alpha * (nz - gravZ);
            }
        }
    }

    const gMag = Math.sqrt(gravX * gravX + gravY * gravY + gravZ * gravZ);
    if (gMag > 0.001) {
        gravX /= gMag; gravY /= gMag; gravZ /= gMag;
        return gravInit;
    }
    return false;
}

function getGyroAxes(currentGyro, currentBias, dtMs) {
    const space = CONFIG.GYRO_SPACE || "LOCAL";
    const gScale = CONFIG.GYRO_HALF_SCALE ? 0.5 : 1.0;

    // 🟢 Anatomical Space: 학습된 손목 직교 기저(ux, uy)에 0ms 내적 투영 (제3축 비틀림 소거)
    if (space === "ANATOMICAL") {
        const dz0 = (CONFIG.DEADZONES ? CONFIG.DEADZONES[0] : 0) / RAD_TO_DEG;
        const dz1 = (CONFIG.DEADZONES ? CONFIG.DEADZONES[1] : 0) / RAD_TO_DEG;
        const dz2 = (CONFIG.DEADZONES ? CONFIG.DEADZONES[2] : 0) / RAD_TO_DEG;
        const wx = applyGyroDeadzone((currentGyro[0] - currentBias[0]) * gScale, dz0);
        const wy = applyGyroDeadzone((currentGyro[1] - currentBias[1]) * gScale, dz1);
        const wz = applyGyroDeadzone((currentGyro[2] - currentBias[2]) * gScale, dz2);

        const ux = Array.isArray(CONFIG.ANATOMICAL_UX) ? CONFIG.ANATOMICAL_UX : [0, 1, 0];
        const uy = Array.isArray(CONFIG.ANATOMICAL_UY) ? CONFIG.ANATOMICAL_UY : [1, 0, 0];
        gyroAxisBuf.x = (wx * ux[0]) + (wy * ux[1]) + (wz * ux[2]);
        gyroAxisBuf.y = (wx * uy[0]) + (wy * uy[1]) + (wz * uy[2]);
        return gyroAxisBuf;
    }

    if ((space === "PLAYER" || space === "WORLD" || space === "SOFT_HORIZON") && hasAccelSensor) {
        const rawWx = (currentGyro[0] - currentBias[0]) * gScale;
        const rawWy = (currentGyro[1] - currentBias[1]) * gScale;
        const rawWz = (currentGyro[2] - currentBias[2]) * gScale;

        if (updateGravityVector(rawWx, rawWy, rawWz, dtMs, space === "SOFT_HORIZON")) {
            const dz0 = (CONFIG.DEADZONES ? CONFIG.DEADZONES[0] : 0) / RAD_TO_DEG;
            const dz1 = (CONFIG.DEADZONES ? CONFIG.DEADZONES[1] : 0) / RAD_TO_DEG;
            const dz2 = (CONFIG.DEADZONES ? CONFIG.DEADZONES[2] : 0) / RAD_TO_DEG;
            const wx = applyGyroDeadzone(rawWx, dz0);
            const wy = applyGyroDeadzone(rawWy, dz1);
            const wz = applyGyroDeadzone(rawWz, dz2);

            // 수평(X): 중력 단위 벡터 투영 (Yaw/Roll 자동 블렌딩, 각속도 크기 100% 보존)
            gyroAxisBuf.x = (wx * gravX) + (wy * gravY) + (wz * gravZ);

            if (space === "SOFT_HORIZON") {
                // 🟢 Soft-Horizon: 평소 각도는 중력 직교 벡터 100%(V자 누설 0%), 극단적 기울기에서만 Player로 부드럽게 전환
                const rx = 1.0 - gravX * gravX;
                const ry = -gravX * gravY;
                const rz = -gravX * gravZ;
                const rLen = Math.sqrt(rx * rx + ry * ry + rz * rz);
                const worldY = (rLen > 0.1) ? (((wx * rx) + (wy * ry) + (wz * rz)) / rLen) : wx;

                // rLen: 1.0(수평) ~ 0.6(약 53°) 구간은 100% World, 0.6 -> 0.15 구간에서 Player(wx)로 스무스 블렌딩
                let t = (rLen - 0.15) / 0.45;
                if (t < 0.0) t = 0.0;
                else if (t > 1.0) t = 1.0;
                const blend = t * t * (3.0 - 2.0 * t);
                gyroAxisBuf.y = (worldY * blend) + (wx * (1.0 - blend));
            } else if (space === "WORLD") {
                // 수직(Y): 중력에 수직인 지면 수평 우측 벡터로 투영
                const rx = 1.0 - gravX * gravX;
                const ry = -gravX * gravY;
                const rz = -gravX * gravZ;
                const rLen = Math.sqrt(rx * rx + ry * ry + rz * rz);
                if (rLen > 0.1) {
                    gyroAxisBuf.y = ((wx * rx) + (wy * ry) + (wz * rz)) / rLen;
                } else {
                    gyroAxisBuf.y = wx;
                }
            } else {
                // Player Space: 수직은 컨트롤러 자체 Pitch 유지
                gyroAxisBuf.y = wx;
            }
            return gyroAxisBuf;
        }
    }

    // Local Space (또는 가속도계 미지원 패드 자동 폴백)
    gyroAxisBuf.x = getProcessedAxisValue(CONFIG.MOUSE_X_SRC, currentGyro, currentBias);
    gyroAxisBuf.y = getProcessedAxisValue(CONFIG.MOUSE_Y_SRC, currentGyro, currentBias);
    return gyroAxisBuf;
}

// 🟢 버튼 클릭 순간 Y축 댐핑 상태 (Zero-GC 비트마스크)
let btnYDampPrevMask = 0;
let btnYDampRemainMs = 0;
let btnYDampTotalMs = 15;
let btnYDampInitialized = false;
let lsCdampRemainMs = 0, lsCdampTotalMs = 15;
let rsCdampRemainMs = 0, rsCdampTotalMs = 15;

// 🟢 [v4.0.2] 실시간 센서 폴링 모니터 (팝업 닫혀 있을 때 부하 0%)
let isPollMonitorOpen = false;
const pollStickStats = { lastX: 0, lastY: 0, lastRx: 0, lastRy: 0, lastT: 0, sumDt: 0, cnt: 0, minDt: 999, maxDt: 0 };
const pollGyroStats  = { last0: 0, last1: 0, last2: 0, lastT: 0, sumDt: 0, cnt: 0, minDt: 999, maxDt: 0 };
let lastPollSendTime = 0;

function resetPollStats() {
    pollStickStats.lastT = 0; pollStickStats.sumDt = 0; pollStickStats.cnt = 0; pollStickStats.minDt = 999; pollStickStats.maxDt = 0;
    pollGyroStats.lastT = 0;  pollGyroStats.sumDt = 0;  pollGyroStats.cnt = 0;  pollGyroStats.minDt = 999;  pollGyroStats.maxDt = 0;
}

ipcMain.on('poll-monitor-state', (e, open) => {
    isPollMonitorOpen = !!open;
    resetPollStats();
    lastPollSendTime = 0;
});

// 🟢 Smart Jitter Adapt (듀얼 윈도우 방향 효율비 ER 상태 - Zero-GC)
let erFastVx = 0, erFastVy = 0, erFastMag = 0;
let erSlowScore = 0;
let rumbleActivePeak = 0.0;
let rumbleDampEnv = 0.0;
let gyroVecUx = 0, gyroVecUy = 0, gyroVecZeroMs = 0, gyroVecConf = 0;
let nativeTankX = 0, nativeTankY = 0, nativeTankZ = 0, nativeAeSpeedRef = 0, nativeZeroMs = 0;
let natVecUx = 0, natVecUy = 0, natVecUz = 0, natVecZeroMs = 0, natVecConf = 0;
let natErVx = 0, natErVy = 0, natErVz = 0, natErMag = 0, natErSlow = 0;
let natLastDirX = 0, natLastDirY = 0, natLastDirZ = 0, natLastSpd = 0;

function resetNative3dState() {
    nativeTankX = 0; nativeTankY = 0; nativeTankZ = 0; nativeAeSpeedRef = 0; nativeZeroMs = 0;
    natVecUx = 0; natVecUy = 0; natVecUz = 0; natVecZeroMs = 0; natVecConf = 0;
    natErVx = 0; natErVy = 0; natErVz = 0; natErMag = 0; natErSlow = 0;
    natLastDirX = 0; natLastDirY = 0; natLastDirZ = 0; natLastSpd = 0;
}

let dsePrevSignX = 0;
let dsePrevSignY = 0;
let ds4RcLpfX = 0.0;
let ds4RcLpfY = 0.0;

let lastReconnectAttempt = 0; // [추가] 재연결 시도 쿨다운용 변수

class LowPassFilter {
    constructor() {
        this.v = 0;
        this.f = false;
    }
    filter(v, a) {
        this.v = !this.f ? v : a * v + (1 - a) * this.v;
        this.f = true;
        // 🟢 [픽스] 무한 소수점 꼬리 절단! (1EURO 유로필터 유령 에임 완벽 방지)
        if (Math.abs(this.v) < 0.001) this.v = 0;
        return this.v;
    }
}

// [IPC 및 설정 관리] 🟢 평소에는 비동기 디바운스 저장(1000Hz 루프 블로킹 0ms), 종료/재시작 시에만 sync=true
let saveSettingsTimer = null;
function saveSettings(sync = false) {
    const payload = JSON.stringify({ CONFIG, CALIBRATION }, null, 4);
    if (sync) {
        if (saveSettingsTimer) { clearTimeout(saveSettingsTimer); saveSettingsTimer = null; }
        try { fs.writeFileSync(configPath, payload); } catch (e) { console.error(e); }
        return;
    }
    if (saveSettingsTimer) clearTimeout(saveSettingsTimer);
    saveSettingsTimer = setTimeout(() => {
        saveSettingsTimer = null;
        fs.writeFile(configPath, payload, (e) => {
            if (e) console.error(e);
        });
    }, 150);
}

// [수정된 안전한 로드 함수]
// ==========================================
// 🟢 [게임패드 6슬롯 통합 프로필 & defaults.json 출고값 매니저]
// ==========================================
const PAD_PROFILE_IDS = ['P1', 'P2', 'P3', 'P4', 'P5', 'P6'];
const PAD_PROFILE_CONFIG_KEYS = [
    'OUTPUT_MODE', 'DSE_GYRO_MODE', 'NATIVE_GYRO_PASSTHROUGH',
    'NATIVE_GYRO_SENS', 'NATIVE_GYRO_Y_SCALE', 'NATIVE_GYRO_DEADZONE', 'NATIVE_GYRO_ANTI_DEADZONE',
    'NATIVE_1TO1_LOCK', 'DSU_UDP_ENABLE',
    'MODE', 'BUTTON_TYPE', 'BUTTON_ID', 'TRIGGER_THRESHOLD',
    'GYRO_SPACE', 'ANATOMICAL_UX', 'ANATOMICAL_UY', 'SOFT_HORIZON_MAX_DEG', 'MOUSE_X_SRC', 'MOUSE_Y_SRC', 'INVERT_X', 'INVERT_Y',
    'STICK_DISABLES_GYRO', 'STICK_OFF_THRESHOLD', 'USE_STICK_MOUSE', 'STICK_SENS',
    'LS_DEADZONE', 'RS_DEADZONE', 'LS_OUTER_DEADZONE', 'RS_OUTER_DEADZONE',
    'LS_ANTI_DEADZONE', 'RS_ANTI_DEADZONE',
    'LS_FINE_POWER', 'RS_FINE_POWER', 'LS_FINE_RANGE', 'RS_FINE_RANGE',
    'LS_BYPASS_SPEED', 'RS_BYPASS_SPEED', 'LS_SNAPBACK_MS', 'RS_SNAPBACK_MS',
    'LS_NEG_RC', 'LS_NEG_RC_MS', 'RS_NEG_RC', 'RS_NEG_RC_MS',
    'LS_CURVE_MODE', 'RS_CURVE_MODE', 'LS_CUSTOM_POINTS', 'RS_CUSTOM_POINTS',
    'LS_CDAMP_ENABLE', 'LS_CDAMP_PCT', 'LS_CDAMP_MS', 'RS_CDAMP_ENABLE', 'RS_CDAMP_PCT', 'RS_CDAMP_MS',
    'LS_8WAY_SHAPE', 'LS_8WAY_DIAG', 'RS_8WAY_SHAPE', 'RS_8WAY_DIAG',
    'DPI', 'DS4_SENSITIVITY', 'FILTER_MODE', 'DEADZONES',
    'M_USE_EASY_FINE', 'M_FINE_TYPE', 'M_FINE_POWER', 'M_FINE_OFFSET', 'M_SMOOTH_RANGE',
    'M_TREMOR_SUPPRESSION', 'LUT_SIZE',
    'JITTER_ADAPT_INSTANT', 'JITTER_ADAPT_COND', 'JITTER_ADAPT_STRENGTH',
    'RUMBLE_DAMP_ENABLE', 'RUMBLE_DAMP_STRENGTH',
    'DS4_USE_ADV_GYRO', 'DS4_FINE_TYPE', 'DS4_FINE_POWER', 'DS4_FINE_OFFSET',
    'DS4_SMOOTH_RANGE', 'DS4_MAX_TILT', 'DS4_DAMPING', 'DS4_MAX_BUFFER',
    'DS4_RESPONSE_GAMMA', 'DS4_NEG_RC', 'DS4_NEG_RC_MS', 'DS4_LUT_SIZE',
    'BTN_YDAMP_ENABLE', 'BTN_YDAMP_PCT', 'BTN_XDAMP_PCT', 'BTN_YDAMP_MS',
    'BTN_YDAMP_FACE', 'BTN_YDAMP_BUMPER', 'BTN_YDAMP_TRIGGER', 'BTN_YDAMP_DPAD', 'BTN_YDAMP_EXTRA', 'BTN_YDAMP_RELEASE',
    'DS_FORCE_L2_MODE', 'DS_FORCE_L2_START', 'DS_FORCE_L2_FORCE',
    'DS_FORCE_R2_MODE', 'DS_FORCE_R2_START', 'DS_FORCE_R2_FORCE',
    'PAD_HOLD_MS'
];

function deepClone(obj) {
    return obj ? JSON.parse(JSON.stringify(obj)) : obj;
}

function makeEmptyPadKeymap() {
    return {
        enabled: false,
        buttons: [],
        sticks: {
            ls: { outVal: 85, outKey: '', inVal: 35, inKey: '', dzVal: 10, up: '', down: '', left: '', right: '', ul: '', ur: '', dl: '', dr: '' },
            rs: { outVal: 85, outKey: '', inVal: 35, inKey: '', dzVal: 10, up: '', down: '', left: '', right: '', ul: '', ur: '', dl: '', dr: '' }
        },
        triggers: {
            l2: { threshold: 50, s1Key: '', s2Key: '' },
            r2: { threshold: 50, s1Key: '', s2Key: '' }
        },
        touchpad: { lClick: '', rClick: '', up: '', down: '', left: '', right: '' }
    };
}

function extractWorkingPadConfig() {
    const out = {};
    for (const k of PAD_PROFILE_CONFIG_KEYS) {
        if (CONFIG[k] !== undefined) out[k] = deepClone(CONFIG[k]);
    }
    if (!out.OUTPUT_MODE) out.OUTPUT_MODE = 'KEYMOUSE';
    return out;
}

function makeDefaultPadProfiles() {
    const baseCfg = extractWorkingPadConfig();
    const baseCal = deepClone(CALIBRATION);

    const makeSlot = (name, cfgOverride, calOverride) => ({
        name,
        config: Object.assign(deepClone(baseCfg), cfgOverride || {}),
        calibration: Object.assign(deepClone(baseCal), calOverride || {}),
        keymap: makeEmptyPadKeymap()
    });

    const stickCal = { filterFull: 0.26, filterOff: 0.56, minWeight: 0.02, stabilizePower: 0.70, gyroVecDamp: 0.25, gyroVecMode: 2 };
    const stickCfg = {
        FILTER_MODE: 'AE',
        JITTER_ADAPT_STRENGTH: 0.08,
        M_TREMOR_SUPPRESSION: 0.45,
        BTN_YDAMP_PCT: 80,
        BTN_XDAMP_PCT: 80,
        BTN_YDAMP_MS: 10
    };

    return {
        P1: makeSlot('Mouse Gyro', { OUTPUT_MODE: 'KEYMOUSE', DSE_GYRO_MODE: 'STICK', NATIVE_GYRO_PASSTHROUGH: false }),
        P2: makeSlot('Virtual DSE (Stick)', Object.assign({ OUTPUT_MODE: 'DSE_VIRTUAL', DSE_GYRO_MODE: 'STICK', NATIVE_GYRO_PASSTHROUGH: false }, stickCfg), stickCal),
        P3: makeSlot('Virtual DSE (Native)', { OUTPUT_MODE: 'DSE_VIRTUAL', DSE_GYRO_MODE: 'NATIVE', NATIVE_GYRO_PASSTHROUGH: true, FILTER_MODE: 'OFF', BTN_YDAMP_ENABLE: false }, { filterFull: 0.12, filterOff: 0.30, minWeight: 0.0, stabilizePower: 0.50 }),
        P4: makeSlot('Virtual X360', Object.assign({ OUTPUT_MODE: 'X360_VIRTUAL', DSE_GYRO_MODE: 'STICK', NATIVE_GYRO_PASSTHROUGH: false }, stickCfg), stickCal),
        P5: makeSlot('Custom 1', { OUTPUT_MODE: 'KEYMOUSE', DSE_GYRO_MODE: 'STICK', NATIVE_GYRO_PASSTHROUGH: false }),
        P6: makeSlot('Custom 2', { OUTPUT_MODE: 'KEYMOUSE', DSE_GYRO_MODE: 'STICK', NATIVE_GYRO_PASSTHROUGH: false })
    };
}

function getDefaultsFilePath(forWrite = false) {
    if (forWrite) return path.join(__dirname, 'defaults.json');
    const candidates = app.isPackaged
        ? [path.join(process.resourcesPath, 'defaults.json'), path.join(__dirname, 'defaults.json')]
        : [path.join(__dirname, 'defaults.json'), path.join(__dirname, 'resources', 'defaults.json')];
    for (const p of candidates) {
        if (fs.existsSync(p)) return p;
    }
    return null;
}

function syncWorkingToActivePadProfile(keymapOverride = null) {
    if (!CONFIG.PAD_PROFILES) return;
    const pid = PAD_PROFILE_IDS.includes(CONFIG.PAD_ACTIVE_PROFILE) ? CONFIG.PAD_ACTIVE_PROFILE : 'P1';
    const slot = CONFIG.PAD_PROFILES[pid];
    if (!slot) return;
    slot.config = extractWorkingPadConfig();
    slot.calibration = deepClone(CALIBRATION);
    if (keymapOverride) {
        slot.keymap = deepClone(keymapOverride);
    }
}

function applyPadProfileToWorking(profileId) {
    if (!CONFIG.PAD_PROFILES) return;
    const pid = PAD_PROFILE_IDS.includes(profileId) ? profileId : 'P1';
    const slot = CONFIG.PAD_PROFILES[pid];
    if (!slot) return;
    CONFIG.PAD_ACTIVE_PROFILE = pid;
    if (slot.config) {
        for (const k of PAD_PROFILE_CONFIG_KEYS) {
            if (slot.config[k] !== undefined) CONFIG[k] = deepClone(slot.config[k]);
        }
        if (!CONFIG.OUTPUT_MODE) CONFIG.OUTPUT_MODE = 'KEYMOUSE';
        CONFIG.NATIVE_GYRO_PASSTHROUGH = (CONFIG.DSE_GYRO_MODE === 'NATIVE');
    }
    if (slot.calibration) {
        CALIBRATION = Object.assign(CALIBRATION, deepClone(slot.calibration));
    }
    updateGyroLUTs();
}

function ensurePadProfilesInitialized(legacyConfigData = null) {
    const defaults = makeDefaultPadProfiles();
    if (!CONFIG.PAD_PROFILES || typeof CONFIG.PAD_PROFILES !== 'object') {
        CONFIG.PAD_PROFILES = defaults;
        // 🟢 기존 유저 설정(padMapStore) 1회 자동 이관
        if (legacyConfigData && legacyConfigData.padMapStore) {
            const migrateStore = (store, targetSlotId) => {
                if (!store || !CONFIG.PAD_PROFILES[targetSlotId]) return;
                const ap = store.activeProfile;
                const km = makeEmptyPadKeymap();
                if (ap && ap !== 'NONE') {
                    km.enabled = true;
                    km.buttons = Array.isArray(store.profiles?.[ap]) ? deepClone(store.profiles[ap]) : [];
                } else if (Array.isArray(store.profiles?.A) && store.profiles.A.length > 0) {
                    km.enabled = false;
                    km.buttons = deepClone(store.profiles.A);
                }
                if (store.sticks) km.sticks = deepClone(store.sticks);
                if (store.triggers) km.triggers = deepClone(store.triggers);
                if (store.touchpad) km.touchpad = deepClone(store.touchpad);
                CONFIG.PAD_PROFILES[targetSlotId].keymap = km;
            };
            migrateStore(legacyConfigData.padMapStore.KBM, 'P1');
            migrateStore(legacyConfigData.padMapStore.DSE, 'P2');
            migrateStore(legacyConfigData.padMapStore.X360, 'P4');
        }
        const curOut = CONFIG.OUTPUT_MODE || 'KEYMOUSE';
        if (curOut === 'DSE_VIRTUAL') {
            CONFIG.PAD_ACTIVE_PROFILE = (CONFIG.DSE_GYRO_MODE === 'NATIVE') ? 'P3' : 'P2';
        } else if (curOut === 'X360_VIRTUAL') {
            CONFIG.PAD_ACTIVE_PROFILE = 'P4';
        } else {
            CONFIG.PAD_ACTIVE_PROFILE = 'P1';
        }
        syncWorkingToActivePadProfile();
    } else {
        for (const id of PAD_PROFILE_IDS) {
            if (!CONFIG.PAD_PROFILES[id]) CONFIG.PAD_PROFILES[id] = defaults[id];
            if (!CONFIG.PAD_PROFILES[id].name) CONFIG.PAD_PROFILES[id].name = defaults[id].name;
            if (!CONFIG.PAD_PROFILES[id].config) CONFIG.PAD_PROFILES[id].config = defaults[id].config;
            if (!CONFIG.PAD_PROFILES[id].calibration) CONFIG.PAD_PROFILES[id].calibration = defaults[id].calibration;
            if (!CONFIG.PAD_PROFILES[id].keymap) CONFIG.PAD_PROFILES[id].keymap = makeEmptyPadKeymap();
        }
        if (!PAD_PROFILE_IDS.includes(CONFIG.PAD_ACTIVE_PROFILE)) CONFIG.PAD_ACTIVE_PROFILE = 'P1';
    }
}

function loadSettings() {
    // 🟢 1. 출고 기본값(defaults.json) 선로드
    const defPath = getDefaultsFilePath(false);
    if (defPath) {
        try {
            const defRaw = fs.readFileSync(defPath, 'utf-8');
            if (defRaw && defRaw.trim() !== '') {
                const defData = JSON.parse(defRaw);
                if (defData.CONFIG) CONFIG = Object.assign(CONFIG, defData.CONFIG);
                if (defData.CALIBRATION) CALIBRATION = Object.assign(CALIBRATION, defData.CALIBRATION);
                console.log(`📦 [Defaults] 출고 기본값 로드 완료: ${defPath}`);
            }
        } catch (e) {
            console.warn("⚠️ [Defaults] defaults.json 파싱 실패:", e.message);
        }
    }

    let loadedLegacyConfig = null;
    if (fs.existsSync(configPath)) {
        try {
            const fileData = fs.readFileSync(configPath, 'utf-8');
            // [방어 1] 파일이 텅 비어있으면 로드 무시
            if (!fileData || fileData.trim() === '') {
                console.log("⚠️ 설정 파일이 비어있습니다. 기본값을 유지합니다.");
                throw new Error("EMPTY_CONFIG");
            }

            const data = JSON.parse(fileData);
            console.log("📂 [Antarctica Engine] 설정 파일 로드 시도...");

            if (data.CONFIG || data.CALIBRATION) {
                if (data.CONFIG) { CONFIG = Object.assign(CONFIG, data.CONFIG); loadedLegacyConfig = data.CONFIG; }
                if (data.CALIBRATION) CALIBRATION = Object.assign(CALIBRATION, data.CALIBRATION);
            } else {
                CONFIG = Object.assign(CONFIG, data);
                loadedLegacyConfig = data;
            }
            if (!CONFIG.DSE_GYRO_MODE) {
                CONFIG.DSE_GYRO_MODE = CONFIG.NATIVE_GYRO_PASSTHROUGH ? "NATIVE" : "STICK";
            }
            // 🟢 구버전 자이로 안티-데드존(0~127) -> 통합 우스틱 안티-데드존(%) 1회 안전 이관
            if (!data.CONFIG || data.CONFIG.RS_ANTI_UNIFIED !== true) {
                if ((CONFIG.RS_ANTI_DEADZONE || 0) === 0 && (CONFIG.GYRO_ANTI_DEADZONE || 0) > 0) {
                    CONFIG.RS_ANTI_DEADZONE = Math.round((CONFIG.GYRO_ANTI_DEADZONE / 127.0) * 1000) / 10;
                }
                CONFIG.RS_ANTI_UNIFIED = true;
            }
            // 🟢 구버전 스틱 이너 데드존(0~10000 원시값) -> %(0~50%) 1회 자동 이관
            if (!data.CONFIG || data.CONFIG.STICK_DZ_PCT_UNIFIED !== true) {
                const toPct = (v, fallback) => {
                    const n = Number(v);
                    if (!Number.isFinite(n)) return fallback;
                    return (n > 50)
                        ? Math.min(50.0, Math.round((n / 32767.0) * 1000) / 10)
                        : Math.max(0.0, Math.min(50.0, n));
                };
                const legacyFallback = toPct(CONFIG.STICK_DEADZONE, 4.5);
                CONFIG.LS_DEADZONE = (data.CONFIG && data.CONFIG.LS_DEADZONE !== undefined) ? toPct(CONFIG.LS_DEADZONE, legacyFallback) : legacyFallback;
                CONFIG.RS_DEADZONE = (data.CONFIG && data.CONFIG.RS_DEADZONE !== undefined) ? toPct(CONFIG.RS_DEADZONE, legacyFallback) : legacyFallback;
                CONFIG.STICK_DZ_PCT_UNIFIED = true;
            }
            // 🟢 구버전 자이로 스케일러(13.35° / BASE 16384) -> V2(11.25° / BASE 1600) 1회 자동 환산
            if (!data.CONFIG || data.CONFIG.GYRO_SCALER_V2 !== true) {
                const OLD_DEG_PER_INCH = 13.3514404296875;
                const AE_RATIO = (GYRO_BASE_DPI / GYRO_DEG_PER_INCH) / (16384.0 / OLD_DEG_PER_INCH); // ≈ 0.1159
                const ACCEL_DZ_RATIO = AE_RATIO / 4.0; // 구버전 /4.0 미적용 오차 보정 ≈ 0.0290
                const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
                const round1 = (v) => Math.round((Number(v) || 0) * 10) / 10;

                const oldDpi = Math.max(400, Number(CONFIG.DPI) || 1600);
                const newDpi = Math.max(400, Math.min(15000, Math.round((oldDpi * (GYRO_DEG_PER_INCH / OLD_DEG_PER_INCH)) / 50) * 50));

                const fineRatio = (GYRO_BASE_DPI / oldDpi) * (OLD_DEG_PER_INCH / GYRO_DEG_PER_INCH);
                if (CONFIG.M_FINE_OFFSET) CONFIG.M_FINE_OFFSET = round2(CONFIG.M_FINE_OFFSET * fineRatio);
                if (CONFIG.M_SMOOTH_RANGE) CONFIG.M_SMOOTH_RANGE = round2(CONFIG.M_SMOOTH_RANGE * fineRatio);
                if (CONFIG.DS4_FINE_OFFSET) CONFIG.DS4_FINE_OFFSET = round1(CONFIG.DS4_FINE_OFFSET * AE_RATIO);
                if (CONFIG.DS4_SMOOTH_RANGE) CONFIG.DS4_SMOOTH_RANGE = Math.round((Number(CONFIG.DS4_SMOOTH_RANGE) || 0) * AE_RATIO);

                if (CALIBRATION.filterFull) CALIBRATION.filterFull = round2(CALIBRATION.filterFull * AE_RATIO);
                if (CALIBRATION.filterOff) CALIBRATION.filterOff = round2(CALIBRATION.filterOff * AE_RATIO);
                if (CALIBRATION.angle_snap_limit) CALIBRATION.angle_snap_limit = round1(CALIBRATION.angle_snap_limit * AE_RATIO);
                if (CALIBRATION.deadzone) CALIBRATION.deadzone = round2(CALIBRATION.deadzone * ACCEL_DZ_RATIO);
                if (CALIBRATION.offsetX) CALIBRATION.offsetX = round2(CALIBRATION.offsetX * ACCEL_DZ_RATIO);
                if (CALIBRATION.offsetY) CALIBRATION.offsetY = round2(CALIBRATION.offsetY * ACCEL_DZ_RATIO);
                if (CALIBRATION.slopeX) CALIBRATION.slopeX = round2(CALIBRATION.slopeX * ACCEL_DZ_RATIO);
                if (CALIBRATION.slopeY) CALIBRATION.slopeY = round2(CALIBRATION.slopeY * ACCEL_DZ_RATIO);

                CONFIG.DPI = newDpi;
                CONFIG.GYRO_SCALER_V2 = true;
                console.log(`🔄 [Scaler V2] 기존 설정 자동 환산 완료 (DPI: ${oldDpi} -> ${newDpi})`);
                saveSettings();
            }

            if (typeof filterX !== 'undefined' && filterX) {
                filterX.m = CALIBRATION.minCutoff || filterX.m;
                filterX.b = CALIBRATION.beta || filterX.b;
                filterX.d = CALIBRATION.dCutoff || filterX.d;
                filterY.m = CALIBRATION.minCutoff || filterY.m;
                filterY.b = CALIBRATION.beta || filterY.b;
                filterY.d = CALIBRATION.dCutoff || filterY.d;
            }

            console.log("✅ 불러오기 완료! 현재 데드존 수치:", CONFIG.DEADZONES);
        } catch (e) {
            // [방어 2] JSON 파싱 에러(파일 깨짐) 발생 시
            console.error("❌ 설정 불러오기 중 오류 발생 (파일 깨짐 의심):", e);
            console.log("🔄 기본값으로 파일을 강제 복구합니다.");
            saveSettings(); // 깨진 파일을 현재 메모리의 기본값으로 덮어씌워버림
        }
    } else {
        console.log("ℹ️ 설정 파일이 없습니다. 기본값을 사용합니다.");
    }
    ensurePadProfilesInitialized(loadedLegacyConfig);
    applyPadProfileToWorking(CONFIG.PAD_ACTIVE_PROFILE);
    updateGyroLUTs(); // 🟢 앱 켜질 때 1회 굽기
}

// ==========================================
// 🟢 [신규 추가] 앱 공장 초기화 (전체 RESET) 로직
// ==========================================
ipcMain.on('factory-reset', () => {
    console.log("[Engine] 공장 초기화 요청 수신. 모든 설정을 지우고 재시작합니다.");
    
        cleanup(true);

    if (saveSettingsTimer) { clearTimeout(saveSettingsTimer); saveSettingsTimer = null; }

    if (fs.existsSync(configPath)) {
        try { fs.unlinkSync(configPath); } catch(e) {}
    }

    // 🟢 [충돌 픽스] 윈도우 커널에서 USB 포트가 안전하게 해제될 수 있도록 딱 0.3초만 기다려준 뒤 껐다 켭니다.
    setTimeout(() => {
        app.relaunch();
        app.quit();
    }, 300);
});
// ==========================================
// 🟢 [신규 추가] 상단바 DONGLE 재연결 및 상태 체크 로직
// ==========================================
ipcMain.on('reconnect-dongle', () => {
    console.log("[Engine] 수동 재연결 요청 수신, 엔진 전체를 재시작합니다.");

    const isArcade = (currentAppMode === 'ARCADE');
    const activeOut = isArcade ? (CONFIG.ARCADE_OUTPUT_MODE || 'KEYMOUSE') : (CONFIG.OUTPUT_MODE || 'KEYMOUSE');
    const isVirtualPad = (activeOut === 'DSE_VIRTUAL' || activeOut === 'X360_VIRTUAL');
    if ((currentAppMode === 'PAD' || currentAppMode === 'VIRTUAL' || isArcade) && isVirtualPad) {
        if (isArcade) CONFIG.BOOT_INTO_ARCADE = true;
        else CONFIG.BOOT_INTO_DASHBOARD = true;
        saveSettings(true);
        cleanup();
        setTimeout(() => {
            app.relaunch();
            app.quit();
        }, 800);
        return;
    }
    
    // KBM 및 마우스 탭일 때는 기존처럼 빠른 소프트 재시작
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('show-calibration-overlay');
    }
    cleanup();
    setTimeout(() => {
        initHardwareMouse();
        startEngine();
    }, 500);
});

// UI 화면 렌더링 시 현재 포트 상태 반환
ipcMain.handle('get-dongle-status', () => {
    return {
        gyroConnected: !!(gyroPort && gyroPort.isOpen),
        mouseConnected: !!(mousePort && mousePort.isOpen)
    };
});
// 🟢 [Pro 수술] UI의 설정 불러오기 요청(load-config)을 처리하는 수신처 복구
ipcMain.handle('load-config', async () => {
    try {
        return CONFIG || {};
    } catch (err) {
        console.error("🔥 설정 불러오기 에러:", err);
        return {};
    }
});

// 🟢 [신규] 앱 메타 정보 (개발 모드 여부: EXPORT DEFAULTS 버튼 노출 판정)
ipcMain.handle('get-app-meta', () => ({
    isPackaged: app.isPackaged
}));

// 🟢 [신규] 게임패드 통합 프로필 키맵 동기화
ipcMain.on('sync-pad-keymap', (e, keymap) => {
    if (currentAppMode === 'ARCADE') {
        if (keymap) {
            CONFIG.ARCADE_KEYMAP = deepClone(keymap);
            saveSettings();
        }
        return;
    }
    if (!CONFIG.PAD_PROFILES) ensurePadProfilesInitialized();
    const pid = PAD_PROFILE_IDS.includes(CONFIG.PAD_ACTIVE_PROFILE) ? CONFIG.PAD_ACTIVE_PROFILE : 'P1';
    if (CONFIG.PAD_PROFILES[pid] && keymap) {
        CONFIG.PAD_PROFILES[pid].keymap = deepClone(keymap);
        saveSettings();
    }
});

// 🟢 [신규] 게임패드 통합 프로필 이름 변경
ipcMain.on('rename-pad-profile', (e, { profileId, name }) => {
    if (!CONFIG.PAD_PROFILES) ensurePadProfilesInitialized();
    if (PAD_PROFILE_IDS.includes(profileId) && CONFIG.PAD_PROFILES[profileId] && name) {
        CONFIG.PAD_PROFILES[profileId].name = String(name).trim();
        saveSettings();
    }
});

// 🟢 [신규] 게임패드 통합 프로필 전환 (출력 모드 다르면 자동 안전 재시작, 같으면 즉시 무재부팅 스왑)
ipcMain.handle('switch-pad-profile', (e, { nextId, currentKeymap }) => {
    if (!CONFIG.PAD_PROFILES) ensurePadProfilesInitialized();
    if (!PAD_PROFILE_IDS.includes(nextId) || !CONFIG.PAD_PROFILES[nextId]) {
        return { ok: false };
    }

    const prevOutMode = CONFIG.OUTPUT_MODE || 'KEYMOUSE';
    syncWorkingToActivePadProfile(currentKeymap || null);

    const nextSlot = CONFIG.PAD_PROFILES[nextId];
    const nextOutMode = (nextSlot.config && nextSlot.config.OUTPUT_MODE) ? nextSlot.config.OUTPUT_MODE : 'KEYMOUSE';

    applyPadProfileToWorking(nextId);

    if (prevOutMode !== nextOutMode) {
        CONFIG.BOOT_INTO_DASHBOARD = true;
        saveSettings(true);
        console.log(`♻️ 통합 프로필 전환(${nextId}): 출력 모드 변경(${prevOutMode} -> ${nextOutMode})으로 안전 재시작합니다.`);
        cleanup();
        setTimeout(() => {
            app.relaunch();
            app.quit();
        }, 1500);
        return { ok: true, relaunch: true };
    }

    releaseAllMappedKeys();
    accX = 0; accY = 0;
    resetNative3dState();
    dsePrevSignX = 0; dsePrevSignY = 0;
    applyForceAdaptiveTriggers(true);
    syncDsuServerState();
    saveSettings();

    return {
        ok: true,
        relaunch: false,
        activeProfile: nextId,
        CONFIG,
        CALIBRATION,
        keymap: nextSlot.keymap || makeEmptyPadKeymap()
    };
});

// 🟢 [신규] 개발 모드 전용: 현재 세팅을 프로젝트 루트 defaults.json으로 출고값 박제 (개인 PC 종속값 자동 세탁)
ipcMain.handle('export-defaults', (e, currentKeymap) => {
    if (app.isPackaged) {
        return { ok: false, error: '배포 빌드에서는 사용할 수 없습니다.' };
    }
    try {
        syncWorkingToActivePadProfile(currentKeymap || null);
        const cleanConfig = deepClone(CONFIG);
        const cleanCal = deepClone(CALIBRATION);

        cleanConfig.TARGET_CONTROLLER = 'auto';
        cleanConfig.HAPTIC_DEVICE = 'WASAPI';
        cleanConfig.HAPTIC_CAPTURE_TARGET = 'ALL';
        cleanConfig.HIDHIDE_ENABLE = false;
        cleanConfig.HIDHIDE_MODE = 'INSTANT';
        cleanConfig._HIDHIDE_OWNED = [];
        cleanConfig.BOOT_INTO_DASHBOARD = false;
        cleanConfig.M_CUSTOM_LAYOUT = null;
        delete cleanConfig.padMapStore;
        delete cleanConfig.profiles;
        delete cleanConfig.lastActiveProfile;
        delete cleanConfig.profileNames;

        const outPath = getDefaultsFilePath(true);
        fs.writeFileSync(outPath, JSON.stringify({ CONFIG: cleanConfig, CALIBRATION: cleanCal }, null, 4), 'utf-8');
        console.log(`📦 [Defaults] 출고 기본값 저장 완료: ${outPath}`);
        return { ok: true, path: outPath };
    } catch (err) {
        console.error('❌ [Defaults] defaults.json 저장 실패:', err);
        return { ok: false, error: err.message };
    }
});

ipcMain.on('get-init', (e) => {
    e.returnValue = {
        CONFIG,
        CALIBRATION
    };
});

// [핵심] 설정 변경 시 메모리 업데이트 및 파일 즉시 저장
ipcMain.on('update-config', (e, data) => {
    const isPollingChange = data.hasOwnProperty('POLLING_RATE') && (CONFIG.POLLING_RATE !== data.POLLING_RATE);
    const isDeviceChange = data.hasOwnProperty('HAPTIC_DEVICE') && (CONFIG.HAPTIC_DEVICE !== data.HAPTIC_DEVICE);
    const isControllerChange = data.hasOwnProperty('TARGET_CONTROLLER') && (CONFIG.TARGET_CONTROLLER !== data.TARGET_CONTROLLER);

    Object.assign(CONFIG, data);
    if (
        data.hasOwnProperty('LUT_SIZE') || data.hasOwnProperty('DS4_LUT_SIZE') ||
        data.hasOwnProperty('M_FINE_TYPE') || data.hasOwnProperty('M_FINE_POWER') ||
        data.hasOwnProperty('M_FINE_OFFSET') || data.hasOwnProperty('M_SMOOTH_RANGE') ||
        data.hasOwnProperty('DS4_FINE_TYPE') || data.hasOwnProperty('DS4_FINE_POWER') ||
        data.hasOwnProperty('DS4_FINE_OFFSET') || data.hasOwnProperty('DS4_SMOOTH_RANGE') ||
        data.hasOwnProperty('LS_CURVE_MODE') || data.hasOwnProperty('RS_CURVE_MODE') ||
        data.hasOwnProperty('LS_CUSTOM_POINTS') || data.hasOwnProperty('RS_CUSTOM_POINTS')
    ) {
        updateGyroLUTs();
    }
    syncWorkingToActivePadProfile();
    saveSettings();

    if (isPollingChange || isDeviceChange || isControllerChange) {
        const isArcade = (currentAppMode === 'ARCADE');
        const activeOut = isArcade ? (CONFIG.ARCADE_OUTPUT_MODE || 'KEYMOUSE') : (CONFIG.OUTPUT_MODE || 'KEYMOUSE');
        const isVirtualPad = (activeOut === 'DSE_VIRTUAL' || activeOut === 'X360_VIRTUAL');
        if ((currentAppMode === 'PAD' || currentAppMode === 'VIRTUAL' || isArcade) && isVirtualPad) {
            if (isArcade) CONFIG.BOOT_INTO_ARCADE = true;
            else CONFIG.BOOT_INTO_DASHBOARD = true;
            saveSettings(true);
            cleanup();
            setTimeout(() => {
                app.relaunch();
                app.quit();
            }, 800);
            return;
        }

        console.log(`[Engine] Core Settings Changed. Restarting Engine...`);
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('show-calibration-overlay');
        cleanup();
        setTimeout(() => { 
            initHardwareMouse(); 
            startEngine(); 
        }, 500);
    }

    if (data.hasOwnProperty('HAPTIC_DEVICE')) {
        // 🟢 장치 전환 시 오디오 필터/엔벨로프 상태 초기화 (과거 잔향 튐 완벽 방지)
        stage1 = 0; stage2 = 0; envLow = 0.0; envHigh = 0.0;
        lastSentLow = -1; lastSentHigh = -1;
    }

    if (data.hasOwnProperty('HAPTIC_CAPTURE_TARGET')) {
        stage1 = 0; stage2 = 0; envLow = 0.0; envHigh = 0.0;
        applyHapticCaptureTarget();
    }

    if (data.hasOwnProperty('HAPTIC_ENABLE')) {
        if (!CONFIG.HAPTIC_ENABLE && controller) SDL_GameControllerRumble(controller, 0, 0, 0);
        // 🟢 WASAPI 작동 중에는 startEngine(5초 캘리브레이션)이 중복 호출되지 않도록 차단
        else if (CONFIG.HAPTIC_ENABLE && audioDevice === 0 && !isWasapiRunning) startEngine();
    }
    if (data.hasOwnProperty('MODE')) masterGyroState = false;
    if (data.hasOwnProperty('DSE_GYRO_MODE')) {
        releaseAllMappedKeys();
        accX = 0;
        accY = 0;
        resetNative3dState();
        dsePrevSignX = 0; dsePrevSignY = 0;
    }
    if (data.hasOwnProperty('DSE_GYRO_MODE') || data.hasOwnProperty('DSU_UDP_ENABLE') || data.hasOwnProperty('OUTPUT_MODE')) {
        syncDsuServerState();
    }

    if (
        data.hasOwnProperty('DS_SPEAKER_GAIN') ||
        data.hasOwnProperty('DS_HAPTIC_GAIN') ||
        data.hasOwnProperty('DS_HAPTIC_LOW_GAIN') ||
        data.hasOwnProperty('DS_HAPTIC_HIGH_GAIN') ||
        data.hasOwnProperty('DS_HAPTIC_BALANCE')
    ) {
        applyDSHapticTuningToDll();
    }
    if (data.hasOwnProperty('DS_ADAPTIVE_TRIGGER') && CONFIG.DS_ADAPTIVE_TRIGGER === false) {
        resetAdaptiveTriggers();
        applyForceAdaptiveTriggers(true);
    }
    if (
        data.hasOwnProperty('DS_FORCE_L2_MODE') || data.hasOwnProperty('DS_FORCE_L2_START') || data.hasOwnProperty('DS_FORCE_L2_FORCE') ||
        data.hasOwnProperty('DS_FORCE_R2_MODE') || data.hasOwnProperty('DS_FORCE_R2_START') || data.hasOwnProperty('DS_FORCE_R2_FORCE')
    ) {
        applyForceAdaptiveTriggers(true);
    }
    if (data.hasOwnProperty('HIDHIDE_ENABLE') || data.hasOwnProperty('HIDHIDE_MODE')) {
        if (CONFIG.HIDHIDE_ENABLE) {
            if (currentAppMode === 'PAD' || currentAppMode === 'VIRTUAL' || currentAppMode === 'ARCADE') hidHideApplyTarget();
            else if (CONFIG.HIDHIDE_MODE !== 'PERSISTENT') hidHideReleaseAll(false, true);
        } else {
            hidHideReleaseAll(false, true); // 🟢 체크 해제 시 지속 모드라도 즉시 강제 해제
        }
    }
});

// 🟢 [신규] 드롭다운 변경 시 앱을 안전하게 재시작하여 윈도우 OS 커널 꼬임 원천 차단!
ipcMain.on('update-config-and-relaunch', (e, data) => {
    if (!data.BOOT_INTO_ARCADE) {
        data.BOOT_INTO_DASHBOARD = true;
    }
    const kmSnap = data && data._activePadKeymap ? data._activePadKeymap : null;
    if (data && data._activePadKeymap) delete data._activePadKeymap;
    Object.assign(CONFIG, data);
    syncWorkingToActivePadProfile(kmSnap);
    saveSettings(true);

    console.log("♻️ 출력 모드 변경! 윈도우 OS 커널 꼬임 방지를 위해 앱을 재시작합니다.");
    
    cleanup();
    
    // 윈도우 드라이버 스택이 장치를 완전히 뱉어낼 수 있도록 1.5초 대기 후 재시작
    setTimeout(() => {
        app.relaunch();
        app.quit();
    }, 1500); 
});

// 🟢 [UI 업데이트용] 두 동글의 상태를 묶어서 UI로 쏴주는 도우미 함수
function broadcastDongleStatus() {
    if (mainWindow && !mainWindow.isDestroyed()) {
        const isMouseOpen = !!(mousePort && mousePort.isOpen);
        const bundledFw = getBundledMouseFirmware();
        let updateAvailable = false;

        if (isMouseOpen && bundledFw) {
            if (mouseFwInfo.legacy) {
                updateAvailable = true;
            } else if (mouseFwInfo.verified) {
                const curNum = mouseFwInfo.major * 100 + mouseFwInfo.minor;
                const newNum = bundledFw.major * 100 + bundledFw.minor;
                updateAvailable = newNum > curNum;
            }
        }

        const status = {
            gyroConnected: !!(gyroPort && gyroPort.isOpen),
            mouseConnected: isMouseOpen,
            mouseVerified: mouseFwInfo.verified,
            mouseFwVersion: mouseFwInfo.versionStr,
            mouseFwUpdateAvailable: updateAvailable,
            bundledFwVersion: bundledFw ? bundledFw.versionStr : null
        };
        mainWindow.webContents.send('dongle-status', status);
    }
}

// ==========================================
// 🟢 [W1000 Filter] 하드웨어 동글 데이터 전송
// ==========================================
function sendW1000PacketToDongle() {
    if (gyroPort && gyroPort.isOpen) {
        const gate  = Math.min(255, Math.round((CONFIG.HW_GATE || 0.0) * 50)); 
        const smoothing = Math.min(255, Math.round((CONFIG.HW_ALPHA || 0.6) * 250));  
        const beta  = 0; 
        const delta = 0;  
        
        // 🟢 [에러 픽스] useEMA 변수 부활
        const useEMA = (CONFIG.HW_USE_1EURO !== false) ? 1 : 0;

        // 🟢 [매직 헤더] 8바이트로 확장 및 0xFE, 0xEF 추가
        const packet = Buffer.alloc(8); 
        packet.writeUInt8(0xFE, 0); 
        packet.writeUInt8(0xEF, 1);
        packet.writeUInt8(0x53, 2); // 'S'
        packet.writeUInt8(gate, 3);
        packet.writeUInt8(smoothing, 4);
        packet.writeUInt8(beta, 5);
        packet.writeUInt8(delta, 6);
        packet.writeUInt8(useEMA, 7);

        gyroPort.write(packet);
    }
}

// UI에서 값이 변경될 때마다 파일에 저장하고 동글로 쏨
ipcMain.on('update-w1000', (e, data) => {
    Object.assign(CONFIG, data);
    saveSettings(); // JSON에 영구 저장
    sendW1000PacketToDongle(); // 동글로 실시간 즉시 전송
});

let isMouseWriting = false;
let pendingMouseConfig = false;
let pendingMouseKeymap = false;

function sendMousePacketToDongle() {
    if (!mousePort || !mousePort.isOpen || !isAntarcticaDongleActive) return;

    if (isMouseWriting || isWriting) {
        pendingMouseConfig = true; 
        return;
    }

    isMouseWriting = true; 
    pendingMouseConfig = false; 

    // 💥 [핵심 삭제] Target DPI(안타티카 DPI)와 Ratio 변환 수식 완전 삭제!
    // 이제 물리 DPI와 상관없이, 유저가 슬라이더에 입력한 배율 수치가 1:1로 정직하게 동글에 전송됩니다.

    // 🟢 [PHYSICAL DPI 정규화] 1600 DPI 기준(1.0x)으로 AE 필터·파인튜닝 속도 임계값 자동 스케일링 (가속은 순수 counts/ms 유지)
    const realDpi = Math.max(100, Number(CONFIG.M_REAL_DPI) || 1600);
    const dpiScale = realDpi / 1600.0;

    const angleOffset = Math.min(127, Math.max(-128, Math.round(CONFIG.M_ANGLE_OFFSET || 0.0))); 
    const angleSnap = Math.min(255, Math.round((CONFIG.M_ANGLE_SNAP || 0.0) * 250)); 
    
    const useExt16 = supportsExtendedTuningPacket();
    const maxSpeedU = useExt16 ? 65535 : 255;

    const rawFilterFull = CONFIG.M_FILTER_FULL !== undefined ? Number(CONFIG.M_FILTER_FULL) : 0.0;
    const rawFilterOff = CONFIG.M_FILTER_OFF !== undefined ? Number(CONFIG.M_FILTER_OFF) : 0.0;
    const filterFull = rawFilterFull > 0 ? Math.max(1, Math.min(maxSpeedU, Math.round(rawFilterFull * dpiScale * 50))) : 0; 
    const filterOff = rawFilterOff > 0 ? Math.max(1, Math.min(maxSpeedU, Math.round(rawFilterOff * dpiScale * 10))) : 0; 
    const minWeight = Math.min(255, Math.round((CONFIG.M_MIN_WEIGHT !== undefined ? CONFIG.M_MIN_WEIGHT : 0.0) * 100)); 
    const stabPower = Math.min(255, Math.round((CONFIG.M_STAB_POWER !== undefined ? CONFIG.M_STAB_POWER : 0.0) * 100));
    // 🟢 가속 엔진 제거: 동글 펌웨어 호환을 위해 중립(1.0x) 고정 전송
    const baseY = 100;
    const microY = 100;
    const capY = 50;
    const microX = 50;
    const capX = 100;
    const weight = 50;

    // 🟢 파인 튜닝 자동 바이패스: Power > 0 && Smooth Range > 0 시 자동 512 LUT (Level 2), 아니면 0 (Raw Bypass)
    let uiHwFinePower = CONFIG.M_HW_FINE_POWER !== undefined ? parseFloat(CONFIG.M_HW_FINE_POWER) : 0.0;
    let mappedHwFinePower = 1.0 + (uiHwFinePower * 2.0);

    const plotSmoothRange = CONFIG.M_HW_SMOOTH_RANGE !== undefined ? Number(CONFIG.M_HW_SMOOTH_RANGE) : 0.0;
    const plotFineOffset = CONFIG.M_HW_FINE_OFFSET !== undefined ? Number(CONFIG.M_HW_FINE_OFFSET) : 0.0;
    const isHwFineActive = (uiHwFinePower > 0.001 && plotSmoothRange > 0.001);

    const hwFinePower = Math.min(255, Math.round((isHwFineActive ? mappedHwFinePower : 1.0) * 10));
    const hwSmoothRange = isHwFineActive ? Math.max(1, Math.min(maxSpeedU, Math.round(plotSmoothRange * dpiScale * 20))) : 0;
    const hwFineOffset = isHwFineActive && plotFineOffset > 0 ? Math.max(1, Math.min(maxSpeedU, Math.round(plotFineOffset * dpiScale * 10))) : 0;

    const m_lut_level = isHwFineActive ? 2 : 0;
    
    // 🟢 [수정됨] 하드웨어 동글용 파인튜닝 타입 변수 추출 (CURVE=0, LINEAR=1, SOFT_LINEAR=2)
    let hwFineType = 0;
    if (CONFIG.M_HW_FINE_TYPE === "LINEAR") hwFineType = 1;
    else if (CONFIG.M_HW_FINE_TYPE === "SOFT_LINEAR") hwFineType = 2; // 🟢 신규 배정

    let packet;
    if (useExt16) {
        packet = Buffer.alloc(22);
        packet.writeUInt8(0x5C, 0);
        packet.writeInt8(angleOffset, 1);
        packet.writeUInt8(angleSnap, 2);
        packet.writeUInt16LE(filterFull, 3);
        packet.writeUInt16LE(filterOff, 5);
        packet.writeUInt8(minWeight, 7);
        packet.writeUInt8(stabPower, 8);
        packet.writeUInt8(baseY, 9);
        packet.writeUInt8(microX, 10);
        packet.writeUInt8(microY, 11);
        packet.writeUInt8(capX, 12);
        packet.writeUInt8(capY, 13);
        packet.writeUInt8(weight, 14);
        packet.writeUInt8(hwFinePower, 15);
        packet.writeUInt16LE(hwSmoothRange, 16);
        packet.writeUInt8(m_lut_level, 18);
        packet.writeUInt8(hwFineType, 19);
        packet.writeUInt16LE(hwFineOffset, 20);
    } else {
        packet = Buffer.alloc(18);
        packet.writeUInt8(0x54, 0); 
        packet.writeInt8(angleOffset, 1);
        packet.writeUInt8(angleSnap, 2); 
        packet.writeUInt8(filterFull, 3); 
        packet.writeUInt8(filterOff, 4); 
        packet.writeUInt8(minWeight, 5); 
        packet.writeUInt8(stabPower, 6); 
        packet.writeUInt8(baseY, 7); 
        packet.writeUInt8(microX, 8); 
        packet.writeUInt8(microY, 9); 
        packet.writeUInt8(capX, 10); 
        packet.writeUInt8(capY, 11); 
        packet.writeUInt8(weight, 12); 
        packet.writeUInt8(hwFinePower, 13);   
        packet.writeUInt8(hwSmoothRange, 14); 
        packet.writeUInt8(m_lut_level, 15); 
        packet.writeUInt8(hwFineType, 16); // 타입
        packet.writeUInt8(hwFineOffset, 17); // 🟢 배열 마지막(18번째)에 오프셋 장전!
    }

    let finalOutPacket = packet;
    if (supportsMouseSpacePacket()) {
        const spaceMode = (CONFIG.M_SPACE_MODE === "VECTORING_2") ? 2 : ((CONFIG.M_SPACE_MODE === "VECTORING") ? 1 : 0);
        const vecStr = Math.min(85, Math.max(0, Math.round((Number(CONFIG.M_VEC_STRENGTH) || 0.0) * 100)));
        finalOutPacket = Buffer.concat([packet, Buffer.from([0x5F, spaceMode, vecStr])]);
    }
        if (supportsMouseClickDampPacket()) {
        const cdEn = CONFIG.M_CDAMP_ENABLE ? 1 : 0;
        const cdX = Math.min(100, Math.max(0, Math.round(Number(CONFIG.M_CDAMP_X_PCT) || 0)));
        const cdY = Math.min(100, Math.max(0, Math.round(Number(CONFIG.M_CDAMP_Y_PCT) || 0)));
        const cdMs = Math.min(200, Math.max(5, Math.round(Number(CONFIG.M_CDAMP_MS) || 15)));
        const cdMask = (Number(CONFIG.M_CDAMP_MASK ?? 31) & 0x1F);
        const cdRel = CONFIG.M_CDAMP_RELEASE ? 1 : 0;
        finalOutPacket = Buffer.concat([finalOutPacket, Buffer.from([0x63, cdEn, cdX, cdY, cdMs, cdMask, cdRel])]);
    }


    mousePort.write(finalOutPacket, (err) => {
        isMouseWriting = false;
        if (err) {
            safelyDestroyPort(mousePort);
            mousePort = null;
            broadcastDongleStatus();
        } else if (pendingMouseConfig) {
            sendMousePacketToDongle();
        } else if (pendingMouseKeymap) {
            sendMouseKeymapToDongle();
        }
    });
}
// 4. UI에서 마우스 슬라이더를 움직일 때마다 호출됨
// 🟢 [수정됨] 실시간 슬라이더 조작 시 (동글로 쏘기만 함)
ipcMain.on('update-mouse-tuning', (e, data) => {
    Object.assign(CONFIG, data);
    sendMousePacketToDongle(); 
});

// 🟢 [신규] 마우스 하드웨어 키맵 직렬화(0x5D/0x5E) 및 동글 실시간 전송
const MOUSE_SRC_BTN_MAP = {
    'LeftClick': 0,
    'RightClick': 1,
    'MiddleClick': 2,
    'Side1': 3,
    'Side2': 4,
    'WheelUp': 5,
    'WheelDown': 6
};

function encodeMouseOutputKey(keyStr) {
    if (!keyStr) return { type: 0, code: 0 };
    if (keyStr === 'MouseLeft') return { type: 3, code: 1 };
    if (keyStr === 'MouseRight') return { type: 3, code: 2 };
    if (keyStr === 'MouseMiddle') return { type: 3, code: 4 };
    if (keyStr === 'MouseX1') return { type: 3, code: 8 };
    if (keyStr === 'MouseX2') return { type: 3, code: 16 };
    if (keyStr === 'MouseWheelUp') return { type: 4, code: 1 };
    if (keyStr === 'MouseWheelDown') return { type: 4, code: 2 };
    if (MODIFIER_MAP[keyStr]) return { type: 2, code: MODIFIER_MAP[keyStr] };
    if (HID_MAP[keyStr]) return { type: 1, code: HID_MAP[keyStr] };
    return { type: 0, code: 0 };
}

function sendMouseKeymapToDongle() {
    if (!mousePort || !mousePort.isOpen || !isAntarcticaDongleActive) return;
    if (isMouseWriting || isWriting) {
        pendingMouseKeymap = true;
        return;
    }

    const km = CONFIG.MOUSE_KEYMAP || { enabled: false, holdMs: 250, rules: [] };
    const enabled = km.enabled ? 1 : 0;
    const holdMs = Math.max(50, Math.min(2000, Math.round(Number(km.holdMs) || 250)));
    const flatRules = [];

    const pushRule = (srcBtnName, modeStr, shiftSrc, keyStr) => {
        if (flatRules.length >= 24) return;
        const src = MOUSE_SRC_BTN_MAP[srcBtnName];
        if (src === undefined) return;
        // 🟢 기본 레이어 좌클릭 보호
        if (shiftSrc === 255 && src === 0) return;

        let mode = 0;
        if (modeStr === 'hold') mode = 1;
        else if (modeStr === 'shift' && shiftSrc === 255) mode = 2;

        // 휠은 Normal(0)만 허용
        if (src === 5 || src === 6) mode = 0;

        const out = encodeMouseOutputKey(keyStr);
        // Normal/Hold는 출력 키가 지정된 항목만 전송 (Shift는 단독 가능)
        if (mode !== 2 && out.type === 0) return;

        flatRules.push({ src, mode, shiftSrc, outType: out.type, outCode: out.code });
    };

    if (Array.isArray(km.rules)) {
        for (const item of km.rules) {
            if (!item) continue;
            pushRule(item.srcBtn, item.mode, 255, item.key);
            if (item.mode === 'shift' && Array.isArray(item.children)) {
                const parentSrc = MOUSE_SRC_BTN_MAP[item.srcBtn];
                if (parentSrc !== undefined && parentSrc >= 1 && parentSrc <= 4) {
                    for (const child of item.children) {
                        if (!child || child.srcBtn === item.srcBtn) continue;
                        pushRule(child.srcBtn, child.mode === 'hold' ? 'hold' : 'normal', parentSrc, child.key);
                    }
                }
            }
        }
    }

    const totalBuf = Buffer.alloc(5 + flatRules.length * 7);
    totalBuf.writeUInt8(0x5D, 0);
    totalBuf.writeUInt8(enabled, 1);
    totalBuf.writeUInt16LE(holdMs, 2);
    totalBuf.writeUInt8(flatRules.length, 4);

    for (let i = 0; i < flatRules.length; i++) {
        const r = flatRules[i];
        const off = 5 + i * 7;
        totalBuf.writeUInt8(0x5E, off);
        totalBuf.writeUInt8(i, off + 1);
        totalBuf.writeUInt8(r.src, off + 2);
        totalBuf.writeUInt8(r.mode, off + 3);
        totalBuf.writeUInt8(r.shiftSrc, off + 4);
        totalBuf.writeUInt8(r.outType, off + 5);
        totalBuf.writeUInt8(r.outCode, off + 6);
    }

    isMouseWriting = true;
    pendingMouseKeymap = false;
    mousePort.write(totalBuf, (err) => {
        isMouseWriting = false;
        if (err) {
            safelyDestroyPort(mousePort);
            mousePort = null;
            broadcastDongleStatus();
        } else if (pendingMouseConfig) {
            sendMousePacketToDongle();
        } else if (pendingMouseKeymap) {
            sendMouseKeymapToDongle();
        }
    });
}

ipcMain.on('update-mouse-keymap', (e, payload) => {
    if (payload.MOUSE_KEYMAP) CONFIG.MOUSE_KEYMAP = payload.MOUSE_KEYMAP;
    if (payload.MOUSE_PROFILES) CONFIG.MOUSE_PROFILES = payload.MOUSE_PROFILES;
    if (payload.MOUSE_ACTIVE_PROFILE) CONFIG.MOUSE_ACTIVE_PROFILE = payload.MOUSE_ACTIVE_PROFILE;
    if (payload.MOUSE_PROFILE_NAMES) CONFIG.MOUSE_PROFILE_NAMES = payload.MOUSE_PROFILE_NAMES;
    saveSettings();
    sendMouseKeymapToDongle();
});

let m360RotateTimer = null;
let m360Hotkey = null;
let m360ArmMode = 'NONE'; // 'NONE' | 'MEASURE_ARMED' | 'MEASURING' | 'ROTATE_ARMED'
let m360RotateCounts = 0;

function clearM360Hotkey(sendCancelToDongle = false) {
    if (m360Hotkey) {
        try { globalShortcut.unregister(m360Hotkey); } catch (e) {}
        m360Hotkey = null;
    }
    m360ArmMode = 'NONE';
    if (sendCancelToDongle && mousePort && mousePort.isOpen) {
        mousePort.write(Buffer.from([0x60, 0]));
    }
}

function runMouse360Rotate(rawCounts) {
    if (!mousePort || !mousePort.isOpen) return;
    if (m360RotateTimer) { clearInterval(m360RotateTimer); m360RotateTimer = null; }

    const total = Math.max(-500000, Math.min(500000, Math.round(Number(rawCounts) || 0)));
    if (total === 0) return;

    mousePort.write(Buffer.from([0x60, 0]));
    setTimeout(() => {
        if (!mousePort || !mousePort.isOpen) return;
        const STEPS = 100;
        let step = 0;
        let sent = 0;
        const perStep = total / STEPS;
        let accum = 0;

        m360RotateTimer = setInterval(() => {
            if (!mousePort || !mousePort.isOpen) {
                clearInterval(m360RotateTimer);
                m360RotateTimer = null;
                return;
            }
            step++;
            let dx = 0;
            if (step >= STEPS) {
                dx = total - sent;
                clearInterval(m360RotateTimer);
                m360RotateTimer = null;
            } else {
                accum += perStep;
                dx = Math.trunc(accum);
                accum -= dx;
            }
            sent += dx;

            if (dx !== 0) {
                const clamped = Math.max(-32767, Math.min(32767, dx));
                const pkt = Buffer.alloc(9);
                pkt.writeUInt8(0xFE, 0);
                pkt.writeUInt8(0xEF, 1);
                pkt.writeUInt8(0x4D, 2);
                pkt.writeUInt8(0, 3);
                pkt.writeInt16LE(clamped, 4);
                pkt.writeInt16LE(0, 6);
                pkt.writeInt8(0, 8);
                mousePort.write(pkt);
            }

            if (step >= STEPS && mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('mouse-360-rotate-done', { total });
            }
        }, 8);
    }, 15);
}

ipcMain.on('mouse-360-arm', (e, payload) => {
    clearM360Hotkey(true);
    if (!payload || !payload.mode || payload.mode === 'NONE') return;
    if (!mousePort || !mousePort.isOpen) return;

    const key = payload.key || 'F9';
    m360RotateCounts = Math.round(Number(payload.counts) || 0);
    m360ArmMode = (payload.mode === 'ROTATE') ? 'ROTATE_ARMED' : 'MEASURE_ARMED';

    const ok = globalShortcut.register(key, () => {
        if (!mousePort || !mousePort.isOpen) {
            clearM360Hotkey(false);
            return;
        }
        if (m360ArmMode === 'MEASURE_ARMED') {
            m360ArmMode = 'MEASURING';
            mousePort.write(Buffer.from([0x60, 1])); // 측정 시작
        } else if (m360ArmMode === 'MEASURING') {
            clearM360Hotkey(false);
            mousePort.write(Buffer.from([0x60, 2])); // 측정 종료 & 카운트 수신
        } else if (m360ArmMode === 'ROTATE_ARMED') {
            const cts = m360RotateCounts;
            clearM360Hotkey(false);
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('mouse-360-meas', { state: 1, counts: 0 });
            }
            runMouse360Rotate(cts);
        }
    });

    if (ok) {
        m360Hotkey = key;
    } else {
        m360ArmMode = 'NONE';
        console.warn(`⚠️ [360°] 전역 단축키(${key}) 등록 실패`);
    }
});


ipcMain.on('mouse-sniff-toggle', (e, enable) => {
    if (!mousePort || !mousePort.isOpen) return;
    const pkt = Buffer.from([0x55, enable ? 1 : 0]);
    if (enable) {
        mousePort.set({ dtr: true, rts: true }, () => {
            setTimeout(() => {
                if (mousePort && mousePort.isOpen) mousePort.write(pkt);
            }, 30);
        });
    } else {
        mousePort.write(pkt);
    }
});

function sendCustomLayoutPacket(layout) {
    if (!mousePort || !mousePort.isOpen) return;
    const pkt = Buffer.alloc(14);
    pkt.writeUInt8(0x56, 0);
    pkt.writeUInt8(layout?.enabled ? 1 : 0, 1);
    pkt.writeUInt8(layout?.hasReportId ? 1 : 0, 2);
    pkt.writeUInt8((layout?.reportId ?? 0) & 0xFF, 3);
    pkt.writeUInt8((layout?.expectedLen ?? 0) & 0xFF, 4);
    pkt.writeUInt8((layout?.btnBitOff ?? 0) & 0xFF, 5);
    pkt.writeUInt8((layout?.btnBits ?? 0) & 0xFF, 6);
    pkt.writeUInt8((layout?.xBitOff ?? 0) & 0xFF, 7);
    pkt.writeUInt8((layout?.xBits ?? 0) & 0xFF, 8);
    pkt.writeUInt8((layout?.yBitOff ?? 0) & 0xFF, 9);
    pkt.writeUInt8((layout?.yBits ?? 0) & 0xFF, 10);
    pkt.writeUInt8((layout?.wBitOff ?? 0) & 0xFF, 11);
    pkt.writeUInt8((layout?.wBits ?? 0) & 0xFF, 12);
    pkt.writeUInt8((layout?.targetProto ?? 255) & 0xFF, 13);
    mousePort.write(pkt);
}

ipcMain.on('mouse-custom-layout', (e, layout) => {
    CONFIG.M_CUSTOM_LAYOUT = layout?.enabled ? layout : null;
    saveSettings();
    sendCustomLayoutPacket(layout);
});

ipcMain.on('mouse-custom-layout-save', (e, layout) => {
    CONFIG.M_CUSTOM_LAYOUT = layout?.enabled ? layout : null;
    saveSettings();
    if (!mousePort || !mousePort.isOpen) return;
    sendCustomLayoutPacket(layout);
    setTimeout(() => {
        if (!mousePort || !mousePort.isOpen) return;
        mousePort.write(Buffer.from([0x59, 0x53, 0x41, 0x56])); // YSAV EEPROM 커밋
    }, 150);
});

// 🟢 [신규 추가] 슬라이더에서 마우스를 뗐을 때 파일에 영구 저장
ipcMain.on('save-mouse-tuning-file', () => {
    // 1. PC 하드디스크 파일 저장은 즉시 실행 (빠르고 렉 없음)
    saveSettings(); 
    
    // 🛑 [삭제] 500ms 뒤 동글 EEPROM에 자동 저장(0x59)하는 로직 완전 삭제!
    // 동글 저장은 오직 유저가 튜닝을 마치고 [SAVE] 버튼을 직접 눌렀을 때만 작동하게 만듭니다.
});

ipcMain.on('update-cal', (e, data) => {
    // 1. 데드존 데이터는 CONFIG로 직행 (독립 관리)
    for (let key in data) {
        if (key.startsWith('DEADZONE_')) {
            const axis = key.split('_')[1];
            if (!CONFIG.DEADZONES) CONFIG.DEADZONES = {
                0: 0.0,
                1: 0.0,
                2: 0.0
            };
            CONFIG.DEADZONES[axis] = parseFloat(data[key]);
        } else {
            // 2. 기존 필터 값들은 CALIBRATION에서 독립 관리
            CALIBRATION[key] = data[key];
        }
    }

    // 💡 [버그 픽스] 레거시 필터(filterX, filterY) 갱신 시도 로직 완전 삭제!

    // 3. [핵심] 설정 영구 저장!
    syncWorkingToActivePadProfile();
    saveSettings();
});

let isMapping = false;
let isMasterMapping = false; // 🟢 신규: 마스터 여부를 가리는 절대 플래그

// 🟢 [신규] 자이로 미세조정 자동 캘리브레이션 전용 상태 (Windows 마우스 간섭 0%)
let isGyroMicroCalib = false;
let gyroCalibAeRef = 0;
let gyroCalibBaseLpfX = 0;
let gyroCalibBaseLpfY = 0;
let gyroCalibZeroMs = 0;
let gyroCalibRevAccX = 0;
let gyroCalibRevAccY = 0;
let gyroCalibAccumDx = 0;
let gyroCalibAccumDy = 0;
let gyroCalibLastSend = 0;
let gyroCalibPrevSx = 0;
let gyroCalibPrevSy = 0;
let gyroCalibReversals = 0;
let gyroCalibPrevStartBtn = false;
let gyroCalibPrevCancelBtn = false;

// 🟢 [Anatomical Space] 2초 손목 주축 학습 (Power Iteration + Gram-Schmidt 직교화)
let anatCalibPhase = 'IDLE'; // 'IDLE' | 'HORIZ' | 'VERT'
let anatSamplesX = [];
let anatSamplesY = [];
let anatTimer1 = null;
let anatTimer2 = null;

function extractPrincipalAxis(pts, initVec, signIdx) {
    let c00 = 0, c01 = 0, c02 = 0, c11 = 0, c12 = 0, c22 = 0;
    for (let i = 0; i < pts.length; i++) {
        const x = pts[i][0], y = pts[i][1], z = pts[i][2];
        c00 += x * x; c01 += x * y; c02 += x * z;
        c11 += y * y; c12 += y * z; c22 += z * z;
    }
    let vx = initVec[0], vy = initVec[1], vz = initVec[2];
    for (let it = 0; it < 15; it++) {
        const nx = c00 * vx + c01 * vy + c02 * vz;
        const ny = c01 * vx + c11 * vy + c12 * vz;
        const nz = c02 * vx + c12 * vy + c22 * vz;
        const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
        if (len < 1e-8) return initVec.slice();
        vx = nx / len; vy = ny / len; vz = nz / len;
    }
    const v = [vx, vy, vz];
    if (v[signIdx] < 0) { v[0] = -v[0]; v[1] = -v[1]; v[2] = -v[2]; }
    return v;
}

ipcMain.on('start-anatomical-calib', () => {
    if (!controller || SDL_GameControllerGetAttached(controller) === 0) {
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('anatomical-calib-status', { phase: 'ERROR', msg: '컨트롤러가 연결되어 있지 않습니다.' });
        }
        return;
    }
    if (anatTimer1) clearTimeout(anatTimer1);
    if (anatTimer2) clearTimeout(anatTimer2);

    anatSamplesX = [];
    anatSamplesY = [];
    anatCalibPhase = 'HORIZ';
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('anatomical-calib-status', { phase: 'HORIZ', msg: '1/2단계 (5초): 평소 그립으로 좌우(수평)로 자연스럽게 흔들어 주세요...' });
    }

    anatTimer1 = setTimeout(() => {
        anatCalibPhase = 'VERT';
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('anatomical-calib-status', { phase: 'VERT', msg: '2/2단계 (5초): 이번엔 상하(수직)로 자연스럽게 움직여 주세요...' });
        }

        anatTimer2 = setTimeout(() => {
            anatCalibPhase = 'IDLE';
            const ux = extractPrincipalAxis(anatSamplesX, [0, 1, 0], 1);
            const rawUy = extractPrincipalAxis(anatSamplesY, [1, 0, 0], 0);

            // Gram-Schmidt 직교화 (uy에서 ux 성분 제거)
            const dot = rawUy[0] * ux[0] + rawUy[1] * ux[1] + rawUy[2] * ux[2];
            let uyx = rawUy[0] - dot * ux[0];
            let uyy = rawUy[1] - dot * ux[1];
            let uyz = rawUy[2] - dot * ux[2];
            const uLen = Math.sqrt(uyx * uyx + uyy * uyy + uyz * uyz);
            const uy = (uLen > 0.1) ? [uyx / uLen, uyy / uLen, uyz / uLen] : [1, 0, 0];

            CONFIG.ANATOMICAL_UX = ux.map(v => Math.round(v * 10000) / 10000);
            CONFIG.ANATOMICAL_UY = uy.map(v => Math.round(v * 10000) / 10000);
            syncWorkingToActivePadProfile();
            saveSettings();

            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('anatomical-calib-status', {
                    phase: 'DONE',
                    ux: CONFIG.ANATOMICAL_UX,
                    uy: CONFIG.ANATOMICAL_UY
                });
            }
        }, 5000);
    }, 5000);
});

ipcMain.on('gyro-micro-calib-state', (e, active) => {
    isGyroMicroCalib = !!active;
    if (isGyroMicroCalib) releaseAllMappedKeys();
    gyroCalibAeRef = 0;
    gyroCalibBaseLpfX = 0;
    gyroCalibBaseLpfY = 0;
    gyroCalibZeroMs = 0;
    gyroCalibRevAccX = 0;
    gyroCalibRevAccY = 0;
    gyroCalibAccumDx = 0;
    gyroCalibAccumDy = 0;
    gyroCalibLastSend = 0;
    gyroCalibPrevSx = 0;
    gyroCalibPrevSy = 0;
    gyroCalibReversals = 0;
    gyroCalibPrevStartBtn = false;
    gyroCalibPrevCancelBtn = false;
    accX = 0;
    accY = 0;
});

// 문 1: 마스터 설정 전용
ipcMain.on('start-mapping-master', () => {
    isMapping = true;
    isMasterMapping = true; // 마스터 권한 ON
});

// 문 2: 키매퍼 설정 전용
ipcMain.on('start-mapping-keymapper', () => {
    isMapping = true;
    isMasterMapping = false; // 마스터 권한 OFF (절대 덮어씌우지 않음)
});
let calibDelayTimer = null;
let calibEndTimer = null;

function clearCalibrationTimers() {
    if (calibDelayTimer) { clearTimeout(calibDelayTimer); calibDelayTimer = null; }
    if (calibEndTimer) { clearTimeout(calibEndTimer); calibEndTimer = null; }
}

// [Antarctica] 보정 제어 로직
function runCalibration() {
    clearCalibrationTimers();
    if (!controller || SDL_GameControllerGetAttached(controller) === 0) return;

    isCal = false;
    isCaling = true;
    samples = [];
    stickSamplesRx = [];
    stickSamplesRy = [];
    
    broadcastDeviceName();

    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('status-update', {
        type: 'CALIBRATING'
    });
    
    calibEndTimer = setTimeout(() => {
        calibEndTimer = null;
        // 🟢 보정 도중 패드가 끊겼다면 READY 신호 및 영점 덮어쓰기 중단
        if (!controller || SDL_GameControllerGetAttached(controller) === 0) {
            isCaling = false;
            return;
        }
        if (samples.length > 0) {
            // 3개 축(p, y, r) 모두 합산
            const sum = samples.reduce((a, b) => ({
                p: a.p + b.p,
                y: a.y + b.y,
                r: a.r + b.r // r(Roll) 추가
            }), {
                p: 0,
                y: 0,
                r: 0
            });

            // 배열 bias[3]에 각각 저장 (0:Pitch, 1:Yaw, 2:Roll)
            bias[0] = sum.p / samples.length;
            bias[1] = sum.y / samples.length;
            bias[2] = sum.r / samples.length;

            // 🟢 [스틱 0점 확정] 5초 동안 모은 우스틱 값들의 평균을 내서 '이 패드의 고질적인 틀어짐(Bias)'으로 박제합니다!
            if (stickSamplesRx.length > 0) {
                let sumRx = stickSamplesRx.reduce((a, b) => a + b, 0);
                let sumRy = stickSamplesRy.reduce((a, b) => a + b, 0);
                rightStickBias.x = sumRx / stickSamplesRx.length;
                rightStickBias.y = sumRy / stickSamplesRy.length;
                
                // 💥 [핵심 방어막] 보정 중 유저가 스틱을 비틀어 오염되었다면, 강제로 0점 초기화!
                if (Math.abs(rightStickBias.x) > 3000 || Math.abs(rightStickBias.y) > 3000) {
                    console.log("⚠️ 우스틱 0점 오염 감지! 강제로 중앙으로 초기화합니다.");
                    rightStickBias.x = 0;
                    rightStickBias.y = 0;
                } else {
                    console.log("🎮 우스틱 0점 자동 보정 완료:", rightStickBias);
                }
            }
            // 다음 캘리브레이션을 위해 배열 비워주기
            stickSamplesRx = [];
            stickSamplesRy = [];

            console.log("Calibration Completed:", bias);
        }
        isCaling = false;
        isCal = true;
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('status-update', {
            type: 'READY'
        });
    }, 5000);
}
ipcMain.on('recalibrate-req', () => {
    runCalibration();
});

// [추가된 부분] 수동 재연결 요청 처리
// [최종 안정화 버전] 수동 재연결 요청 처리
// 🟢 [통합 재연결] 수동 재연결 요청 시 물리 패드 먼저 잡고 가상 패드까지 완벽 재연결!
// 🟢 [통합 재연결] 가상 패드 모드일 때는 하드 리부트(앱 재실행)로 프로토콜을 100% 되살립니다!
ipcMain.on('reconnect-req', () => {
    console.log("[Engine] 패드 슬립/배터리 방전 후 수동 재연결 요청!");

    const isArcade = (currentAppMode === 'ARCADE');
    const activeOut = isArcade ? (CONFIG.ARCADE_OUTPUT_MODE || 'KEYMOUSE') : (CONFIG.OUTPUT_MODE || 'KEYMOUSE');
    const isVirtualPad = (activeOut === 'DSE_VIRTUAL' || activeOut === 'X360_VIRTUAL');

    // 🟢 DSE / X360 가상 패드 모드일 때는 현재 모드(ARCADE / DASHBOARD)를 유지하며 안전 재실행
    if (isVirtualPad) {
        if (isArcade) CONFIG.BOOT_INTO_ARCADE = true;
        else CONFIG.BOOT_INTO_DASHBOARD = true;
        saveSettings(true);
        cleanup();
        setTimeout(() => {
            app.relaunch();
            app.quit();
        }, 800);
        return;
    }

    // 일반 KBM 모드일 때는 빠른 소프트 재연결 유지
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('show-calibration-overlay');
    }
    
    cleanup(); 
    
    setTimeout(() => {
        initHardwareMouse();
        startEngine();
    }, 500);
});
// 👇👇 [여기에 추가] 실시간 매핑 데이터 수신 로직 👇👇
let liveMapping = null;
let previousKeyStates = {}; // 키가 계속 눌려있는지 추적하여 연타를 방지함
let tpStartX = 0,
    tpStartY = 0;
let isTpTouching = false;
let activeSwipeKey = null;

let padPrevStates = {};
let padPressTimes = {}; // 버튼을 누르기 시작한 시간 기록
let padHoldFired = {}; // 꾹 눌러서 이미 롱프레스가 터졌는지 기억
let shortPressKeepAlive = {};
let padToggleStates = {}; // 🟢 토글 모드 ON/OFF 상태

// 🟢 [신규] 패드 끊김 / 모드 전환 / 프로필 변경 시 눌려있던 키보드·마우스 신호 일괄 해제
function releaseAllMappedKeys() {
    // 🟢 fireKey가 상태를 비우기 전에 하드웨어 입력 잔존 여부를 먼저 기록
    const hadHwInput = (
        pressedHidKeys.size > 0 ||
        currentModifiers !== 0 ||
        currentMouseButtons !== 0 ||
        currentMouseWheel !== 0 ||
        Object.keys(previousKeyStates).length > 0
    );

    for (let key in previousKeyStates) {
        if (previousKeyStates[key]) fireKey(key, false);
    }
    previousKeyStates = {};
    shortPressKeepAlive = {};
    padToggleStates = {};
    padPrevStates = {};
    padPressTimes = {};
    padHoldFired = {};
    isTpTouching = false;
    activeSwipeKey = null;
    resetSaberPaddles();
    isMapping = false;
    isMasterMapping = false;

    // 동글 연결 상태에서 잔여 입력이 남지 않도록 즉시 빈 패킷 송출
    const kbmPort = getActiveKbmDonglePort();
    if (kbmPort && hadHwInput) {
        currentModifiers = 0;
        pressedHidKeys.clear();
        currentMouseButtons = 0;
        currentMouseWheel = 0;
        lastSentMouseButtons = 0;
        try {
            const kbRelease = Buffer.alloc(11);
            kbRelease.writeUInt8(0xFE, 0); kbRelease.writeUInt8(0xEF, 1); kbRelease.writeUInt8(0x4B, 2);
            const mouseRelease = Buffer.alloc(9);
            mouseRelease.writeUInt8(0xFE, 0); mouseRelease.writeUInt8(0xEF, 1); mouseRelease.writeUInt8(0x4D, 2);
            kbmPort.write(Buffer.concat([kbRelease, mouseRelease]));
        } catch (e) {}
    } else {
        currentModifiers = 0;
        pressedHidKeys.clear();
        currentMouseButtons = 0;
        currentMouseWheel = 0;
        lastSentMouseButtons = -1;
    }
    global.kbQueue = [];
}

let scratchKeyStates = {};
let scratchPadStates = {};
const activeChildrenBuf = [];
const targetMappingsBuf = [];
const childPadBtnSet = new Set();
const holdPadBtnSet = new Set();
const virtualPadOutSet = new Set();      // 가상 패드 출력용 (Pad:Cross, Pad:A 등)
const suppressedPhysBtnSet = new Set();  // 리매핑된 물리 버튼의 원본 패스스루 차단용

function prepareBtnMapping(b) {
    if (!b) return;
    b._mode = (b.mode || 'normal').toLowerCase().trim();
    b._isGyro = (b._mode === 'gyro_on' || b._mode === 'gyro_off');
    if (b.padBtn) {
        if (PAD_BTN_IDX[b.padBtn] !== undefined) b._padIdx = PAD_BTN_IDX[b.padBtn];
        else if (b.padBtn.startsWith('B') && !isNaN(b.padBtn.substring(1))) b._padIdx = parseInt(b.padBtn.substring(1));
        else if (b.padBtn === 'L2') b._padIdx = -4;
        else if (b.padBtn === 'R2') b._padIdx = -5;
        else b._padIdx = -1;
    } else {
        b._padIdx = -1;
    }
    if (b.children) {
        for (let i = 0; i < b.children.length; i++) prepareBtnMapping(b.children[i]);
    }
}

function isPadBtnActive(padIdx, l2Axis, r2Axis) {
    if (padIdx >= 0) return getPadButton(padIdx) === 1;
    if (padIdx === -4) return l2Axis > 16000;
    if (padIdx === -5) return r2Axis > 16000;
    return false;
}

function applyStickMapping(x, y, config, outStates, isLeft = false) {
    if (!config) return;
    const nx = Math.max(-1.0, Math.min(1.0, x / 32767.0));
    const ny = Math.max(-1.0, Math.min(1.0, y / 32767.0));
    const mag = Math.sqrt(nx * nx + ny * ny);
    const dzNorm = Math.max(0.0, Math.min(0.95, (Number(config.dzVal) || 10) / 100.0));

    const gateShape = isLeft ? (CONFIG.LS_8WAY_SHAPE || 'OFF') : (CONFIG.RS_8WAY_SHAPE || 'OFF');
    if (gateShape !== 'OFF') {
        const ax = Math.abs(nx), ay = Math.abs(ny);
        let d = mag;
        if (gateShape === 'SQUARE') d = Math.max(ax, ay);
        else if (gateShape === 'OCTAGON') d = Math.max(ax, ay, (ax + ay) * 0.70710678);

        if (gateShape === 'CROSS') {
            if (ax >= dzNorm) {
                if (nx > 0 && config.right) outStates[config.right] = true;
                else if (nx < 0 && config.left) outStates[config.left] = true;
            }
            if (ay >= dzNorm) {
                if (ny > 0 && config.down) outStates[config.down] = true;
                else if (ny < 0 && config.up) outStates[config.up] = true;
            }
        } else if (d >= dzNorm) {
            const diagDeg = Math.max(15, Math.min(65, Number(isLeft ? CONFIG.LS_8WAY_DIAG : CONFIG.RS_8WAY_DIAG) || 45));
            const cardHalf = (90.0 - diagDeg) * 0.5;
            const deg = Math.atan2(ny, nx) * RAD_TO_DEG;
            const absDeg = Math.abs(deg);
            let dirX = 0, dirY = 0;
            if (absDeg <= cardHalf) { dirX = 1; dirY = 0; }
            else if (absDeg >= 180.0 - cardHalf) { dirX = -1; dirY = 0; }
            else if (Math.abs(deg - 90.0) <= cardHalf) { dirX = 0; dirY = 1; }
            else if (Math.abs(deg + 90.0) <= cardHalf) { dirX = 0; dirY = -1; }
            else if (deg > 0) { dirX = (deg < 90.0) ? 1 : -1; dirY = 1; }
            else { dirX = (deg > -90.0) ? 1 : -1; dirY = -1; }

            if (dirX !== 0 && dirY !== 0) {
                const diagKey = (dirY === -1)
                    ? (dirX === -1 ? config.ul : config.ur)
                    : (dirX === -1 ? config.dl : config.dr);
                if (diagKey) {
                    outStates[diagKey] = true;
                } else {
                    if (dirY === -1 && config.up) outStates[config.up] = true;
                    if (dirY === 1 && config.down) outStates[config.down] = true;
                    if (dirX === -1 && config.left) outStates[config.left] = true;
                    if (dirX === 1 && config.right) outStates[config.right] = true;
                }
            } else {
                if (dirY === -1 && config.up) outStates[config.up] = true;
                if (dirY === 1 && config.down) outStates[config.down] = true;
                if (dirX === -1 && config.left) outStates[config.left] = true;
                if (dirX === 1 && config.right) outStates[config.right] = true;
            }
        }
        if (mag > dzNorm) {
            const inZ = (Number(config.inVal) || 35) / 100.0;
            const outZ = (Number(config.outVal) || 85) / 100.0;
            if (mag < inZ && config.inKey) outStates[config.inKey] = true;
            if (mag >= outZ && config.outKey) outStates[config.outKey] = true;
        }
        return;
    }

    if (mag > dzNorm) {
        const inZ = (Number(config.inVal) || 35) / 100.0;
        const outZ = (Number(config.outVal) || 85) / 100.0;
        if (mag < inZ && config.inKey) outStates[config.inKey] = true;
        if (mag >= outZ && config.outKey) outStates[config.outKey] = true;

        const dirTh = 0.3;
        if (ny < -dirTh && config.up) outStates[config.up] = true;
        if (ny > dirTh && config.down) outStates[config.down] = true;
        if (nx < -dirTh && config.left) outStates[config.left] = true;
        if (nx > dirTh && config.right) outStates[config.right] = true;
    }
}
function applyArcadeStickMapping(st, config, outStates) {
    if (!config || !st) return;
    if (st.suppressMs > 0 || (st.dirX === 0 && st.dirY === 0)) return;

    let up = st.dirY === -1;
    let down = st.dirY === 1;
    let left = st.dirX === -1;
    let right = st.dirX === 1;

    const socd = CONFIG.ARCADE_SOCD_MODE || 'NEUTRAL';
    if (socd !== 'OFF') {
        if (left && right) { left = false; right = false; }
        if (up && down) {
            if (socd === 'UP_PRIORITY') down = false;
            else { up = false; down = false; }
        }
    }

    if (up && config.up) outStates[config.up] = true;
    if (down && config.down) outStates[config.down] = true;
    if (left && config.left) outStates[config.left] = true;
    if (right && config.right) outStates[config.right] = true;
}

function applyTriggerMapping(val, config, outStates) {
    if (!config || val <= 2000) return;
    const thRaw = 32767 * (config.threshold / 100);
    if (val <= thRaw && config.s1Key) outStates[config.s1Key] = true;
    if (val > thRaw && config.s2Key) outStates[config.s2Key] = true;
}

ipcMain.on('live-apply', (e, config) => {
    // 🟢 프로필 비활성화(NONE) 또는 프로필 교체 시 기존 눌린 키 즉시 해제
    if (!config || config.isDisabled || (liveMapping && liveMapping.profile !== config.profile)) {
        releaseAllMappedKeys();
    }
    if (config && config.buttons) {
        for (let i = 0; i < config.buttons.length; i++) prepareBtnMapping(config.buttons[i]);
    }
    liveMapping = config;
});
// OS에 물리적인 키보드/마우스 신호를 발사하는 전용 함수
function fireKey(keyString, isDown) {
    if (!keyString || keyString.startsWith('Pad:')) return;

    const activeOut = (currentAppMode === 'ARCADE') ? (CONFIG.ARCADE_OUTPUT_MODE || 'KEYMOUSE') : (CONFIG.OUTPUT_MODE || 'KEYMOUSE');
    const isVirtMode = (activeOut === 'DSE_VIRTUAL' || activeOut === 'X360_VIRTUAL');
    const isDseAeMouse = (currentAppMode !== 'ARCADE' && activeOut === 'DSE_VIRTUAL' && CONFIG.DSE_GYRO_MODE === 'AE_MOUSE');
    const kbmPort = getActiveKbmDonglePort();
    const useHwDongle = !!kbmPort && ((!isVirtMode && activeOut === 'AE_DONGLE') || isDseAeMouse);

    // 1. 마우스 신호 처리 (버튼 및 휠만)
    if (keyString.startsWith('Mouse')) {
        let flag = 0;
        let mouseData = 0;
        let bit = 0; 

        if (keyString === 'MouseLeft') { flag = isDown ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP; bit = 1; } 
        else if (keyString === 'MouseRight') { flag = isDown ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_RIGHTUP; bit = 2; } 
        else if (keyString === 'MouseMiddle') { flag = isDown ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_MIDDLEUP; bit = 4; } 
        else if (keyString === 'MouseX1') { flag = isDown ? MOUSEEVENTF_XDOWN : MOUSEEVENTF_XUP; mouseData = XBUTTON1; bit = 8; } 
        else if (keyString === 'MouseX2') { flag = isDown ? MOUSEEVENTF_XDOWN : MOUSEEVENTF_XUP; mouseData = XBUTTON2; bit = 16; }
        else if (keyString === 'MouseWheelUp') {
            if (isDown) { flag = MOUSEEVENTF_WHEEL; mouseData = 120; if (useHwDongle) currentMouseWheel += 1; }
        }
        else if (keyString === 'MouseWheelDown') {
            if (isDown) { flag = MOUSEEVENTF_WHEEL; mouseData = -120; if (useHwDongle) currentMouseWheel -= 1; }
        }

        if (useHwDongle && bit > 0) {
            if (isDown) currentMouseButtons |= bit; 
            else currentMouseButtons &= ~bit;
        }

        if (!useHwDongle) { 
            if (flag !== 0) mouse_event(flag, 0, 0, mouseData, 0);
        }
    }
    // 2. 키보드 신호 처리
    else {
        if (useHwDongle) {
            let isMod = false;
            if (MODIFIER_MAP[keyString]) {
                isMod = true;
                if (isDown) currentModifiers |= MODIFIER_MAP[keyString];
                else currentModifiers &= ~MODIFIER_MAP[keyString];
            }
            if (!isMod && HID_MAP[keyString]) {
                if (isDown) pressedHidKeys.add(HID_MAP[keyString]);
                else pressedHidKeys.delete(HID_MAP[keyString]);
            }

            const kbPacket = Buffer.alloc(11); 
            kbPacket.writeUInt8(0xFE, 0); 
            kbPacket.writeUInt8(0xEF, 1);
            kbPacket.writeUInt8(0x4B, 2); // 'K'
            kbPacket.writeUInt8(currentModifiers, 3);
            kbPacket.writeUInt8(0, 4); 

            let idx = 5;
            for (const hidCode of pressedHidKeys) {
                if (idx > 10) break; 
                kbPacket.writeUInt8(hidCode, idx++);
            }

            global.kbQueue.push(kbPacket);
            if (global.kbQueue.length > 50) global.kbQueue.shift();
        } else {
            let vk = VK_MAP[keyString];
            if (!vk && keyString.startsWith('Key') && keyString.length === 4) vk = keyString.charCodeAt(3);
            else if (!vk && keyString.startsWith('Digit') && keyString.length === 6) vk = keyString.charCodeAt(5);

            if (vk) keybd_event(vk, 0, isDown ? 0 : KEYEVENTF_KEYUP, 0);
        }
    }
}
// 🟢 [신규] UI에서 목록을 요청하면 꽂혀있는 모든 패드 이름을 스캔해서 보냄
ipcMain.handle('get-controller-list', () => {
    SDL_GameControllerUpdate();
    const numJoy = SDL_NumJoysticks();
    let list = [];
    for (let i = 0; i < numJoy; i++) {
        const name = SDL_GameControllerNameForIndex(i);
        list.push({ id: i, name: name ? name : `Unknown Controller ${i}` });
    }
    return list;
});
// [수정된 startEngine 함수]
let isSdlInitialized = false;

function startEngine() {
    // 🟢 SDL 초기화는 앱이 켜질 때 딱 한 번만 하도록 잠금!
    if (!isSdlInitialized) {
        SDL_SetHint("SDL_JOYSTICK_HIDAPI_PS5_SENSORS", "1");
        SDL_SetHint("SDL_JOYSTICK_HIDAPI_PS4_REPORT_TOUCHPAD_BUTTON", "1");
        SDL_Init(0x0000F231 | 0x00000010);
        isSdlInitialized = true;
    }
    SDL_GameControllerUpdate();
    const numJoy = SDL_NumJoysticks();
    controller = null; // 초기화
    
    let targetIdx = CONFIG.TARGET_CONTROLLER !== undefined ? CONFIG.TARGET_CONTROLLER : "auto";

    // 🟢 1순위: 가상 패드가 아닌 실제 자이로 센서가 켜지는 물리 듀얼센스를 최우선 탐색!
    for (let i = 0; i < numJoy; i++) {
        if (targetIdx !== "auto" && i !== parseInt(targetIdx)) continue;
        const ctrlName = (SDL_GameControllerNameForIndex(i) || "").toUpperCase();
        if (ctrlName.includes('DUALSENSE') || ctrlName.includes('EDGE') || ctrlName.includes('WIRELESS CONTROLLER') || ctrlName.includes('PS5')) {
            let tempCtrl = SDL_GameControllerOpen(i);
            if (tempCtrl && SDL_GameControllerGetAttached(tempCtrl) === 1) {
                if (SDL_GameControllerSetSensorEnabled(tempCtrl, 2, 1) === 0) {
                    controller = tempCtrl;
                    break;
                }
                SDL_GameControllerClose(tempCtrl);
            }
        }
    }

    // 2순위: 듀얼센스 외 패드 일반 스캔
    if (!controller) {
        for (let i = 0; i < numJoy; i++) {
            if (targetIdx !== "auto" && i !== parseInt(targetIdx)) continue;
            const ctrlName = (SDL_GameControllerNameForIndex(i) || "").toUpperCase();
            // 🟢 가상 X360 패드가 작동 중일 때 SDL이 자기 자신을 물리 패드로 집어드는 현상 차단!
            if (viiX360Handle && ctrlName.includes('XBOX 360')) continue;

            let tempCtrl = SDL_GameControllerOpen(i);
            if (tempCtrl && SDL_GameControllerGetAttached(tempCtrl) === 1) {
                controller = tempCtrl;
                break; 
            } else if (tempCtrl) {
                SDL_GameControllerClose(tempCtrl);
            }
        }
    }

    // 🟢 [핵심 안전망(Fallback)] 지정한 패드가 없는데, 다른 패드가 꽂혀있다면?
    if (!controller && numJoy > 0 && targetIdx !== "auto") {
        console.log(`[Engine] 저장된 ${targetIdx}번 패드를 찾을 수 없어 Auto 모드로 전환합니다.`);
        
        // 1. 메모리와 파일 모두 'auto'로 덮어씌워서 복구
        CONFIG.TARGET_CONTROLLER = "auto";
        saveSettings(); 
        
        // 2. Auto 모드 규칙으로 0번부터 다시 줍기
        for (let i = 0; i < numJoy; i++) {
            let tempCtrl = SDL_GameControllerOpen(i);
            if (tempCtrl && SDL_GameControllerGetAttached(tempCtrl) === 1) {
                controller = tempCtrl;
                break;
            } else if (tempCtrl) {
                SDL_GameControllerClose(tempCtrl);
            }
        }
        
        // 3. UI 대시보드 콤보박스도 'Auto'로 돌아가게 신호 쏘기
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('force-auto-select');
        }
    }

    broadcastDeviceName();

    // 4. 컨트롤러가 있다면 나머지 설정 진행
    if (controller) {
        SDL_GameControllerSetSensorEnabled(controller, 2, 1);
        hasAccelSensor = (SDL_GameControllerSetSensorEnabled(controller, 1, 1) === 0);
        gravInit = false;
        wakeDualSenseSpeaker();
        applyForceAdaptiveTriggers(true);

        // 🟢 [핵심 픽스] 컨트롤러가 성공적으로 연결/재연결되면, 연결 상태 플래그를 다시 true로 빵빵하게 충전합니다!
        wasConnected = true;
        if (CONFIG.HIDHIDE_ENABLE && (currentAppMode === 'PAD' || currentAppMode === 'VIRTUAL' || currentAppMode === 'ARCADE')) {
            hidHideApplyTarget();
        }

        // 오디오 햅틱 버퍼 설정
        const desired = Buffer.alloc(32);
        desired.writeInt32LE(44100, 0);
        desired.writeUInt16LE(0x8010, 4);
        desired.writeUInt8(2, 6);
        desired.writeUInt16LE(128, 8); 

        // 🟢 빈 문자열("")이나 null 모두 확실하게 WASAPI로 강제 지정
        const targetDevice = (CONFIG.HAPTIC_DEVICE && CONFIG.HAPTIC_DEVICE !== "") ? CONFIG.HAPTIC_DEVICE : "WASAPI";

        if (targetDevice === "WASAPI" && wasapiAvailable) {
            applyHapticCaptureTarget();
            if (!isWasapiRunning) {
                console.error("❌ [WASAPI Loopback] 초기화 실패 -> SDL 폴백");
            }
        }

        if (!isWasapiRunning) {
            const sdlDeviceName = (targetDevice === "WASAPI") ? null : targetDevice;
            audioDevice = SDL_OpenAudioDevice(sdlDeviceName, 1, desired, null, 3);
            if (audioDevice > 0) {
                SDL_PauseAudioDevice(audioDevice, 0);
                console.log("Haptic Audio Capture Started (SDL):", audioDevice);
            }
        }

        isCal = false;
        isCaling = false;
        samples = [];
        
        // 캘리브레이션 시작 (ARCADE 모드는 자이로 미사용이므로 즉시 READY)
        clearCalibrationTimers();
        if (currentAppMode === 'ARCADE') {
            isCal = true;
            isCaling = false;
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('status-update', { type: 'READY' });
            }
        } else {
            calibDelayTimer = setTimeout(() => {
                calibDelayTimer = null;
                runCalibration();
            }, 1500);
        }

    } else {
        // 컨트롤러가 없으면 연결 안 됨 화면 띄우기
        if (mainWindow) mainWindow.webContents.send('status-update', {
            type: 'DISCONNECTED'
        });
    }

    // 5. 엔진 루프 시작
    restartEngineLoop();
}
// [중요] 아래에 있던 기존 5초 setTimeout 보정 로직은 runCalibration과 중복되므로 삭제되었습니다.
// 아주 짧은 3개 샘플 버퍼


function restartEngineLoop() {
    if (engineInterval) clearInterval(engineInterval);

    // 250, 500, 1000Hz 주기에 맞춰 ms 계산 (기본값 1000)
    const hz = CONFIG.POLLING_RATE || 1000;
    const intervalTime = Math.floor(1000 / hz);

    engineInterval = setInterval(() => {
        const tickNow = performance.now();
        SDL_GameControllerUpdate();

        // 🟢 [상시 큐 드레인 보장 + 8ms 분주] 1000Hz WASAPI/SDL FFI 과잉 호출을 125Hz로 절감
        if (tickNow - lastHapticTick >= 8) {
            const hapticDt = Math.min(32, Math.max(1, tickNow - lastHapticTick));
            lastHapticTick = tickNow;
            pollViiperHidOutput();
            updateHaptic(hapticDt);
            flushAdaptiveTriggers();

            if (tickNow - lastBatteryCheck >= 5000) {
                lastBatteryCheck = tickNow;
                broadcastBatteryLevel(false);
            }
        }

        // 🟢 [완벽 격리 방어선] 자이로(PAD) 탭 화면이 아닐 때는 모든 자이로/패드 동작을 강제로 차단!
        // (패드 연결 상태는 유지하되, 어떠한 마우스/키보드 신호도 쏘지 않습니다)
        if (currentAppMode !== 'PAD' && currentAppMode !== 'VIRTUAL' && currentAppMode !== 'ARCADE') return;
        if (!controller) return;

        // 🟢 [순서 교정] 터치패드 조회보다 연결 끊김 감지를 먼저 수행
        if (SDL_GameControllerGetAttached(controller) === 0) {
            clearCalibrationTimers();
            isCaling = false;
            isTouchLeft = false;
            isTouchRight = false;
            isTouchAny = false;
            isTouchLowerLeft = false;
            isTouchLowerRight = false;
            resetStickPipeState(lsPipeState);
            resetStickPipeState(rsPipeState);
            releaseAllMappedKeys();
            resetAdaptiveTriggers();
            hidHideReleaseAll(false);
            btnYDampPrevMask = 0;
            btnYDampRemainMs = 0;
            btnYDampInitialized = false;
            lsCdampRemainMs = 0;
            rsCdampRemainMs = 0;
            resetNative3dState();
            dsePrevSignX = 0;
            dsePrevSignY = 0;
            ds4RcLpfX = 0.0;
            ds4RcLpfY = 0.0;

            try { SDL_GameControllerClose(controller); } catch (e) {}
            controller = null;

            if (viiDsHandle) {
                try { sendToViiper(128, 128, 128, 128, 0, 0, 8, 0, 0, 0, 0, 0, 0, 0); } catch (e) {}
            }
            if (viiX360Handle) {
                try {
                    viiX360State.Buttons = 0; viiX360State.LT = 0; viiX360State.RT = 0;
                    viiX360State.LX = 0; viiX360State.LY = 0; viiX360State.RX = 0; viiX360State.RY = 0;
                    SetXbox360DeviceState(viiX360Handle, viiX360State);
                } catch (e) {}
            }

            if (wasConnected) {
                if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.webContents.send('status-update', {
                        type: 'DISCONNECTED'
                    });
                    broadcastDeviceName();
                }
                wasConnected = false;
            }
            return;
        }

        isTouchAny = false;
        isTouchLeft = false;
        isTouchRight = false;
        isTouchLowerLeft = false;
        isTouchLowerRight = false;

        const f0Touch = (SDL_GameControllerGetTouchpadFinger(controller, 0, 0, tState, tX, tY, tP) === 0 && tState.readUInt8(0) === 1);
        const f0X = f0Touch ? tX.readFloatLE(0) : 0;
        const f0Y = f0Touch ? tY.readFloatLE(0) : 0;
        if (f0Touch) {
            isTouchAny = true;
            if (f0X < 0.5) {
                isTouchLeft = true;
                if (f0Y >= 0.5) isTouchLowerLeft = true;
            } else {
                isTouchRight = true;
                if (f0Y >= 0.5) isTouchLowerRight = true;
            }
            lastTouchSide = (f0X < 0.5) ? 'left' : 'right';
        }

        // 🟢 멀티터치(2번 손가락) 보조 감지 — 다른 손가락이 닿아 있어도 테이프 모드 래칫 정상 동작
        const f1Touch = (SDL_GameControllerGetTouchpadFinger(controller, 0, 1, tState2, tX2, tY2, tP2) === 0 && tState2.readUInt8(0) === 1);
        const f1X = f1Touch ? tX2.readFloatLE(0) : 0;
        const f1Y = f1Touch ? tY2.readFloatLE(0) : 0;
        if (f1Touch) {
            isTouchAny = true;
            if (f1X < 0.5) {
                isTouchLeft = true;
                if (f1Y >= 0.5) isTouchLowerLeft = true;
            } else {
                isTouchRight = true;
                if (f1Y >= 0.5) isTouchLowerRight = true;
            }
        }

        // 🟢 [세이버 플러스] 터치패드 4방향 스와이프 -> Paddle-1~4 실시간 변환
        if (CONFIG.TP_SWIPE_PADDLE) {
            saberPaddles.fill(0);
            updateSaberFinger(0, f0Touch, f0X, f0Y);
            updateSaberFinger(1, f1Touch, f1X, f1Y);
        } else if (saberFingers[0].active || saberFingers[1].active) {
            resetSaberPaddles();
        }

  
        // [키 매핑 전용 로직] 매핑 중에는 입력만 감지하고 즉시 리턴
        if (isMapping) {
            for (let i = 0; i < 30; i++) {
                // 🟢 NS Button Swap 활성화 시 등록과 실행 버튼 1:1 일치
                if (getPadButton(i) === 1) {
                    isMapping = false;
                    
                    // 🟢 [절대 방어] 마스터 권한이 있을 때만 엔진(CONFIG)을 바꿈!
                    if (isMasterMapping) {
                        CONFIG.BUTTON_TYPE = "BUTTON";
                        CONFIG.BUTTON_ID = i;
                        syncWorkingToActivePadProfile();
                        saveSettings();
                    }
                    
                    mainWindow.webContents.send('map-done', { type: "BUTTON", id: i });
                    return;
                }
            }
            for (let i = 4; i <= 5; i++) {
                if (Math.abs(SDL_GameControllerGetAxis(controller, i)) > 25000) {
                    isMapping = false;
                    
                    // 🟢 트리거(축)도 동일하게 절대 방어
                    if (isMasterMapping) {
                        CONFIG.BUTTON_TYPE = "AXIS";
                        CONFIG.BUTTON_ID = i;
                        syncWorkingToActivePadProfile();
                        saveSettings();
                    }
                    
                    mainWindow.webContents.send('map-done', { type: "AXIS", id: i });
                    return;
                }
            }
            return;
        }
// 🟢 [틱당 1회 축 FFI 캐싱] 중복 네이티브 호출 14회 -> 6회로 단축
        const lsX = SDL_GameControllerGetAxis(controller, 0);
        const lsY = SDL_GameControllerGetAxis(controller, 1);
        const rsX = SDL_GameControllerGetAxis(controller, 2);
        const rsY = SDL_GameControllerGetAxis(controller, 3);
        const l2Axis = SDL_GameControllerGetAxis(controller, 4);
        const r2Axis = SDL_GameControllerGetAxis(controller, 5);

        // 🟢 [v4.0.2] 실시간 센서 폴링 모니터 (열려 있을 때만 연산)
        if (isPollMonitorOpen) {
            if (lsX !== pollStickStats.lastX || lsY !== pollStickStats.lastY || rsX !== pollStickStats.lastRx || rsY !== pollStickStats.lastRy) {
                pollStickStats.lastX = lsX; pollStickStats.lastY = lsY; pollStickStats.lastRx = rsX; pollStickStats.lastRy = rsY;
                if (pollStickStats.lastT > 0) {
                    const pdt = tickNow - pollStickStats.lastT;
                    if (pdt >= 0.2 && pdt <= 100.0) {
                        pollStickStats.sumDt += pdt; pollStickStats.cnt++;
                        if (pdt < pollStickStats.minDt) pollStickStats.minDt = pdt;
                        if (pdt > pollStickStats.maxDt) pollStickStats.maxDt = pdt;
                    }
                }
                pollStickStats.lastT = tickNow;
            }
            if (SDL_GameControllerGetSensorData(controller, 2, gyroValues, 3) === 0) {
                if (gyroValues[0] !== pollGyroStats.last0 || gyroValues[1] !== pollGyroStats.last1 || gyroValues[2] !== pollGyroStats.last2) {
                    pollGyroStats.last0 = gyroValues[0]; pollGyroStats.last1 = gyroValues[1]; pollGyroStats.last2 = gyroValues[2];
                    if (pollGyroStats.lastT > 0) {
                        const gdt = tickNow - pollGyroStats.lastT;
                        if (gdt >= 0.2 && gdt <= 100.0) {
                            pollGyroStats.sumDt += gdt; pollGyroStats.cnt++;
                            if (gdt < pollGyroStats.minDt) pollGyroStats.minDt = gdt;
                            if (gdt > pollGyroStats.maxDt) pollGyroStats.maxDt = gdt;
                        }
                    }
                    pollGyroStats.lastT = tickNow;
                }
            }
            if (tickNow - lastPollSendTime >= 250) {
                const sAvg = pollStickStats.cnt > 0 ? (pollStickStats.sumDt / pollStickStats.cnt) : 0;
                const gAvg = pollGyroStats.cnt > 0 ? (pollGyroStats.sumDt / pollGyroStats.cnt) : 0;
                if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.webContents.send('poll-monitor-data', {
                        stickHz: sAvg > 0 ? Math.round(1000.0 / sAvg) : 0,
                        stickAvg: sAvg,
                        stickMin: pollStickStats.cnt > 0 ? pollStickStats.minDt : 0,
                        stickMax: pollStickStats.cnt > 0 ? pollStickStats.maxDt : 0,
                        gyroHz: gAvg > 0 ? Math.round(1000.0 / gAvg) : 0,
                        gyroAvg: gAvg,
                        gyroMin: pollGyroStats.cnt > 0 ? pollGyroStats.minDt : 0,
                        gyroMax: pollGyroStats.cnt > 0 ? pollGyroStats.maxDt : 0
                    });
                }
                pollStickStats.sumDt = 0; pollStickStats.cnt = 0; pollStickStats.minDt = 999; pollStickStats.maxDt = 0;
                pollGyroStats.sumDt = 0;  pollGyroStats.cnt = 0;  pollGyroStats.minDt = 999;  pollGyroStats.maxDt = 0;
                lastPollSendTime = tickNow;
            }
        }

        // 🟢 독립 스틱 파이프라인 1회 연산 (가상 패드 · KBM 마우스 스틱 · 대시보드 라이브 그래프 공용)
        const sX = rsX - rightStickBias.x;
        const sY = rsY - rightStickBias.y;
        const stickDt = Math.min(50.0, Math.max(0.5, tickNow - lastStickPipeT));
        lastStickPipeT = tickNow;

        const lsDzPct = CONFIG.LS_DEADZONE !== undefined ? Number(CONFIG.LS_DEADZONE) : 4.5;
        const rsDzPct = CONFIG.RS_DEADZONE !== undefined ? Number(CONFIG.RS_DEADZONE) : 4.5;

        processStickPipeline(
            lsX, lsY, stickDt,
            lsDzPct, CONFIG.LS_OUTER_DEADZONE || 0.0,
            CONFIG.LS_FINE_POWER || 0.0, CONFIG.LS_FINE_RANGE || 0,
            CONFIG.LS_BYPASS_SPEED || 0.0, CONFIG.LS_SNAPBACK_MS || 0,
            CONFIG.LS_NEG_RC || 0.0, CONFIG.LS_NEG_RC_MS || 25,
            CONFIG.LS_CURVE_MODE || 'STANDARD', lsCustomLut,
            lsPipeState
        );
        processStickPipeline(
            sX, sY, stickDt,
            rsDzPct, CONFIG.RS_OUTER_DEADZONE || 0.0,
            CONFIG.RS_FINE_POWER || 0.0, CONFIG.RS_FINE_RANGE || 0,
            CONFIG.RS_BYPASS_SPEED || 0.0, CONFIG.RS_SNAPBACK_MS || 0,
            CONFIG.RS_NEG_RC || 0.0, CONFIG.RS_NEG_RC_MS || 25,
            CONFIG.RS_CURVE_MODE || 'STANDARD', rsCustomLut,
            rsPipeState
        );

        if (currentAppMode === 'ARCADE') {
            processArcadeStick(lsX, lsY, stickDt);
        }

        const stickUiInt = getUiIpcInterval();
        if (stickUiInt !== Infinity && tickNow - lastStickSend > stickUiInt) {
            mainWindow.webContents.send('stick-move', {
                lx: lsX, ly: lsY, rx: rsX, ry: rsY,
                lsRawPct: lsPipeState.rawPct, lsOutPct: lsPipeState.outPct, lsBypass: lsPipeState.bypassLatched, lsPeakSpd: lsPipeState.peakSpeedPctMs,
                rsRawPct: rsPipeState.rawPct, rsOutPct: rsPipeState.outPct, rsBypass: rsPipeState.bypassLatched, rsPeakSpd: rsPipeState.peakSpeedPctMs,
                arcDirX: arcadeStickState.dirX, arcDirY: arcadeStickState.dirY, arcNumpad: arcadeStickState.numpad
            });
            lastStickSend = tickNow;
        }

        // 👇👇 [완전체 V5 - Zero-GC 경량화] 롱프레스/시프트 + 자이로 다중 제어 엔진 👇👇
        let forceGyroOn = false;
        let forceGyroOff = false;

        const isArcadeMode = (currentAppMode === 'ARCADE');
        const outMode = isArcadeMode ? (CONFIG.ARCADE_OUTPUT_MODE || "KEYMOUSE") : (CONFIG.OUTPUT_MODE || "KEYMOUSE");
        const isVirtualPad = (outMode === 'DSE_VIRTUAL' || outMode === 'X360_VIRTUAL');

        virtualPadOutSet.clear();
        suppressedPhysBtnSet.clear();

        // 🟢 자이로 미세 캘리브레이션 중일 때만 키매퍼 연산 루프를 건너뜀 (가상패드 모드도 리매퍼 가동!)
        if (liveMapping && !liveMapping.isDisabled && !isGyroMicroCalib) {
            for (let k in scratchKeyStates) delete scratchKeyStates[k];

            if (liveMapping.buttons) {
                let shiftActive = false;
                activeChildrenBuf.length = 0;
                targetMappingsBuf.length = 0;
                childPadBtnSet.clear();
                holdPadBtnSet.clear();

                const btns = liveMapping.buttons;
                for (let i = 0; i < btns.length; i++) {
                    const btnMap = btns[i];
                    if (btnMap._mode === 'shift' && isPadBtnActive(btnMap._padIdx, l2Axis, r2Axis)) {
                        shiftActive = true;
                        if (btnMap.key) scratchKeyStates[btnMap.key] = true;
                        if (btnMap.children) {
                            for (let c = 0; c < btnMap.children.length; c++) {
                                const child = btnMap.children[c];
                                activeChildrenBuf.push(child);
                                childPadBtnSet.add(child.padBtn);
                            }
                        }
                    }
                }

                for (let i = 0; i < btns.length; i++) {
                    const p = btns[i];
                    if (p._mode === 'shift') continue;
                    if (shiftActive && childPadBtnSet.has(p.padBtn)) continue;
                    targetMappingsBuf.push(p);
                    if (p._mode === 'hold') holdPadBtnSet.add(p.padBtn);
                }
                if (shiftActive) {
                    for (let i = 0; i < activeChildrenBuf.length; i++) {
                        const c = activeChildrenBuf[i];
                        targetMappingsBuf.push(c);
                        if (c._mode === 'hold') holdPadBtnSet.add(c.padBtn);
                    }
                }

                for (let k in scratchPadStates) delete scratchPadStates[k];

                for (let i = 0; i < targetMappingsBuf.length; i++) {
                    const btnMap = targetMappingsBuf[i];
                    const padKey = btnMap.padBtn;
                    if (!padKey || scratchPadStates[padKey] !== undefined) continue;

                    const isPressed = isPadBtnActive(btnMap._padIdx, l2Axis, r2Axis);
                    scratchPadStates[padKey] = isPressed;

                    if (isPressed && !padPrevStates[padKey]) {
                        padPressTimes[padKey] = tickNow;
                        padHoldFired[padKey] = false;
                    }
                }

                // 1-4. 맵핑 로직 평가 (완전 분리형 안전 엔진)
                for (let i = 0; i < targetMappingsBuf.length; i++) {
                    const btnMap = targetMappingsBuf[i];
                    const padKey = btnMap.padBtn;
                    if (!padKey) continue;

                    const mode = btnMap._mode;
                    const isGyroMode = btnMap._isGyro;
                    if (!btnMap.key && !isGyroMode) continue;

                    const isPressed = scratchPadStates[padKey];
                    const wasPressed = padPrevStates[padKey];
                    const holdDuration = tickNow - (padPressTimes[padKey] || tickNow);

                    if (isGyroMode) {
                        if (isPressed) {
                            if (mode === 'gyro_on') forceGyroOn = true;
                            if (mode === 'gyro_off') forceGyroOff = true;
                        }
                        continue;
                    }

                    if (btnMap.key) {
                        if (isVirtualPad && btnMap._padIdx !== -1) {
                            suppressedPhysBtnSet.add(btnMap._padIdx);
                        }
                        if (mode === 'normal') {
                            if (holdPadBtnSet.has(padKey)) {
                                if (!isPressed && wasPressed && !padHoldFired[padKey]) {
                                    shortPressKeepAlive[btnMap.key] = tickNow + 50;
                                }
                            } else {
                                if (isPressed) scratchKeyStates[btnMap.key] = true;
                            }
                        } else if (mode === 'hold') {
                            const padHoldMs = Math.max(50, Math.min(2000, Number(CONFIG.PAD_HOLD_MS) || 250));
                            if (isPressed && holdDuration >= padHoldMs) {
                                scratchKeyStates[btnMap.key] = true;
                                padHoldFired[padKey] = true;
                            }
                        } else if (mode === 'release') {
                            if (!isPressed && wasPressed && !padHoldFired[padKey]) {
                                shortPressKeepAlive[btnMap.key] = tickNow + 50;
                            }
                        } else if (mode === 'toggle') {
                            if (isPressed && !wasPressed) {
                                padToggleStates[btnMap.key] = !padToggleStates[btnMap.key];
                            }
                        }
                    }
                }

                // 1-5. 짧은 탭(Tap) / 릴리즈(OUT) 신호 강제 유지 (게임에서 씹힘 방지)
                for (let key in shortPressKeepAlive) {
                    if (tickNow < shortPressKeepAlive[key]) scratchKeyStates[key] = true;
                    else delete shortPressKeepAlive[key];
                }

                // 1-6. 토글(Toggle) 상태 유지 (레이어 시프트 해제 후에도 ON 유지)
                for (let key in padToggleStates) {
                    if (padToggleStates[key]) scratchKeyStates[key] = true;
                }

                const tmpPad = padPrevStates;
                padPrevStates = scratchPadStates;
                scratchPadStates = tmpPad;
            }

            // 2. 아날로그 스틱 (LS, RS) 구역 및 방향 감지 (ARCADE 모드는 8방향 아케이드 파이프라인 직결)
            if (liveMapping.sticks) {
                if (isArcadeMode) {
                    applyArcadeStickMapping(arcadeStickState, liveMapping.sticks.ls, scratchKeyStates);
                } else {
                    applyStickMapping(lsX, lsY, liveMapping.sticks.ls, scratchKeyStates, true);
                }
                applyStickMapping(rsX, rsY, liveMapping.sticks.rs, scratchKeyStates);
            }

            // 3. 듀얼 트리거 (L2, R2) 1/2단계 감지 (캐싱된 축 재사용)
            if (liveMapping.triggers) {
                applyTriggerMapping(l2Axis, liveMapping.triggers.l2, scratchKeyStates);
                applyTriggerMapping(r2Axis, liveMapping.triggers.r2, scratchKeyStates);
            }

            // 4. 터치패드 (좌/우 클릭 및 4방향 스와이프)
            if (liveMapping.touchpad) {
                const tpClick = SDL_GameControllerGetButton(controller, 20) === 1;
                const config = liveMapping.touchpad;

                if (tpClick) {
                    if (lastTouchSide === 'left' && config.lClick) scratchKeyStates[config.lClick] = true;
                    if (lastTouchSide === 'right' && config.rClick) scratchKeyStates[config.rClick] = true;
                }

                // 🟢 Swipe -> Paddle 모드가 켜져 있으면 기존 터치 스와이프 매핑과 충돌하지 않도록 바이패스
                if (!CONFIG.TP_SWIPE_PADDLE) {
                    const touching = f0Touch;
                    const touchX = f0X;
                    const touchY = f0Y;

                    if (touching) {
                        if (!isTpTouching) {
                            tpStartX = touchX;
                            tpStartY = touchY;
                            isTpTouching = true;
                            activeSwipeKey = null;
                        } else {
                            const dx = touchX - tpStartX;
                            const dy = touchY - tpStartY;
                            const swipeTh = 0.15;

                            if (!activeSwipeKey) {
                                if (dy < -swipeTh && config.up) activeSwipeKey = config.up;
                                else if (dy > swipeTh && config.down) activeSwipeKey = config.down;
                                else if (dx < -swipeTh && config.left) activeSwipeKey = config.left;
                                else if (dx > swipeTh && config.right) activeSwipeKey = config.right;
                            }

                            if (activeSwipeKey) scratchKeyStates[activeSwipeKey] = true;
                        }
                    } else {
                        isTpTouching = false;
                        activeSwipeKey = null;
                    }
                } else {
                    isTpTouching = false;
                    activeSwipeKey = null;
                }
            }

            // 5. 최종 키 발사 (Pad: 출력은 가상 패드로 분리, KBM 모드에서는 Pad: 완전 무시)
            for (let key in scratchKeyStates) {
                if (key.startsWith('Pad:')) {
                    if (isVirtualPad) virtualPadOutSet.add(key);
                    delete scratchKeyStates[key];
                    continue;
                }
                if (!previousKeyStates[key]) fireKey(key, true);
            }
            for (let key in previousKeyStates) {
                if (!scratchKeyStates[key]) fireKey(key, false);
            }
            const tmpKeys = previousKeyStates;
            previousKeyStates = scratchKeyStates;
            scratchKeyStates = tmpKeys;
        }

        let btn = 0;
        if (CONFIG.BUTTON_TYPE === "AXIS") {
            const axisVal = (CONFIG.BUTTON_ID === 4) ? l2Axis :
                            (CONFIG.BUTTON_ID === 5) ? r2Axis :
                            SDL_GameControllerGetAxis(controller, CONFIG.BUTTON_ID);
            btn = (axisVal > CONFIG.TRIGGER_THRESHOLD) ? 1 : 0;
        } else {
            btn = getPadButton(CONFIG.BUTTON_ID);
        }

        // 🟢 Stick Off-Ratchet: max(RS_DEADZONE%, STICK_OFF_THRESHOLD%) 이상 기울일 때만 자이로 OFF (둘 다 0% 시 방어 하한 300)
        const offThPct = Math.max(0.0, Math.min(95.0, Number(CONFIG.STICK_OFF_THRESHOLD) || 0.0));
        const effOffPct = Math.max(Math.max(0.0, Math.min(50.0, rsDzPct)), offThPct);
        const rsStopTh = Math.max(300.0, (effOffPct / 100.0) * 32767.0);
        const stickActive = (sX * sX + sY * sY) > (rsStopTh * rsStopTh);

        let prevEnabled = gyroEnabled;

        // 1. [마스터 베이스] 모드별 자이로 기본 활성화 판정
        if (CONFIG.MODE === "PASS_THROUGH") {
            masterGyroState = false;
        } else if (CONFIG.MODE === "ALWAYS_ON") {
            masterGyroState = true;
        } else if (CONFIG.MODE === "TOUCH_ON_ANY") {
            masterGyroState = isTouchAny;
        } else if (CONFIG.MODE === "TOUCH_ON_LEFT") {
            masterGyroState = isTouchLeft;
        } else if (CONFIG.MODE === "TOUCH_ON_RIGHT") {
            masterGyroState = isTouchRight;
        } else if (CONFIG.MODE === "TOUCH_OFF_ANY") {
            masterGyroState = !isTouchAny;
        } else if (CONFIG.MODE === "TOUCH_OFF_LEFT") {
            masterGyroState = !isTouchLeft;
        } else if (CONFIG.MODE === "TOUCH_OFF_RIGHT") {
            masterGyroState = !isTouchRight;
        } else if (CONFIG.MODE === "TOUCH_OFF_LOWER_L") {
            masterGyroState = !isTouchLowerLeft;
        } else if (CONFIG.MODE === "TOUCH_OFF_LOWER_R") {
            masterGyroState = !isTouchLowerRight;
        } else if (CONFIG.MODE === "GYRO_ON") {
            masterGyroState = (btn === 1);
        } else if (CONFIG.MODE === "GYRO_OFF") {
            masterGyroState = (btn === 0);
        } else if (CONFIG.MODE === "GYRO_TOGGLE" && btn === 1 && lastBtnState === 0) {
            masterGyroState = !masterGyroState;
        }
        lastBtnState = btn;

        // 2. 베이스 상태 복사
        gyroEnabled = masterGyroState;

        // 3. [오버라이드] 키매퍼 강제 제어
        if (forceGyroOn) gyroEnabled = true;
        if (forceGyroOff) gyroEnabled = false;

        // 4. 🟢 스틱 오프-래칫을 모든 모드(토글/버튼온/터치 포함)에 일괄 적용 (토글 상태는 보존)
        if (CONFIG.STICK_DISABLES_GYRO && stickActive) {
            gyroEnabled = false;
        }
                const dseGyroModePre = (outMode === "DSE_VIRTUAL")
            ? (CONFIG.DSE_GYRO_MODE || (CONFIG.NATIVE_GYRO_PASSTHROUGH ? "NATIVE" : "STICK"))
            : "STICK";
        const isNativeModePre = (outMode === "DSU_UDP") || (outMode === "DSE_VIRTUAL" && dseGyroModePre === "NATIVE");
        if (!isArcadeMode && isNativeModePre && CONFIG.NATIVE_1TO1_LOCK === true) {
            gyroEnabled = true;
        }


        // 🟢 자이로 ON/OFF 전환 시 AE 필터 + 가상패드 오버플로우/소수점 잔상까지 일괄 초기화
        if (gyroEnabled !== prevEnabled) {
            lastT = tickNow;
            accX = 0;
            accY = 0;
            lastX = 0;
            lastY = 0;
            if (typeof global.baseLpfX !== 'undefined') global.baseLpfX = 0;
            if (typeof global.baseLpfY !== 'undefined') global.baseLpfY = 0;
            if (typeof global.aeSpeedRef !== 'undefined') global.aeSpeedRef = 0;
            if (typeof global.aeZeroMs !== 'undefined') global.aeZeroMs = 0;
            if (typeof global.smoothAccelRef !== 'undefined') global.smoothAccelRef = 0;
            if (typeof global.gyroOverflowX !== 'undefined') global.gyroOverflowX = 0;
            if (typeof global.gyroOverflowY !== 'undefined') global.gyroOverflowY = 0;
            if (typeof global.fRemX !== 'undefined') global.fRemX = 0;
            if (typeof global.fRemY !== 'undefined') global.fRemY = 0;
            if (!gyroEnabled) btnYDampRemainMs = 0;
            erFastVx = 0; erFastVy = 0; erFastMag = 0;
            gyroVecUx = 0; gyroVecUy = 0; gyroVecZeroMs = 0; gyroVecConf = 0;
            resetNative3dState();
            dsePrevSignX = 0;
            dsePrevSignY = 0;
            ds4RcLpfX = 0.0;
            ds4RcLpfY = 0.0;
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('gyro-active-state', gyroEnabled);
            }
        }

        if (isArcadeMode) {
            gyroEnabled = false;
        } else {
            if (isCaling) {
                SDL_GameControllerGetSensorData(controller, 2, gyroValues, 3);
                samples.push({
                    p: gyroValues[0],
                    y: gyroValues[1],
                    r: gyroValues[2]
                });

                stickSamplesRx.push(rsX);
                stickSamplesRy.push(rsY);

                return;
            }
            if (!isCal) return;
        }

        let rawDt = tickNow - lastT;
        lastT = tickNow;

        let dt = rawDt; 
        if (dt > 50.0) dt = 50.0;
        if (dt <= 0.0) dt = 1.0;

        const effectiveGyroDpi = CONFIG.DPI * 0.84;
        const countsPerDeg = effectiveGyroDpi / GYRO_DEG_PER_INCH;
        const degToCountsPerMs = countsPerDeg / 1000.0;
        const dpiScale = effectiveGyroDpi / GYRO_BASE_DPI;

        let finalTX = 0, finalTY = 0;
        let cleanTX = 0, cleanTY = 0;
        let aeBypassed = false;
        const dseGyroMode = (outMode === "DSE_VIRTUAL")
            ? (CONFIG.DSE_GYRO_MODE || (CONFIG.NATIVE_GYRO_PASSTHROUGH ? "NATIVE" : "STICK"))
            : "STICK";
        const isDsuOnlyMode = (outMode === "DSU_UDP");
        const isNativeGyroDirect = isDsuOnlyMode || (outMode === "DSE_VIRTUAL" && dseGyroMode === "NATIVE");
        let natSendGx = 0, natSendGy = 0, natSendGz = 0;
        let natSendAx = 0, natSendAy = 8192, natSendAz = 0;
        const isDseAeMouseHybrid = (outMode === "DSE_VIRTUAL" && dseGyroMode === "AE_MOUSE");
        const isDseMouseHybrid = (outMode === "DSE_VIRTUAL" && (dseGyroMode === "MOUSE" || dseGyroMode === "AE_MOUSE"));
        const isStickRateOutput = (isVirtualPad && !isDseMouseHybrid);

        // 🟢 스틱 4방향 매핑 여부 (가상패드 아날로그 및 마우스 스틱 자동 양보용)
        const isMapActive = !!(liveMapping && !liveMapping.isDisabled && !isGyroMicroCalib);
        const lsCfg = isMapActive ? liveMapping.sticks?.ls : null;
        const rsCfg = isMapActive ? liveMapping.sticks?.rs : null;
        const suppressLsAnalog = !!(lsCfg && (lsCfg.up || lsCfg.down || lsCfg.left || lsCfg.right || lsCfg.ul || lsCfg.ur || lsCfg.dl || lsCfg.dr));
        const suppressRsAnalog = !!(rsCfg && (rsCfg.up || rsCfg.down || rsCfg.left || rsCfg.right || rsCfg.ul || rsCfg.ur || rsCfg.dl || rsCfg.dr));

        // 🟢 [Anatomical Space 학습 중] 3D 원시 자이로만 수집하고 마우스 출력 차단
        if (anatCalibPhase !== 'IDLE') {
            SDL_GameControllerGetSensorData(controller, 2, gyroValues, 3);
            const wx = gyroValues[0] - bias[0];
            const wy = gyroValues[1] - bias[1];
            const wz = gyroValues[2] - bias[2];
            if ((wx * wx + wy * wy + wz * wz) > 0.0025) {
                if (anatCalibPhase === 'HORIZ') anatSamplesX.push([wx, wy, wz]);
                else if (anatCalibPhase === 'VERT') anatSamplesY.push([wx, wy, wz]);
            }
            accX = 0; accY = 0;
            return;
        }

        // 🟢 [자이로 미세조정 캘리브레이션] IMU 원시값만 직접 측정하고 OS 마우스/가상패드 출력은 완전 차단
        if (isGyroMicroCalib) {
            // 🟢 패드 버튼으로 시작(Cross/A) 및 중단(Circle/B) 제어
            const startNow = (getPadButton(0) === 1);
            const cancelNow = (getPadButton(1) === 1);
            if (startNow && !gyroCalibPrevStartBtn && mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('gyro-micro-calib-btn', 'START');
            }
            if (cancelNow && !gyroCalibPrevCancelBtn && mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('gyro-micro-calib-btn', 'CANCEL');
            }
            gyroCalibPrevStartBtn = startNow;
            gyroCalibPrevCancelBtn = cancelNow;

            SDL_GameControllerGetSensorData(controller, 2, gyroValues, 3);
            const axes = getGyroAxes(gyroValues, bias, dt);
            let rawY = axes.x * (CONFIG.INVERT_X ? -1 : 1);
            let rawP = axes.y * (CONFIG.INVERT_Y ? -1 : 1);

            let dP_counts_ms = rawP * RAD_TO_DEG * degToCountsPerMs;
            let dY_counts_ms = rawY * RAD_TO_DEG * degToCountsPerMs;

            const realDeadzoneCountsMs = (CALIBRATION.deadzone || 0.0) * dpiScale;
            const deadzoneSq = realDeadzoneCountsMs * realDeadzoneCountsMs;
            const magSqCounts = (dP_counts_ms * dP_counts_ms) + (dY_counts_ms * dY_counts_ms);

            let tx = 0;
            let ty = 0;
            if (magSqCounts > deadzoneSq) {
                tx = -dY_counts_ms * dt;
                ty = -dP_counts_ms * dt * (CALIBRATION.yScale || 1.0);
            }

            if (Math.abs(tx) < 0.001) tx = 0;
            if (Math.abs(ty) < 0.001) ty = 0;

            const rawSpeedCountsPerMs = Math.sqrt(tx * tx + ty * ty) / dt;
            // UI 슬라이더(filterFull / filterOff)와 동일한 1600 DPI 스케일로 역정규화
            const uiSpeed = (dpiScale > 0) ? (rawSpeedCountsPerMs / dpiScale) : rawSpeedCountsPerMs;

            const CAL_BASE_FULL = 0.32;
            const CAL_BASE_OFF = 0.64;
            const CAL_BASE_MIN_WT = 0.06;
            const CAL_BASE_STAB = 0.875;

            if (Math.abs(tx) < 0.0001 && Math.abs(ty) < 0.0001) {
                gyroCalibZeroMs = Math.min(1000, gyroCalibZeroMs + dt);
                gyroCalibAeRef *= Math.pow(0.88, dt);
                if (gyroCalibAeRef < 0.001) gyroCalibAeRef = 0;
            } else {
                gyroCalibZeroMs = 0;
            }

            // 🟢 화면 커서는 기준 AE 필터(0.32 / 0.64 / 0 / 0.70) 적용, 내부 측정(gyroCalibAeRef)은 원시 IMU 유지
            let filtTx = tx;
            let filtTy = ty;
            if (uiSpeed > CAL_BASE_OFF) {
                gyroCalibAeRef = Math.min(uiSpeed, Math.max(4.0, CAL_BASE_OFF * 4.0));
                filtTx = tx + gyroCalibBaseLpfX;
                filtTy = ty + gyroCalibBaseLpfY;
                gyroCalibBaseLpfX = 0;
                gyroCalibBaseLpfY = 0;
            } else {
                if (uiSpeed > 0) {
                    const riseAlpha = 1.0 - Math.pow(0.80, dt);
                    gyroCalibAeRef = (uiSpeed * riseAlpha) + (gyroCalibAeRef * (1.0 - riseAlpha));
                }

                let microWeight = CAL_BASE_MIN_WT;
                if (gyroCalibAeRef <= CAL_BASE_FULL) {
                    microWeight = 1.0;
                } else if (gyroCalibAeRef < CAL_BASE_OFF) {
                    let dropRatio = (gyroCalibAeRef - CAL_BASE_FULL) / (CAL_BASE_OFF - CAL_BASE_FULL);
                    dropRatio = dropRatio * dropRatio * (3.0 - 2.0 * dropRatio);
                    microWeight = 1.0 - (dropRatio * (1.0 - CAL_BASE_MIN_WT));
                }

                const engineSmoothing = CAL_BASE_STAB * microWeight;
                if (engineSmoothing > 0.0) {
                    const extractRatio = 1.0 - Math.pow(engineSmoothing, dt);
                    gyroCalibBaseLpfX += tx;
                    gyroCalibBaseLpfY += ty;
                    filtTx = gyroCalibBaseLpfX * extractRatio;
                    filtTy = gyroCalibBaseLpfY * extractRatio;
                    gyroCalibBaseLpfX -= filtTx;
                    gyroCalibBaseLpfY -= filtTy;

                    if (gyroCalibZeroMs >= 8.0) {
                        const brake = Math.pow(0.5, dt);
                        gyroCalibBaseLpfX *= brake;
                        gyroCalibBaseLpfY *= brake;
                    }
                    if (Math.abs(gyroCalibBaseLpfX) < 0.001) gyroCalibBaseLpfX = 0;
                    if (Math.abs(gyroCalibBaseLpfY) < 0.001) gyroCalibBaseLpfY = 0;
                } else {
                    filtTx = tx + gyroCalibBaseLpfX;
                    filtTy = ty + gyroCalibBaseLpfY;
                    gyroCalibBaseLpfX = 0;
                    gyroCalibBaseLpfY = 0;
                }
            }

            // 🟢 1600 DPI 기준 1도트 이상 누적 반전만 집계 (고DPI 노이즈 과다 반영 방지)
            const normScale = (dpiScale > 0) ? dpiScale : 1.0;
            gyroCalibRevAccX += tx / normScale;
            gyroCalibRevAccY += ty / normScale;
            if (Math.abs(gyroCalibRevAccX) >= 1.0) {
                const sx = Math.sign(gyroCalibRevAccX);
                if (gyroCalibPrevSx !== 0 && sx !== gyroCalibPrevSx) gyroCalibReversals++;
                gyroCalibPrevSx = sx;
                gyroCalibRevAccX = 0;
            }
            if (Math.abs(gyroCalibRevAccY) >= 1.0) {
                const sy = Math.sign(gyroCalibRevAccY);
                if (gyroCalibPrevSy !== 0 && sy !== gyroCalibPrevSy) gyroCalibReversals++;
                gyroCalibPrevSy = sy;
                gyroCalibRevAccY = 0;
            }

            gyroCalibAccumDx += filtTx;
            gyroCalibAccumDy += filtTy;

            if (tickNow - gyroCalibLastSend >= 8 && mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('gyro-micro-calib-sample', {
                    dx: gyroCalibAccumDx,
                    dy: gyroCalibAccumDy,
                    aeRef: gyroCalibAeRef,
                    hasMove: (rawSpeedCountsPerMs > 0),
                    reversals: gyroCalibReversals
                });
                gyroCalibAccumDx = 0;
                gyroCalibAccumDy = 0;
                gyroCalibReversals = 0;
                gyroCalibLastSend = tickNow;
            }

            accX = 0;
            accY = 0;
            return;
        }

        // 🟢 [버튼 클릭 순간 X/Y 비대칭 댐핑 + 스틱 델타 댐핑] 0->1 상승 엣지 1회 발동 (홀드 중 재발동 없음)
        let yDampMult = 1.0;
        let xDampMult = 1.0;
        const anyClickDampOn = !!(CONFIG.BTN_YDAMP_ENABLE || CONFIG.LS_CDAMP_ENABLE || CONFIG.RS_CDAMP_ENABLE);
        if (anyClickDampOn) {
            let curMask = 0;
            if (CONFIG.BTN_YDAMP_FACE !== false) {
                if (SDL_GameControllerGetButton(controller, 0)) curMask |= (1 << 0);
                if (SDL_GameControllerGetButton(controller, 1)) curMask |= (1 << 1);
                if (SDL_GameControllerGetButton(controller, 2)) curMask |= (1 << 2);
                if (SDL_GameControllerGetButton(controller, 3)) curMask |= (1 << 3);
            }
            if (CONFIG.BTN_YDAMP_BUMPER !== false) {
                if (SDL_GameControllerGetButton(controller, 9))  curMask |= (1 << 4);
                if (SDL_GameControllerGetButton(controller, 10)) curMask |= (1 << 5);
            }
            if (CONFIG.BTN_YDAMP_TRIGGER !== false) {
                // 히스테리시스(누름 > 6000, 해제 < 3000)로 아날로그 트리거 떨림 오발동 방지
                const prevL2 = (btnYDampPrevMask & (1 << 6)) !== 0;
                const prevR2 = (btnYDampPrevMask & (1 << 7)) !== 0;
                if (prevL2 ? (l2Axis > 3000) : (l2Axis > 6000)) curMask |= (1 << 6);
                if (prevR2 ? (r2Axis > 3000) : (r2Axis > 6000)) curMask |= (1 << 7);
            }
            if (CONFIG.BTN_YDAMP_DPAD !== false) {
                if (SDL_GameControllerGetButton(controller, 11)) curMask |= (1 << 8);
                if (SDL_GameControllerGetButton(controller, 12)) curMask |= (1 << 9);
                if (SDL_GameControllerGetButton(controller, 13)) curMask |= (1 << 10);
                if (SDL_GameControllerGetButton(controller, 14)) curMask |= (1 << 11);
            }
            if (CONFIG.BTN_YDAMP_EXTRA !== false) {
                if (SDL_GameControllerGetButton(controller, 7))  curMask |= (1 << 12); // L3
                if (SDL_GameControllerGetButton(controller, 8))  curMask |= (1 << 13); // R3
                if (CONFIG.TP_SWIPE_PADDLE) {
                    // 🟢 세이버 플러스 등: 스와이프 방향 확정 전 터치 시작(0ms)에 즉시 댐핑 발동
                    if (f0Touch) curMask |= (1 << 14);
                    if (f1Touch) curMask |= (1 << 15);
                } else {
                    if (getPadButton(16)) curMask |= (1 << 14); // Paddle-1
                    if (getPadButton(17)) curMask |= (1 << 15); // Paddle-2
                    if (getPadButton(18)) curMask |= (1 << 16); // Paddle-3
                    if (getPadButton(19)) curMask |= (1 << 17); // Paddle-4
                }
                if (getPadButton(20)) curMask |= (1 << 18); // TouchClick
            }

            if (btnYDampInitialized) {
                const risingEdges = curMask & ~btnYDampPrevMask;
                const fallingEdges = CONFIG.BTN_YDAMP_RELEASE ? (~curMask & btnYDampPrevMask) : 0;
                if (risingEdges !== 0) {
                    if (CONFIG.BTN_YDAMP_ENABLE) {
                        btnYDampTotalMs = Math.max(5, Math.min(200, Number(CONFIG.BTN_YDAMP_MS) || 15));
                        btnYDampRemainMs = btnYDampTotalMs;
                    }
                    if (CONFIG.LS_CDAMP_ENABLE) {
                        lsCdampTotalMs = Math.max(5, Math.min(200, Number(CONFIG.LS_CDAMP_MS) || 15));
                        lsCdampRemainMs = lsCdampTotalMs;
                    }
                    if (CONFIG.RS_CDAMP_ENABLE) {
                        rsCdampTotalMs = Math.max(5, Math.min(200, Number(CONFIG.RS_CDAMP_MS) || 15));
                        rsCdampRemainMs = rsCdampTotalMs;
                    }
                } else if (fallingEdges !== 0) {
                    if (CONFIG.BTN_YDAMP_ENABLE) {
                        const baseMs = Math.max(5, Math.min(200, Number(CONFIG.BTN_YDAMP_MS) || 15));
                        btnYDampTotalMs = Math.max(5, Math.round(baseMs * 0.6));
                        btnYDampRemainMs = Math.max(btnYDampRemainMs, btnYDampTotalMs);
                    }
                    if (CONFIG.LS_CDAMP_ENABLE) {
                        const baseMs = Math.max(5, Math.min(200, Number(CONFIG.LS_CDAMP_MS) || 15));
                        lsCdampTotalMs = Math.max(5, Math.round(baseMs * 0.6));
                        lsCdampRemainMs = Math.max(lsCdampRemainMs, lsCdampTotalMs);
                    }
                    if (CONFIG.RS_CDAMP_ENABLE) {
                        const baseMs = Math.max(5, Math.min(200, Number(CONFIG.RS_CDAMP_MS) || 15));
                        rsCdampTotalMs = Math.max(5, Math.round(baseMs * 0.6));
                        rsCdampRemainMs = Math.max(rsCdampRemainMs, rsCdampTotalMs);
                    }
                }
            } else {
                btnYDampInitialized = true;
            }
            btnYDampPrevMask = curMask;

            if (CONFIG.BTN_YDAMP_ENABLE && btnYDampRemainMs > 0) {
                const cutRatioY = Math.max(0.0, Math.min(1.0, (Number(CONFIG.BTN_YDAMP_PCT) || 0) / 100.0));
                const cutRatioX = Math.max(0.0, Math.min(1.0, (Number(CONFIG.BTN_XDAMP_PCT) || 0) / 100.0));
                const rampMs = Math.min(15.0, btnYDampTotalMs * 0.25);
                if (btnYDampRemainMs > rampMs) {
                    yDampMult = 1.0 - cutRatioY;
                    xDampMult = 1.0 - cutRatioX;
                } else {
                    const recovery = 1.0 - (btnYDampRemainMs / rampMs);
                    yDampMult = (1.0 - cutRatioY) + (cutRatioY * recovery);
                    xDampMult = (1.0 - cutRatioX) + (cutRatioX * recovery);
                }
                btnYDampRemainMs = Math.max(0, btnYDampRemainMs - dt);
            } else if (!CONFIG.BTN_YDAMP_ENABLE) {
                btnYDampRemainMs = 0;
            }

            // 🟢 [v4.0.2] LS / RS 스틱 클릭 델타 댐핑 (직전 위치 유지 + 갑작스러운 변화량만 감쇠)
            if (CONFIG.LS_CDAMP_ENABLE && lsCdampRemainMs > 0) {
                const cut = Math.max(0.0, Math.min(1.0, (Number(CONFIG.LS_CDAMP_PCT) || 0) / 100.0));
                const rampMs = Math.min(15.0, lsCdampTotalMs * 0.25);
                const mult = (lsCdampRemainMs > rampMs) ? (1.0 - cut) : ((1.0 - cut) + cut * (1.0 - lsCdampRemainMs / rampMs));
                lsPipeState.outX = lsPipeState.prevOutX + (lsPipeState.outX - lsPipeState.prevOutX) * mult;
                lsPipeState.outY = lsPipeState.prevOutY + (lsPipeState.outY - lsPipeState.prevOutY) * mult;
                lsCdampRemainMs = Math.max(0, lsCdampRemainMs - dt);
            } else if (!CONFIG.LS_CDAMP_ENABLE) {
                lsCdampRemainMs = 0;
            }
            if (CONFIG.RS_CDAMP_ENABLE && rsCdampRemainMs > 0) {
                const cut = Math.max(0.0, Math.min(1.0, (Number(CONFIG.RS_CDAMP_PCT) || 0) / 100.0));
                const rampMs = Math.min(15.0, rsCdampTotalMs * 0.25);
                const mult = (rsCdampRemainMs > rampMs) ? (1.0 - cut) : ((1.0 - cut) + cut * (1.0 - rsCdampRemainMs / rampMs));
                rsPipeState.outX = rsPipeState.prevOutX + (rsPipeState.outX - rsPipeState.prevOutX) * mult;
                rsPipeState.outY = rsPipeState.prevOutY + (rsPipeState.outY - rsPipeState.prevOutY) * mult;
                rsCdampRemainMs = Math.max(0, rsCdampRemainMs - dt);
            } else if (!CONFIG.RS_CDAMP_ENABLE) {
                rsCdampRemainMs = 0;
            }
        } else if (btnYDampInitialized || btnYDampRemainMs > 0 || lsCdampRemainMs > 0 || rsCdampRemainMs > 0) {
            btnYDampInitialized = false;
            btnYDampPrevMask = 0;
            btnYDampRemainMs = 0;
            lsCdampRemainMs = 0;
            rsCdampRemainMs = 0;
        }
        lsPipeState.prevOutX = lsPipeState.outX;
        lsPipeState.prevOutY = lsPipeState.outY;
        rsPipeState.prevOutX = rsPipeState.outX;
        rsPipeState.prevOutY = rsPipeState.outY;

        let rumbleBoost = 0.0;
        if (CONFIG.RUMBLE_DAMP_ENABLE) {
            if (rumbleActivePeak > rumbleDampEnv) {
                rumbleDampEnv = rumbleActivePeak;
            } else if (rumbleDampEnv > 0.0) {
                rumbleDampEnv *= Math.exp(-dt / 65.0);
                if (rumbleDampEnv < 0.005) rumbleDampEnv = 0.0;
            }
            const rawRStr = Number(CONFIG.RUMBLE_DAMP_STRENGTH);
            const rStr = Number.isFinite(rawRStr) ? Math.max(0.0, Math.min(0.30, rawRStr)) : 0.15;
            rumbleBoost = rStr * rumbleDampEnv;
        } else {
            rumbleDampEnv = 0.0;
        }

        if (isNativeGyroDirect) {
            if (hasAccelSensor && SDL_GameControllerGetSensorData(controller, 1, accelValues, 3) === 0) {
                const ACCEL_SCALE = 8192.0 / 9.80665;
                natSendAx = clamp16Bit(accelValues[0] * ACCEL_SCALE);
                natSendAy = clamp16Bit(accelValues[1] * ACCEL_SCALE);
                natSendAz = clamp16Bit(accelValues[2] * ACCEL_SCALE);
            }

            let outDpsX = 0, outDpsY = 0, outDpsZ = 0;
            if (gyroEnabled) {
                SDL_GameControllerGetSensorData(controller, 2, gyroValues, 3);
                const dz0 = (CONFIG.DEADZONES ? CONFIG.DEADZONES[0] : 0) / RAD_TO_DEG;
                const dz1 = (CONFIG.DEADZONES ? CONFIG.DEADZONES[1] : 0) / RAD_TO_DEG;
                const dz2 = (CONFIG.DEADZONES ? CONFIG.DEADZONES[2] : 0) / RAD_TO_DEG;
                const gScale = CONFIG.GYRO_HALF_SCALE ? 0.5 : 1.0;

                let dpsX = applyGyroDeadzone((gyroValues[0] - bias[0]) * gScale, dz0) * RAD_TO_DEG;
                let dpsY = applyGyroDeadzone((gyroValues[1] - bias[1]) * gScale, dz1) * RAD_TO_DEG;
                let dpsZ = applyGyroDeadzone((gyroValues[2] - bias[2]) * gScale, dz2) * RAD_TO_DEG;

                // 🟢 [AE Native] 3D 원형 미세 데드존 (S자 스무스 리커버리, 등방성 100% 보존)
                const natDz = Math.max(0.0, Math.min(5.0, Number(CONFIG.NATIVE_GYRO_DEADZONE) || 0.0));
                if (natDz > 0.001) {
                    const mag3d = Math.sqrt(dpsX * dpsX + dpsY * dpsY + dpsZ * dpsZ);
                    if (mag3d <= natDz) {
                        dpsX = 0; dpsY = 0; dpsZ = 0;
                    } else if (mag3d < natDz * 2.0) {
                        const r = (mag3d - natDz) / natDz;
                        const smoothR = r * r * (3.0 - 2.0 * r);
                        dpsX *= smoothR; dpsY *= smoothR; dpsZ *= smoothR;
                    }
                }

                dpsX *= yDampMult;
                dpsY *= xDampMult;
                dpsZ *= xDampMult;

                // 3DoF Vector Damping (Vectoring 1 & 2)
                const gVecStr = Math.min(0.85, Math.max(0.0, Number(CALIBRATION.gyroVecDamp) || 0.0));
                const gVecMode = (Number(CALIBRATION.gyroVecMode) === 2) ? 2 : 1;
                if (gVecStr > 0.001) {
                    const vmag = Math.sqrt(dpsX * dpsX + dpsY * dpsY + dpsZ * dpsZ);
                    const uiVSpd = vmag * NATIVE_UI_SPD_SCALE;
                    const isMicroStop = (gVecMode === 2) ? (uiVSpd <= 0.05) : (vmag <= 0.01);
                    if (!isMicroStop && vmag > 0.01) {
                        natVecZeroMs = 0;
                        const nx = dpsX / vmag, ny = dpsY / vmag, nz = dpsZ / vmag;
                        if (natVecUx === 0 && natVecUy === 0 && natVecUz === 0) {
                            natVecUx = nx; natVecUy = ny; natVecUz = nz;
                            natVecConf = (gVecMode === 2) ? 0.25 : 1.0;
                        } else {
                            const vPar = (dpsX * natVecUx) + (dpsY * natVecUy) + (dpsZ * natVecUz);
                            const px = natVecUx * vPar, py = natVecUy * vPar, pz = natVecUz * vPar;
                            const ox = dpsX - px, oy = dpsY - py, oz = dpsZ - pz;
                            const omag = Math.sqrt(ox * ox + oy * oy + oz * oz);
                            if (vPar > 0 && omag < vPar * 0.55) {
                                if (gVecMode === 2) natVecConf += (1.0 - natVecConf) * (1.0 - Math.pow(0.85, dt));
                                const conf = (gVecMode === 2) ? natVecConf : 1.0;
                                const ratio = omag / (vPar * 0.55);
                                const damp = gVecStr * conf * (1.0 - ratio * ratio);
                                dpsX = px + ox * (1.0 - damp);
                                dpsY = py + oy * (1.0 - damp);
                                dpsZ = pz + oz * (1.0 - damp);
                                const vAlpha = 1.0 - Math.pow(0.88, dt);
                                natVecUx = natVecUx * (1.0 - vAlpha) + nx * vAlpha;
                                natVecUy = natVecUy * (1.0 - vAlpha) + ny * vAlpha;
                                natVecUz = natVecUz * (1.0 - vAlpha) + nz * vAlpha;
                                const ulen = Math.sqrt(natVecUx * natVecUx + natVecUy * natVecUy + natVecUz * natVecUz);
                                if (ulen > 0.001) { natVecUx /= ulen; natVecUy /= ulen; natVecUz /= ulen; }
                            } else {
                                natVecUx = nx; natVecUy = ny; natVecUz = nz;
                                natVecConf = (gVecMode === 2) ? 0.25 : 1.0;
                            }
                        }
                    } else {
                        natVecZeroMs += dt;
                        if (gVecMode === 2) {
                            if (natVecZeroMs > 8.0) {
                                natVecConf *= Math.pow(0.94, dt);
                                if (natVecConf < 0.02 || natVecZeroMs >= 80.0) { natVecConf = 0; natVecUx = 0; natVecUy = 0; natVecUz = 0; }
                            }
                        } else if (natVecZeroMs >= 25.0) {
                            natVecUx = 0; natVecUy = 0; natVecUz = 0; natVecConf = 0;
                        }
                    }
                } else if (natVecUx !== 0 || natVecUy !== 0 || natVecUz !== 0) {
                    natVecUx = 0; natVecUy = 0; natVecUz = 0; natVecZeroMs = 0; natVecConf = 0;
                }

                // 3D 거리보존 탱크 AE Filter + Smart Jitter Adapt + Rumble Damping
                const dtSec = dt * 0.001;
                const stepX = dpsX * dtSec, stepY = dpsY * dtSec, stepZ = dpsZ * dtSec;
                const rawDpsMag = Math.sqrt(dpsX * dpsX + dpsY * dpsY + dpsZ * dpsZ);
                const uiSpeed = rawDpsMag * NATIVE_UI_SPD_SCALE;
                let nativeBypassed = false;
                let jitterBoost = 0.0;
                let outStepX = stepX, outStepY = stepY, outStepZ = stepZ;

                if (CONFIG.FILTER_MODE === "AE") {
                    const filterFull = CALIBRATION.filterFull !== undefined ? Number(CALIBRATION.filterFull) : 0.0;
                    let filterOff = CALIBRATION.filterOff !== undefined ? Number(CALIBRATION.filterOff) : 0.0;
                    const minWeight = CALIBRATION.minWeight !== undefined ? Number(CALIBRATION.minWeight) : 0.0;
                    const stabPower = CALIBRATION.stabilizePower !== undefined ? parseFloat(CALIBRATION.stabilizePower) : 0.0;
                    if (filterOff <= filterFull) filterOff = filterFull + 0.01;

                    const useInstant = CONFIG.JITTER_ADAPT_INSTANT === true;
                    const useCond = CONFIG.JITTER_ADAPT_COND === true;
                    if (useInstant || useCond) {
                        let fastJitter = 0.0;
                        const stepMag = rawDpsMag * dtSec;
                        if (stepMag > 1e-5 && uiSpeed <= filterOff) {
                            const fastAlpha = 1.0 - Math.exp(-dt / 30.0);
                            natErVx += fastAlpha * (stepX - natErVx);
                            natErVy += fastAlpha * (stepY - natErVy);
                            natErVz += fastAlpha * (stepZ - natErVz);
                            natErMag += fastAlpha * (stepMag - natErMag);
                            const fastNet = Math.sqrt(natErVx * natErVx + natErVy * natErVy + natErVz * natErVz);
                            const fastER = (natErMag > 1e-5) ? Math.min(1.0, fastNet / natErMag) : 1.0;
                            fastJitter = Math.max(0.0, (1.0 - fastER - 0.15) / 0.85);
                            if (useCond) natErSlow += (1.0 - Math.exp(-dt / 3000.0)) * (fastJitter - natErSlow);
                        } else {
                            const fd = Math.pow(0.92, dt);
                            natErVx *= fd; natErVy *= fd; natErVz *= fd; natErMag *= fd;
                            if (natErMag < 1e-6) { natErVx = 0; natErVy = 0; natErVz = 0; natErMag = 0; }
                            if (useCond && natErSlow > 0.0) {
                                natErSlow *= Math.pow(0.9995, dt);
                                if (natErSlow < 0.001) natErSlow = 0.0;
                            }
                        }
                        const rawAdaptStr = Number(CONFIG.JITTER_ADAPT_STRENGTH);
                        const adaptStr = Number.isFinite(rawAdaptStr) ? Math.max(0.0, Math.min(0.30, rawAdaptStr)) : 0.12;
                        let jRatio = 0.0;
                        if (useInstant && useCond) jRatio = Math.min(1.0, fastJitter * 0.65 + natErSlow * 0.35);
                        else if (useInstant) jRatio = fastJitter;
                        else jRatio = natErSlow;
                        jitterBoost = adaptStr * jRatio;
                    } else if (natErMag > 0 || natErSlow > 0) {
                        natErVx = 0; natErVy = 0; natErVz = 0; natErMag = 0; natErSlow = 0;
                    }

                    if (rawDpsMag < 0.01) {
                        nativeZeroMs = Math.min(1000, nativeZeroMs + dt);
                        nativeAeSpeedRef *= Math.pow(0.88, dt);
                        if (nativeAeSpeedRef < 0.001) nativeAeSpeedRef = 0;
                    } else {
                        nativeZeroMs = 0;
                    }

                    if (stabPower <= 0.0) {
                        if (uiSpeed > 0) {
                            const riseAlpha = 1.0 - Math.pow(0.80, dt);
                            nativeAeSpeedRef = (uiSpeed * riseAlpha) + (nativeAeSpeedRef * (1.0 - riseAlpha));
                        }
                        outStepX = stepX + nativeTankX; outStepY = stepY + nativeTankY; outStepZ = stepZ + nativeTankZ;
                        nativeTankX = 0; nativeTankY = 0; nativeTankZ = 0;
                    } else if (uiSpeed > filterOff) {
                        nativeBypassed = true;
                        nativeAeSpeedRef = Math.min(uiSpeed, Math.max(4.0, filterOff * 4.0));
                        outStepX = stepX + nativeTankX; outStepY = stepY + nativeTankY; outStepZ = stepZ + nativeTankZ;
                        nativeTankX = 0; nativeTankY = 0; nativeTankZ = 0;
                    } else {
                        if (uiSpeed > 0) {
                            const riseAlpha = 1.0 - Math.pow(0.80, dt);
                            nativeAeSpeedRef = (uiSpeed * riseAlpha) + (nativeAeSpeedRef * (1.0 - riseAlpha));
                        }
                        let microWeight = minWeight;
                        if (nativeAeSpeedRef <= filterFull) microWeight = 1.0;
                        else if (nativeAeSpeedRef < filterOff) {
                            let dropRatio = (nativeAeSpeedRef - filterFull) / (filterOff - filterFull);
                            dropRatio = dropRatio * dropRatio * (3.0 - 2.0 * dropRatio);
                            microWeight = 1.0 - (dropRatio * (1.0 - minWeight));
                        }
                        const effStab = Math.min(0.95, stabPower + jitterBoost + (rumbleBoost * microWeight));
                        const engineSmoothing = Math.min(0.99, effStab) * microWeight;
                        if (engineSmoothing > 0.0) {
                            const extractRatio = 1.0 - Math.pow(engineSmoothing, dt);
                            nativeTankX += stepX; nativeTankY += stepY; nativeTankZ += stepZ;
                            outStepX = nativeTankX * extractRatio;
                            outStepY = nativeTankY * extractRatio;
                            outStepZ = nativeTankZ * extractRatio;
                            nativeTankX -= outStepX; nativeTankY -= outStepY; nativeTankZ -= outStepZ;

                            if (nativeZeroMs >= 8.0) {
                                const brake = Math.pow(0.5, dt);
                                nativeTankX *= brake; nativeTankY *= brake; nativeTankZ *= brake;
                            }
                            if (Math.abs(nativeTankX) < 1e-5) nativeTankX = 0;
                            if (Math.abs(nativeTankY) < 1e-5) nativeTankY = 0;
                            if (Math.abs(nativeTankZ) < 1e-5) nativeTankZ = 0;
                        } else {
                            outStepX = stepX + nativeTankX; outStepY = stepY + nativeTankY; outStepZ = stepZ + nativeTankZ;
                            nativeTankX = 0; nativeTankY = 0; nativeTankZ = 0;
                        }
                    }
                } else {
                    nativeTankX = 0; nativeTankY = 0; nativeTankZ = 0; nativeAeSpeedRef = 0; nativeZeroMs = 0;
                }

                let filtX = outStepX / dtSec;
                let filtY = outStepY / dtSec;
                let filtZ = outStepZ / dtSec;

                // 3D Gyro Fine-Tuning
                const filtMagDps = Math.sqrt(filtX * filtX + filtY * filtY + filtZ * filtZ);
                const normFineSpd = filtMagDps * NATIVE_UI_SPD_SCALE;
                if (!nativeBypassed && M_FINE_LUT_SIZE > 0 && normFineSpd > 0.0001) {
                    const M_SMOOTH_RANGE = CONFIG.M_SMOOTH_RANGE !== undefined ? parseFloat(CONFIG.M_SMOOTH_RANGE) : 10.0;
                    const curveMult = getUltraFineMultiplier(normFineSpd, M_SMOOTH_RANGE, gyroFineLut, M_FINE_LUT_SIZE);
                    filtX *= curveMult; filtY *= curveMult; filtZ *= curveMult;
                }

                // 3D Tremor Cancellation
                const curMagDps = Math.sqrt(filtX * filtX + filtY * filtY + filtZ * filtZ);
                const curUiSpd = curMagDps * NATIVE_UI_SPD_SCALE;
                if (!nativeBypassed) {
                    const tremorSup = CONFIG.M_TREMOR_SUPPRESSION !== undefined ? parseFloat(CONFIG.M_TREMOR_SUPPRESSION) : 0.0;
                    if (tremorSup > 0.0 && curMagDps > 0.01 && curUiSpd < 0.5 && natLastSpd < 0.5) {
                        const ux = filtX / curMagDps, uy = filtY / curMagDps, uz = filtZ / curMagDps;
                        const cosTheta = (ux * natLastDirX) + (uy * natLastDirY) + (uz * natLastDirZ);
                        if (cosTheta < 0.0) {
                            const effTremor = Math.min(0.95, tremorSup + jitterBoost + rumbleBoost);
                            const mult = 1.0 - (effTremor * (-cosTheta));
                            filtX *= mult; filtY *= mult; filtZ *= mult;
                        }
                        natLastDirX = ux; natLastDirY = uy; natLastDirZ = uz;
                    } else if (curMagDps > 0.01) {
                        natLastDirX = filtX / curMagDps; natLastDirY = filtY / curMagDps; natLastDirZ = filtZ / curMagDps;
                    }
                    natLastSpd = curUiSpd;
                } else if (curMagDps > 0.01) {
                    natLastDirX = filtX / curMagDps; natLastDirY = filtY / curMagDps; natLastDirZ = filtZ / curMagDps;
                }

                // 1:1 Fusion Lock 분기
                const is1to1 = (CONFIG.NATIVE_1TO1_LOCK === true);
                const rawNatSens = Number(CONFIG.NATIVE_GYRO_SENS);
                const nativeSens = (!is1to1 && Number.isFinite(rawNatSens) && rawNatSens > 0) ? Math.max(0.05, Math.min(5.0, rawNatSens)) : 1.0;
                const rawNatYS = Number(CONFIG.NATIVE_GYRO_Y_SCALE);
                const nativeYScale = (!is1to1 && Number.isFinite(rawNatYS) && rawNatYS > 0) ? Math.max(0.05, Math.min(3.0, rawNatYS)) : 1.0;
                const invY = (!is1to1 && CONFIG.INVERT_Y) ? -1 : 1;
                const invX = (!is1to1 && CONFIG.INVERT_X) ? -1 : 1;

                outDpsX = filtX * nativeSens * nativeYScale * invY;
                outDpsY = filtY * nativeSens * invX;
                outDpsZ = filtZ * nativeSens * invX;

                const nativeAntiDps = is1to1 ? 0 : (Number(CONFIG.NATIVE_GYRO_ANTI_DEADZONE) || 0);
                if (nativeAntiDps > 0) {
                    const mSq = outDpsX * outDpsX + outDpsY * outDpsY + outDpsZ * outDpsZ;
                    if (mSq > 0.185) {
                        const m = Math.sqrt(mSq);
                        const ratio = (m + nativeAntiDps) / m;
                        outDpsX *= ratio; outDpsY *= ratio; outDpsZ *= ratio;
                    } else {
                        outDpsX = 0; outDpsY = 0; outDpsZ = 0;
                    }
                }

                natSendGx = clamp16Bit(outDpsX * NATIVE_GYRO_LSB_PER_DPS);
                natSendGy = clamp16Bit(outDpsY * NATIVE_GYRO_LSB_PER_DPS);
                natSendGz = clamp16Bit(outDpsZ * NATIVE_GYRO_LSB_PER_DPS);

                if (rawDpsMag > 0.01) {
                    const gyroUiInt = getUiIpcInterval();
                    if (gyroUiInt !== Infinity && tickNow - lastIpcSendTime > gyroUiInt) {
                        mainWindow.webContents.send('gyro-move', {
                            x: -outDpsY * NATIVE_UI_SPD_SCALE * dt,
                            y: -outDpsX * NATIVE_UI_SPD_SCALE * dt,
                            aeSpd: uiSpeed,
                            fineSpd: normFineSpd,
                            padSpd: uiSpeed * 20.0,
                            accelSpd: uiSpeed,
                            aeBypass: nativeBypassed
                        });
                        lastIpcSendTime = tickNow;
                    }
                }
            } else {
                resetNative3dState();
            }

            if (isDsuOnlyMode || CONFIG.DSU_UDP_ENABLE === true) {
                sendDsuMotionFrame(tickNow, outDpsX, outDpsY, outDpsZ, lsX, lsY, rsX, rsY, l2Axis, r2Axis, f0Touch, f0X, f0Y, f1Touch, f1X, f1Y);
            }
        } else {
            if (gyroEnabled) {
                SDL_GameControllerGetSensorData(controller, 2, gyroValues, 3);
                const axes = getGyroAxes(gyroValues, bias, dt);
                let rawY = axes.x * (CONFIG.INVERT_X ? -1 : 1);
                let rawP = axes.y * (CONFIG.INVERT_Y ? -1 : 1);

                let dP_counts_ms = rawP * RAD_TO_DEG * degToCountsPerMs * yDampMult;
                let dY_counts_ms = rawY * RAD_TO_DEG * degToCountsPerMs * xDampMult;

                const realDeadzoneCountsMs = (CALIBRATION.deadzone || 0.0) * dpiScale;
                const deadzoneSq = realDeadzoneCountsMs * realDeadzoneCountsMs;
                const magSqCounts = (dP_counts_ms * dP_counts_ms) + (dY_counts_ms * dY_counts_ms);
                
                if (magSqCounts > deadzoneSq) {
                    finalTX += -dY_counts_ms * dt;
                    finalTY += -dP_counts_ms * dt * (CALIBRATION.yScale || 1.0);
                }
            }


            // 🟢 [2DoF Vectoring 1 & 2] 진행 방향(100% Raw) 보존 + 직교 잔떨림 소프트 감쇠
            const gVecStr = Math.min(0.85, Math.max(0.0, Number(CALIBRATION.gyroVecDamp) || 0.0));
            const gVecMode = (Number(CALIBRATION.gyroVecMode) === 2) ? 2 : 1;
            if (gVecStr > 0.001) {
                const vmag = Math.sqrt(finalTX * finalTX + finalTY * finalTY);
                const vSpeed = vmag / dt;
                const isMicroStop = (gVecMode === 2) ? (vSpeed <= (0.05 * dpiScale)) : (vmag <= 0.001);

                if (!isMicroStop && vmag > 0.001) {
                    gyroVecZeroMs = 0;
                    const nx = finalTX / vmag, ny = finalTY / vmag;
                    if (gyroVecUx === 0 && gyroVecUy === 0) {
                        gyroVecUx = nx; gyroVecUy = ny;
                        gyroVecConf = (gVecMode === 2) ? 0.25 : 1.0;
                    } else {
                        const vPar = (finalTX * gyroVecUx) + (finalTY * gyroVecUy);
                        const px = gyroVecUx * vPar, py = gyroVecUy * vPar;
                        const ox = finalTX - px, oy = finalTY - py;
                        const omag = Math.sqrt(ox * ox + oy * oy);

                        if (vPar > 0 && omag < vPar * 0.55) {
                            if (gVecMode === 2) {
                                const cAlpha = 1.0 - Math.pow(0.85, dt);
                                gyroVecConf += (1.0 - gyroVecConf) * cAlpha;
                            }
                            const conf = (gVecMode === 2) ? gyroVecConf : 1.0;
                            const ratio = omag / (vPar * 0.55);
                            const damp = gVecStr * conf * (1.0 - ratio * ratio);
                            finalTX = px + ox * (1.0 - damp);
                            finalTY = py + oy * (1.0 - damp);
                            const vAlpha = 1.0 - Math.pow(0.88, dt);
                            gyroVecUx = gyroVecUx * (1.0 - vAlpha) + nx * vAlpha;
                            gyroVecUy = gyroVecUy * (1.0 - vAlpha) + ny * vAlpha;
                            const ulen = Math.sqrt(gyroVecUx * gyroVecUx + gyroVecUy * gyroVecUy);
                            if (ulen > 0.001) { gyroVecUx /= ulen; gyroVecUy /= ulen; }
                        } else {
                            gyroVecUx = nx; gyroVecUy = ny;
                            gyroVecConf = (gVecMode === 2) ? 0.25 : 1.0;
                        }
                    }
                } else {
                    gyroVecZeroMs += dt;
                    if (gVecMode === 2) {
                        if (gyroVecZeroMs > 8.0) {
                            gyroVecConf *= Math.pow(0.94, dt);
                            if (gyroVecConf < 0.02 || gyroVecZeroMs >= 80.0) {
                                gyroVecConf = 0; gyroVecUx = 0; gyroVecUy = 0;
                            }
                        }
                    } else if (gyroVecZeroMs >= 25.0) {
                        gyroVecUx = 0; gyroVecUy = 0; gyroVecConf = 0;
                    }
                }
            } else if (gyroVecUx !== 0 || gyroVecUy !== 0 || gyroVecConf !== 0) {
                gyroVecUx = 0; gyroVecUy = 0; gyroVecZeroMs = 0; gyroVecConf = 0;
            }

            // 🟢 다이나믹 앵글 스내핑 (Counts/ms 기반)
            if (CALIBRATION.angle_snapping > 0) {
                const snapLimit = (CALIBRATION.angle_snap_limit || 0) * dpiScale;
                let shouldSnap = true;

                if (snapLimit > 0) {
                    const currentSpeedCountsPerMs = Math.sqrt(finalTX * finalTX + finalTY * finalTY) / dt;
                    if (currentSpeedCountsPerMs > snapLimit) {
                        shouldSnap = false; 
                    }
                }

                if (shouldSnap) {
                    if (Math.abs(finalTX) > Math.abs(finalTY) * (1 / CALIBRATION.angle_snapping)) finalTY = 0;
                    else if (Math.abs(finalTY) > Math.abs(finalTX) * (1 / CALIBRATION.angle_snapping)) finalTX = 0;
                }
            }

            if (Math.abs(finalTX) < 0.001) finalTX = 0;
            if (Math.abs(finalTY) < 0.001) finalTY = 0;

            // ==========================================
            // 🟢 [3단계: AE Filter 업그레이드] dt 보정 거리 보존형 탱크 EMA + 0ms 바이패스
            // ==========================================
            cleanTX = finalTX;
            cleanTY = finalTY;
            let jitterBoost = 0.0;

            if (CONFIG.FILTER_MODE === "AE") {
                const filterFull = (CALIBRATION.filterFull !== undefined ? CALIBRATION.filterFull : 0.0) * dpiScale;
                let filterOff = (CALIBRATION.filterOff !== undefined ? CALIBRATION.filterOff : 0.0) * dpiScale;
                const minWeight = CALIBRATION.minWeight !== undefined ? CALIBRATION.minWeight : 0.0;
                const stabPower = CALIBRATION.stabilizePower !== undefined ? parseFloat(CALIBRATION.stabilizePower) : 0.0;

                if (filterOff <= filterFull) {
                    filterOff = filterFull + 0.01; 
                }

                const rawMag = Math.sqrt(finalTX * finalTX + finalTY * finalTY);
                const rawSpeedCountsPerMs = rawMag / dt;

                // 🟢 [Smart Jitter Adapt] 듀얼 윈도우 방향 효율비(ER) 연산
                const useInstant = CONFIG.JITTER_ADAPT_INSTANT === true;
                const useCond = CONFIG.JITTER_ADAPT_COND === true;
                if (useInstant || useCond) {
                    let fastJitter = 0.0;
                    if (rawMag > 0.001 && rawSpeedCountsPerMs <= filterOff) {
                        const fastAlpha = 1.0 - Math.exp(-dt / 30.0);
                        erFastVx += fastAlpha * (finalTX - erFastVx);
                        erFastVy += fastAlpha * (finalTY - erFastVy);
                        erFastMag += fastAlpha * (rawMag - erFastMag);

                        const fastNet = Math.sqrt(erFastVx * erFastVx + erFastVy * erFastVy);
                        const fastER = (erFastMag > 0.001) ? Math.min(1.0, fastNet / erFastMag) : 1.0;
                        // ER >= 0.85(완만한 트래킹)는 0으로 처리, 지터 구간만 0~1로 정규화
                        fastJitter = Math.max(0.0, (1.0 - fastER - 0.15) / 0.85);

                        if (useCond) {
                            const slowAlpha = 1.0 - Math.exp(-dt / 3000.0);
                            erSlowScore += slowAlpha * (fastJitter - erSlowScore);
                        }
                    } else {
                        const fastDecay = Math.pow(0.92, dt);
                        erFastVx *= fastDecay;
                        erFastVy *= fastDecay;
                        erFastMag *= fastDecay;
                        if (erFastMag < 0.0005) { erFastVx = 0; erFastVy = 0; erFastMag = 0; }
                        if (useCond && erSlowScore > 0.0) {
                            erSlowScore *= Math.pow(0.9995, dt);
                            if (erSlowScore < 0.001) erSlowScore = 0.0;
                        }
                    }

                    const rawAdaptStr = Number(CONFIG.JITTER_ADAPT_STRENGTH);
                    const adaptStr = Number.isFinite(rawAdaptStr) ? Math.max(0.0, Math.min(0.30, rawAdaptStr)) : 0.15;
                    let jitterRatio = 0.0;
                    if (useInstant && useCond) jitterRatio = Math.min(1.0, (fastJitter * 0.65) + (erSlowScore * 0.35));
                    else if (useInstant) jitterRatio = fastJitter;
                    else jitterRatio = erSlowScore;

                    jitterBoost = adaptStr * jitterRatio;
                } else if (erFastMag > 0 || erSlowScore > 0) {
                    erFastVx = 0; erFastVy = 0; erFastMag = 0; erSlowScore = 0;
                }

                if (typeof global.aeSpeedRef === 'undefined') global.aeSpeedRef = 0;
                if (typeof global.baseLpfX === 'undefined') global.baseLpfX = 0;
                if (typeof global.baseLpfY === 'undefined') global.baseLpfY = 0;
                if (typeof global.aeZeroMs === 'undefined') global.aeZeroMs = 0;

                // 0 입력 구간 상시 감쇠 & 정지 시간(ms) 추적
                if (Math.abs(finalTX) < 0.0001 && Math.abs(finalTY) < 0.0001) {
                    global.aeZeroMs = Math.min(1000, global.aeZeroMs + dt);
                    global.aeSpeedRef *= Math.pow(0.88, dt);
                    if (global.aeSpeedRef < 0.001) global.aeSpeedRef = 0;
                } else {
                    global.aeZeroMs = 0;
                }

                if (stabPower <= 0.0) {
                    // 🟢 stabilizePower = 0 순수 패스트패스 (aeBypassed 유지 -> 파인튜닝·수전증 억제 정상 작동)
                    if (rawSpeedCountsPerMs > 0) {
                        const riseAlpha = 1.0 - Math.pow(0.80, dt);
                        global.aeSpeedRef = (rawSpeedCountsPerMs * riseAlpha) + (global.aeSpeedRef * (1.0 - riseAlpha));
                    }
                    cleanTX = isStickRateOutput ? finalTX : (finalTX + global.baseLpfX);
                    cleanTY = isStickRateOutput ? finalTY : (finalTY + global.baseLpfY);
                    global.baseLpfX = 0;
                    global.baseLpfY = 0;
                } else if (rawSpeedCountsPerMs > filterOff) {
                    // 🟢 바이패스 속도 초과: 필터·파인튜닝(감속)·수전증 억제 전면 무시
                    aeBypassed = true;
                    const capRef = Math.max(4.0, filterOff * 4.0);
                    global.aeSpeedRef = Math.min(rawSpeedCountsPerMs, capRef);

                    if (isStickRateOutput) {
                        global.baseLpfX = 0;
                        global.baseLpfY = 0;
                        cleanTX = finalTX;
                        cleanTY = finalTY;
                    } else {
                        cleanTX = finalTX + global.baseLpfX;
                        cleanTY = finalTY + global.baseLpfY;
                        global.baseLpfX = 0;
                        global.baseLpfY = 0;
                    }
                } else {
                    if (rawSpeedCountsPerMs > 0) {
                        const riseAlpha = 1.0 - Math.pow(0.80, dt);
                        global.aeSpeedRef = (rawSpeedCountsPerMs * riseAlpha) + (global.aeSpeedRef * (1.0 - riseAlpha));
                    }

                    const physicalSpeedCounts = global.aeSpeedRef;
                    let microWeight = minWeight;

                    if (physicalSpeedCounts <= filterFull) {
                        microWeight = 1.0; 
                    } else if (physicalSpeedCounts < filterOff) {
                        let dropRatio = (physicalSpeedCounts - filterFull) / (filterOff - filterFull);
                        dropRatio = dropRatio * dropRatio * (3.0 - 2.0 * dropRatio); 
                        microWeight = 1.0 - (dropRatio * (1.0 - minWeight));
                    }

                    const effStabPower = (stabPower > 0.0) ? Math.min(0.95, stabPower + jitterBoost + (rumbleBoost * microWeight)) : 0.0;
                    const safeGateValue = Math.min(0.99, effStabPower);
                    const engineSmoothing = safeGateValue * microWeight;

                    if (engineSmoothing > 0.0) {
                        const extractRatio = 1.0 - Math.pow(engineSmoothing, dt);

                        global.baseLpfX += finalTX;
                        global.baseLpfY += finalTY;

                        cleanTX = global.baseLpfX * extractRatio;
                        cleanTY = global.baseLpfY * extractRatio;

                        global.baseLpfX -= cleanTX;
                        global.baseLpfY -= cleanTY;

                        // 🟢 [8ms 지연 브레이크] 250Hz(4ms) 정상 패킷 간격 보존, 실제 정지 시 잔여 관성 급속 소각
                        if (global.aeZeroMs >= 8.0) {
                            const brake = Math.pow(0.5, dt);
                            global.baseLpfX *= brake;
                            global.baseLpfY *= brake;
                        }

                        if (Math.abs(global.baseLpfX) < 0.001) global.baseLpfX = 0;
                        if (Math.abs(global.baseLpfY) < 0.001) global.baseLpfY = 0;
                    } else {
                        cleanTX = isStickRateOutput ? finalTX : (finalTX + global.baseLpfX);
                        cleanTY = isStickRateOutput ? finalTY : (finalTY + global.baseLpfY);
                        global.baseLpfX = 0;
                        global.baseLpfY = 0;
                    }
                }
            } else {
                global.baseLpfX = 0;
                global.baseLpfY = 0;
            }

            // 🟢 1. 이지 튜닝 (1600 DPI 정규화 속도 기반: 고DPI에서도 동일한 손목 각속도 구간에서 작동)
            let speedCountsPerMs = Math.sqrt(cleanTX * cleanTX + cleanTY * cleanTY) / dt;
            const normFineSpd = (dpiScale > 0) ? (speedCountsPerMs / dpiScale) : speedCountsPerMs;

            if (!aeBypassed && M_FINE_LUT_SIZE > 0 && !isStickRateOutput) {
                if (normFineSpd > 0.0001) {
                    const M_SMOOTH_RANGE = CONFIG.M_SMOOTH_RANGE !== undefined ? parseFloat(CONFIG.M_SMOOTH_RANGE) : 10.0;
                    let curveMult = getUltraFineMultiplier(normFineSpd, M_SMOOTH_RANGE, gyroFineLut, M_FINE_LUT_SIZE);
                    cleanTX *= curveMult;
                    cleanTY *= curveMult;
                }
            }

            // 🟢 2. 2D 벡터 내적 기반 방향 반전 상쇄 필터 (등방성 유지 · 1600 DPI 정규화 속도 기준)
            if (typeof global.lastDirX === 'undefined') global.lastDirX = 0;
            if (typeof global.lastDirY === 'undefined') global.lastDirY = 0;
            if (typeof global.lastSpeed === 'undefined') global.lastSpeed = 0;

            const curMag = Math.sqrt(cleanTX * cleanTX + cleanTY * cleanTY);

            if (!aeBypassed) {
                const tremorSuppression = CONFIG.M_TREMOR_SUPPRESSION !== undefined ? parseFloat(CONFIG.M_TREMOR_SUPPRESSION) : 0.0;
                const finalSpeedCountsPerMs = curMag / dt;
                const normFinalSpd = (dpiScale > 0) ? (finalSpeedCountsPerMs / dpiScale) : finalSpeedCountsPerMs;

                if (tremorSuppression > 0.0 && curMag > 0.001 && normFinalSpd < 0.5 && global.lastSpeed < 0.5) {
                    const ux = cleanTX / curMag;
                    const uy = cleanTY / curMag;
                    // 직전 단위 방향 벡터와의 내적(cos θ): 양수=순방향 트래킹, 음수=90°~180° 반전 떨림
                    const cosTheta = (ux * global.lastDirX) + (uy * global.lastDirY);

                    if (cosTheta < 0.0) {
                        // 90°(0%) → 180°(100%) 연속 비례 감쇠 + X/Y 동일 배율(방사각 왜곡 0%)
                        const effTremor = Math.min(0.95, tremorSuppression + jitterBoost + rumbleBoost);
                        const tremorMultiplier = 1.0 - (effTremor * (-cosTheta));
                        cleanTX *= tremorMultiplier;
                        cleanTY *= tremorMultiplier;
                    }

                    global.lastDirX = ux;
                    global.lastDirY = uy;
                } else if (curMag > 0.001) {
                    global.lastDirX = cleanTX / curMag;
                    global.lastDirY = cleanTY / curMag;
                }
                global.lastSpeed = normFinalSpd;
            } else if (curMag > 0.001) {
                global.lastDirX = cleanTX / curMag;
                global.lastDirY = cleanTY / curMag;
            }

            // 최종 출력 데이터에 병합
            accX += cleanTX;
            accY += cleanTY;

            // 🟢 [완전 독립 마우스 스틱] 자이로 DPI·AE 필터·앵글 스내핑 무간섭 (1600 DPI 고정 기준)
            if (CONFIG.USE_STICK_MOUSE && !isStickRateOutput && !suppressRsAnalog) {
                if (rsPipeState.outX !== 0 || rsPipeState.outY !== 0) {
                    const STICK_BASE_SCALE = 0.73142857; // 1600 DPI 기준 (479.349 * 0.1 / 65.536)
                    accX += rsPipeState.outX * STICK_BASE_SCALE * (CONFIG.STICK_SENS || 25.0) * dt;
                    accY += rsPipeState.outY * STICK_BASE_SCALE * (CONFIG.STICK_SENS || 25.0) * dt;
                }
            }

            const BUFFER_LIMIT = 32000; 
            if (accX > BUFFER_LIMIT || accX < -BUFFER_LIMIT || accY > BUFFER_LIMIT || accY < -BUFFER_LIMIT) {
                console.log(`[경고] 자이로 버퍼 폭주 감지! (X: ${Math.round(accX)}, Y: ${Math.round(accY)}) -> 에임 강제 소각`);
                accX = 0;
                accY = 0;
                lastX = 0;
                lastY = 0;
                if (typeof global.fRemX !== 'undefined') global.fRemX = 0;
                if (typeof global.fRemY !== 'undefined') global.fRemY = 0;
            }

            if (finalTX !== 0 || finalTY !== 0) {
                const gyroUiInt = getUiIpcInterval();
                if (gyroUiInt !== Infinity && tickNow - lastIpcSendTime > gyroUiInt) {
                    const rawSpd = Math.sqrt(finalTX * finalTX + finalTY * finalTY) / dt;
                    const aeSpd = (dpiScale > 0) ? (rawSpd / dpiScale) : rawSpd;
                    const padSpd = normFineSpd * 20.0;
                    const accelSpd = (CALIBRATION.gyroAccelEnable && typeof global.smoothAccelRef === 'number')
                        ? ((dpiScale > 0) ? (global.smoothAccelRef / dpiScale) : global.smoothAccelRef)
                        : aeSpd;
                    mainWindow.webContents.send('gyro-move', {
                        x: finalTX,
                        y: finalTY,
                        aeSpd: aeSpd,
                        fineSpd: normFineSpd,
                        padSpd: padSpd,
                        accelSpd: accelSpd,
                        aeBypass: aeBypassed
                    });
                    lastIpcSendTime = tickNow;
                }
            }
        }

        // 💥 [핵심 픽스 1] 'PAD' 뿐만 아니라 'VIRTUAL' 모드에서도 엔진 연산을 완벽히 통과시킵니다!
        // 이 부분이 누락되어 재시작 시 버튼과 자이로가 가상 패드로 넘어가지 않고 증발했던 것입니다.
        if (currentAppMode === 'PAD' || currentAppMode === 'VIRTUAL' || currentAppMode === 'ARCADE') { 
            if (!isEEPROMSaving) {
                const now = Date.now();
                if (typeof global.lastWriteTime === 'undefined') global.lastWriteTime = 0;

                // ========================================================
                // 🟢 [대통합 모션싱크 라우터] 어디로 배달할까?
                // ========================================================
                let packetList = [];

                // 🎮 2. 가상 패드 출력 모드 (DSE_VIRTUAL / X360_VIRTUAL)
                if (isVirtualPad) {
                    const lsAntiPct = Number(CONFIG.LS_ANTI_DEADZONE) || 0.0;
                    const rsAntiPct = Number(CONFIG.RS_ANTI_DEADZONE) || 0.0;

                    // 🟢 좌측 스틱: ARCADE 모드 8방향 풀틸트 또는 일반 파이프라인
                    if (isArcadeMode) {
                        const arcOut = CONFIG.ARCADE_STICK_OUT || 'DPAD';
                        if (arcOut === 'ANALOG' || arcOut === 'BOTH') {
                            const isDiag = (arcadeStickState.dirX !== 0 && arcadeStickState.dirY !== 0);
                            const scale = isDiag ? 0.70710678 : 1.0;
                            cleanLBuf.x = arcadeStickState.dirX * scale;
                            cleanLBuf.y = arcadeStickState.dirY * scale;
                        } else {
                            cleanLBuf.x = 0; cleanLBuf.y = 0;
                        }
                    } else if (suppressLsAnalog) {
                        cleanLBuf.x = 0; cleanLBuf.y = 0;
                    } else {
                        applyAntiDeadzoneVec(lsPipeState.outX, lsPipeState.outY, lsAntiPct, cleanLBuf);
                    }
                    let physLx = clamp8Bit(128.0 + cleanLBuf.x * 127.0);
                    let physLy = clamp8Bit(128.0 + cleanLBuf.y * 127.0);
                    
                    let physL2 = Math.round((l2Axis / 32767.0) * 255);
                    let physR2 = Math.round((r2Axis / 32767.0) * 255);

                    let finalRx = 128; let finalRy = 128;
                    const stickScale = CONFIG.DS4_SENSITIVITY !== undefined ? CONFIG.DS4_SENSITIVITY : 20.0;
                    let gyroRx = 0; let gyroRy = 0;
                    let send_gX = 0, send_gY = 0, send_gZ = 0;
                    let send_aX = 0, send_aY = 8192, send_aZ = 0;

                    // 🟢 [네이티브 직공 / DSE+Mouse 혼합 / 우스틱 에뮬레이션 분기]
                    const isNativeActive = isNativeGyroDirect;

                    if (isNativeActive) {
                        send_gX = natSendGx; send_gY = natSendGy; send_gZ = natSendGz;
                        send_aX = natSendAx; send_aY = natSendAy; send_aZ = natSendAz;
                    } else if (isDseMouseHybrid) {

                        // 🖱️ [DSE + Mouse 혼합 모드] 자이로 이동량은 마우스로 출력하고 가상 DSE 우스틱/자이로는 순수 패스스루
                        gyroRx = 0;
                        gyroRy = 0;
                        send_gX = 0;
                        send_gY = 0;
                        send_gZ = 0;
                    } else {
                            // 🎮 [우스틱 에뮬레이션 모드 연산]
                            
                            // 💥 [V8 엔진 렉 원천 차단] 1000Hz 루프 안에서 문자열을 변환하는 무거운 parseFloat 연산을 캐싱 방식으로 완전히 대체!
                            const getNum = (v, d) => { let n = Number(v); return isNaN(n) ? d : n; };
                            const safeStickScale = getNum(stickScale, 20.0);
                            // 🟢 스틱 자이로 1600 DPI 고정 정규화 (유저 KBM DPI 설정과 완전 독립)
                            const stickDpiNorm = Math.max(0.01, (Number(CONFIG.DPI) || GYRO_BASE_DPI) / GYRO_BASE_DPI);
                            const resolutionMultiplier = 0.84 * (safeStickScale / 20.0);

                            // 🟢 [DSE/X360 통합] cleanTX/TY(거리)를 dt 및 1600 DPI 기준으로 정규화해 순수 각속도 스틱 기울기 산출
                            let rRx = ((cleanTX / dt) / stickDpiNorm) * safeStickScale; 
                            let rRy = ((cleanTY / dt) / stickDpiNorm) * safeStickScale;
                            let inputMagSq = rRx * rRx + rRy * rRy;
                            let inputMag = (inputMagSq > 0) ? Math.sqrt(inputMagSq) : 0;

                            let scaledRx = rRx; let scaledRy = rRy;

                            {
                                if (typeof global.gyroOverflowX === 'undefined') global.gyroOverflowX = 0;
                                if (typeof global.gyroOverflowY === 'undefined') global.gyroOverflowY = 0;
                                
                                const MAX_TILT     = getNum(CONFIG.DS4_MAX_TILT, 127.0);
                                const DAMPING      = getNum(CONFIG.DS4_DAMPING, 0.2);
                                const MAX_BUFFER   = getNum(CONFIG.DS4_MAX_BUFFER, 50.0);
                                const SMOOTH_RANGE = getNum(CONFIG.DS4_SMOOTH_RANGE, 64.0);
                                
                                const effectiveSmoothRange = SMOOTH_RANGE * resolutionMultiplier;
                                let speedForLUT = inputMag; // 이미 / dt로 정규화된 순수 속도

                                // 🟢 바이패스 속도 초과 시 가상패드 파인튜닝 감속도 함께 무시 (MAX_TILT 안전 클램프는 유지)
                                if (!aeBypassed && speedForLUT > 0.001) {
                                    let curveMult = getUltraFineMultiplier(speedForLUT, effectiveSmoothRange, ds4FineLut, DS4_FINE_LUT_SIZE);
                                    scaledRx = rRx * curveMult; 
                                    scaledRy = rRy * curveMult;
                                }

                                let targetRx = scaledRx + global.gyroOverflowX;
                                let targetRy = scaledRy + global.gyroOverflowY;
                                const targetMag = Math.sqrt(targetRx * targetRx + targetRy * targetRy);

                                // 🟢 2D 원형 벡터 오버플로우 (대각선 플릭 각도·거리 왜곡 0%)
                                if (targetMag > MAX_TILT && MAX_TILT > 0) {
                                    const clampScale = MAX_TILT / targetMag;
                                    gyroRx = targetRx * clampScale;
                                    gyroRy = targetRy * clampScale;
                                    global.gyroOverflowX = targetRx - gyroRx;
                                    global.gyroOverflowY = targetRy - gyroRy;
                                } else {
                                    gyroRx = targetRx;
                                    gyroRy = targetRy;
                                    global.gyroOverflowX = 0;
                                    global.gyroOverflowY = 0;
                                }

                                const dampDecay = Math.pow(Math.max(0.01, 1.0 - DAMPING), dt);
                                if (Math.abs(scaledRx) < 1.0) { global.gyroOverflowX *= dampDecay; if (Math.abs(global.gyroOverflowX) < 1.0) global.gyroOverflowX = 0; }
                                if (Math.abs(scaledRy) < 1.0) { global.gyroOverflowY *= dampDecay; if (Math.abs(global.gyroOverflowY) < 1.0) global.gyroOverflowY = 0; }

                                const ovMag = Math.sqrt(global.gyroOverflowX * global.gyroOverflowX + global.gyroOverflowY * global.gyroOverflowY);
                                if (ovMag > MAX_BUFFER && ovMag > 0.001) {
                                    const ovScale = MAX_BUFFER / ovMag;
                                    global.gyroOverflowX *= ovScale;
                                    global.gyroOverflowY *= ovScale;
                                }
                            }

                            // 🟢 자이로 미세 컷 + 인게임 지수 곡선 역보정 (Response Linearization: r^(1/γ))
                            const gMagSq = gyroRx * gyroRx + gyroRy * gyroRy;
                            if (gMagSq <= 0.0025) {
                                gyroRx = 0;
                                gyroRy = 0;
                            } else {
                                const respGamma = Math.max(1.0, Math.min(3.0, getNum(CONFIG.DS4_RESPONSE_GAMMA, 1.0)));
                                if (respGamma > 1.001) {
                                    const maxTiltRef = Math.max(1.0, getNum(CONFIG.DS4_MAX_TILT, 127.0));
                                    const gMag = Math.sqrt(gMagSq);
                                    const normMag = Math.min(1.0, gMag / maxTiltRef);
                                    const linMag = Math.pow(normMag, 1.0 / respGamma) * maxTiltRef;
                                    const scale = linMag / gMag;
                                    gyroRx *= scale;
                                    gyroRy *= scale;
                                }
                            }

                            // 🟢 스틱 자이로 네거티브 RC (오버플로우 후단 배치, 정지 시 역튐 차단)
                            const ds4RcStr = Math.max(0.0, Math.min(1.5, getNum(CONFIG.DS4_NEG_RC, 0.0)));
                            if (ds4RcStr > 0.001) {
                                const ds4RcTau = Math.max(5.0, Math.min(100.0, getNum(CONFIG.DS4_NEG_RC_MS, 25.0)));
                                const ds4RcAlpha = 1.0 - Math.exp(-dt / ds4RcTau);
                                ds4RcLpfX += ds4RcAlpha * (gyroRx - ds4RcLpfX);
                                ds4RcLpfY += ds4RcAlpha * (gyroRy - ds4RcLpfY);

                                if (gyroRx === 0 && gyroRy === 0) {
                                    if (Math.abs(ds4RcLpfX) < 0.05) ds4RcLpfX = 0.0;
                                    if (Math.abs(ds4RcLpfY) < 0.05) ds4RcLpfY = 0.0;
                                } else {
                                    let bx = gyroRx + ds4RcStr * (gyroRx - ds4RcLpfX);
                                    let by = gyroRy + ds4RcStr * (gyroRy - ds4RcLpfY);
                                    if (gyroRx * bx < 0) bx = 0.0;
                                    if (gyroRy * by < 0) by = 0.0;

                                    const maxTiltRc = Math.max(1.0, getNum(CONFIG.DS4_MAX_TILT, 127.0));
                                    const bMag = Math.sqrt(bx * bx + by * by);
                                    if (bMag > maxTiltRc) {
                                        const sc = maxTiltRc / bMag;
                                        bx *= sc;
                                        by *= sc;
                                    }
                                    gyroRx = bx;
                                    gyroRy = by;
                                }
                            } else if (ds4RcLpfX !== 0 || ds4RcLpfY !== 0) {
                                ds4RcLpfX = 0.0;
                                ds4RcLpfY = 0.0;
                            }
                        } // <-- 우스틱 에뮬레이션 블록 끝

                        // 🟢 [통합 우스틱 합산 + 단일 안티-데드존 1회 적용]
                        const physRxNorm = suppressRsAnalog ? 0.0 : rsPipeState.outX;
                        const physRyNorm = suppressRsAnalog ? 0.0 : rsPipeState.outY;
                        let combRx = 0.0, combRy = 0.0;

                        if (isNativeActive) {
                            combRx = physRxNorm;
                            combRy = physRyNorm;
                        } else if (isDseMouseHybrid && CONFIG.USE_STICK_MOUSE) {
                            // 🖱️ 마우스 스틱 활성 시 가상 DSE 우스틱 중앙 고정 (이중 회전 방지)
                            combRx = 0.0;
                            combRy = 0.0;
                            send_gX = 0; send_gY = 0; send_gZ = 0;
                        } else {
                            if (blockedStickGyroGame) {
                                gyroRx = 0;
                                gyroRy = 0;
                                global.gyroOverflowX = 0;
                                global.gyroOverflowY = 0;
                            }
                            combRx = physRxNorm + (gyroRx / 127.0);
                            combRy = physRyNorm + (gyroRy / 127.0);
                            send_gX = 0; send_gY = 0; send_gZ = 0;
                        }

                        applyAntiDeadzoneVec(combRx, combRy, rsAntiPct, cleanRBuf);

                        if (outMode === "DSE_VIRTUAL") {
                            if (isNativeActive || (isDseMouseHybrid && CONFIG.USE_STICK_MOUSE)) {
                                finalRx = clamp8Bit(128.0 + cleanRBuf.x * 127.0);
                                finalRy = clamp8Bit(128.0 + cleanRBuf.y * 127.0);
                                global.fRemX = 0;
                                global.fRemY = 0;
                                dsePrevSignX = 0;
                                dsePrevSignY = 0;
                            } else {
                                if (typeof global.fRemX === 'undefined') global.fRemX = 0;
                                if (typeof global.fRemY === 'undefined') global.fRemY = 0;

                                const scaledX = cleanRBuf.x * 127.0;
                                const scaledY = cleanRBuf.y * 127.0;

                                // 🟢 정지 또는 방향 반전 시 잔여 소수점 오차 초기화
                                const sx = scaledX > 0 ? 1 : (scaledX < 0 ? -1 : 0);
                                const sy = scaledY > 0 ? 1 : (scaledY < 0 ? -1 : 0);
                                if (sx === 0 || (dsePrevSignX !== 0 && sx !== dsePrevSignX)) global.fRemX = 0;
                                if (sy === 0 || (dsePrevSignY !== 0 && sy !== dsePrevSignY)) global.fRemY = 0;
                                dsePrevSignX = sx;
                                dsePrevSignY = sy;

                                let floatX = 128.0 + scaledX + global.fRemX;
                                let floatY = 128.0 + scaledY + global.fRemY;
                                let intX = Math.round(floatX);
                                let intY = Math.round(floatY);
                                global.fRemX = floatX - intX;
                                global.fRemY = floatY - intY;

                                finalRx = clamp8Bit(intX);
                                finalRy = clamp8Bit(intY);
                            }
                        } else {
                            finalRx = clamp8Bit(128.0 + cleanRBuf.x * 127.0);
                            finalRy = clamp8Bit(128.0 + cleanRBuf.y * 127.0);
                        }

                        const getPhysBtn = (idx) => {
                            if (suppressedPhysBtnSet.has(idx)) return 0;
                            const raw = getPadButton(idx);
                            return isArcadeMode ? evalArcadeButton(idx, raw === 1, tickNow) : raw;
                        };
                        const getRawBtn = (idx) => {
                            if (suppressedPhysBtnSet.has(idx)) return 0;
                            const raw = SDL_GameControllerGetButton(controller, idx);
                            return isArcadeMode ? evalArcadeButton(idx, raw === 1, tickNow) : raw;
                        };

                        let outL2 = suppressedPhysBtnSet.has(-4) ? 0 : physL2;
                        let outR2 = suppressedPhysBtnSet.has(-5) ? 0 : physR2;
                        if (isArcadeMode) {
                            const hairPct = Math.max(0, Math.min(90, Number(CONFIG.ARCADE_HAIR_TRIGGER_PCT) || 0));
                            if (hairPct > 0) {
                                const hairRaw = (hairPct / 100.0) * 255.0;
                                outL2 = evalArcadeButton(21, outL2 >= hairRaw, tickNow) ? 255 : 0;
                                outR2 = evalArcadeButton(22, outR2 >= hairRaw, tickNow) ? 255 : 0;
                            }
                        }
                        if (virtualPadOutSet.has('Pad:L2') || virtualPadOutSet.has('Pad:LT')) outL2 = 255;
                        if (virtualPadOutSet.has('Pad:R2') || virtualPadOutSet.has('Pad:RT')) outR2 = 255;

                        const arcDpadOn = isArcadeMode && ((CONFIG.ARCADE_STICK_OUT || 'DPAD') !== 'ANALOG');
                        let up    = (getRawBtn(11) === 1) || virtualPadOutSet.has('Pad:D-Up')    || (arcDpadOn && arcadeStickState.dirY === -1);
                        let down  = (getRawBtn(12) === 1) || virtualPadOutSet.has('Pad:D-Down')  || (arcDpadOn && arcadeStickState.dirY === 1);
                        let left  = (getRawBtn(13) === 1) || virtualPadOutSet.has('Pad:D-Left')  || (arcDpadOn && arcadeStickState.dirX === -1);
                        let right = (getRawBtn(14) === 1) || virtualPadOutSet.has('Pad:D-Right') || (arcDpadOn && arcadeStickState.dirX === 1);

                        // 🟢 [Phase 3] SOCD 클리너 (대회 표준 중립 / 상단 우선)
                        if (isArcadeMode) {
                            const socd = CONFIG.ARCADE_SOCD_MODE || 'NEUTRAL';
                            if (socd !== 'OFF') {
                                if (left && right) { left = false; right = false; }
                                if (up && down) {
                                    if (socd === 'UP_PRIORITY') { down = false; }
                                    else { up = false; down = false; }
                                }
                            }
                        }

                        let dpad = 8;
                        if (up && right) dpad = 1; else if (down && right) dpad = 3; else if (down && left) dpad = 5; else if (up && left) dpad = 7;
                        else if (up) dpad = 0; else if (right) dpad = 2; else if (down) dpad = 4; else if (left) dpad = 6;

                        let b1 = dpad;
                        if (getPhysBtn(2) === 1 || virtualPadOutSet.has('Pad:Square'))   b1 |= (1 << 4); 
                        if (getPhysBtn(0) === 1 || virtualPadOutSet.has('Pad:Cross'))    b1 |= (1 << 5); 
                        if (getPhysBtn(1) === 1 || virtualPadOutSet.has('Pad:Circle'))   b1 |= (1 << 6); 
                        if (getPhysBtn(3) === 1 || virtualPadOutSet.has('Pad:Triangle')) b1 |= (1 << 7);

                        let b2 = 0;
                        if (getRawBtn(9) === 1  || virtualPadOutSet.has('Pad:L1'))      b2 |= (1 << 0); 
                        if (getRawBtn(10) === 1 || virtualPadOutSet.has('Pad:R1'))      b2 |= (1 << 1); 
                        if (outL2 > 10) b2 |= (1 << 2); if (outR2 > 10) b2 |= (1 << 3); 
                        if (getRawBtn(4) === 1  || virtualPadOutSet.has('Pad:Share'))   b2 |= (1 << 4); 
                        if (getRawBtn(6) === 1  || virtualPadOutSet.has('Pad:Options')) b2 |= (1 << 5); 
                        if (getRawBtn(7) === 1  || virtualPadOutSet.has('Pad:L3'))      b2 |= (1 << 6); 
                        if (getRawBtn(8) === 1  || virtualPadOutSet.has('Pad:R3'))      b2 |= (1 << 7); 

                        let b3 = 0;
                        if (getRawBtn(5) === 1  || virtualPadOutSet.has('Pad:PS'))         b3 |= (1 << 0); 
                        if (getRawBtn(20) === 1 || virtualPadOutSet.has('Pad:TouchClick')) b3 |= (1 << 1); 
                        if (getRawBtn(15) === 1) b3 |= (1 << 2); 
                        if (getPhysBtn(16) === 1) b3 |= (1 << 7); 
                        if (getPhysBtn(17) === 1) b3 |= (1 << 6); 
                        if (getPhysBtn(18) === 1) b3 |= (1 << 5); 
                        if (getPhysBtn(19) === 1) b3 |= (1 << 4); 

                        let touchActive = 0;
                        if (typeof global.last_tB1 === 'undefined') {
                            global.last_tB1 = 0; global.last_tB2 = 0; global.last_tB3 = 0;
                            global.last_TouchX = 0; global.last_TouchY = 0; global.touchFails = 0; 
                        }
                        if (!CONFIG.TP_SWIPE_PADDLE && tState && tState.length > 0 && tState.readUInt8(0) === 1 && tX && tY) {
                            global.touchFails = 0; touchActive = 1;
                            let rawX = tX.readFloatLE(0); let rawY = tY.readFloatLE(0);
                            global.last_TouchX = Math.round(rawX * 1919); global.last_TouchY = Math.round(rawY * 1079); 
                        } else {
                            global.touchFails++; if (global.touchFails > 3 || CONFIG.TP_SWIPE_PADDLE) touchActive = 0; else touchActive = 1; 
                        }

                        if (outMode === "DSE_VIRTUAL") {
                            sendToViiper(physLx, physLy, finalRx, finalRy, outL2, outR2, b1, b2, b3, 0, touchActive, send_gX, send_gY, send_gZ, send_aX, send_aY, send_aZ);
                        }
                        else if (outMode === "X360_VIRTUAL") {
                            let xButtons = 0;
                            if (up) xButtons |= 0x0001; if (down) xButtons |= 0x0002;
                            if (left) xButtons |= 0x0004; if (right) xButtons |= 0x0008;
                            if (getRawBtn(6) === 1  || virtualPadOutSet.has('Pad:Menu')) xButtons |= 0x0010; 
                            if (getRawBtn(4) === 1  || virtualPadOutSet.has('Pad:View')) xButtons |= 0x0020; 
                            if (getRawBtn(7) === 1  || virtualPadOutSet.has('Pad:LS'))   xButtons |= 0x0040; 
                            if (getRawBtn(8) === 1  || virtualPadOutSet.has('Pad:RS'))   xButtons |= 0x0080; 
                            if (getRawBtn(9) === 1  || virtualPadOutSet.has('Pad:LB'))   xButtons |= 0x0100; 
                            if (getRawBtn(10) === 1 || virtualPadOutSet.has('Pad:RB'))   xButtons |= 0x0200; 
                            if (getRawBtn(5) === 1  || virtualPadOutSet.has('Pad:Xbox')) xButtons |= 0x0400; 
                            if (getPhysBtn(0) === 1 || virtualPadOutSet.has('Pad:A'))    xButtons |= 0x1000; 
                            if (getPhysBtn(1) === 1 || virtualPadOutSet.has('Pad:B'))    xButtons |= 0x2000; 
                            if (getPhysBtn(2) === 1 || virtualPadOutSet.has('Pad:X'))    xButtons |= 0x4000; 
                            if (getPhysBtn(3) === 1 || virtualPadOutSet.has('Pad:Y'))    xButtons |= 0x8000;

                            let x360Lx = clamp16Bit(cleanLBuf.x * 32767.0); 
                            let x360Ly = clamp16Bit(-cleanLBuf.y * 32767.0); 
                            let x360Rx = clamp16Bit(cleanRBuf.x * 32767.0); 
                            let x360Ry = clamp16Bit(-cleanRBuf.y * 32767.0); 

                            if (viiX360Handle) {
                                viiX360State.Buttons = xButtons;
                                viiX360State.LT = outL2;
                                viiX360State.RT = outR2;
                                viiX360State.LX = x360Lx;
                                viiX360State.LY = x360Ly;
                                viiX360State.RX = x360Rx;
                                viiX360State.RY = x360Ry;
                                SetXbox360DeviceState(viiX360Handle, viiX360State);
                            }
                        }
                        if (isDseMouseHybrid) {
                            const kbmPort = isDseAeMouseHybrid ? getActiveKbmDonglePort() : null;
                            const isPhysMousePaused = !!kbmPort && (kbmPort === mousePort) && (now < physMousePauseUntil);
                            const portBusy = kbmPort && (isWriting || isPhysMousePaused || (kbmPort === mousePort && isMouseWriting));
                            if (isPhysMousePaused) { accX = 0; accY = 0; }

                            if (!portBusy) {
                                if (kbmPort) {
                                    while (global.kbQueue && global.kbQueue.length > 0) {
                                        packetList.push(global.kbQueue.shift());
                                    }
                                }
                                let sendX = Math.trunc(accX);
                                let sendY = Math.trunc(accY);
                                let sendW = currentMouseWheel;

                                if (sendX !== 0 || sendY !== 0 || sendW !== 0 || (kbmPort && currentMouseButtons !== lastSentMouseButtons)) {
                                    const finalSendX = Math.max(-32767, Math.min(32767, sendX));
                                    const finalSendY = Math.max(-32767, Math.min(32767, sendY));
                                    const finalSendW = Math.max(-127, Math.min(127, sendW));

                                    if (kbmPort) {
                                        const mousePacket = mousePktRing[mousePktRingIdx++ & 7];
                                        mousePacket.writeUInt8(currentMouseButtons, 3);
                                        mousePacket.writeInt16LE(finalSendX, 4);
                                        mousePacket.writeInt16LE(finalSendY, 6);
                                        mousePacket.writeInt8(finalSendW, 8);
                                        packetList.push(mousePacket);
                                        lastSentMouseButtons = currentMouseButtons;
                                        currentMouseWheel -= finalSendW;
                                    } else {
                                        if (sendX !== 0 || sendY !== 0) mouse_event(0x0001, finalSendX, finalSendY, 0, 0);
                                    }
                                    accX -= finalSendX;
                                    accY -= finalSendY;
                                }

                                if (kbmPort) {
                                    let outBuf = null;
                                    if (packetList.length === 1) {
                                        outBuf = packetList[0];
                                    } else if (packetList.length > 1) {
                                        outBuf = Buffer.concat(packetList);
                                    } else if (now - (global.lastWriteTime || 0) > 50) {
                                        const keepAlive = mousePktRing[mousePktRingIdx++ & 7];
                                        keepAlive.writeUInt8(currentMouseButtons, 3);
                                        keepAlive.writeInt16LE(0, 4);
                                        keepAlive.writeInt16LE(0, 6);
                                        keepAlive.writeInt8(0, 8);
                                        outBuf = keepAlive;
                                    }
                                    if (outBuf) {
                                        isWriting = true;
                                        global.lastWriteTime = now;
                                        lastDongleGyroSend = tickNow;
                                        kbmPort.write(outBuf, (err) => {
                                            isWriting = false;
                                            if (err) console.warn("⚠️ [DSE-AE] write err:", err.message);
                                            else if (kbmPort === mousePort && pendingMouseConfig) sendMousePacketToDongle();
                                            else if (kbmPort === mousePort && pendingMouseKeymap) sendMouseKeymapToDongle();
                                        });
                                    }
                                }
                            }
                        }
                        else {
                            accX = 0;
                            accY = 0;
                            global.kbQueue = [];
                        }
                        packetList = [];
                    }

                // 🖱️ 3. 키마 출력 모드 (KEYMOUSE / AE_DONGLE)
                if (outMode === "KEYMOUSE" || outMode === "AE_DONGLE") {
                    const kbmPort = (outMode === "AE_DONGLE") ? getActiveKbmDonglePort() : null;
                    const isPhysMousePaused = !!kbmPort && (kbmPort === mousePort) && (now < physMousePauseUntil);
                    const portBusy = kbmPort && (isWriting || isPhysMousePaused || (kbmPort === mousePort && isMouseWriting));
                    if (isPhysMousePaused) { accX = 0; accY = 0; }

                    if (!portBusy) {
                        if (kbmPort) {
                            while (global.kbQueue && global.kbQueue.length > 0) {
                                packetList.push(global.kbQueue.shift());
                            }
                        } else {
                            global.kbQueue = [];
                        }

                        let sendX = Math.trunc(accX);
                        let sendY = Math.trunc(accY);
                        let sendW = currentMouseWheel;

                        if (sendX !== 0 || sendY !== 0 || sendW !== 0 || currentMouseButtons !== lastSentMouseButtons) {
                            const finalSendX = Math.max(-32767, Math.min(32767, sendX));
                            const finalSendY = Math.max(-32767, Math.min(32767, sendY));
                            const finalSendW = Math.max(-127, Math.min(127, sendW));

                            if (kbmPort) {
                                const mousePacket = mousePktRing[mousePktRingIdx++ & 7];
                                mousePacket.writeUInt8(currentMouseButtons, 3);
                                mousePacket.writeInt16LE(finalSendX, 4);
                                mousePacket.writeInt16LE(finalSendY, 6);
                                mousePacket.writeInt8(finalSendW, 8);
                                packetList.push(mousePacket);
                            } else {
                                if (sendX !== 0 || sendY !== 0) mouse_event(0x0001, finalSendX, finalSendY, 0, 0);
                            }
                            lastSentMouseButtons = currentMouseButtons; 
                            accX -= finalSendX; accY -= finalSendY;
                            currentMouseWheel -= finalSendW;
                        }

                        // 🟢 단일 패킷은 Buffer.concat 없이 링버퍼 직송 (Zero-GC)
                        if (kbmPort) {
                            let outBuf = null;
                            if (packetList.length === 1) {
                                outBuf = packetList[0];
                            } else if (packetList.length > 1) {
                                outBuf = Buffer.concat(packetList);
                            } else if (now - (global.lastWriteTime || 0) > 50) {
                                const keepAlive = mousePktRing[mousePktRingIdx++ & 7];
                                keepAlive.writeUInt8(currentMouseButtons, 3);
                                keepAlive.writeInt16LE(0, 4);
                                keepAlive.writeInt16LE(0, 6);
                                keepAlive.writeInt8(0, 8);
                                outBuf = keepAlive;
                            }

                            if (outBuf) {
                                isWriting = true;
                                global.lastWriteTime = now;
                                lastDongleGyroSend = tickNow;
                                kbmPort.write(outBuf, (err) => {
                                    isWriting = false;
                                    if (err) console.warn("⚠️ [AE-KBM] write err:", err.message);
                                    else if (kbmPort === mousePort && pendingMouseConfig) sendMousePacketToDongle();
                                    else if (kbmPort === mousePort && pendingMouseKeymap) sendMouseKeymapToDongle();
                                });
                            }
                        }
                    }
                }
            } // End if(!isEEPROMSaving)
        } else {
            if (currentAppMode === 'MOUSE' && (accX !== 0 || accY !== 0)) {
                let sendX = Math.trunc(accX); let sendY = Math.trunc(accY);
                mouse_event(0x0001, sendX, sendY, 0, 0);
                accX -= sendX; accY -= sendY;
            }
        }
    }, intervalTime); // 엔진 루프 끝
}
// [최종 안정화] 안전한 엔진 정지 및 리소스 해제 함수
function cleanup(forceUnhide = false) {
    if (stickGuardTimer) { clearInterval(stickGuardTimer); stickGuardTimer = null; }
    blockedStickGyroGame = null;
    clearM360Hotkey(true);
    stopDsuServer();
    clearCalibrationTimers();
    if (anatTimer1) { clearTimeout(anatTimer1); anatTimer1 = null; }
    if (anatTimer2) { clearTimeout(anatTimer2); anatTimer2 = null; }
    anatCalibPhase = 'IDLE';
    isCaling = false;
    isGyroMicroCalib = false;
    releaseAllMappedKeys();
    resetAdaptiveTriggers();
    hidHideReleaseAll(true, forceUnhide); // 🟢 Instant는 즉시 해제, Persistent는 유지 (공장 초기화 시 강제 해제)

    if (engineInterval) {
        clearInterval(engineInterval);
        engineInterval = null;
    }
    
    // 💥 [튕김 원인 제거] 동기식으로 즉시 usbip.exe를 종료하여 좀비 가상패드 잔류 완벽 차단!
    try { execSync('taskkill /F /IM usbip.exe'); } catch (e) {}

    // 🟢 앱 종료 시 DLL 서버만 안전하게 닫기 (오류 무시 방어막 적용)
    try { 
        if (viiServerHandle) { 
            CloseUSBServer(viiServerHandle); 
            viiServerHandle = null; 
        } 
    } catch(e){}
    
    viiDsHandle = null; 
    viiX360Handle = null;

    // 🟢 [Pro 수술] 소각장 함수를 호출하여 포트를 완벽하게 파괴
    safelyDestroyPort(gyroPort);
    gyroPort = null;
    
    safelyDestroyPort(mousePort);
    mousePort = null;

    isWriting = false;
    isMouseWriting = false;
    pendingMouseConfig = false;
    pendingMouseKeymap = false;

    if (DSHaptic_Stop) {
        try { DSHaptic_Stop(); } catch (e) {}
    }

    // 🟢 WASAPI 캡처 스레드 및 COM 리소스 해제
    if (isWasapiRunning && Loopback_Stop) {
        try {
            Loopback_Stop();
            isWasapiRunning = false;
            console.log("🔊 [WASAPI] 루프백 정지 완료");
        } catch(e) {}
    }

    if (audioDevice > 0) {
        try {
            SDL_CloseAudioDevice(audioDevice);
            audioDevice = 0;
        } catch (e) {
            console.error("Audio Close Error:", e);
        }
    }
    
    if (controller) {
        try {
            SDL_GameControllerClose(controller);
            controller = null;
        } catch (e) {
            console.error("SDL Close Error:", e);
        }
    }
}


async function initHardwareMouse() {
    try {
        safelyDestroyPort(gyroPort); gyroPort = null;
        safelyDestroyPort(mousePort); mousePort = null;
        isWriting = false;
        isMouseWriting = false;
        pendingMouseConfig = false;
        pendingMouseKeymap = false;
        const ports = await SerialPort.list();
        
        console.log("[엔진] 현재 PC에 연결된 포트 목록:", ports.map(p => `${p.path} (이름: ${p.product || '없음'}, PID: ${p.productId || '없음'})`));

        // 🟢 0DF2 완벽 추가
        const myDongles = ports.filter(p => {
            const prodName = p.product ? p.product.toUpperCase() : '';
            const pid = p.productId ? p.productId.toUpperCase() : '';
            return prodName.includes('ANTARCTICA') || pid === 'ABCD' || pid === 'ABCF' || pid === '09CC' || pid === '0DF2'; 
        });

        if (myDongles.length > 0) {
            isAntarcticaDongleActive = true;

            myDongles.forEach(portInfo => {
                const prodName = portInfo.product ? portInfo.product.toUpperCase() : '';
                const pid = portInfo.productId ? portInfo.productId.toUpperCase() : '';

                const tempPort = new SerialPort({
                    path: portInfo.path,
                    baudRate: 2000000, 
                    autoOpen: false,
                    hupcl: false,
                    lock: false
                });

                tempPort.open((err) => {
                    if (err) {
                        // 💥 [무한 서칭 버그 픽스] 포트 열기에 실패하더라도 UI가 멈추지 않게 상태를 전송합니다!
                        if (mainWindow && !mainWindow.isDestroyed()) broadcastDongleStatus();
                        return;
                    }

                    if (prodName.includes('ENGINE') || pid === 'ABCD' || pid === '09CC' || pid === '0DF2') {
                        gyroPort = tempPort;
                        
                        let dongleRxBuf = Buffer.alloc(0);
                        gyroPort.on('data', (chunk) => {
                            dongleRxBuf = Buffer.concat([dongleRxBuf, chunk]);
                            if (dongleRxBuf.length > 256) dongleRxBuf = Buffer.alloc(0);
                            while (dongleRxBuf.length >= 5) {
                                if (dongleRxBuf[0] === 0xFE && dongleRxBuf[1] === 0xEF) {
                                    if (dongleRxBuf[2] === 0x56) { 
    const weakMotor = dongleRxBuf[3];
    const strongMotor = dongleRxBuf[4];
    const low = strongMotor * 257;
    const high = weakMotor * 257;

    // 🟢 updateHaptic()이 햅틱 ON(Blend/Only) 및 OFF(순수 게임진동 바이패스)를 일괄 제어하도록 캐시 갱신
    nativeRumbleLow = low;
    nativeRumbleHigh = high;
    nativeRumbleUntil = (low > 0 || high > 0) ? (Date.now() + 250) : 0;
    dongleRxBuf = dongleRxBuf.slice(5);
} else dongleRxBuf = dongleRxBuf.slice(1);
                                } else dongleRxBuf = dongleRxBuf.slice(1);
                            }
                        });
                        setTimeout(() => { if (gyroPort && gyroPort.isOpen) sendW1000PacketToDongle(); }, 500);
                    } 
                    else if (prodName.includes('MOUSE') || pid === 'ABCF') {
                        const myGen = ++mouseConnGen;
                        mousePort = tempPort;
                        mouseFwInfo = { verified: false, legacy: false, major: 0, minor: 0, versionStr: null };
                        mouseAuthChallenge = Math.floor(Math.random() * 253) + 1;

                        const sendAuthChallenge = () => {
                            if (myGen !== mouseConnGen || !mousePort || !mousePort.isOpen || mouseFwInfo.verified) return;
                            if (isMouseWriting || isWriting) return;
                            isMouseWriting = true;
                            mousePort.write(Buffer.from([0x5B, mouseAuthChallenge]), (err) => {
                                isMouseWriting = false;
                                if (!err) {
                                    if (pendingMouseConfig) sendMousePacketToDongle();
                                    else if (pendingMouseKeymap) sendMouseKeymapToDongle();
                                }
                            });
                        };

                        // 🟢 hupcl: false 환경에서도 RP2350 TinyUSB CDC 송신(동글->PC)이 열리도록 DTR 강제 활성화 + 3회 재질의
                        mousePort.set({ dtr: true, rts: true }, (setErr) => {
                            if (setErr) console.warn("Mouse DTR 설정 실패:", setErr.message);
                            setTimeout(sendAuthChallenge, 150);
                            setTimeout(sendAuthChallenge, 550);
                            setTimeout(sendAuthChallenge, 1100);
                        });

                        // 2.5초 내에 0x58 인증 패킷이 없으면 구버전(Legacy) 동글로 판정해 업데이트 유도
                        setTimeout(() => {
                            if (myGen === mouseConnGen && mousePort && mousePort.isOpen && !mouseFwInfo.verified) {
                                console.warn('⚠️ [FW] 0x58 인증 응답 타임아웃 -> LEGACY 동글로 판정');
                                mouseFwInfo.legacy = true;
                                broadcastDongleStatus();
                            }
                        }, 2500);

                        let mouseRxBuf = Buffer.alloc(0);
                        mousePort.on('data', (chunk) => {
                            mouseRxBuf = Buffer.concat([mouseRxBuf, chunk]);
                            if (mouseRxBuf.length > 4096) mouseRxBuf = Buffer.alloc(0);

                            while (mouseRxBuf.length >= 4) {
                                if (mouseRxBuf[0] !== 0xFE || mouseRxBuf[1] !== 0xEF) {
                                    mouseRxBuf = mouseRxBuf.slice(1);
                                    continue;
                                }
                                const cmd = mouseRxBuf[2];
                                if (cmd === 0x58) {
                                    if (mouseRxBuf.length < 13) break;
                                    const fwMajor = mouseRxBuf[10];
                                    const fwMinor = mouseRxBuf[11];
                                    const authToken = mouseRxBuf[12];
                                    const expectedToken = ((mouseAuthChallenge ^ 0xAE) + 0x35) & 0xFF;

                                    if (authToken === expectedToken || authToken === 0xAE) {
                                        const wasVerified = mouseFwInfo.verified;
                                        mouseFwInfo = {
                                            verified: true,
                                            legacy: false,
                                            major: fwMajor,
                                            minor: fwMinor,
                                            versionStr: `${fwMajor}.${String(fwMinor).padStart(2, '0')}`
                                        };
                                        broadcastDongleStatus();
                                        if (!wasVerified && supportsExtendedTuningPacket()) {
                                            sendMousePacketToDongle();
                                        }
                                    }

                                    if (mainWindow && !mainWindow.isDestroyed()) {
                                        mainWindow.webContents.send('mouse-parser-status', {
                                            autoValid: mouseRxBuf[3] === 1,
                                            customEnabled: mouseRxBuf[4] === 1,
                                            inst: mouseRxBuf[5],
                                            xBits: mouseRxBuf[6],
                                            yBits: mouseRxBuf[7],
                                            hasRid: mouseRxBuf[8] === 1,
                                            rid: mouseRxBuf[9],
                                            fwVersion: mouseFwInfo.versionStr
                                        });
                                    }
                                    mouseRxBuf = mouseRxBuf.slice(13);
                                } else if (cmd === 0x57) {
                                    if (mouseRxBuf.length < 6) break;
                                    const inst = mouseRxBuf[3];
                                    const proto = mouseRxBuf[4];
                                    const len = mouseRxBuf[5];
                                    if (len === 0 || len > 24) {
                                        mouseRxBuf = mouseRxBuf.slice(1);
                                        continue;
                                    }
                                    if (mouseRxBuf.length < 6 + len) break;
                                    const data = Array.from(mouseRxBuf.slice(6, 6 + len));
                                    if (mainWindow && !mainWindow.isDestroyed()) {
                                        mainWindow.webContents.send('mouse-sniff-packet', { inst, proto, len, data });
                                    }
                                    mouseRxBuf = mouseRxBuf.slice(6 + len);
                                } else if (cmd === 0x61) {
                                    if (mouseRxBuf.length < 8) break;
                                    const state = mouseRxBuf[3];
                                    const counts = mouseRxBuf.readInt32LE(4);
                                    if (mainWindow && !mainWindow.isDestroyed()) {
                                        mainWindow.webContents.send('mouse-360-meas', { state, counts });
                                    }
                                    mouseRxBuf = mouseRxBuf.slice(8);
                                } else if (cmd === 0x62) {
                                    physMousePauseUntil = Date.now() + 150;
                                    accX = 0;
                                    accY = 0;
                                    mouseRxBuf = mouseRxBuf.slice(4);
                                } else {
                                    mouseRxBuf = mouseRxBuf.slice(1);
                                }
                            }
                        });
                        setTimeout(() => {
                            if (mousePort && mousePort.isOpen) {
                                sendMousePacketToDongle();
                                setTimeout(() => sendMouseKeymapToDongle(), 40);
                            }
                        }, 500);
                    }
                    if (mainWindow && !mainWindow.isDestroyed()) broadcastDongleStatus();
                });

                tempPort.on('close', () => {
                    writeViiperLog(`⚠️ [DONGLE] 포트 닫힘(close): ${portInfo.path} (PID:${pid}, mode:${currentAppMode})`);
                    isWriting = false;
                    isMouseWriting = false;
                    pendingMouseConfig = false;
                    pendingMouseKeymap = false;
                    safelyDestroyPort(tempPort); // 🔥 [핵심 픽스] 좀비 포트 완벽 파괴! (OS 잠금 즉시 해제)
                    if (prodName.includes('ENGINE') || pid === 'ABCD' || pid === '09CC' || pid === '0DF2') gyroPort = null;
                    if (prodName.includes('MOUSE') || pid === 'ABCF') {
                        mousePort = null;
                        mouseFwInfo = { verified: false, legacy: false, major: 0, minor: 0, versionStr: null };
                    }
                    broadcastDongleStatus();
                    if (!gyroPort && !mousePort) isAntarcticaDongleActive = false;
                });

                tempPort.on('error', (err) => {
                    writeViiperLog(`🔥 [DONGLE] 포트 에러(error): ${portInfo.path} (PID:${pid}) -> ${err ? err.message : 'unknown'}`);
                    isWriting = false;
                    isMouseWriting = false;
                    pendingMouseConfig = false;
                    pendingMouseKeymap = false;
                    safelyDestroyPort(tempPort); // 🔥 [핵심 픽스] 에러 발생 시 좀비 포트 완벽 파괴! (OS 잠금 즉시 해제)
                    if (prodName.includes('ENGINE') || pid === 'ABCD' || pid === '09CC' || pid === '0DF2') gyroPort = null;
                    if (prodName.includes('MOUSE') || pid === 'ABCF') {
                        mousePort = null;
                        mouseFwInfo = { verified: false, legacy: false, major: 0, minor: 0, versionStr: null };
                    }
                    broadcastDongleStatus();
                });
            });
        } else {
            isAntarcticaDongleActive = false;
            broadcastDongleStatus();
        }
    } catch (err) {
        console.error("하드웨어 탐색 에러:", err);
    }
}

// 🟢 원클릭 마우스 동글 .uf2 펌웨어 업데이터
ipcMain.handle('flash-mouse-firmware', async () => {
    const bundledFw = getBundledMouseFirmware();
    if (!bundledFw) {
        return { ok: false, error: 'resources 폴더에서 AEmouse.ino.uf2 파일을 찾을 수 없습니다.' };
    }

    const isLegacy = mouseFwInfo.legacy;

    if (mousePort && mousePort.isOpen) {
        try {
            // 0x5A + "BOOT" 전송 후 시리얼 점유 해제
            mousePort.write(Buffer.from([0x5A, 0x42, 0x4F, 0x4F, 0x54]));
            await new Promise(r => setTimeout(r, 120));
        } catch (e) {}
        mouseConnGen++;
        safelyDestroyPort(mousePort);
        mousePort = null;
        mouseFwInfo = { verified: false, legacy: false, major: 0, minor: 0, versionStr: null };
        broadcastDongleStatus();
    }

    // D:\ ~ Z:\ 드라이브에서 RP2350 UF2 부트로더 드라이브 감시 (최대 12초)
    const driveLetters = 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('');
    let targetDrive = null;
    const deadline = Date.now() + 12000;

    while (Date.now() < deadline && !targetDrive) {
        for (const letter of driveLetters) {
            const infoPath = `${letter}:\\INFO_UF2.TXT`;
            try {
                if (fs.existsSync(infoPath)) {
                    const txt = fs.readFileSync(infoPath, 'utf8');
                    if (txt.includes('RP2350') || txt.includes('RPI-RP2')) {
                        targetDrive = letter;
                        break;
                    }
                }
            } catch (e) {}
        }
        if (!targetDrive) await new Promise(r => setTimeout(r, 250));
    }

    if (!targetDrive) {
        setTimeout(() => initHardwareMouse(), 500);
        return {
            ok: false,
            error: isLegacy
                ? '구버전 동글은 자동 진입을 지원하지 않습니다. 동글의 BOOT 버튼을 누른 채 USB에 다시 꽂은 뒤 UPDATE FW를 눌러주세요.'
                : '부트로더 드라이브(RP2350)를 찾지 못했습니다. USB를 다시 꽂고 재시도해 주세요.'
        };
    }

    try {
        fs.copyFileSync(bundledFw.path, `${targetDrive}:\\AEmouse.ino.uf2`);
    } catch (e) {
        setTimeout(() => initHardwareMouse(), 1000);
        return { ok: false, error: `펌웨어 파일 복사 실패: ${e.message}` };
    }

    // RP2350 자동 리부팅 대기 후 재연결 및 버전 인증 완료까지 대기 (최대 8초)
    await new Promise(r => setTimeout(r, 2500));
    const reconnDeadline = Date.now() + 8000;
    while (Date.now() < reconnDeadline) {
        if (!mousePort || !mousePort.isOpen) {
            await initHardwareMouse();
        }
        await new Promise(r => setTimeout(r, 700));
        if (mousePort && mousePort.isOpen && mouseFwInfo.verified) break;
    }

    return { ok: true, version: mouseFwInfo.versionStr || bundledFw.versionStr };
});

// 기존 createWindow 덮어쓰기
function createWindow() {
    loadSettings();
    hidHideRegisterAppBoot(); // 🟢 앱 실행 시 자동 예외 등록 + 크래시 잔여 숨김 복구

    // 🟢 [핵심 해결] UI가 "오디오 목록 줘!" 하기 전에 오디오 엔진부터 미리 켜둡니다!
    SDL_SetHint("SDL_JOYSTICK_HIDAPI_PS5_SENSORS", "1");
    SDL_SetHint("SDL_JOYSTICK_HIDAPI_PS4_REPORT_TOUCHPAD_BUTTON", "1");
    SDL_Init(0x0000F231 | 0x00000010);
    isSdlInitialized = true;

    // 고정된 COM 포트 연결 시도(try-catch) 부분을 지우고, 방금 만든 자동 탐색 함수를 부릅니다.
    initHardwareMouse();
    if (stickGuardTimer) clearInterval(stickGuardTimer);
    stickGuardTimer = setInterval(pollStickGyroGuard, 3000);

    mainWindow = new BrowserWindow({
        width: 1280,
        height: 1080,
        frame: false,
        backgroundColor: '#0b0b0b',
        icon: path.join(__dirname, 'icon.png'),
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
            backgroundThrottling: false
        }
    });

    mainWindow.on('close', () => {
        cleanup();
    });
    
    mainWindow.loadFile('index.html');

    mainWindow.webContents.once('did-finish-load', () => {
        console.log("🚀 [Engine] UI 로드 완료. 홈 화면 대기 (통신 없음)");
        
        setTimeout(() => {
            // 🟢 [수정] 조건문 삭제! 동글이 있든 없든 현재 상태를 무조건 UI로 쏴서 WAITING을 지웁니다.
            broadcastDongleStatus();
        }, 500);
    });
}

app.whenReady().then(() => {
    powerBlockerId = powerSaveBlocker.start('prevent-app-suspension');
    createWindow();
});

app.on('will-quit', () => {
    if (powerBlockerId !== null && powerSaveBlocker.isStarted(powerBlockerId)) {
        powerSaveBlocker.stop(powerBlockerId);
    }
    if (timeEndPeriod) {
        try { timeEndPeriod(1); } catch (e) {}
    }
});

// 모든 창이 닫혔을 때 앱 종료
app.on('window-all-closed', () => {
    cleanup();
    if (process.platform !== 'darwin') app.quit();
});

// renderer에서 보낸 종료 요청 처리
ipcMain.on('exit-req', () => {
    cleanup();
    app.quit();
});

ipcMain.on('minimize-window', () => {
    if (mainWindow) mainWindow.minimize();
});

// 🟢 [수정] 대시보드 탭 진입 시 VIRTUAL 모드가 PAD 모드로 덮어씌워지는 버그 방어!
ipcMain.on('sync-tab', (event, tabName) => {
    // 🟢 유튜브 탭은 현재 진입해 있는 모드(MOUSE / PAD / VIRTUAL)를 그대로 유지
    if (tabName === 'youtube') return;

    const padTabs = ['dash', 'adv', 'haptic', 'map'];
    
    if (tabName === 'arcade') {
        currentAppMode = 'ARCADE';
        console.log("🕹️ [엔진] ARCADE FIGHT 탭 진입: 자이로 완전 차단");
    } else if (padTabs.includes(tabName)) {
        if (tabName === 'map' && currentAppMode === 'ARCADE') return;
        if (currentAppMode !== 'VIRTUAL') {
            currentAppMode = 'PAD';  
        }
        console.log(`🎮 [엔진] ${tabName.toUpperCase()} 탭 진입: 자이로 연산 활성화`);
    } else if (tabName === 'mouse') {
        currentAppMode = 'MOUSE';
    } else {
        releaseAllMappedKeys();
        currentAppMode = 'HOME'; 
        console.log("🔒 [엔진] 홈 화면 진입: 자이로 연산 완벽 격리");
    }
    syncDsuServerState();
});
