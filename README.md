# Antarctica Engine

**Precision 1000Hz Gyro Aiming, Gamepad Remapping & Custom Hardware Input Utility for Windows**

[![License: GPL v3+](https://img.shields.io/badge/License-GPLv3%2B-a3ff12.svg)](https://www.gnu.org/licenses/gpl-3.0)
[![Platform: Windows x64](https://img.shields.io/badge/Platform-Windows%20x64-blue.svg)](#requirements)
[![Discord](https://img.shields.io/badge/Discord-Community-5865F2.svg)](https://discord.gg/fNS3EEVsxh)

---

## 🛡️ Fair-Play & Zero-Macro Policy

Antarctica Engine is built strictly as a **fair, zero-macro input utility** for gyro aiming, accessibility, and custom controller workflows.

* **No Macros / No Turbo:** Key remapping intentionally excludes macros, rapid-fire, and non-control automation.
* **Stick Gyro Fair-Play Guard:** Combining Stick Emulation Gyro with in-game Aim Assist in competitive PvP shooters can violate game Terms of Service. Stick Gyro is intended for **single-player, co-op, and accessibility use only**.
  * Automatically detects **The Finals**, **Call of Duty**, and **Apex Legends** via lightweight, non-intrusive OS process polling (no memory access or hooking) and disables **Stick Gyro** output in real time.
  * Physical right stick, KBM Mouse Gyro, and Native 16-bit Gyro remain unaffected.

---

## ✨ Key Features

### 🎮 Multi-Output Routing
* **Keyboard + Mouse (Software API / AE Dongle KBM):** 1000Hz gyro-to-mouse & key remapping.
* **Virtual DualSense Edge (DSE):**
  * **Stick Emulation:** Maps gyro to Right Stick for gamepad-only games.
  * **AE Native (16-bit 3D Direct):** Passes filtered 16-bit gyro & accelerometer directly to native gyro games and emulators, with **1:1 Fusion Lock**.
  * **DSE + Mouse / AE Dongle Hybrid:** Mixed-input mode combining virtual DSE movement, triggers, and haptics with 1:1 mouse gyro.
* **Virtual Xbox 360 (X360):** Full XInput emulation.
* **Cemuhook DSU UDP Server (`127.0.0.1:26760`):** Zero-driver 3D-filtered gyro & accel streaming for Cemu, Dolphin, Ryujinx, Yuzu, and RPCS3.

### 🎯 3DoF Gyro Spaces
* **Anatomical Space (0ms):** 10-second wrist axis calibration (5s Left/Right + 5s Up/Down) extracts your orthogonal wrist rotation basis (`UX` / `UY`) and projects gyro at **0ms** without accelerometer dependency, eliminating 3rd-axis twist noise.
* **Soft-Horizon Space:** Dynamically gates accelerometer input during fast flicks to prevent centrifugal drift while keeping the horizon level.
* **Local / Player / World Spaces:** Full standard 3DoF orientation modes.

### ⚙️ Signal Processing & Filters
* **Antarctica Adaptive (AE) Filter:** Distance-preserving 1000Hz tank EMA with instant high-speed flick bypass, **Smart Jitter Adapt (ER)**, **Rumble Damping**, and **Tremor Cancellation**.
* **2DoF Vectoring (1 & 2):** Preserves forward tracking 100% raw while damping orthogonal micro-jitter.
* **Button-Press Click Damping:** Asymmetric X/Y sensitivity damping on button press to suppress aim shake during clicks.
* **Fine Aim Auto Calibration:** Guided 2-step calibration (2s rest tremor + micro-tracking) for both Gyro and AIMHUB Mouse.

### 🕹️ Independent Stick Pipeline & Arcade Fight Mode
* **LS / RS Custom Curves:** Multi-point linear/smooth response curves, Inner/Outer/Anti-Deadzone, Snapback Cut, Negative RC, Click Delta Damping, and 8-Way Gate.
* **Arcade Fight Mode:** Ultra-light 1000Hz zero-gyro pipeline with 4/8-Way Gate (Square / Octagon / Circle / Cross), Hysteresis, Button Actuation Debounce (0–6ms), L2/R2 Hair Trigger, and SOCD Cleaner.

### 🔊 Haptics & Utilities
* **Virtual DualSense Haptic Bridge:** Real-time tuning for 4ch wired haptics, built-in speaker, wireless BT rumble conversion, and adaptive triggers.
* **WASAPI Loopback Haptic EQ:** Audio-to-rumble engine with per-process or auto-foreground capture and native rumble ducking.
* **Force Adaptive Triggers:** Override L2/R2 physical trigger feel (Hard Stop / Clicky / Vibration) on DualSense controllers.
* **Built-in Tools:** 6-slot Unified Gamepad Profiles, HidHide Auto-Hide, Real-Time Sensor Polling Monitor, Mini Calculator, and KR/EN UI toggle.

---

## 📋 Requirements

* **OS:** Windows 10 / 11 (64-bit)
* **Virtual Gamepad Modes (DSE / X360):** [usbip-win2](https://github.com/vadimgrn/usbip-win2/releases) driver required.
* **Controller Hiding (Optional):** [HidHide](https://github.com/nefarius/HidHide/releases) for automatic physical controller cloaking.

---

## 🇰🇷 한국어 요약

**Antarctica Engine**은 1000Hz 자이로 에임, 게임패드 리매핑, 커스텀 하드웨어 동글을 지원하는 Windows용 오픈소스 입력 유틸리티입니다.

* **공정성(Fair-Play) 및 노-매크로 원칙:** 매크로·연사 기능을 일절 제공하지 않으며, 경쟁 PvP FPS(**더 파이널스, 콜 오브 듀티, 에이펙스 레전드**) 실행 시 **스틱 자이로 출력만 자동 차단**합니다. (물리 스틱, 키마 자이로, 16비트 네이티브 자이로 정상 작동)
* **5종 3DoF 자이로 좌표계:** Local, Player, World, **Soft-Horizon**, **Anatomical Space (10초 손목 축 학습 · 0ms)** 지원.
* **다양한 출력 모드:** 키보드+마우스, 가상 DualSense Edge (스틱 / 16비트 네이티브 / 하이브리드), 가상 X360, Cemuhook DSU UDP(`:26760`), 아케이드 격투게임 전용 모드.
* **AE 어댑티브 필터 & 햅틱:** Smart Jitter Adapt, Rumble Damping, 클릭 비대칭 댐핑, WASAPI 오디오 햅틱 EQ, 강제 어댑티브 트리거, HidHide 자동 숨김 및 한/영 UI 지원.

---

## 📜 License & Credits

* Licensed under the **GNU General Public License v3.0 or later (GPLv3+)**. See [`LICENSE`](LICENSE) and [`THIRD_PARTY_LICENSES.txt`](THIRD_PARTY_LICENSES.txt) for details.
* Uses **[libVIIPER](https://github.com/Alia5/VIIPER)** by Alia5 (GPLv3+).
<<<<<<< Updated upstream
* Uses **[SDL2 / SDL3](https://www.libsdl.org/)** (zlib License) for controller input, motion sensors, and rumble.
* Community & Support: [Discord](https://discord.gg/SgQwb8Hwcc)

=======
* Uses **[SDL2/3](https://www.libsdl.org/)** (zlib License) for controller input, gyro/accelerometer sensors, and rumble.
* Built with **[Electron](https://www.electronjs.org/)**, **[Koffi](https://koffi.dev/)**, and **[SerialPort](https://serialport.io/)** (MIT License).
* Community & Support: [Discord](https://discord.gg/fNS3EEVsxh)
>>>>>>> Stashed changes
