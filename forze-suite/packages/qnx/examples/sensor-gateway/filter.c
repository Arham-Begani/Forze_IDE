#include "filter.h"

void ema_init(ema_t *f, double alpha) {
    f->alpha = alpha;
    f->value = 0.0;
    f->primed = 0;
}

double ema_push(ema_t *f, double sample) {
    if (!f->primed) {
        f->value = sample;
        f->primed = 1;
    } else {
        f->value = f->alpha * sample + (1.0 - f->alpha) * f->value;
    }
    return f->value;
}
