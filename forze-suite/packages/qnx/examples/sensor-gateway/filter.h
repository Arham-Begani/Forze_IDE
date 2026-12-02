#ifndef FILTER_H
#define FILTER_H
#include <stddef.h>

/* Exponential moving average over sensor samples. */
typedef struct {
    double alpha;
    double value;
    int primed;
} ema_t;

void ema_init(ema_t *f, double alpha);
double ema_push(ema_t *f, double sample);

#endif
