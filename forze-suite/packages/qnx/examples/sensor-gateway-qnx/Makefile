# sensor-gateway, after Forze QNX Studio's port. Builds unchanged for Linux
# (make) and for QNX OS 8.0 (make inside the QNX SDP environment, or
# `forze-qnx build`).
QNX_ARCH ?= x86_64
CFLAGS ?= -O2 -Wall

ifdef QNX_TARGET
CC = qcc -Vgcc_nto$(QNX_ARCH)
LDLIBS += -lsocket
else
CFLAGS += -pthread
LDLIBS += -pthread
endif

sensor-gateway: main.c filter.c filter.h
	$(CC) $(CFLAGS) -o $@ main.c filter.c $(LDLIBS)

clean:
	rm -f sensor-gateway
