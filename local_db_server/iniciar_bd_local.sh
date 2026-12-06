#!/usr/bin/env bash
set -e
PROJECT_DIR="/home/kevin/casa-granero-web"
cd "$PROJECT_DIR"
echo "Iniciando base de datos local SQLite en $PROJECT_DIR..."
python3 "$PROJECT_DIR/local_db_server/db_server.py"
