#!/bin/sh
# Throwaway local Redis lane C for tests: 127.0.0.1:6382, no persistence, no password.
cd /d/Workspace/redis-test/server/Redis-8.10.3-Windows-x64-msys2 && exec ./redis-server.exe --port 6382 --bind 127.0.0.1 --save "" --appendonly no --maxmemory 512mb --protected-mode yes
