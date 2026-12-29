// ==========================================
// Antarctica Engine i18n (KR <-> EN) Drop-in Engine v2
// ==========================================
(function () {
    const STORAGE_KEY = 'ae_ui_lang';
    let currentLang = localStorage.getItem(STORAGE_KEY) || 'ko';
    let isApplying = false;

    const origTextMap = new WeakMap();
    const origAttrMap = new WeakMap();

    const EXACT_MAP = {
        // 홈 화면
        "안타티카 자이로 & 패드 매핑 제어": "Antarctica Gyro & Gamepad Remapping",
        "가상 패드를 안전하게 해제하는 중입니다...": "Safely disconnecting virtual gamepad...",
        "초정밀 마우스 직결 & 필터 제어": "Precision Mouse Direct & Filter Control",
        "* 필터 · 파인튜닝 · 키 리매핑이 프로필별로 통합 저장됩니다. (물리 DPI · 오토 파서 공통 유지)":
            "* Filter, fine-tuning, and key remapping are saved per profile. (Physical DPI & Auto Parser remain global)",
        "Vertical Ratio % (수직 감도 비율)": "Vertical Ratio %",
        "* KBM 마우스 자이로 및 가상 패드 스틱 자이로 공용 미세조정 커브입니다. (Fine Power = 0 시 자동 Raw Bypass)":
            "* Unified fine-tuning curve for KBM Mouse Gyro & Virtual Pad Stick Gyro. (Auto Raw Bypass when Fine Power = 0)",
        "아날로그 아케이드 스틱 & 버튼 제어": "Analog Arcade Stick & Button Control",
        "* 자이로 센서 및 필터 연산을 100% 차단한 초경량 1000Hz 아케이드게임 전용 파이프라인입니다.":
            "* Ultra-light 1000Hz fighting-game pipeline with gyro sensors and filters 100% bypassed.",
        "* 아날로그 스틱을 4-Way / 8-Way 아케이드 레버 마이크로 스위치 감각으로 변환합니다.":
            "* Converts analog stick into 4-Way / 8-Way arcade lever micro-switch feel.",
        "실선: ON 접점 · 점선: OFF 복귀(히스테리시스) · 궤적: 최근 입력":
            "Solid: ON Actuation · Dashed: OFF Release (Hysteresis) · Trail: Recent Input",
        "D-Pad + Analog 동시 출력": "D-Pad + Analog Simultaneous",
        "* 0ms = 즉시 입력. 1~6ms 설정 시 스침(오입력) 차단.":
            "* 0ms = Instant input. 1–6ms blocks accidental brush touches.",
        "* 설정값(%)만 살짝 눌러도 즉시 디지털 ON(100%) 발동.":
            "* Triggers instant digital ON (100%) at the set pull threshold (%).",
        "* 스틱과 십자키 반대 방향 동시 입력 꼬임 방지.":
            "* Prevents opposite-direction input conflicts between stick and D-Pad.",
        "* 상단 8방향 스틱 엔진 결과가 아래 4방향 키로 직결되며, 게임패드 프로필과 분리 저장됩니다.":
            "* Links the 8-way stick engine above directly to the 4 directional keys below, saved separately from gamepad profiles.",
        "* 가상 패드(USBIP) 없이 안타티카 3D 필터 자이로·가속도계를 Cemuhook DSU UDP(127.0.0.1:26760)로 직송합니다.":
            "* Streams Antarctica 3D-filtered gyro & accel via Cemuhook DSU UDP (127.0.0.1:26760) without Virtual Pad / USBIP.",
        "* 0 = OFF (권장). 에뮬레이터나 노이즈가 큰 패드에서 미세 바닥 떨림만 3D 원형으로 컷합니다. (S자 부드러운 복구)":
            "* 0 = OFF (Recommended). Cuts floor micro-jitter in 3D sphere with smooth S-curve recovery for emulators or noisy pads.",
        "감도 1.00x · 수직 100% · Always On으로 고정해 네이티브 게임 및 에뮬레이터의 센서 퓨전을 완벽히 유지합니다.":
            "Locks Sens 1.00x, Y-Scale 100%, and Always On to preserve clean sensor fusion in native games and emulators.",
        "Cemu, Dolphin, Ryujinx, Yuzu, RPCS3 등 Cemuhook DSU 클라이언트로 3D 필터 자이로를 동시 송출합니다.":
            "Simultaneously streams 3D-filtered gyro to Cemuhook DSU clients (Cemu, Dolphin, Ryujinx, Yuzu, RPCS3).",
        "가속도계 · 자이로 센서 퓨전 보호를 위해": "Locked to",
        "Always On 1:1 직송": "Always On 1:1 passthrough",
        "으로 고정됩니다.": " to protect accel + gyro sensor fusion.",
        "감도 · 수직 비율 · 래칫 · 반전은": "Configure sensitivity, vertical ratio, ratchet, and invert in",
        "에뮬레이터나 게임": "Game or your emulator",
        "에서 설정하세요.": ".",


        // 마우스 탭
        "* 마우스 버튼을 누르는 순간 지정된 시간(ms) 동안만 X/Y 감도를 비대칭으로 낮춰 클릭 시 에임 튐을 억제합니다. (동글 0ms 처리)":
            "* Briefly reduces X/Y sensitivity on mouse button press (ms) to suppress aim shake when clicking. (0ms dongle hardware)",      
        "* 필터 · 파인튜닝 · 가속 · 키 리매핑이 프로필별로 통합 저장됩니다. (물리 DPI · 오토 파서 공통 유지)":
            "* Filter, Fine-Tuning, Acceleration, and Key Remapping are saved per profile. (Physical DPI & Auto Parser are shared)",
        "* 사용 중인 마우스의 실제 DPI를 입력하면 엔진의 X축(속도) 기준점과 마찰력이 완벽하게 동기화됩니다.":
            "* Enter your mouse's actual DPI to sync the engine's X-axis speed reference and friction.",
        "* 동글 내부 펌웨어의 보간 엔진(EEPROM) 해상도 레벨을 결정합니다.":
            "* Sets the internal dongle firmware interpolation (EEPROM) resolution level.",
        "적용안함 (Raw Bypass) - 필터 100% 해제": "Disabled (Raw Bypass) - 100% Bypass",
        "16K (16384) - 하드코어": "16K (16384) - Hardcore",
        "Curve (포물선 - 에임 안정성 높음)": "Curve (Parabolic - High Stability)",
        "Linear (직선형 - 경쾌하고 정직함)": "Linear (Snappy & Direct)",
        "Soft-Linear (부드러운 직선형)": "Soft-Linear (Smooth Linear)",
        "가속 엔진 활성화": "Enable Acceleration",
        "키 리매핑 활성화": "Enable Key Remapping",
        "* 동글 내부에서 0ms 하드웨어 처리됩니다. 매핑하지 않은 버튼은 기본 마우스로 통과되며, 기본 레이어 좌클릭은 안전을 위해 보호됩니다.":
            "* Processed at 0ms inside the dongle hardware. Unmapped buttons pass through normally; base-layer Left Click is protected.",
        "등록된 매핑이 없습니다. (+ ADD MAPPING을 눌러 추가하세요)":
            "No mappings registered. (Click + ADD MAPPING to add)",
        "* 센서 물리 X/Y 축 기준으로 100% 원시 출력합니다.":
            "* Outputs 100% raw movement along the sensor's physical X/Y axes.",
        "* 진행 방향(100% Raw)은 0ms 통과시키고, 잔떨림만 감쇠합니다. 급선회·반전 시 즉시 바이패스됩니다.":
            "* Passes forward motion 100% raw (0ms) while damping orthogonal micro-jitter. Instantly bypasses on sharp turns or reversals.",
        "* 정지 시간에 따라 방향 기억 유효성을 부드럽게 감쇠시켜, 짧은 정지 후 재출발 시 더 가볍고 자연스럽게 전환됩니다.":
            "* Smoothly decays direction-memory validity during pauses for lighter, more natural re-engagement after micro-stops.",
        
        // 대시보드 (<b> 태그 분리 노드 포함)
        "서드파티 DS4 컨트롤러(Leadjoy 등)에서 자이로 속도가 2배로 출력될 때 0.5배로 보정합니다.":
            "Halves gyro speed (0.5x) for 3rd-party DS4 controllers that output at 2x scale.",
        "* 모터 진동(사격·폭발·피격)이 발생할 때만 극저속 구간의 스무딩과 반전 상쇄를 일시 강화합니다.":
            "* Temporarily boosts micro-zone smoothing and tremor cancellation only while controller rumble is active.",        
        "마이크로 스위치 버튼을 뗄 때 발생하는 스프링 반동(Top-out)도 함께 억제합니다.":
            "Also suppresses spring rebound (top-out) when releasing micro-switch buttons.",
        "* 가상": "* Outputs as Virtual",
        "듀얼센스 엣지": "DualSense Edge",
        "엑스박스 360": "Xbox 360",
        "패드로 출력하며, 자이로를 스틱으로 사용합니다. USBIP의 설치가 필요합니다.":
            "gamepad and maps gyro to Right Stick. USBIP driver required.",
        "* 윈도우 소프트웨어 API로 키보드와 마우스 신호를 출력합니다.":
            "* Outputs keyboard and mouse signals via Windows Software API.",
        "* 안타티카 하드웨어 동글을 통해 키마 신호를 전송합니다.":
            "* Sends keyboard and mouse signals via Antarctica Hardware Dongle.",
        "* 자이로를 8비트 우스틱으로 변환하여 모든 패드 지원 게임에서 사용합니다.":
            "* Converts gyro into 8-bit Right Stick for all gamepad-supported games.",
        "* 자이로를 우스틱으로 변환하지 않고 진짜 듀얼센스의 16비트 센서로 다이렉트 전송합니다. (인게임 자이로 지원 게임 전용)":
            "* Sends 16-bit native DualSense gyro directly without stick conversion. (For games with native gyro support)",
        "* 이동·버튼·어댑티브 트리거·햅틱은 가상 DSE로, 자이로 에임은 윈도우 1:1 마우스로 동시 출력합니다. (패드+마우스 동시 입력 지원 게임 전용)":
            "* Outputs movement, triggers, and haptics via Virtual DSE while outputting gyro as 1:1 Windows mouse. (Mixed-input games)",
        "* 이동·버튼·어댑티브 트리거·햅틱은 가상 DSE로, 자이로 마우스·키매핑은 안타티카 하드웨어 동글로 동시 출력합니다.":
            "* Outputs movement, triggers, and haptics via Virtual DSE while sending gyro mouse & keys via Antarctica Dongle.",
        "* 1.00x = 순정 듀얼센스 1:1 기준. 인게임에 자이로 감도 조절이 없거나 너무 빠를 때 배율을 조절하며, ADVANCED의 AE 필터·3축 데드존도 함께 적용됩니다.":
            "* 1.00x = Stock DualSense 1:1 scale. Adjust when games lack gyro sensitivity options; AE Filter & 3-axis deadzones in ADVANCED also apply.",
        "* 하단 RIGHT STICK의 ANTI-DZ와 실시간 동기화되며, 물리 스틱 + 자이로 합산 후 1회만 적용됩니다.":
            "* Synced with RIGHT STICK ANTI-DZ below; applied once after combining physical stick + gyro.",
        "주의:": "WARNING:",
        "스틱 자이로(Stick Emulation)는": "Stick Emulation gyro is for",
        "싱글플레이·협동 게임 및 접근성 보조 전용": "single-player, co-op, and accessibility use only",
        "입니다. 경쟁 PvP/FPS 게임에서 에임 어시스트와 함께 사용할 경우 운영정책 위반(제재) 사유가 될 수 있으며, 일부 경쟁 게임에서는 안전을 위해 자동 차단됩니다.":
            ". Using it with Aim Assist in competitive PvP/FPS games may violate ToS and result in a ban. It is automatically disabled in supported competitive titles.",
        "감지됨 — 스틱 자이로가 자동 비활성화되었습니다.": "detected — Stick Gyro has been automatically disabled.",
        "* 0% = 우스틱 이너 데드존 초과 즉시 OFF · 설정값(%) 이상 기울일 때만 자이로 차단":
            "* 0% = OFF immediately past RS inner deadzone · Blocks gyro only above set %",
        "* 자이로 DPI·필터와 완전히 분리되어 하단 RIGHT STICK 그래프 설정으로만 독립 동작합니다.":
            "* Completely independent from Gyro DPI/Filters; controlled only by RIGHT STICK settings below.",
        "X: 물리 기울기(%) · Y: 최종 출력(%)": "X: Physical Tilt (%) · Y: Final Output (%)",
        "▶ Fine-Tuning & Snapback (파인튜닝 · 바이패스 · 스냅백)": "▶ Fine-Tuning & Snapback",
        "▼ Fine-Tuning & Snapback (파인튜닝 · 바이패스 · 스냅백)": "▼ Fine-Tuning & Snapback",
        "FINE POWER (-역곡선 / +억제)": "FINE POWER (-Boost / +Damp)",
        "* Force Matching Polling Rate(폴링레이트 설정)": "* Force Matching Polling Rate",
        "* 컨트롤러 자체 축(Yaw / Roll) 기준으로 출력합니다.":
            "* Outputs based on the controller's local axes (Yaw / Roll).",
        "* 수평(X)은 중력 기준으로 Yaw/Roll을 자동 합성하고, 수직(Y)은 컨트롤러 Pitch를 유지합니다.":
            "* Automatically blends Yaw/Roll horizontally using gravity while keeping local Pitch.",
        "* 수평(X)과 수직(Y) 모두 지면(중력) 기준으로 고정합니다. 패드를 기울여도 화면 수평선이 유지됩니다.":
            "* Locks both horizontal (X) and vertical (Y) axes to gravity, keeping the horizon level.",
        "* 가속도계 없이 본인의 손목 회전 축(UX/UY)만 0ms 투영하여 비틀림(제3축) 노이즈를 물리적으로 소거합니다.":
            "* Projects directly onto your calibrated wrist axes (UX/UY) at 0ms without accel, eliminating 3rd-axis twist noise.",
        "* 고속 플릭 시 가속도계 오염을 차단하고, ±35° 이내 롤 기울기만 부드럽게 보정하여 헤드라인을 유지합니다.":
            "* Gates accelerometer during fast flicks and soft-clamps roll tilt within ±35° to keep your horizon level.",
        "학습된 축: 기본값 (Yaw / Pitch)": "Calibrated Axes: Default (Yaw / Pitch)",
        "1/2단계 (5초): 평소 그립으로 좌우(수평)로 자연스럽게 흔들어 주세요...":
            "Step 1/2 (5s): Naturally swing Left/Right (Horizontal) in your normal grip...",
        "2/2단계 (5초): 이번엔 상하(수직)로 자연스럽게 움직여 주세요...":
            "Step 2/2 (5s): Now naturally move Up/Down (Vertical)...",
        "컨트롤러가 연결되어 있지 않습니다.": "Controller is not connected.",
        "학습 실패": "Calibration failed",

        // ADVANCED
        "자이로 파인튜닝 해상도 (PC 엔진)": "Gyro Fine-Tuning Resolution (PC Engine)",
        "* PC 내부에서 연산되는 가상 패드 및 소프트웨어 마우스의 파인튜닝 곡선 해상도를 결정합니다.":
            "* Sets the fine-tuning curve resolution for PC software mouse and virtual gamepad.",
        "* 방향 효율비(ER)로 의도된 트래킹과 제자리 떨림을 구분해 미세 구간 필터 강도를 유동 보정합니다.":
            "* Uses Efficiency Ratio (ER) to distinguish intentional tracking from micro-jitter and adapt filter strength.",
        "* 기계적인 마찰력 없이, 에임을 멈췄을 때 바르르 떠는 수전증만 완벽하게 흡수합니다.":
            "* Absorbs micro-tremors when holding aim without adding mechanical friction.",
        "* 초보자를 위한 원버튼 마우스 자이로 에임 안정화 (수전증 완벽 억제)":
            "* One-click mouse gyro aim stabilization for suppressing hand tremor.",
        "활성화 (ENABLE)": "ENABLE",
        "* 가상 패드(DSE, X360) 모드일 때 우스틱으로 전송되는 자이로 신호의 미세 떨림과 가속을 제어합니다.":
            "* Controls micro-jitter and acceleration of gyro-to-right-stick output in Virtual Pad mode.",
        "* 1.00 = 선형(기본). 게임 우스틱이 지수 곡선(먹먹함)을 강제할 때 1.50 ~ 2.20으로 올리면 마우스처럼 1:1 직선 감각으로 펴집니다.":
            "* 1.00 = Linear (Default). Raise to 1.50~2.20 to linearize games with heavy exponential stick curves.",
        "* 빠르게 꺾는 순간 출력을 선제 부스트해 게임 내부의 스틱 스무딩·가속 지연을 상쇄합니다. (0 = OFF, 권장 0.25 ~ 0.60)":
            "* Pre-boosts output on rapid turns to counteract in-game stick smoothing and ramp-up lag. (0 = OFF, recommended 0.25–0.60)",
        "가속 엔진 활성화 (ENABLE ACCEL)": "ENABLE ACCEL",
        "* 0 = 무제한. 설정한 속도를 넘어가면 보정이 풀려 대각선 플릭이 자유로워집니다.":
            "* 0 = Unlimited. Snapping releases above this speed for free diagonal flicks.",
        "* 0 = OFF. 진행 방향(100% Raw)은 0ms 통과시키고 잔떨림만 감쇠합니다. 급선회·반전 시 즉시 바이패스됩니다.":
            "* 0 = OFF. Passes forward motion 100% raw (0ms) while damping orthogonal micro-jitter. Instantly bypasses on sharp turns or reversals.",
        "* 0 = OFF. 정지·래칫 시간에 따라 방향 기억 유효성을 부드럽게 감쇠시켜, 재출발 시 더 가볍고 자연스럽게 전환됩니다.":
            "* 0 = OFF. Smoothly decays direction-memory validity during pauses/ratcheting for lighter, more natural re-engagement.",
        "* 버튼을 누르는 순간 지정된 시간(ms) 동안만 X/Y 감도를 비대칭으로 낮춰 클릭·점프·스킬 연타 시 에임 튐을 억제합니다. (홀드 유지 시 1회 후 자동 해제)":
            "* Briefly reduces X/Y sensitivity on button press (ms) to suppress aim shake during clicks/jumps. (Triggers once per press)",
        "L3 / R3 · 패들": "L3 / R3 · Paddles",
        "* 게임 지원 여부와 무관하게 L2/R2 물리 트리거 감각을 강제 설정합니다. (OFF 시 게임 기본)":
            "* Forces L2/R2 physical trigger feel regardless of game support. (OFF = Game Default)",

        // HAPTIC EQ
        "* Virtual DSE 모드에서 게임이 보내는 4ch 햅틱 · 내장 스피커 · 무선 럼블 · 어댑티브 트리거를 실시간 튜닝합니다.":
            "* Real-time tuning for 4ch haptics, built-in speaker, wireless rumble, and adaptive triggers in Virtual DSE mode.",
        "L / R BALANCE (좌 -1.0 ~ +1.0 우)": "L / R BALANCE (L -1.0 ~ +1.0 R)",
        "묵직한 충격": "Heavy Impact",
        "날카로운 타격": "Sharp Hit",
        "폭발/발소리": "Explosions / Footsteps",
        "총성/금속음": "Gunshots / Metallic",
        "* Powered by WASAPI Loopback: 스테레오 믹스 없이 USB DAC, 무선 게이밍 헤드셋 등 모든 사운드 출력 장치에서 무설정으로 바로 동작합니다.":
            "* Powered by WASAPI Loopback: Works out of the box on USB DACs and wireless headsets without Stereo Mix.",
        "DualSense 및 트리거 진동 지원 서드파티 패드 전용입니다. 일반 패드는 꺼두셔도 됩니다.":
            "For DualSense and 3rd-party controllers with trigger rumble. Can be left off for standard pads.",
        "피격/발사 진동 씹힘 방지 (0%=끄기 · 100%=완전 양보)":
            "Prevents native hit/shot rumble from being drowned out (0%=OFF · 100%=Full Yield)",
        "* TIP: 듀얼센스 햅틱 지원 게임(Virtual DSE)에서는 위":
            "* TIP: For DualSense haptic games (Virtual DSE), use the",
        "단독 사용을, 진동이 없거나 밋밋한 게임에서는 아래":
            "above alone; for games with weak or no rumble, enable",
        "활성화를 권장합니다.":
            "below.",
        "System All (시스템 전체 사운드)": "System All",
        "Auto Foreground (현재 활성 창 자동 추적)": "Auto Foreground Window",

        // Fine Aim Calibration 모달 (<br> 분리 노드 포함)
        "표적 속도": "Target Speed",
        "표적 크기": "Target Size",
        "캔버스를 클릭해 측정을 시작하세요": "Click the canvas to start calibration",
        "캔버스 클릭 또는 패드 Cross(A) 버튼으로 측정을 시작하세요": "Click the canvas or press Cross (A) to start",
        "1단계: 2초간 정지 홀딩 (수전증 측정) → 2단계: 본인이 생각하는 가장 느린 '1의 미세 움직임' 테스트":
            "Step 1: Hold still for 2s (Tremor Test) → Step 2: Slowest micro-movement tracking test",
        "* 측정 중에는 동글 필터가 임시로 0% 바이패스됩니다. (ESC로 언제든 중단)":
            "* Dongle filter is temporarily bypassed (0%) during test. (Press ESC anytime to abort)",
        "* 기준 AE 필터(0.32 / 0.64 / 0.06 / 0.875)가 적용된 커서로 추적하며, 내부 원시 IMU와 정확도로 최적값을 산출합니다. (ESC 또는 Circle/B로 중단)":
            "* Tracks with baseline AE filter (0.32/0.64/0.06/0.875) and calculates optimal values from raw IMU & accuracy. (ESC or Circle/B to abort)",
        "1단계: 마우스에 손을 올리고 2초간 완전히 정지하세요": "Step 1: Rest hand on mouse and hold completely still for 2s",
        "1단계: 컨트롤러를 들고 2초간 완전히 정지하세요": "Step 1: Hold controller naturally and stay still for 2s",
        "평소 에임을 홀딩할 때의 자연스러운 손 힘으로 가만히 유지해 주세요.": "Keep your normal aiming grip as steady as possible.",
        "2단계: 본인이 생각하는 '1의 미세 움직임'으로 천천히 따라가세요": "Step 2: Track the target slowly with your finest micro-movements",
        "원거리 헤드라인을 1픽셀씩 맞추듯 가장 느리고 정교하게 움직여 주세요": "Move as slowly and precisely as lining up a long-range pixel shot.",
        "⚠️ unadjustedMovement 미지원 환경이라 일반 포인터 락으로 동작 중입니다. Windows 포인터 가속(EPP)을 끄고 테스트하세요.":
            "⚠️ unadjustedMovement not supported; using standard Pointer Lock. Disable Windows Enhance Pointer Precision (EPP).",
        "측정 완료! 추천 세팅이 산출되었습니다": "Calibration Complete! Recommended settings ready",
        "가볍게 (직결 위주)": "Light (Direct Feel)",
        "표준 (권장)": "Standard (Recommended)",
        "단단하게 (억제 위주)": "Firm (High Stability)",
        "가볍게": "Light",
        "표준": "Standard",
        "단단하게": "Firm",
        "FILTER FULL 안쪽 바닥 파인튜닝 함께 적용": "Also apply floor Fine-Tuning inside FILTER FULL",
        "다시 측정": "Retry",
        "적용 (APPLY)": "APPLY",
        "유지": "Keep",

        // Mouse Auto Parser 모달
        "동글 파서 상태 확인 중...": "Checking dongle parser status...",
        "마우스를 움직이면 원본 HEX 패킷이 여기에 표시됩니다...": "Move the mouse to see raw HEX packets here...",
        "자동 파서가 작동하지 않는 마우스만 아래 학습을 진행하세요": "Use learner only if your mouse is not supported by Auto Parser",
        "마우스 커서가 움직이지 않아도 키보드": "Even if the cursor doesn't move, press",
        "키로 시작할 수 있습니다.": "to start.",
        "오른쪽(→) · 왼쪽(←) · 아래(↓) · 위(↑) · 좌클릭 · 휠 순서로 각 2.5초간 자동 수집합니다.":
            "Auto-collects for 2.5s each: Right (→) · Left (←) · Down (↓) · Up (↑) · Left Click · Wheel.",
        "학습 시작 (SPACE)": "Start Learning (SPACE)",
        "자동 파서로 복귀": "Revert to Auto Parser",
        "임시 테스트 적용": "Apply Temp Test",
        "동글 영구 저장 (EEPROM)": "Save to Dongle (EEPROM)",
        "1/6 단계: 마우스를 오른쪽(→)으로 천천히 밀어주세요": "Step 1/6: Slowly move mouse Right (→)",
        "2/6 단계: 마우스를 왼쪽(←)으로 천천히 밀어주세요": "Step 2/6: Slowly move mouse Left (←)",
        "3/6 단계: 마우스를 아래쪽(↓)으로 천천히 당겨주세요": "Step 3/6: Slowly move mouse Down (↓)",
        "4/6 단계: 마우스를 위쪽(↑)으로 천천히 밀어주세요": "Step 4/6: Slowly move mouse Up (↑)",
        "5/6 단계: 좌클릭을 2~3회 천천히 눌렀다 떼세요": "Step 5/6: Press & release Left Click 2–3 times",
        "6/6 단계: 휠을 위/아래로 굴려주세요": "Step 6/6: Scroll the wheel Up/Down",
        "수평(+) 축 위치를 탐색합니다.": "Detecting horizontal (+) axis.",
        "8비트 / 12비트 / 16비트 부호 확장을 판별합니다.": "Detecting 8/12/16-bit sign extension.",
        "수직(+) 축 위치를 탐색합니다.": "Detecting vertical (+) axis.",
        "수직 축 비트 폭을 확정합니다.": "Confirming vertical axis bit width.",
        "버튼 바이트와 Report ID를 분리합니다.": "Separating button byte and Report ID.",
        "휠이 없으면 가만히 두셔도 자동 완료됩니다.": "Leave still if no wheel; finishes automatically.",

        // 기타 모달 & 오버레이
        "새로운 프로필 이름을 입력하세요 (예: Apex, 패드설정)": "Enter a new profile name (e.g., Apex, Pad Preset)",
        "마우스 버튼이나 키보드 키를 화면에서 클릭하세요. (물리 키보드를 직접 눌러도 인식됩니다)": "",
        "안타티카 엔진과 함께하는 자이로 에임 크리에이터들의 채널입니다. (클릭 시 기본 웹 브라우저로 연결됩니다)": "",
        "안전한 하드웨어 전환을 위해 시스템을 재시작합니다...": "Restarting app for safe hardware switching...",
        "안전한 통신 주파수 변경을 위해 시스템을 재시작합니다...": "Restarting app to apply new polling rate...",
        "하드웨어 영구 저장 및 재인식 중... (잠시만 기다려주세요)": "Saving to hardware flash & reconnecting... (Please wait)",
                // 캔버스 내부 안내 문구
        "클릭하여 RAW INPUT 속도 테스트 시작 (종료: ESC)": "Click to start RAW INPUT speed test (ESC to exit)",
        "RAW INPUT 수집 중... (윈도우 설정 완벽 무시)": "Capturing RAW INPUT... (Bypassing Windows settings)",
        "클릭하여 속도 테스트 (ESC 종료)": "Click to test speed (ESC to exit)",

        // Mouse Auto Parser 결과 문구
        "임시 적용 완료! 지금 마우스를 움직여 동작을 확인하세요": "Temp layout applied! Move your mouse to test",
        "RAM 재적용 완료! 동작을 확인 후 영구 저장하세요": "Re-applied to RAM! Verify movement then save",
        "동글 EEPROM 영구 저장 완료!": "Saved permanently to dongle EEPROM!",
        "이제 앱을 종료하거나 다른 PC에 꽂아도 이 마우스가 그대로 동작합니다.": "Your mouse will now work even after closing the app or on another PC.",
        "1차 자동 HID 파서 모드로 복귀했습니다": "Reverted to Auto HID Parser mode",
        "분석 실패 — 마우스 움직임이 충분히 수집되지 않았습니다": "Analysis failed — Not enough mouse movement captured",
        "LIVE RAW HID PACKET에 숫자가 뜨는지 확인 후 [학습 시작]을 다시 눌러주세요.": "Check if numbers appear in LIVE RAW HID PACKET, then retry.",

        // HidHide 및 툴팁·펌웨어 업데이트 안내
        "* 앱 자동 예외 등록 및 타겟 컨트롤러만 숨깁니다. Instant 모드 기준 HOME 복귀·앱 종료 시 자동 해제됩니다. (이미 실행 중인 게임·스팀은 숨김 후 재실행 필요)":
            "* Auto-whitelists this app and hides only the target controller. Auto-unhides on HOME/Exit in Instant mode. (Restart running games/Steam after hiding)",
        "닌텐도 프로콘/조이콘의 A-B, X-Y 버튼 위치를 상호 교체합니다.":
            "Swaps A-B and X-Y button layouts for Nintendo Pro Controller / Joy-Con.",
        "터치패드 4방향 스와이프를 백버튼(Paddle 1~4)으로 변환합니다. (Leadjoy Saber Plus 등 DS4 모드용)":
            "Converts 4-way touchpad swipes into back buttons (Paddle 1–4). (For DS4 mode on Leadjoy Saber Plus, etc.)",
        "게임에서 발생하는 자체 피격/발사 진동을 오디오 햅틱과 섞어서 출력합니다.":
            "Blends native in-game rumble with audio-driven haptics.",
        "클릭하여 동글 다시 찾기 (Rescan)": "Click to rescan dongles",
        "마우스 동글 연결 필요": "Mouse dongle connection required",
        "펌웨어를 기록하는 중입니다. 동글을 뽑지 마세요...": "Flashing firmware. Do not unplug the dongle...",
        "펌웨어 업데이트 및 동글 재연결이 완료되었습니다.": "Firmware update and dongle reconnection complete.",

        // 360° 실측기 (동글 하드웨어 실측)
        "* 윈도우 후킹 없이 동글 원시 카운트로 모든 게임·스코프의 실제 cm/360°를 측정합니다.":
            "* Measures actual cm/360° for any game or scope using raw dongle counts without Windows hooking.",
        "360° 측정 대기": "Arm 360° Measure",
        "측정 취소": "Cancel",
        "[360° 측정 대기]를 누른 뒤, 게임에서 벽 기준점을 보고 지정 키 입력 → 360° 회전 → 다시 누르세요.":
            "Click [Arm 360° Measure], aim at a reference point in-game, press the trigger key → rotate 360° → press again.",
        "현재 인게임 감도": "Current In-Game Sens",
        "예: 1.50": "e.g. 1.50",
        "목표 cm/360°": "Target cm/360°",
        "예: 30.0": "e.g. 30.0",
        "추천 인게임 감도": "Recommended Sens",
        "● 대기 중": "● Armed",
        "— 게임에서 기준점을 보고": "— Aim at a reference point and press",
        "을 눌러 측정을 시작하세요.": "to start measuring.",
        "지정 버튼": "Trigger Button",
        "측정이 취소되었습니다.": "Measurement canceled.",
        "● 측정 중...": "● Measuring...",
        "— 정확히 360° 한 바퀴 돌린 뒤 지정 키를 한 번 더 누르세요!":
            "— Rotate exactly 360° and press the key again!",
        "● 측정 완료!": "● Complete!",
        "회전 테스트 대기": "Arm Rotate Test",
        "회전 취소": "Cancel Rotate",
        "● 회전 대기 중": "● Rotate Armed",
        "을 누르면": "to rotate",
        "카운트만큼 1회 회전합니다.": "counts once.",
        "● 오류": "● Error",
        "— RAW COUNTS에 0이 아닌 숫자를 먼저 입력하거나 360°를 측정하세요.":
            "— Enter a non-zero RAW COUNTS value or measure 360° first.",
        "회전 테스트가 취소되었습니다.": "Rotation test canceled.",
        "● 회전 실행 중...": "● Rotating...",
        "● 회전 완료!": "● Rotation Done!",
        "— 기준점과 어긋났다면 RAW COUNTS를 미세 조정해 다시 테스트하세요.":
            "— If off-target, fine-tune RAW COUNTS and test again.",
        "현재 화면을 클립보드에 복사": "Copy current screen to clipboard",
        "미니 계산기 열기": "Open mini calculator",
        "실시간 센서 폴링 모니터 열기": "Open real-time sensor polling monitor",
        "는 스틱을 빙글빙글 돌릴 때 측정되며,": "is measured while rotating sticks;",
        "는 실시간 자동 측정됩니다.": "is measured automatically in real time.",
        "* 센서 갱신 주기(Hz) 측정용이며 물리 입력 지연(레이턴시)과는 다릅니다.": "* Measures sensor update rate (Hz), not physical input latency (ms).",
        "* 출력 모드 · 감도 · 필터 · 스틱 · 키 리매핑이 프로필별로 통합 저장됩니다. (장치 · 폴링 · 햅틱 공통 유지)":
            "* Output Mode, Sensitivity, Filters, Sticks, and Key Remapping are saved per profile. (Device, Polling & Haptics are shared)",
        "현재 세팅을 프로젝트 루트 defaults.json 출고 기본값으로 저장 (개발 모드 전용)":
            "Export current settings as factory defaults to defaults.json (Dev mode only)"
    };

    function translateText(raw) {
        if (!raw || typeof raw !== 'string') return raw;
        if (!/[가-힣]/.test(raw)) return raw;

        const trimmed = raw.trim();
        if (EXACT_MAP[trimmed] !== undefined) {
            return raw.replace(trimmed, EXACT_MAP[trimmed]);
        }

        let out = raw;
        // 동적 수치 결과줄 치환 (Fine Aim Calibration 결과)
        out = out
            .replace(/정확도:/g, 'Accuracy:')
            .replace(/정지 노이즈:/g, 'Rest Noise:')
            .replace(/미세 이동:/g, 'Micro Move:')
            .replace(/\(유지\)/g, '(Keep)')
            .replace(/\(1600 기준\)/g, '(1600 Base)')
            .replace(/기준 DPI:/g, 'Base DPI:')
            .replace(/유효 /g, 'Eff. ')
            .replace(/완료:/g, 'Done:');

        // "ENGLISH (한글 설명)" 형태에서 한글 괄호만 깔끔하게 제거
        out = out.replace(/\s*\([^)]*[가-힣][^)]*\)/g, '');
        return out;
    }

    function applyToSubtree(root) {
        if (!root) return;
        const isEn = (currentLang === 'en');

        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
        let node;
        while ((node = walker.nextNode())) {
            const parentTag = node.parentElement?.tagName;
            if (parentTag === 'SCRIPT' || parentTag === 'STYLE') continue;

            if (!origTextMap.has(node)) {
                if (!/[가-힣]/.test(node.nodeValue)) continue;
                origTextMap.set(node, node.nodeValue);
            }
            const orig = origTextMap.get(node);
            const next = isEn ? translateText(orig) : orig;
            if (node.nodeValue !== next) node.nodeValue = next;
        }

        if (root.querySelectorAll) {
            root.querySelectorAll('[title], [placeholder]').forEach(el => {
                let saved = origAttrMap.get(el);
                if (!saved) {
                    const t = el.getAttribute('title');
                    const p = el.getAttribute('placeholder');
                    if ((t && /[가-힣]/.test(t)) || (p && /[가-힣]/.test(p))) {
                        saved = { title: t, placeholder: p };
                        origAttrMap.set(el, saved);
                    }
                }
                if (saved) {
                    if (saved.title !== null && saved.title !== undefined) {
                        const nt = isEn ? translateText(saved.title) : saved.title;
                        if (el.getAttribute('title') !== nt) el.setAttribute('title', nt);
                    }
                    if (saved.placeholder !== null && saved.placeholder !== undefined) {
                        const np = isEn ? translateText(saved.placeholder) : saved.placeholder;
                        if (el.getAttribute('placeholder') !== np) el.setAttribute('placeholder', np);
                    }
                }
            });
        }
    }

    function updateLangButton() {
        const btn = document.getElementById('langBtn');
        if (!btn) return;
        btn.innerText = currentLang === 'en' ? 'EN' : 'KR';
        btn.title = currentLang === 'en' ? 'Switch to Korean' : 'Switch to English';
    }

    window.toggleAppLanguage = () => {
        currentLang = (currentLang === 'ko') ? 'en' : 'ko';
        localStorage.setItem(STORAGE_KEY, currentLang);
        updateLangButton();
        isApplying = true;
        applyToSubtree(document.body);
        isApplying = false;
    };

    window.t = (str) => (currentLang === 'en' ? translateText(str) : str);

    let rafQueued = false;
    const observer = new MutationObserver(() => {
        if (isApplying || currentLang !== 'en' || rafQueued) return;
        rafQueued = true;
        requestAnimationFrame(() => {
            rafQueued = false;
            isApplying = true;
            applyToSubtree(document.body);
            isApplying = false;
        });
    });

    window.addEventListener('DOMContentLoaded', () => {
        updateLangButton();
        if (currentLang === 'en') {
            isApplying = true;
            applyToSubtree(document.body);
            isApplying = false;
        }
        observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    });
})();
