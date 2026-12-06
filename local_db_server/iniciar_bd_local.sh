#!/usr/bin/env bash
set -e
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
echo "Iniciando base de datos local SQLite de Casa Granero..."
python3 "$SCRIPT_DIR/db_server.py"
