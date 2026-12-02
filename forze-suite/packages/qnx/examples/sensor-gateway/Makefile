# sensor-gateway: a small Linux service that reads sensor frames over UDP,
# filters them on a real-time thread and serves the latest values over TCP.
# Written the way most Linux services are, so Forze QNX Studio has real
# porting work to do.
CC = gcc
CFLAGS ?= -O2 -Wall
LDLIBS = -lpthread -lrt

sensor-gateway: main.c filter.c filter.h
	$(CC) $(CFLAGS) -o $@ main.c filter.c $(LDLIBS)

clean:
	rm -f sensor-gateway
