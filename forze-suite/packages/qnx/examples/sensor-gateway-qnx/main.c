/*
 * sensor-gateway, ported to QNX OS 8.0 with Forze QNX Studio.
 *
 * - UDP :9000 receives "<channel> <value>" frames
 * - a SCHED_FIFO filter thread pinned to CPU 0 smooths them every 10 ms
 * - TCP :9001 returns the latest filtered values as text
 *
 * The Linux path is kept under #else, so the same file builds on both.
 */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <netinet/in.h>
#include <poll.h>
#include <pthread.h>
#include <sched.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
#ifdef __QNX__
#include <sys/neutrino.h>
#else
#include <sys/sysinfo.h>
#endif

#include "filter.h"

#define CHANNELS 8

static ema_t filters[CHANNELS];
static double raw[CHANNELS];
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static volatile int running = 1;
static unsigned long ticks;

static long free_ram_mb(void) {
#ifdef __QNX__
    /* On QNX, the size of /proc is the free physical memory. */
    struct stat st;
    if (stat("/proc", &st) != 0) return -1;
    return (long)(st.st_size / (1024 * 1024));
#else
    struct sysinfo si;
    if (sysinfo(&si) != 0) return -1;
    return (long)(si.freeram * si.mem_unit / (1024 * 1024));
#endif
}

static void pin_to_cpu0(void) {
#ifdef __QNX__
    ThreadCtl(_NTO_TCTL_RUNMASK, (void *)(uintptr_t)1);
#else
    cpu_set_t set;
    CPU_ZERO(&set);
    CPU_SET(0, &set);
    sched_setaffinity(0, sizeof set, &set);
#endif
}

static void *filter_thread(void *arg) {
    (void)arg;
    pthread_setname_np(pthread_self(), "filter");
    pin_to_cpu0();

    struct timespec next;
    clock_gettime(CLOCK_MONOTONIC, &next);
    while (running) {
        next.tv_nsec += 10 * 1000 * 1000;
        if (next.tv_nsec >= 1000000000L) { next.tv_nsec -= 1000000000L; next.tv_sec++; }
        clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &next, NULL);
        pthread_mutex_lock(&lock);
        for (int c = 0; c < CHANNELS; c++) ema_push(&filters[c], raw[c]);
        ticks++;
        pthread_mutex_unlock(&lock);
    }
    return NULL;
}

static int udp_socket(int port) {
    int fd = socket(AF_INET, SOCK_DGRAM, 0);
    struct sockaddr_in a = {.sin_family = AF_INET, .sin_port = htons(port), .sin_addr.s_addr = htonl(INADDR_ANY)};
    if (fd < 0 || bind(fd, (struct sockaddr *)&a, sizeof a) < 0) { perror("udp"); exit(1); }
    return fd;
}

static int tcp_listener(int port) {
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    int one = 1;
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
    struct sockaddr_in a = {.sin_family = AF_INET, .sin_port = htons(port), .sin_addr.s_addr = htonl(INADDR_ANY)};
    if (fd < 0 || bind(fd, (struct sockaddr *)&a, sizeof a) < 0 || listen(fd, 8) < 0) { perror("tcp"); exit(1); }
    return fd;
}

static void handle_udp(int fd) {
    char buf[128];
    ssize_t n = recv(fd, buf, sizeof buf - 1, 0);
    if (n <= 0) return;
    buf[n] = 0;
    int ch;
    double v;
    if (sscanf(buf, "%d %lf", &ch, &v) == 2 && ch >= 0 && ch < CHANNELS) {
        pthread_mutex_lock(&lock);
        raw[ch] = v;
        pthread_mutex_unlock(&lock);
    }
}

static void handle_tcp(int lfd) {
    int c = accept(lfd, NULL, NULL);
    if (c < 0) return;
    char out[640];
    int len = 0;
    pthread_mutex_lock(&lock);
    for (int i = 0; i < CHANNELS; i++)
        len += snprintf(out + len, sizeof out - len, "ch%d %.3f\n", i, filters[i].value);
    len += snprintf(out + len, sizeof out - len, "filter_ticks %lu\n", ticks);
    pthread_mutex_unlock(&lock);
#ifdef __QNX__
    len += snprintf(out + len, sizeof out - len, "os QNX\n");
#else
    len += snprintf(out + len, sizeof out - len, "os Linux\n");
#endif
    len += snprintf(out + len, sizeof out - len, "free_ram_mb %ld\n", free_ram_mb());
    send(c, out, len, 0);
    close(c);
}

int main(int argc, char **argv) {
    int udp_port = argc > 1 ? atoi(argv[1]) : 9000;
    int tcp_port = argc > 2 ? atoi(argv[2]) : 9001;
    for (int c = 0; c < CHANNELS; c++) ema_init(&filters[c], 0.2);

    pthread_attr_t attr;
    struct sched_param sp = {.sched_priority = 40};
    pthread_attr_init(&attr);
    pthread_attr_setinheritsched(&attr, PTHREAD_EXPLICIT_SCHED);
    pthread_attr_setschedpolicy(&attr, SCHED_FIFO);
    pthread_attr_setschedparam(&attr, &sp);
    pthread_t th;
    if (pthread_create(&th, &attr, filter_thread, NULL) != 0) pthread_create(&th, NULL, filter_thread, NULL);

    int ufd = udp_socket(udp_port);
    int tfd = tcp_listener(tcp_port);
    printf("sensor-gateway: udp %d, tcp %d\n", udp_port, tcp_port);
    fflush(stdout);

    struct pollfd fds[2] = {{.fd = ufd, .events = POLLIN}, {.fd = tfd, .events = POLLIN}};
    while (running) {
        int n = poll(fds, 2, 1000);
        if (n < 0 && errno != EINTR) { perror("poll"); break; }
        if (n <= 0) continue;
        if (fds[0].revents & POLLIN) handle_udp(ufd);
        if (fds[1].revents & POLLIN) handle_tcp(tfd);
    }
    return 0;
}
