#!/bin/sh
# Throwaway MySQL 9.7.4 lane B for real-database jest tests (127.0.0.1:3309, root, empty password), with
# innodb_native_foreign_keys=ON like production (it logs a [MY-011069] deprecation warning; expected).
# Uses my-b-97.ini next to this script; its datadir (data-97) is created once with:
#   mysqld.exe --defaults-file=<my-b-97.ini> --initialize-insecure     (see README.md next to this script)
# Start it detached from any agent session: start-lanes-detached.ps1 (README.md, Start the lanes).
here=$(cd "$(dirname "$0")" && { pwd -W 2>/dev/null || pwd; })
exec /d/Workspace/mysql-test/server/mysql-9.7.4-winx64/bin/mysqld.exe --defaults-file="$here/my-b-97.ini" --innodb-native-foreign-keys=ON --console
