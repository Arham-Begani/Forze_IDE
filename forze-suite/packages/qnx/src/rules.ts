/**
 * QNX 8.0 portability rules.
 *
 * Each rule describes a Linux-ism (or a build-system habit) that breaks or
 * misbehaves when a POSIX project is rebuilt for QNX OS 8.0 with qcc. Rules
 * carry a tiny C `probe` that exercises exactly the construct they flag; the
 * `qnx-sdp` CI job compiles every probe with the real QNX 8.0 toolchain and
 * records whether it builds (see `verify.ts`). A rule is only shipped as an
 * `error` when its probe really fails to build for QNX.
 */

export type Severity = 'error' | 'warning' | 'info';

export type FileKind = 'source' | 'build';

export interface QnxRule {
  id: string;
  title: string;
  severity: Severity;
  /** Which files the rule looks at. */
  kind: FileKind;
  /** Regex matched against one comment-stripped line. Must not be global. */
  pattern: RegExp;
  /** Why this breaks on QNX, in one or two sentences. */
  why: string;
  /** What to do instead on QNX 8.0. */
  fix: string;
  /** Optional mechanical rewrite of the matching line. */
  rewrite?: (line: string) => string;
  /** Minimal C translation unit that uses the construct (sources only). */
  probe?: { code: string; libs?: string[] };
  docs?: string;
}

const LIB_REF = 'https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.lib_ref/topic/';

