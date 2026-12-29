const {
    ipcRenderer
} = require('electron');

// ==========================================
// 🟢 [신규] 다이나믹 컨트롤러 아이콘 사전 (반드시 최상단에 위치!)
// ==========================================
let currentControllerType = 'PS'; // 기본값
let latestGyroData = { x: 0, y: 0 };
let isRendering = false;
const ButtonIconMap = {
    'PS': {
        'Cross': 'Cross', 'Circle': 'Circle', 'Square': 'Square', 'Triangle': 'Triangle',
        'Share': 'Share', 'Options': 'Options', 'PS': 'PS',
        'L1': 'L1', 'R1': 'R1', 'L3': 'L3', 'R3': 'R3',
        'D-Up': 'D-Up', 'D-Down': 'D-Down', 'D-Left': 'D-Left', 'D-Right': 'D-Right'
    },
    'NINTENDO': {
        'Cross': 'A', 'Circle': 'B', 'Square': 'X', 'Triangle': 'Y',
        'Share': '[-] Minus', 'Options': '[+] Plus', 'PS': 'Home',
        'L1': 'L', 'R1': 'R', 'L3': 'LS', 'R3': 'RS',
        'D-Up': 'Up', 'D-Down': 'Down', 'D-Left': 'Left', 'D-Right': 'Right'
    },
    'XBOX': {
        'Cross': 'A', 'Circle': 'B', 'Square': 'X', 'Triangle': 'Y',
        'Share': 'View', 'Options': 'Menu', 'PS': 'Xbox',
        'L1': 'LB', 'R1': 'RB', 'L3': 'LS', 'R3': 'RS',
        'D-Up': 'D-Up', 'D-Down': 'D-Down', 'D-Left': 'D-Left', 'D-Right': 'D-Right'
    }
};

window.openExternalLink = (url) => {
    // 일렉트론 내장 모듈인 shell을 불러와 유저의 기본 웹 브라우저로 엽니다.
    require('electron').shell.openExternal(url);
};
function setupSync(rangeId, numId, key, isCal = false) {
    const range = document.getElementById(rangeId);
    const num = document.getElementById(numId);

    const update = (val) => {
        let finalVal;
        if (range && range.type === 'checkbox') {
            finalVal = range.checked;
        } else {
            const isNumeric = !isNaN(parseFloat(val)) && isFinite(val);
            finalVal = isNumeric ? parseFloat(val) : val;
            if (range) range.value = val;

            if (num) {
                if (num.tagName === 'SPAN' || num.tagName === 'DIV') num.innerText = val;
                else num.value = val;
            }
        }
        ipcRenderer.send(isCal ? 'update-cal' : 'update-config', {
            [key]: finalVal
        });
    };

    if (range) {
        const eventType = range.type === 'checkbox' ? 'change' : 'input';
        range.addEventListener(eventType, (e) => {
            update(range.type === 'checkbox' ? e.target.checked : e.target.value);
        });
    }
    // 숫자를 직접 입력해서 바꿀 때 (input 전용)
    if (num && num.tagName === 'INPUT') {
        num.addEventListener('change', (e) => update(e.target.value));
    }
}

window.addEventListener('load', () => {
    // 1. 초기 데이터 동기식 로드
    const init = ipcRenderer.sendSync('get-init');
    const {
        CONFIG,
        CALIBRATION
    } = init;


    const loadUI = (rid, nid, val) => {
        const r = document.getElementById(rid);
        const n = document.getElementById(nid);
        if (r) {
            if (r.type === 'checkbox') r.checked = val;
            else r.value = val;
        }
        if (n) {
            // SPAN 태그인 경우(Gain 표시 등) innerText로 값을 넣습니다.
            if (n.tagName === 'SPAN' || n.tagName === 'DIV') n.innerText = val;
            else n.value = val;
        }
    };
    // [추가] 자이로 모드 선택 시 즉시 엔진에 반영
// [추가] 자이로 모드 선택 시 즉시 엔진에 반영 및 매핑 UI 갱신
    const modeSelect = document.getElementById('i-mode');
    if (modeSelect) {
        modeSelect.addEventListener('change', (e) => {
            ipcRenderer.send('update-config', {
                MODE: e.target.value
            });
            if (typeof updateMasterButtonStatus === 'function') {
                updateMasterButtonStatus();
            }
            // 🟢 대시보드 모드 변경 시 매핑 드롭다운 목록 실시간 갱신!
            if (currentProfile !== 'NONE' && typeof renderMappings === 'function') {
                renderMappings(); 
            }
            if (typeof syncToEngine === 'function') syncToEngine();
        });
    }
    const oldGain = CONFIG.HAPTIC_GAIN ?? 1.0;
    const oldTh = CONFIG.HAPTIC_THRESHOLD ?? 0.35;

    loadUI('i-h-enable', null, CONFIG.HAPTIC_ENABLE);
    loadUI('i-h-blend', null, CONFIG.HAPTIC_BLEND_GAME_RUMBLE !== false);
    setupSync('i-h-blend', null, 'HAPTIC_BLEND_GAME_RUMBLE');
    loadUI('c-ns-swap', null, CONFIG.NS_BUTTON_SWAP === true);
    setupSync('c-ns-swap', null, 'NS_BUTTON_SWAP');
    loadUI('c-gyro-half-scale', null, CONFIG.GYRO_HALF_SCALE === true);
    setupSync('c-gyro-half-scale', null, 'GYRO_HALF_SCALE');
    loadUI('c-tp-swipe-paddle', null, CONFIG.TP_SWIPE_PADDLE === true);
    setupSync('c-tp-swipe-paddle', null, 'TP_SWIPE_PADDLE');

    // 🟢 Swipe -> Paddle 활성 시 TOUCHPAD ZONES 카드 자동 숨김
    const tpSwipeCb = document.getElementById('c-tp-swipe-paddle');
    const tpZoneCard = document.getElementById('touchpad-zone-card');
    if (tpSwipeCb && tpZoneCard) {
        const toggleTpZoneCard = () => {
            tpZoneCard.style.display = tpSwipeCb.checked ? 'none' : 'block';
        };
        tpSwipeCb.addEventListener('change', toggleTpZoneCard);
        toggleTpZoneCard();
    }
    const padHoldEl = document.getElementById('v-pad-hold-ms');
    if (padHoldEl) {
        padHoldEl.value = CONFIG.PAD_HOLD_MS ?? 250;
        padHoldEl.addEventListener('change', (e) => {
            const v = Math.max(100, Math.min(1000, Math.round(parseInt(e.target.value, 10) || 250)));
            padHoldEl.value = v;
            ipcRenderer.send('update-config', { PAD_HOLD_MS: v });
        });
    }
    loadUI('i-h-low-th', 'v-h-low-th', CONFIG.HAPTIC_LOW_TH ?? oldTh);
    loadUI('i-h-high-th', 'v-h-high-th', CONFIG.HAPTIC_HIGH_TH ?? 0.25);
    loadUI('i-h-dur', 'v-h-dur', CONFIG.HAPTIC_DURATION ?? 25);
    loadUI('i-h-low-gain', 'v-h-low-gain', CONFIG.HAPTIC_LOW_GAIN ?? oldGain);
    loadUI('i-h-high-gain', 'v-h-high-gain', CONFIG.HAPTIC_HIGH_GAIN ?? oldGain);
    loadUI('i-h-mul', 'v-h-mul', CONFIG.HAPTIC_MULTIPLIER ?? 1500);
    loadUI('i-h-duck', 'v-h-duck', CONFIG.HAPTIC_NATIVE_DUCK ?? 60);
    loadUI('i-h-s1', 'v-h-s1', CONFIG.HAPTIC_S1 ?? 0.08);
    loadUI('i-h-s2', 'v-h-s2', CONFIG.HAPTIC_S2 ?? 0.08);
    loadUI('i-dpi', 'v-dpi', CONFIG.DPI);
    loadUI('i-gdz', 'v-gdz', CALIBRATION.deadzone);
    loadUI('i-ss', 'v-ss', CONFIG.STICK_SENS);

    // 🟢 좌/우 독립 스틱 파이프라인 전체 바인딩 (이너/아우터 % 통일 + 이너+아우터 <= 95% 상호 보호)
    const setupStickDzPair = (prefix, innerKey, outerKey, initInner, initOuter) => {
        const iIn = document.getElementById(`i-${prefix}-dz-val`);
        const vIn = document.getElementById(`v-${prefix}-dz-val`);
        const iOut = document.getElementById(`i-${prefix}-outer`);
        const vOut = document.getElementById(`v-${prefix}-outer`);
        const round1 = (x) => Math.round(x * 10) / 10;

        let curIn = round1(Math.max(0.0, Math.min(50.0, Number(initInner) || 0.0)));
        let curOut = round1(Math.max(0.0, Math.min(90.0, Math.min(95.0 - curIn, Number(initOuter) || 0.0))));

        const applyUI = () => {
            if (iIn) iIn.value = curIn;
            if (vIn) vIn.value = curIn;
            if (iOut) iOut.value = curOut;
            if (vOut) vOut.value = curOut;
        };
        applyUI();

        const onInner = (raw) => {
            const v = parseFloat(raw);
            if (isNaN(v)) return;
            curIn = round1(Math.max(0.0, Math.min(50.0, Math.min(95.0 - curOut, v))));
            applyUI();
            ipcRenderer.send('update-config', { [innerKey]: curIn, STICK_DZ_PCT_UNIFIED: true });
        };
        const onOuter = (raw) => {
            const v = parseFloat(raw);
            if (isNaN(v)) return;
            curOut = round1(Math.max(0.0, Math.min(90.0, Math.min(95.0 - curIn, v))));
            applyUI();
            ipcRenderer.send('update-config', { [outerKey]: curOut });
        };

        if (iIn) iIn.addEventListener('input', (e) => onInner(e.target.value));
        if (vIn) vIn.addEventListener('change', (e) => onInner(e.target.value));
        if (iOut) iOut.addEventListener('input', (e) => onOuter(e.target.value));
        if (vOut) vOut.addEventListener('change', (e) => onOuter(e.target.value));
    };

    setupStickDzPair('ls', 'LS_DEADZONE', 'LS_OUTER_DEADZONE', CONFIG.LS_DEADZONE ?? 4.5, CONFIG.LS_OUTER_DEADZONE ?? 0.0);
    setupStickDzPair('rs', 'RS_DEADZONE', 'RS_OUTER_DEADZONE', CONFIG.RS_DEADZONE ?? 4.5, CONFIG.RS_OUTER_DEADZONE ?? 0.0);
    loadUI('i-ls-anti', 'v-ls-anti', CONFIG.LS_ANTI_DEADZONE ?? 0.0);

    loadUI('i-ls-fine-pow', 'v-ls-fine-pow', CONFIG.LS_FINE_POWER ?? 0.0);
    loadUI('i-rs-fine-pow', 'v-rs-fine-pow', CONFIG.RS_FINE_POWER ?? 0.0);
    loadUI('i-ls-fine-rng', 'v-ls-fine-rng', CONFIG.LS_FINE_RANGE ?? 0);
    loadUI('i-rs-fine-rng', 'v-rs-fine-rng', CONFIG.RS_FINE_RANGE ?? 0);
    loadUI('i-ls-bypass', 'v-ls-bypass', CONFIG.LS_BYPASS_SPEED ?? 0.0);
    loadUI('i-rs-bypass', 'v-rs-bypass', CONFIG.RS_BYPASS_SPEED ?? 0.0);
    loadUI('i-ls-snapback', 'v-ls-snapback', CONFIG.LS_SNAPBACK_MS ?? 0);
    loadUI('i-rs-snapback', 'v-rs-snapback', CONFIG.RS_SNAPBACK_MS ?? 0);

    setupSync('i-ls-anti', 'v-ls-anti', 'LS_ANTI_DEADZONE');
    setupSync('i-ls-fine-pow', 'v-ls-fine-pow', 'LS_FINE_POWER');
    setupSync('i-rs-fine-pow', 'v-rs-fine-pow', 'RS_FINE_POWER');
    setupSync('i-ls-fine-rng', 'v-ls-fine-rng', 'LS_FINE_RANGE');
    setupSync('i-rs-fine-rng', 'v-rs-fine-rng', 'RS_FINE_RANGE');
    setupSync('i-ls-bypass', 'v-ls-bypass', 'LS_BYPASS_SPEED');
    setupSync('i-rs-bypass', 'v-rs-bypass', 'RS_BYPASS_SPEED');
    setupSync('i-ls-snapback', 'v-ls-snapback', 'LS_SNAPBACK_MS');
    setupSync('i-rs-snapback', 'v-rs-snapback', 'RS_SNAPBACK_MS');

    loadUI('i-ls-neg-rc', 'v-ls-neg-rc', CONFIG.LS_NEG_RC ?? 0.0);
    loadUI('i-ls-neg-rc-ms', 'v-ls-neg-rc-ms', CONFIG.LS_NEG_RC_MS ?? 25);
    loadUI('i-rs-neg-rc', 'v-rs-neg-rc', CONFIG.RS_NEG_RC ?? 0.0);
    loadUI('i-rs-neg-rc-ms', 'v-rs-neg-rc-ms', CONFIG.RS_NEG_RC_MS ?? 25);
    setupSync('i-ls-neg-rc', 'v-ls-neg-rc', 'LS_NEG_RC');
    setupSync('i-ls-neg-rc-ms', 'v-ls-neg-rc-ms', 'LS_NEG_RC_MS');
    setupSync('i-rs-neg-rc', 'v-rs-neg-rc', 'RS_NEG_RC');
    setupSync('i-rs-neg-rc-ms', 'v-rs-neg-rc-ms', 'RS_NEG_RC_MS');

    const bindNegRcLock = (rangeId, numId, boxId) => {
        const r = document.getElementById(rangeId);
        const n = document.getElementById(numId);
        const box = document.getElementById(boxId);
        if (!box) return;
        const update = () => {
            const on = (parseFloat(r?.value || n?.value || '0') || 0) > 0.001;
            box.style.opacity = on ? '1' : '0.3';
            box.style.pointerEvents = on ? 'auto' : 'none';
        };
        if (r) r.addEventListener('input', update);
        if (n) n.addEventListener('change', update);
        update();
        return update;
    };
    window._syncNegRcLocks = [
        bindNegRcLock('i-ls-neg-rc', 'v-ls-neg-rc', 'ls-neg-rc-ms-box'),
        bindNegRcLock('i-rs-neg-rc', 'v-rs-neg-rc', 'rs-neg-rc-ms-box')
    ];

    // 🟢 [v4.0.2] LS / RS 클릭 델타 댐핑 바인딩
    loadUI('c-ls-cdamp-en', null, CONFIG.LS_CDAMP_ENABLE === true);
    loadUI('i-ls-cdamp-pct', 'v-ls-cdamp-pct', CONFIG.LS_CDAMP_PCT ?? 80);
    loadUI('i-ls-cdamp-ms', 'v-ls-cdamp-ms', CONFIG.LS_CDAMP_MS ?? 15);
    loadUI('c-rs-cdamp-en', null, CONFIG.RS_CDAMP_ENABLE === true);
    loadUI('i-rs-cdamp-pct', 'v-rs-cdamp-pct', CONFIG.RS_CDAMP_PCT ?? 80);
    loadUI('i-rs-cdamp-ms', 'v-rs-cdamp-ms', CONFIG.RS_CDAMP_MS ?? 15);
    setupSync('c-ls-cdamp-en', null, 'LS_CDAMP_ENABLE');
    setupSync('i-ls-cdamp-pct', 'v-ls-cdamp-pct', 'LS_CDAMP_PCT');
    setupSync('i-ls-cdamp-ms', 'v-ls-cdamp-ms', 'LS_CDAMP_MS');
    setupSync('c-rs-cdamp-en', null, 'RS_CDAMP_ENABLE');
    setupSync('i-rs-cdamp-pct', 'v-rs-cdamp-pct', 'RS_CDAMP_PCT');
    setupSync('i-rs-cdamp-ms', 'v-rs-cdamp-ms', 'RS_CDAMP_MS');

    const bindStickCdampLock = (cbId, boxId) => {
        const cb = document.getElementById(cbId);
        const box = document.getElementById(boxId);
        if (!cb || !box) return;
        const update = () => {
            box.style.opacity = cb.checked ? '1' : '0.3';
            box.style.pointerEvents = cb.checked ? 'auto' : 'none';
        };
        cb.addEventListener('change', update);
        update();
        return update;
    };
    window._syncStickCdampLocks = [
        bindStickCdampLock('c-ls-cdamp-en', 'ls-cdamp-box'),
        bindStickCdampLock('c-rs-cdamp-en', 'rs-cdamp-box')
    ];

    // 🟢 DualSense 강제 어댑티브 트리거 바인딩
    const bindForceTriggerSide = (side, modeKey, startKey, forceKey) => {
        const sel = document.getElementById(`i-ft-${side}-mode`);
        const box = document.getElementById(`ft-${side}-sliders`);
        const updateLock = () => {
            if (!sel || !box) return;
            const on = sel.value !== 'OFF';
            box.style.opacity = on ? '1' : '0.3';
            box.style.pointerEvents = on ? 'auto' : 'none';
        };
        if (sel) {
            sel.value = CONFIG[modeKey] || 'OFF';
            updateLock();
            sel.addEventListener('change', (e) => {
                updateLock();
                ipcRenderer.send('update-config', { [modeKey]: e.target.value });
            });
        }
        loadUI(`i-ft-${side}-start`, `v-ft-${side}-start`, CONFIG[startKey] ?? 20);
        loadUI(`i-ft-${side}-force`, `v-ft-${side}-force`, CONFIG[forceKey] ?? 100);
        setupSync(`i-ft-${side}-start`, `v-ft-${side}-start`, startKey);
        setupSync(`i-ft-${side}-force`, `v-ft-${side}-force`, forceKey);
        return updateLock;
    };
    window._syncForceTriggerLocks = [
        bindForceTriggerSide('l2', 'DS_FORCE_L2_MODE', 'DS_FORCE_L2_START', 'DS_FORCE_L2_FORCE'),
        bindForceTriggerSide('r2', 'DS_FORCE_R2_MODE', 'DS_FORCE_R2_START', 'DS_FORCE_R2_FORCE')
    ];

    // 🟢 [v4.0.2] KEY MAPPING LS / RS 공용 8-Way Gate + 대각선 4칸 바인딩
    const bindStick8Way = (prefix, shapeKey, diagKey) => {
        const shapeEl = document.getElementById(`i-${prefix}-8way-shape`);
        const diagBox = document.getElementById(`${prefix}-8way-diag-box`);
        const diagKeys = document.getElementById(`${prefix}-diag-keys`);
        const update = () => {
            if (!shapeEl) return;
            const v = shapeEl.value || 'OFF';
            const showDiag = (v !== 'OFF' && v !== 'CROSS');
            if (diagBox) diagBox.style.display = showDiag ? 'block' : 'none';
            if (diagKeys) diagKeys.style.display = showDiag ? 'grid' : 'none';
        };
        if (shapeEl) {
            shapeEl.value = CONFIG[shapeKey] || 'OFF';
            update();
            shapeEl.addEventListener('change', (e) => {
                update();
                ipcRenderer.send('update-config', { [shapeKey]: e.target.value });
            });
        }
        loadUI(`i-${prefix}-8way-diag`, `v-${prefix}-8way-diag`, CONFIG[diagKey] ?? 45);
        setupSync(`i-${prefix}-8way-diag`, `v-${prefix}-8way-diag`, diagKey);
        return update;
    };
    const syncLs8Way = bindStick8Way('ls', 'LS_8WAY_SHAPE', 'LS_8WAY_DIAG');
    const syncRs8Way = bindStick8Way('rs', 'RS_8WAY_SHAPE', 'RS_8WAY_DIAG');
    window.updateLs8WayUI = () => { syncLs8Way(); syncRs8Way(); };

    // 🟢 접이식 Fine-Tuning & Snapback 토글
    const bindCollapse = (btnId, panelId, label) => {
        const btn = document.getElementById(btnId);
        const panel = document.getElementById(panelId);
        if (!btn || !panel) return;
        btn.addEventListener('click', () => {
            const open = panel.style.display === 'none';
            panel.style.display = open ? 'block' : 'none';
            btn.innerText = `${open ? '▼' : '▶'} ${label}`;
            btn.style.color = open ? 'var(--accent)' : '#aaa';
        });
    };
    bindCollapse('toggle-ls-adv', 'ls-adv-panel', 'Fine-Tuning & Snapback (파인튜닝 · 바이패스 · 스냅백)');
    bindCollapse('toggle-rs-adv', 'rs-adv-panel', 'Fine-Tuning & Snapback (파인튜닝 · 바이패스 · 스냅백)');

    // 🟢 좌/우 스틱 커스텀 다중 포인트 상태 & IPC 동기화
    const defaultStickPts = () => [{ x: 25, y: 25 }, { x: 50, y: 50 }, { x: 75, y: 75 }];
    window.stickCustomCurves = {
        ls: {
            mode: CONFIG.LS_CURVE_MODE || 'STANDARD',
            points: Array.isArray(CONFIG.LS_CUSTOM_POINTS) ? JSON.parse(JSON.stringify(CONFIG.LS_CUSTOM_POINTS)) : defaultStickPts()
        },
        rs: {
            mode: CONFIG.RS_CURVE_MODE || 'STANDARD',
            points: Array.isArray(CONFIG.RS_CUSTOM_POINTS) ? JSON.parse(JSON.stringify(CONFIG.RS_CUSTOM_POINTS)) : defaultStickPts()
        }
    };

    window.syncStickCustomCurve = (prefix) => {
        const st = window.stickCustomCurves[prefix];
        if (!st) return;
        const P = prefix.toUpperCase();
        ipcRenderer.send('update-config', {
            [`${P}_CURVE_MODE`]: st.mode,
            [`${P}_CUSTOM_POINTS`]: st.points
        });
    };

    window.updateStickFineLock = (prefix) => {
        const mode = window.stickCustomCurves?.[prefix]?.mode || 'STANDARD';
        const isCustom = (mode === 'CUSTOM_LINEAR' || mode === 'CUSTOM_SMOOTH');
        ['fine-pow', 'fine-rng'].forEach(key => {
            const r = document.getElementById(`i-${prefix}-${key}`);
            const n = document.getElementById(`v-${prefix}-${key}`);
            if (r) {
                r.disabled = isCustom;
                if (r.parentElement) {
                    r.parentElement.style.opacity = isCustom ? '0.3' : '1';
                    r.parentElement.style.pointerEvents = isCustom ? 'none' : 'auto';
                }
            }
            if (n) n.disabled = isCustom;
        });
    };

    ['ls', 'rs'].forEach(prefix => {
        const sel = document.getElementById(`i-${prefix}-curve-mode`);
        if (!sel) return;
        sel.value = window.stickCustomCurves[prefix].mode;
        window.updateStickFineLock(prefix);
        sel.addEventListener('change', (e) => {
            window.stickCustomCurves[prefix].mode = e.target.value;
            window.updateStickFineLock(prefix);
            window.syncStickCustomCurve(prefix);
        });
    });

    loadUI('i-st', 'v-st', CONFIG.STABILIZER_STRENGTH);
    loadUI('i-as', 'v-as', CALIBRATION.angle_snapping);
    loadUI('i-as-limit', 'v-as-limit', (CALIBRATION.angle_snap_limit !== undefined) ? CALIBRATION.angle_snap_limit : 0.0);
    loadUI('i-g-vec-damp', 'v-g-vec-damp', CALIBRATION.gyroVecDamp ?? 0.0);
    // 🟢 자이로 AE 필터 출고 기준값 (0.32 / 0.64 / 0.06 / 0.875)
    loadUI('i-f-full', 'v-f-full', (CALIBRATION.filterFull !== undefined) ? CALIBRATION.filterFull : 0.32);
    loadUI('i-f-off', 'v-f-off', (CALIBRATION.filterOff !== undefined) ? CALIBRATION.filterOff : 0.64);
    loadUI('i-min-wt', 'v-min-wt', (CALIBRATION.minWeight !== undefined) ? CALIBRATION.minWeight : 0.06);
    loadUI('i-stab-pw', 'v-stab-pw', (CALIBRATION.stabilizePower !== undefined) ? CALIBRATION.stabilizePower : 0.875);
    
    // 🟢 [신규] AE 필터 슬라이더를 물리 엔진과 동기화
    setupSync('i-f-full', 'v-f-full', 'filterFull', true);
    setupSync('i-f-off', 'v-f-off', 'filterOff', true);
    setupSync('i-min-wt', 'v-min-wt', 'minWeight', true);
    setupSync('i-stab-pw', 'v-stab-pw', 'stabilizePower', true);
    // [추가] 앱이 켜질 때 저장된 필터 모드를 화면에 표시 (기본 AE ON)
    if (document.getElementById('i-fmode')) {
        document.getElementById('i-fmode').value = CONFIG.FILTER_MODE || "AE";
    }
    document.getElementById('i-mode').value = CONFIG.MODE;
    if (document.getElementById('i-usm')) document.getElementById('i-usm').checked = CONFIG.USE_STICK_MOUSE;

        // [v3.0 추가] 앱 시작 시 햅틱 엔진 초기 상태 반영
    if (document.getElementById('i-h-enable')) {
        document.getElementById('i-h-enable').checked = CONFIG.HAPTIC_ENABLE || false;
    }
    if (document.getElementById('i-x-src')) document.getElementById('i-x-src').value = CONFIG.MOUSE_X_SRC || "1";
    if (document.getElementById('i-y-src')) document.getElementById('i-y-src').value = CONFIG.MOUSE_Y_SRC || "0";
    if (document.getElementById('i-x-inv')) document.getElementById('i-x-inv').checked = CONFIG.INVERT_X || false;
    if (document.getElementById('i-y-inv')) document.getElementById('i-y-inv').checked = CONFIG.INVERT_Y || false;

    // 🟢 [3DoF Gyro Space] 드롭다운 초기화 및 Local 외 축 선택 잠금 (Inv는 유지)
    const gyroSpaceEl = document.getElementById('i-gyro-space');
    const gyroSpaceDesc = document.getElementById('gyro-space-desc');
    const anatBar = document.getElementById('anatomical-calib-bar');
    const anatStatus = document.getElementById('anat-calib-status');
    const anatBtn = document.getElementById('anatCalibBtn');

    window.updateAnatStatusUI = (ux, uy) => {
        const el = document.getElementById('anat-calib-status');
        if (!el) return;
        el.innerText = (Array.isArray(ux) && Array.isArray(uy))
            ? `UX(${ux.map(v => v.toFixed(2)).join(', ')}) | UY(${uy.map(v => v.toFixed(2)).join(', ')})`
            : '학습된 축: 기본값 (Yaw / Pitch)';
        el.style.color = '#ddd';
    };
    const formatAnatAxes = (ux, uy) => {
        if (!Array.isArray(ux) || !Array.isArray(uy)) return '학습된 축: 기본값 (Yaw / Pitch)';
        return `UX(${ux.map(v => v.toFixed(2)).join(', ')}) | UY(${uy.map(v => v.toFixed(2)).join(', ')})`;
    };

    const applyGyroSpaceUI = (space) => {
        const isLocal = (space === 'LOCAL');
        ['i-x-src', 'i-y-src'].forEach(id => {
            const el = document.getElementById(id);
            if (!el) return;
            el.disabled = !isLocal;
            el.style.opacity = isLocal ? '1' : '0.35';
            el.style.pointerEvents = isLocal ? 'auto' : 'none';
        });
        if (anatBar) anatBar.style.display = (space === 'ANATOMICAL') ? 'flex' : 'none';
        if (gyroSpaceDesc) {
            if (space === 'ANATOMICAL') {
                gyroSpaceDesc.innerText = "* 가속도계 없이 본인의 손목 회전 축(UX/UY)만 0ms 투영하여 비틀림(제3축) 노이즈를 물리적으로 소거합니다.";
            } else if (space === 'SOFT_HORIZON') {
                gyroSpaceDesc.innerText = "* 고속 플릭 시 가속도계 오염을 차단하고, ±35° 이내 롤 기울기만 부드럽게 보정하여 헤드라인을 유지합니다.";
            } else if (space === 'PLAYER') {
                gyroSpaceDesc.innerText = "* 수평(X)은 중력 기준으로 Yaw/Roll을 자동 합성하고, 수직(Y)은 컨트롤러 Pitch를 유지합니다.";
            } else if (space === 'WORLD') {
                gyroSpaceDesc.innerText = "* 수평(X)과 수직(Y) 모두 지면(중력) 기준으로 고정합니다. 패드를 기울여도 화면 수평선이 유지됩니다.";
            } else {
                gyroSpaceDesc.innerText = "* 컨트롤러 자체 축(Yaw / Roll) 기준으로 출력합니다.";
            }
        }
    };

    if (anatStatus) anatStatus.innerText = formatAnatAxes(CONFIG.ANATOMICAL_UX, CONFIG.ANATOMICAL_UY);
    if (anatBtn) {
        anatBtn.addEventListener('click', () => {
            anatBtn.disabled = true;
            ipcRenderer.send('start-anatomical-calib');
        });
    }
    ipcRenderer.on('anatomical-calib-status', (e, st) => {
        if (!anatStatus) return;
        if (st.phase === 'HORIZ' || st.phase === 'VERT') {
            anatStatus.innerText = st.msg;
            anatStatus.style.color = '#ffcc00';
        } else if (st.phase === 'DONE') {
            anatStatus.innerText = `✓ 완료: ${formatAnatAxes(st.ux, st.uy)}`;
            anatStatus.style.color = 'var(--accent)';
            if (anatBtn) anatBtn.disabled = false;
        } else {
            anatStatus.innerText = st.msg || '학습 실패';
            anatStatus.style.color = '#ff5555';
            if (anatBtn) anatBtn.disabled = false;
        }
    });
    if (gyroSpaceEl) {
        const initSpace = CONFIG.GYRO_SPACE || 'PLAYER';
        gyroSpaceEl.value = initSpace;
        applyGyroSpaceUI(initSpace);
        gyroSpaceEl.addEventListener('change', (e) => {
            applyGyroSpaceUI(e.target.value);
            ipcRenderer.send('update-config', { GYRO_SPACE: e.target.value });
        });
    }
    // [추가] 스틱 사용 시 자이로 일시정지 체크박스 초기화
// [추가] 스틱 사용 시 자이로 일시정지 체크박스 초기화
    const sdgCheck = document.getElementById('i-sdg');
    const sdgRange = document.getElementById('i-sdg-th');
    const sdgNum = document.getElementById('v-sdg-th');
    const applySdgLock = (enabled) => {
        [sdgRange, sdgNum].forEach(el => {
            if (!el) return;
            el.disabled = !enabled;
            el.style.opacity = enabled ? '1' : '0.35';
            el.style.pointerEvents = enabled ? 'auto' : 'none';
        });
    };
    if (sdgCheck) {
        sdgCheck.checked = (CONFIG.STICK_DISABLES_GYRO !== undefined) ? CONFIG.STICK_DISABLES_GYRO : true;
        applySdgLock(sdgCheck.checked);
    }
    const initSdgTh = Math.max(0, Math.min(95, Math.round(Number(CONFIG.STICK_OFF_THRESHOLD) || 0)));
    if (sdgRange) sdgRange.value = initSdgTh;
    if (sdgNum) sdgNum.value = initSdgTh;
    const onSdgThChange = (raw) => {
        const v = parseFloat(raw);
        if (isNaN(v)) return;
        const clamped = Math.max(0, Math.min(95, Math.round(v)));
        if (sdgRange) sdgRange.value = clamped;
        if (sdgNum) sdgNum.value = clamped;
        ipcRenderer.send('update-config', { STICK_OFF_THRESHOLD: clamped });
    };
    if (sdgRange) sdgRange.addEventListener('input', (e) => onSdgThChange(e.target.value));
    if (sdgNum) sdgNum.addEventListener('change', (e) => onSdgThChange(e.target.value));

    // 🟢 트리거 발동 깊이(5~95% <-> CONFIG.TRIGGER_THRESHOLD 0~32767) 바인딩
    const trigThRange = document.getElementById('i-trig-th');
    const trigThNum = document.getElementById('v-trig-th');
    window.syncTrigThUI = (rawVal) => {
        const pct = Math.max(5, Math.min(95, Math.round(((Number(rawVal) || 10000) / 32767) * 100)));
        if (trigThRange) trigThRange.value = pct;
        if (trigThNum) trigThNum.value = pct;
    };
    window.syncTrigThUI(CONFIG.TRIGGER_THRESHOLD ?? 10000);
    const onTrigThInput = (rawPct) => {
        const pct = Math.max(5, Math.min(95, Math.round(parseFloat(rawPct) || 30)));
        if (trigThRange) trigThRange.value = pct;
        if (trigThNum) trigThNum.value = pct;
        ipcRenderer.send('update-config', { TRIGGER_THRESHOLD: Math.round((pct / 100) * 32767) });
    };
    if (trigThRange) trigThRange.addEventListener('input', (e) => onTrigThInput(e.target.value));
    if (trigThNum) trigThNum.addEventListener('change', (e) => onTrigThInput(e.target.value));

    // 🟢 [수정] 텍스트 강제 덮어쓰기를 방지하고 스마트 동기화 함수로 대체
    if (typeof updateMasterButtonStatus === 'function') {
        updateMasterButtonStatus();
    }

    // 3. 바인딩 활성화
    setupSync('i-x-src', null, 'MOUSE_X_SRC');
    setupSync('i-y-src', null, 'MOUSE_Y_SRC');
    setupSync('i-x-inv', null, 'INVERT_X');
    setupSync('i-y-inv', null, 'INVERT_Y');
    setupSync('i-dpi', 'v-dpi', 'DPI');
    setupSync('i-gdz', 'v-gdz', 'deadzone', true);
    setupSync('i-ss', 'v-ss', 'STICK_SENS');
    setupSync('i-as', 'v-as', 'angle_snapping', true);
    setupSync('i-as-limit', 'v-as-limit', 'angle_snap_limit', true);
    setupSync('i-g-vec-damp', 'v-g-vec-damp', 'gyroVecDamp', true);
    const gVecModeEl = document.getElementById('i-g-vec-mode');
    const gVecDescEl = document.getElementById('g-vec-desc');
    const applyGyroVecDesc = (mode) => {
        if (!gVecDescEl) return;
        gVecDescEl.innerText = (String(mode) === '2')
            ? "* 0 = OFF. 정지·래칫 시간에 따라 방향 기억 유효성을 부드럽게 감쇠시켜, 재출발 시 더 가볍고 자연스럽게 전환됩니다."
            : "* 0 = OFF. 진행 방향(100% Raw)은 0ms 통과시키고 잔떨림만 감쇠합니다. 급선회·반전 시 즉시 바이패스됩니다.";
    };
    if (gVecModeEl) {
        const initGVecMode = String(CALIBRATION.gyroVecMode ?? 2);
        gVecModeEl.value = initGVecMode;
        applyGyroVecDesc(initGVecMode);
        gVecModeEl.addEventListener('change', (e) => {
            applyGyroVecDesc(e.target.value);
            ipcRenderer.send('update-cal', { gyroVecMode: parseInt(e.target.value, 10) });
        });
    }
    // 🟢 수직 감도 비율 (0~200% <-> CALIBRATION.yScale 0.0~2.0)
    const ysRange = document.getElementById('i-ys');
    const ysNum = document.getElementById('v-ys');
    window.syncYScaleUI = (scaleVal) => {
        const pct = Math.max(0, Math.min(200, Math.round((Number(scaleVal ?? 1.0)) * 100)));
        if (ysRange) ysRange.value = pct;
        if (ysNum) ysNum.value = pct;
    };
    window.syncYScaleUI(CALIBRATION.yScale ?? 1.0);
    const onYScaleInput = (raw) => {
        const pct = Math.max(0, Math.min(200, Math.round(parseFloat(raw) || 0)));
        if (ysRange) ysRange.value = pct;
        if (ysNum) ysNum.value = pct;
        ipcRenderer.send('update-cal', { yScale: pct / 100.0 });
    };
    if (ysRange) ysRange.addEventListener('input', (e) => onYScaleInput(e.target.value));
    if (ysNum) ysNum.addEventListener('change', (e) => onYScaleInput(e.target.value));

    // 🟢 버튼 클릭 순간 X/Y 비대칭 댐핑 UI 로드 및 바인딩
    loadUI('c-btn-ydamp-enable', null, CONFIG.BTN_YDAMP_ENABLE !== false);
    setupSync('c-btn-ydamp-enable', null, 'BTN_YDAMP_ENABLE');
    loadUI('i-btn-ydamp-pct', 'v-btn-ydamp-pct', CONFIG.BTN_YDAMP_PCT ?? 100);
    setupSync('i-btn-ydamp-pct', 'v-btn-ydamp-pct', 'BTN_YDAMP_PCT');
    loadUI('i-btn-xdamp-pct', 'v-btn-xdamp-pct', CONFIG.BTN_XDAMP_PCT ?? 100);
    setupSync('i-btn-xdamp-pct', 'v-btn-xdamp-pct', 'BTN_XDAMP_PCT');
    loadUI('i-btn-ydamp-ms', 'v-btn-ydamp-ms', CONFIG.BTN_YDAMP_MS ?? 11);
    setupSync('i-btn-ydamp-ms', 'v-btn-ydamp-ms', 'BTN_YDAMP_MS');

    loadUI('c-ydamp-face', null, CONFIG.BTN_YDAMP_FACE !== false);
    setupSync('c-ydamp-face', null, 'BTN_YDAMP_FACE');
    loadUI('c-ydamp-bumper', null, CONFIG.BTN_YDAMP_BUMPER !== false);
    setupSync('c-ydamp-bumper', null, 'BTN_YDAMP_BUMPER');
    loadUI('c-ydamp-trigger', null, CONFIG.BTN_YDAMP_TRIGGER !== false);
    setupSync('c-ydamp-trigger', null, 'BTN_YDAMP_TRIGGER');
    loadUI('c-ydamp-dpad', null, CONFIG.BTN_YDAMP_DPAD !== false);
    setupSync('c-ydamp-dpad', null, 'BTN_YDAMP_DPAD');
    loadUI('c-ydamp-extra', null, CONFIG.BTN_YDAMP_EXTRA !== false);
    setupSync('c-ydamp-extra', null, 'BTN_YDAMP_EXTRA');
    loadUI('c-ydamp-release', null, CONFIG.BTN_YDAMP_RELEASE === true);
    setupSync('c-ydamp-release', null, 'BTN_YDAMP_RELEASE');

    const yDampCb = document.getElementById('c-btn-ydamp-enable');
    const yDampBox = document.getElementById('btn-ydamp-container');
    if (yDampCb && yDampBox) {
        const toggleYDampUI = () => {
            yDampBox.style.opacity = yDampCb.checked ? '1' : '0.3';
            yDampBox.style.pointerEvents = yDampCb.checked ? 'auto' : 'none';
        };
        yDampCb.addEventListener('change', toggleYDampUI);
        toggleYDampUI();
    }
    loadUI('i-m-tremor', 'v-m-tremor', CONFIG.M_TREMOR_SUPPRESSION !== undefined ? CONFIG.M_TREMOR_SUPPRESSION : 0.5);
    setupSync('i-m-tremor', 'v-m-tremor', 'M_TREMOR_SUPPRESSION');

    // 🟢 Smart Jitter Adapt (즉각 반응 / 컨디션 적응 + 통합 강도) 바인딩
    loadUI('c-jitter-instant', null, CONFIG.JITTER_ADAPT_INSTANT !== false);
    setupSync('c-jitter-instant', null, 'JITTER_ADAPT_INSTANT');
    loadUI('c-jitter-cond', null, CONFIG.JITTER_ADAPT_COND !== false);
    setupSync('c-jitter-cond', null, 'JITTER_ADAPT_COND');
    loadUI('i-jitter-strength', 'v-jitter-strength', CONFIG.JITTER_ADAPT_STRENGTH ?? 0.12);
    setupSync('i-jitter-strength', 'v-jitter-strength', 'JITTER_ADAPT_STRENGTH');

    const jInstCb = document.getElementById('c-jitter-instant');
    const jCondCb = document.getElementById('c-jitter-cond');
    const jStrBox = document.getElementById('jitter-strength-box');
    if (jInstCb && jCondCb && jStrBox) {
        const toggleJitterStrUI = () => {
            const on = jInstCb.checked || jCondCb.checked;
            jStrBox.style.opacity = on ? '1' : '0.3';
            jStrBox.style.pointerEvents = on ? 'auto' : 'none';
        };
        jInstCb.addEventListener('change', toggleJitterStrUI);
        jCondCb.addEventListener('change', toggleJitterStrUI);
        toggleJitterStrUI();
    }

    // 🟢 Rumble Damping (진동 순간 미세 스무딩) 바인딩
    loadUI('c-rumble-damp-enable', null, CONFIG.RUMBLE_DAMP_ENABLE !== false);
    setupSync('c-rumble-damp-enable', null, 'RUMBLE_DAMP_ENABLE');
    loadUI('i-rumble-damp-str', 'v-rumble-damp-str', CONFIG.RUMBLE_DAMP_STRENGTH ?? 0.15);
    setupSync('i-rumble-damp-str', 'v-rumble-damp-str', 'RUMBLE_DAMP_STRENGTH');

    const rDampCb = document.getElementById('c-rumble-damp-enable');
    const rDampBox = document.getElementById('rumble-damp-strength-box');
    if (rDampCb && rDampBox) {
        const toggleRumbleDampUI = () => {
            rDampBox.style.opacity = rDampCb.checked ? '1' : '0.3';
            rDampBox.style.pointerEvents = rDampCb.checked ? 'auto' : 'none';
        };
        rDampCb.addEventListener('change', toggleRumbleDampUI);
        toggleRumbleDampUI();
    }

    // 🟢 [통합] 자이로 파인튜닝 상태 (KBM / Virtual Stick 자동 전환, Power=0 자동 바이패스)
    window.gyroFineState = {
        mouse: {
            type: CONFIG.M_FINE_TYPE || 'LINEAR',
            pow: CONFIG.M_FINE_POWER ?? 0.0,
            offset: CONFIG.M_FINE_OFFSET ?? 0.0,
            rng: CONFIG.M_SMOOTH_RANGE ?? 0.0
        },
        pad: {
            type: CONFIG.DS4_FINE_TYPE || 'LINEAR',
            pow: CONFIG.DS4_FINE_POWER ?? 0.0,
            offset: CONFIG.DS4_FINE_OFFSET ?? 0.0,
            rng: CONFIG.DS4_SMOOTH_RANGE ?? 0.0
        }
    };

    window.isStickGyroModeNow = () => {
        const outMode = document.getElementById('i-out-mode')?.value || 'KEYMOUSE';
        const dseMode = document.getElementById('i-dse-gyro-mode')?.value || 'STICK';
        return (outMode === 'X360_VIRTUAL') || (outMode === 'DSE_VIRTUAL' && dseMode === 'STICK');
    };

    window.syncUnifiedGyroFineUI = () => {
        const outMode = document.getElementById('i-out-mode')?.value || 'KEYMOUSE';
        const dseMode = document.getElementById('i-dse-gyro-mode')?.value || 'STICK';
        const isNative = (outMode === 'DSE_VIRTUAL' && dseMode === 'NATIVE');
        const isStick = window.isStickGyroModeNow();

        const card = document.getElementById('gyro-fine-card');
        const titleEl = document.getElementById('gyro-fine-title');
        const badgeEl = document.getElementById('gyro-fine-mode-badge');
        const ds4Box = document.getElementById('ds4-adv-container');

        const isNativeAny = isNative || (outMode === 'DSU_UDP');
        if (card) {
            card.style.display = 'block';
            card.style.borderLeftColor = isStick ? '#ffcc00' : 'var(--accent)';
        }
        if (titleEl) titleEl.style.color = isStick ? '#ffcc00' : 'var(--accent)';
        if (badgeEl) {
            badgeEl.innerText = isStick ? 'VIRTUAL PAD STICK' : (isNativeAny ? 'AE NATIVE (3D)' : 'MOUSE GYRO');
            badgeEl.style.color = isStick ? '#ffcc00' : 'var(--accent)';
        }
        if (ds4Box) {
            ds4Box.style.display = isStick ? 'block' : 'none';
        }

        const st = isStick ? window.gyroFineState.pad : window.gyroFineState.mouse;
        const typeEl = document.getElementById('i-g-fine-type');
        const powR = document.getElementById('i-g-fine-pow');
        const powN = document.getElementById('v-g-fine-pow');
        const offR = document.getElementById('i-g-fine-offset');
        const offN = document.getElementById('v-g-fine-offset');
        const rngR = document.getElementById('i-g-fine-rng');
        const rngN = document.getElementById('v-g-fine-rng');

        if (offR && offN) {
            offR.max = isStick ? '50.0' : '10.0';
            offR.step = isStick ? '0.5' : '0.02';
            offN.step = isStick ? '0.5' : '0.02';
        }
        if (rngR && rngN) {
            rngR.max = isStick ? '200' : '30.0';
            rngR.step = isStick ? '1.0' : '0.02';
            rngN.step = isStick ? '1.0' : '0.02';
        }
        if (typeEl) typeEl.value = st.type || 'LINEAR';
        if (powR) powR.value = st.pow ?? 0.0;
        if (powN) powN.value = st.pow ?? 0.0;
        if (offR) offR.value = st.offset ?? 0.0;
        if (offN) offN.value = st.offset ?? 0.0;
        if (rngR) rngR.value = st.rng ?? 0.0;
        if (rngN) rngN.value = st.rng ?? 0.0;
    };

    const emitUnifiedFine = (field, rawVal) => {
        const isStick = window.isStickGyroModeNow();
        const st = isStick ? window.gyroFineState.pad : window.gyroFineState.mouse;
        const val = (field === 'type') ? rawVal : (parseFloat(rawVal) || 0.0);
        st[field] = val;

        if (field === 'pow') {
            if (document.getElementById('i-g-fine-pow')) document.getElementById('i-g-fine-pow').value = val;
            if (document.getElementById('v-g-fine-pow')) document.getElementById('v-g-fine-pow').value = val;
        } else if (field === 'offset') {
            if (document.getElementById('i-g-fine-offset')) document.getElementById('i-g-fine-offset').value = val;
            if (document.getElementById('v-g-fine-offset')) document.getElementById('v-g-fine-offset').value = val;
        } else if (field === 'rng') {
            if (document.getElementById('i-g-fine-rng')) document.getElementById('i-g-fine-rng').value = val;
            if (document.getElementById('v-g-fine-rng')) document.getElementById('v-g-fine-rng').value = val;
        }

        if (isStick) {
            const keyMap = { type: 'DS4_FINE_TYPE', pow: 'DS4_FINE_POWER', offset: 'DS4_FINE_OFFSET', rng: 'DS4_SMOOTH_RANGE' };
            ipcRenderer.send('update-config', { [keyMap[field]]: val });
        } else {
            const keyMap = { type: 'M_FINE_TYPE', pow: 'M_FINE_POWER', offset: 'M_FINE_OFFSET', rng: 'M_SMOOTH_RANGE' };
            ipcRenderer.send('update-config', { [keyMap[field]]: val });
        }
    };

    document.getElementById('i-g-fine-type')?.addEventListener('change', (e) => emitUnifiedFine('type', e.target.value));
    document.getElementById('i-g-fine-pow')?.addEventListener('input', (e) => emitUnifiedFine('pow', e.target.value));
    document.getElementById('v-g-fine-pow')?.addEventListener('change', (e) => emitUnifiedFine('pow', e.target.value));
    document.getElementById('i-g-fine-offset')?.addEventListener('input', (e) => emitUnifiedFine('offset', e.target.value));
    document.getElementById('v-g-fine-offset')?.addEventListener('change', (e) => emitUnifiedFine('offset', e.target.value));
    document.getElementById('i-g-fine-rng')?.addEventListener('input', (e) => emitUnifiedFine('rng', e.target.value));
    document.getElementById('v-g-fine-rng')?.addEventListener('change', (e) => emitUnifiedFine('rng', e.target.value));

    // 🟢 우스틱 & 상단 자이로 안티-데드존(%) 4-Way 양방향 동기화
    const unifiedRsAntiIds = ['i-rs-anti', 'v-rs-anti', 'i-vds4-anti-dz', 'v-vds4-anti-dz'];
    const initRsAnti = CONFIG.RS_ANTI_DEADZONE ?? 0.0;
    const syncUnifiedRsAnti = (rawVal, sendIpc = true) => {
        const v = Math.max(0.0, Math.min(95.0, parseFloat(rawVal) || 0.0));
        unifiedRsAntiIds.forEach(id => {
            const el = document.getElementById(id);
            if (el) el.value = v;
        });
        if (sendIpc) ipcRenderer.send('update-config', { RS_ANTI_DEADZONE: v, RS_ANTI_UNIFIED: true });
    };
    syncUnifiedRsAnti(initRsAnti, false);
    unifiedRsAntiIds.forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener(el.type === 'range' ? 'input' : 'change', (e) => syncUnifiedRsAnti(e.target.value, true));
    });

    loadUI('i-native-gyro-sens', 'v-native-gyro-sens', CONFIG.NATIVE_GYRO_SENS ?? 1.0);
    setupSync('i-native-gyro-sens', 'v-native-gyro-sens', 'NATIVE_GYRO_SENS');
    loadUI('i-native-gyro-ys', 'v-native-gyro-ys', CONFIG.NATIVE_GYRO_Y_SCALE ?? 1.0);
    setupSync('i-native-gyro-ys', 'v-native-gyro-ys', 'NATIVE_GYRO_Y_SCALE');
    loadUI('i-native-gdz', 'v-native-gdz', CONFIG.NATIVE_GYRO_DEADZONE ?? 0.0);
    setupSync('i-native-gdz', 'v-native-gdz', 'NATIVE_GYRO_DEADZONE');
    loadUI('i-native-gyro-anti-dz', 'v-native-gyro-anti-dz', CONFIG.NATIVE_GYRO_ANTI_DEADZONE ?? 0.0);
    setupSync('i-native-gyro-anti-dz', 'v-native-gyro-anti-dz', 'NATIVE_GYRO_ANTI_DEADZONE');

        const lock1to1Cb = document.getElementById('c-native-1to1-lock');
    const dsuUdpCb = document.getElementById('c-dsu-udp-enable');
    const dsuBadge = document.getElementById('dsu-udp-badge');

    const renderDsuBadge = (st) => {
        if (!dsuBadge || !st) return;
        if (st.state === 'STREAMING') {
            dsuBadge.innerText = `● UDP :${st.port} (${st.clients})`;
            dsuBadge.style.color = '#a3ff12';
            dsuBadge.style.borderColor = '#a3ff12';
        } else if (st.state === 'READY') {
            dsuBadge.innerText = `UDP :${st.port} READY`;
            dsuBadge.style.color = '#4dd0e1';
            dsuBadge.style.borderColor = '#4dd0e1';
        } else if (st.state === 'PORT_BUSY') {
            dsuBadge.innerText = `UDP :${st.port} IN USE`;
            dsuBadge.style.color = '#ff5555';
            dsuBadge.style.borderColor = '#ff5555';
        } else {
            dsuBadge.innerText = `UDP :${st.port || 26760} OFF`;
            dsuBadge.style.color = '#666';
            dsuBadge.style.borderColor = '#333';
        }
    };
    ipcRenderer.on('dsu-udp-status', (e, st) => renderDsuBadge(st));
    ipcRenderer.invoke('get-dsu-status').then(renderDsuBadge);

    if (lock1to1Cb) {
        lock1to1Cb.checked = (CONFIG.NATIVE_1TO1_LOCK !== false);
        lock1to1Cb.addEventListener('change', (e) => {
            ipcRenderer.send('update-config', { NATIVE_1TO1_LOCK: e.target.checked });
            if (typeof window.updateOutModeUI === 'function') {
                window.updateOutModeUI(document.getElementById('i-out-mode')?.value || 'KEYMOUSE');
            }
        });
    }
    if (dsuUdpCb) {
        dsuUdpCb.checked = (CONFIG.DSU_UDP_ENABLE === true);
        dsuUdpCb.addEventListener('change', (e) => {
            ipcRenderer.send('update-config', { DSU_UDP_ENABLE: e.target.checked });
        });
    }


    // 🟢 [출력 모드 3단 스위치 제어]
    // ==========================================
    // 🟢 [통합 클린 버전] 출력 모드 라우터 & 고급 자이로 UI 엔진
    // ==========================================
    loadUI('i-out-mode', null, CONFIG.OUTPUT_MODE || 'KEYMOUSE');
    
    const outModeEl = document.getElementById('i-out-mode');
    const descEl = document.getElementById('vds4-desc');
    const sensBox = document.getElementById('vds4-sens-box');

// 🟢 [추가] PC 파일 시스템(하드디스크) 접근 권한 획득
    const fs = require('fs');

    let isDriverInstalled = false;
    try {
        // 🟢 USBIP 드라이버가 기본 경로에 이미 설치되어 있는지 조용히 감지합니다.
        if (fs.existsSync("C:\\Program Files\\USBip\\usbip.exe")) {
            isDriverInstalled = true;
            console.log("✅ USBIP 드라이버 설치가 감지되었습니다. 가이드 버튼을 숨깁니다.");
        }
    } catch(err) {
        console.error("드라이버 체크 실패:", err);
    }

    // 🟢 [통합 클린 버전] 출력 모드 라우터 (AE Native · DSU UDP 자동 숨김 포함)
    const updateOutModeUI = (val) => {
        const isDsuOnly = (val === 'DSU_UDP');
        const isVirtual = (val === 'DSE_VIRTUAL' || val === 'X360_VIRTUAL');
        const isDongle = (val === 'AE_DONGLE');

        const outModeEl = document.getElementById('i-out-mode');
        const guideBtn = document.getElementById('guide-driver-btn');
        const nativeGyroBox = document.getElementById('vds4-native-gyro-box');
        const dseModeWrap = document.getElementById('dse-gyro-mode-select-wrap');
        const aeNativeBar = document.getElementById('ae-native-controls-bar');
        const dsuToggleWrap = document.getElementById('dsu-udp-toggle-wrap');
        const nativeAntiBox = document.getElementById('vds4-native-anti-box');
        const dseGyroModeEl = document.getElementById('i-dse-gyro-mode');
        const dseGyroMode = (val === 'DSE_VIRTUAL' && dseGyroModeEl) ? dseGyroModeEl.value : 'STICK';
        const isNativeMode = isDsuOnly || (val === 'DSE_VIRTUAL' && dseGyroMode === 'NATIVE');
        const is1to1Lock = isNativeMode && (document.getElementById('c-native-1to1-lock')?.checked !== false);
        const isDseMouseHybrid = (val === 'DSE_VIRTUAL' && (dseGyroMode === 'MOUSE' || dseGyroMode === 'AE_MOUSE'));
        const isStickGyroMode = isVirtual && (val === 'X360_VIRTUAL' || dseGyroMode === 'STICK');

        const stickMouseContainer = document.getElementById('stick-mouse-container');
        if (stickMouseContainer) {
            stickMouseContainer.style.display = ((!isVirtual && !isDsuOnly) || isDseMouseHybrid) ? 'block' : 'none';
        }

        document.querySelectorAll('.anti-dz-wrapper').forEach(el => {
            el.style.display = isVirtual ? 'block' : 'none';
        });

        const dseOpt = outModeEl ? outModeEl.querySelector('option[value="DSE_VIRTUAL"]') : null;
        const x360Opt = outModeEl ? outModeEl.querySelector('option[value="X360_VIRTUAL"]') : null;
        if (dseOpt) { dseOpt.disabled = false; dseOpt.style.color = ''; dseOpt.innerText = 'Virtual DSE'; }
        if (x360Opt) { x360Opt.disabled = false; x360Opt.style.color = ''; x360Opt.innerText = 'Virtual X360'; }

        if (guideBtn) guideBtn.style.display = (isVirtual && !isDriverInstalled) ? 'block' : 'none';

        if (descEl) {
            if (isDsuOnly) descEl.innerText = "* 가상 패드(USBIP) 없이 안타티카 3D 필터 자이로·가속도계를 Cemuhook DSU UDP(127.0.0.1:26760)로 직송합니다.";
            else if (isVirtual) descEl.innerHTML = `* 가상 <b>${val === 'DSE_VIRTUAL' ? '듀얼센스 엣지' : '엑스박스 360'}</b> 패드로 출력하며, 자이로를 스틱으로 사용합니다. USBIP의 설치가 필요합니다.`;
            else if (isDongle) descEl.innerText = "* 안타티카 하드웨어 동글을 통해 키마 신호를 전송합니다.";
            else descEl.innerText = "* 윈도우 소프트웨어 API로 키보드와 마우스 신호를 출력합니다.";
        }

        if (sensBox) sensBox.style.display = isStickGyroMode ? 'block' : 'none';
        if (nativeGyroBox) nativeGyroBox.style.display = (val === 'DSE_VIRTUAL' || isDsuOnly) ? 'block' : 'none';
        if (dseModeWrap) dseModeWrap.style.display = (val === 'DSE_VIRTUAL') ? 'block' : 'none';
        if (aeNativeBar) aeNativeBar.style.display = isNativeMode ? 'block' : 'none';
        if (dsuToggleWrap) dsuToggleWrap.style.display = isDsuOnly ? 'none' : 'flex';
        if (nativeAntiBox) nativeAntiBox.style.display = (isNativeMode && !is1to1Lock) ? 'block' : 'none';

        // 🟢 AE Native 모드에서 못 쓰는 UI 자동 숨김 (display: none)
        const setVis = (id, show, disp = 'block') => {
            const el = document.getElementById(id);
            if (el) el.style.display = show ? disp : 'none';
        };
        setVis('dash-dpi-block', !isNativeMode);
        setVis('dash-gdz-block', !isNativeMode);
        setVis('dash-ys-block', !isNativeMode);
        setVis('dash-native-dz-block', isNativeMode);
        setVis('dash-activation-controls', !is1to1Lock);
        setVis('dash-fusion-lock-banner', is1to1Lock);
        setVis('gyro-space-card', !is1to1Lock);
        setVis('gyro-space-top-block', !isNativeMode);
        setVis('stick-tuning-card', !isDsuOnly);
        setVis('adv-angle-snap-block', !isNativeMode);

        ['i-x-src', 'i-y-src'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.style.display = isNativeMode ? 'none' : 'block';
        });

        const kbmGatesEl = document.getElementById('kbm-exclusive-gates');
        if (kbmGatesEl) {
            kbmGatesEl.style.opacity = '1';
            kbmGatesEl.style.pointerEvents = 'auto';
        }

        if (typeof window.switchMapModeStore === 'function') window.switchMapModeStore(val);
        if (typeof updateStickPlaceholders === 'function') updateStickPlaceholders(val);
        if (typeof window.syncUnifiedGyroFineUI === 'function') window.syncUnifiedGyroFineUI();
        if (typeof updateFilterUI === 'function') updateFilterUI();

        const lockMouseCards = isStickGyroMode;
        const dpiRangeEl = document.getElementById('i-dpi');
        const dpiNumEl = document.getElementById('v-dpi');
        if (dpiRangeEl && dpiNumEl) {
            if (lockMouseCards) {
                dpiRangeEl.value = 1600; dpiNumEl.value = 1600;
                dpiRangeEl.disabled = true; dpiNumEl.disabled = true;
                dpiRangeEl.style.opacity = '0.3'; dpiNumEl.style.opacity = '0.3';
                dpiRangeEl.style.pointerEvents = 'none'; dpiNumEl.style.pointerEvents = 'none';
            } else {
                const savedDpi = ipcRenderer.sendSync('get-init')?.CONFIG?.DPI ?? 1600;
                dpiRangeEl.value = savedDpi; dpiNumEl.value = savedDpi;
                dpiRangeEl.disabled = false; dpiNumEl.disabled = false;
                dpiRangeEl.style.opacity = '1'; dpiNumEl.style.opacity = '1';
                dpiRangeEl.style.pointerEvents = 'auto'; dpiNumEl.style.pointerEvents = 'auto';
            }
        }

        const dsBridgeCard = document.getElementById('ds-bridge-card');
        if (dsBridgeCard) {
            const isDseMode = (val === 'DSE_VIRTUAL');
            dsBridgeCard.style.opacity = isDseMode ? '1' : '0.3';
            dsBridgeCard.style.pointerEvents = isDseMode ? 'auto' : 'none';
        }
    }; // <-- updateOutModeUI 함수 닫히는 곳
    window.updateOutModeUI = updateOutModeUI;

    if (outModeEl) {
        updateOutModeUI(outModeEl.value); 
        outModeEl.addEventListener('change', (e) => {
            if (typeof saveCurrentModeSnapshot === 'function') saveCurrentModeSnapshot();
            updateOutModeUI(e.target.value); 
            
            // 🟢 [핵심 픽스] 윈도우 커널 드라이버 꼬임 방지를 위해 앱을 안전하게 재시작!
            const overlay = document.getElementById('status-overlay');
            const statusMsg = document.getElementById('status-msg');
            const statusSub = document.getElementById('status-sub');
            const spinner = document.getElementById('status-spinner');
            const reconnectBtn = document.getElementById('reconnectBtn');

            if (overlay) {
                overlay.style.display = 'flex';
                statusMsg.innerText = "Applying Changes...";
                statusSub.innerText = "안전한 하드웨어 전환을 위해 시스템을 재시작합니다...";
                statusMsg.style.color = "var(--accent)";
                if (spinner) spinner.style.display = 'block';
                if (reconnectBtn) reconnectBtn.style.display = 'none';
                if (typeof setLock === 'function') setLock(true);
            }

            // main.js로 강제 재시작 명령 하달 (미저장 매핑 보존을 위해 padMapStore 동봉)
            if (typeof ipcRenderer !== 'undefined') {
                ipcRenderer.send('update-config-and-relaunch', {
                    OUTPUT_MODE: e.target.value,
                    _activePadKeymap: (typeof window.captureActivePadKeymap === 'function') ? window.captureActivePadKeymap() : null
                });
            }
        });
    }

    loadUI('i-vds4-sens', 'v-vds4-sens', CONFIG.DS4_SENSITIVITY || 20.0);
    setupSync('i-vds4-sens', 'v-vds4-sens', 'DS4_SENSITIVITY');
    // [가상 패드 전용 스틱 자이로 파라미터 바인딩]
    loadUI('i-ds4-tilt', 'v-ds4-tilt', CONFIG.DS4_MAX_TILT || 127.0);
    setupSync('i-ds4-tilt', 'v-ds4-tilt', 'DS4_MAX_TILT');
    loadUI('i-ds4-damp', 'v-ds4-damp', CONFIG.DS4_DAMPING || 0.275);
    setupSync('i-ds4-damp', 'v-ds4-damp', 'DS4_DAMPING');
    loadUI('i-ds4-buf', 'v-ds4-buf', CONFIG.DS4_MAX_BUFFER ?? 255.0);
    setupSync('i-ds4-buf', 'v-ds4-buf', 'DS4_MAX_BUFFER');
    loadUI('i-ds4-gamma', 'v-ds4-gamma', CONFIG.DS4_RESPONSE_GAMMA ?? 1.0);
    setupSync('i-ds4-gamma', 'v-ds4-gamma', 'DS4_RESPONSE_GAMMA');
    loadUI('i-ds4-neg-rc', 'v-ds4-neg-rc', CONFIG.DS4_NEG_RC ?? 0.0);
    loadUI('i-ds4-neg-rc-ms', 'v-ds4-neg-rc-ms', CONFIG.DS4_NEG_RC_MS ?? 25);
    setupSync('i-ds4-neg-rc', 'v-ds4-neg-rc', 'DS4_NEG_RC');
    setupSync('i-ds4-neg-rc-ms', 'v-ds4-neg-rc-ms', 'DS4_NEG_RC_MS');
    if (Array.isArray(window._syncNegRcLocks)) {
        window._syncNegRcLocks.push(bindNegRcLock('i-ds4-neg-rc', 'v-ds4-neg-rc', 'ds4-neg-rc-ms-box'));
    }
    if (typeof window.syncUnifiedGyroFineUI === 'function') window.syncUnifiedGyroFineUI();

    setupSync('i-h-enable', null, 'HAPTIC_ENABLE');
    setupSync('i-h-s1', 'v-h-s1', 'HAPTIC_S1');
    setupSync('i-h-s2', 'v-h-s2', 'HAPTIC_S2');
    setupSync('i-h-low-th', 'v-h-low-th', 'HAPTIC_LOW_TH');
    setupSync('i-h-high-th', 'v-h-high-th', 'HAPTIC_HIGH_TH');
    setupSync('i-h-dur', 'v-h-dur', 'HAPTIC_DURATION');
    setupSync('i-h-low-gain', 'v-h-low-gain', 'HAPTIC_LOW_GAIN');
    setupSync('i-h-high-gain', 'v-h-high-gain', 'HAPTIC_HIGH_GAIN');
    setupSync('i-h-mul', 'v-h-mul', 'HAPTIC_MULTIPLIER');
    setupSync('i-h-duck', 'v-h-duck', 'HAPTIC_NATIVE_DUCK');

    const hBlendCb = document.getElementById('i-h-blend');
    const hDuckRow = document.getElementById('h-duck-row');
    if (hBlendCb && hDuckRow) {
        const toggleDuckRow = () => {
            hDuckRow.style.opacity = hBlendCb.checked ? '1' : '0.3';
            hDuckRow.style.pointerEvents = hBlendCb.checked ? 'auto' : 'none';
        };
        hBlendCb.addEventListener('change', toggleDuckRow);
        toggleDuckRow();
    }
    // 🟢 Virtual DualSense 햅틱 브릿지 튜닝 바인딩
    loadUI('c-ds-trig-enable', null, CONFIG.DS_ADAPTIVE_TRIGGER !== false);
    setupSync('c-ds-trig-enable', null, 'DS_ADAPTIVE_TRIGGER');
    loadUI('i-ds-hap-gain', 'v-ds-hap-gain', CONFIG.DS_HAPTIC_GAIN ?? 1.0);
    setupSync('i-ds-hap-gain', 'v-ds-hap-gain', 'DS_HAPTIC_GAIN');
    loadUI('i-ds-spk-gain', 'v-ds-spk-gain', CONFIG.DS_SPEAKER_GAIN ?? 2.0);
    setupSync('i-ds-spk-gain', 'v-ds-spk-gain', 'DS_SPEAKER_GAIN');
    loadUI('i-ds-hap-low', 'v-ds-hap-low', CONFIG.DS_HAPTIC_LOW_GAIN ?? 1.0);
    setupSync('i-ds-hap-low', 'v-ds-hap-low', 'DS_HAPTIC_LOW_GAIN');
    loadUI('i-ds-hap-high', 'v-ds-hap-high', CONFIG.DS_HAPTIC_HIGH_GAIN ?? 1.0);
    setupSync('i-ds-hap-high', 'v-ds-hap-high', 'DS_HAPTIC_HIGH_GAIN');
    loadUI('i-ds-hap-bal', 'v-ds-hap-bal', CONFIG.DS_HAPTIC_BALANCE ?? 0.0);
    setupSync('i-ds-hap-bal', 'v-ds-hap-bal', 'DS_HAPTIC_BALANCE');
    loadUI('i-ds-rumble-gain', 'v-ds-rumble-gain', CONFIG.DS_NATIVE_RUMBLE_GAIN ?? 1.5);
    setupSync('i-ds-rumble-gain', 'v-ds-rumble-gain', 'DS_NATIVE_RUMBLE_GAIN');
    loadUI('i-ds-bt-gain', 'v-ds-bt-gain', CONFIG.DS_BT_HAPTIC_GAIN ?? 1.8);
    setupSync('i-ds-bt-gain', 'v-ds-bt-gain', 'DS_BT_HAPTIC_GAIN');
    loadUI('i-ds-bt-th', 'v-ds-bt-th', CONFIG.DS_BT_HAPTIC_TH ?? 300);
    setupSync('i-ds-bt-th', 'v-ds-bt-th', 'DS_BT_HAPTIC_TH');
    


    // 1. 시스템 오디오 장치 목록 가져와서 드롭다운에 채우기
    ipcRenderer.invoke('get-audio-list').then(devices => {
        const deviceSelect = document.getElementById('i-h-device');
        if (!deviceSelect) return;
        
        // 🟢 WASAPI Loopback을 최상단 마스터 기본값으로 등록
        deviceSelect.innerHTML = '<option value="WASAPI">WASAPI Loopback (모든 헤드셋/스피커 기본)</option>';

        devices.forEach(name => {
            const opt = document.createElement('option');
            opt.value = name;
            opt.innerText = `[SDL] ${name}`;
            deviceSelect.appendChild(opt);
        });

        // 저장된 설정 반영 (빈 문자열 및 null 방어)
        deviceSelect.value = (init.CONFIG.HAPTIC_DEVICE && init.CONFIG.HAPTIC_DEVICE !== "") ? init.CONFIG.HAPTIC_DEVICE : "WASAPI";
        toggleHapticTargetBar(deviceSelect.value);
    });

    const toggleHapticTargetBar = (devVal) => {
        const bar = document.getElementById('h-target-bar');
        if (!bar) return;
        const isWasapi = (!devVal || devVal === 'WASAPI');
        bar.style.opacity = isWasapi ? '1' : '0.3';
        bar.style.pointerEvents = isWasapi ? 'auto' : 'none';
    };

    // 2. 장치 선택 시 설정 업데이트
    document.getElementById('i-h-device').addEventListener('change', (e) => {
        toggleHapticTargetBar(e.target.value);
        ipcRenderer.send('update-config', {
            HAPTIC_DEVICE: e.target.value
        });
        console.log("Audio device changed to:", e.target.value);
    });

    // 3. WASAPI 캡처 대상 (전체 / 활성 창 자동 / 실행 중인 게임 목록)
    const hTargetSel = document.getElementById('i-h-target');
    const hProcScanBtn = document.getElementById('refreshHapticProcBtn');

    const populateHapticProcesses = async (savedVal = null) => {
        if (!hTargetSel) return;
        const prevVal = savedVal || hTargetSel.value || init.CONFIG.HAPTIC_CAPTURE_TARGET || 'ALL';
        const procs = await ipcRenderer.invoke('get-audio-processes');

        hTargetSel.innerHTML =
            '<option value="ALL">System All (시스템 전체 사운드)</option>' +
            '<option value="AUTO">Auto Foreground (현재 활성 창 자동 추적)</option>';

        procs.forEach(p => {
            const opt = document.createElement('option');
            opt.value = `PID:${p.pid}`;
            const shortTitle = (p.title || '').length > 36 ? p.title.slice(0, 36) + '...' : p.title;
            opt.innerText = `[${p.name}] ${shortTitle}`;
            hTargetSel.appendChild(opt);
        });

        if (Array.from(hTargetSel.options).some(o => o.value === prevVal)) {
            hTargetSel.value = prevVal;
        } else {
            hTargetSel.value = 'ALL';
            if (prevVal !== 'ALL') {
                ipcRenderer.send('update-config', { HAPTIC_CAPTURE_TARGET: 'ALL' });
            }
        }
    };

    if (hTargetSel) {
        populateHapticProcesses(init.CONFIG.HAPTIC_CAPTURE_TARGET || 'ALL');
        hTargetSel.addEventListener('change', (e) => {
            ipcRenderer.send('update-config', { HAPTIC_CAPTURE_TARGET: e.target.value });
        });
    }
    if (hProcScanBtn) {
        hProcScanBtn.addEventListener('click', () => {
            hProcScanBtn.innerText = '...';
            populateHapticProcesses().then(() => {
                setTimeout(() => { hProcScanBtn.innerText = '↻ SCAN'; }, 300);
            });
        });
    }

    // 4. 모션 그래프 그리기
    const canvas = document.getElementById('motionCanvas');
    canvas.width = canvas.offsetWidth;
    canvas.height = 205;
    const ctx = canvas.getContext('2d');
    let pts = [];
    ipcRenderer.on('gyro-move', (e, d) => {
        pts.push({
            x: d.x,
            y: d.y,
            l: 100
        });
        if (pts.length > 100) pts.shift(); // [추가] 너무 많이 쌓이면 앞의 데이터 삭제
    });

    function draw() {
        if (!isDashActive) {
            requestAnimationFrame(draw);
            return; // 대시보드가 아니면 그리지 않고 바로 리턴
        }

        // 🟢 [해결] display: none에서 풀려나 화면에 나타났을 때(offsetWidth > 0), 
        // 캔버스의 진짜 너비로 도화지 크기를 다시 쫙 펴줍니다! (반응형 UI 보너스)
        if (canvas.width !== canvas.offsetWidth && canvas.offsetWidth > 0) {
            canvas.width = canvas.offsetWidth;
        }

        ctx.fillStyle = 'rgba(0,0,0,0.1)';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.save();
        ctx.translate(canvas.width / 2, canvas.height / 2);
        
        // ==========================================
        // 👇👇 [기존 코드 완벽 보존: 점 대신 부드러운 선으로 잇기] 👇👇
        // ==========================================
        for (let i = 1; i < pts.length - 1; i++) {
            const p0 = pts[i - 1]; // 이전 점
            const p1 = pts[i];     // 현재 점 (곡선을 휘게 만드는 자석 역할)
            const p2 = pts[i + 1]; // 다음 점

            // 시작점 (이전 점과 현재 점의 한가운데)
            const startX = (p0.x * 5 + p1.x * 5) / 2;
            const startY = (p0.y * 5 + p1.y * 5) / 2;
            
            // 끝점 (현재 점과 다음 점의 한가운데)
            const endX = (p1.x * 5 + p2.x * 5) / 2;
            const endY = (p1.y * 5 + p2.y * 5) / 2;

            ctx.beginPath();
            ctx.moveTo(startX, startY);
            // 🌟 직선(lineTo) 대신 이차 베지어 곡선(quadraticCurveTo) 사용!
            ctx.quadraticCurveTo(p1.x * 5, p1.y * 5, endX, endY);
            
            ctx.strokeStyle = `rgba(163,255,18,${p1.l/100})`;
            ctx.lineWidth = 3.0;
            ctx.stroke();
        }

        // 2. 모든 데이터의 생명력(투명도) 깎기
        pts.forEach(p => {
            p.l -= 2.0; // 사라지는 속도
        });
        pts = pts.filter(p => p.l > 0);
        ctx.restore();
        requestAnimationFrame(draw);
    }
    draw();
});

// [버그 픽스] 매핑 성공 시 UI 실시간 업데이트 안전 처리
// [최종] 패드 입력 완료 시 처리 로직 (대시보드와 키매핑 탭 통합 완벽 호환)
// 🟢 기존에 2개 중복되어 있던 map-done 리스너를 싹 지우고 이것 하나만 남기세요!
ipcRenderer.on('map-done', (e, d) => {
    const btnNames = {
        0: 'Cross', 1: 'Circle', 2: 'Square', 3: 'Triangle',
        4: 'Share', 5: 'PS', 6: 'Options', 7: 'L3', 8: 'R3',
        9: 'L1', 10: 'R1', 11: 'D-Up', 12: 'D-Down', 13: 'D-Left', 14: 'D-Right',
        15: 'Mic/Capture', 16: 'Paddle-1', 17: 'Paddle-2', 18: 'Paddle-3', 19: 'Paddle-4', 20: 'TouchClick'
    };
    
    // 트리거(AXIS 4, 5)와 일반 버튼(BUTTON) 이름 분기 처리
    let btnName = d.type === "BUTTON" ? (btnNames[d.id] || `B${d.id}`) : (d.id === 4 ? 'L2' : 'R2');

    if (window.activeArcPadIdx !== null && window.activeArcPadIdx !== undefined) {
        if (typeof window.applyArcPadBtn === 'function') window.applyArcPadBtn(window.activeArcPadIdx, btnName);
        window.activeArcPadIdx = null;
        return;
    }

    if (activePadTarget) {
        // 1. 키매핑 탭에서 'Press Pad' 버튼을 눌러서 감지된 경우
        if (activePadTarget.isSub) {
            mapData[currentProfile][activePadTarget.pIdx].children[activePadTarget.cIdx].padBtn = btnName;
        } else {
            mapData[currentProfile][activePadTarget.pIdx].padBtn = btnName;
        }
        activePadTarget = null; // 타겟 초기화
        renderMappings(); // UI 새로고침하여 바뀐 이름 표시
        
        // 키매핑에서 패드 버튼 지정이 끝났을 때도 엔진 동기화!
        if (typeof syncToEngine === 'function') syncToEngine();
        
    } else {
        // 2. 대시보드 탭에서 '자이로 매핑(MAP KEY)' 버튼을 눌러서 감지된 경우
        const mapBtn = document.getElementById('mapBtn');
        if (mapBtn) {
            mapBtn.innerText = `MAP KEY: ${d.type} ${d.id}`;
            mapBtn.classList.remove('recording');
            
            // 대시보드 매핑이 끝난 직후 오버라이드 경고(노란색) 여부 다시 검사!
            if (typeof updateMasterButtonStatus === 'function') {
                updateMasterButtonStatus();
            }
        }
    }
});

// 기타 UI 이벤트
// 필터 선택 및 이름표 실시간 변경 로직
// 필터 선택 및 이름표 실시간 변경 로직


// 매핑 버튼 클릭
document.getElementById('mapBtn').onclick = function() {
    this.innerText = "RECORDING...";
    this.classList.add('recording');
    
    // 🟢 [완벽 분리] 마스터 전용 문으로 보냅니다!
    ipcRenderer.send('start-mapping-master'); 
};
// [버그 픽스] SAVE 경고창에 의한 입력 먹통 방지

function exit() {
    ipcRenderer.send('exit-req');
}
// ==========================================
// [Antarctica UI Controller]
// ==========================================
const overlay = document.getElementById('status-overlay'); // [여기에 추가!] 오버레이 요소 연결
const statusMsg = document.getElementById('status-msg');
const statusSub = document.getElementById('status-sub');
const spinner = document.getElementById('status-spinner');
const recalBtn = document.getElementById('recalBtn');
const reconnectBtn = document.getElementById('reconnectBtn'); // [추가된 부분]

function setLock(locked) {
    // 🟢 개별 컨트롤의 disabled 상태(가상패드 프로필 잠금, 가속 상호 잠금 등)를 훼손하지 않고 컨테이너 전체만 차단
    const content = document.getElementById('content-container');
    if (content) {
        content.inert = locked;
        content.style.pointerEvents = locked ? "none" : "auto";
    }

    const rBtn = document.getElementById('recalBtn');
    if (rBtn) {
        rBtn.style.opacity = locked ? "0.5" : "1";
        rBtn.style.pointerEvents = locked ? "none" : "auto";
    }
}

ipcRenderer.on('status-update', (e, data) => {
    lastPadStatus = data.type; // 상태 최신화

    // 🟢 핵심 방어선: 유저가 홈 화면에 있을 때는 UI 팝업으로 방해하지 않음!
    if (isHomeScreen) return; 
    const viewMouse = document.getElementById('view-mouse');
    if (viewMouse && viewMouse.style.display === 'block' && data.type !== 'REBOOTING') {
        return; 
    }
    const overlay = document.getElementById('status-overlay');
    const statusMsg = document.getElementById('status-msg');
    const statusSub = document.getElementById('status-sub');
    const spinner = document.getElementById('status-spinner');
    const reconnectBtn = document.getElementById('reconnectBtn');

    if (data.type === 'CALIBRATING') {
        overlay.style.display = 'flex';
        statusMsg.innerText = "5s Calibration...";
        statusSub.innerText = "Keep the controller still.";
        spinner.style.display = 'block';
        statusMsg.style.color = "var(--accent)";
        if (reconnectBtn) reconnectBtn.style.display = 'none';
        setLock(true);
    } else if (data.type === 'REBOOTING') {
        // 🟢 [신규 추가] 마우스 동글 재부팅 시 가림막 활성화!
        overlay.style.display = 'flex';
        statusMsg.innerText = "Rebooting Dongle...";
        statusSub.innerText = "Please wait a few seconds.";
        spinner.style.display = 'block';
        statusMsg.style.color = "var(--accent)";
        if (reconnectBtn) reconnectBtn.style.display = 'none';
        setLock(true);
    } else if (data.type === 'READY') {
        overlay.style.display = 'none';
        if (reconnectBtn) reconnectBtn.style.display = 'none';
        setLock(false);
    } else if (data.type === 'DISCONNECTED') {
        overlay.style.display = 'flex';
        statusMsg.innerText = "Controller Lost";
        statusSub.innerText = "Please reconnect your controller.";
        spinner.style.display = 'none';
        statusMsg.style.color = "#ff4444";
        if (reconnectBtn) reconnectBtn.style.display = 'block';
        setLock(true);
    }
});

if (recalBtn) {
    recalBtn.onclick = () => {
        ipcRenderer.send('recalibrate-req');
    };
}

// [추가된 부분] 재연결 버튼 클릭 이벤트
if (reconnectBtn) {
    reconnectBtn.onclick = () => {
        statusMsg.innerText = "Searching...";
        statusSub.innerText = "Looking for controller...";
        statusMsg.style.color = "var(--text)";
        reconnectBtn.style.display = 'none';
        spinner.style.display = 'block';
        ipcRenderer.send('reconnect-req');
    };
}
let isDashActive = true;

// ==========================================
// 🟢 [신규] 홈 화면 / 기기 선택 라우팅 엔진
// ==========================================
// ==========================================
// 🟢 [신규] 홈 화면 / 기기 선택 라우팅 엔진
// ==========================================
let isHomeScreen = true;
let lastPadStatus = 'READY'; // 백그라운드 패드 상태 기억용

window.goHome = () => {
    isHomeScreen = true;
    document.getElementById('home-screen').style.display = 'flex';
    document.getElementById('main-workspace').style.display = 'none';
    document.getElementById('homeBtn').style.display = 'none';
    
    const overlay = document.getElementById('status-overlay');
    if(overlay) overlay.style.display = 'none';
    setLock(false);

    // 🟢 [추가/수정] 백엔드에 홈 화면 진입을 알려 자이로 연산과 통신을 즉시 끊어버립니다.
    if (typeof ipcRenderer !== 'undefined') {
        ipcRenderer.send('switch-mode', 'HOME');
        ipcRenderer.send('sync-tab', 'home'); // <--- 🟢 자물쇠를 확실하게 잠그는 열쇠!
    }
};

// 🟢 가상패드 해제 후 HOME 복귀 재시작 동안 홈 메뉴 오입력 원천 차단
ipcRenderer.on('home-relaunching', () => {
    const home = document.getElementById('home-screen');
    if (home) home.style.pointerEvents = 'none';

    const overlay = document.getElementById('status-overlay');
    const statusMsg = document.getElementById('status-msg');
    const statusSub = document.getElementById('status-sub');
    const spinner = document.getElementById('status-spinner');
    const reconnectBtn = document.getElementById('reconnectBtn');

    if (overlay) {
        overlay.style.display = 'flex';
        if (statusMsg) {
            statusMsg.innerText = "Returning to Home...";
            statusMsg.style.color = "var(--accent)";
        }
        if (statusSub) statusSub.innerText = "가상 패드를 안전하게 해제하는 중입니다...";
        if (spinner) spinner.style.display = 'none';
        if (reconnectBtn) reconnectBtn.style.display = 'none';
    }
    if (typeof setLock === 'function') setLock(true);
});

window.selectDevice = async (type) => {
    if (type === 'mouse') {
        const status = await ipcRenderer.invoke('get-dongle-status');
        
        if (!status.mouseConnected) {
            alert("⚠️ 마우스 동글(ANTARCTICA_MOUSE)이 연결되어 있지 않습니다.\n전용 하드웨어 동글을 연결한 후 다시 시도해주세요.");
            return; 
        }
    }
    // 🟢 VIRTUAL 모드는 동글 체크를 패스합니다! (소프트웨어 에뮬레이션)

    isHomeScreen = false;
    const loadingTime = (type === 'pad' || type === 'virtual') ? 5000 : (type === 'arcade' ? 1200 : 2000); 

    const splash = document.getElementById('app-splash-screen');
    if (splash) {
        const splashImg = splash.querySelector('img');
        if (splashImg) {
            splashImg.src = (type === 'mouse') ? 'loading2.png' : 'loading.png';
        }
        splash.style.display = 'flex';
        splash.style.opacity = '1';
    }

    setTimeout(() => {
        document.getElementById('home-screen').style.display = 'none';
        document.getElementById('main-workspace').style.display = 'flex';
        document.getElementById('homeBtn').style.display = 'block';

        if (type === 'pad' || type === 'virtual') {
            // 🟢 VIRTUAL 이면 'VIRTUAL', PAD면 'PAD'라는 신호를 백엔드로 쏩니다.
            ipcRenderer.send('switch-mode', type === 'virtual' ? 'VIRTUAL' : 'PAD');
            
            document.getElementById('n-dash').style.display = 'block';
            document.getElementById('n-adv').style.display = 'block';
            document.getElementById('n-haptic').style.display = 'block';
            document.getElementById('n-map').style.display = 'block';
            document.getElementById('n-mouse').style.display = 'none';
            document.getElementById('n-arcade').style.display = 'none';
            tab('dash');
            if (typeof window.reloadModeKeymap === 'function') window.reloadModeKeymap('PAD');
            
            // PAD 모드일 때만 동글 에러 체크 (VIRTUAL은 무시)
            if (type === 'pad' && lastPadStatus === 'DISCONNECTED') {
                const overlay = document.getElementById('status-overlay');
                if(overlay) {
                    overlay.style.display = 'flex';
                    document.getElementById('status-msg').innerText = "Controller Lost";
                    document.getElementById('status-msg').style.color = "#ff4444";
                    document.getElementById('status-sub').innerText = "Please reconnect your controller.";
                    document.getElementById('status-spinner').style.display = 'none';
                    if(document.getElementById('reconnectBtn')) document.getElementById('reconnectBtn').style.display = 'block';
                    setLock(true);
                }
            }
        } else if (type === 'mouse') {
            ipcRenderer.send('switch-mode', 'MOUSE');
            
            document.getElementById('n-dash').style.display = 'none';
            document.getElementById('n-adv').style.display = 'none';
            document.getElementById('n-haptic').style.display = 'none';
            document.getElementById('n-map').style.display = 'none';
            document.getElementById('n-arcade').style.display = 'none';
            document.getElementById('n-mouse').style.display = 'block';
            tab('mouse');
            
            const overlay = document.getElementById('status-overlay');
            if(overlay) overlay.style.display = 'none';
            setLock(false);
        } else if (type === 'arcade') {
            ipcRenderer.send('switch-mode', 'ARCADE');

            document.getElementById('n-dash').style.display = 'none';
            document.getElementById('n-adv').style.display = 'none';
            document.getElementById('n-haptic').style.display = 'none';
            document.getElementById('n-mouse').style.display = 'none';
            document.getElementById('n-arcade').style.display = 'block';
            document.getElementById('n-map').style.display = 'none';
            tab('arcade');
            if (typeof window.reloadModeKeymap === 'function') window.reloadModeKeymap('ARCADE');
            

            const overlay = document.getElementById('status-overlay');
            if (overlay) overlay.style.display = 'none';
            setLock(false);
        }

        
    }, 100);
    setTimeout(() => {
        if (splash) {
            splash.style.opacity = '0';
            setTimeout(() => { splash.style.display = 'none'; }, 500); 
        }
    }, loadingTime);
};
// [기존 코드 덮어쓰기] 탭 전환 로직
// [기존 코드 덮어쓰기] 탭 전환 로직
function tab(t) {
    isDashActive = (t === 'dash');

    // 🟢 [핵심 스위치] 메인 프로세스에 현재 탭을 알려서 자이로를 켜거나 잠급니다!
    if (typeof ipcRenderer !== 'undefined') {
        ipcRenderer.send('sync-tab', t);
    }

    // 화면 표시 제어
    if(document.getElementById('view-dash')) document.getElementById('view-dash').style.display = (t === 'dash') ? 'block' : 'none';
    if(document.getElementById('view-adv')) document.getElementById('view-adv').style.display = (t === 'adv') ? 'block' : 'none';
    if(document.getElementById('view-haptic')) document.getElementById('view-haptic').style.display = (t === 'haptic') ? 'block' : 'none';
    if(document.getElementById('view-map')) document.getElementById('view-map').style.display = (t === 'map') ? 'block' : 'none';
    if(document.getElementById('view-youtube')) document.getElementById('view-youtube').style.display = (t === 'youtube') ? 'block' : 'none';
    if(document.getElementById('view-mouse')) document.getElementById('view-mouse').style.display = (t === 'mouse') ? 'block' : 'none';
    if(document.getElementById('view-arcade')) document.getElementById('view-arcade').style.display = (t === 'arcade') ? 'block' : 'none';
        const targetCtrlCard = document.getElementById('target-controller-card');
    if (targetCtrlCard) {
        const gyroHalfWrap = document.getElementById('c-gyro-half-scale')?.closest('label');
        if (t === 'arcade') {
            const arcAnchor = document.getElementById('arcade-out-panel');
            if (arcAnchor) arcAnchor.insertAdjacentElement('afterend', targetCtrlCard);
            if (gyroHalfWrap) gyroHalfWrap.style.display = 'none';
        } else if (t === 'dash') {
            const dashAnchor = document.getElementById('vds4-panel');
            if (dashAnchor) dashAnchor.insertAdjacentElement('afterend', targetCtrlCard);
            if (gyroHalfWrap) gyroHalfWrap.style.display = 'flex';
        }
    }

    const isArcadeNav = document.getElementById('n-arcade')?.style.display === 'block';
    const padProfBar = document.getElementById('pad-unified-profile-bar');
    if (padProfBar) padProfBar.style.display = (!isArcadeNav && ['dash', 'adv', 'haptic', 'map'].includes(t)) ? 'flex' : 'none';

    const tabs = ['dash', 'adv', 'haptic', 'map', 'youtube', 'mouse', 'arcade'];
    tabs.forEach(tabName => {
        const btn = document.getElementById(`n-${tabName}`);
        if (btn) {
            if (tabName === t) {
                btn.classList.add('active');
                if(tabName === 'youtube') btn.style.color = '#ff4444'; 
            } else {
                btn.classList.remove('active');
                if(tabName === 'youtube') btn.style.color = '#ff4444'; 
            }
        }
    });
    
    // 🟢 [추가] 탭이 바뀔 때마다 SAVE 버튼 상태 다시 검사!
    if (typeof window.refreshSaveButtonState === 'function') {
        window.refreshSaveButtonState();
    }
}


let currentInputMag = 0;
let liveGyroAeSpd = 0;
let liveGyroFineSpd = 0;
let liveGyroPadSpd = 0;
let liveGyroAeBypass = false;
let gyroBypassHoldUntil = 0;
let lastGyroMoveTime = 0;

// 1. 수신부: 데이터만 받아두고 그리기를 예약합니다.
ipcRenderer.on('gyro-move', (e, d) => {
    latestGyroData = d;
    lastGyroMoveTime = performance.now();
    if (d.aeBypass) gyroBypassHoldUntil = lastGyroMoveTime + 250;
    
    if (!isRendering) {
        requestAnimationFrame(updateGyroUI);
        isRendering = true;
    }
});

// 2. 실행부: 모니터 주사율에 맞춰서 여유롭게 계산합니다.
function updateGyroUI() {
    currentInputMag = Math.sqrt(latestGyroData.x * latestGyroData.x + latestGyroData.y * latestGyroData.y);
    liveGyroAeSpd = latestGyroData.aeSpd || 0;
    liveGyroFineSpd = latestGyroData.fineSpd || 0;
    liveGyroPadSpd = latestGyroData.padSpd || 0;
    liveGyroAeBypass = !!latestGyroData.aeBypass;
    isRendering = false; 
}


// 1. 스틱 마우스 온/오프 이벤트
const usmInput = document.getElementById('i-usm');
if (usmInput) {
    usmInput.addEventListener('change', (e) => {
        ipcRenderer.send('update-config', {
            USE_STICK_MOUSE: e.target.checked
        });
        if (typeof updateStickPlaceholders === 'function') {
            updateStickPlaceholders(document.getElementById('i-out-mode')?.value || 'KEYMOUSE');
        }
    });
}

// 2. 스틱 사용 시 자이로 정지 이벤트
const sdgInput = document.getElementById('i-sdg');
if (sdgInput) {
    sdgInput.addEventListener('change', (e) => {
        const on = e.target.checked;
        ipcRenderer.send('update-config', {
            STICK_DISABLES_GYRO: on
        });
        ['i-sdg-th', 'v-sdg-th'].forEach(id => {
            const el = document.getElementById(id);
            if (!el) return;
            el.disabled = !on;
            el.style.opacity = on ? '1' : '0.35';
            el.style.pointerEvents = on ? 'auto' : 'none';
        });
    });
}
// [Antarctica 엔진 폴링 레이트 제어]
function setPolling(hz) {
    // 1. 화면 피드백 먼저 실행
    console.log(`Polling Rate 변경 요청: ${hz}Hz`);
    const polLabel = document.getElementById('currentPolling');
    if (polLabel) polLabel.innerText = `Match: ${hz}Hz`;
    updatePollingUI(hz);

    // 🟢 2. 가상 패드 변경과 완벽하게 동일한 "앱 전체 안전 재시작" 로직 호출!
    const overlay = document.getElementById('status-overlay');
    const statusMsg = document.getElementById('status-msg');
    const statusSub = document.getElementById('status-sub');
    const spinner = document.getElementById('status-spinner');
    const reconnectBtn = document.getElementById('reconnectBtn');

    if (overlay) {
        overlay.style.display = 'flex';
        statusMsg.innerText = "Applying Polling Rate...";
        statusSub.innerText = "안전한 통신 주파수 변경을 위해 시스템을 재시작합니다...";
        statusMsg.style.color = "var(--accent)";
        if (spinner) spinner.style.display = 'block';
        if (reconnectBtn) reconnectBtn.style.display = 'none';
        if (typeof setLock === 'function') setLock(true);
    }

    // 💥 핵심 픽스: 'update-config' (소프트 리부트) 대신 'update-config-and-relaunch' (하드 리부트) 사용!
    if (typeof ipcRenderer !== 'undefined') {
        ipcRenderer.send('update-config-and-relaunch', { POLLING_RATE: hz });
    }
}

function minimizeWindow() {
    ipcRenderer.send('minimize-window');
}

// ==========================================
// 🟢 [필터 UI 통합 매니저] AE 필터 전용 (구버전 찌꺼기 삭제)
// ==========================================
function updateFilterUI() {
    const fMode = document.getElementById('i-fmode');
    if (!fMode) return;
    
    const isAE = (fMode.value === 'AE');
    const isNativeDse = (document.getElementById('i-out-mode')?.value === 'DSE_VIRTUAL' &&
                         document.getElementById('i-dse-gyro-mode')?.value === 'NATIVE');
    const aeSliders = document.getElementById('ae-filter-sliders');
    const aeStab = document.getElementById('ae-stab-container');
    const aeJitter = document.getElementById('ae-jitter-container');
    const aeRumble = document.getElementById('ae-rumble-container');

    [aeSliders, aeStab].forEach(el => {
        if (!el) return;
        el.style.opacity = isAE ? '1' : '0.3';
        el.style.pointerEvents = isAE ? 'auto' : 'none';
        el.style.filter = isAE ? 'none' : 'grayscale(100%)';
    });

    [aeJitter, aeRumble].forEach(el => {
        if (!el) return;
        const subOn = isAE;
        el.style.opacity = subOn ? '1' : '0.3';
        el.style.pointerEvents = subOn ? 'auto' : 'none';
        el.style.filter = subOn ? 'none' : 'grayscale(100%)';
    });
}

// 드롭박스를 클릭해서 필터를 바꿀 때마다 실행
const fModeElement = document.getElementById('i-fmode');
if (fModeElement) {
    fModeElement.addEventListener('change', (e) => {
        if (typeof ipcRenderer !== 'undefined') {
            ipcRenderer.send('update-config', { FILTER_MODE: e.target.value });
        }
        updateFilterUI();
    });
}

// 앱이 처음 켜질 때 화면 상태 맞추기
setTimeout(updateFilterUI, 100);

// =======================================================
// (이 아래부터는 유저님이 올려주신 window.addEventListener 그대로 유지)

// =======================================================
// (이 아래부터는 유저님이 올려주신 window.addEventListener 그대로 유지)

// renderer.js 맨 아래에 이 내용을 그대로 붙여넣으세요.
window.addEventListener('DOMContentLoaded', () => {
    // 1. 초기 데이터 로드
    const initData = ipcRenderer.sendSync('get-init');
    const {
        CONFIG,
        CALIBRATION
    } = initData;

    // 2. [기존] UI 초기화 로직
    updatePollingUI(CONFIG.POLLING_RATE);
    if (document.getElementById('i-fmode')) {
        // 💥 [치명적 버그 픽스] fMode 변수가 없어서 앱 화면 세팅이 멈추던 에러 완벽 해결! (기본 AE ON)
        document.getElementById('i-fmode').value = CONFIG.FILTER_MODE || "AE";
        updateFilterUI();
    }


    // 3. [신규] AE 필터 값 대입
    const loadCal = (idI, idV, val) => {
        if(document.getElementById(idI)) document.getElementById(idI).value = val;
        if(document.getElementById(idV)) document.getElementById(idV).value = val;
    };
    
    loadCal('i-f-full', 'v-f-full', CALIBRATION.filterFull !== undefined ? CALIBRATION.filterFull : 0.32);
    loadCal('i-f-off', 'v-f-off', CALIBRATION.filterOff !== undefined ? CALIBRATION.filterOff : 0.64);
    loadCal('i-min-wt', 'v-min-wt', CALIBRATION.minWeight !== undefined ? CALIBRATION.minWeight : 0.06);
    loadCal('i-stab-pw', 'v-stab-pw', CALIBRATION.stabilizePower !== undefined ? CALIBRATION.stabilizePower : 0.875);

    // 👇👇 [Virtual DSE 자이로 출력 3단 모드] 실시간 무재부팅 전환 👇👇
    const dseGyroModeSelect = document.getElementById('i-dse-gyro-mode');
    const dseGyroModeDesc = document.getElementById('dse-gyro-mode-desc');
    const nativeAntiBox = document.getElementById('vds4-native-anti-box');

    const applyDseGyroModeUI = (mode) => {
        if (dseGyroModeDesc) {
                        if (mode === 'NATIVE') {
                dseGyroModeDesc.innerText = "* 자이로를 우스틱으로 변환하지 않고 진짜 듀얼센스의 16비트 센서로 다이렉트 전송합니다. (인게임 자이로 지원 게임 전용)";
            } else if (mode === 'MOUSE') {
                dseGyroModeDesc.innerText = "* 이동·버튼·어댑티브 트리거·햅틱은 가상 DSE로, 자이로 에임은 윈도우 1:1 마우스로 동시 출력합니다. (패드+마우스 동시 입력 지원 게임 전용)";
            } else if (mode === 'AE_MOUSE') {
                dseGyroModeDesc.innerText = "* 이동·버튼·어댑티브 트리거·햅틱은 가상 DSE로, 자이로 마우스·키매핑은 안타티카 하드웨어 동글로 동시 출력합니다.";
            } else {
                dseGyroModeDesc.innerText = "* 자이로를 8비트 우스틱으로 변환하여 모든 패드 지원 게임에서 사용합니다.";
            }

        }
        const currentOutMode = document.getElementById('i-out-mode')?.value || 'KEYMOUSE';
        if (typeof window.updateOutModeUI === 'function') {
            window.updateOutModeUI(currentOutMode);
        }
    };

    if (dseGyroModeSelect) {
        const initDseGyroMode = CONFIG.DSE_GYRO_MODE || (CONFIG.NATIVE_GYRO_PASSTHROUGH ? 'NATIVE' : 'STICK');
        dseGyroModeSelect.value = initDseGyroMode;
        applyDseGyroModeUI(initDseGyroMode);

        dseGyroModeSelect.addEventListener('change', (e) => {
            const newMode = e.target.value;
            ipcRenderer.send('update-config', {
                DSE_GYRO_MODE: newMode,
                NATIVE_GYRO_PASSTHROUGH: (newMode === 'NATIVE')
            });
            applyDseGyroModeUI(newMode);
        });
    }
    // 👆👆 여기까지 덮어쓰기 끝 👆👆

    // 5. [신규 추가] 햅틱 엔진 초기 체크박스 상태 반영
    const hEnable = document.getElementById('i-h-enable');
    if (hEnable) {
        hEnable.checked = CONFIG.HAPTIC_ENABLE || false;
    }
});
// ==========================================
// [신규 추가] 폴링레이트 UI 및 보정 오버레이 관련 함수
// ==========================================

// 1. 폴링레이트 버튼 UI 색상 동기화 함수
function updatePollingUI(currentHz) {
    if (!currentHz) return;

    const buttons = document.querySelectorAll('.polling-btn');
    buttons.forEach(btn => {
        btn.classList.remove('active'); // 모든 버튼 불 끄기

        // 버튼 글자에 설정값(예: 125)이 포함되어 있으면 불 켜기
        if (btn.innerText.includes(currentHz)) {
            btn.classList.add('active');
        }
    });
}

// 2. 메인 프로세스(main.js)에서 엔진 재시작 시 5초 보정 화면 띄우기
// 2. 메인 프로세스(main.js)에서 엔진 재시작 시 5초 보정 화면 띄우기
ipcRenderer.on('show-calibration-overlay', () => {
    // 🟢 [버그 완벽 해결] 홈 화면이거나 마우스 튜닝 탭에 있을 때는 오버레이(무한 로딩)를 강제로 차단합니다!
    if (isHomeScreen) return;
    const viewMouse = document.getElementById('view-mouse');
    if (viewMouse && viewMouse.style.display === 'block') return;

    const overlay = document.getElementById('status-overlay');
    const statusMsg = document.getElementById('status-msg');
    const statusSub = document.getElementById('status-sub');
    const spinner = document.getElementById('status-spinner');

    if (overlay) {
        overlay.style.display = 'flex';
        statusMsg.innerText = "5s Calibration...";
        statusSub.innerText = "Applying new settings..."; 
        statusMsg.style.color = "var(--accent)";
        if (spinner) spinner.style.display = 'block';
    }
});
// ==========================================
// [신규] Antarctica 매핑 UI & 레이어 엔진
// ==========================================

let currentProfile = 'NONE'; // 'ACTIVE' (리매핑 ON) | 'NONE' (Pass-through)
let mapData = { ACTIVE: [] };

window.captureActivePadKeymap = () => {
    const zones = captureZonesFromUI();
    return {
        enabled: (currentProfile === 'ACTIVE'),
        buttons: Array.isArray(mapData.ACTIVE) ? mapData.ACTIVE : [],
        sticks: zones.sticks,
        triggers: zones.triggers,
        touchpad: zones.touchpad
    };
};

window.applyPadKeymapToUI = (km) => {
    const safeKm = km || {};
    mapData.ACTIVE = Array.isArray(safeKm.buttons) ? JSON.parse(JSON.stringify(safeKm.buttons)) : [];
    const enabled = !!safeKm.enabled;
    currentProfile = enabled ? 'ACTIVE' : 'NONE';
    const cb = document.getElementById('i-pad-remap-enable');
    if (cb) cb.checked = enabled;
    applyZonesToUI(safeKm);
    updateStickPlaceholders(document.getElementById('i-out-mode')?.value || 'KEYMOUSE');
    if (typeof renderMappings === 'function') renderMappings();
    if (typeof updateCardVisuals === 'function') updateCardVisuals(currentProfile);
    if (typeof updateMasterButtonStatus === 'function') updateMasterButtonStatus();
};

function captureZonesFromUI() {
    return {
        sticks: {
            ls: {
                outVal: document.getElementById('i-ls-out')?.value,
                outKey: document.getElementById('v-ls-out-key')?.value,
                inVal: document.getElementById('i-ls-in')?.value,
                inKey: document.getElementById('v-ls-in-key')?.value,
                dzVal: document.getElementById('i-ls-dz')?.value,
                up: document.getElementById('v-ls-up')?.value,
                down: document.getElementById('v-ls-down')?.value,
                left: document.getElementById('v-ls-left')?.value,
                right: document.getElementById('v-ls-right')?.value,
                ul: document.getElementById('v-ls-ul')?.value,
                ur: document.getElementById('v-ls-ur')?.value,
                dl: document.getElementById('v-ls-dl')?.value,
                dr: document.getElementById('v-ls-dr')?.value
            },
            rs: {
                outVal: document.getElementById('i-rs-out')?.value,
                outKey: document.getElementById('v-rs-out-key')?.value,
                inVal: document.getElementById('i-rs-in')?.value,
                inKey: document.getElementById('v-rs-in-key')?.value,
                dzVal: document.getElementById('i-rs-dz')?.value,
                up: document.getElementById('v-rs-up')?.value,
                down: document.getElementById('v-rs-down')?.value,
                left: document.getElementById('v-rs-left')?.value,
                right: document.getElementById('v-rs-right')?.value,
                ul: document.getElementById('v-rs-ul')?.value,
                ur: document.getElementById('v-rs-ur')?.value,
                dl: document.getElementById('v-rs-dl')?.value,
                dr: document.getElementById('v-rs-dr')?.value
            }
        },
        triggers: {
            l2: {
                threshold: document.getElementById('i-l2-th')?.value,
                s1Key: document.getElementById('v-l2-s1-key')?.value,
                s2Key: document.getElementById('v-l2-s2-key')?.value
            },
            r2: {
                threshold: document.getElementById('i-r2-th')?.value,
                s1Key: document.getElementById('v-r2-s1-key')?.value,
                s2Key: document.getElementById('v-r2-s2-key')?.value
            }
        },
        touchpad: {
            lClick: document.getElementById('v-tp-lclick')?.value,
            rClick: document.getElementById('v-tp-rclick')?.value,
            up: document.getElementById('v-tp-up')?.value,
            down: document.getElementById('v-tp-down')?.value,
            left: document.getElementById('v-tp-left')?.value,
            right: document.getElementById('v-tp-right')?.value
        }
    };
}

function applyZonesToUI(store) {
    const setVal = (id, val, fallback = '') => {
        const el = document.getElementById(id);
        if (el) el.value = (val !== undefined && val !== null) ? val : fallback;
    };
    const ls = store.sticks?.ls || {};
    const rs = store.sticks?.rs || {};
    const l2 = store.triggers?.l2 || {};
    const r2 = store.triggers?.r2 || {};
    const tp = store.touchpad || {};

    setVal('i-ls-out', ls.outVal, 85); setVal('v-ls-out-key', ls.outKey);
    setVal('i-ls-in', ls.inVal, 35);   setVal('v-ls-in-key', ls.inKey);
    setVal('i-ls-dz', ls.dzVal, 10);
    setVal('v-ls-up', ls.up); setVal('v-ls-down', ls.down); setVal('v-ls-left', ls.left); setVal('v-ls-right', ls.right);
    setVal('v-ls-ul', ls.ul); setVal('v-ls-ur', ls.ur); setVal('v-ls-dl', ls.dl); setVal('v-ls-dr', ls.dr);

    setVal('i-rs-out', rs.outVal, 85); setVal('v-rs-out-key', rs.outKey);
    setVal('i-rs-in', rs.inVal, 35);   setVal('v-rs-in-key', rs.inKey);
    setVal('i-rs-dz', rs.dzVal, 10);
    setVal('v-rs-up', rs.up); setVal('v-rs-down', rs.down); setVal('v-rs-left', rs.left); setVal('v-rs-right', rs.right);
    setVal('v-rs-ul', rs.ul); setVal('v-rs-ur', rs.ur); setVal('v-rs-dl', rs.dl); setVal('v-rs-dr', rs.dr);

    setVal('i-l2-th', l2.threshold, 50); setVal('v-l2-s1-key', l2.s1Key); setVal('v-l2-s2-key', l2.s2Key);
    setVal('i-r2-th', r2.threshold, 50); setVal('v-r2-s1-key', r2.s1Key); setVal('v-r2-s2-key', r2.s2Key);

    setVal('v-tp-lclick', tp.lClick); setVal('v-tp-rclick', tp.rClick);
    setVal('v-tp-up', tp.up); setVal('v-tp-down', tp.down); setVal('v-tp-left', tp.left); setVal('v-tp-right', tp.right);
}

function saveCurrentModeSnapshot() {
    if (typeof ipcRenderer !== 'undefined' && typeof window.captureActivePadKeymap === 'function') {
        ipcRenderer.send('sync-pad-keymap', window.captureActivePadKeymap());
    }
}

window.switchMapModeStore = (outMode) => {
    updateStickPlaceholders(outMode);
};

function updateStickPlaceholders(outMode) {
    const isVirt = (outMode === 'DSE_VIRTUAL' || outMode === 'X360_VIRTUAL');
    const dseGyroMode = document.getElementById('i-dse-gyro-mode')?.value || 'STICK';
    const isDseMouseHybrid = (outMode === 'DSE_VIRTUAL' && (dseGyroMode === 'MOUSE' || dseGyroMode === 'AE_MOUSE'));

    const usmChecked = document.getElementById('i-usm')?.checked === true;
    const isStickMouseActive = (!isVirt || isDseMouseHybrid) && usmChecked;

    const lsDirIds = ['v-ls-up', 'v-ls-down', 'v-ls-left', 'v-ls-right'];
    const rsDirIds = ['v-rs-up', 'v-rs-down', 'v-rs-left', 'v-rs-right'];
    const ringIds  = ['v-ls-out-key', 'v-ls-in-key', 'v-rs-out-key', 'v-rs-in-key'];

    lsDirIds.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.placeholder = isVirt ? 'Analog' : 'Key...';
    });
    rsDirIds.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.placeholder = isStickMouseActive ? 'Mouse Stick' : (isVirt ? 'Analog' : 'Key...');
    });
    ringIds.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.placeholder = isVirt ? 'None' : 'Key...';
    });
}

// 어떤 줄이 패드 입력을 기다리고 있는지 추적하는 변수
let activePadTarget = null; 

// 매핑 UI 전체를 다시 그리는 함수 (React의 Render 역할)
function renderMappings() {
    const container = document.getElementById('mapping-list-container');
    if (!container) return;
    container.innerHTML = '';

    // 🟢 가상 패드 모드(NONE)이거나 프로필 배열이 없을 때 발생하는 TypeError 크래시 완벽 차단!
    if (currentProfile === 'NONE' || !Array.isArray(mapData[currentProfile])) {
        if (typeof updateMasterButtonStatus === 'function') {
            updateMasterButtonStatus();
        }
        return;
    }

    mapData[currentProfile].forEach((item, index) => {
        // 1. 부모(기본) 매핑 줄 추가
        container.appendChild(createRow(item, false, index));

        // 2. 모드가 'Layer Shift'일 경우 ㄴ자 하위 메뉴 렌더링
        if (item.mode === 'shift') {
            if(!item.children) item.children = [];
            
            // 하위 항목들 렌더링
            item.children.forEach((child, cIndex) => {
                container.appendChild(createRow(child, true, index, cIndex));
            });

            // [+ SUB MAPPING] 버튼 생성 (하단 삽입)
            const addSubDiv = document.createElement('div');
            addSubDiv.style.marginLeft = '30px'; // ㄴ자 라인에 맞춘 들여쓰기
            addSubDiv.style.marginTop = '-5px';
            addSubDiv.style.marginBottom = '15px';
            addSubDiv.innerHTML = `<button class="win-btn" style="color: var(--accent); border: 1px dashed var(--accent); padding: 4px 10px; font-size: 10px; border-radius: 4px;">+ ADD SUB MAPPING</button>`;
            
            addSubDiv.querySelector('button').onclick = () => {
                item.children.push({ padBtn: 'Press Pad', key: '', mode: 'normal' });
                renderMappings();
                syncToEngine();
            };
            container.appendChild(addSubDiv);
        } // <--- Layer Shift 괄호 닫힘
    }); // <--- forEach 반복문 닫힘

    // 🟢 [수정 완료] 괄호 밖으로 빼냈습니다! 매핑이 새로 그려질 때 무조건 상태를 검사합니다.
    if (typeof updateMasterButtonStatus === 'function') {
        updateMasterButtonStatus();
    }
}

// 개별 행(Row) HTML 생성 함수
// 개별 행(Row) HTML 생성 함수
function createRow(item, isSub, parentIdx, childIdx = null) {
    const row = document.createElement('div');
    row.className = isSub ? 'mapping-row sub-mapping-row' : 'mapping-row';

    // 🟢 [지능형 드롭다운 로직] 대시보드의 마스터 모드 상태를 읽어옵니다.
    const masterMode = document.getElementById('i-mode') ? document.getElementById('i-mode').value : 'ALWAYS_ON';
    
    let gyroOptions = '';
    
    // 1. 대시보드가 '토글 모드'일 때 (다중 토글키 우선 배치)
    if (masterMode === 'GYRO_TOGGLE') { 
    } 
    // 2. 대시보드 베이스가 'OFF'인 모드들 (터치패드 ON, 버튼 ON)
    else if (masterMode === 'GYRO_ON' || masterMode.startsWith('TOUCH_ON_')) { 
        gyroOptions += `<option value="gyro_on" ${item.mode==='gyro_on'?'selected':''}>Gyro ON (Hold)</option>`;
    } 
    // 3. 대시보드 베이스가 'ON'인 모드들 (ALWAYS ON, 버튼 OFF)
    else { 
        gyroOptions += `<option value="gyro_off" ${item.mode==='gyro_off'?'selected':''}>Gyro OFF (Hold)</option>`;
    }

    // 🟢 [UI 디테일] 자이로 제어 모드일 때는 키보드 입력칸과 화살표를 숨겨버립니다. (키보드를 누르는게 아니니까요!)
    const isGyroMode = item.mode && item.mode.startsWith('gyro_');
    const inputDisplay = isGyroMode ? 'visibility: hidden;' : '';

    row.innerHTML = `
        <button class="mapping-btn-pad" onclick="listenPadBtn(this, ${isSub}, ${parentIdx}, ${childIdx})">
            ${getTranslatedBtn(item.padBtn)} 
        </button>
        
        <span class="mapping-arrow" style="${inputDisplay}">→</span>
        
        <input type="text" class="mapping-input-key" placeholder="Click & Press Key..." value="${item.key}" readonly
               style="${inputDisplay}"
               onclick="this.placeholder='Listening...'; this.value=''; this.focus();"
               onkeydown="captureKey(event, ${isSub}, ${parentIdx}, ${childIdx})">
               
        <select class="mapping-mode-select" onchange="updateMapData(${isSub}, ${parentIdx}, ${childIdx}, 'mode', this.value)">
            <option value="normal" ${item.mode==='normal'?'selected':''}>Normal</option>
            <option value="hold" ${item.mode==='hold'?'selected':''}>Hold</option>
            <option value="release" ${item.mode==='release'?'selected':''}>Release (OUT)</option>
            <option value="toggle" ${item.mode==='toggle'?'selected':''}>Toggle</option>
            ${!isSub ? `<option value="shift" ${item.mode==='shift'?'selected':''}>Layer Shift</option>` : ''}
            <optgroup label="Gyro Override" style="color: var(--accent);">
                ${gyroOptions}
            </optgroup>
        </select>
        <button class="mapping-delete" onclick="deleteMapData(${isSub}, ${parentIdx}, ${childIdx})">❌</button>
    `;
    return row;
}

// --- 데이터 업데이트 및 이벤트 바인딩 전역 함수 ---

window.updateMapData = (isSub, pIdx, cIdx, key, val) => {
    if(isSub) mapData[currentProfile][pIdx].children[cIdx][key] = val;
    else mapData[currentProfile][pIdx][key] = val;
    renderMappings();
    syncToEngine();
};

window.deleteMapData = (isSub, pIdx, cIdx) => {
    if(isSub) mapData[currentProfile][pIdx].children.splice(cIdx, 1);
    else mapData[currentProfile].splice(pIdx, 1);
    renderMappings();
    syncToEngine();
};

window.captureKey = (e, isSub, pIdx, cIdx) => {
    e.preventDefault();
    const keyName = e.code; // 'Space', 'KeyW' 등 명확한 코드로 저장
    if(isSub) mapData[currentProfile][pIdx].children[cIdx].key = keyName;
    else mapData[currentProfile][pIdx].key = keyName;
    renderMappings(); 
    syncToEngine();
    // 키 입력 후 즉시 화면 갱신
};

// [신규] 패드 버튼 클릭 시 대기 상태 전환
window.listenPadBtn = (btnEl, isSub, pIdx, cIdx) => {
    btnEl.innerText = "Listening...";
    btnEl.style.color = "var(--accent)";
    btnEl.style.borderColor = "var(--accent)";
    activePadTarget = { isSub, pIdx, cIdx };
    
    // 🟢 [완벽 분리] 키매퍼 전용 문으로 보냅니다!
    ipcRenderer.send('start-mapping-keymapper'); 
};


// DOM 로드 시 초기 이벤트 연결
window.addEventListener('DOMContentLoaded', () => {
    const addBtn = document.getElementById('addMappingBtn');
    if(addBtn) {
        addBtn.onclick = () => {
            if (currentProfile === 'NONE') return;
            if (!Array.isArray(mapData[currentProfile])) mapData[currentProfile] = [];
            mapData[currentProfile].push({ padBtn: 'Press Pad', key: '', mode: 'normal' });
            renderMappings();
            syncToEngine();
        };
    }
});

// ==========================================
// [신규] 듀얼 스틱 3색 + 데드존 비주얼라이저
// ==========================================

// ==========================================
// 🟢 [신규] 듀얼 스틱 3색 + 데드존 + 라이브 비주얼라이저
// ==========================================
let liveSticks = { lx: 0, ly: 0, rx: 0, ry: 0 };

// main.js에서 보내는 실시간 스틱 좌표 수신
ipcRenderer.on('stick-move', (e, d) => {
    liveSticks = d;
});

// 범용 스틱 그리기 함수 (라이브 스틱 파라미터 추가)
function drawStickZone(canvasId, inSliderId, outSliderId, dzSliderId, stickX, stickY) {
    const canvas = document.getElementById(canvasId);
    const inSlider = document.getElementById(inSliderId);
    const outSlider = document.getElementById(outSliderId);
    const dzSlider = document.getElementById(dzSliderId);
    
    if (!canvas || !inSlider || !outSlider || !dzSlider) return;
        // 🟢 ARCADE 모드일 때 lsCanvas는 원형 3단 존 대신 아케이드 8방향 게이트로 교체 렌더링
    const isArcadeNav = document.getElementById('n-arcade')?.style.display === 'block';
    if (isArcadeNav && canvasId === 'lsCanvas') {
        const ctx = canvas.getContext('2d');
        const w = canvas.width, h = canvas.height;
        const cx = w / 2, cy = h / 2, maxR = (w / 2) - 4;
        const isDisabled = currentProfile === 'NONE';

        const shape = document.getElementById('i-arc-shape')?.value || 'SQUARE';
        const dzPct = Math.max(10, Math.min(85, parseFloat(document.getElementById('i-arc-dz')?.value || '35') || 35));
        const diagDeg = Math.max(15, Math.min(65, parseFloat(document.getElementById('i-arc-diag')?.value || '45') || 45));
        const cardHalf = (90 - diagDeg) / 2;
        const onR = maxR * (dzPct / 100);

        ctx.clearRect(0, 0, w, h);
        ctx.beginPath(); ctx.arc(cx, cy, maxR, 0, Math.PI * 2);
        ctx.fillStyle = '#181818'; ctx.fill();
        ctx.strokeStyle = isDisabled ? '#333' : '#555'; ctx.lineWidth = 1.2; ctx.stroke();

        // 대각선 경계선 (CROSS 제외)
        if (shape !== 'CROSS') {
            ctx.strokeStyle = isDisabled ? 'rgba(120,120,120,0.2)' : 'rgba(255, 204, 0, 0.35)';
            ctx.lineWidth = 1;
            const bounds = [cardHalf, 90 - cardHalf, 90 + cardHalf, 180 - cardHalf, -(180 - cardHalf), -(90 + cardHalf), -(90 - cardHalf), -cardHalf];
            bounds.forEach(deg => {
                const rad = deg * (Math.PI / 180);
                ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(rad) * maxR, cy + Math.sin(rad) * maxR); ctx.stroke();
            });
        }

        // 데드존 모형
        ctx.beginPath();
        if (shape === 'CIRCLE') ctx.arc(cx, cy, onR, 0, Math.PI * 2);
        else if (shape === 'SQUARE') ctx.rect(cx - onR, cy - onR, onR * 2, onR * 2);
        else if (shape === 'OCTAGON') {
            const k = onR * (Math.SQRT2 - 1);
            ctx.moveTo(cx - k, cy - onR); ctx.lineTo(cx + k, cy - onR); ctx.lineTo(cx + onR, cy - k); ctx.lineTo(cx + onR, cy + k);
            ctx.lineTo(cx + k, cy + onR); ctx.lineTo(cx - k, cy + onR); ctx.lineTo(cx - onR, cy + k); ctx.lineTo(cx - onR, cy - k); ctx.closePath();
        } else {
            ctx.moveTo(cx - onR, 4); ctx.lineTo(cx - onR, h - 4);
            ctx.moveTo(cx + onR, 4); ctx.lineTo(cx + onR, h - 4);
            ctx.moveTo(4, cy - onR); ctx.lineTo(w - 4, cy - onR);
            ctx.moveTo(4, cy + onR); ctx.lineTo(w - 4, cy + onR);
        }
        if (shape !== 'CROSS') {
            ctx.fillStyle = isDisabled ? 'rgba(80,80,80,0.2)' : 'rgba(255, 85, 85, 0.25)';
            ctx.fill();
        }
        ctx.strokeStyle = isDisabled ? '#555' : '#ff5555'; ctx.lineWidth = 1.5; ctx.stroke();

        // 실시간 스틱 위치
        if (!isDisabled) {
            const nx = Math.max(-1, Math.min(1, stickX / 32767));
            const ny = Math.max(-1, Math.min(1, stickY / 32767));
            const isActive = (liveSticks.arcDirX || 0) !== 0 || (liveSticks.arcDirY || 0) !== 0;
            ctx.beginPath(); ctx.arc(cx + nx * maxR, cy + ny * maxR, 5, 0, Math.PI * 2);
            ctx.fillStyle = isActive ? '#a3ff12' : '#aaa'; ctx.fill();
            ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2; ctx.stroke();
        }
        return;
    }


    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    const cx = w / 2;
    const cy = h / 2;
    const maxRadius = (w / 2) - 2; 

    let dzVal = parseInt(dzSlider.value);
    let inVal = parseInt(inSlider.value);
    let outVal = parseInt(outSlider.value);

    // 슬라이더 꼬임 방지
    if (dzVal >= inVal) { dzVal = inVal - 1; dzSlider.value = dzVal; }
    if (inVal >= outVal) { inVal = outVal - 1; inSlider.value = inVal; }

    ctx.clearRect(0, 0, w, h);

    const isDisabled = currentProfile === 'NONE';
    const colorOutFill = isDisabled ? 'rgba(100, 100, 100, 0.1)' : 'rgba(163, 255, 18, 0.3)';
    const colorOutStroke = isDisabled ? 'rgba(100, 100, 100, 0.4)' : 'rgba(163, 255, 18, 0.8)';
    const colorInFill = isDisabled ? 'rgba(150, 150, 150, 0.15)' : 'rgba(255, 204, 0, 0.4)';
    const colorInStroke = isDisabled ? 'rgba(150, 150, 150, 0.4)' : 'rgba(255, 204, 0, 0.8)';
    const colorDzFill = isDisabled ? 'rgba(80, 80, 80, 0.3)' : 'rgba(255, 68, 68, 0.6)';
    const colorDzStroke = isDisabled ? 'rgba(80, 80, 80, 0.5)' : 'rgba(255, 68, 68, 0.9)';

    // 1. 전체 배경 원
    ctx.beginPath(); ctx.arc(cx, cy, maxRadius, 0, Math.PI * 2);
    ctx.fillStyle = '#222'; ctx.fill();
    ctx.strokeStyle = '#444'; ctx.lineWidth = 1; ctx.stroke();

    // 2. 아웃 존
    ctx.beginPath(); ctx.arc(cx, cy, maxRadius, 0, Math.PI * 2);
    ctx.arc(cx, cy, maxRadius * (outVal / 100), 0, Math.PI * 2, true);
    ctx.fillStyle = colorOutFill; ctx.fill();
    ctx.beginPath(); ctx.arc(cx, cy, maxRadius * (outVal / 100), 0, Math.PI * 2);
    ctx.strokeStyle = colorOutStroke; ctx.lineWidth = 1.5; ctx.stroke();

    // 3. 이너 존
    ctx.beginPath(); ctx.arc(cx, cy, maxRadius * (inVal / 100), 0, Math.PI * 2);
    ctx.fillStyle = colorInFill; ctx.fill();
    ctx.beginPath(); ctx.arc(cx, cy, maxRadius * (inVal / 100), 0, Math.PI * 2);
    ctx.strokeStyle = colorInStroke; ctx.lineWidth = 1.5; ctx.stroke();

    // 4. 데드존
    ctx.beginPath(); ctx.arc(cx, cy, maxRadius * (dzVal / 100), 0, Math.PI * 2);
    ctx.fillStyle = colorDzFill; ctx.fill();
    ctx.beginPath(); ctx.arc(cx, cy, maxRadius * (dzVal / 100), 0, Math.PI * 2);
    ctx.strokeStyle = colorDzStroke; ctx.lineWidth = 1.5; ctx.stroke();

    // 5. 십자 가이드 (LS / RS 8-Way Gate 활성 시 대각선 경계선 & 게이트 모형 오버레이)
    const pfx8 = (canvasId === 'lsCanvas') ? 'ls' : 'rs';
    const ls8Shape = document.getElementById(`i-${pfx8}-8way-shape`)?.value || 'OFF';
    if (ls8Shape !== 'OFF' && !isDisabled) {
        if (ls8Shape !== 'CROSS') {
            const dDeg = Math.max(15, Math.min(65, parseFloat(document.getElementById(`i-${pfx8}-8way-diag`)?.value || '45') || 45));
            const cHalf = (90 - dDeg) / 2;
            ctx.strokeStyle = 'rgba(255, 204, 0, 0.4)';
            ctx.lineWidth = 1;
            [cHalf, 90 - cHalf, 90 + cHalf, 180 - cHalf, -(180 - cHalf), -(90 + cHalf), -(90 - cHalf), -cHalf].forEach(deg => {
                const rad = deg * (Math.PI / 180);
                ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(rad) * maxRadius, cy + Math.sin(rad) * maxRadius); ctx.stroke();
            });
        }
        const gR = maxRadius * (dzVal / 100);
        ctx.beginPath();
        if (ls8Shape === 'SQUARE') ctx.rect(cx - gR, cy - gR, gR * 2, gR * 2);
        else if (ls8Shape === 'OCTAGON') {
            const k = gR * (Math.SQRT2 - 1);
            ctx.moveTo(cx - k, cy - gR); ctx.lineTo(cx + k, cy - gR); ctx.lineTo(cx + gR, cy - k); ctx.lineTo(cx + gR, cy + k);
            ctx.lineTo(cx + k, cy + gR); ctx.lineTo(cx - k, cy + gR); ctx.lineTo(cx - gR, cy + k); ctx.lineTo(cx - gR, cy - k); ctx.closePath();
        } else if (ls8Shape === 'CROSS') {
            ctx.moveTo(cx - gR, 2); ctx.lineTo(cx - gR, h - 2);
            ctx.moveTo(cx + gR, 2); ctx.lineTo(cx + gR, h - 2);
            ctx.moveTo(2, cy - gR); ctx.lineTo(w - 2, cy - gR);
            ctx.moveTo(2, cy + gR); ctx.lineTo(w - 2, cy + gR);
        }
        if (ls8Shape !== 'CIRCLE') {
            ctx.strokeStyle = '#ffcc00'; ctx.lineWidth = 1.5; ctx.stroke();
        }
    } else {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.15)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(cx, 0); ctx.lineTo(cx, h); ctx.moveTo(0, cy); ctx.lineTo(w, cy); ctx.stroke();
    }

    // 🌟 6. 라이브 스틱 위치 (회색 원형) 🌟
    if (!isDisabled) {
        const normX = stickX / 32767;
        const normY = stickY / 32767;
        // 값 제한을 걸어 원 밖으로 점이 튀어나가지 않게 막음
        const dist = Math.sqrt(normX*normX + normY*normY);
        let finalX = normX, finalY = normY;
        if(dist > 1.0) { finalX = normX/dist; finalY = normY/dist; }
        
        const dotX = cx + (finalX * maxRadius);
        const dotY = cy + (finalY * maxRadius);
        
        ctx.beginPath();
        ctx.arc(dotX, dotY, 6, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(120, 120, 120, 0.9)'; // 진한 회색 (디자인 요구사항)
        ctx.fill();
        ctx.strokeStyle = '#ffffff'; // 하얀색 얇은 테두리
        ctx.lineWidth = 1.5;
        ctx.stroke();
    }
}

// 순수 렌더링용 래퍼 (무한 루프용)
function renderAllStickZones() {
    drawStickZone('lsCanvas', 'i-ls-in', 'i-ls-out', 'i-ls-dz', liveSticks.lx, liveSticks.ly);
    drawStickZone('rsCanvas', 'i-rs-in', 'i-rs-out', 'i-rs-dz', liveSticks.rx, liveSticks.ry);
}

// 🟢 [핵심] 스틱 렌더링 애니메이션 60fps 무한 루프
function animateSticks() {
    const mapDisplay = document.getElementById('view-map') ? document.getElementById('view-map').style.display : 'none';
    // 매핑 탭 화면이 켜져있을 때만 렌더링하여 자원 절약!
    if (mapDisplay === 'block') { 
        renderAllStickZones();
    }
    requestAnimationFrame(animateSticks);
}

// 기존 슬라이더가 변경되었을 때 엔진에 저장명령을 내리기 위한 함수
function updateAllStickZones() {
    syncToEngine();
}

// 슬라이더 이벤트 연결
['i-ls-in', 'i-ls-out', 'i-ls-dz', 'i-rs-in', 'i-rs-out', 'i-rs-dz'].forEach(id => {
    const slider = document.getElementById(id);
    if (slider) slider.addEventListener('input', updateAllStickZones);
});

// 초기 로딩 시 애니메이션 루프 가동
window.addEventListener('DOMContentLoaded', () => {
    animateSticks();
});

// ==========================================
// [신규 통합] 시각적 가상 키보드 (Virtual Keyboard) 엔진
// ==========================================

let activeVKTarget = null;
let activeVKParams = null;

// 1. 모든 매핑 입력칸 클릭 가로채기 (모달 띄우기)
document.addEventListener('click', (e) => {
    if (e.target && e.target.classList.contains('mapping-input-key')) {
        e.preventDefault();
        
        // 깜빡이는 커서 포커스를 즉시 날려버려서 기존 HTML의 onkeydown 속성이 작동하지 않게 막음
        setTimeout(() => e.target.blur(), 10);
        
        activeVKTarget = e.target;

        const dseSec = document.getElementById('vk-pad-dse-section');
        const x360Sec = document.getElementById('vk-pad-x360-section');
        
        if (e.target.dataset && (e.target.dataset.arcDir || e.target.dataset.arcBtn !== undefined)) {
            const curArcOut = document.getElementById('i-arcade-out-mode')?.value || 'KEYMOUSE';
            if (dseSec) dseSec.style.display = (curArcOut === 'DSE_VIRTUAL') ? 'block' : 'none';
            if (x360Sec) x360Sec.style.display = (curArcOut === 'X360_VIRTUAL') ? 'block' : 'none';
            activeVKParams = e.target.dataset.arcDir
                ? { type: 'arcDir', dir: e.target.dataset.arcDir }
                : { type: 'arcBtn', idx: parseInt(e.target.dataset.arcBtn, 10) };
            document.getElementById('vk-modal').style.display = 'flex';
            return;
        }


        // 🟢 마우스 리매핑 입력칸 우선 판별 (가상 패드 섹션 무조건 숨김)
        if (e.target.dataset && e.target.dataset.mMap === '1') {
            if (dseSec) dseSec.style.display = 'none';
            if (x360Sec) x360Sec.style.display = 'none';
            activeVKParams = {
                type: 'mouseMap',
                isSub: e.target.dataset.sub === '1',
                pIdx: parseInt(e.target.dataset.pidx, 10),
                cIdx: e.target.dataset.cidx === '' ? null : parseInt(e.target.dataset.cidx, 10)
            };
            document.getElementById('vk-modal').style.display = 'flex';
            return;
        }

        // 🟢 현재 출력 모드에 맞는 가상 패드 출력 섹션만 노출 (KBM 모드는 완전 숨김)
        const isArcadeNav = document.getElementById('n-arcade')?.style.display === 'block';
        const curOutMode = isArcadeNav
            ? (document.getElementById('i-arcade-out-mode')?.value || 'KEYMOUSE')
            : (document.getElementById('i-out-mode')?.value || 'KEYMOUSE');
        if (dseSec) dseSec.style.display = (curOutMode === 'DSE_VIRTUAL') ? 'block' : 'none';
        if (x360Sec) x360Sec.style.display = (curOutMode === 'X360_VIRTUAL') ? 'block' : 'none';
        
        // 🟢 data-stick-id 우선 판별 (onkeydown 미정의 함수 에러 차단)
        if (e.target.dataset && e.target.dataset.stickId) {
            activeVKParams = { type: 'stick', id: e.target.dataset.stickId };
        } else {
            const funcStr = e.target.getAttribute('onkeydown');
            if (funcStr && funcStr.includes('captureKey')) {
                // 상단 버튼 매핑 배열의 경우
                const match = funcStr.match(/captureKey\(event,\s*(true|false),\s*(\d+),\s*(null|\d+)\)/);
                if (match) {
                    activeVKParams = {
                        type: 'map',
                        isSub: match[1] === 'true',
                        pIdx: parseInt(match[2]),
                        cIdx: match[3] === 'null' ? null : parseInt(match[3])
                    };
                }
            }
        }
        
        // 가상 키보드 모달 오픈!
        document.getElementById('vk-modal').style.display = 'flex';
    }
});

// 2. 가상 키보드에서 (또는 물리 키보드로) 키 선택 시 적용
window.selectVK = (keyCode) => {
    if (!activeVKTarget) return;

    // Delete를 누르면 빈칸으로 지워버림
    const keyName = keyCode === 'Delete' ? '' : keyCode;
    
    // UI 입력칸 업데이트
    activeVKTarget.value = keyName;
    activeVKTarget.placeholder = 'Key...';
    updateStickPlaceholders(document.getElementById('i-out-mode')?.value || 'KEYMOUSE');

    if (activeVKParams) {
        if (activeVKParams.type === 'stick') {
            // 스틱/트리거는 화면 값만 바뀌면 알아서 긁어감
            syncToEngine();
        } else if (activeVKParams.type === 'map') {
            // 상단 버튼은 배열 데이터를 직접 수정해줘야 함
            if (activeVKParams.isSub) {
                mapData[currentProfile][activeVKParams.pIdx].children[activeVKParams.cIdx].key = keyName;
            } else {
                mapData[currentProfile][activeVKParams.pIdx].key = keyName;
            }
            renderMappings();
            syncToEngine();
        } else if (activeVKParams.type === 'mouseMap') {
            if (typeof window.applyMouseVKKey === 'function') {
                window.applyMouseVKKey(activeVKParams.isSub, activeVKParams.pIdx, activeVKParams.cIdx, keyName);
            }
        } else if (activeVKParams.type === 'arcDir' || activeVKParams.type === 'arcBtn') {
            if (typeof window.applyArcVKKey === 'function') window.applyArcVKKey(activeVKParams, keyName);
        }

        
    }
    
    closeVK(); // 처리 완료 후 모달 닫기
};

// 3. 모달 닫기 창
window.closeVK = () => {
    const modal = document.getElementById('vk-modal');
    if (modal) modal.style.display = 'none';
    updateStickPlaceholders(document.getElementById('i-out-mode')?.value || 'KEYMOUSE');
    activeVKTarget = null;
    activeVKParams = null;
};

// 4. 모달이 열려있을 때 찐짜 '물리 키보드'를 누르면 바로 인식되게 하는 마법!
document.addEventListener('keydown', (e) => {
    const modal = document.getElementById('vk-modal');
    // 모달이 열려있을 때만 키보드 신호를 훔쳐옴
    if (modal && modal.style.display === 'flex') {
        e.preventDefault();
        e.stopPropagation();
        selectVK(e.code); // 물리 키보드로 누른 것도 그대로 화면 버튼 누른 것처럼 처리!
    }
});
// ==========================================
// [신규] 프로필 스왑 및 매핑 비활성화(NONE) 제어
// ==========================================

const padRemapEnableCb = document.getElementById('i-pad-remap-enable');
if (padRemapEnableCb) {
    padRemapEnableCb.addEventListener('change', (e) => {
        currentProfile = e.target.checked ? 'ACTIVE' : 'NONE';
        if (currentProfile !== 'NONE') {
            if (!Array.isArray(mapData.ACTIVE)) mapData.ACTIVE = [];
            renderMappings();
        } else if (typeof updateMasterButtonStatus === 'function') {
            updateMasterButtonStatus();
        }
        updateCardVisuals(currentProfile);
        if (typeof ipcRenderer !== 'undefined' && typeof window.captureActivePadKeymap === 'function') {
            ipcRenderer.send('sync-pad-keymap', window.captureActivePadKeymap());
        }
    });
}

// ==========================================
// [신규] 트리거 2단계 비주얼 바 업데이트
// ==========================================

function updateTriggerBars() {
    const l2Th = document.getElementById('i-l2-th');
    const r2Th = document.getElementById('i-r2-th');
    syncToEngine();

    if (l2Th) {
        const val = l2Th.value;
        document.getElementById('v-l2-th-text').innerText = `Threshold: ${val}%`;
        document.getElementById('bar-l2-s1').style.width = `${val}%`;
        document.getElementById('bar-l2-s2').style.width = `${100 - val}%`;
    }
    if (r2Th) {
        const val = r2Th.value;
        document.getElementById('v-r2-th-text').innerText = `Threshold: ${val}%`;
        document.getElementById('bar-r2-s1').style.width = `${val}%`;
        document.getElementById('bar-r2-s2').style.width = `${100 - val}%`;
    }
}

// 이벤트 리스너 연결
const l2Slider = document.getElementById('i-l2-th');
const r2Slider = document.getElementById('i-r2-th');
if (l2Slider) l2Slider.addEventListener('input', updateTriggerBars);
if (r2Slider) r2Slider.addEventListener('input', updateTriggerBars);

// 초기 1회 실행
window.addEventListener('DOMContentLoaded', updateTriggerBars);

// ==========================================
// [신규] 실시간 엔진 동기화 (Live Sync Auto-Apply)
// ==========================================

window.syncToEngine = () => {
    if (typeof ipcRenderer === 'undefined') return;

    // 패드 원본 모드일 경우 빈 데이터를 보내 엔진의 매핑 개입을 차단합니다.
    if (currentProfile === 'NONE') {
        ipcRenderer.send('live-apply', { isDisabled: true });
        return;
    }

    // 1. 화면의 모든 설정값을 하나의 JSON 객체로 예쁘게 긁어모읍니다.
    const liveConfig = {
        isDisabled: false,
        profile: currentProfile,
        
        // 상단 기본 버튼 & 레이어 쉬프트 데이터
        buttons: mapData[currentProfile] || [], 
        
        // 아날로그 스틱 데이터
        sticks: captureZonesFromUI().sticks,
        
        // 트리거 데이터
        triggers: {
            l2: {
                threshold: document.getElementById('i-l2-th')?.value,
                s1Key: document.getElementById('v-l2-s1-key')?.value,
                s2Key: document.getElementById('v-l2-s2-key')?.value,
            },
            r2: {
                threshold: document.getElementById('i-r2-th')?.value,
                s1Key: document.getElementById('v-r2-s1-key')?.value,
                s2Key: document.getElementById('v-r2-s2-key')?.value,
            }
        },
        
        // 터치패드 데이터
        touchpad: {
            lClick: document.getElementById('v-tp-lclick')?.value,
            rClick: document.getElementById('v-tp-rclick')?.value,
            up: document.getElementById('v-tp-up')?.value,
            down: document.getElementById('v-tp-down')?.value,
            left: document.getElementById('v-tp-left')?.value,
            right: document.getElementById('v-tp-right')?.value,
        }
    };

    // 2. main.js의 백엔드 엔진으로 실시간 발사! (이제 main.js가 이걸 받아서 키보드 신호를 쏘게 됩니다)
    ipcRenderer.send('live-apply', liveConfig);
    if (typeof window.captureActivePadKeymap === 'function') {
        ipcRenderer.send('sync-pad-keymap', window.captureActivePadKeymap());
    }
};

const saveBtn = document.getElementById('saveBtn');

if (saveBtn) {
    saveBtn.addEventListener('click', () => {
        if (typeof ipcRenderer === 'undefined') {
            console.warn("일렉트론 환경이 아닙니다. 저장을 건너뜁니다.");
            return;
        }

        const viewMouse = document.getElementById('view-mouse');
        const isMouseTabActive = viewMouse && viewMouse.style.display === 'block';

        // 🟢 [철벽 방어] 마우스 탭인데 마우스 동글이 빠져있으면 세이브 차단
        if (isMouseTabActive && window.currentDongleState && !window.currentDongleState.mouseConnected) {
            alert("⚠️ 마우스 동글(ANTARCTICA_MOUSE)이 인식되지 않아 저장이 차단되었습니다.");
            return;
        }

        // 🟢 마우스 현재 프로필 최신 스냅샷 반영
        const mouseSaveExtra = (typeof window.getMouseProfileSavePayload === 'function')
            ? window.getMouseProfileSavePayload()
            : {};

        // 1. 현재 화면의 모든 매핑/설정 데이터 수집 (게임패드 통합 프로필 키맵 포함)
        saveCurrentModeSnapshot();
        const fullConfigToSave = {
            ...mouseSaveExtra,
            _activePadKeymap: (document.getElementById('view-arcade')?.style.display === 'block')
                ? arcadeKeymap
                : ((typeof window.captureActivePadKeymap === 'function') ? window.captureActivePadKeymap() : null),
            sticks: captureZonesFromUI().sticks,
            triggers: {
                l2: {
                    threshold: document.getElementById('i-l2-th')?.value,
                    s1Key: document.getElementById('v-l2-s1-key')?.value,
                    s2Key: document.getElementById('v-l2-s2-key')?.value,
                },
                r2: {
                    threshold: document.getElementById('i-r2-th')?.value,
                    s1Key: document.getElementById('v-r2-s1-key')?.value,
                    s2Key: document.getElementById('v-r2-s2-key')?.value,
                }
            },
            touchpad: {
                lClick: document.getElementById('v-tp-lclick')?.value,
                rClick: document.getElementById('v-tp-rclick')?.value,
                up: document.getElementById('v-tp-up')?.value,
                down: document.getElementById('v-tp-down')?.value,
                left: document.getElementById('v-tp-left')?.value,
                right: document.getElementById('v-tp-right')?.value,
            }
        };

        // 2. main.js로 데이터 전송
        ipcRenderer.send('save-config', fullConfigToSave);
        
        // ========================================================
        // 🟢 [완벽 분리 1] AIMHUB MOUSE 탭: 2350 하드웨어 동글 EEPROM 플래시 전용 시퀀스
        // ========================================================
        if (isMouseTabActive) {
            const overlay = document.getElementById('status-overlay');
            const statusMsg = document.getElementById('status-msg');
            const statusSub = document.getElementById('status-sub');
            const spinner = document.getElementById('status-spinner');
            const reconnectBtn = document.getElementById('reconnectBtn');

            if (overlay) {
                overlay.style.display = 'flex';
                if (statusMsg) {
                    statusMsg.innerText = "SAVING TO DONGLE...";
                    statusMsg.style.color = "var(--accent)";
                }
                if (statusSub) statusSub.innerText = "하드웨어 영구 저장 및 재인식 중... (잠시만 기다려주세요)";
                if (spinner) spinner.style.display = 'block';
                if (reconnectBtn) reconnectBtn.style.display = 'none';
                if (typeof setLock === 'function') setLock(true);
            }

            const originalText = saveBtn.innerText;
            saveBtn.innerText = "SAVING...";
            saveBtn.style.color = "var(--accent)"; 
            
            setTimeout(() => {
                saveBtn.innerText = originalText;
                saveBtn.style.color = ""; 

                console.log("🔄 에임허브 동글 세이브 완료 & 재스캔 실행!");
                ipcRenderer.send('reconnect-dongle');

                setTimeout(() => {
                    if (overlay) overlay.style.display = 'none';
                    if (typeof setLock === 'function') setLock(false);
                    console.log("✅ 마우스 세이브 및 스캔 복구 완료");
                }, 3000);
            }, 3500);
        } 
        // ========================================================
        // 🟢 [완벽 분리 2] 자이로 게임패드 탭: 오버레이 없이 즉시 산뜻하게 저장 완료!
        // ========================================================
        else {
            const originalText = saveBtn.innerText;
            saveBtn.innerText = "SAVING...";
            saveBtn.style.color = "var(--accent)";
            saveBtn.disabled = true;

            setTimeout(() => {
                saveBtn.innerText = "SAVED!";
                saveBtn.style.color = "#a3ff12";

                setTimeout(() => {
                    saveBtn.innerText = originalText;
                    saveBtn.style.color = "";
                    saveBtn.disabled = false;
                }, 800);
            }, 300);
        }
    });
}

// [함수 추가] 카드들의 시각적 비활성화를 일괄 제어하는 공용 함수
function updateCardVisuals(profile) {
    const isNone = (profile === 'NONE');
    
    // 대상 ID 목록
    const targetIds = [
        'mapping-card',
        'stick-zone-card',
        'trigger-zone-card',
        'touchpad-zone-card'
    ];

    targetIds.forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            if (isNone) {
                el.classList.add('card-disabled-mode'); // CSS 클래스 주입
            } else {
                el.classList.remove('card-disabled-mode');
            }
        }
    });

    if (typeof updateAllStickZones === 'function') updateAllStickZones();
    if (typeof updateTriggerBars === 'function') updateTriggerBars();
}

window.addEventListener('DOMContentLoaded', async () => {
    const profileSelect = document.getElementById('profile-select');

    if (typeof ipcRenderer !== 'undefined') {
        const savedConfig = await ipcRenderer.invoke('load-config'); 
        
        if (savedConfig) {
            console.log("✅ 저장된 설정을 불러옵니다:", savedConfig); 

            // 1. 게임패드 6슬롯 통합 프로필 바 & 활성 프로필 키맵 복구
            const padProfSel = document.getElementById('pad-profile-select');
            const activePadId = savedConfig.PAD_ACTIVE_PROFILE || 'P1';
            if (padProfSel && savedConfig.PAD_PROFILES) {
                ['P1', 'P2', 'P3', 'P4', 'P5', 'P6'].forEach((id, idx) => {
                    const opt = padProfSel.querySelector(`option[value="${id}"]`);
                    const pName = savedConfig.PAD_PROFILES[id]?.name || `Profile ${idx + 1}`;
                    if (opt) opt.text = `${idx + 1}. ${pName}`;
                });
                padProfSel.value = activePadId;
            }
            const activeSlot = savedConfig.PAD_PROFILES?.[activePadId];
            if (typeof window.applyPadKeymapToUI === 'function') {
                window.applyPadKeymapToUI(activeSlot?.keymap || null);
            }

            if (typeof updateAllStickZones === 'function') updateAllStickZones();
            if (typeof updateTriggerBars === 'function') updateTriggerBars();
            
            // 👇👇 [신규 추가] 앱이 재시작되었을 때 홈 화면을 건너뛰고 대시보드로 자동 진입! 👇👇
            if (savedConfig.BOOT_INTO_ARCADE) {
                ipcRenderer.send('update-config', { BOOT_INTO_ARCADE: false });
                setTimeout(() => {
                    if (typeof window.selectDevice === 'function') window.selectDevice('arcade');
                }, 300);
            } else if (savedConfig.BOOT_INTO_DASHBOARD) {
                ipcRenderer.send('update-config', { BOOT_INTO_DASHBOARD: false }); 
                
                setTimeout(() => {
                    const outMode = savedConfig.OUTPUT_MODE || 'KEYMOUSE';
                    const isVirt = (outMode === 'DSE_VIRTUAL' || outMode === 'X360_VIRTUAL');
                    
                    if (typeof window.selectDevice === 'function') {
                        window.selectDevice(isVirt ? 'virtual' : 'pad'); 
                    }
                }, 300);
            }

            const arcadeOutSel = document.getElementById('i-arcade-out-mode');
            if (arcadeOutSel) {
                arcadeOutSel.value = savedConfig.ARCADE_OUTPUT_MODE || 'KEYMOUSE';
                arcadeOutSel.addEventListener('change', (e) => {
                    const overlay = document.getElementById('status-overlay');
                    const statusMsg = document.getElementById('status-msg');
                    const statusSub = document.getElementById('status-sub');
                    const spinner = document.getElementById('status-spinner');
                    const reconnectBtn = document.getElementById('reconnectBtn');
                    if (overlay) {
                        overlay.style.display = 'flex';
                        statusMsg.innerText = "Applying Arcade Output...";
                        statusSub.innerText = "안전한 하드웨어 전환을 위해 시스템을 재시작합니다...";
                        statusMsg.style.color = "var(--accent)";
                        if (spinner) spinner.style.display = 'block';
                        if (reconnectBtn) reconnectBtn.style.display = 'none';
                        if (typeof setLock === 'function') setLock(true);
                    }
                    ipcRenderer.send('update-config-and-relaunch', {
                        ARCADE_OUTPUT_MODE: e.target.value,
                        BOOT_INTO_ARCADE: true
                    });
                });
            }
            // 👆👆 여기까지 추가 👆👆

            // 🟢 [스와이프 복구] 부팅 직후 터치패드 포함 전체 매핑을 백엔드에 즉시 동기화
            setTimeout(() => {
                if (typeof syncToEngine === 'function') syncToEngine();
            }, 350);

        } // <--- if (savedConfig) 닫기

        // ==========================================
        // 🟢 [W1000 레이스 컨디션 해결]
        // 화면과 데이터 세팅이 모두 끝난 직후, 메인 엔진에 동글 상태를 한 번 더 물어봅니다!
        // ==========================================
        const dongleStatus = await ipcRenderer.invoke('get-dongle-status');
        const w1000Panel = document.getElementById('hw-w1000-panel');
        
        if (w1000Panel && dongleStatus && dongleStatus.gyroConnected) {
            w1000Panel.style.display = 'block';
            console.log("🚀 [W1000] 앱 시작 시 동글 연결 상태 확인 완료, 패널 활성화!");
        }

    } // <--- if (typeof ipcRenderer !== 'undefined') 닫기
});
// ==========================================
// [최종] 대시보드 마스터 버튼 상태 동기화
// ==========================================
function formatMasterMapKey(type, id) {
    if (!type || type === 'READY') return 'READY';
    if (type === 'AXIS') {
        if (id === 4) return currentControllerType === 'XBOX' ? 'LT' : (currentControllerType === 'NINTENDO' ? 'ZL' : 'L2');
        if (id === 5) return currentControllerType === 'XBOX' ? 'RT' : (currentControllerType === 'NINTENDO' ? 'ZR' : 'R2');
        return `AXIS ${id}`;
    }
    const btnNames = {
        0: 'Cross', 1: 'Circle', 2: 'Square', 3: 'Triangle',
        4: 'Share', 5: 'PS', 6: 'Options', 7: 'L3', 8: 'R3',
        9: 'L1', 10: 'R1', 11: 'D-Up', 12: 'D-Down', 13: 'D-Left', 14: 'D-Right',
        15: 'Mic/Capture', 16: 'Paddle-1', 17: 'Paddle-2', 18: 'Paddle-3', 19: 'Paddle-4', 20: 'TouchClick'
    };
    const raw = btnNames[id] || `B${id}`;
    return (typeof getTranslatedBtn === 'function') ? getTranslatedBtn(raw) : raw;
}

ipcRenderer.on('gyro-active-state', (e, active) => {
    const badge = document.getElementById('gyro-live-badge');
    if (!badge) return;
    if (active) {
        badge.innerText = '● ON';
        badge.style.color = '#a3ff12';
        badge.style.borderColor = '#a3ff12';
    } else {
        badge.innerText = '○ OFF';
        badge.style.color = '#666';
        badge.style.borderColor = '#333';
    }
});

// 🟢 [Fair-Play Guard] 경쟁 FPS 감지 시 스틱 자이로 차단 배너 표시
ipcRenderer.on('stick-gyro-guard', (e, data) => {
    const banner = document.getElementById('stick-guard-banner');
    const gameEl = document.getElementById('stick-guard-game');
    if (!banner || !gameEl) return;

    if (data && data.blockedGame) {
        gameEl.innerText = data.blockedGame;
        banner.style.display = 'block';
    } else {
        banner.style.display = 'none';
    }
});

function updateMasterButtonStatus() {
    const mapBtn = document.getElementById('mapBtn');
    const modeSelect = document.getElementById('i-mode');
    const trigBox = document.getElementById('gyro-trig-th-box');
    if (!mapBtn) return;

    const initData = ipcRenderer.sendSync('get-init');
    const currentConfig = initData.CONFIG;
    const masterMode = modeSelect ? modeSelect.value : currentConfig.MODE;
    const isButtonMode = ['GYRO_ON', 'GYRO_OFF', 'GYRO_TOGGLE'].includes(masterMode);

    const setNormalState = () => {
        const type = currentConfig.BUTTON_TYPE || 'READY';
        const id = currentConfig.BUTTON_ID !== undefined ? currentConfig.BUTTON_ID : '';
        const keyLabel = formatMasterMapKey(type, id);

        if (!isButtonMode) {
            mapBtn.innerText = `MAP KEY: ${keyLabel} (BUTTON MODE ONLY)`;
            mapBtn.style.color = '#666';
            mapBtn.style.borderColor = '#333';
            mapBtn.style.pointerEvents = 'none';
            mapBtn.style.opacity = '0.4';
            if (trigBox) trigBox.style.display = 'none';
            return;
        }

        mapBtn.innerText = `MAP KEY: ${keyLabel}`;
        mapBtn.style.color = 'var(--accent)';
        mapBtn.style.borderColor = 'var(--accent)';
        mapBtn.style.pointerEvents = 'auto';
        mapBtn.style.opacity = '1';
        if (trigBox) trigBox.style.display = (type === 'AXIS' && (id === 4 || id === 5)) ? 'block' : 'none';
    };

    if (currentProfile === 'NONE' || masterMode === 'GYRO_TOGGLE' || masterMode === 'PASS_THROUGH') {
        setNormalState();
        return;
    }

    let isOverrideActive = false;
    const currentMappings = mapData[currentProfile] || [];

    const checkOverride = (item) => {
        return item.padBtn && item.padBtn !== 'Press Pad' && item.mode && item.mode.startsWith('gyro_');
    };

    for (const item of currentMappings) {
        if (checkOverride(item)) {
            isOverrideActive = true;
            break;
        }
        if (item.children) {
            for (const child of item.children) {
                if (checkOverride(child)) {
                    isOverrideActive = true;
                    break;
                }
            }
        }
    }

    if (isOverrideActive) {
        mapBtn.innerText = `OVERRIDDEN BY KEY MAPPER`;
        mapBtn.style.color = '#ffcc00';
        mapBtn.style.borderColor = '#ffcc00';
        mapBtn.style.pointerEvents = 'none';
        mapBtn.style.opacity = '0.7';
        if (trigBox) trigBox.style.display = 'none';
    } else {
        setNormalState();
    }
}

// ==========================================
// [신규] 상단바 동글 상태 표시 및 수동 재연결 로직
// ==========================================
window.currentDongleState = { gyroConnected: false, mouseConnected: false };

window.refreshSaveButtonState = () => {
    const saveBtn = document.getElementById('saveBtn');
    const viewMouse = document.getElementById('view-mouse');
    if (!saveBtn || !viewMouse) return;

    const isMouseTabActive = (viewMouse.style.display === 'block');

    // 마우스 탭을 보고 있는데, 마우스 동글이 빠져있다면? -> SAVE 흐리게 만들고 클릭 차단!
    if (isMouseTabActive && !window.currentDongleState.mouseConnected) {
        saveBtn.style.opacity = '0.3';
        saveBtn.style.pointerEvents = 'none';
        saveBtn.title = "마우스 동글 연결 필요";
    } else {
        saveBtn.style.opacity = '1';
        saveBtn.style.pointerEvents = 'auto';
        saveBtn.title = "";
    }
};

// 🟢 [통합본] 듀얼 동글 상태 수신 및 UI 통제 (상단바 + 버튼 + 대시보드 패널)
ipcRenderer.on('dongle-status', (event, status) => {
    console.log("📡 실시간 동글 연결 상태:", status);

    window.currentDongleState = status;
    if (typeof window.refreshSaveButtonState === 'function') {
        window.refreshSaveButtonState();
    }

    const updateFwBtn = document.getElementById('updateFwBtn');
    if (updateFwBtn) {
        if (status.mouseConnected && status.mouseFwUpdateAvailable) {
            updateFwBtn.style.display = 'inline-block';
            updateFwBtn.innerText = status.bundledFwVersion ? `UPDATE FW (v${status.bundledFwVersion})` : 'UPDATE FW';
            updateFwBtn.title = status.mouseFwVersion
                ? `현재 동글 v${status.mouseFwVersion} → 최신 v${status.bundledFwVersion} 업데이트`
                : '구버전 동글 펌웨어 업데이트';
        } else {
            updateFwBtn.style.display = 'none';
        }
    }

    // 👇👇 [신규 추가] 동글이 꽂히면 드롭다운에 'AE Dongle KBM' 메뉴 띄우기! 👇👇
    const hasAnyDongle = !!(status.gyroConnected || status.mouseConnected);
    const optAeDongle = document.getElementById('opt-ae-dongle');
    const optArcadeDongle = document.getElementById('opt-arcade-ae-dongle');
    if (optArcadeDongle) {
        optArcadeDongle.style.display = hasAnyDongle ? 'block' : 'none';
    }

    const optDseAeMouse = document.getElementById('opt-dse-ae-mouse');
    const dseGyroModeEl = document.getElementById('i-dse-gyro-mode');
    const outModeEl = document.getElementById('i-out-mode');
    
    if (optAeDongle && outModeEl) {
        if (hasAnyDongle) {
            optAeDongle.style.display = 'block';
        } else {
            optAeDongle.style.display = 'none';
            if (outModeEl.value === 'AE_DONGLE') {
                outModeEl.value = 'KEYMOUSE';
                if (typeof window.updateOutModeUI === 'function') window.updateOutModeUI('KEYMOUSE');
                ipcRenderer.send('update-config', { OUTPUT_MODE: 'KEYMOUSE' });
            }
        }
    }

    if (optDseAeMouse && dseGyroModeEl) {
        if (hasAnyDongle) {
            optDseAeMouse.style.display = 'block';
        } else {
            optDseAeMouse.style.display = 'none';
            if (dseGyroModeEl.value === 'AE_MOUSE') {
                dseGyroModeEl.value = 'MOUSE';
                dseGyroModeEl.dispatchEvent(new Event('change'));
            }
        }
    }
    // 👆👆 여기까지 신규 추가 👆👆

    // ==========================================
    // 1. 신규 듀얼 동글 UI 제어 (모드 진입 버튼)
    // ==========================================
    const padModeBtn = document.getElementById('pad-mode-btn'); 
    const mouseModeBtn = document.getElementById('mouse-mode-btn'); 

    if (padModeBtn) {
        padModeBtn.style.opacity = "1";
        padModeBtn.style.pointerEvents = "auto";
        padModeBtn.style.filter = "none";
    }

    if (mouseModeBtn) {
        if (status.mouseConnected) {
            mouseModeBtn.style.opacity = "1";
            mouseModeBtn.style.pointerEvents = "auto";
            mouseModeBtn.style.filter = "none";
        } else {
            mouseModeBtn.style.opacity = "0.3";
            mouseModeBtn.style.pointerEvents = "none";
            mouseModeBtn.style.filter = "grayscale(100%)";
        }
    }

    // ==========================================
    // 2. 상단바 DONGLE ACTIVATED 듀얼 컬러 표시기 (+ 클릭 스캔 기능 통합!)
    // ==========================================
    const indicator = document.getElementById('dongle-indicator'); 
    if (indicator) {
        indicator.style.cursor = "pointer";
        indicator.title = "클릭하여 동글 다시 찾기 (Rescan)";
        
        indicator.onclick = () => {
            indicator.style.border = "1px solid rgba(255, 255, 255, 0.5)";
            indicator.style.background = "rgba(255, 255, 255, 0.1)";
            indicator.innerHTML = `<span style="color: #fff; text-shadow: 0 0 8px #fff; font-weight: bold;">SEARCHING...</span>`;
            ipcRenderer.send('reconnect-dongle');
        };

        if (status.gyroConnected && status.mouseConnected) {
            indicator.style.border = "1px solid rgba(255, 255, 255, 0.2)";
            indicator.style.background = "linear-gradient(90deg, rgba(163,255,18,0.15) 0%, rgba(255,193,7,0.15) 100%)";
            indicator.innerHTML = `
                <span style="color: #a3ff12; text-shadow: 0 0 8px #a3ff12; font-weight: bold;">DONGLE</span> 
                <span style="color: #ffc107; text-shadow: 0 0 8px #ffc107; font-weight: bold; margin-left: 4px;">ACTIVATED</span>
            `;
        } else if (status.gyroConnected) {
            indicator.style.border = "1px solid rgba(163,255,18,0.4)";
            indicator.style.background = "rgba(163,255,18,0.1)";
            indicator.innerHTML = `<span style="color: #a3ff12; text-shadow: 0 0 8px #a3ff12; font-weight: bold;">DONGLE ACTIVATED</span>`;
        } else if (status.mouseConnected) {
            indicator.style.border = "1px solid rgba(255,193,7,0.4)";
            indicator.style.background = "rgba(255,193,7,0.1)";
            indicator.innerHTML = `<span style="color: #ffc107; text-shadow: 0 0 8px #ffc107; font-weight: bold;">DONGLE ACTIVATED</span>`;
        } else {
            indicator.style.border = "1px solid #333";
            indicator.style.background = "rgba(255,255,255,0.05)";
            indicator.innerHTML = `<span style="color: #666; font-weight: bold;">DONGLE DISCONNECTED (CLICK TO SCAN)</span>`;
        }
    }

    // ==========================================
    // 3. 기존 대시보드 하드웨어 패널 제어 (자이로 기준)
    // ==========================================
    const isGyro = status.gyroConnected; 

    // (삭제 — #dongle-indicator 클릭 재스캔으로 통합됨)

    // 하드웨어 W1000 패널 띄우기/숨기기
    const w1000Panel = document.getElementById('hw-w1000-panel');
    if (w1000Panel) w1000Panel.style.display = isGyro ? 'block' : 'none';

    // 🟢 출력 라우팅 패널은 항상 열어둡니다!
    const ds4Panel = document.getElementById('vds4-panel');
    if (ds4Panel) ds4Panel.style.display = 'block';
});

// 🟢 [경고창] 억지로 막힌 메뉴를 누르면 뜨는 알림
ipcRenderer.on('mode-switch-failed', (event, msg) => {
    alert("⚠️ " + msg); 
});
// ==========================================
// [신규] 전체 RESET 및 매핑 부분 RESET 로직
// ==========================================

// 0. 마우스 동글 펌웨어 업데이트 (상단바 UPDATE FW 버튼)
const updateFwBtnEl = document.getElementById('updateFwBtn');
if (updateFwBtnEl) {
    updateFwBtnEl.addEventListener('click', async () => {
        const targetVer = window.currentDongleState?.bundledFwVersion || '';
        if (!confirm(`에임허브 마우스 동글 펌웨어를 ${targetVer ? 'v' + targetVer + ' ' : ''}최신 버전으로 업데이트하시겠습니까?\n\n(기존 튜닝 설정과 학습 레이아웃은 그대로 유지됩니다.)`)) {
            return;
        }

        const overlay = document.getElementById('status-overlay');
        const statusMsg = document.getElementById('status-msg');
        const statusSub = document.getElementById('status-sub');
        const spinner = document.getElementById('status-spinner');
        const reconnectBtn = document.getElementById('reconnectBtn');

        if (overlay) {
            overlay.style.display = 'flex';
            if (statusMsg) { statusMsg.innerText = 'UPDATING FIRMWARE...'; statusMsg.style.color = '#ffcc00'; }
            if (statusSub) statusSub.innerText = '펌웨어를 기록하는 중입니다. 동글을 뽑지 마세요...';
            if (spinner) spinner.style.display = 'block';
            if (reconnectBtn) reconnectBtn.style.display = 'none';
            if (typeof setLock === 'function') setLock(true);
        }

        const res = await ipcRenderer.invoke('flash-mouse-firmware');
        if (res && res.ok) {
            if (statusMsg) { statusMsg.innerText = `UPDATE COMPLETE (v${res.version})`; statusMsg.style.color = 'var(--accent)'; }
            if (statusSub) statusSub.innerText = '펌웨어 업데이트 및 동글 재연결이 완료되었습니다.';
            setTimeout(() => {
                if (overlay) overlay.style.display = 'none';
                if (typeof setLock === 'function') setLock(false);
            }, 1500);
        } else {
            if (overlay) overlay.style.display = 'none';
            if (typeof setLock === 'function') setLock(false);
            alert(`⚠️ ${res?.error || '펌웨어 업데이트에 실패했습니다.'}`);
        }
    });
}

// 1. 전체 초기화 (상단바 RESET 버튼)
const globalResetBtn = document.getElementById('resetBtn');
if (globalResetBtn) {
    globalResetBtn.addEventListener('click', () => {
        const msg = "⚠️ 경고: 모든 설정을 초기화하시겠습니까?\n\n(확인 시 기존 매핑과 물리 엔진 설정이 모두 삭제되며 앱이 재시작됩니다.)";
        if (confirm(msg)) {
            // main.js에 공장 초기화 및 재시작 명령 하달
            ipcRenderer.send('factory-reset');
        }
    });
}

// 2. 매핑 부분 초기화 (KEY MAPPING 탭 버튼)
const resetMappingBtn = document.getElementById('resetMappingBtn');
if (resetMappingBtn) {
    resetMappingBtn.addEventListener('click', () => {
        // 원본 패스스루 모드일 때는 삭제할 매핑이 없으므로 차단
        if (currentProfile === 'NONE') {
            alert("Pass-through 모드에서는 매핑을 초기화할 수 없습니다.");
            return;
        }

        // 🟢 경고 문구 업데이트
        const padSel = document.getElementById('pad-profile-select');
        const profLabel = padSel ? padSel.options[padSel.selectedIndex].text : currentProfile;
        const msg = `현재 프로필 [ ${profLabel} ]의 상단 버튼 매핑과\n하단의 모든 스틱/트리거/터치패드 키 설정을 비우시겠습니까?`;
        
        if (confirm(msg)) {
            // 1. 상단 프로필 버튼 배열 텅 비우기
            mapData[currentProfile] = [];
            
            // 2. 🟢 하단 비주얼 매핑 텍스트 입력칸 싹 다 비우기 (일괄 청소)
            const visualInputsToClear = [
                'v-ls-out-key', 'v-ls-in-key', 'v-ls-up', 'v-ls-down', 'v-ls-left', 'v-ls-right', 'v-ls-ul', 'v-ls-ur', 'v-ls-dl', 'v-ls-dr',
                'v-rs-out-key', 'v-rs-in-key', 'v-rs-up', 'v-rs-down', 'v-rs-left', 'v-rs-right', 'v-rs-ul', 'v-rs-ur', 'v-rs-dl', 'v-rs-dr',
                'v-l2-s1-key', 'v-l2-s2-key',
                'v-r2-s1-key', 'v-r2-s2-key',
                'v-tp-lclick', 'v-tp-rclick', 'v-tp-up', 'v-tp-down', 'v-tp-left', 'v-tp-right'
            ];
            
            visualInputsToClear.forEach(id => {
                const el = document.getElementById(id);
                if (el) el.value = ''; // 입력칸 텍스트 초기화
            });

            // 3. UI 다시 그리고 엔진에 즉시 반영
            renderMappings();
            syncToEngine();
        }
    });
}

// ==========================================
// [신규] 상단바 중앙 디바이스 이름 표시 로직
// ==========================================
ipcRenderer.on('device-name', (e, name) => {
    const upperName = (name || "").toUpperCase();
    const display = document.getElementById('device-name-display');
    if (display) {
        display.innerText = upperName;
        display.style.color = (upperName === "NO CONTROLLER") ? "#444" : "#888";
    }

    // 🟢 1. 듀얼센스 & 듀얼센스 엣지 판정을 최상단에서 먼저 수행 (어떤 모드에서든 HAPTIC EQ 누락 방지)
    if (
        upperName.includes('DUALSENSE') ||
        upperName.includes('EDGE') ||
        upperName.includes('PS5') ||
        (upperName.includes('WIRELESS CONTROLLER') && !upperName.includes('XBOX') && !upperName.includes('NINTENDO'))
    ) {
        window.isDualSenseConnected = true;
    } else {
        window.isDualSenseConnected = false;
    }

    const hapticNavBtn = document.getElementById('n-haptic');
    const viewMouse = document.getElementById('view-mouse');
    const viewArcade = document.getElementById('view-arcade');
    const isMouseTabActive = viewMouse && viewMouse.style.display === 'block';
    const isArcadeTabActive = viewArcade && viewArcade.style.display === 'block';
    
    if (hapticNavBtn) {
        hapticNavBtn.style.display = (!isMouseTabActive && !isArcadeTabActive && !isHomeScreen) ? 'block' : 'none';
    }
    const ftCard = document.getElementById('force-trigger-card');
    if (ftCard) {
        ftCard.style.display = window.isDualSenseConnected ? 'block' : 'none';
    }

    // 2. 이름표를 보고 컨트롤러 아이콘 타입 판별
    if (upperName.includes('NINTENDO') || upperName.includes('JOY-CON') || upperName.includes('PRO CONTROLLER')) {
        currentControllerType = 'NINTENDO';
    } else if (upperName.includes('XBOX') || upperName.includes('X-BOX')) {
        currentControllerType = 'XBOX';
    } else {
        currentControllerType = 'PS';
    }

    // 3. 매핑 탭 UI 새로고침 (NONE 프로필이 아닐 때만 안전 실행)
    if (currentProfile !== 'NONE' && typeof renderMappings === 'function') {
        renderMappings();
    }
    if (typeof updateMasterButtonStatus === 'function') {
        updateMasterButtonStatus();
    }
});

// ==========================================
// 🟢 [신규] 상단바 컨트롤러 배터리 잔량(4칸 + 상태) 표시 로직
// ==========================================
ipcRenderer.on('battery-status', (e, data) => {
    const wrap = document.getElementById('battery-indicator');
    const shell = document.getElementById('bat-shell');
    const tip = document.getElementById('bat-tip');
    const text = document.getElementById('bat-text');
    if (!wrap || !shell || !tip || !text) return;

    const level = (data && typeof data.level === 'number') ? data.level : -2;
    // 미연결(-2) 또는 배터리 미보고 장치(-1)는 깔끔하게 숨김
    if (level < 0) {
        wrap.style.display = 'none';
        return;
    }

    const segs = shell.querySelectorAll('.bat-seg');
    let bars = 0;
    let color = '#888';
    let borderColor = '#666';
    let label = '';
    let blink = false;

    if (level === 4) {                  // SDL_JOYSTICK_POWER_WIRED (유선/충전)
        bars = 4; color = '#4dd0e1'; borderColor = '#4dd0e1'; label = '⚡USB';
    } else if (level === 3 || level >= 5) { // SDL_JOYSTICK_POWER_FULL (<= 100%)
        bars = 4; color = '#a3ff12'; borderColor = '#666'; label = '100%';
    } else if (level === 2) {           // SDL_JOYSTICK_POWER_MEDIUM (<= 70%)
        bars = 3; color = '#a3ff12'; borderColor = '#666'; label = '70%';
    } else if (level === 1) {           // SDL_JOYSTICK_POWER_LOW (<= 20%)
        bars = 1; color = '#ffcc00'; borderColor = '#ffcc00'; label = '20%';
    } else {                            // SDL_JOYSTICK_POWER_EMPTY (<= 5%)
        bars = 1; color = '#ff4444'; borderColor = '#ff4444'; label = '5%';
        blink = true;
    }

    wrap.style.display = 'flex';
    wrap.style.animation = blink ? 'pulse 1s infinite' : 'none';
    shell.style.borderColor = borderColor;
    tip.style.background = borderColor;
    text.innerText = label;
    text.style.color = color;

    segs.forEach((seg, idx) => {
        seg.style.background = idx < bars ? color : '#222';
    });
});

// UI 화면에 그릴 글자를 사전에 맞춰 번역해주는 헬퍼 함수
function getTranslatedBtn(rawName) {
    if (!rawName || rawName === 'Press Pad') return 'Press Pad';
    const map = ButtonIconMap[currentControllerType];
    return (map && map[rawName]) ? map[rawName] : rawName;
}

// ==========================================
// [신규] 멀티 컨트롤러 선택 및 리스트 갱신 로직
// ==========================================

// 컨트롤러 리스트를 가져와서 드롭다운 박스에 채워넣는 함수
async function populateControllerList() {
    if (typeof ipcRenderer === 'undefined') return;
    
    const ctrlSelect = document.getElementById('i-controller');
    if (!ctrlSelect) return;

    // 현재 설정된 타겟 백업
    const currentTarget = ctrlSelect.value;
    
    // 리스트 초기화 (Auto 옵션은 항상 유지)
    ctrlSelect.innerHTML = '<option value="auto">Auto-Detect (자동 검색)</option>';
    
    // 메인 엔진에서 스캔한 패드 목록 받아오기
    const list = await ipcRenderer.invoke('get-controller-list');
    
    list.forEach(ctrl => {
        const opt = document.createElement('option');
        opt.value = ctrl.id;
        opt.innerText = `[${ctrl.id}] ${ctrl.name}`;
        ctrlSelect.appendChild(opt);
    });

    // 1. 방금 전 콤보박스에 있던 값이 여전히 유효하면 복구
    // 2. 초기 로딩 시라면 initData의 설정값(TARGET_CONTROLLER)을 복구
    const initData = ipcRenderer.sendSync('get-init');
    const savedTarget = currentTarget !== 'auto' ? currentTarget : (initData.CONFIG.TARGET_CONTROLLER || "auto");
    
    // 저장된 타겟 번호가 현재 스캔된 리스트에 존재한다면 선택 
    if (Array.from(ctrlSelect.options).some(opt => opt.value === String(savedTarget))) {
        ctrlSelect.value = String(savedTarget);
    }
}

window.addEventListener('DOMContentLoaded', () => {
    // 1. 앱 시작 시 컨트롤러 리스트 1회 세팅
    populateControllerList();

    // 2. 드롭다운 변경 이벤트 (패드 선택 시 엔진 재시작 요청)
    const ctrlSelect = document.getElementById('i-controller');
    if (ctrlSelect) {
        ctrlSelect.addEventListener('change', (e) => {
            console.log("Target Controller changed to:", e.target.value);
            ipcRenderer.send('update-config', { TARGET_CONTROLLER: e.target.value });
        });
    }

    // 3. 수동 리프레시 버튼 (새로 꽂은 패드 찾기)
    const refreshCtrlBtn = document.getElementById('refreshCtrlBtn');
    if (refreshCtrlBtn) {
        refreshCtrlBtn.addEventListener('click', () => {
            refreshCtrlBtn.innerText = 'SCANNING...';
            populateControllerList().then(() => {
                setTimeout(() => { refreshCtrlBtn.innerText = '↻ REFRESH'; }, 500);
            });
        });
    }
});

ipcRenderer.on('force-auto-select', () => {
    const ctrlSelect = document.getElementById('i-controller');
    if (ctrlSelect) {
        ctrlSelect.value = 'auto'; // 드롭다운을 Auto로 돌려놓음
        console.log("컨트롤러 연결 유실로 인해 Auto-Detect 모드로 복구되었습니다.");
    }
});

function setupW1000Sync(rangeId, numId, configKey) {
    const range = document.getElementById(rangeId);
    const num = document.getElementById(numId);

    const update = (val) => {
        const numVal = parseFloat(val);
        if (range) range.value = numVal;
        if (num) num.value = numVal;

        // main.js로 데이터 전송 (저장 및 동글로 쏘기)
        if (typeof ipcRenderer !== 'undefined') {
            ipcRenderer.send('update-w1000', { [configKey]: numVal });
        }
    };

    if (range) range.addEventListener('input', (e) => update(e.target.value));
    if (num) num.addEventListener('change', (e) => update(e.target.value));
}

// 앱 켜질 때 초기값 불러오기
window.addEventListener('DOMContentLoaded', () => {
    if (typeof ipcRenderer === 'undefined') return;
    const initData = ipcRenderer.sendSync('get-init');
    const cfg = initData.CONFIG;

    const setInit = (i, v, val) => {
        if(document.getElementById(i)) document.getElementById(i).value = val;
        if(document.getElementById(v)) document.getElementById(v).value = val;
    };

    // 저장된 값이 없으면 튜닝 황금값(0.36, 3.0, 0.075, 1.0)으로 기본 세팅
    setInit('i-hw-gate', 'v-hw-gate', cfg.HW_GATE || 0.36);
    setInit('i-hw-alpha', 'v-hw-alpha', cfg.HW_ALPHA || 0.6)
    setInit('i-hw-beta', 'v-hw-beta', cfg.HW_BETA || 0.075);
    setInit('i-hw-delta', 'v-hw-delta', cfg.HW_DELTA || 1.0);

    // 🟢 [이곳에 1유로 스위치 로직을 딱 끼워넣어 줍니다!] 🟢
    // 🟢 [수정된 1유로 스위치 로직: 회색 비활성화 효과 추가!] 🟢
    const hwEuroCheckbox = document.getElementById('hw-1euro-enable');
    if (hwEuroCheckbox) {
        // 1유로 UI들(알파, 베타, 델타)을 켜고 끄는 함수
        const toggleEuroUI = (isEnabled) => {
            const targetIds = ['i-hw-alpha', 'i-hw-beta', 'i-hw-delta'];
            targetIds.forEach(id => {
                const el = document.getElementById(id);
                if (el && el.parentElement) {
                    // 슬라이더 자체 비활성화
                    el.disabled = !isEnabled;
                    // 숫자 입력창 비활성화 (v-hw-alpha 등)
                    const numInput = document.getElementById(id.replace('i-', 'v-'));
                    if (numInput) numInput.disabled = !isEnabled;
                    
                    // 감싸고 있는 네모 박스 전체를 흐리게(0.3) 만들고 마우스 클릭 차단
                    el.parentElement.style.opacity = isEnabled ? '1' : '0.3';
                    el.parentElement.style.pointerEvents = isEnabled ? 'auto' : 'none';
                    el.parentElement.style.transition = 'all 0.2s ease'; // 부드러운 전환 효과
                }
            });
        };

        // 초기 상태 반영
        const isEuroOn = (cfg.HW_USE_1EURO !== false);
        hwEuroCheckbox.checked = isEuroOn; 
        toggleEuroUI(isEuroOn);

        // 체크박스 클릭할 때마다 상태 업데이트
        hwEuroCheckbox.addEventListener('change', (e) => {
            const isEnabled = e.target.checked;
            toggleEuroUI(isEnabled); // UI 회색으로 만들기 즉시 실행
            
            if (typeof ipcRenderer !== 'undefined') {
                ipcRenderer.send('update-w1000', { HW_USE_1EURO: isEnabled });
            }
        });
    }

    setupW1000Sync('i-hw-gate', 'v-hw-gate', 'HW_GATE');
    setupW1000Sync('i-hw-alpha', 'v-hw-alpha', 'HW_ALPHA');
    setupW1000Sync('i-hw-beta', 'v-hw-beta', 'HW_BETA');
    setupW1000Sync('i-hw-delta', 'v-hw-delta', 'HW_DELTA');
});
// ==========================================
// 🟢 [신규] 프로필 이름 변경 로직 (커스텀 모달 방식)
// ==========================================
let activeRenameContext = 'PAD'; // 'PAD' | 'MOUSE'
const renamePadProfileBtn = document.getElementById('renamePadProfileBtn');

window.openRenameModalFor = (ctx, currentName) => {
    activeRenameContext = ctx;
    const renameModal = document.getElementById('rename-modal');
    const renameInput = document.getElementById('rename-input-val');
    if (renameModal && renameInput) {
        renameInput.value = currentName;
        renameModal.style.display = 'flex';
        renameInput.focus();
        renameInput.select();
    }
};

if (renamePadProfileBtn) {
    renamePadProfileBtn.addEventListener('click', () => {
        const padSel = document.getElementById('pad-profile-select');
        if (!padSel) return;
        const rawText = padSel.options[padSel.selectedIndex].text;
        const cleanName = rawText.replace(/^\d+\.\s*/, '');
        window.openRenameModalFor('PAD', cleanName);
    });
}

// 팝업 닫기
window.closeRenameModal = () => {
    const renameModal = document.getElementById('rename-modal');
    if (renameModal) renameModal.style.display = 'none';
};

// 팝업에서 확인(CONFIRM)을 눌렀을 때
window.confirmRename = () => {
    const renameInput = document.getElementById('rename-input-val');
    if (!renameInput) return;

    const newName = renameInput.value.trim();
    if (newName !== '') {
        if (activeRenameContext === 'MOUSE') {
            const mSelect = document.getElementById('mouse-profile-select');
            if (mSelect) {
                mSelect.options[mSelect.selectedIndex].text = newName;
                const names = {
                    A: document.querySelector('#mouse-profile-select option[value="A"]')?.text || 'Profile A',
                    B: document.querySelector('#mouse-profile-select option[value="B"]')?.text || 'Profile B',
                    C: document.querySelector('#mouse-profile-select option[value="C"]')?.text || 'Profile C'
                };
                ipcRenderer.send('update-config', { MOUSE_PROFILE_NAMES: names });
            }
        } else {
            const padSel = document.getElementById('pad-profile-select');
            if (padSel) {
                const idx = padSel.selectedIndex + 1;
                const pid = padSel.value;
                padSel.options[padSel.selectedIndex].text = `${idx}. ${newName}`;
                ipcRenderer.send('rename-pad-profile', { profileId: pid, name: newName });
            }
        }
    }
    closeRenameModal();
};


// (여기에 더 이상 아무것도 있으면 안 됩니다!)
// 팝업 인풋창에서 엔터(Enter)나 ESC 키를 눌렀을 때 바로 작동하도록 편의성 추가
const renameInputVal = document.getElementById('rename-input-val');
if (renameInputVal) {
    renameInputVal.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') confirmRename();
        if (e.key === 'Escape') closeRenameModal();
    });
}
 
    // 🟢 모든 마우스 튜닝 캔버스가 공유하는 전역 실시간 마우스 속도 및 락 상태 변수
    let liveMouseSpeed = 0;
    let isRawInputMode = false;

    // ==========================================
    // 🟢 [수정됨] 마우스 LUT 가속 곡선 렌더링 엔진
    // ==========================================
    // ==========================================
    // 🟢 [완전체] Raw Accel 스타일 다이나믹 LUT 렌더링 엔진
    // ==========================================
    // ==========================================
// ==========================================
// 🟢 [최종본] Raw Accel 스타일 다이나믹 LUT 렌더링 & 슬라이더 동기화 엔진
// ==========================================
window.addEventListener('DOMContentLoaded', () => {
    
    // 🟢 [수정] 스코프 에러(ReferenceError)로 인한 렌더링 붕괴 완벽 차단!
    // 데이터를 한 번만 불러와서 공용으로 사용합니다.
    const engineInitData = ipcRenderer.sendSync('get-init');
    const cfg = engineInitData.CONFIG || {};

    const mouseParams = [
        { rid: null, nid: 'v-m-real-dpi', key: 'M_REAL_DPI' },
        { rid: 'i-angle-snap', nid: 'v-angle-snap', key: 'M_ANGLE_SNAP' },
        { rid: 'i-angle-offset', nid: 'v-angle-offset', key: 'M_ANGLE_OFFSET' },
        { rid: 'i-m-vec-str', nid: 'v-m-vec-str', key: 'M_VEC_STRENGTH' },
        { rid: 'i-m-hw-fine-pow', nid: 'v-m-hw-fine-pow', key: 'M_HW_FINE_POWER' },
        { rid: 'i-m-hw-fine-offset', nid: 'v-m-hw-fine-offset', key: 'M_HW_FINE_OFFSET' },
        { rid: 'i-m-hw-fine-rng', nid: 'v-m-hw-fine-rng', key: 'M_HW_SMOOTH_RANGE' },
        { rid: 'i-m-f-full', nid: 'v-m-f-full', key: 'M_FILTER_FULL' },
        { rid: 'i-m-f-off', nid: 'v-m-f-off', key: 'M_FILTER_OFF' },
        { rid: 'i-m-min-wt', nid: 'v-m-min-wt', key: 'M_MIN_WEIGHT' },
        { rid: 'i-m-stab-pw', nid: 'v-m-stab-pw', key: 'M_STAB_POWER' },
        { rid: 'i-m-cdamp-ypct', nid: 'v-m-cdamp-ypct', key: 'M_CDAMP_Y_PCT' },
        { rid: 'i-m-cdamp-xpct', nid: 'v-m-cdamp-xpct', key: 'M_CDAMP_X_PCT' },
        { rid: 'i-m-cdamp-ms', nid: 'v-m-cdamp-ms', key: 'M_CDAMP_MS' }
    ];


    mouseParams.forEach(p => {
        const range = document.getElementById(p.rid);
        const num = document.getElementById(p.nid);
        
        const sendLiveUpdateFromRange = (val) => {
            const numVal = parseFloat(val);
            if(range) range.value = numVal;
            if(num) num.value = numVal;
            ipcRenderer.send('update-mouse-tuning', { [p.key]: numVal });
        };

        if(range) {
            range.addEventListener('input', (e) => sendLiveUpdateFromRange(e.target.value));
        }
        
        if(num) {
            num.addEventListener('input', (e) => {
                let valString = e.target.value;
                if (valString === '' || valString.endsWith('.')) return;

                let numVal = parseFloat(valString);
                if (!isNaN(numVal)) {
                    if(range) range.value = numVal; 
                    ipcRenderer.send('update-mouse-tuning', { [p.key]: numVal });
                }
            });

            num.addEventListener('change', (e) => {
                let numVal = parseFloat(e.target.value);
                if (!isNaN(numVal)) {
                    num.value = numVal; 
                } else if (range) {
                    num.value = range.value; 
                }
            });
        }
        
        let savedVal = cfg[p.key];
        if (savedVal === undefined && range) {
            savedVal = range.value;
        }

        if (savedVal !== undefined) {
            if(range) range.value = savedVal;
            if(num) num.value = savedVal;
        }
    });


    // 🟢 하드웨어 마우스(동글) 곡선/직선 타입 드롭다운 연동 및 즉시 전송!
    if (document.getElementById('i-m-hw-fine-type')) {
        // 1. 앱 켜질 때 저장된 값(cfg)을 읽어서 화면에 표시 (저장 증발 해결)
        document.getElementById('i-m-hw-fine-type').value = cfg.M_HW_FINE_TYPE || "LINEAR";
        
        // 2. 드롭다운 변경 시, 단순 저장이 아니라 동글로 17바이트 패킷 즉시 발사!
        document.getElementById('i-m-hw-fine-type').addEventListener('change', (e) => {
            ipcRenderer.send('update-mouse-tuning', { M_HW_FINE_TYPE: e.target.value }); 
        });
    }

    // 🟢 [2DoF Mouse Space] 드롭다운 연동 및 Vectoring 강도 잠금 제어
    const mSpaceEl = document.getElementById('i-m-space');
    const mVecBox = document.getElementById('m-vec-str-box');
    const mSpaceDesc = document.getElementById('mouse-space-desc');
    const applyMouseSpaceUI = (mode) => {
        const isVec = (mode === 'VECTORING' || mode === 'VECTORING_2');
        if (mVecBox) {
            mVecBox.style.opacity = isVec ? '1' : '0.3';
            mVecBox.style.pointerEvents = isVec ? 'auto' : 'none';
        }
        if (mSpaceDesc) {
            if (mode === 'VECTORING_2') {
                mSpaceDesc.innerText = "* 정지 시간에 따라 방향 기억 유효성을 부드럽게 감쇠시켜, 짧은 정지 후 재출발 시 더 가볍고 자연스럽게 전환됩니다.";
            } else if (mode === 'VECTORING') {
                mSpaceDesc.innerText = "* 진행 방향(100% Raw)은 0ms 통과시키고, 잔떨림만 감쇠합니다. 급선회·반전 시 즉시 바이패스됩니다.";
            } else {
                mSpaceDesc.innerText = "* 센서 물리 X/Y 축 기준으로 100% 원시 출력합니다.";
            }
        }
    };
    window.applyMouseSpaceUI = applyMouseSpaceUI;
        const mCdampEn = document.getElementById('c-m-cdamp-enable');
    const mCdampBox = document.getElementById('m-cdamp-container');
    const mCdampRel = document.getElementById('c-m-cdamp-rel');
    const mCdampBtns = ['c-m-cdamp-l', 'c-m-cdamp-r', 'c-m-cdamp-m', 'c-m-cdamp-s1', 'c-m-cdamp-s2']
        .map(id => document.getElementById(id));

    const getMouseCdampMask = () => {
        let mask = 0;
        mCdampBtns.forEach((cb, idx) => { if (cb && cb.checked) mask |= (1 << idx); });
        return mask;
    };
    window.getMouseCdampMask = getMouseCdampMask;

    const applyMouseCdampUI = (en, mask, rel) => {
        if (mCdampEn) mCdampEn.checked = !!en;
        if (mCdampRel) mCdampRel.checked = !!rel;
        const m = (mask !== undefined && mask !== null) ? Number(mask) : 31;
        mCdampBtns.forEach((cb, idx) => { if (cb) cb.checked = ((m & (1 << idx)) !== 0); });
        if (mCdampBox) {
            mCdampBox.style.opacity = en ? '1' : '0.3';
            mCdampBox.style.pointerEvents = en ? 'auto' : 'none';
        }
    };
    window.applyMouseCdampUI = applyMouseCdampUI;

    applyMouseCdampUI(cfg.M_CDAMP_ENABLE === true, cfg.M_CDAMP_MASK ?? 31, cfg.M_CDAMP_RELEASE === true);

    if (mCdampEn) {
        mCdampEn.addEventListener('change', (e) => {
            applyMouseCdampUI(e.target.checked, getMouseCdampMask(), mCdampRel?.checked);
            ipcRenderer.send('update-mouse-tuning', { M_CDAMP_ENABLE: e.target.checked });
        });
    }
    if (mCdampRel) {
        mCdampRel.addEventListener('change', (e) => {
            ipcRenderer.send('update-mouse-tuning', { M_CDAMP_RELEASE: e.target.checked });
        });
    }
    mCdampBtns.forEach(cb => {
        if (cb) cb.addEventListener('change', () => {
            ipcRenderer.send('update-mouse-tuning', { M_CDAMP_MASK: getMouseCdampMask() });
        });
    });

    if (mSpaceEl) {
        const initMSpace = cfg.M_SPACE_MODE || 'LOCAL';
        mSpaceEl.value = initMSpace;
        applyMouseSpaceUI(initMSpace);
        mSpaceEl.addEventListener('change', (e) => {
            applyMouseSpaceUI(e.target.value);
            ipcRenderer.send('update-mouse-tuning', { M_SPACE_MODE: e.target.value });
        });
    }
    // 👆👆 신규 픽스 끝 👆👆

    let smoothedMouseSpeed = 0; 
    let accumDist = 0;          
    let accumDt = 0;            
    let lastMouseT = performance.now();

    const rawTestCanvases = ['aeFilterCanvas', 'fineTuningCanvas']
        .map(id => document.getElementById(id))
        .filter(Boolean);

    window.startMouseRawTest = async () => {
        const target = document.getElementById('aeFilterCanvas') || rawTestCanvases[0];
        if (!target) return;
        try {
            await target.requestPointerLock({ unadjustedMovement: true });
        } catch (err) {
            target.requestPointerLock();
        }
    };

    document.addEventListener('pointerlockchange', () => {
        if (rawTestCanvases.includes(document.pointerLockElement)) {
            isRawInputMode = true;
        } else {
            isRawInputMode = false;
            liveMouseSpeed = 0; 
            smoothedMouseSpeed = 0;
            accumDist = 0;
            accumDt = 0;
        }
    });

    document.addEventListener('mousemove', (e) => {
        if (!isRawInputMode) return;

        const now = performance.now();
        const dt = now - lastMouseT;
        lastMouseT = now;

        accumDist += Math.sqrt(e.movementX * e.movementX + e.movementY * e.movementY);
        accumDt += dt;

        if (accumDt >= 10.0) {
            const currentSpeed = accumDist / accumDt; 
            smoothedMouseSpeed = (currentSpeed * 0.25) + (smoothedMouseSpeed * 0.75);
            liveMouseSpeed = smoothedMouseSpeed;
            
            accumDist = 0;
            accumDt = 0;
        }
    });

    function decayMouseSpeed() {
        const now = performance.now();
        if (now - lastMouseT > 30) {
            smoothedMouseSpeed *= 0.8; 
            if (smoothedMouseSpeed < 0.05) smoothedMouseSpeed = 0;
            liveMouseSpeed = smoothedMouseSpeed;
            
            accumDist = 0;
            accumDt = 0;
        }
        requestAnimationFrame(decayMouseSpeed);
    }
    decayMouseSpeed();
}); // <- window.addEventListener 닫는 괄호

// =========================================================
// 🟢 [완벽 복구] 3축 개별 데드존 통합 매니저 (소수점 2자리 해방 및 타이핑 픽스)
// =========================================================
window.updateDz = (i, val) => {
    // 🟢 유저가 빈칸으로 지웠거나 소수점(.)만 찍은 상태면 덮어쓰지 않고 대기!
    if (val === '' || String(val).endsWith('.')) return;

    let numVal = parseFloat(val);
    if (isNaN(numVal)) numVal = 0;

    const vInput = document.getElementById(`v-dz-${i}`);
    const iInput = document.getElementById(`i-dz-${i}`);
    
    // 🟢 [핵심] 유저가 직접 타이핑 중인 텍스트박스(activeElement)는 절대 건드리지 않음!
    if (vInput && document.activeElement !== vInput) vInput.value = numVal;
    if (iInput && document.activeElement !== iInput) iInput.value = numVal;

    // UI의 1.0 단위를 실제 엔진의 deg/s 단위 스케일로 변환하여 메인으로 전송
    if (typeof ipcRenderer !== 'undefined') {
        ipcRenderer.send('update-cal', {
            [`DEADZONE_${i}`]: numVal / 10
        });
    }
};

// 앱이 켜질 때 JSON 파일에서 데드존 값을 읽어와 초기 바인딩을 수행하는 로직
window.addEventListener('DOMContentLoaded', () => {
    const initData = ipcRenderer.sendSync('get-init');
    const deadzones = initData.CONFIG.DEADZONES || { 0: 0.0, 1: 0.0, 2: 0.0 };
    
    for (let i = 0; i < 3; i++) {
        let storedValue = deadzones[i];
        if (storedValue === undefined || storedValue === null) storedValue = 0.0;

        // 🟢 [핵심] toFixed(1)의 족쇄를 풀고, 소수점 2자리까지 허용하되 불필요한 0은 제거
        const uiValue = parseFloat((storedValue * 10).toFixed(2)); 
        
        const vInput = document.getElementById(`v-dz-${i}`);
        const iInput = document.getElementById(`i-dz-${i}`);
        
        if (vInput) vInput.value = uiValue;
        if (iInput) iInput.value = uiValue;

        // 실시간 직접 타이핑 입력 대응 리스너 추가
        if (vInput) {
            vInput.addEventListener('input', (e) => window.updateDz(i, e.target.value));
            
            // 타이핑이 끝났을 때(바깥 클릭/엔터) 빈칸이면 0으로 원복
            vInput.addEventListener('change', (e) => {
                if (e.target.value === '') window.updateDz(i, 0);
            });
        }
        if (iInput) {
            iInput.addEventListener('input', (e) => window.updateDz(i, e.target.value));
        }
    }
});

// 🟢 index.html의 onclick(USBip 설치 링크)과 중복 실행되던 리스너 제거

    let mouseBypassHoldUntil = 0;

    function drawTuningVisualizers() {
        const viewMouse = document.getElementById('view-mouse');
        if (!viewMouse || viewMouse.style.display === 'none') {
            requestAnimationFrame(drawTuningVisualizers);
            return;
        }

        const drawCanvas = (canvasId, drawFunc) => {
            const canvas = document.getElementById(canvasId);
            if (!canvas) return;
            if (canvas.width !== canvas.offsetWidth && canvas.offsetWidth > 0) {
                canvas.width = canvas.offsetWidth;
                canvas.height = canvas.offsetHeight;
            }
            const ctx = canvas.getContext('2d');
            const w = canvas.width;
            const h = canvas.height;
            const padL = 35, padB = 25, drawW = w - padL, drawH = h - padB;

            ctx.fillStyle = '#111';
            ctx.fillRect(0, 0, w, h);

            ctx.strokeStyle = '#333'; ctx.lineWidth = 1; ctx.beginPath();
            ctx.fillStyle = '#888'; ctx.font = '10px "Segoe UI"';
            
            for (let i = 0; i <= 5; i++) {
                const yPos = drawH - (drawH / 5) * i;
                ctx.moveTo(padL, yPos); ctx.lineTo(w, yPos);
            }
            for (let i = 0; i <= 10; i++) {
                const xPos = padL + (drawW / 10) * i;
                ctx.moveTo(xPos, 0); ctx.lineTo(xPos, drawH);
            }
            ctx.stroke();

            drawFunc(ctx, w, h, padL, padB, drawW, drawH);

            if (isRawInputMode) {
                ctx.font = 'bold 10px monospace';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'top';
                ctx.fillStyle = 'rgba(163, 255, 18, 0.85)';
                ctx.fillText(window.t("RAW (ESC)"), padL + drawW / 2, 6);
            }
        };

        // 🟢 PHYSICAL DPI 기준(1600 DPI) 정규화 속도 & AE 바이패스 판정 (두 그래프 공용)
        const realDpi = Math.max(100, parseFloat(document.getElementById('v-m-real-dpi')?.value) || 1600);
        const normMouseSpeed = liveMouseSpeed / (realDpi / 1600.0);

        const mFilterFull = parseFloat(document.getElementById('i-m-f-full')?.value || "0") || 0;
        let mFilterOff = parseFloat(document.getElementById('i-m-f-off')?.value || "0") || 0;
        const mMinWeight = parseFloat(document.getElementById('i-m-min-wt')?.value || "0") || 0;
        const mStabPower = parseFloat(document.getElementById('i-m-stab-pw')?.value || "0") || 0;
        if (mFilterOff <= mFilterFull) mFilterOff = mFilterFull + 0.01;

        const isMouseAeBypass = isRawInputMode && (mStabPower > 0.0) && (normMouseSpeed > mFilterOff);
        const nowMouseT = performance.now();
        if (isMouseAeBypass) mouseBypassHoldUntil = nowMouseT + 250;
        const showMouseBypass = isMouseAeBypass || (isRawInputMode && nowMouseT < mouseBypassHoldUntil);

        // 🟢 1. AE Filter (마찰력 해제) 그래프 그리기
        drawCanvas('aeFilterCanvas', (ctx, w, h, padL, padB, drawW, drawH) => {
            const maxDrawX = window.getGraphAxisLock ? window.getGraphAxisLock('aeFilterCanvas', Math.max(mFilterOff * 1.2, 5.0)) : Math.max(mFilterOff * 1.2, 5.0);
            const mapX = (x) => padL + (x / maxDrawX) * drawW;
            const mapY = (val) => drawH - ((val / 1.15) * drawH);

            const getFriction = (s) => {
                if (s <= mFilterFull) return mStabPower;
                if (s >= mFilterOff) return mStabPower * mMinWeight;
                let t = (s - mFilterFull) / (mFilterOff - mFilterFull);
                let drop = t * t * (3.0 - 2.0 * t);
                let weight = 1.0 - (drop * (1.0 - mMinWeight));
                return mStabPower * weight;
            };

            ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
            ctx.fillText("1.0", padL - 5, mapY(1.0));
            ctx.fillText("0.5", padL - 5, mapY(0.5));
            ctx.fillText("0.0", padL - 5, mapY(0.0));
            
            ctx.textAlign = 'center'; ctx.textBaseline = 'top';
            for(let i=0; i<10; i+=2) {
                let xVal = (maxDrawX / 10) * i;
                ctx.fillText(xVal.toFixed(1), mapX(xVal), drawH + 5);
            }
            ctx.textAlign = 'right'; ctx.fillText("speed", w - 5, drawH + 5);

            ctx.strokeStyle = '#ffcc00'; 
            ctx.lineWidth = 3;
            ctx.beginPath();
            for (let x = 0; x <= drawW; x++) {
                const s = (x / drawW) * maxDrawX;
                const y = getFriction(s);
                if (x === 0) ctx.moveTo(mapX(s), mapY(y));
                else ctx.lineTo(mapX(s), mapY(y));
            }
            ctx.stroke();
            
            if (normMouseSpeed > 0.01) {
                const cx = Math.min(w - 6, mapX(normMouseSpeed));
                const dotYVal = isMouseAeBypass ? 0.0 : getFriction(normMouseSpeed);
                ctx.shadowColor = isMouseAeBypass ? '#ffcc00' : '#fff';
                ctx.shadowBlur = 10;
                ctx.fillStyle = isMouseAeBypass ? '#ffcc00' : '#fff';
                ctx.beginPath(); ctx.arc(cx, mapY(dotYVal), 5, 0, Math.PI * 2); ctx.fill();
                ctx.shadowBlur = 0;
            }

            if (isRawInputMode) {
                ctx.font = 'bold 10px monospace';
                ctx.textAlign = 'left';
                ctx.textBaseline = 'top';
                ctx.fillStyle = '#aaa';
                ctx.fillText(`SPD ${normMouseSpeed.toFixed(2)}`, padL + 6, 6);

                if (showMouseBypass) {
                    ctx.textAlign = 'right';
                    ctx.fillStyle = '#ffcc00';
                    ctx.fillText('BYPASS', w - 6, 6);
                }
            }

            if (window.drawGraphHandles) {
                window.drawGraphHandles('aeFilterCanvas', ctx, { w, h, padL, padB, drawW, drawH, maxDrawX, mapX, mapY, isDisabled: false });
            }
        });

        // 🟢 2. Fine Tuning (서스펜션 1단 기어) 그래프 그리기
        drawCanvas('fineTuningCanvas', (ctx, w, h, padL, padB, drawW, drawH) => {
            const uiPow = parseFloat(document.getElementById('i-m-hw-fine-pow')?.value || "0.0");
            const uiOffset = parseFloat(document.getElementById('i-m-hw-fine-offset')?.value || "0.0"); 
            const smoothRange = parseFloat(document.getElementById('i-m-hw-fine-rng')?.value || "0.0");
            const isFineActive = (uiPow > 0.001 && smoothRange > 0.001);
            
            const startVal = isFineActive ? (1.0 - uiPow) : 1.0; 
            const plotOffset = isFineActive ? uiOffset : 0.0; 
            const plotRange = isFineActive ? smoothRange : 0.001;

            const effRange = plotRange - plotOffset;
            const endPoint = Math.max(plotOffset + 0.1, plotRange); 
            const maxDrawX = window.getGraphAxisLock ? window.getGraphAxisLock('fineTuningCanvas', Math.max(endPoint * 1.5, 5.0)) : Math.max(endPoint * 1.5, 5.0);

            const mapX = (x) => padL + (x / maxDrawX) * drawW;
            const mapY = (val) => drawH - ((val / 1.15) * drawH);

            const hwFineType = document.getElementById('i-m-hw-fine-type')?.value || "LINEAR";
            const plotPow = isFineActive ? (1.0 + uiPow * 2.0) : 1.0; 

            const getCurve = (s) => {
                if (!isFineActive) return 1.0;   
                if (s <= plotOffset) return startVal; 
                if (effRange <= 0.001) return 1.0; 
                let effSpeed = s - plotOffset;
                if (effSpeed >= effRange) return 1.0;     
                let norm = effSpeed / effRange;
                if (hwFineType === "LINEAR") {
                    return startVal + (uiPow * norm); 
                } else if (hwFineType === "SOFT_LINEAR") {
                    let smoothedNorm = norm * norm * (3.0 - 2.0 * norm);
                    return startVal + (uiPow * smoothedNorm);
                } else {
                    return startVal + (uiPow * Math.pow(norm, plotPow - 1.0));  
                }
            };

            ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
            ctx.fillText("1.0x", padL - 5, mapY(1.0));
            ctx.fillText("0.5x", padL - 5, mapY(0.5));
            ctx.fillText("0.0", padL - 5, mapY(0.0));
            
            ctx.textAlign = 'center'; ctx.textBaseline = 'top';
            for(let i=0; i<10; i+=2) {
                let xVal = (maxDrawX / 10) * i;
                ctx.fillText(xVal.toFixed(1), mapX(xVal), drawH + 5);
            }
            ctx.textAlign = 'right'; ctx.fillText("speed", w - 5, drawH + 5);

            ctx.strokeStyle = isFineActive ? '#a3ff12' : '#555'; 
            ctx.lineWidth = 3;
            ctx.beginPath();
            for (let x = 0; x <= drawW; x++) {
                const s = (x / drawW) * maxDrawX;
                const y = getCurve(s);
                if (x === 0) ctx.moveTo(mapX(s), mapY(y));
                else ctx.lineTo(mapX(s), mapY(y));
            }
            ctx.stroke();

            const curMult = (isFineActive && !isMouseAeBypass) ? getCurve(normMouseSpeed) : 1.0;
            if (normMouseSpeed > 0.01) {
                const cx = Math.min(w - 6, mapX(normMouseSpeed));
                const bypassDot = isFineActive && isMouseAeBypass;
                ctx.shadowColor = bypassDot ? '#ffcc00' : (isFineActive ? '#fff' : 'transparent');
                ctx.shadowBlur = (bypassDot || isFineActive) ? 10 : 0;
                ctx.fillStyle = bypassDot ? '#ffcc00' : (isFineActive ? '#fff' : '#888');
                ctx.beginPath(); ctx.arc(cx, mapY(curMult), 5, 0, Math.PI * 2); ctx.fill();
                ctx.shadowBlur = 0;
            }

            if (isRawInputMode) {
                ctx.font = 'bold 10px monospace';
                ctx.textAlign = 'left';
                ctx.textBaseline = 'top';
                ctx.fillStyle = '#aaa';
                ctx.fillText(`SPD ${normMouseSpeed.toFixed(2)} → ${curMult.toFixed(2)}x`, padL + 6, 6);

                if (isFineActive && showMouseBypass) {
                    ctx.textAlign = 'right';
                    ctx.fillStyle = '#ffcc00';
                    ctx.fillText('BYPASS', w - 6, 6);
                }
            }

            if (window.drawGraphHandles) {
                window.drawGraphHandles('fineTuningCanvas', ctx, { w, h, padL, padB, drawW, drawH, maxDrawX, mapX, mapY, isDisabled: !isFineActive });
            }
        });

        requestAnimationFrame(drawTuningVisualizers);
    }
    
    // 엔진 가동 시작
    drawTuningVisualizers();


function drawPCVisualizers() {
    const viewAdv = document.getElementById('view-adv');
    if (!viewAdv || viewAdv.style.display === 'none') {
        requestAnimationFrame(drawPCVisualizers);
        return;
    }

    // 🟢 자이로 정지 시 라이브 속도 부드럽게 0 복귀 + 250ms BYPASS 시각 유지
    const nowT = performance.now();
    if (nowT - lastGyroMoveTime > 50) {
        liveGyroAeSpd *= 0.75;
        liveGyroFineSpd *= 0.75;
        liveGyroPadSpd *= 0.75;
        if (liveGyroAeSpd < 0.005) liveGyroAeSpd = 0;
        if (liveGyroFineSpd < 0.005) liveGyroFineSpd = 0;
        if (liveGyroPadSpd < 0.005) liveGyroPadSpd = 0;
        liveGyroAeBypass = false;
    }
    const showGyroBypass = liveGyroAeBypass || (nowT < gyroBypassHoldUntil);

    const drawCanvas = (canvasId, drawFunc) => {
        const canvas = document.getElementById(canvasId);
        if (!canvas) return;
        
        if (canvas.width !== canvas.offsetWidth && canvas.offsetWidth > 0) {
            canvas.width = canvas.offsetWidth;
            canvas.height = canvas.offsetHeight;
        }
        
        const ctx = canvas.getContext('2d');
        const w = canvas.width;
        const h = canvas.height;
        const padL = 35, padB = 25, drawW = w - padL, drawH = h - padB;

        ctx.fillStyle = '#111';
        ctx.fillRect(0, 0, w, h);

        ctx.strokeStyle = '#333'; ctx.lineWidth = 1; ctx.beginPath();
        ctx.fillStyle = '#888'; ctx.font = '10px "Segoe UI"';
        
        for (let i = 0; i <= 5; i++) {
            const yPos = drawH - (drawH / 5) * i;
            ctx.moveTo(padL, yPos); ctx.lineTo(w, yPos);
        }
        for (let i = 0; i <= 10; i++) {
            const xPos = padL + (drawW / 10) * i;
            ctx.moveTo(xPos, 0); ctx.lineTo(xPos, drawH);
        }
        ctx.stroke();

        drawFunc(ctx, w, h, padL, padB, drawW, drawH);
    };

    // 1. PC AE Filter (마찰력)
    drawCanvas('pcAeFilterCanvas', (ctx, w, h, padL, padB, drawW, drawH) => {
        const fMode = document.getElementById('i-fmode')?.value;
        const isAE = (fMode === 'AE');
        
        const filterFull = parseFloat(document.getElementById('i-f-full')?.value || "0") || 0;
        let filterOff = parseFloat(document.getElementById('i-f-off')?.value || "0") || 0;
        const minWeight = parseFloat(document.getElementById('i-min-wt')?.value || "0") || 0;
        const stabPower = parseFloat(document.getElementById('i-stab-pw')?.value || "0") || 0;
        const isAeActive = isAE && (stabPower > 0.0);

        if (filterOff <= filterFull) filterOff = filterFull + 0.01;

        const maxDrawX = window.getGraphAxisLock ? window.getGraphAxisLock('pcAeFilterCanvas', Math.max(filterOff * 1.2, 5.0)) : Math.max(filterOff * 1.2, 5.0);
        const mapX = (x) => padL + (x / maxDrawX) * drawW;
        const mapY = (val) => drawH - ((val / 1.15) * drawH);

        const getFriction = (s) => {
            if (!isAE) return 1.0;
            if (s <= filterFull) return stabPower;
            if (s >= filterOff) return stabPower * minWeight;
            let t = (s - filterFull) / (filterOff - filterFull);
            let drop = t * t * (3.0 - 2.0 * t);
            let weight = 1.0 - (drop * (1.0 - minWeight));
            return stabPower * weight;
        };

        ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
        ctx.fillText("1.0", padL - 5, mapY(1.0));
        ctx.fillText("0.5", padL - 5, mapY(0.5));
        ctx.fillText("0.0", padL - 5, mapY(0.0));
        
        ctx.textAlign = 'center'; ctx.textBaseline = 'top';
                    for(let i=0; i<10; i+=2) {
            let xVal = (maxDrawX / 10) * i;
            ctx.fillText(xVal.toFixed(1), mapX(xVal), drawH + 5);
        }
        ctx.textAlign = 'right'; ctx.fillText("speed(cts/ms)", w - 5, drawH + 5);

        ctx.strokeStyle = isAE ? '#ffcc00' : '#555'; 
        ctx.lineWidth = 3;
        ctx.beginPath();
        for (let x = 0; x <= drawW; x++) {
            const s = (x / drawW) * maxDrawX;
            const y = getFriction(s);
            if (x === 0) ctx.moveTo(mapX(s), mapY(y));
            else ctx.lineTo(mapX(s), mapY(y));
        }
        ctx.stroke();
        
        if (liveGyroAeSpd > 0.01) {
            const cx = Math.min(w - 6, mapX(liveGyroAeSpd));
            const bypassDot = isAeActive && liveGyroAeBypass;
            const dotYVal = bypassDot ? 0.0 : getFriction(liveGyroAeSpd);
            ctx.shadowColor = bypassDot ? '#ffcc00' : (isAE ? '#fff' : 'transparent'); 
            ctx.shadowBlur = (bypassDot || isAE) ? 10 : 0; 
            ctx.fillStyle = bypassDot ? '#ffcc00' : (isAE ? '#fff' : '#888');
            ctx.beginPath(); ctx.arc(cx, mapY(dotYVal), 5, 0, Math.PI * 2); ctx.fill();
            ctx.shadowBlur = 0;
        }

        // 상단 이동속도 & BYPASS HUD
        ctx.font = 'bold 10px monospace';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillStyle = '#aaa';
        ctx.fillText(`SPD ${liveGyroAeSpd.toFixed(2)} cts/ms`, padL + 6, 5);

        if (isAeActive && showGyroBypass) {
            ctx.textAlign = 'right';
            ctx.fillStyle = '#ffcc00';
            ctx.fillText('BYPASS', w - 8, 5);
        }

        if (window.drawGraphHandles) {
            window.drawGraphHandles('pcAeFilterCanvas', ctx, { w, h, padL, padB, drawW, drawH, maxDrawX, mapX, mapY, isDisabled: !isAE });
        }
    });

    // 2. 통합 Gyro Fine-Tuning (KBM / 가상패드 스틱 공용, Power=0 자동 바이패스)
    drawCanvas('pcGyroFineCanvas', (ctx, w, h, padL, padB, drawW, drawH) => {
        const isStick = (typeof window.isStickGyroModeNow === 'function') && window.isStickGyroModeNow();
        const uiPow = parseFloat(document.getElementById('i-g-fine-pow')?.value || "0.0") || 0;
        const uiOffset = parseFloat(document.getElementById('i-g-fine-offset')?.value || "0.0") || 0;
        const smoothRange = parseFloat(document.getElementById('i-g-fine-rng')?.value || "0.0") || 0;
        const isValid = (uiPow > 0.001 && smoothRange > 0.001);

        const startVal = isValid ? (1.0 - uiPow) : 1.0;
        const plotOffset = isValid ? uiOffset : 0.0;
        const plotRange = isValid ? smoothRange : 0.001;

        const effRange = plotRange - plotOffset;
        const endPoint = Math.max(plotOffset + 0.1, plotRange);
        const defaultMaxX = isStick ? 100.0 : 5.0;
        const maxDrawX = window.getGraphAxisLock ? window.getGraphAxisLock('pcGyroFineCanvas', Math.max(endPoint * 1.5, defaultMaxX)) : Math.max(endPoint * 1.5, defaultMaxX);

        const mapX = (x) => padL + (x / maxDrawX) * drawW;
        const mapY = (val) => drawH - ((val / 1.15) * drawH);

        const fineType = document.getElementById('i-g-fine-type')?.value || "LINEAR";
        const plotPow = isValid ? (1.0 + uiPow * 2.0) : 1.0;

        const getCurve = (s) => {
            if (!isValid) return 1.0;
            if (s <= plotOffset) return startVal;
            if (effRange <= 0.001) return 1.0;
            let effSpeed = s - plotOffset;
            if (effSpeed >= effRange) return 1.0;
            let norm = effSpeed / effRange;
            if (fineType === "LINEAR") {
                return startVal + (uiPow * norm);
            } else if (fineType === "SOFT_LINEAR") {
                let smoothedNorm = norm * norm * (3.0 - 2.0 * norm);
                return startVal + (uiPow * smoothedNorm);
            } else {
                return startVal + (uiPow * Math.pow(norm, plotPow - 1.0));
            }
        };

        ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
        ctx.fillText("1.0x", padL - 5, mapY(1.0));
        ctx.fillText("0.5x", padL - 5, mapY(0.5));
        ctx.fillText("0.0", padL - 5, mapY(0.0));

        ctx.textAlign = 'center'; ctx.textBaseline = 'top';
        for (let i = 0; i < 10; i += 2) {
            let xVal = (maxDrawX / 10) * i;
            ctx.fillText(isStick ? xVal.toFixed(0) : xVal.toFixed(1), mapX(xVal), drawH + 5);
        }
        ctx.textAlign = 'right'; ctx.fillText("speed(cts/ms)", w - 5, drawH + 5);

        ctx.strokeStyle = isValid ? '#a3ff12' : '#555';
        ctx.lineWidth = 3;
        ctx.beginPath();
        for (let x = 0; x <= drawW; x++) {
            const s = (x / drawW) * maxDrawX;
            const y = getCurve(s);
            if (x === 0) ctx.moveTo(mapX(s), mapY(y));
            else ctx.lineTo(mapX(s), mapY(y));
        }
        ctx.stroke();

        const liveSpd = isStick ? liveGyroPadSpd : liveGyroFineSpd;
        const curMult = (isValid && !liveGyroAeBypass) ? getCurve(liveSpd) : 1.0;
        if (liveSpd > 0.01) {
            const cx = Math.min(w - 6, mapX(liveSpd));
            const bypassDot = isValid && liveGyroAeBypass;
            ctx.shadowColor = bypassDot ? '#ffcc00' : (isValid ? '#fff' : 'transparent');
            ctx.shadowBlur = (bypassDot || isValid) ? 10 : 0;
            ctx.fillStyle = bypassDot ? '#ffcc00' : (isValid ? '#fff' : '#888');
            ctx.beginPath(); ctx.arc(cx, mapY(curMult), 5, 0, Math.PI * 2); ctx.fill();
            ctx.shadowBlur = 0;
        }

        ctx.font = 'bold 10px monospace';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillStyle = '#aaa';
        ctx.fillText(`SPD ${isStick ? liveSpd.toFixed(1) : liveSpd.toFixed(2)} → ${curMult.toFixed(2)}x`, padL + 6, 5);

        if (isValid && showGyroBypass) {
            ctx.textAlign = 'right';
            ctx.fillStyle = '#ffcc00';
            ctx.fillText('BYPASS', w - 8, 5);
        }

        if (window.drawGraphHandles) {
            window.drawGraphHandles('pcGyroFineCanvas', ctx, { w, h, padL, padB, drawW, drawH, maxDrawX, mapX, mapY, isStickMode: isStick, isDisabled: false });
        }
    });

    requestAnimationFrame(drawPCVisualizers);
}

// 앱 실행 시 시각화 엔진 동시 가동
drawPCVisualizers();


// ==========================================
// 🟢 [신규] 햅틱 EQ 실시간 오실로스코프 렌더링 엔진
// ==========================================
let hapticHistory = [];
const MAX_HAPTIC_FRAMES = 120; // 약 2초간의 타임라인 기록 버퍼

ipcRenderer.on('haptic-meter', (e, d) => {
    hapticHistory.push(d);
    if (hapticHistory.length > MAX_HAPTIC_FRAMES) {
        hapticHistory.shift();
    }
});

function drawHapticScope() {
    const canvas = document.getElementById('hapticScopeCanvas');
    const viewHaptic = document.getElementById('view-haptic');

    // 🟢 [성능 최적화] 햅틱 탭을 보고 있지 않을 때는 그리기 연산을 100% 쉬어감
    if (!canvas || !viewHaptic || viewHaptic.style.display === 'none') {
        requestAnimationFrame(drawHapticScope);
        return;
    }

    if (canvas.width !== canvas.offsetWidth && canvas.offsetWidth > 0) {
        canvas.width = canvas.offsetWidth;
        canvas.height = canvas.offsetHeight;
    }

    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    const padL = 35;
    const padB = 20;
    const drawW = w - padL;
    const drawH = h - padB;

    // 1. 다크 배경 클리어
    ctx.fillStyle = '#111';
    ctx.fillRect(0, 0, w, h);

    // 2. 가로 눈금 그리드 (0.0 ~ 1.0)
    ctx.strokeStyle = '#222';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.fillStyle = '#666';
    ctx.font = '9px "Segoe UI"';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    for (let i = 0; i <= 4; i++) {
        const yPos = drawH - (drawH / 4) * i;
        ctx.moveTo(padL, yPos);
        ctx.lineTo(w, yPos);
        ctx.fillText((0.25 * i).toFixed(2), padL - 5, yPos);
    }
    ctx.stroke();

    // 3. 현재 유저의 슬라이더 Threshold 수평 점선 렌더링
    const lowTh = parseFloat(document.getElementById('i-h-low-th')?.value || '0.35');
    const highTh = parseFloat(document.getElementById('i-h-high-th')?.value || '0.25');
    const mapY = (val) => drawH - (Math.max(0, Math.min(1.0, val)) * drawH);

    ctx.save();
    ctx.setLineDash([4, 4]);

    // 저음 임계값 (초록 점선)
    ctx.strokeStyle = 'rgba(163, 255, 18, 0.6)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(padL, mapY(lowTh));
    ctx.lineTo(w, mapY(lowTh));
    ctx.stroke();

    // 고음 임계값 (노랑 점선)
    ctx.strokeStyle = 'rgba(255, 204, 0, 0.6)';
    ctx.beginPath();
    ctx.moveTo(padL, mapY(highTh));
    ctx.lineTo(w, mapY(highTh));
    ctx.stroke();
    ctx.restore();

    // 점선 오른쪽 이름표 라벨
    ctx.font = 'bold 9px "Segoe UI"';
    ctx.textAlign = 'right';
    ctx.fillStyle = '#a3ff12';
    ctx.fillText(`LOW TH (${lowTh.toFixed(2)})`, w - 8, mapY(lowTh) - 6);
    ctx.fillStyle = '#ffcc00';
    ctx.fillText(`HIGH TH (${highTh.toFixed(2)})`, w - 8, mapY(highTh) - 6);

    // 4. 시간축 궤적 파형 그리기 (좌 -> 우로 흐르는 타임라인)
    if (hapticHistory.length > 1) {
        const stepX = drawW / (MAX_HAPTIC_FRAMES - 1);
        const startOffset = (MAX_HAPTIC_FRAMES - hapticHistory.length) * stepX;

        // 🟢 저음 (Low Energy) - 형광 초록 파형
        ctx.strokeStyle = '#a3ff12';
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        for (let i = 0; i < hapticHistory.length; i++) {
            const x = padL + startOffset + (i * stepX);
            const y = mapY(hapticHistory[i].low);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.stroke();

        // 🟡 고음 (High Treble) - 옐로 골드 파형
        ctx.strokeStyle = '#ffcc00';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        for (let i = 0; i < hapticHistory.length; i++) {
            const x = padL + startOffset + (i * stepX);
            const y = mapY(hapticHistory[i].high);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.stroke();
    }

    // 5. 상단 범례 표기
    ctx.textAlign = 'left';
    ctx.font = 'bold 10px "Segoe UI"';
    ctx.fillStyle = '#a3ff12';
    ctx.fillText('■ LOW ENERGY (LEFT MOTOR)', padL + 10, 16);
    ctx.fillStyle = '#ffcc00';
    ctx.fillText('■ HIGH TREBLE (RIGHT MOTOR)', padL + 195, 16);

    requestAnimationFrame(drawHapticScope);
}

drawHapticScope();

// ==========================================
// 🟢 [통합] 마우스 & 자이로 미세조정 자동 캘리브레이션 엔진
// ==========================================
window.addEventListener('DOMContentLoaded', () => {
    const openMouseBtn = document.getElementById('openMicroCalibBtn');
    const openGyroBtn = document.getElementById('openGyroMicroCalibBtn');
    const modal = document.getElementById('micro-calib-modal');
    const closeBtn = document.getElementById('mc-close-btn');
    const canvas = document.getElementById('mc-canvas');
    const titleEl = document.getElementById('mc-step-title');
    const descEl = document.getElementById('mc-step-desc');
    const progEl = document.getElementById('mc-progress');
    const resPanel = document.getElementById('mc-result-panel');
    const resFullEl = document.getElementById('mc-res-full');
    const resOffEl = document.getElementById('mc-res-off');
    const resMinWtEl = document.getElementById('mc-res-minwt');
    const resStabEl = document.getElementById('mc-res-stab');
    const retryBtn = document.getElementById('mc-retry-btn');
    const applyBtn = document.getElementById('mc-apply-btn');
    const presetBtns = document.querySelectorAll('.mcalib-preset-btn:not(.mcalib-fine-btn)');
    const finePresetBtns = document.querySelectorAll('.mcalib-fine-btn');
    const applyFineCb = document.getElementById('mc-apply-fine-cb');
    const finePreviewEl = document.getElementById('mc-fine-preview');
    const finePresetRow = document.getElementById('mc-fine-preset-row');
    const speedSlider = document.getElementById('i-mc-speed');
    const speedValEl = document.getElementById('v-mc-speed');
    const sizeSlider = document.getElementById('i-mc-size');
    const sizeValEl = document.getElementById('v-mc-size');
    const mcDpiInput = document.getElementById('v-mc-dpi');
    const mcDpiLabel = document.getElementById('mc-dpi-label');
    const mcDpiBadge = document.getElementById('mc-dpi-scale-badge');

    if (!modal || !canvas) return;

    // 🟢 표적 속도 배율 & 크기(반지름) 실시간 제어
    let targetSpeedMult = 1.0;
    let targetRadius = 6.0;

    if (speedSlider) {
        speedSlider.addEventListener('input', (e) => {
            targetSpeedMult = parseFloat(e.target.value) || 1.0;
            if (speedValEl) speedValEl.innerText = `${targetSpeedMult.toFixed(2)}x`;
        });
    }
    if (sizeSlider) {
        sizeSlider.addEventListener('input', (e) => {
            targetRadius = parseFloat(e.target.value) || 6.0;
            if (sizeValEl) sizeValEl.innerText = `${targetRadius.toFixed(1)}px`;
        });
    }

    const ctx = canvas.getContext('2d');
    const REST_MS = 2000;
    const MICRO_MS = 12000;

    let calibTarget = 'MOUSE'; // 'MOUSE' | 'GYRO'
    let phase = 'IDLE'; // IDLE | REST | MICRO | DONE
    let phaseStart = 0;
    let rafId = null;
    let backupCfg = null;
    let applied = false;

    // 1ms 시뮬레이션 버퍼
    let simLastT = 0;
    let simAeRef = 0;
    let tickDx = 0;
    let tickDy = 0;
    let restSamples = [];
    let microSamples = [];
    let onTargetMicroSamples = [];
    let microTotalFrames = 0;
    let microHitFrames = 0;
    let restReversals = 0;
    let restAccX = 0, restAccY = 0;
    let prevSignX = 0, prevSignY = 0;
    let cursorX = 0, cursorY = 0;
    let rawCursorX = 0, rawCursorY = 0;

    // 🟢 PHYSICAL DPI(마우스) / GYRO DPI × 0.84(자이로) 기준 정규화 (1600 DPI = 1.0x)
    const GYRO_DPI_SCALE = 0.84;

    const getCalibDpi = () => {
        if (calibTarget === 'MOUSE') {
            return Math.max(100, parseFloat(document.getElementById('v-m-real-dpi')?.value) || 1600);
        }
        return Math.max(400, parseFloat(document.getElementById('v-dpi')?.value) || 1600);
    };

    const getCalibDpiScale = () => {
        const base = getCalibDpi() / 1600.0;
        return (calibTarget === 'GYRO') ? (base * GYRO_DPI_SCALE) : base;
    };

    const syncModalDpiUI = () => {
        const dpi = getCalibDpi();
        const effDpi = (calibTarget === 'GYRO') ? (dpi * GYRO_DPI_SCALE) : dpi;
        const scale = effDpi / 1600.0;
        if (mcDpiLabel) {
            mcDpiLabel.innerText = (calibTarget === 'MOUSE')
                ? 'PHYSICAL DPI (기준 해상도 동기화)'
                : 'GYRO DPI (자이로 감도 기준 동기화)';
        }
        if (mcDpiInput && document.activeElement !== mcDpiInput) {
            mcDpiInput.value = dpi;
        }
        if (mcDpiBadge) {
            mcDpiBadge.innerText = (calibTarget === 'GYRO')
                ? `유효 ${Math.round(effDpi)} (${scale.toFixed(2)}x)`
                : `${scale.toFixed(2)}x (1600 기준)`;
        }
    };

    if (mcDpiInput) {
        const applyModalDpiChange = (rawVal, shouldClamp) => {
            let num = parseFloat(rawVal);
            if (isNaN(num)) return;
            if (shouldClamp) {
                const minDpi = (calibTarget === 'MOUSE') ? 100 : 400;
                num = Math.max(minDpi, Math.min(32000, Math.round(num)));
                mcDpiInput.value = num;
            } else if (num < 100) {
                return;
            }

            if (calibTarget === 'MOUSE') {
                const mainDpi = document.getElementById('v-m-real-dpi');
                if (mainDpi) mainDpi.value = num;
                ipcRenderer.send('update-mouse-tuning', { M_REAL_DPI: num });
                if (mcDpiBadge) mcDpiBadge.innerText = `${(num / 1600.0).toFixed(2)}x (1600 기준)`;
            } else {
                const gRange = document.getElementById('i-dpi');
                const gNum = document.getElementById('v-dpi');
                if (gRange) gRange.value = num;
                if (gNum) gNum.value = num;
                ipcRenderer.send('update-config', { DPI: num });

                const effDpi = num * GYRO_DPI_SCALE;
                if (mcDpiBadge) {
                    mcDpiBadge.innerText = `유효 ${Math.round(effDpi)} (${(effDpi / 1600.0).toFixed(2)}x)`;
                }
            }
        };

        mcDpiInput.addEventListener('input', (e) => applyModalDpiChange(e.target.value, false));
        mcDpiInput.addEventListener('change', (e) => applyModalDpiChange(e.target.value, true));
    }

    // 🟢 현재 시각 기준 표적 중심 좌표 계산 헬퍼
    const getTargetPos = (now) => {
        const w = canvas.width, h = canvas.height;
        const t = (now - phaseStart) / 1000;
        const ampScale = Math.min(1.5, 0.5 + targetSpeedMult * 0.5);
        return {
            gx: (w / 2) + Math.sin(t * 1.4 * targetSpeedMult) * (55 * ampScale),
            gy: (h / 2) + Math.cos(t * 2.1 * targetSpeedMult) * (18 * ampScale)
        };
    };

    // 산출 결과 상태 (FILTER OFF는 0 기준, 파인튜닝은 마우스/자이로 분리 수식)
    let calcResult = {
        full: 0.16, off: 0, baseStab: 0.60, feelOffset: 0,
        baseFinePow: 0.20, fineLevel: 0, fineRange: 0.50
    };

    const percentile = (arr, p) => {
        if (!arr.length) return 0;
        const sorted = [...arr].sort((a, b) => a - b);
        const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
        return sorted[idx];
    };

    const cleanNum = (v, decimals = 2) => {
        const n = Number(v);
        if (!Number.isFinite(n)) return 0;
        return Number(n.toFixed(decimals));
    };

    const roundStep = (v, step, decimals = 2) => {
        if (!Number.isFinite(v) || step <= 0) return 0;
        return cleanNum(Math.round(v / step) * step, decimals);
    };

    const getFineTuningCalc = () => {
        if (calibTarget === 'MOUSE') {
            // 마우스(초동 계단감 미세 보정): 1/4 축소 (동글 최소 단위 0.05 기준)
            const pow = cleanNum(
                Math.min(0.15, Math.max(0.05, roundStep(calcResult.baseFinePow + (calcResult.fineLevel * 0.05), 0.05, 2))),
                2
            );
            const rng = cleanNum(Math.min(12.75, Math.max(0.05, roundStep(calcResult.full * 0.5, 0.05, 2))), 2);
            return { pow, offset: 0, rng };
        } else {
            // 자이로: 표준 ~0.50 / 가볍게 ~0.25 / 단단하게 ~0.75, Smooth Range = 측정된 filterOff, Offset은 유저 값 보존
            const pow = cleanNum(
                Math.min(0.85, Math.max(0.20, roundStep(calcResult.baseFinePow + (calcResult.fineLevel * 0.25), 0.01, 2))),
                2
            );
            const rng = cleanNum(Math.max(0.16, roundStep(calcResult.off, 0.02, 2)), 2);
            return { pow, offset: null, rng };
        }
    };

    const updateResultUI = () => {
        const cleanFull = cleanNum(calcResult.full, 2);
        const cleanOff = cleanNum(calcResult.off, 2);
        const isGyroCal = (calibTarget === 'GYRO');
        const stab = isGyroCal
            ? cleanNum(Math.min(0.95, Math.max(0.50, roundStep(calcResult.baseStab + calcResult.feelOffset, 0.005, 3))), 3)
            : cleanNum(Math.min(0.90, Math.max(0.20, roundStep(calcResult.baseStab + calcResult.feelOffset, 0.05, 2))), 2);
        calcResult.full = cleanFull;
        calcResult.off = cleanOff;
        resFullEl.innerText = cleanFull.toFixed(2);
        resOffEl.innerText = cleanOff.toFixed(2);
        resStabEl.innerText = isGyroCal ? String(stab) : stab.toFixed(2);

        if (resMinWtEl) {
            const curMinWt = document.getElementById(calibTarget === 'MOUSE' ? 'v-m-min-wt' : 'v-min-wt')?.value ?? '0';
            resMinWtEl.innerText = `${curMinWt} (유지)`;
        }

        if (finePreviewEl && applyFineCb) {
            if (applyFineCb.checked) {
                const ft = getFineTuningCalc();
                finePreviewEl.innerText = `POW ${ft.pow.toFixed(2)} / RNG ${ft.rng.toFixed(2)}`;
                finePreviewEl.style.color = 'var(--accent)';
            } else {
                finePreviewEl.innerText = 'OFF';
                finePreviewEl.style.color = '#666';
            }
        }
        return stab;
    };

    if (applyFineCb) {
        applyFineCb.addEventListener('change', () => {
            if (finePresetRow) finePresetRow.style.display = applyFineCb.checked ? 'flex' : 'none';
            updateResultUI();
        });
    }

    finePresetBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            finePresetBtns.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            calcResult.fineLevel = parseInt(btn.dataset.fine || '0', 10);
            updateResultUI();
        });
    });

    const sendTempBypass = () => {
        if (calibTarget === 'MOUSE') {
            backupCfg = {
                M_FILTER_FULL: parseFloat(document.getElementById('v-m-f-full')?.value || '0.0'),
                M_FILTER_OFF: parseFloat(document.getElementById('v-m-f-off')?.value || '0.0'),
                M_MIN_WEIGHT: parseFloat(document.getElementById('v-m-min-wt')?.value || '0.0'),
                M_STAB_POWER: parseFloat(document.getElementById('v-m-stab-pw')?.value || '0.0'),
                M_HW_FINE_POWER: parseFloat(document.getElementById('v-m-hw-fine-pow')?.value || '0.0')
            };
            ipcRenderer.send('update-mouse-tuning', {
                M_STAB_POWER: 0.0,
                M_HW_FINE_POWER: 0.0
            });
        } else {
            ipcRenderer.send('gyro-micro-calib-state', true);
        }
    };

    const restoreBackup = () => {
        if (calibTarget === 'MOUSE') {
            if (backupCfg && !applied) {
                ipcRenderer.send('update-mouse-tuning', backupCfg);
            }
            backupCfg = null;
        } else {
            ipcRenderer.send('gyro-micro-calib-state', false);
        }
    };

    const resetVisual = () => {
        phase = 'IDLE';
        progEl.style.width = '0%';
        resPanel.style.display = 'none';
        titleEl.innerText = (calibTarget === 'MOUSE')
            ? '캔버스를 클릭해 측정을 시작하세요'
            : '캔버스 클릭 또는 패드 Cross(A) 버튼으로 측정을 시작하세요';
        titleEl.style.color = '#fff';
        if (calibTarget === 'MOUSE') {
            descEl.innerHTML = "1단계: 2초간 정지 홀딩 (수전증 측정) → 2단계: 본인이 생각하는 가장 느린 '1의 미세 움직임' 테스트<br>* 측정 중에는 동글 필터가 임시로 0% 바이패스됩니다. (ESC로 언제든 중단)";
        } else {
            descEl.innerHTML = "1단계: 2초간 정지 홀딩 (수전증 측정) → 2단계: 본인이 생각하는 가장 느린 '1의 미세 움직임' 테스트<br>* 기준 AE 필터(0.32 / 0.64 / 0.06 / 0.875)가 적용된 커서로 추적하며, 내부 원시 IMU와 정확도로 최적값을 산출합니다. (ESC 또는 Circle/B로 중단)";
        }
        cursorX = canvas.width / 2;
        cursorY = canvas.height / 2;
        rawCursorX = cursorX;
        rawCursorY = cursorY;
    };

    const closeModal = () => {
        if (document.pointerLockElement === canvas) document.exitPointerLock();
        if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
        restoreBackup();
        modal.style.display = 'none';
    };

    const advanceSimTo = (now) => {
        if (calibTarget !== 'MOUSE') return;
        if (simLastT === 0) { simLastT = now; return; }
        const elapsedMs = Math.min(50, Math.floor(now - simLastT));
        if (elapsedMs <= 0) return;

        const dpiScale = getCalibDpiScale();

        for (let i = 0; i < elapsedMs; i++) {
            const isLast = (i === elapsedMs - 1);
            const dx = isLast ? tickDx : 0;
            const dy = isLast ? tickDy : 0;
            // 🟢 1600 DPI 기준 물리 속도로 정규화하여 DPI 변경 시에도 동일 기준으로 측정
            const normSpeed = Math.sqrt(dx * dx + dy * dy) / dpiScale;

            if (normSpeed === 0) {
                simAeRef *= 0.88;
                if (simAeRef < 0.001) simAeRef = 0;
            } else {
                simAeRef = (normSpeed * 0.20) + (simAeRef * 0.80);
            }

            if (phase === 'REST') {
                if (normSpeed > 0) restSamples.push(simAeRef);
            } else if (phase === 'MICRO') {
                if (simAeRef > 0.05 && simAeRef < 4.0) {
                    microSamples.push(simAeRef);
                    const { gx, gy } = getTargetPos(now);
                    if (Math.hypot(cursorX - gx, cursorY - gy) <= targetRadius * 1.5) {
                        onTargetMicroSamples.push(simAeRef);
                    }
                }
            }
        }
        tickDx = 0;
        tickDy = 0;
        simLastT += elapsedMs;
    };

    // 🟢 마우스 원시 이동 수신 (PHYSICAL DPI 기준 물리 이동거리 1:1 정규화)
    const onRawMove = (e) => {
        if (calibTarget !== 'MOUSE') return;
        if (document.pointerLockElement !== canvas) return;
        if (phase !== 'REST' && phase !== 'MICRO') return;

        const dpiScale = getCalibDpiScale();
        const events = (typeof e.getCoalescedEvents === 'function') ? e.getCoalescedEvents() : [e];
        for (const ev of events) {
            const dx = ev.movementX || 0;
            const dy = ev.movementY || 0;
            tickDx += dx;
            tickDy += dy;

            cursorX = Math.max(20, Math.min(canvas.width - 20, cursorX + (dx * 0.6) / dpiScale));
            cursorY = Math.max(20, Math.min(canvas.height - 20, cursorY + (dy * 0.6) / dpiScale));

            if (phase === 'REST') {
                // 🟢 1600 DPI 기준 1카운트 상당의 물리 이동이 누적될 때만 반전 집계 (고DPI 노이즈 과다 반영 방지)
                restAccX += dx / dpiScale;
                restAccY += dy / dpiScale;
                if (Math.abs(restAccX) >= 1.0) {
                    const sx = Math.sign(restAccX);
                    if (prevSignX !== 0 && sx !== prevSignX) restReversals++;
                    prevSignX = sx;
                    restAccX = 0;
                }
                if (Math.abs(restAccY) >= 1.0) {
                    const sy = Math.sign(restAccY);
                    if (prevSignY !== 0 && sy !== prevSignY) restReversals++;
                    prevSignY = sy;
                    restAccY = 0;
                }
            }
        }
        advanceSimTo(performance.now());
    };

    // 🟢 자이로 IMU 원시 샘플 수신 (main.js 직송, 커서 이동량 DPI 정규화)
    ipcRenderer.on('gyro-micro-calib-sample', (e, s) => {
        if (calibTarget !== 'GYRO') return;
        if (phase !== 'REST' && phase !== 'MICRO') return;

        const dpiScale = getCalibDpiScale();
        simAeRef = s.aeRef || 0;
        cursorX = Math.max(20, Math.min(canvas.width - 20, cursorX + ((s.dx || 0) * 0.85) / dpiScale));
        cursorY = Math.max(20, Math.min(canvas.height - 20, cursorY + ((s.dy || 0) * 0.85) / dpiScale));

        if (phase === 'REST') {
            if (s.hasMove) restSamples.push(simAeRef);
            restReversals += (s.reversals || 0);
        } else if (phase === 'MICRO') {
            if (simAeRef > 0.05 && simAeRef < 20.0) {
                microSamples.push(simAeRef);
                const { gx, gy } = getTargetPos(performance.now());
                if (Math.hypot(cursorX - gx, cursorY - gy) <= targetRadius * 1.5) {
                    onTargetMicroSamples.push(simAeRef);
                }
            }
        }
    });

    const finishCalibration = () => {
        phase = 'DONE';
        if (document.pointerLockElement === canvas) document.exitPointerLock();

        const vRest95 = percentile(restSamples, 0.95);
        const activeMicro = (onTargetMicroSamples.length >= 20) ? onTargetMicroSamples : microSamples;
        const vMicro55 = percentile(activeMicro, 0.55);
        const accPct = (microTotalFrames > 0) ? ((microHitFrames / microTotalFrames) * 100) : 0;

        let filterFull, filterOff, baseStab, baseFinePow;

        if (calibTarget === 'GYRO') {
            // 🟢 자이로 완전 기준값(0.32 / 0.64 / 0.06 / 0.875) 중심 보정 산출
            const BASE_FULL = 0.32;
            const BASE_OFF = 0.64;
            const BASE_STAB = 0.875;

            const rawOff = (vMicro55 > 0.10) ? ((vMicro55 * 0.65) + (BASE_OFF * 0.35)) : BASE_OFF;
            filterOff = Math.min(25.0, Math.max(0.36, roundStep(rawOff, 0.02)));

            const restTarget = (vRest95 > 0.05) ? ((vRest95 * 0.60) + (BASE_FULL * 0.40)) : BASE_FULL;
            const rawFull = ((filterOff * 0.5) * 0.5) + (restTarget * 0.5);
            filterFull = Math.min(filterOff - 0.08, Math.max(0.16, roundStep(rawFull, 0.02)));

            const restDelta = Math.max(-0.08, Math.min(0.05, ((vRest95 - BASE_FULL) / BASE_FULL) * 0.06));
            const accDelta = Math.max(-0.06, Math.min(0.05, ((65.0 - accPct) / 100.0) * 0.10));
            baseStab = Math.min(0.92, Math.max(0.65, roundStep(BASE_STAB + restDelta + accDelta, 0.005, 3)));

            const tremorScore = Math.min(1.0, (restReversals / 12) + (vRest95 / BASE_OFF));
            baseFinePow = roundStep(0.45 + (tremorScore * 0.10), 0.01);
        } else {
            // 🖱️ 마우스 기존 산출 로직 100% 유지
            const rawOff = vMicro55 > 0.10 ? vMicro55 : 0.32;
            filterOff = Math.min(5.0, Math.max(0.16, roundStep(rawOff, 0.02)));

            const rawFull = Math.max(vRest95, filterOff * 0.5);
            filterFull = Math.min(filterOff - 0.04, Math.max(0.06, roundStep(rawFull, 0.02)));

            const tremorScore = Math.min(1.0, (restReversals / 12) + (vRest95 / 0.4));
            baseStab = roundStep(0.45 + (tremorScore * 0.25), 0.05);
            baseFinePow = roundStep(0.04 + (tremorScore * 0.04), 0.05);
        }

        calcResult = {
            full: filterFull, off: filterOff, baseStab, feelOffset: 0,
            baseFinePow, fineLevel: 0, fineRange: filterFull
        };
        presetBtns.forEach(b => b.classList.toggle('active', b.dataset.feel === '0'));
        finePresetBtns.forEach(b => b.classList.toggle('active', b.dataset.fine === '0'));
        updateResultUI();

        progEl.style.width = '100%';
        titleEl.innerText = '측정 완료! 추천 세팅이 산출되었습니다';
        titleEl.style.color = 'var(--accent)';
        descEl.innerText = `DPI: ${getCalibDpi()}  |  정확도: ${accPct.toFixed(1)}%  |  정지 노이즈: ${vRest95.toFixed(2)}  |  미세 이동: ${vMicro55.toFixed(2)}`;
        resPanel.style.display = 'block';
    };

    const renderLoop = () => {
        const now = performance.now();
        if (phase === 'REST' || phase === 'MICRO') {
            advanceSimTo(now);
            const elapsed = now - phaseStart;

            if (phase === 'REST') {
                progEl.style.width = `${Math.min(40, (elapsed / REST_MS) * 40)}%`;
                if (elapsed >= REST_MS) {
                    phase = 'MICRO';
                    phaseStart = now;
                    titleEl.innerText = "2단계: 본인이 생각하는 '1의 미세 움직임'으로 천천히 따라가세요";
                    titleEl.style.color = 'var(--accent)';
                    descEl.innerText = '원거리 헤드라인을 1픽셀씩 맞추듯 가장 느리고 정교하게 움직여 주세요';
                }
            } else if (phase === 'MICRO') {
                progEl.style.width = `${Math.min(100, 40 + (elapsed / MICRO_MS) * 60)}%`;
                if (elapsed >= MICRO_MS) {
                    finishCalibration();
                }
            }
        }

        // 캔버스 렌더링
        const w = canvas.width, h = canvas.height;
        ctx.fillStyle = '#090909';
        ctx.fillRect(0, 0, w, h);

        // 중앙 가이드 십자선
        ctx.strokeStyle = '#1f1f1f';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(w / 2, 0); ctx.lineTo(w / 2, h);
        ctx.moveTo(0, h / 2); ctx.lineTo(w, h / 2);
        ctx.stroke();

        // 2단계 가이드 타겟 (히트박스 명중 시 형광 초록 발광 + 정확도 집계)
        let isOnTarget = false;
        if (phase === 'MICRO') {
            const { gx, gy } = getTargetPos(now);
            const dist = Math.hypot(cursorX - gx, cursorY - gy);
            isOnTarget = (dist <= targetRadius);

            microTotalFrames++;
            if (isOnTarget) microHitFrames++;

            ctx.beginPath();
            ctx.arc(gx, gy, targetRadius, 0, Math.PI * 2);
            if (isOnTarget) {
                ctx.fillStyle = 'rgba(163, 255, 18, 0.22)';
                ctx.fill();
                ctx.strokeStyle = '#a3ff12';
                ctx.lineWidth = 2.0;
            } else {
                ctx.strokeStyle = '#ffcc00';
                ctx.lineWidth = targetRadius <= 4.5 ? 1.2 : 1.5;
            }
            ctx.stroke();
        } else if (phase === 'REST') {
            ctx.beginPath();
            ctx.arc(w / 2, h / 2, Math.max(4, targetRadius), 0, Math.PI * 2);
            ctx.strokeStyle = '#ff4444';
            ctx.lineWidth = 1.5;
            ctx.stroke();
        }

        // 사용자 에임 포인트 (표적 크기에 비례해 자동 축소)
        const dotRadius = Math.max(1.5, Math.min(3.5, targetRadius * 0.42));
        ctx.beginPath();
        ctx.arc(cursorX, cursorY, dotRadius, 0, Math.PI * 2);
        ctx.fillStyle = isOnTarget ? '#ffffff' : '#a3ff12';
        ctx.fill();

        // 실시간 ae_speed_ref 및 정확도 표시
        ctx.fillStyle = '#888';
        ctx.font = '11px monospace';
        ctx.textAlign = 'left';
        ctx.fillText(`ae_speed_ref: ${simAeRef.toFixed(2)} cts/ms`, 12, 20);

        if (phase === 'MICRO' || phase === 'DONE') {
            const liveAcc = (microTotalFrames > 0) ? ((microHitFrames / microTotalFrames) * 100) : 0;
            ctx.fillStyle = isOnTarget ? '#a3ff12' : '#ffcc00';
            ctx.textAlign = 'right';
            ctx.fillText(`ACC: ${liveAcc.toFixed(1)}%`, w - 12, 20);
        }

        if (modal.style.display === 'flex') {
            rafId = requestAnimationFrame(renderLoop);
        }
    };

    const startMeasurement = () => {
        restSamples = [];
        microSamples = [];
        onTargetMicroSamples = [];
        microTotalFrames = 0;
        microHitFrames = 0;
        restReversals = 0;
        restAccX = 0; restAccY = 0;
        prevSignX = 0; prevSignY = 0;
        simAeRef = 0;
        tickDx = 0; tickDy = 0;
        simLastT = performance.now();
        phase = 'REST';
        phaseStart = performance.now();
        cursorX = canvas.width / 2;
        cursorY = canvas.height / 2;
        rawCursorX = cursorX;
        rawCursorY = cursorY;
        resPanel.style.display = 'none';
        titleEl.innerText = (calibTarget === 'MOUSE')
            ? '1단계: 마우스에 손을 올리고 2초간 완전히 정지하세요'
            : '1단계: 컨트롤러를 들고 2초간 완전히 정지하세요';
        titleEl.style.color = '#ff4444';
        descEl.innerText = '평소 에임을 홀딩할 때의 자연스러운 손 힘으로 가만히 유지해 주세요.';
    };

    const openModalFor = (target) => {
        if (document.activeElement && typeof document.activeElement.blur === 'function') {
            document.activeElement.blur();
        }
        calibTarget = target;
        applied = false;
        sendTempBypass();
        syncModalDpiUI();
        resetVisual();
        modal.style.display = 'flex';
        rafId = requestAnimationFrame(renderLoop);
    };

    if (openMouseBtn) openMouseBtn.addEventListener('click', () => openModalFor('MOUSE'));
    if (openGyroBtn) openGyroBtn.addEventListener('click', () => openModalFor('GYRO'));

    let rawMoveBound = false;
    let isUnadjustedActive = false;

    const lockCanvasRaw = async () => {
        if (!canvas.requestPointerLock) return;
        try {
            const promise = canvas.requestPointerLock({ unadjustedMovement: true });
            if (promise && typeof promise.then === 'function') {
                await promise;
            }
            isUnadjustedActive = true;
        } catch (err) {
            isUnadjustedActive = false;
            canvas.requestPointerLock();
        }
    };

    canvas.addEventListener('click', async () => {
        if (phase !== 'IDLE' && phase !== 'DONE') return;
        if (calibTarget === 'MOUSE') {
            await lockCanvasRaw();
        } else {
            // 자이로는 PointerLock 없이 즉시 IMU 측정 시작
            startMeasurement();
        }
    });

    document.addEventListener('pointerlockchange', () => {
        if (calibTarget !== 'MOUSE') return;
        if (document.pointerLockElement === canvas) {
            if (!rawMoveBound) {
                const moveEventName = ('onpointerrawupdate' in window) ? 'pointerrawupdate' : 'mousemove';
                document.addEventListener(moveEventName, onRawMove, { passive: true });
                rawMoveBound = true;
            }
            startMeasurement();
            if (!isUnadjustedActive) {
                descEl.innerText = '⚠️ unadjustedMovement 미지원 환경이라 일반 포인터 락으로 동작 중입니다. Windows 포인터 가속(EPP)을 끄고 테스트하세요.';
            }
        } else {
            if (rawMoveBound) {
                const moveEventName = ('onpointerrawupdate' in window) ? 'pointerrawupdate' : 'mousemove';
                document.removeEventListener(moveEventName, onRawMove);
                rawMoveBound = false;
            }
            isUnadjustedActive = false;
            if (phase === 'REST' || phase === 'MICRO') {
                resetVisual();
            }
        }
    });

    // 자이로 모드에서 ESC 키로 측정 중단 지원
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && modal.style.display === 'flex' && calibTarget === 'GYRO') {
            if (phase === 'REST' || phase === 'MICRO') {
                resetVisual();
            } else {
                closeModal();
            }
        }
    });

    // 🟢 자이로 모드에서 패드 버튼(Cross/A: 시작·재측정, Circle/B: 중단·닫기) 지원
    ipcRenderer.on('gyro-micro-calib-btn', (e, action) => {
        if (modal.style.display !== 'flex' || calibTarget !== 'GYRO') return;
        if (action === 'START') {
            if (phase === 'IDLE' || phase === 'DONE') {
                startMeasurement();
            }
        } else if (action === 'CANCEL') {
            if (phase === 'REST' || phase === 'MICRO') {
                resetVisual();
            } else {
                closeModal();
            }
        }
    });

    presetBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            presetBtns.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            calcResult.feelOffset = parseFloat(btn.dataset.feel);
            updateResultUI();
        });
    });

    retryBtn.addEventListener('click', async () => {
        resetVisual();
        if (calibTarget === 'MOUSE') {
            await lockCanvasRaw();
        } else {
            startMeasurement();
        }
    });

    applyBtn.addEventListener('click', () => {
        const finalStab = cleanNum(updateResultUI(), calibTarget === 'GYRO' ? 3 : 2);
        const finalFull = cleanNum(calcResult.full, 2);
        const finalOff = cleanNum(calcResult.off, 2);
        const shouldApplyFine = !!(applyFineCb && applyFineCb.checked);

        const setPair = (rid, nid, val, decimals = 2) => {
            const cleanVal = cleanNum(val, decimals);
            const r = document.getElementById(rid);
            const n = document.getElementById(nid);
            if (r) r.value = String(cleanVal);
            if (n) n.value = String(cleanVal);
        };

        if (calibTarget === 'MOUSE') {
            setPair('i-m-f-full', 'v-m-f-full', finalFull);
            setPair('i-m-f-off', 'v-m-f-off', finalOff);
            setPair('i-m-stab-pw', 'v-m-stab-pw', finalStab);

            const payload = {
                M_FILTER_FULL: finalFull,
                M_FILTER_OFF: finalOff,
                M_STAB_POWER: finalStab
            };

            if (shouldApplyFine) {
                const ft = getFineTuningCalc();
                setPair('i-m-hw-fine-pow', 'v-m-hw-fine-pow', ft.pow);
                setPair('i-m-hw-fine-offset', 'v-m-hw-fine-offset', ft.offset);
                setPair('i-m-hw-fine-rng', 'v-m-hw-fine-rng', ft.rng);

                payload.M_HW_FINE_POWER = ft.pow;
                payload.M_HW_FINE_OFFSET = ft.offset;
                payload.M_HW_SMOOTH_RANGE = ft.rng;
            } else if (backupCfg) {
                payload.M_HW_FINE_POWER = backupCfg.M_HW_FINE_POWER;
            }

            ipcRenderer.send('update-mouse-tuning', payload);
            if (typeof window.syncMouseProfileTuningSnapshot === 'function') {
                window.syncMouseProfileTuningSnapshot();
            }
        } else {
            setPair('i-f-full', 'v-f-full', finalFull);
            setPair('i-f-off', 'v-f-off', finalOff);
            setPair('i-stab-pw', 'v-stab-pw', finalStab, 3);

            // AE 필터가 꺼져 있었다면 자동으로 AE 모드 활성화
            const fModeEl = document.getElementById('i-fmode');
            if (fModeEl && fModeEl.value !== 'AE') {
                fModeEl.value = 'AE';
                ipcRenderer.send('update-config', { FILTER_MODE: 'AE' });
                if (typeof updateFilterUI === 'function') updateFilterUI();
            }

            ipcRenderer.send('update-cal', {
                filterFull: finalFull,
                filterOff: finalOff,
                stabilizePower: finalStab
            });

            // 🟢 바닥 파인튜닝 적용 (NATIVE 모드는 LUT 미사용이므로 건너뜀 / Raw Bypass일 때만 512 자동 전환)
            const outMode = document.getElementById('i-out-mode')?.value || 'KEYMOUSE';
            const dseGyroMode = document.getElementById('i-dse-gyro-mode')?.value || 'STICK';
            if (shouldApplyFine) {
                const ft = getFineTuningCalc();
                const isVirtual = (outMode === 'DSE_VIRTUAL' || outMode === 'X360_VIRTUAL') && (outMode === 'X360_VIRTUAL' || dseGyroMode === 'STICK');

                if (isVirtual) {
                    const ds4Rng = cleanNum(Math.max(5, roundStep(ft.rng * 20, 1, 0)), 0);
                    if (window.gyroFineState) {
                        window.gyroFineState.pad.pow = ft.pow;
                        window.gyroFineState.pad.rng = ds4Rng;
                    }
                    if (typeof window.syncUnifiedGyroFineUI === 'function') window.syncUnifiedGyroFineUI();
                    ipcRenderer.send('update-config', {
                        DS4_FINE_POWER: ft.pow,
                        DS4_SMOOTH_RANGE: ds4Rng
                    });
                } else {
                    if (window.gyroFineState) {
                        window.gyroFineState.mouse.pow = ft.pow;
                        window.gyroFineState.mouse.rng = ft.rng;
                    }
                    if (typeof window.syncUnifiedGyroFineUI === 'function') window.syncUnifiedGyroFineUI();
                    ipcRenderer.send('update-config', {
                        M_FINE_POWER: ft.pow,
                        M_SMOOTH_RANGE: ft.rng
                    });
                }
            }
        }

        applied = true;
        closeModal();
    });

    closeBtn.addEventListener('click', closeModal);
});

// ==========================================
// 🟢 [신규] 미지원 마우스 자동 파서 & 원클릭 패킷 역공학 학습기
// ==========================================
window.addEventListener('DOMContentLoaded', () => {
    const openBtn = document.getElementById('openMouseLearnerBtn');
    const modal = document.getElementById('mouse-learner-modal');
    const closeBtn = document.getElementById('ml-close-btn');
    const statusEl = document.getElementById('ml-parser-status');
    const hexEl = document.getElementById('ml-raw-hex');
    const titleEl = document.getElementById('ml-step-title');
    const descEl = document.getElementById('ml-step-desc');
    const progEl = document.getElementById('ml-progress');
    const startBtn = document.getElementById('ml-start-btn');
    const resetAutoBtn = document.getElementById('ml-reset-auto-btn');
    const resPanel = document.getElementById('ml-result-panel');
    const resSummary = document.getElementById('ml-result-summary');
    const applyRamBtn = document.getElementById('ml-apply-ram-btn');
    const saveEepromBtn = document.getElementById('ml-save-eeprom-btn');

    if (!openBtn || !modal) return;

    const STEPS = [
        { key: 'right', ms: 2500, title: '1/6 단계: 마우스를 오른쪽(→)으로 천천히 밀어주세요', desc: '수평(+) 축 위치를 탐색합니다.' },
        { key: 'left',  ms: 2500, title: '2/6 단계: 마우스를 왼쪽(←)으로 천천히 밀어주세요',  desc: '8비트 / 12비트 / 16비트 부호 확장을 판별합니다.' },
        { key: 'down',  ms: 2500, title: '3/6 단계: 마우스를 아래쪽(↓)으로 천천히 당겨주세요', desc: '수직(+) 축 위치를 탐색합니다.' },
        { key: 'up',    ms: 2500, title: '4/6 단계: 마우스를 위쪽(↑)으로 천천히 밀어주세요',   desc: '수직 축 비트 폭을 확정합니다.' },
        { key: 'click', ms: 2500, title: '5/6 단계: 좌클릭을 2~3회 천천히 눌렀다 떼세요',       desc: '버튼 바이트와 Report ID를 분리합니다.' },
        { key: 'wheel', ms: 2500, title: '6/6 단계: 휠을 위/아래로 굴려주세요',                desc: '휠이 없으면 가만히 두셔도 자동 완료됩니다.' }
    ];

    let isRunning = false;
    let stepIdx = 0;
    let stepStart = 0;
    let timerId = null;
    let buffers = { right: [], left: [], down: [], up: [], click: [], wheel: [] };
    let learnedLayout = null;
    let prevAppliedLayout = { enabled: 0 };
    let isLayoutCommitted = true;

    const readBitsU = (arr, bitOff, bitLen) => {
        if (bitLen <= 0 || bitLen > 16) return 0;
        if (((bitOff + bitLen + 7) >> 3) > arr.length) return 0;
        let val = 0;
        for (let i = 0; i < bitLen; i++) {
            const b = bitOff + i;
            if (arr[b >> 3] & (1 << (b & 7))) val |= (1 << i);
        }
        return val;
    };

    const readBitsS = (arr, bitOff, bitLen) => {
        let u = readBitsU(arr, bitOff, bitLen);
        if (bitLen < 16 && (u & (1 << (bitLen - 1)))) {
            u -= (1 << bitLen);
        } else if (bitLen === 16 && (u & 0x8000)) {
            u -= 0x10000;
        }
        return u;
    };

    const openLearner = async () => {
        modal.style.display = 'flex';
        isRunning = false;
        learnedLayout = null;
        isLayoutCommitted = true;
        try {
            const cfg = await ipcRenderer.invoke('load-config');
            prevAppliedLayout = (cfg && cfg.M_CUSTOM_LAYOUT) ? cfg.M_CUSTOM_LAYOUT : { enabled: 0 };
        } catch (e) {
            prevAppliedLayout = { enabled: 0 };
        }
        resPanel.style.display = 'none';
        progEl.style.width = '0%';
        hexEl.innerText = '마우스를 움직이면 원본 HEX 패킷이 여기에 표시됩니다...';
        ipcRenderer.send('mouse-sniff-toggle', true);
    };

    const closeLearner = () => {
        isRunning = false;
        if (timerId) { clearInterval(timerId); timerId = null; }
        // 🟢 학습 후 영구 저장하지 않고 닫으면 이전 레이아웃으로 안전 복구
        if (!isLayoutCommitted) {
            ipcRenderer.send('mouse-custom-layout', prevAppliedLayout);
        }
        ipcRenderer.send('mouse-sniff-toggle', false);
        modal.style.display = 'none';
    };

    ipcRenderer.on('mouse-parser-status', (e, st) => {
        if (!statusEl) return;
        if (st.customEnabled) {
            statusEl.innerHTML = `<span style="color:#ffcc00; font-weight:bold;">● 커스텀 학습 레이아웃 활성 중</span> (초기화하려면 '자동 파서로 복귀' 클릭)`;
        } else if (st.autoValid) {
            const ridTxt = st.hasRid ? `Report ID: 0x${st.rid.toString(16).toUpperCase()}` : 'Report ID 없음';
            statusEl.innerHTML = `<span style="color:var(--accent); font-weight:bold;">● 1차 자동 HID 파서 정상 인식됨</span> (INST:${st.inst}, X:${st.xBits}bit / Y:${st.yBits}bit, ${ridTxt})`;
        } else {
            statusEl.innerHTML = `<span style="color:#ff5555; font-weight:bold;">● 자동 파서 미지원 / 디스크립터 누락</span> — 아래 [학습 시작]을 눌러 등록하세요.`;
        }
    });

    ipcRenderer.on('mouse-sniff-packet', (e, pkt) => {
        if (modal.style.display !== 'flex') return;
        const hexStr = pkt.data.map(b => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
        hexEl.innerText = `INST:${pkt.inst}  PROTO:${pkt.proto}  LEN:${pkt.len}  [ ${hexStr} ]`;

        if (isRunning && stepIdx < STEPS.length) {
            const key = STEPS[stepIdx].key;
            if (buffers[key].length < 800) {
                buffers[key].push(pkt);
            }
        }
    });

    const analyzeBuffers = () => {
        // 1. 이동 단계에서 가장 많이 들어온 (inst, proto, len) 스트림 선택
        const moveAll = [...buffers.right, ...buffers.left, ...buffers.down, ...buffers.up];
        if (moveAll.length < 6) return null;

        const counts = new Map();
        for (const p of moveAll) {
            const k = `${p.inst}_${p.proto}_${p.len}`;
            counts.set(k, (counts.get(k) || 0) + 1);
        }
        let bestKey = null, bestCnt = 0;
        for (const [k, c] of counts.entries()) {
            if (c > bestCnt) { bestCnt = c; bestKey = k; }
        }
        const [bInst, bProto, bLen] = bestKey.split('_').map(Number);

        const filt = (arr) => arr.filter(p => p.inst === bInst && p.proto === bProto && p.len === bLen).map(p => p.data);
        const R = filt(buffers.right);
        const L = filt(buffers.left);
        const D = filt(buffers.down);
        const U = filt(buffers.up);
        const C = filt(buffers.click);
        const W = filt(buffers.wheel);
        const ALL = [...R, ...L, ...D, ...U, ...C, ...W];

        if (R.length < 2 || L.length < 2 || D.length < 2 || U.length < 2) return null;

        // 2. Report ID 판별 (모든 패킷에서 byte 0이 0이 아닌 동일 상수일 때)
        let hasReportId = false;
        let reportId = 0;
        const firstB0 = ALL[0][0];
        if (firstB0 > 0 && ALL.every(d => d[0] === firstB0)) {
            hasReportId = true;
            reportId = firstB0;
        }
        const startByte = hasReportId ? 1 : 0;

        // 3. 버튼 바이트 판별 (클릭 단계에서만 bit 0이 1로 토글되는 바이트)
        let btnByte = -1;
        let bestBtnScore = 0;
        for (let b = startByte; b < bLen; b++) {
            const clickOnes = C.filter(d => (d[b] & 0x01) === 1).length;
            const moveOnes = [...R, ...L, ...D, ...U].filter(d => (d[b] & 0x01) === 1).length;
            if (clickOnes > 0 && moveOnes === 0) {
                const sc = clickOnes * 10;
                if (sc > bestBtnScore) { bestBtnScore = sc; btnByte = b; }
            }
        }
        if (btnByte < 0) btnByte = startByte; // 클릭 미감지 시 기본 위치 폴백

        const isUsed = (bytes, b) => bytes.includes(b);

        // 4. 16비트 / 8비트 축 채점 함수
        const evalAxis = (posPkts, negPkts, orthoPkts, forbiddenBytes) => {
            let best16 = null;
            let best8 = null;

            for (let b = startByte; b < bLen; b++) {
                if (isUsed(forbiddenBytes, b)) continue;

                // 16비트 LE 후보
                if (b + 1 < bLen && !isUsed(forbiddenBytes, b + 1)) {
                    let sumP = 0, sumN = 0, sumO = 0;
                    let posHiOk = 0, negHiFF = 0, posNz = 0, negNz = 0;
                    for (const d of posPkts) {
                        const v = readBitsS(d, b * 8, 16);
                        if (v !== 0) posNz++;
                        if (v > 0 && d[b + 1] === 0x00) posHiOk++;
                        sumP += v;
                    }
                    for (const d of negPkts) {
                        const v = readBitsS(d, b * 8, 16);
                        if (v !== 0) negNz++;
                        if (v < 0 && d[b + 1] === 0xFF) negHiFF++;
                        sumN += v;
                    }
                    for (const d of orthoPkts) sumO += Math.abs(readBitsS(d, b * 8, 16));

                    if (sumP > 0 && sumN < 0 && posNz >= 2 && negNz >= 2 &&
                        posHiOk >= Math.max(2, posNz * 0.8) && negHiFF >= Math.max(2, negNz * 0.8)) {
                        const mag = sumP + Math.abs(sumN);
                        const purity = mag / (mag + sumO + 1);
                        const score = mag * purity * (posNz > 0 && negNz > 0 ? 1 : 0);
                        if (!best16 || score > best16.score) {
                            best16 = { bitOff: b * 8, bits: 16, bytes: [b, b + 1], score };
                        }
                    }
                }

                // 8비트 후보
                let sumP8 = 0, sumN8 = 0, sumO8 = 0;
                for (const d of posPkts) sumP8 += readBitsS(d, b * 8, 8);
                for (const d of negPkts) sumN8 += readBitsS(d, b * 8, 8);
                for (const d of orthoPkts) sumO8 += Math.abs(readBitsS(d, b * 8, 8));

                if (sumP8 > 0 && sumN8 < 0) {
                    const mag = sumP8 + Math.abs(sumN8);
                    const purity = mag / (mag + sumO8 + 1);
                    const score = mag * purity;
                    if (!best8 || score > best8.score) {
                        best8 = { bitOff: b * 8, bits: 8, bytes: [b], score };
                    }
                }
            }
            return { best16, best8 };
        };

        // 5. 12비트 패킹(3바이트 X+Y) 후보 채점
        let best12Pair = null;
        for (let b = startByte; b + 2 < bLen; b++) {
            if (b === btnByte || b + 1 === btnByte || b + 2 === btnByte) continue;
            let sumXR = 0, sumXL = 0, negX12 = 0, not16X = 0;
            let sumYD = 0, sumYU = 0, negY12 = 0;
            for (const d of R) sumXR += readBitsS(d, b * 8, 12);
            for (const d of L) {
                const v = readBitsS(d, b * 8, 12);
                sumXL += v;
                if (v < 0 && (d[b + 1] & 0x0F) === 0x0F) negX12++;
                if (v < 0 && (d[b + 1] & 0xF0) !== 0xF0) not16X++;
            }
            for (const d of D) sumYD += readBitsS(d, b * 8 + 12, 12);
            for (const d of U) {
                const v = readBitsS(d, b * 8 + 12, 12);
                sumYU += v;
                if (v < 0 && d[b + 2] === 0xFF) negY12++;
            }
            if (sumXR > 0 && sumXL < 0 && sumYD > 0 && sumYU < 0 && negX12 >= 2 && not16X >= 1 && negY12 >= 2) {
                const sc = sumXR + Math.abs(sumXL) + sumYD + Math.abs(sumYU);
                if (!best12Pair || sc > best12Pair.score) {
                    best12Pair = { xOff: b * 8, yOff: b * 8 + 12, bytes: [b, b + 1, b + 2], score: sc };
                }
            }
        }

        // X/Y 최종 확정 (16비트 우선 -> 12비트 패킹 -> 8비트)
        const xCand = evalAxis(R, L, [...D, ...U], [btnByte]);
        let xPick = null, yPick = null;

        if (xCand.best16) {
            const yCand16 = evalAxis(D, U, [...R, ...L], [btnByte, ...xCand.best16.bytes]);
            if (yCand16.best16) {
                xPick = xCand.best16;
                yPick = yCand16.best16;
            }
        }
        if (!xPick && best12Pair) {
            xPick = { bitOff: best12Pair.xOff, bits: 12, bytes: best12Pair.bytes };
            yPick = { bitOff: best12Pair.yOff, bits: 12, bytes: best12Pair.bytes };
        }
        if (!xPick && xCand.best8) {
            const yCand8 = evalAxis(D, U, [...R, ...L], [btnByte, ...xCand.best8.bytes]);
            if (yCand8.best8) {
                xPick = xCand.best8;
                yPick = yCand8.best8;
            }
        }
        if (!xPick || !yPick) return null;

        // 6. 휠 바이트 판별
        const usedBytes = new Set([btnByte, ...xPick.bytes, ...yPick.bytes]);
        let wByte = -1, bestWScore = 0;
        for (let b = startByte; b < bLen; b++) {
            if (usedBytes.has(b)) continue;
            let wHits = 0, mHits = 0;
            for (const d of W) {
                const v = readBitsS(d, b * 8, 8);
                if (v !== 0 && Math.abs(v) <= 20) wHits++;
            }
            for (const d of [...R, ...L, ...D, ...U]) {
                if (d[b] !== 0) mHits++;
            }
            if (wHits > 0 && mHits === 0 && wHits > bestWScore) {
                bestWScore = wHits;
                wByte = b;
            }
        }

        return {
            enabled: 1,
            hasReportId: hasReportId ? 1 : 0,
            reportId,
            expectedLen: bLen,
            btnBitOff: btnByte * 8,
            btnBits: 8,
            xBitOff: xPick.bitOff,
            xBits: xPick.bits,
            yBitOff: yPick.bitOff,
            yBits: yPick.bits,
            wBitOff: wByte >= 0 ? wByte * 8 : 0,
            wBits: wByte >= 0 ? 8 : 0,
            targetProto: bProto
        };
    };

    const startLearning = () => {
        if (isRunning) return;
        buffers = { right: [], left: [], down: [], up: [], click: [], wheel: [] };
        learnedLayout = null;
        resPanel.style.display = 'none';
        isRunning = true;
        stepIdx = 0;
        stepStart = performance.now();

        const updateStepText = () => {
            const s = STEPS[stepIdx];
            titleEl.innerText = s.title;
            titleEl.style.color = '#ffcc00';
            descEl.innerText = s.desc;
        };
        updateStepText();

        if (timerId) clearInterval(timerId);
        timerId = setInterval(() => {
            const now = performance.now();
            const curStep = STEPS[stepIdx];
            const elapsed = now - stepStart;
            const totalPct = ((stepIdx + Math.min(1, elapsed / curStep.ms)) / STEPS.length) * 100;
            progEl.style.width = `${totalPct.toFixed(1)}%`;

            if (elapsed >= curStep.ms) {
                stepIdx++;
                if (stepIdx >= STEPS.length) {
                    clearInterval(timerId);
                    timerId = null;
                    isRunning = false;
                    progEl.style.width = '100%';

                    learnedLayout = analyzeBuffers();
                    if (learnedLayout) {
                        // 🟢 학습 완료 즉시 RAM에 자동 임시 적용 (서브 마우스 없이 바로 테스트 가능)
                        isLayoutCommitted = false;
                        ipcRenderer.send('mouse-custom-layout', learnedLayout);

                        titleEl.innerText = '임시 적용 완료! 지금 마우스를 움직여 동작을 확인하세요';
                        titleEl.style.color = 'var(--accent)';
                        descEl.innerHTML =
                            '커서·클릭·휠이 정상 동작하면 아래 <b>[동글 영구 저장 (EEPROM)]</b>을 눌러 확정하세요.<br>' +
                            '<span style="color:#ff6666;">* 움직임이 이상하면 저장하지 말고 키보드 <b>[ESC]</b> 또는 <b>[✕]</b>를 누르면 이전 상태로 복구됩니다.</span>';
                        const ridTxt = learnedLayout.hasReportId ? `YES (0x${learnedLayout.reportId.toString(16).toUpperCase()})` : 'NO';
                        const wTxt = learnedLayout.wBits > 0 ? `Bit ${learnedLayout.wBitOff} (${learnedLayout.wBits}bit)` : '미감지(OFF)';
                        resSummary.innerHTML =
                            `PROTO: ${learnedLayout.targetProto} &nbsp;|&nbsp; LEN: ${learnedLayout.expectedLen} Bytes &nbsp;|&nbsp; Report ID: ${ridTxt}<br>` +
                            `BUTTON: Bit ${learnedLayout.btnBitOff} (${learnedLayout.btnBits}bit) &nbsp;|&nbsp; WHEEL: ${wTxt}<br>` +
                            `<span style="color:var(--accent);">X-AXIS: Bit ${learnedLayout.xBitOff} (${learnedLayout.xBits}bit) &nbsp;|&nbsp; Y-AXIS: Bit ${learnedLayout.yBitOff} (${learnedLayout.yBits}bit)</span>`;
                        resPanel.style.display = 'block';
                    } else {
                        titleEl.innerText = '분석 실패 — 마우스 움직임이 충분히 수집되지 않았습니다';
                        titleEl.style.color = '#ff5555';
                        descEl.innerText = 'LIVE RAW HID PACKET에 숫자가 뜨는지 확인 후 [학습 시작]을 다시 눌러주세요.';
                    }
                } else {
                    stepStart = now;
                    updateStepText();
                }
            }
        }, 50);
    };

    openBtn.addEventListener('click', openLearner);
    closeBtn.addEventListener('click', closeLearner);
    startBtn.addEventListener('click', startLearning);

    applyRamBtn.addEventListener('click', () => {
        if (!learnedLayout) return;
        ipcRenderer.send('mouse-custom-layout', learnedLayout);
        titleEl.innerText = 'RAM 재적용 완료! 동작을 확인 후 영구 저장하세요';
        titleEl.style.color = 'var(--accent)';
    });

    saveEepromBtn.addEventListener('click', () => {
        if (!learnedLayout) return;
        ipcRenderer.send('mouse-custom-layout-save', learnedLayout);
        isLayoutCommitted = true;
        prevAppliedLayout = learnedLayout;
        titleEl.innerText = '동글 EEPROM 영구 저장 완료!';
        titleEl.style.color = 'var(--accent)';
        descEl.innerText = '이제 앱을 종료하거나 다른 PC에 꽂아도 이 마우스가 그대로 동작합니다.';
    });

    resetAutoBtn.addEventListener('click', () => {
        const offLayout = { enabled: 0 };
        ipcRenderer.send('mouse-custom-layout-save', offLayout);
        prevAppliedLayout = offLayout;
        isLayoutCommitted = true;
        learnedLayout = null;
        resPanel.style.display = 'none';
        titleEl.innerText = '1차 자동 HID 파서 모드로 복귀했습니다';
        titleEl.style.color = '#fff';
    });

    document.addEventListener('keydown', (e) => {
        if (modal.style.display !== 'flex') return;
        if (e.code === 'Space' && !isRunning) {
            e.preventDefault();
            startLearning();
        } else if (e.key === 'Escape') {
            closeLearner();
        }
    });
});
// ==========================================
// 🟢 [신규] 에임허브 통합 프로필(A/B/C) & 하드웨어 마우스 키 리매퍼 엔진
// ==========================================
window.addEventListener('DOMContentLoaded', () => {
    const profileSelectEl = document.getElementById('mouse-profile-select');
    const renameBtn = document.getElementById('renameMouseProfileBtn');
    const enableCb = document.getElementById('i-m-remap-enable');
    const bodyEl = document.getElementById('mouse-remap-body');
    const holdInput = document.getElementById('v-m-hold-ms');
    const addBtn = document.getElementById('addMouseMappingBtn');
    const resetBtn = document.getElementById('resetMouseMappingBtn');
    const listContainer = document.getElementById('mouse-mapping-list-container');

    if (!profileSelectEl || !listContainer) return;

    const MOUSE_BTN_OPTIONS_BASE = [
        { val: 'RightClick',  label: 'Right Click' },
        { val: 'MiddleClick', label: 'Wheel Click' },
        { val: 'Side1',       label: 'Side 1 (Back)' },
        { val: 'Side2',       label: 'Side 2 (Fwd)' },
        { val: 'WheelUp',     label: 'Wheel Up (↑)' },
        { val: 'WheelDown',   label: 'Wheel Down (↓)' }
    ];

    const MOUSE_BTN_OPTIONS_SUB = [
        { val: 'LeftClick',   label: 'Left Click' },
        ...MOUSE_BTN_OPTIONS_BASE
    ];

    const makeDefaultProfile = () => ({
        tuning: {
            M_LUT_SIZE: 0,
            M_HW_FINE_TYPE: 'LINEAR',
            M_HW_FINE_POWER: 0.0,
            M_HW_FINE_OFFSET: 0.0,
            M_HW_SMOOTH_RANGE: 0.0,
            M_ANGLE_OFFSET: 0.0,
            M_ANGLE_SNAP: 0.0,
            M_SPACE_MODE: 'LOCAL',
            M_VEC_STRENGTH: 0.35,
            M_FILTER_FULL: 0.0,
            M_FILTER_OFF: 0.0,
            M_MIN_WEIGHT: 0.0,
            M_STAB_POWER: 0.0,
            M_USE_ACCEL: false,
            M_BASE_Y: 1.0,
            M_MICRO_X: 1.0,
            M_MICRO_Y: 1.0,
            M_CAP_X: 20.0,
            M_CAP_Y: 1.0,
            M_ACCEL_WEIGHT: 1.0,
            M_CDAMP_ENABLE: false,
            M_CDAMP_X_PCT: 0,
            M_CDAMP_Y_PCT: 80,
            M_CDAMP_MS: 15,
            M_CDAMP_MASK: 31,
            M_CDAMP_RELEASE: false
        },
        keymap: {
            enabled: false,
            holdMs: 250,
            rules: []
        }
    });

    const captureTuningFromUI = () => ({
        M_HW_FINE_TYPE: document.getElementById('i-m-hw-fine-type')?.value || 'LINEAR',
        M_HW_FINE_POWER: parseFloat(document.getElementById('v-m-hw-fine-pow')?.value ?? '0') || 0,
        M_HW_FINE_OFFSET: parseFloat(document.getElementById('v-m-hw-fine-offset')?.value ?? '0') || 0,
        M_HW_SMOOTH_RANGE: parseFloat(document.getElementById('v-m-hw-fine-rng')?.value ?? '0') || 0,
        M_ANGLE_OFFSET: parseFloat(document.getElementById('v-angle-offset')?.value ?? '0') || 0,
        M_ANGLE_SNAP: parseFloat(document.getElementById('v-angle-snap')?.value ?? '0') || 0,
        M_SPACE_MODE: document.getElementById('i-m-space')?.value || 'LOCAL',
        M_VEC_STRENGTH: parseFloat(document.getElementById('v-m-vec-str')?.value ?? '0.35') || 0,
        M_FILTER_FULL: parseFloat(document.getElementById('v-m-f-full')?.value ?? '0') || 0,
        M_FILTER_OFF: parseFloat(document.getElementById('v-m-f-off')?.value ?? '0') || 0,
        M_MIN_WEIGHT: parseFloat(document.getElementById('v-m-min-wt')?.value ?? '0') || 0,
        M_STAB_POWER: parseFloat(document.getElementById('v-m-stab-pw')?.value ?? '0') || 0,
        M_CDAMP_ENABLE: document.getElementById('c-m-cdamp-enable')?.checked === true,
        M_CDAMP_X_PCT: parseFloat(document.getElementById('v-m-cdamp-xpct')?.value ?? '0') || 0,
        M_CDAMP_Y_PCT: parseFloat(document.getElementById('v-m-cdamp-ypct')?.value ?? '80') || 0,
        M_CDAMP_MS: parseFloat(document.getElementById('v-m-cdamp-ms')?.value ?? '15') || 15,
        M_CDAMP_MASK: (typeof window.getMouseCdampMask === 'function') ? window.getMouseCdampMask() : 31,
        M_CDAMP_RELEASE: document.getElementById('c-m-cdamp-rel')?.checked === true
    });

    const applyTuningToUI = (t) => {
        const setPair = (rid, nid, val) => {
            if (rid && document.getElementById(rid)) document.getElementById(rid).value = val;
            if (nid && document.getElementById(nid)) document.getElementById(nid).value = val;
        };
        setPair('i-m-hw-fine-type', null, t.M_HW_FINE_TYPE || 'LINEAR');
        setPair('i-m-hw-fine-pow', 'v-m-hw-fine-pow', t.M_HW_FINE_POWER ?? 0);
        setPair('i-m-hw-fine-offset', 'v-m-hw-fine-offset', t.M_HW_FINE_OFFSET ?? 0);
        setPair('i-m-hw-fine-rng', 'v-m-hw-fine-rng', t.M_HW_SMOOTH_RANGE ?? 0);
        setPair('i-angle-offset', 'v-angle-offset', t.M_ANGLE_OFFSET ?? 0);
        setPair('i-angle-snap', 'v-angle-snap', t.M_ANGLE_SNAP ?? 0);
        setPair('i-m-space', null, t.M_SPACE_MODE || 'LOCAL');
        setPair('i-m-vec-str', 'v-m-vec-str', t.M_VEC_STRENGTH ?? 0.35);
        if (typeof window.applyMouseSpaceUI === 'function') window.applyMouseSpaceUI(t.M_SPACE_MODE || 'LOCAL');
        setPair('i-m-f-full', 'v-m-f-full', t.M_FILTER_FULL ?? 0);
        setPair('i-m-f-off', 'v-m-f-off', t.M_FILTER_OFF ?? 0);
        setPair('i-m-min-wt', 'v-m-min-wt', t.M_MIN_WEIGHT ?? 0);
        setPair('i-m-stab-pw', 'v-m-stab-pw', t.M_STAB_POWER ?? 0);
        setPair('i-m-cdamp-ypct', 'v-m-cdamp-ypct', t.M_CDAMP_Y_PCT ?? 80);
        setPair('i-m-cdamp-xpct', 'v-m-cdamp-xpct', t.M_CDAMP_X_PCT ?? 0);
        setPair('i-m-cdamp-ms', 'v-m-cdamp-ms', t.M_CDAMP_MS ?? 15);
        if (typeof window.applyMouseCdampUI === 'function') {
            window.applyMouseCdampUI(t.M_CDAMP_ENABLE === true, t.M_CDAMP_MASK ?? 31, t.M_CDAMP_RELEASE === true);
        }
    };

    // 초기 프로필 로드 (기존 단일 설정 유저 자동 마이그레이션)
    const initCfg = ipcRenderer.sendSync('get-init').CONFIG || {};
    let currentMouseProfile = initCfg.MOUSE_ACTIVE_PROFILE || 'A';
    if (!['A', 'B', 'C'].includes(currentMouseProfile)) currentMouseProfile = 'A';

    let mouseProfiles = initCfg.MOUSE_PROFILES || {
        A: {
            tuning: captureTuningFromUI(),
            keymap: initCfg.MOUSE_KEYMAP || { enabled: false, holdMs: 250, rules: [] }
        },
        B: makeDefaultProfile(),
        C: makeDefaultProfile()
    };
    ['A', 'B', 'C'].forEach(k => {
        if (!mouseProfiles[k]) mouseProfiles[k] = makeDefaultProfile();
        if (!mouseProfiles[k].tuning) mouseProfiles[k].tuning = makeDefaultProfile().tuning;
        if (!mouseProfiles[k].keymap) mouseProfiles[k].keymap = { enabled: false, holdMs: 250, rules: [] };
        if (!Array.isArray(mouseProfiles[k].keymap.rules)) mouseProfiles[k].keymap.rules = [];
    });

    if (initCfg.MOUSE_PROFILE_NAMES) {
        ['A', 'B', 'C'].forEach(k => {
            const opt = document.querySelector(`#mouse-profile-select option[value="${k}"]`);
            if (opt && initCfg.MOUSE_PROFILE_NAMES[k]) opt.text = initCfg.MOUSE_PROFILE_NAMES[k];
        });
    }
    profileSelectEl.value = currentMouseProfile;

    const getProfileNames = () => ({
        A: document.querySelector('#mouse-profile-select option[value="A"]')?.text || 'Profile A',
        B: document.querySelector('#mouse-profile-select option[value="B"]')?.text || 'Profile B',
        C: document.querySelector('#mouse-profile-select option[value="C"]')?.text || 'Profile C'
    });

    const countFlatRules = (rules) => {
        let total = 0;
        for (const r of rules) {
            total++;
            if (r.mode === 'shift' && Array.isArray(r.children)) total += r.children.length;
        }
        return total;
    };

    const toggleRemapBody = () => {
        const on = enableCb && enableCb.checked;
        if (bodyEl) {
            bodyEl.style.opacity = on ? '1' : '0.3';
            bodyEl.style.pointerEvents = on ? 'auto' : 'none';
            bodyEl.style.filter = on ? 'none' : 'grayscale(100%)';
        }
    };

    const syncMouseKeymapToEngine = () => {
        const prof = mouseProfiles[currentMouseProfile];
        prof.tuning = captureTuningFromUI();
        ipcRenderer.send('update-mouse-keymap', {
            MOUSE_ACTIVE_PROFILE: currentMouseProfile,
            MOUSE_PROFILE_NAMES: getProfileNames(),
            MOUSE_PROFILES: mouseProfiles,
            MOUSE_KEYMAP: prof.keymap
        });
    };

    const createMouseRow = (item, isSub, pIdx, cIdx, parentShiftBtn) => {
        const row = document.createElement('div');
        row.className = isSub ? 'mapping-row sub-mapping-row' : 'mapping-row';

        const isWheel = (item.srcBtn === 'WheelUp' || item.srcBtn === 'WheelDown');
        if (isWheel && item.mode !== 'normal') item.mode = 'normal';

        const btnList = (isSub ? MOUSE_BTN_OPTIONS_SUB : MOUSE_BTN_OPTIONS_BASE)
            .filter(o => !(isSub && o.val === parentShiftBtn));
        const srcOpts = btnList.map(o =>
            `<option value="${o.val}" ${item.srcBtn === o.val ? 'selected' : ''}>${o.label}</option>`
        ).join('');

        let modeOpts = `<option value="normal" ${item.mode === 'normal' ? 'selected' : ''}>Normal</option>`;
        if (!isWheel) {
            modeOpts += `<option value="hold" ${item.mode === 'hold' ? 'selected' : ''}>Hold</option>`;
            if (!isSub) {
                modeOpts += `<option value="shift" ${item.mode === 'shift' ? 'selected' : ''}>Layer Shift</option>`;
            }
        }

        const placeholder = item.mode === 'shift'
            ? 'Shift Only (Optional Key)...'
            : 'Click to Bind Key / Mouse...';

        row.innerHTML = `
            <select class="mapping-mode-select" style="width: 140px; font-weight: bold; color: var(--accent);" data-role="src">
                ${srcOpts}
            </select>
            <span class="mapping-arrow">→</span>
            <input type="text" class="mapping-input-key" placeholder="${placeholder}" value="${item.key || ''}" readonly
                   data-m-map="1" data-sub="${isSub ? '1' : '0'}" data-pidx="${pIdx}" data-cidx="${cIdx === null ? '' : cIdx}">
            <select class="mapping-mode-select" data-role="mode">
                ${modeOpts}
            </select>
            <button class="mapping-delete" data-role="del">✕</button>
        `;

        row.querySelector('[data-role="src"]').addEventListener('change', (e) => {
            item.srcBtn = e.target.value;
            if (item.srcBtn === 'WheelUp' || item.srcBtn === 'WheelDown') {
                item.mode = 'normal';
                item.children = [];
            } else if (!isSub && item.mode === 'shift' && Array.isArray(item.children)) {
                item.children.forEach(ch => {
                    if (ch.srcBtn === item.srcBtn) ch.srcBtn = 'LeftClick';
                });
            }
            renderMouseMappings();
            syncMouseKeymapToEngine();
        });

        row.querySelector('[data-role="mode"]').addEventListener('change', (e) => {
            item.mode = e.target.value;
            if (item.mode === 'shift' && !Array.isArray(item.children)) item.children = [];
            renderMouseMappings();
            syncMouseKeymapToEngine();
        });

        row.querySelector('[data-role="del"]').addEventListener('click', () => {
            const rules = mouseProfiles[currentMouseProfile].keymap.rules;
            if (isSub) rules[pIdx].children.splice(cIdx, 1);
            else rules.splice(pIdx, 1);
            renderMouseMappings();
            syncMouseKeymapToEngine();
        });

        return row;
    };

    const renderMouseMappings = () => {
        const km = mouseProfiles[currentMouseProfile].keymap;
        if (enableCb) enableCb.checked = !!km.enabled;
        if (holdInput) holdInput.value = km.holdMs ?? 250;
        toggleRemapBody();

        listContainer.innerHTML = '';
        if (km.rules.length === 0) {
            listContainer.innerHTML = `<div style="font-size: 11px; color: #555; text-align: center; padding: 12px; border: 1px dashed #2a2a2a; border-radius: 6px;">등록된 매핑이 없습니다. (+ ADD MAPPING을 눌러 추가하세요)</div>`;
            return;
        }

        km.rules.forEach((item, pIdx) => {
            listContainer.appendChild(createMouseRow(item, false, pIdx, null, null));

            if (item.mode === 'shift') {
                if (!Array.isArray(item.children)) item.children = [];
                item.children.forEach((child, cIdx) => {
                    listContainer.appendChild(createMouseRow(child, true, pIdx, cIdx, item.srcBtn));
                });

                const addSubDiv = document.createElement('div');
                addSubDiv.style.marginLeft = '30px';
                addSubDiv.style.marginTop = '-5px';
                addSubDiv.style.marginBottom = '10px';
                addSubDiv.innerHTML = `<button class="win-btn" style="color: var(--accent); border: 1px dashed var(--accent); padding: 4px 10px; font-size: 10px; border-radius: 4px;">+ ADD SUB MAPPING</button>`;
                addSubDiv.querySelector('button').onclick = () => {
                    if (countFlatRules(km.rules) >= 24) {
                        alert('동글 온보드 메모리 보호를 위해 최대 24개 규칙까지만 등록할 수 있습니다.');
                        return;
                    }
                    const defaultSubSrc = (item.srcBtn === 'LeftClick') ? 'RightClick' : 'LeftClick';
                    item.children.push({ srcBtn: defaultSubSrc, key: '', mode: 'normal' });
                    renderMouseMappings();
                    syncMouseKeymapToEngine();
                };
                listContainer.appendChild(addSubDiv);
            }
        });
    };

    window.applyMouseVKKey = (isSub, pIdx, cIdx, keyName) => {
        const rules = mouseProfiles[currentMouseProfile].keymap.rules;
        if (isSub && rules[pIdx]?.children?.[cIdx]) rules[pIdx].children[cIdx].key = keyName;
        else if (!isSub && rules[pIdx]) rules[pIdx].key = keyName;
        renderMouseMappings();
        syncMouseKeymapToEngine();
    };

    window.syncMouseProfileTuningSnapshot = () => {
        mouseProfiles[currentMouseProfile].tuning = captureTuningFromUI();
        ipcRenderer.send('update-config', {
            MOUSE_ACTIVE_PROFILE: currentMouseProfile,
            MOUSE_PROFILES: mouseProfiles
        });
    };

    window.getMouseProfileSavePayload = () => {
        mouseProfiles[currentMouseProfile].tuning = captureTuningFromUI();
        return {
            MOUSE_ACTIVE_PROFILE: currentMouseProfile,
            MOUSE_PROFILE_NAMES: getProfileNames(),
            MOUSE_PROFILES: mouseProfiles,
            MOUSE_KEYMAP: mouseProfiles[currentMouseProfile].keymap
        };
    };

    // 통합 프로필 전환
    profileSelectEl.addEventListener('change', (e) => {
        mouseProfiles[currentMouseProfile].tuning = captureTuningFromUI();
        currentMouseProfile = e.target.value;

        const nextProf = mouseProfiles[currentMouseProfile];
        applyTuningToUI(nextProf.tuning);
        renderMouseMappings();

        // 튜닝 패킷(0x54) + 키맵 패킷(0x5D/0x5E) 동시 실시간 전송
        ipcRenderer.send('update-mouse-tuning', nextProf.tuning);
        syncMouseKeymapToEngine();
    });

    if (renameBtn) {
        renameBtn.addEventListener('click', () => {
            const curText = profileSelectEl.options[profileSelectEl.selectedIndex].text;
            window.openRenameModalFor('MOUSE', curText);
        });
    }

    if (enableCb) {
        enableCb.addEventListener('change', (e) => {
            mouseProfiles[currentMouseProfile].keymap.enabled = e.target.checked;
            toggleRemapBody();
            syncMouseKeymapToEngine();
        });
    }

    if (holdInput) {
        holdInput.addEventListener('change', (e) => {
            const v = Math.max(100, Math.min(1000, Math.round(parseInt(e.target.value, 10) || 250)));
            holdInput.value = v;
            mouseProfiles[currentMouseProfile].keymap.holdMs = v;
            syncMouseKeymapToEngine();
        });
    }

    if (addBtn) {
        addBtn.addEventListener('click', () => {
            const km = mouseProfiles[currentMouseProfile].keymap;
            if (countFlatRules(km.rules) >= 24) {
                alert('동글 온보드 메모리 보호를 위해 최대 24개 규칙까지만 등록할 수 있습니다.');
                return;
            }
            km.rules.push({ srcBtn: 'Side1', key: '', mode: 'normal', children: [] });
            renderMouseMappings();
            syncMouseKeymapToEngine();
        });
    }

    if (resetBtn) {
        resetBtn.addEventListener('click', () => {
            const pName = profileSelectEl.options[profileSelectEl.selectedIndex].text;
            if (!confirm(`[ ${pName} ]의 마우스 키 리매핑 규칙을 모두 비우시겠습니까?`)) return;
            mouseProfiles[currentMouseProfile].keymap.rules = [];
            renderMouseMappings();
            syncMouseKeymapToEngine();
        });
    }

    // 앱 초기 로드 시 활성 프로필 화면 반영
    applyTuningToUI(mouseProfiles[currentMouseProfile].tuning);
    renderMouseMappings();
});

function drawDashboardStickCurves() {
    if (!isDashActive || isHomeScreen) {
        requestAnimationFrame(drawDashboardStickCurves);
        return;
    }

    const outMode = document.getElementById('i-out-mode')?.value || 'KEYMOUSE';
    const dseGyroMode = document.getElementById('i-dse-gyro-mode')?.value || 'STICK';
    const isVirtual = (outMode === 'DSE_VIRTUAL' || outMode === 'X360_VIRTUAL');
    const isDseMouseHybrid = (outMode === 'DSE_VIRTUAL' && (dseGyroMode === 'MOUSE' || dseGyroMode === 'AE_MOUSE'));
    const useStickMouse = document.getElementById('i-usm')?.checked === true;

    const renderStick1D = (canvasId, prefix, strokeColor, applyAntiVisual, rawPct, outPct, isBypassed, peakSpd) => {
        const canvas = document.getElementById(canvasId);
        if (!canvas) return;
        if (canvas.width !== canvas.offsetWidth && canvas.offsetWidth > 0) {
            canvas.width = canvas.offsetWidth;
            canvas.height = canvas.offsetHeight;
        }

        const ctx = canvas.getContext('2d');
        const w = canvas.width;
        const h = canvas.height;
        const padL = 32, padB = 20, padT = 18, padR = 10;
        const drawW = w - padL - padR;
        const drawH = h - padB - padT;

        ctx.fillStyle = '#0e0e0e';
        ctx.fillRect(0, 0, w, h);

        const innerPct = Math.max(0.0, Math.min(50.0, parseFloat(document.getElementById(`v-${prefix}-dz-val`)?.value || '0') || 0));
        const outerPct = Math.max(0.0, Math.min(90.0, Math.min(95.0 - innerPct, parseFloat(document.getElementById(`v-${prefix}-outer`)?.value || '0') || 0)));
        const outerEndPct = 100.0 - outerPct;
        const antiPct = applyAntiVisual ? (Math.max(0.0, Math.min(95.0, parseFloat(document.getElementById(`i-${prefix}-anti`)?.value || '0') || 0))) : 0.0;

        const finePow = Math.max(-1.0, Math.min(1.0, parseFloat(document.getElementById(`v-${prefix}-fine-pow`)?.value || '0') || 0));
        const fineRng = Math.max(0.0, Math.min(100.0, parseFloat(document.getElementById(`i-${prefix}-fine-rng`)?.value || '0') || 0));
        const bypassTh = parseFloat(document.getElementById(`i-${prefix}-bypass`)?.value || '0') || 0;

        const mapX = (pct) => padL + (Math.max(0, Math.min(100, pct)) / 100.0) * drawW;
        const mapY = (pct) => padT + drawH - (Math.max(0, Math.min(100, pct)) / 100.0) * drawH;

        const customState = window.stickCustomCurves ? window.stickCustomCurves[prefix] : null;
        const curveMode = customState ? customState.mode : 'STANDARD';

        // Custom 곡선용 보간 테이블 준비
        let cPts = null, cM = null;
        if (curveMode === 'CUSTOM_LINEAR' || curveMode === 'CUSTOM_SMOOTH') {
            cPts = [{ x: 0, y: 0 }];
            const rawPts = Array.isArray(customState?.points) ? customState.points : [];
            const sorted = rawPts.map(p => ({ x: Math.max(0.01, Math.min(0.99, p.x / 100)), y: Math.max(0, Math.min(1, p.y / 100)) })).sort((a, b) => a.x - b.x);
            for (const p of sorted) { if (p.x - cPts[cPts.length - 1].x >= 0.01) cPts.push(p); }
            cPts.push({ x: 1, y: 1 });
            if (curveMode === 'CUSTOM_SMOOTH' && cPts.length > 2) {
                const n = cPts.length;
                cM = new Float64Array(n);
                const d = new Float64Array(n - 1), h = new Float64Array(n - 1);
                for (let i = 0; i < n - 1; i++) { h[i] = Math.max(1e-6, cPts[i + 1].x - cPts[i].x); d[i] = (cPts[i + 1].y - cPts[i].y) / h[i]; }
                cM[0] = d[0]; cM[n - 1] = d[n - 2];
                for (let i = 1; i < n - 1; i++) {
                    if (d[i - 1] * d[i] <= 0) cM[i] = 0;
                    else { const w1 = 2 * h[i] + h[i - 1], w2 = h[i] + 2 * h[i - 1]; cM[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]); }
                }
                for (let i = 0; i < n - 1; i++) {
                    if (Math.abs(d[i]) < 1e-6) { cM[i] = 0; cM[i + 1] = 0; }
                    else { const a = cM[i] / d[i], b = cM[i + 1] / d[i], s = Math.hypot(a, b); if (s > 3) { const tau = 3 / s; cM[i] = tau * a * d[i]; cM[i + 1] = tau * b * d[i]; } }
                }
            }
        }

        const evalOutPct = (inPct, bypass = false) => {
            if (inPct <= innerPct) return 0.0;
            const norm = Math.min(1.0, (inPct - innerPct) / Math.max(1.0, outerEndPct - innerPct));
            let outNorm = norm;
            if (!bypass) {
                if (cPts) {
                    let seg = 0;
                    while (seg < cPts.length - 2 && norm > cPts[seg + 1].x) seg++;
                    const x0 = cPts[seg].x, y0 = cPts[seg].y, x1 = cPts[seg + 1].x, y1 = cPts[seg + 1].y;
                    const dx = Math.max(1e-6, x1 - x0);
                    const t = Math.max(0, Math.min(1, (norm - x0) / dx));
                    if (cM) {
                        const t2 = t * t, t3 = t2 * t;
                        outNorm = Math.max(0, Math.min(1, (2 * t3 - 3 * t2 + 1) * y0 + (t3 - 2 * t2 + t) * dx * cM[seg] + (-2 * t3 + 3 * t2) * y1 + (t3 - t2) * dx * cM[seg + 1]));
                    } else {
                        outNorm = Math.max(0, Math.min(1, y0 + (y1 - y0) * t));
                    }
                } else {
                    const rangeNorm = fineRng / 100.0;
                    if (Math.abs(finePow) > 0.001 && rangeNorm > 0.005 && norm < rangeNorm) {
                        const t = norm / rangeNorm;
                        const startVal = 1.0 - finePow;
                        const mult = startVal + finePow * (t * t * (3.0 - 2.0 * t));
                        outNorm = Math.min(1.0, norm * mult);
                    }
                }
            }
            const antiNorm = antiPct / 100.0;
            const finalNorm = (antiNorm > 0.0) ? (antiNorm + outNorm * (1.0 - antiNorm)) : outNorm;
            return Math.min(100.0, finalNorm * 100.0);
        };

        // 데드존 배경 음영 (내부: 빨강 / 외부: 주황)
        if (innerPct > 0.1) {
            ctx.fillStyle = 'rgba(255, 68, 68, 0.12)';
            ctx.fillRect(padL, padT, mapX(innerPct) - padL, drawH);
        }
        if (outerPct > 0.1) {
            ctx.fillStyle = 'rgba(255, 170, 0, 0.12)';
            ctx.fillRect(mapX(outerEndPct), padT, mapX(100) - mapX(outerEndPct), drawH);
        }

        // 그리드 + 축 숫자
        ctx.strokeStyle = '#222';
        ctx.lineWidth = 1;
        ctx.fillStyle = '#666';
        ctx.font = '9px "Segoe UI"';
        ctx.beginPath();
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (let i = 0; i <= 4; i++) {
            const p = i * 25;
            const y = mapY(p);
            ctx.moveTo(padL, y); ctx.lineTo(w - padR, y);
            ctx.fillText(`${p}%`, padL - 4, y);
        }
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        for (let i = 0; i <= 4; i++) {
            const p = i * 25;
            const x = mapX(p);
            ctx.moveTo(x, padT); ctx.lineTo(x, padT + drawH);
            ctx.fillText(`${p}%`, x, padT + drawH + 4);
        }
        ctx.stroke();

        // 1:1 기준 대각 점선
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = '#333';
        ctx.beginPath();
        ctx.moveTo(mapX(0), mapY(0));
        ctx.lineTo(mapX(100), mapY(100));
        ctx.stroke();
        ctx.restore();

        // 반응 곡선 그리기
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        for (let step = 0; step <= 200; step++) {
            const p = step * 0.5;
            const yVal = evalOutPct(p, false);
            if (step === 0) ctx.moveTo(mapX(p), mapY(yVal));
            else ctx.lineTo(mapX(p), mapY(yVal));
        }
        ctx.stroke();

        // 실시간 스틱 포인트
        const curIn = Math.max(0, Math.min(100, rawPct || 0));
        const curOut = evalOutPct(curIn, isBypassed);

        // 🟢 우측 스틱 Stick Off-Ratchet 차단선 시각화
        if (prefix === 'rs' && document.getElementById('i-sdg')?.checked === true) {
            const sdgThPct = Math.max(0.0, Math.min(95.0, parseFloat(document.getElementById('v-sdg-th')?.value || '0') || 0));
            const effOffPct = Math.max(innerPct, sdgThPct);
            const effDrawPct = Math.max(0.92, effOffPct);
            const gx = mapX(effDrawPct);
            const isGyroCut = curIn > effDrawPct;

            ctx.save();
            ctx.setLineDash([4, 3]);
            ctx.strokeStyle = isGyroCut ? 'rgba(255, 85, 85, 0.95)' : 'rgba(255, 85, 85, 0.55)';
            ctx.lineWidth = isGyroCut ? 1.8 : 1.2;
            ctx.beginPath();
            ctx.moveTo(gx, padT);
            ctx.lineTo(gx, padT + drawH);
            ctx.stroke();
            ctx.restore();

            const offLabel = Number.isInteger(effOffPct) ? `${effOffPct}%` : `${effOffPct.toFixed(1)}%`;
            ctx.font = 'bold 9px monospace';
            ctx.textBaseline = 'top';
            ctx.fillStyle = isGyroCut ? '#ff5555' : 'rgba(255, 102, 102, 0.75)';
            if (effDrawPct > 65) {
                ctx.textAlign = 'right';
                ctx.fillText(`GYRO OFF ${offLabel}`, gx - 4, padT + 4);
            } else {
                ctx.textAlign = 'left';
                ctx.fillText(`GYRO OFF ${offLabel}`, gx + 4, padT + 4);
            }
        }

        const dotX = mapX(curIn);
        const dotY = mapY(curOut);

        ctx.shadowColor = isBypassed ? '#ffcc00' : '#ffffff';
        ctx.shadowBlur = 10;
        ctx.fillStyle = isBypassed ? '#ffcc00' : '#ffffff';
        ctx.beginPath();
        ctx.arc(dotX, dotY, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;

        // 상단 HUD 수치 (우측에 바이패스 활성 또는 피크 튕김 속도 표시)
        ctx.font = 'bold 10px monospace';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillStyle = '#aaa';
        ctx.fillText(`IN ${curIn.toFixed(0)}% → OUT ${curOut.toFixed(0)}%`, padL + 4, 3);

        if (isBypassed) {
            ctx.textAlign = 'right';
            ctx.fillStyle = '#ffcc00';
            ctx.fillText('BYPASS', w - padR - 2, 3);
        } else if (bypassTh > 0 && peakSpd > 0.05) {
            ctx.textAlign = 'right';
            ctx.fillStyle = '#777';
            ctx.fillText(`PK ${peakSpd.toFixed(1)}%/ms`, w - padR - 2, 3);
        }

        if (window.drawGraphHandles) {
            window.drawGraphHandles(canvasId, ctx, {
                w, h, padL, padB, padT, drawW, drawH,
                maxDrawX: 100, minDrawY: 0, maxDrawY: 100,
                mapX, mapY, applyAntiVisual, evalOutPct,
                curveMode, innerPct, outerEndPct, antiPct, isDisabled: false
            });
        }
    };

    const lsRawFallback = Math.min(100, (Math.hypot(liveSticks.lx || 0, liveSticks.ly || 0) / 32767) * 100);
    const rsRawFallback = Math.min(100, (Math.hypot(liveSticks.rx || 0, liveSticks.ry || 0) / 32767) * 100);

    renderStick1D(
        'lsCurveCanvas', 'ls', '#a3ff12', isVirtual,
        liveSticks.lsRawPct ?? lsRawFallback, liveSticks.lsOutPct ?? 0, !!liveSticks.lsBypass, liveSticks.lsPeakSpd || 0
    );
    renderStick1D(
        'rsCurveCanvas', 'rs', '#a3ff12', isVirtual && !(isDseMouseHybrid && useStickMouse),
        liveSticks.rsRawPct ?? rsRawFallback, liveSticks.rsOutPct ?? 0, !!liveSticks.rsBypass, liveSticks.rsPeakSpd || 0
    );

    requestAnimationFrame(drawDashboardStickCurves);
}

drawDashboardStickCurves();

// ==========================================
// 🟢 [HidHide] 자동 숨김 토글 & 실시간 상태 UI
// ==========================================
window.addEventListener('DOMContentLoaded', async () => {
    const cb = document.getElementById('c-hidhide-enable');
    const modeSelect = document.getElementById('i-hidhide-mode');
    const badge = document.getElementById('hidhide-status-badge');
    const retryBtn = document.getElementById('hidhide-recheck-btn');
    const installBtn = document.getElementById('hidhide-install-btn');
    if (!cb || !badge) return;

    const initCfg = ipcRenderer.sendSync('get-init')?.CONFIG || {};
    cb.checked = initCfg.HIDHIDE_ENABLE === true;
    if (modeSelect) modeSelect.value = initCfg.HIDHIDE_MODE || 'INSTANT';

    const renderHidHideStatus = (st) => {
        if (!st) return;
        retryBtn.style.display = 'none';
        installBtn.style.display = 'none';

        if (!st.installed || st.state === 'NOT_INSTALLED') {
            badge.innerText = 'NOT INSTALLED';
            badge.style.color = '#888';
            badge.style.borderColor = '#444';
            installBtn.style.display = 'inline-block';
            cb.disabled = true;
            if (modeSelect) modeSelect.disabled = true;
            return;
        }

        cb.disabled = false;
        if (modeSelect) modeSelect.disabled = false;
        if (st.state === 'CLOAKED') {
            const isPerm = modeSelect && modeSelect.value === 'PERSISTENT';
            badge.innerText = isPerm ? `HIDDEN (${st.hiddenCount || 1}) · PERM` : `HIDDEN (${st.hiddenCount || 1})`;
            badge.style.color = '#a3ff12';
            badge.style.borderColor = '#a3ff12';
            badge.title = st.detail || '';
        } else if (st.state === 'NEED_ADMIN') {
            badge.innerText = 'NEED ADMIN (관리자 실행 필요)';
            badge.style.color = '#ff5555';
            badge.style.borderColor = '#ff5555';
            retryBtn.style.display = 'inline-block';
        } else if (st.state === 'CLIENT_OPEN') {
            badge.innerText = 'CLOSE HIDHIDE CLIENT';
            badge.style.color = '#ffcc00';
            badge.style.borderColor = '#ffcc00';
            retryBtn.style.display = 'inline-block';
        } else if (st.state === 'NO_TARGET') {
            badge.innerText = 'NO CONTROLLER';
            badge.style.color = '#888';
            badge.style.borderColor = '#444';
        } else if (st.state === 'ERROR') {
            badge.innerText = 'ERROR (로그 확인)';
            badge.style.color = '#ff5555';
            badge.style.borderColor = '#ff5555';
            badge.title = st.detail || '';
            retryBtn.style.display = 'inline-block';
        } else {
            badge.innerText = 'READY (UNHIDDEN)';
            badge.style.color = '#4dd0e1';
            badge.style.borderColor = '#333';
        }
    };

    cb.addEventListener('change', (e) => {
        ipcRenderer.send('update-config', { HIDHIDE_ENABLE: e.target.checked });
    });

    if (modeSelect) {
        modeSelect.addEventListener('change', (e) => {
            ipcRenderer.send('update-config', { HIDHIDE_MODE: e.target.value });
        });
    }

    if (retryBtn) {
        retryBtn.addEventListener('click', () => {
            badge.innerText = 'CHECKING...';
            ipcRenderer.send('hidhide-recheck');
        });
    }

    ipcRenderer.on('hidhide-status', (e, st) => renderHidHideStatus(st));

    const initialSt = await ipcRenderer.invoke('get-hidhide-status');
    renderHidHideStatus(initialSt);
});

// ==========================================
// 🟢 [신규] 동글 하드웨어 360° 실측기 & 1회 회전 테스트 + 스샷 + 미니 계산기
// ==========================================
window.addEventListener('DOMContentLoaded', () => {
    const armBtn = document.getElementById('m360ArmBtn');
    const rotBtn = document.getElementById('m360RotBtn');
    const btnSel = document.getElementById('i-m360-btn');
    const statusEl = document.getElementById('m360-status');
    const cmEl = document.getElementById('m360-cm');
    const inEl = document.getElementById('m360-in');
    const ctsEl = document.getElementById('m360-cts');
    const curSensEl = document.getElementById('v-m360-cur-sens');
    const targetCmEl = document.getElementById('v-m360-target-cm');
    const recSensEl = document.getElementById('m360-rec-sens');

    if (armBtn && statusEl) {
        let armMode = 'NONE'; // 'NONE' | 'MEASURE' | 'ROTATE'
        let lastMeasuredCm = 0;

        const recalcRecommended = () => {
            if (!recSensEl) return;
            const curSens = parseFloat(curSensEl?.value);
            const tgtCm = parseFloat(targetCmEl?.value);
            if (lastMeasuredCm > 0 && curSens > 0 && tgtCm > 0) {
                const rec = curSens * (lastMeasuredCm / tgtCm);
                recSensEl.innerText = rec.toFixed(4);
            } else {
                recSensEl.innerText = '--';
            }
        };

        const updateFromCounts = (rawVal) => {
            const absCounts = Math.abs(Math.round(Number(rawVal) || 0));
            const dpi = Math.max(100, parseFloat(document.getElementById('v-m-real-dpi')?.value) || 1600);
            if (absCounts > 0) {
                const inches = absCounts / dpi;
                const cm = inches * 2.54;
                lastMeasuredCm = cm;
                if (cmEl) cmEl.innerText = `${cm.toFixed(2)} cm`;
                if (inEl) inEl.innerText = `${inches.toFixed(2)} in`;
            } else {
                lastMeasuredCm = 0;
                if (cmEl) cmEl.innerText = '-- cm';
                if (inEl) inEl.innerText = '-- in';
            }
            recalcRecommended();
            return dpi;
        };

        const setArmUI = (mode) => {
            armMode = mode;
            const btnLabel = btnSel?.options[btnSel.selectedIndex]?.text || '지정 버튼';

            if (mode === 'MEASURE') {
                armBtn.innerText = '측정 취소';
                armBtn.style.background = '#ff4444';
                armBtn.style.color = '#fff';
                if (rotBtn) { rotBtn.innerText = '회전 테스트 대기'; rotBtn.style.background = '#ffcc00'; rotBtn.style.color = '#000'; }
                statusEl.innerHTML = `<span style="color:#ffcc00; font-weight:bold;">● 대기 중</span> — 게임에서 기준점을 보고 <b>[${btnLabel}]</b>을 눌러 측정을 시작하세요.`;
            } else if (mode === 'ROTATE') {
                armBtn.innerText = '360° 측정 대기';
                armBtn.style.background = '';
                armBtn.style.color = '';
                if (rotBtn) { rotBtn.innerText = '회전 취소'; rotBtn.style.background = '#ff4444'; rotBtn.style.color = '#fff'; }
                const targetCts = Math.round(Number(ctsEl?.value) || 0);
                statusEl.innerHTML = `<span style="color:#ffcc00; font-weight:bold;">● 회전 대기 중</span> — 게임에서 기준점을 보고 <b>[${btnLabel}]</b>을 누르면 <b>${targetCts}</b> 카운트만큼 1회 회전합니다.`;
            } else {
                armBtn.innerText = '360° 측정 대기';
                armBtn.style.background = '';
                armBtn.style.color = '';
                if (rotBtn) { rotBtn.innerText = '회전 테스트 대기'; rotBtn.style.background = '#ffcc00'; rotBtn.style.color = '#000'; }
            }
        };

        armBtn.addEventListener('click', () => {
            if (armMode !== 'MEASURE') {
                const key = btnSel?.value || 'F9';
                ipcRenderer.send('mouse-360-arm', { mode: 'MEASURE', key });
                setArmUI('MEASURE');
            } else {
                ipcRenderer.send('mouse-360-arm', { mode: 'NONE' });
                setArmUI('NONE');
                statusEl.innerText = '측정이 취소되었습니다.';
            }
        });

        if (rotBtn) {
            rotBtn.addEventListener('click', () => {
                if (armMode !== 'ROTATE') {
                    const targetCts = Math.round(Number(ctsEl?.value) || 0);
                    if (targetCts === 0) {
                        statusEl.innerHTML = `<span style="color:#ff5555; font-weight:bold;">● 오류</span> — RAW COUNTS에 0이 아닌 숫자를 먼저 입력하거나 360°를 측정하세요.`;
                        return;
                    }
                    const key = btnSel?.value || 'F9';
                    ipcRenderer.send('mouse-360-arm', { mode: 'ROTATE', key, counts: targetCts });
                    setArmUI('ROTATE');
                } else {
                    ipcRenderer.send('mouse-360-arm', { mode: 'NONE' });
                    setArmUI('NONE');
                    statusEl.innerText = '회전 테스트가 취소되었습니다.';
                }
            });
        }

        ipcRenderer.on('mouse-360-meas', (e, data) => {
            if (data.state === 1) {
                if (armMode === 'ROTATE') {
                    const targetCts = Math.round(Number(ctsEl?.value) || 0);
                    setArmUI('NONE');
                    statusEl.innerHTML = `<span style="color:var(--accent); font-weight:bold;">● 회전 실행 중...</span> (${targetCts} cts)`;
                } else if (armMode === 'MEASURE') {
                    statusEl.innerHTML = `<span style="color:var(--accent); font-weight:bold;">● 측정 중...</span> — 정확히 360° 한 바퀴 돌린 뒤 지정 키를 한 번 더 누르세요!`;
                }
            } else if (data.state === 2 && armMode === 'MEASURE') {
                setArmUI('NONE');
                const absCounts = Math.abs(data.counts || 0);
                if (ctsEl) ctsEl.value = absCounts;
                const dpi = updateFromCounts(absCounts);
                statusEl.innerHTML = `<span style="color:var(--accent); font-weight:bold;">● 측정 완료!</span> (기준 DPI: ${dpi})`;
            }
        });

        ipcRenderer.on('mouse-360-rotate-done', (e, data) => {
            statusEl.innerHTML = `<span style="color:var(--accent); font-weight:bold;">● 회전 완료!</span> (${data.total} cts) — 기준점과 어긋났다면 RAW COUNTS를 미세 조정해 다시 테스트하세요.`;
        });

        if (ctsEl) ctsEl.addEventListener('input', () => updateFromCounts(ctsEl.value));
        if (curSensEl) curSensEl.addEventListener('input', recalcRecommended);
        if (targetCmEl) targetCmEl.addEventListener('input', recalcRecommended);
        const dpiInput = document.getElementById('v-m-real-dpi');
        if (dpiInput) dpiInput.addEventListener('input', () => updateFromCounts(ctsEl?.value));
    }

    // 🟢 [v4.0.2] 상단바 실시간 센서 폴링 모니터 팝업
    const pollBtn = document.getElementById('pollBtn');
    const pollModal = document.getElementById('poll-monitor-modal');
    const pollClose = document.getElementById('poll-close-btn');
    const pStickHz = document.getElementById('poll-stick-hz');
    const pStickMs = document.getElementById('poll-stick-ms');
    const pStickMm = document.getElementById('poll-stick-mm');
    const pGyroHz  = document.getElementById('poll-gyro-hz');
    const pGyroMs  = document.getElementById('poll-gyro-ms');
    const pGyroMm  = document.getElementById('poll-gyro-mm');

    if (pollBtn && pollModal) {
        const closePollModal = () => {
            pollModal.style.display = 'none';
            ipcRenderer.send('poll-monitor-state', false);
        };
        pollBtn.addEventListener('click', () => {
            pollModal.style.display = 'flex';
            if (pStickHz) pStickHz.innerText = '--- Hz';
            if (pStickMs) pStickMs.innerText = 'Avg: -- ms';
            if (pStickMm) pStickMm.innerText = 'Min -- / Max --';
            if (pGyroHz)  pGyroHz.innerText = '--- Hz';
            if (pGyroMs)  pGyroMs.innerText = 'Avg: -- ms';
            if (pGyroMm)  pGyroMm.innerText = 'Min -- / Max --';
            ipcRenderer.send('poll-monitor-state', true);
        });
        if (pollClose) pollClose.addEventListener('click', closePollModal);
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && pollModal.style.display === 'flex') closePollModal();
        });
        ipcRenderer.on('poll-monitor-data', (e, d) => {
            if (pollModal.style.display !== 'flex') return;
            if (pStickHz) pStickHz.innerText = d.stickHz > 0 ? `${d.stickHz} Hz` : '--- Hz';
            if (pStickMs) pStickMs.innerText = d.stickAvg > 0 ? `Avg: ${d.stickAvg.toFixed(2)} ms` : 'Avg: -- ms';
            if (pStickMm) pStickMm.innerText = d.stickAvg > 0 ? `Min ${d.stickMin.toFixed(1)} / Max ${d.stickMax.toFixed(1)}` : 'Min -- / Max --';
            if (pGyroHz)  pGyroHz.innerText  = d.gyroHz > 0 ? `${d.gyroHz} Hz` : '--- Hz';
            if (pGyroMs)  pGyroMs.innerText  = d.gyroAvg > 0 ? `Avg: ${d.gyroAvg.toFixed(2)} ms` : 'Avg: -- ms';
            if (pGyroMm)  pGyroMm.innerText  = d.gyroAvg > 0 ? `Min ${d.gyroMin.toFixed(1)} / Max ${d.gyroMax.toFixed(1)}` : 'Min -- / Max --';
        });
    }

    // 🟢 상단바 미니 계산기 팝업
    const calcBtn = document.getElementById('calcBtn');
    const calcModal = document.getElementById('mini-calc-modal');
    const calcClose = document.getElementById('calc-close-btn');
    const calcDisp = document.getElementById('calc-display');
    const calcKeys = document.getElementById('calc-keys');

    if (calcBtn && calcModal && calcDisp && calcKeys) {
        const evalCalc = () => {
            const expr = calcDisp.value.replace(/[^0-9+\-*/().\s]/g, '');
            if (!expr.trim()) return;
            try {
                const res = Function(`"use strict"; return (${expr})`)();
                if (Number.isFinite(res)) {
                    calcDisp.value = String(parseFloat(res.toFixed(6)));
                }
            } catch (e) {
                calcDisp.value = 'ERR';
            }
        };

        calcBtn.addEventListener('click', () => {
            calcModal.style.display = 'flex';
            calcDisp.focus();
        });
        if (calcClose) calcClose.addEventListener('click', () => { calcModal.style.display = 'none'; });

        calcKeys.addEventListener('click', (e) => {
            const btn = e.target.closest('button[data-val]');
            if (!btn) return;
            const v = btn.dataset.val;
            if (calcDisp.value === 'ERR') calcDisp.value = '';
            if (v === 'C') calcDisp.value = '';
            else if (v === 'BS') calcDisp.value = calcDisp.value.slice(0, -1);
            else if (v === '=') evalCalc();
            else calcDisp.value += v;
            calcDisp.focus();
        });

        calcDisp.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); evalCalc(); }
            else if (e.key === 'Escape') { calcModal.style.display = 'none'; }
        });
    }
});

// ==========================================
// 🟢 [신규] 게임패드 6슬롯 통합 프로필 전환 & 개발 모드 출고값 내보내기
// ==========================================
window.addEventListener('DOMContentLoaded', async () => {
    const padSel = document.getElementById('pad-profile-select');
    const exportBtn = document.getElementById('exportDefaultsBtn');

    // 개발 모드(!app.isPackaged)에서만 EXPORT DEFAULTS 버튼 노출
    if (exportBtn && typeof ipcRenderer !== 'undefined') {
        try {
            const meta = await ipcRenderer.invoke('get-app-meta');
            if (meta && meta.isPackaged === false) {
                exportBtn.style.display = 'inline-block';
            }
        } catch (e) {}

        exportBtn.addEventListener('click', async () => {
            if (!confirm('현재 모든 게임패드 프로필(1~6) 세팅을 프로젝트 루트의 defaults.json 출고 기본값으로 저장하시겠습니까?\n\n(개인 PC 컨트롤러/오디오/HidHide 상태는 자동으로 초기화되어 저장됩니다.)')) {
                return;
            }
            const kmSnap = (typeof window.captureActivePadKeymap === 'function') ? window.captureActivePadKeymap() : null;
            const res = await ipcRenderer.invoke('export-defaults', kmSnap);
            if (res && res.ok) {
                alert(`✅ 출고 기본값 저장 완료!\n${res.path}`);
            } else {
                alert(`⚠️ 저장 실패: ${res?.error || '알 수 없는 오류'}`);
            }
        });
    }

    // 동일 출력 모드 프로필 전환 시 무재부팅으로 전체 UI 즉시 동기화
    window.applyPadProfileSnapshotToUI = (cfg, cal, km) => {
        const setPair = (rid, nid, val) => {
            if (val === undefined || val === null) return;
            const r = rid ? document.getElementById(rid) : null;
            const n = nid ? document.getElementById(nid) : null;
            if (r) {
                if (r.type === 'checkbox') r.checked = !!val;
                else r.value = val;
            }
            if (n) n.value = val;
        };

        setPair('i-out-mode', null, cfg.OUTPUT_MODE || 'KEYMOUSE');
        setPair('i-dse-gyro-mode', null, cfg.DSE_GYRO_MODE || 'STICK');
        setPair('i-native-gyro-sens', 'v-native-gyro-sens', cfg.NATIVE_GYRO_SENS ?? 1.0);
        setPair('i-native-gyro-ys', 'v-native-gyro-ys', cfg.NATIVE_GYRO_Y_SCALE ?? 1.0);
        setPair('i-native-gdz', 'v-native-gdz', cfg.NATIVE_GYRO_DEADZONE ?? 0.0);
        setPair('i-native-gyro-anti-dz', 'v-native-gyro-anti-dz', cfg.NATIVE_GYRO_ANTI_DEADZONE ?? 0.0);
        setPair('c-native-1to1-lock', null, cfg.NATIVE_1TO1_LOCK !== false);
        setPair('c-dsu-udp-enable', null, cfg.DSU_UDP_ENABLE === true);
        setPair('i-vds4-sens', 'v-vds4-sens', cfg.DS4_SENSITIVITY ?? 20.0);
        setPair('i-rs-anti', 'v-rs-anti', cfg.RS_ANTI_DEADZONE ?? 0.0);
        setPair('i-vds4-anti-dz', 'v-vds4-anti-dz', cfg.RS_ANTI_DEADZONE ?? 0.0);

        setPair('i-dpi', 'v-dpi', cfg.DPI ?? 1600);
        setPair('i-gdz', 'v-gdz', cal.deadzone ?? 0.0);
        setPair('i-mode', null, cfg.MODE || 'ALWAYS_ON');
        if (typeof window.syncTrigThUI === 'function') window.syncTrigThUI(cfg.TRIGGER_THRESHOLD ?? 10000);
        setPair('i-sdg', null, cfg.STICK_DISABLES_GYRO !== false);
        setPair('i-sdg-th', 'v-sdg-th', cfg.STICK_OFF_THRESHOLD ?? 0);
        setPair('i-usm', null, !!cfg.USE_STICK_MOUSE);
        setPair('i-ss', 'v-ss', cfg.STICK_SENS ?? 25.0);

        setPair('i-ls-dz-val', 'v-ls-dz-val', cfg.LS_DEADZONE ?? 4.5);
        setPair('i-rs-dz-val', 'v-rs-dz-val', cfg.RS_DEADZONE ?? 4.5);
        setPair('i-ls-outer', 'v-ls-outer', cfg.LS_OUTER_DEADZONE ?? 0.0);
        setPair('i-rs-outer', 'v-rs-outer', cfg.RS_OUTER_DEADZONE ?? 0.0);
        setPair('i-ls-anti', 'v-ls-anti', cfg.LS_ANTI_DEADZONE ?? 0.0);
        setPair('i-ls-fine-pow', 'v-ls-fine-pow', cfg.LS_FINE_POWER ?? 0.0);
        setPair('i-rs-fine-pow', 'v-rs-fine-pow', cfg.RS_FINE_POWER ?? 0.0);
        setPair('i-ls-fine-rng', 'v-ls-fine-rng', cfg.LS_FINE_RANGE ?? 0);
        setPair('i-rs-fine-rng', 'v-rs-fine-rng', cfg.RS_FINE_RANGE ?? 0);
        setPair('i-ls-bypass', 'v-ls-bypass', cfg.LS_BYPASS_SPEED ?? 0.0);
        setPair('i-rs-bypass', 'v-rs-bypass', cfg.RS_BYPASS_SPEED ?? 0.0);
        setPair('i-ls-snapback', 'v-ls-snapback', cfg.LS_SNAPBACK_MS ?? 0);
        setPair('i-rs-snapback', 'v-rs-snapback', cfg.RS_SNAPBACK_MS ?? 0);
        setPair('i-ls-neg-rc', 'v-ls-neg-rc', cfg.LS_NEG_RC ?? 0.0);
        setPair('i-ls-neg-rc-ms', 'v-ls-neg-rc-ms', cfg.LS_NEG_RC_MS ?? 25);
        setPair('i-rs-neg-rc', 'v-rs-neg-rc', cfg.RS_NEG_RC ?? 0.0);
        setPair('i-rs-neg-rc-ms', 'v-rs-neg-rc-ms', cfg.RS_NEG_RC_MS ?? 25);
        setPair('c-ls-cdamp-en', null, cfg.LS_CDAMP_ENABLE === true);
        setPair('i-ls-cdamp-pct', 'v-ls-cdamp-pct', cfg.LS_CDAMP_PCT ?? 80);
        setPair('i-ls-cdamp-ms', 'v-ls-cdamp-ms', cfg.LS_CDAMP_MS ?? 15);
        setPair('c-rs-cdamp-en', null, cfg.RS_CDAMP_ENABLE === true);
        setPair('i-rs-cdamp-pct', 'v-rs-cdamp-pct', cfg.RS_CDAMP_PCT ?? 80);
        setPair('i-rs-cdamp-ms', 'v-rs-cdamp-ms', cfg.RS_CDAMP_MS ?? 15);
        if (Array.isArray(window._syncStickCdampLocks)) {
            window._syncStickCdampLocks.forEach(fn => { if (typeof fn === 'function') fn(); });
        }
        setPair('i-ls-8way-shape', null, cfg.LS_8WAY_SHAPE || 'OFF');
        setPair('i-ls-8way-diag', 'v-ls-8way-diag', cfg.LS_8WAY_DIAG ?? 45);
        setPair('i-rs-8way-shape', null, cfg.RS_8WAY_SHAPE || 'OFF');
        setPair('i-rs-8way-diag', 'v-rs-8way-diag', cfg.RS_8WAY_DIAG ?? 45);
        if (typeof window.updateLs8WayUI === 'function') window.updateLs8WayUI();
                if (window.stickCustomCurves) {
            const defPts = () => [{ x: 25, y: 25 }, { x: 50, y: 50 }, { x: 75, y: 75 }];
            window.stickCustomCurves.ls.mode = cfg.LS_CURVE_MODE || 'STANDARD';
            window.stickCustomCurves.ls.points = Array.isArray(cfg.LS_CUSTOM_POINTS) ? JSON.parse(JSON.stringify(cfg.LS_CUSTOM_POINTS)) : defPts();
            window.stickCustomCurves.rs.mode = cfg.RS_CURVE_MODE || 'STANDARD';
            window.stickCustomCurves.rs.points = Array.isArray(cfg.RS_CUSTOM_POINTS) ? JSON.parse(JSON.stringify(cfg.RS_CUSTOM_POINTS)) : defPts();
            setPair('i-ls-curve-mode', null, window.stickCustomCurves.ls.mode);
            setPair('i-rs-curve-mode', null, window.stickCustomCurves.rs.mode);
            if (typeof window.updateStickFineLock === 'function') {
                window.updateStickFineLock('ls');
                window.updateStickFineLock('rs');
            }
        }


        setPair('i-gyro-space', null, cfg.GYRO_SPACE || 'PLAYER');
        if (typeof window.updateAnatStatusUI === 'function') {
            window.updateAnatStatusUI(cfg.ANATOMICAL_UX, cfg.ANATOMICAL_UY);
        }
        setPair('i-x-src', null, cfg.MOUSE_X_SRC || '1');
        setPair('i-y-src', null, cfg.MOUSE_Y_SRC || '0');
        setPair('i-x-inv', null, !!cfg.INVERT_X);
        setPair('i-y-inv', null, !!cfg.INVERT_Y);

        setPair('i-fmode', null, cfg.FILTER_MODE || 'AE');
        setPair('i-f-full', 'v-f-full', cal.filterFull ?? 0.32);
        setPair('i-f-off', 'v-f-off', cal.filterOff ?? 0.64);
        setPair('i-min-wt', 'v-min-wt', cal.minWeight ?? 0.06);
        setPair('i-stab-pw', 'v-stab-pw', cal.stabilizePower ?? 0.875);

        setPair('c-jitter-instant', null, cfg.JITTER_ADAPT_INSTANT !== false);
        setPair('c-jitter-cond', null, cfg.JITTER_ADAPT_COND !== false);
        setPair('i-jitter-strength', 'v-jitter-strength', cfg.JITTER_ADAPT_STRENGTH ?? 0.12);
        setPair('c-rumble-damp-enable', null, cfg.RUMBLE_DAMP_ENABLE !== false);
        setPair('i-rumble-damp-str', 'v-rumble-damp-str', cfg.RUMBLE_DAMP_STRENGTH ?? 0.15);
        setPair('i-m-tremor', 'v-m-tremor', cfg.M_TREMOR_SUPPRESSION ?? 0.5);

        if (window.gyroFineState) {
            window.gyroFineState.mouse = {
                type: cfg.M_FINE_TYPE || 'LINEAR',
                pow: cfg.M_FINE_POWER ?? 0.0,
                offset: cfg.M_FINE_OFFSET ?? 0.0,
                rng: cfg.M_SMOOTH_RANGE ?? 0.0
            };
            window.gyroFineState.pad = {
                type: cfg.DS4_FINE_TYPE || 'LINEAR',
                pow: cfg.DS4_FINE_POWER ?? 0.0,
                offset: cfg.DS4_FINE_OFFSET ?? 0.0,
                rng: cfg.DS4_SMOOTH_RANGE ?? 0.0
            };
        }
        setPair('i-ds4-tilt', 'v-ds4-tilt', cfg.DS4_MAX_TILT ?? 127.0);
        setPair('i-ds4-damp', 'v-ds4-damp', cfg.DS4_DAMPING ?? 0.275);
        setPair('i-ds4-buf', 'v-ds4-buf', cfg.DS4_MAX_BUFFER ?? 255.0);
        setPair('i-ds4-gamma', 'v-ds4-gamma', cfg.DS4_RESPONSE_GAMMA ?? 1.0);
        setPair('i-ds4-neg-rc', 'v-ds4-neg-rc', cfg.DS4_NEG_RC ?? 0.0);
        setPair('i-ds4-neg-rc-ms', 'v-ds4-neg-rc-ms', cfg.DS4_NEG_RC_MS ?? 25);
        if (Array.isArray(window._syncNegRcLocks)) {
            window._syncNegRcLocks.forEach(fn => { if (typeof fn === 'function') fn(); });
        }
        if (typeof window.syncYScaleUI === 'function') {
            window.syncYScaleUI(cal.yScale ?? 1.0);
        }

        setPair('i-as', 'v-as', cal.angle_snapping ?? 0.0);
        setPair('i-as-limit', 'v-as-limit', cal.angle_snap_limit ?? 0.0);
        setPair('i-g-vec-mode', null, String(cal.gyroVecMode ?? 2));
        setPair('i-g-vec-damp', 'v-g-vec-damp', cal.gyroVecDamp ?? 0.0);

        setPair('c-btn-ydamp-enable', null, cfg.BTN_YDAMP_ENABLE !== false);
        setPair('i-btn-ydamp-pct', 'v-btn-ydamp-pct', cfg.BTN_YDAMP_PCT ?? 100);
        setPair('i-btn-xdamp-pct', 'v-btn-xdamp-pct', cfg.BTN_XDAMP_PCT ?? 100);
        setPair('i-btn-ydamp-ms', 'v-btn-ydamp-ms', cfg.BTN_YDAMP_MS ?? 11);
        setPair('c-ydamp-face', null, cfg.BTN_YDAMP_FACE !== false);
        setPair('c-ydamp-bumper', null, cfg.BTN_YDAMP_BUMPER !== false);
        setPair('c-ydamp-trigger', null, cfg.BTN_YDAMP_TRIGGER !== false);
        setPair('c-ydamp-dpad', null, cfg.BTN_YDAMP_DPAD !== false);
        setPair('c-ydamp-extra', null, cfg.BTN_YDAMP_EXTRA !== false);
        setPair('c-ydamp-release', null, cfg.BTN_YDAMP_RELEASE === true);
        setPair('i-ft-l2-mode', null, cfg.DS_FORCE_L2_MODE || 'OFF');
        setPair('i-ft-l2-start', 'v-ft-l2-start', cfg.DS_FORCE_L2_START ?? 20);
        setPair('i-ft-l2-force', 'v-ft-l2-force', cfg.DS_FORCE_L2_FORCE ?? 100);
        setPair('i-ft-r2-mode', null, cfg.DS_FORCE_R2_MODE || 'OFF');
        setPair('i-ft-r2-start', 'v-ft-r2-start', cfg.DS_FORCE_R2_START ?? 20);
        setPair('i-ft-r2-force', 'v-ft-r2-force', cfg.DS_FORCE_R2_FORCE ?? 100);
        if (Array.isArray(window._syncForceTriggerLocks)) {
            window._syncForceTriggerLocks.forEach(fn => { if (typeof fn === 'function') fn(); });
        }
        setPair(null, 'v-pad-hold-ms', cfg.PAD_HOLD_MS ?? 250);

        const dzs = cfg.DEADZONES || { 0: 0, 1: 0, 2: 0 };
        for (let i = 0; i < 3; i++) {
            const uiVal = parseFloat(((dzs[i] || 0) * 10).toFixed(2));
            setPair(`i-dz-${i}`, `v-dz-${i}`, uiVal);
        }

        const dseModeEl = document.getElementById('i-dse-gyro-mode');
        if (dseModeEl) dseModeEl.dispatchEvent(new Event('change'));
        else if (typeof window.updateOutModeUI === 'function') window.updateOutModeUI(cfg.OUTPUT_MODE || 'KEYMOUSE');

        ['i-gyro-space', 'c-btn-ydamp-enable', 'i-sdg', 'c-jitter-instant', 'c-rumble-damp-enable'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.dispatchEvent(new Event('change'));
        });
        if (typeof updateFilterUI === 'function') updateFilterUI();
        if (typeof window.applyPadKeymapToUI === 'function') window.applyPadKeymapToUI(km);
    };

    if (padSel) {
        padSel.addEventListener('change', async (e) => {
            const nextId = e.target.value;
            const kmSnap = (typeof window.captureActivePadKeymap === 'function') ? window.captureActivePadKeymap() : null;
            const res = await ipcRenderer.invoke('switch-pad-profile', { nextId, currentKeymap: kmSnap });
            if (!res || !res.ok) return;

            if (res.relaunch) {
                const overlay = document.getElementById('status-overlay');
                const statusMsg = document.getElementById('status-msg');
                const statusSub = document.getElementById('status-sub');
                const spinner = document.getElementById('status-spinner');
                const reconnectBtn = document.getElementById('reconnectBtn');
                if (overlay) {
                    overlay.style.display = 'flex';
                    statusMsg.innerText = "Applying Profile...";
                    statusSub.innerText = "안전한 하드웨어 전환을 위해 시스템을 재시작합니다...";
                    statusMsg.style.color = "var(--accent)";
                    if (spinner) spinner.style.display = 'block';
                    if (reconnectBtn) reconnectBtn.style.display = 'none';
                    if (typeof setLock === 'function') setLock(true);
                }
            } else {
                window.applyPadProfileSnapshotToUI(res.CONFIG, res.CALIBRATION, res.keymap);
            }
        });
    }
});

// ==========================================
// 🟢 [Phase 2] ARCADE FIGHT 8방향 스틱 컨트롤 & 실시간 비주얼라이저
// ==========================================
window.addEventListener('DOMContentLoaded', () => {
    const shapeSel = document.getElementById('i-arc-shape');
    const outSel = document.getElementById('i-arc-stick-out');
    const diagBox = document.getElementById('arc-diag-box');
    const canvas = document.getElementById('arcadeStickCanvas');
    const badgeEl = document.getElementById('arc-numpad-badge');
    if (!shapeSel || !canvas) return;

    const initCfg = ipcRenderer.sendSync('get-init')?.CONFIG || {};

    const setVal = (rid, nid, val) => {
        if (rid && document.getElementById(rid)) document.getElementById(rid).value = val;
        if (nid && document.getElementById(nid)) document.getElementById(nid).value = val;
    };

    setVal('i-arc-shape', null, initCfg.ARCADE_DZ_SHAPE || 'SQUARE');
    setVal('i-arc-stick-out', null, initCfg.ARCADE_STICK_OUT || 'DPAD');
    setVal('i-arc-dz', 'v-arc-dz', initCfg.ARCADE_DZ_SIZE ?? 35);
    setVal('i-arc-hyst', 'v-arc-hyst', initCfg.ARCADE_HYSTERESIS ?? 6);
    setVal('i-arc-diag', 'v-arc-diag', initCfg.ARCADE_DIAG_ANGLE ?? 45);
    setVal('i-arc-snap', 'v-arc-snap', initCfg.ARCADE_SNAPBACK_MS ?? 0);

    const updateDiagLock = () => {
        if (!diagBox) return;
        const isCross = (shapeSel.value === 'CROSS');
        diagBox.style.opacity = isCross ? '0.3' : '1';
        diagBox.style.pointerEvents = isCross ? 'none' : 'auto';
    };
    updateDiagLock();

    shapeSel.addEventListener('change', (e) => {
        updateDiagLock();
        ipcRenderer.send('update-config', { ARCADE_DZ_SHAPE: e.target.value });
    });
    if (outSel) {
        outSel.addEventListener('change', (e) => {
            ipcRenderer.send('update-config', { ARCADE_STICK_OUT: e.target.value });
        });
    }

    setupSync('i-arc-dz', 'v-arc-dz', 'ARCADE_DZ_SIZE');
    setupSync('i-arc-hyst', 'v-arc-hyst', 'ARCADE_HYSTERESIS');
    setupSync('i-arc-diag', 'v-arc-diag', 'ARCADE_DIAG_ANGLE');
    setupSync('i-arc-snap', 'v-arc-snap', 'ARCADE_SNAPBACK_MS');
    setVal('i-arc-debounce', 'v-arc-debounce', initCfg.ARCADE_BTN_DEBOUNCE_MS ?? 0);
    setVal('i-arc-hair', 'v-arc-hair', initCfg.ARCADE_HAIR_TRIGGER_PCT ?? 15);
    setVal('i-arc-socd', null, initCfg.ARCADE_SOCD_MODE || 'NEUTRAL');

    setupSync('i-arc-debounce', 'v-arc-debounce', 'ARCADE_BTN_DEBOUNCE_MS');
    setupSync('i-arc-hair', 'v-arc-hair', 'ARCADE_HAIR_TRIGGER_PCT');
    const socdSel = document.getElementById('i-arc-socd');
    if (socdSel) {
        socdSel.addEventListener('change', (e) => {
            ipcRenderer.send('update-config', { ARCADE_SOCD_MODE: e.target.value });
        });
    }
    

    const ctx = canvas.getContext('2d');
    const trail = [];

    function drawShapePath(cx, cy, r, shape) {
        ctx.beginPath();
        if (shape === 'CIRCLE') {
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
        } else if (shape === 'SQUARE') {
            ctx.rect(cx - r, cy - r, r * 2, r * 2);
        } else if (shape === 'OCTAGON') {
            const k = r * (Math.SQRT2 - 1);
            ctx.moveTo(cx - k, cy - r);
            ctx.lineTo(cx + k, cy - r);
            ctx.lineTo(cx + r, cy - k);
            ctx.lineTo(cx + r, cy + k);
            ctx.lineTo(cx + k, cy + r);
            ctx.lineTo(cx - k, cy + r);
            ctx.lineTo(cx - r, cy + k);
            ctx.lineTo(cx - r, cy - k);
            ctx.closePath();
        } else if (shape === 'CROSS') {
            ctx.moveTo(cx - r, 10); ctx.lineTo(cx - r, canvas.height - 10);
            ctx.moveTo(cx + r, 10); ctx.lineTo(cx + r, canvas.height - 10);
            ctx.moveTo(10, cy - r); ctx.lineTo(canvas.width - 10, cy - r);
            ctx.moveTo(10, cy + r); ctx.lineTo(canvas.width - 10, cy + r);
        }
    }

    function drawArcadeStickVisualizer() {
        const viewArcade = document.getElementById('view-arcade');
        if (!viewArcade || viewArcade.style.display === 'none') {
            requestAnimationFrame(drawArcadeStickVisualizer);
            return;
        }

        const w = canvas.width, h = canvas.height;
        const cx = w / 2, cy = h / 2;
        const maxR = (w / 2) - 14;

        const shape = shapeSel.value || 'SQUARE';
        const dzPct = Math.max(10, Math.min(85, parseFloat(document.getElementById('i-arc-dz')?.value || '35') || 35));
        const hystPct = Math.max(0, Math.min(20, parseFloat(document.getElementById('i-arc-hyst')?.value || '6') || 6));
        const diagDeg = Math.max(15, Math.min(65, parseFloat(document.getElementById('i-arc-diag')?.value || '45') || 45));
        const cardHalf = (90 - diagDeg) / 2;

        const onR = maxR * (dzPct / 100);
        const offR = maxR * (Math.max(5, dzPct - hystPct) / 100);

        ctx.fillStyle = '#0c0c0c';
        ctx.fillRect(0, 0, w, h);

        // 1. 외곽 원형 게이트
        ctx.beginPath();
        ctx.arc(cx, cy, maxR, 0, Math.PI * 2);
        ctx.fillStyle = '#151515';
        ctx.fill();
        ctx.strokeStyle = '#333';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // 2. 대각선 영역 음영 & 8방향 경계선 (CROSS 제외)
        if (shape !== 'CROSS') {
            const diagAngles = [45, 135, -135, -45];
            const halfDiagRad = (diagDeg / 2) * (Math.PI / 180);
            ctx.fillStyle = 'rgba(255, 204, 0, 0.08)';
            diagAngles.forEach(deg => {
                const rad = deg * (Math.PI / 180);
                ctx.beginPath();
                ctx.moveTo(cx, cy);
                ctx.arc(cx, cy, maxR, rad - halfDiagRad, rad + halfDiagRad);
                ctx.closePath();
                ctx.fill();
            });

            ctx.strokeStyle = 'rgba(255, 204, 0, 0.35)';
            ctx.lineWidth = 1;
            const bounds = [cardHalf, 90 - cardHalf, 90 + cardHalf, 180 - cardHalf, -(180 - cardHalf), -(90 + cardHalf), -(90 - cardHalf), -cardHalf];
            bounds.forEach(deg => {
                const rad = deg * (Math.PI / 180);
                ctx.beginPath();
                ctx.moveTo(cx, cy);
                ctx.lineTo(cx + Math.cos(rad) * maxR, cy + Math.sin(rad) * maxR);
                ctx.stroke();
            });
        }

        // 3. 데드존 ON 모형 (빨강 실선) & 히스테리시스 OFF 모형 (하늘 점선)
        if (shape !== 'CROSS') {
            drawShapePath(cx, cy, onR, shape);
            ctx.fillStyle = 'rgba(255, 85, 85, 0.16)';
            ctx.fill();
        }
        drawShapePath(cx, cy, onR, shape);
        ctx.strokeStyle = '#ff5555';
        ctx.lineWidth = 1.8;
        ctx.stroke();

        if (hystPct > 0) {
            ctx.save();
            ctx.setLineDash([4, 3]);
            drawShapePath(cx, cy, offR, shape);
            ctx.strokeStyle = 'rgba(77, 208, 225, 0.75)';
            ctx.lineWidth = 1.2;
            ctx.stroke();
            ctx.restore();
        }

        // 4. 실시간 물리 스틱 좌표 + 12프레임 입력 궤적
        const nx = Math.max(-1, Math.min(1, (liveSticks.lx || 0) / 32767));
        const ny = Math.max(-1, Math.min(1, (liveSticks.ly || 0) / 32767));
        const px = cx + nx * maxR;
        const py = cy + ny * maxR;

        trail.push({ x: px, y: py });
        if (trail.length > 14) trail.shift();

        if (trail.length > 1) {
            for (let i = 1; i < trail.length; i++) {
                const alpha = i / trail.length;
                ctx.strokeStyle = `rgba(163, 255, 18, ${alpha * 0.75})`;
                ctx.lineWidth = 2.5;
                ctx.beginPath();
                ctx.moveTo(trail[i - 1].x, trail[i - 1].y);
                ctx.lineTo(trail[i].x, trail[i].y);
                ctx.stroke();
            }
        }

        // 현재 스틱 점
        const isActive = (liveSticks.arcDirX || 0) !== 0 || (liveSticks.arcDirY || 0) !== 0;
        ctx.beginPath();
        ctx.arc(px, py, 5.5, 0, Math.PI * 2);
        ctx.fillStyle = isActive ? '#a3ff12' : '#ffffff';
        ctx.shadowColor = isActive ? '#a3ff12' : '#ffffff';
        ctx.shadowBlur = 10;
        ctx.fill();
        ctx.shadowBlur = 0;

        // 텐키 방향 뱃지 업데이트
        if (badgeEl) {
            const np = liveSticks.arcNumpad ?? 5;
            const arrows = { 1: '↙', 2: '↓', 3: '↘', 4: '←', 5: 'N', 6: '→', 7: '↖', 8: '↑', 9: '↗' };
            badgeEl.innerText = `DIR: ${arrows[np] || 'N'} (${np})`;
            badgeEl.style.color = np === 5 ? '#888' : '#a3ff12';
            badgeEl.style.borderColor = np === 5 ? '#333' : '#a3ff12';
        }

        requestAnimationFrame(drawArcadeStickVisualizer);
    }

    drawArcadeStickVisualizer();
    
});
// 🟢 [ARCADE 한 화면 키매퍼 & 모드별 키맵 스왑]
let arcadeKeymap = { enabled: false, ls: { up: '', down: '', left: '', right: '' }, buttons: [] };
window.activeArcPadIdx = null;

function syncArcadeKeymapToEngine() {
    const enabled = !!arcadeKeymap.enabled;
    ipcRenderer.send('live-apply', enabled ? {
        isDisabled: false,
        profile: 'ARCADE',
        buttons: arcadeKeymap.buttons || [],
        sticks: { ls: arcadeKeymap.ls || {}, rs: {} },
        triggers: {},
        touchpad: {}
    } : { isDisabled: true });
    ipcRenderer.send('sync-pad-keymap', arcadeKeymap);
}

function renderArcadeMappings() {
    const cb = document.getElementById('i-arc-remap-enable');
    const body = document.getElementById('arc-remap-body');
    const list = document.getElementById('arc-mapping-list');
    if (!list) return;

    if (cb) cb.checked = !!arcadeKeymap.enabled;
    if (body) {
        body.style.opacity = arcadeKeymap.enabled ? '1' : '0.3';
        body.style.pointerEvents = arcadeKeymap.enabled ? 'auto' : 'none';
    }

    ['up', 'down', 'left', 'right'].forEach(d => {
        const el = document.getElementById(`v-arc-${d}`);
        if (el) el.value = arcadeKeymap.ls?.[d] || '';
    });

    list.innerHTML = '';
    (arcadeKeymap.buttons || []).forEach((item, idx) => {
        const row = document.createElement('div');
        row.className = 'mapping-row';
        row.innerHTML = `
            <button class="mapping-btn-pad" data-role="pad">${getTranslatedBtn(item.padBtn)}</button>
            <span class="mapping-arrow">→</span>
            <input type="text" class="mapping-input-key" data-arc-btn="${idx}" placeholder="Click to Bind Key..." value="${item.key || ''}" readonly>
            <button class="mapping-delete" data-role="del">✕</button>
        `;
        row.querySelector('[data-role="pad"]').onclick = (e) => {
            e.target.innerText = 'Listening...';
            e.target.style.color = 'var(--accent)';
            window.activeArcPadIdx = idx;
            ipcRenderer.send('start-mapping-keymapper');
        };
        row.querySelector('[data-role="del"]').onclick = () => {
            arcadeKeymap.buttons.splice(idx, 1);
            renderArcadeMappings();
            syncArcadeKeymapToEngine();
        };
        list.appendChild(row);
    });
}

window.applyArcPadBtn = (idx, btnName) => {
    if (arcadeKeymap.buttons[idx]) {
        arcadeKeymap.buttons[idx].padBtn = btnName;
        renderArcadeMappings();
        syncArcadeKeymapToEngine();
    }
};

window.applyArcVKKey = (params, keyName) => {
    if (params.type === 'arcDir') {
        if (!arcadeKeymap.ls) arcadeKeymap.ls = {};
        arcadeKeymap.ls[params.dir] = keyName;
    } else if (params.type === 'arcBtn' && arcadeKeymap.buttons[params.idx]) {
        arcadeKeymap.buttons[params.idx].key = keyName;
    }
    renderArcadeMappings();
    syncArcadeKeymapToEngine();
};

window.addEventListener('DOMContentLoaded', () => {
    const cb = document.getElementById('i-arc-remap-enable');
    const addBtn = document.getElementById('addArcMappingBtn');
    const resetBtn = document.getElementById('resetArcMappingBtn');
    if (cb) cb.addEventListener('change', (e) => { arcadeKeymap.enabled = e.target.checked; renderArcadeMappings(); syncArcadeKeymapToEngine(); });
    if (addBtn) addBtn.addEventListener('click', () => { arcadeKeymap.buttons.push({ padBtn: 'Press Pad', key: '', mode: 'normal' }); renderArcadeMappings(); syncArcadeKeymapToEngine(); });
    if (resetBtn) resetBtn.addEventListener('click', () => {
        if (!confirm('아케이드 키 매핑을 모두 비우시겠습니까?')) return;
        arcadeKeymap.ls = { up: '', down: '', left: '', right: '' };
        arcadeKeymap.buttons = [];
        renderArcadeMappings();
        syncArcadeKeymapToEngine();
    });
});

window.reloadModeKeymap = async (mode) => {
    if (typeof ipcRenderer === 'undefined') return;
    const saved = await ipcRenderer.invoke('load-config');
    if (!saved) return;

    if (mode === 'ARCADE') {
        const km = saved.ARCADE_KEYMAP || {};
        arcadeKeymap = {
            enabled: !!km.enabled,
            ls: Object.assign({ up: '', down: '', left: '', right: '' }, km.ls || km.sticks?.ls || {}),
            buttons: Array.isArray(km.buttons) ? JSON.parse(JSON.stringify(km.buttons)) : []
        };
        renderArcadeMappings();
        syncArcadeKeymapToEngine();
    } else {
        const activePadId = saved.PAD_ACTIVE_PROFILE || 'P1';
        const activeSlot = saved.PAD_PROFILES?.[activePadId];
        if (typeof window.applyPadKeymapToUI === 'function') {
            window.applyPadKeymapToUI(activeSlot?.keymap || null);
        }
        if (typeof syncToEngine === 'function') syncToEngine();
    }
};
