# Forze QNX Studio

**Take a Linux C/C++ project to QNX OS 8.0, and prove it runs in real time.**

QNX Studio is a part of [Forze IDE](../../../README.md) and a standalone CLI (`forze-qnx`).
It does the four jobs a developer hits when moving code to QNX:

| Step | What Forze does | QNX tooling it drives |
| --- | --- | --- |
| **Port** | Scans sources and build files for 21 Linux-isms that break a QNX 8.0 build (epoll, `<linux/*>`, sysinfo, prctl, CPU affinity, `CLOCK_MONOTONIC_RAW`, `-lpthread`/`-lrt`, missing `-lsocket` …), scores readiness 0–100, applies the safe fixes and drafts the rest with Forze AI, keeping the Linux path under `#else`. | — |
| **Build** | Builds with the real QNX toolchain for x86_64 or AArch64 and explains each `qcc`/`ld` error in QNX terms. | SDP 8.0 `qcc`/`q++` (gcc 12.2), `qnxsdp-env.sh` |
| **Target** | Connects to a QNX 8.0 target over SSH, shows `uname`, every thread with its priority and scheduling policy (`pidin`), and system logs (`slog2info`); deploys and runs a binary. | `pidin`, `slog2info`, QEMU image from `mkqnximage` or a Raspberry Pi 5 |
| **Real-time** | Builds, deploys and runs `forze-rt-probe`, a SCHED_FIFO periodic-wakeup probe, then shows p50/p99/p99.9/max latency, a histogram and a verdict, idle and under load. | `ClockPeriod()`, `SYSPAGE`, `clock_nanosleep(TIMER_ABSTIME)` |

Every rule ships with a tiny C probe. `forze-qnx verify-rules` compiles each probe with the
real QNX compiler, so a rule is kept only if QNX 8.0 actually rejects that code.

## Requirements

- **QNX SDP 8.0** (free non-commercial licence via QNX Everywhere), installed with QNX Software Center.
  Tested with QNX SDP 8.0.0, `qcc` gcc 12.2.0, variants `gcc_ntox86_64` and `gcc_ntoaarch64le`.
- **Target:** the QNX 8.0 x86_64 QEMU image built by `mkqnximage --type=qemu --arch=x86_64`, or a Raspberry Pi 5 running the QNX 8.0 quick-start image.
- Node.js 22+ and pnpm 9 (to run the CLI from source).

## Build and run

```bash
# in forze-suite/
pnpm install
cd packages/qnx

# 1. Port: scan the Linux sample (readiness 31/100), then the QNX port (100/100)
node bin/forze-qnx.mjs scan examples/sensor-gateway
node bin/forze-qnx.mjs scan examples/sensor-gateway-qnx

# 2. Build with QNX SDP 8.0
node bin/forze-qnx.mjs doctor --sdp ~/qnx800
node bin/forze-qnx.mjs build examples/sensor-gateway-qnx --sdp ~/qnx800 --arch x86_64
node bin/forze-qnx.mjs build examples/sensor-gateway-qnx --sdp ~/qnx800 --arch aarch64le

# 3. Boot a QNX 8.0 target in QEMU
source ~/qnx800/qnxsdp-env.sh
mkdir -p ~/qnxvm && cd ~/qnxvm
mkqnximage --type=qemu --arch=x86_64 --ssh-ident=$HOME/.ssh/id_ed25519.pub --build
mkqnximage --run=-h &          # headless
IP=$(mkqnximage --getip)

# 4. Inspect the target and measure real-time latency
cd -
node bin/forze-qnx.mjs probe --host $IP
node bin/forze-qnx.mjs rt --host $IP --sdp ~/qnx800 --samples 20000
node bin/forze-qnx.mjs rt --host $IP --sdp ~/qnx800 --samples 20000 --load 2
```

In the desktop app the same flow lives under **QNX Studio** in the activity bar, with tabs
Port, Build, Target and Real-time.

Other commands: `explain <log>` (explain a saved qcc log), `deploy <binary> --host <ip>`,
`toolchain-file` (CMake toolchain for QNX 8.0), `scan --sarif out.sarif` (for GitHub code scanning),
`scan --fix` (apply safe rewrites).

## Evidence of QNX use

The workflow [`.github/workflows/qnx-sdp.yml`](../../../.github/workflows/qnx-sdp.yml) installs
QNX SDP 8.0 on a clean GitHub runner with QNX Software Center, then:

1. runs `forze-qnx doctor` against the SDP (`qcc` gcc 12.2.0, x86_64 and AArch64 variants found);
2. runs `verify-rules`: every rule's probe fails to build with the real QNX 8.0 `qcc`, so each rule is confirmed;
3. builds the Linux sample (fails on `sys/epoll.h`, explained by Forze) and the QNX port (builds for x86_64 and AArch64: `ELF 64-bit … interpreter /usr/lib/ldqnx-64.so.2`);
4. builds a QNX 8.0 image with `mkqnximage`, boots it in QEMU, and runs Forze's target probe, the ported sensor gateway and the real-time probe on it.

Logs from each run are published to the [`qnx-media`](../../../../../tree/qnx-media) branch (`evidence/`), together with the
raw demo recording. No QNX SDP files are redistributed, and the licence key is masked in every log.

Latency figures from CI come from a QEMU guest on a shared cloud VM, so they show that the probe works,
not what QNX achieves on real hardware.

## Layout

```
src/rules.ts        the rules, each with why, fix, optional rewrite and a qcc probe
src/analyze.ts      preprocessor-aware scanner, readiness score, rewrites
src/diagnostics.ts  qcc / ld output → Forze explanations
src/toolchain.ts    SDP environment, variants, make/qcc build plans, CMake toolchain
src/target.ts       SSH target, uname / pidin / slog2info parsers
src/rtprobe.ts      real-time probe arguments, result parsing, verdict
assets/forze-rt-probe.c   the probe that runs on QNX
examples/           sensor-gateway (Linux original) and sensor-gateway-qnx (the port)
```

## Licence

MIT, like the rest of Forze IDE.