export const RULES: QnxRule[] = [
  {
    id: 'QNX001',
    title: 'epoll is Linux-only',
    severity: 'error',
    kind: 'source',
    pattern: /#\s*include\s*<sys\/epoll\.h>|\bepoll_(?:create1?|ctl|wait|pwait)\s*\(/,
    why: 'QNX OS has no epoll. The header and the epoll_* calls do not exist in the QNX C library.',
    fix: 'Use poll() for a portable loop, or ionotify() with pulses on a channel for the QNX-native event loop.',
    probe: {
      code: '#include <sys/epoll.h>\nint main(void){return epoll_create1(0) < 0;}',
    },
    docs: `${LIB_REF}i/ionotify.html`,
  },
  {
    id: 'QNX002',
    title: 'Linux kernel headers',
    severity: 'error',
    kind: 'source',
    pattern: /#\s*include\s*<linux\/[\w./]+>/,
    why: '<linux/*.h> are Linux kernel UAPI headers. QNX is a microkernel OS and ships none of them.',
    fix: 'Replace the kernel interface with the POSIX or QNX equivalent (for example devctl() on a resource manager instead of an ioctl on a Linux driver).',
    probe: { code: '#include <linux/types.h>\nint main(void){return 0;}' },
  },
  {
    id: 'QNX003',
    title: 'Raw Linux system calls',
    severity: 'error',
    kind: 'source',
    pattern: /#\s*include\s*<sys\/syscall\.h>|\bsyscall\s*\(\s*(?:SYS|__NR)_\w+/,
    why: 'Linux syscall numbers mean nothing on QNX: kernel calls go through message passing, not a syscall table.',
    fix: 'Call the POSIX libc function instead (for a thread ID, use pthread_self()).',
    probe: {
      code: '#include <unistd.h>\n#include <sys/syscall.h>\nint main(void){return (int)syscall(SYS_gettid) < 0;}',
    },
  },
  {
    id: 'QNX004',
    title: 'sysinfo() is Linux-only',
    severity: 'error',
    kind: 'source',
    pattern: /#\s*include\s*<sys\/sysinfo\.h>|\bsysinfo\s*\(\s*&/,
    why: 'struct sysinfo and sysinfo() are Linux extensions.',
    fix: 'Read CPU count with sysconf(_SC_NPROCESSORS_ONLN) and system details from the system page (SYSPAGE_ENTRY) on QNX.',
    probe: {
      code: '#include <sys/sysinfo.h>\nint main(void){struct sysinfo s; return sysinfo(&s);}',
    },
  },
  {
    id: 'QNX005',
    title: 'Linux /proc files',
    severity: 'warning',
    kind: 'source',
    pattern: /["']\/proc\/(?:meminfo|cpuinfo|stat|loadavg|uptime|self\/(?:status|stat|maps|exe|fd))["']/,
    why: 'QNX /proc only exposes per-process entries (such as /proc/<pid>/as). Linux text files like /proc/meminfo do not exist, so the open fails at run time.',
    fix: 'Use sysconf(), the system page (SYSPAGE_ENTRY), or devctl() on /proc/<pid>/as (DCMD_PROC_*) for process details.',
  },
  {
    id: 'QNX006',
    title: 'Linux CPU affinity API',
    severity: 'error',
    kind: 'source',
    pattern: /\b(?:sched_setaffinity|sched_getaffinity|pthread_setaffinity_np|pthread_getaffinity_np)\s*\(/,
    why: 'The glibc affinity calls and cpu_set_t are not in the QNX C library.',
    fix: 'Pin threads with ThreadCtl(_NTO_TCTL_RUNMASK, (void *)(uintptr_t)mask) from <sys/neutrino.h>.',
    probe: {
      code: '#define _GNU_SOURCE\n#include <sched.h>\nint main(void){cpu_set_t s; CPU_ZERO(&s); CPU_SET(0,&s); return sched_setaffinity(0,sizeof s,&s);}',
    },
    docs: `${LIB_REF}t/threadctl.html`,
  },
  {
    id: 'QNX007',
    title: 'prctl() is Linux-only',
    severity: 'error',
    kind: 'source',
    pattern: /#\s*include\s*<sys\/prctl\.h>|\bprctl\s*\(\s*PR_/,
    why: 'prctl() and its PR_* options are Linux process-control extensions.',
    fix: 'Name threads with pthread_setname_np(); there is no QNX equivalent for most other PR_* options.',
    probe: {
      code: '#include <sys/prctl.h>\nint main(void){return prctl(PR_SET_NAME,"x",0,0,0);}',
    },
  },
  {
    id: 'QNX008',
    title: 'Linux fd-based event APIs',
    severity: 'warning',
    kind: 'source',
    pattern: /#\s*include\s*<sys\/(?:eventfd|timerfd|signalfd)\.h>|\b(?:eventfd|timerfd_create|timerfd_settime|signalfd)\s*\(/,
    why: 'eventfd, timerfd and signalfd are Linux file-descriptor wrappers around events, timers and signals.',
    fix: 'On QNX use timer_create() with a pulse (SIGEV_PULSE) on a channel, and sigwaitinfo() for signals.',
    probe: {
      code: '#include <sys/timerfd.h>\n#include <time.h>\nint main(void){return timerfd_create(CLOCK_MONOTONIC,0) < 0;}',
    },
    docs: `${LIB_REF}t/timer_create.html`,
  },
  {
    id: 'QNX009',
    title: 'CLOCK_MONOTONIC_RAW / Linux-only clocks',
    severity: 'error',
    kind: 'source',
    pattern: /\bCLOCK_(?:MONOTONIC_RAW|MONOTONIC_COARSE|REALTIME_COARSE|BOOTTIME|TAI)\b/,
    why: 'These clock IDs are Linux additions and are not defined by the QNX headers.',
    fix: 'Use CLOCK_MONOTONIC. For cycle-level timing on QNX use ClockCycles() with SYSPAGE_ENTRY(qtime)->cycles_per_sec.',
    probe: {
      code: '#include <time.h>\nint main(void){struct timespec t; return clock_gettime(CLOCK_MONOTONIC_RAW,&t);}',
    },
    docs: `${LIB_REF}c/clockcycles.html`,
  },
  {
    id: 'QNX010',
    title: 'Linux mmap flags',
    severity: 'error',
    kind: 'source',
    pattern: /\bMAP_(?:POPULATE|HUGETLB|LOCKED|NORESERVE|GROWSDOWN)\b/,
    why: 'These mmap() flags are Linux extensions and are not defined on QNX.',
    fix: 'Drop the flag, or use mlock()/MAP_LAZY semantics; QNX maps memory eagerly by default unless MAP_LAZY is given.',
    probe: {
      code: '#include <sys/mman.h>\nint main(void){void *p = mmap(0,4096,PROT_READ|PROT_WRITE,MAP_PRIVATE|MAP_ANON|MAP_POPULATE,-1,0); return p==MAP_FAILED;}',
    },
  },
  {
    id: 'QNX011',
    title: 'statfs() / <sys/vfs.h>',
    severity: 'warning',
    kind: 'source',
    pattern: /#\s*include\s*<sys\/vfs\.h>|\bstatfs\s*\(/,
    why: 'statfs() and <sys/vfs.h> are BSD/Linux leftovers. QNX follows POSIX statvfs().',
    fix: 'Use statvfs() from <sys/statvfs.h>.',
    rewrite: (line) => line.replace(/<sys\/vfs\.h>/, '<sys/statvfs.h>'),
    probe: {
      code: '#include <sys/vfs.h>\nint main(void){struct statfs s; return statfs("/",&s);}',
    },
  },
  {
    id: 'QNX012',
    title: 'Linux zero-copy calls',
    severity: 'error',
    kind: 'source',
    pattern: /#\s*include\s*<sys\/sendfile\.h>|\b(?:splice|vmsplice|memfd_create)\s*\(/,
    why: 'sendfile(2) with this header, splice, vmsplice and memfd_create are Linux-only.',
    fix: 'Use a read()/write() loop, or shm_open() with SHM_ANON for anonymous shared memory on QNX.',
    probe: {
      code: '#include <sys/sendfile.h>\nint main(void){return sendfile(1,0,0,1) < 0;}',
    },
  },
  {
    id: 'QNX013',
    title: 'SCHED_DEADLINE',
    severity: 'error',
    kind: 'source',
    pattern: /\bSCHED_(?:DEADLINE|IDLE|BATCH)\b/,
    why: 'These scheduling classes are Linux-specific.',
    fix: 'Use SCHED_FIFO or SCHED_RR with a fixed priority, or SCHED_SPORADIC, which QNX supports natively for budgeted real-time work.',
    probe: {
      code: '#include <sched.h>\nint main(void){return SCHED_DEADLINE;}',
    },
  },
  {
    id: 'QNX014',
    title: 'getauxval()',
    severity: 'error',
    kind: 'source',
    pattern: /#\s*include\s*<sys\/auxv\.h>|\bgetauxval\s*\(/,
    why: 'getauxval() reads the Linux ELF auxiliary vector and is glibc-specific.',
    fix: 'Use sysconf(_SC_PAGESIZE) for the page size and the system page (SYSPAGE_ENTRY(cpuinfo)) for CPU features.',
    probe: {
      code: '#include <sys/auxv.h>\nint main(void){return (int)getauxval(AT_PAGESZ) == 0;}',
    },
  },
  {
    id: 'QNX015',
    title: 'inotify',
    severity: 'warning',
    kind: 'source',
    pattern: /#\s*include\s*<sys\/inotify\.h>|\binotify_(?:init1?|add_watch)\s*\(/,
    why: 'inotify is a Linux file-watching API.',
    fix: 'Check that the QNX build provides it; otherwise poll the file with stat() or watch it through a resource manager.',
    probe: {
      code: '#include <sys/inotify.h>\nint main(void){return inotify_init() < 0;}',
    },
  },
  {
    id: 'QNX016',
    title: 'Linux-only #ifdef path',
    severity: 'info',
    kind: 'source',
    pattern: /#\s*if(?:def)?\s+(?:defined\s*\(\s*)?__linux__/,
    why: 'Code guarded only by __linux__ falls through to the generic branch on QNX, which is often the untested one.',
    fix: 'Add an explicit __QNX__ (or __QNXNTO__) branch so the QNX path is chosen on purpose.',
  },
  {
    id: 'QNX101',
    title: 'Hard-coded host compiler',
    severity: 'warning',
    kind: 'build',
    pattern: /^\s*(?:CC|CXX)\s*[:?]?=\s*(?:gcc|g\+\+|cc|clang|clang\+\+)\s*$/,
    why: 'A host gcc or clang produces Linux binaries. QNX targets are built with qcc/q++ and a variant such as -Vgcc_ntox86_64.',
    fix: 'Use CC = qcc and CXX = q++ with -V<variant>, or let Forze pass CC/CXX on the make command line.',
    rewrite: (line) =>
      line
        .replace(/^(\s*CXX\s*[:?]?=\s*)(?:g\+\+|clang\+\+)\s*$/, '$1q++')
        .replace(/^(\s*CC\s*[:?]?=\s*)(?:gcc|cc|clang)\s*$/, '$1qcc'),
  },
  {
    id: 'QNX102',
    title: '-lpthread is not a separate library',
    severity: 'warning',
    kind: 'build',
    pattern: /(?:^|\s)-lpthread\b/,
    why: 'On QNX the POSIX thread functions live in libc, so there is no libpthread to link against.',
    fix: 'Remove -lpthread (use -pthread if the build needs a portable flag).',
    rewrite: (line) => line.replace(/\s?-lpthread\b/g, ''),
    probe: { code: '#include <pthread.h>\nint main(void){return 0;}', libs: ['pthread'] },
  },
  {
    id: 'QNX103',
    title: '-lrt is not a separate library',
    severity: 'warning',
    kind: 'build',
    pattern: /(?:^|\s)-lrt\b/,
    why: 'Timers, clocks and shm_open() are part of libc on QNX; there is no librt.',
    fix: 'Remove -lrt.',
    rewrite: (line) => line.replace(/\s?-lrt\b/g, ''),
    probe: { code: '#include <time.h>\nint main(void){return 0;}', libs: ['rt'] },
  },
  {
    id: 'QNX104',
    title: 'CMake without a QNX toolchain',
    severity: 'info',
    kind: 'build',
    pattern: /^\s*project\s*\(/i,
    why: 'CMake picks the host compiler unless it is told about QNX.',
    fix: 'Configure with -DCMAKE_SYSTEM_NAME=QNX -DCMAKE_C_COMPILER=qcc -DCMAKE_C_COMPILER_TARGET=gcc_ntox86_64 (Forze writes this toolchain file for you).',
  },
];

/** Socket API names that need libsocket on QNX. */
export const SOCKET_SYMBOLS =
  /\b(?:socket|bind|listen|accept4?|connect|getaddrinfo|freeaddrinfo|gethostbyname|inet_pton|inet_ntop|setsockopt|getsockopt|sendto|recvfrom|sendmsg|recvmsg|getsockname|getpeername)\s*\(/;

/** Project-level rule: sockets used but libsocket never linked. */
export const MISSING_LIBSOCKET: Omit<QnxRule, 'pattern' | 'kind'> = {
  id: 'QNX201',
  title: 'Sockets used without -lsocket',
  severity: 'error',
  why: 'On QNX the BSD socket API is in libsocket, not libc. Without -lsocket the link fails with undefined references to socket(), bind() and friends.',
  fix: 'Add -lsocket to the link flags (LDLIBS += -lsocket).',
  probe: {
    code: '#include <sys/socket.h>\nint main(void){return socket(AF_INET,SOCK_STREAM,0) < 0;}',
  },
};

export function ruleById(id: string): QnxRule | Omit<QnxRule, 'pattern' | 'kind'> | undefined {
  if (id === MISSING_LIBSOCKET.id) return MISSING_LIBSOCKET;
  return RULES.find((r) => r.id === id);
}
