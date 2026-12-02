/*
 * forze-rt-probe: measures how late a periodic real-time thread wakes up.
 *
 * Built by Forze QNX Studio with qcc and run on the QNX 8.0 target. A
 * SCHED_FIFO thread sleeps to absolute deadlines on CLOCK_MONOTONIC and
 * records the wake-up latency of every period. Optional SCHED_RR "load"
 * threads spin at a lower priority to show that QNX's priority-preemptive
 * scheduler keeps the measurement thread on time. Prints one JSON object.
 *
 * Usage: forze-rt-probe [-p period_us] [-n samples] [-r prio] [-l load_threads] [-c clock_period_ns]
 */
#include <errno.h>
#include <pthread.h>
#include <sched.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#ifdef __QNX__
#include <sys/neutrino.h>
#include <sys/syspage.h>
#endif

static long period_us = 1000;
static long samples = 5000;
static int prio = 50;
static int load_threads = 0;
static long clock_period_ns = 0;
static volatile int stop_load = 0;
static int64_t *lat;

static const long BUCKETS_US[] = {5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000};
#define NBUCKETS (sizeof BUCKETS_US / sizeof BUCKETS_US[0])

static int64_t ts_ns(const struct timespec *t) { return (int64_t)t->tv_sec * 1000000000LL + t->tv_nsec; }

static void *load_fn(void *arg) {
    (void)arg;
    volatile uint64_t x = 0;
    while (!stop_load) x++;
    return NULL;
}

static void *measure_fn(void *arg) {
    (void)arg;
    struct timespec next, now;
    clock_gettime(CLOCK_MONOTONIC, &next);
    for (long i = 0; i < samples; i++) {
        next.tv_nsec += period_us * 1000L;
        while (next.tv_nsec >= 1000000000L) { next.tv_nsec -= 1000000000L; next.tv_sec++; }
        while (clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &next, NULL) == EINTR) {}
        clock_gettime(CLOCK_MONOTONIC, &now);
        lat[i] = ts_ns(&now) - ts_ns(&next);
    }
    return NULL;
}

static int start_thread(pthread_t *t, int policy, int p, void *(*fn)(void *)) {
    pthread_attr_t a;
    struct sched_param sp;
    memset(&sp, 0, sizeof sp);
    sp.sched_priority = p;
    pthread_attr_init(&a);
    pthread_attr_setinheritsched(&a, PTHREAD_EXPLICIT_SCHED);
    pthread_attr_setschedpolicy(&a, policy);
    pthread_attr_setschedparam(&a, &sp);
    int rc = pthread_create(t, &a, fn, NULL);
    pthread_attr_destroy(&a);
    return rc;
}

static int cmp64(const void *a, const void *b) {
    int64_t x = *(const int64_t *)a, y = *(const int64_t *)b;
    return (x > y) - (x < y);
}

int main(int argc, char **argv) {
    int opt;
    while ((opt = getopt(argc, argv, "p:n:r:l:c:")) != -1) {
        switch (opt) {
        case 'p': period_us = atol(optarg); break;
        case 'n': samples = atol(optarg); break;
        case 'r': prio = atoi(optarg); break;
        case 'l': load_threads = atoi(optarg); break;
        case 'c': clock_period_ns = atol(optarg); break;
        default:
            fprintf(stderr, "usage: %s [-p period_us] [-n samples] [-r prio] [-l load] [-c clock_ns]\n", argv[0]);
            return 2;
        }
    }
    if (period_us <= 0 || samples <= 0) return 2;
    lat = calloc((size_t)samples, sizeof *lat);
    if (!lat) return 1;

    const char *os = "unknown";
    long tick_ns = -1;
    int cpus = (int)sysconf(_SC_NPROCESSORS_ONLN);
#ifdef __QNX__
    os = "QNX";
    struct _clockperiod cp;
    if (clock_period_ns > 0) {
        memset(&cp, 0, sizeof cp);
        cp.nsec = (uint32_t)clock_period_ns;
        if (ClockPeriod(CLOCK_REALTIME, &cp, NULL, 0) == -1) perror("ClockPeriod set");
    }
    if (ClockPeriod(CLOCK_REALTIME, NULL, &cp, 0) == 0) tick_ns = (long)cp.nsec;
    cpus = (int)_syspage_ptr->num_cpu;
#elif defined(__linux__)
    os = "Linux";
#endif

    pthread_t loads[64];
    if (load_threads > 64) load_threads = 64;
    int lo = sched_get_priority_min(SCHED_RR);
    int load_prio = prio > lo + 10 ? prio - 40 : lo;
    if (load_prio < lo) load_prio = lo;
    for (int i = 0; i < load_threads; i++) {
        if (start_thread(&loads[i], SCHED_RR, load_prio, load_fn) != 0) { load_threads = i; break; }
    }

    pthread_t m;
    int rc = start_thread(&m, SCHED_FIFO, prio, measure_fn);
    const char *policy = "FIFO";
    if (rc != 0) {
        /* Not privileged: fall back to the default policy and say so. */
        policy = "OTHER";
        if (pthread_create(&m, NULL, measure_fn, NULL) != 0) return 1;
    }
    pthread_join(m, NULL);
    stop_load = 1;
    for (int i = 0; i < load_threads; i++) pthread_join(loads[i], NULL);

    int64_t sum = 0;
    long hist[NBUCKETS + 1];
    memset(hist, 0, sizeof hist);
    for (long i = 0; i < samples; i++) {
        sum += lat[i];
        size_t b = 0;
        while (b < NBUCKETS && lat[i] > BUCKETS_US[b] * 1000LL) b++;
        hist[b]++;
    }
    qsort(lat, (size_t)samples, sizeof *lat, cmp64);
#define PCT(q) lat[(long)((samples - 1) * (q))]
    printf("{\"tool\":\"forze-rt-probe\",\"os\":\"%s\",\"cpus\":%d,\"tick_ns\":%ld,"
           "\"policy\":\"%s\",\"priority\":%d,\"period_us\":%ld,\"samples\":%ld,\"load_threads\":%d,"
           "\"min_ns\":%lld,\"p50_ns\":%lld,\"p99_ns\":%lld,\"p999_ns\":%lld,\"max_ns\":%lld,\"mean_ns\":%lld,"
           "\"buckets_us\":[",
           os, cpus, tick_ns, policy, prio, period_us, samples, load_threads,
           (long long)lat[0], (long long)PCT(0.50), (long long)PCT(0.99), (long long)PCT(0.999),
           (long long)lat[samples - 1], (long long)(sum / samples));
    for (size_t b = 0; b < NBUCKETS; b++) printf("%s%ld", b ? "," : "", BUCKETS_US[b]);
    printf("],\"hist\":[");
    for (size_t b = 0; b <= NBUCKETS; b++) printf("%s%ld", b ? "," : "", hist[b]);
    printf("]}\n");
    free(lat);
    return 0;
}
