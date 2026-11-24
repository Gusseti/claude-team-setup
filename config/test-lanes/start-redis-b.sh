#!/bin/sh
# Second throwaway local Redis lane for tests: 127.0.0.1:6381, no persistence, no password (lane B of rdb-lock).
cd /d/Workspace/redis-test/server/Redis-8.10.3-Windows-x64-msys2 && exec ./redis-server.exe --port 6381 --bind 127.0.0.1 --save "" --appendonly no --maxmemory 512mb --protected-mode yes
