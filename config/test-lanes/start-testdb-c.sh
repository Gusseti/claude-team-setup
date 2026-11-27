#!/bin/sh
# Fallback (8.4, before the move to 9.7.4 on 2026-11-27): throwaway MySQL 8.4 lane C for real-database jest tests (127.0.0.1:3310, root, empty password); same binaries as lane A.
# Uses my-c.ini next to this script; its datadir is created once with:
#   mysqld.exe --defaults-file=<my-c.ini> --initialize-insecure     (see README.md next to this script)
here=$(cd "$(dirname "$0")" && { pwd -W 2>/dev/null || pwd; })
exec /d/Workspace/mysql-test/server/mysql-8.4.13-winx64/bin/mysqld.exe --defaults-file="$here/my-c.ini" --console
