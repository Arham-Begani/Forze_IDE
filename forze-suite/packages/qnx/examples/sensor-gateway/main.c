/*
 * sensor-gateway (Linux original)
 *
 * - UDP :9000 receives "<channel> <value>" frames
 * - a SCHED_FIFO filter thread pinned to CPU 0 smooths them every 10 ms
 * - TCP :9001 returns the latest filtered values as text
 */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <netinet/in.h>
#include <pthread.h>
#include <sched.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/sysinfo.h>
#include <time.h>
#include <unistd.h>

#include "filter.h"

#define CHANNELS 8

static ema_t filters[CHANNELS];
static double raw[CHANNELS];
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static volatile int running = 1;

static long free_ram_mb(void) {
    struct sysinfo si;
    if (sysinfo(&si) != 0) return -1;
    return (long)(si.freeram * si.mem_unit / (1024 * 1024));
}

static void *filter_thread(void *arg) {
    (void)arg;
    prctl(PR_SET_NAME, "filter", 0, 0, 0);
    cpu_set_t set;
    CPU_ZERO(&set);
    CPU_SET(0, &set);
    sched_setaffinity(0, sizeof set, &set);

    struct timespec next;
    clock_gettime(CLOCK_MONOTONIC_RAW, &next);
    while (running) {
        next.tv_nsec += 10 * 1000 * 1000;
        if (next.tv_nsec >= 1000000000L) { next.tv_nsec -= 1000000000L; next.tv_sec++; }
        clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &next, NULL);
        pthread_mutex_lock(&lock);
        for (int c = 0; c < CHANNELS; c++) ema_push(&filters[c], raw[c]);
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
    char out[512];
    int len = 0;
    pthread_mutex_lock(&lock);
    for (int i = 0; i < CHANNELS; i++)
        len += snprintf(out + len, sizeof out - len, "ch%d %.3f\n", i, filters[i].value);
    pthread_mutex_unlock(&lock);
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
    int ep = epoll_create1(0);
    struct epoll_event ev = {.events = EPOLLIN};
    ev.data.fd = ufd;
    epoll_ctl(ep, EPOLL_CTL_ADD, ufd, &ev);
    ev.data.fd = tfd;
    epoll_ctl(ep, EPOLL_CTL_ADD, tfd, &ev);
    printf("sensor-gateway: udp %d, tcp %d\n", udp_port, tcp_port);
    fflush(stdout);

    struct epoll_event events[4];
    while (running) {
        int n = epoll_wait(ep, events, 4, 1000);
        for (int i = 0; i < n; i++) {
            if (events[i].data.fd == ufd) handle_udp(ufd);
            else if (events[i].data.fd == tfd) handle_tcp(tfd);
        }
    }
    return 0;
}
