#!/bin/sh
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set=clave="$APP_PASSWORD" <<'SQL'
CREATE ROLE monitor LOGIN PASSWORD :'clave';
CREATE TABLE muestras (
  instante timestamptz PRIMARY KEY,
  cpu double precision NOT NULL,
  memoria double precision NOT NULL,
  disco double precision NOT NULL
);
GRANT CONNECT ON DATABASE laboratorio TO monitor;
GRANT USAGE ON SCHEMA public TO monitor;
GRANT SELECT, INSERT, DELETE ON muestras TO monitor;
SQL
