#!/usr/bin/env bash
set -e
APP_DIR="$HOME/.local/share/applications"
mkdir -p "$APP_DIR"
DESKTOP_FILE="$APP_DIR/casagranero-db.desktop"

cat << 'EOF' > "$DESKTOP_FILE"
[Desktop Entry]
Name=Casa Granero BD Local
Exec=bash -c '/home/kevin/casa-granero-web/local_db_server/iniciar_bd_local.sh; exec bash'
Type=Application
Terminal=true
MimeType=x-scheme-handler/casagranero;
EOF

chmod +x "$DESKTOP_FILE"
chmod +x /home/kevin/casa-granero-web/local_db_server/iniciar_bd_local.sh
xdg-mime default casagranero-db.desktop x-scheme-handler/casagranero
update-desktop-database "$APP_DIR" 2>/dev/null || true

echo "✅ Lanzador web instalado. Ahora el botón 'Iniciar BD Local' en tu navegador abrirá la base de datos automáticamente."
