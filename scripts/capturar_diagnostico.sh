#!/usr/bin/env bash
# Captura sincronizada de evidencias del sistema operativo y PostgreSQL
# Uso: bash scripts/capturar_diagnostico.sh <prefijo_escenario> [muestras_vmstat]
set -euo pipefail
cd "$(dirname "$0")/.."

PREFIJO="${1:-escenario}"
MUESTRAS="${2:-10}"
OUT_DIR="evidencias/logs"
mkdir -p "$OUT_DIR"

echo "=== Capturando evidencias para: $PREFIJO ($(date -Iseconds)) ==="

{
  echo "### docker ps ($(date -Iseconds))"
  docker ps --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'
  echo ""
  echo "### docker stats --no-stream"
  docker stats --no-stream
} > "$OUT_DIR/${PREFIJO}_docker_stats.txt"

vmstat 2 "$MUESTRAS" > "$OUT_DIR/${PREFIJO}_vmstat.txt" &
VM_PID=$!

iostat -xz 2 5 > "$OUT_DIR/${PREFIJO}_iostat.txt" &
IO_PID=$!

{
  echo "### pg_stat_activity agrupado ($(date -Iseconds))"
  docker compose exec -T db psql -U administrador -d laboratorio -c \
    "SELECT state, wait_event_type, wait_event, count(*) FROM pg_stat_activity WHERE datname='laboratorio' GROUP BY 1,2,3 ORDER BY count(*) DESC;"
  echo ""
  echo "### Queries activas / en espera"
  docker compose exec -T db psql -U administrador -d laboratorio -c \
    "SELECT pid, now() - query_start AS duration, state, wait_event_type, left(query, 80) FROM pg_stat_activity WHERE datname='laboratorio' AND state != 'idle' ORDER BY duration DESC LIMIT 15;"
  echo ""
  echo "### Bloqueos activos (pg_locks WHERE NOT granted)"
  docker compose exec -T db psql -U administrador -d laboratorio -c \
    "SELECT pid, relation::regclass, mode, granted FROM pg_locks WHERE NOT granted;"
} > "$OUT_DIR/${PREFIJO}_pg_activity.txt"

wait "$VM_PID" "$IO_PID"
echo "Archivos generados en $OUT_DIR/${PREFIJO}_*.txt"
