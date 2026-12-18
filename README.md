# Servidor de Aplicaciones Bajo Estrés (`laboratorio-contenedores-wsl2-estres`)

**Universidad del Valle · Sede Tuluá · Ingeniería de Sistemas · Sistemas Operativos (2026-2)**  
**Docente:** Julián Enrique Castro Segura  

**Integrantes del grupo:**
- **David Cordoba Garzon** — Código `2559903-3743`
- **Juan Jose Quevedo Piedrahita** — Código `2559861-3743`

Mini-proyecto experimental de gestión de procesos, monitoreo de recursos y optimización en Linux (Ubuntu WSL2 + Docker Compose). Extiende el entorno base del laboratorio ([laboratorio-contenedores-wsl2](https://github.com/juanjosequevedo/laboratorio-contenedores-wsl2), respaldado en `docker-compose.base.yml.bak`) agregando la aplicación original **PulseShop StressLab** en **Next.js 14 (App Router + TypeScript + driver nativo `pg`)** y actualizando **JupyterLab** con **PyTorch 2.6.0 (CPU)**, `psutil` y el cuaderno `training_ai_model.ipynb` para ejecutar pruebas de saturación simultánea y mitigación controlada.

### Entregables incluidos en este repositorio
- **E1 / E3 — Código fuente y repositorio:** PulseShop StressLab, Docker Compose, JupyterLab y registros de la práctica.
- **E2 — Video final:** [grabación narrada de ambos integrantes, 10 minutos](docs/PulseShop-Final.mp4), con el [guion de las ocho escenas](docs/Guion-Video-YouTube.md).
- **E4 — Informe técnico IEEE:** [versión final de 5 páginas](docs/Informe-Tecnico-IEEE.pdf).
- **E5 — Evidencias de monitoreo:** [informe final de 35 páginas](docs/Evidencias-Monitoreo.pdf), con capturas y registros de los ensayos A y B en [evidencias/A](evidencias/A/) y [evidencias/B](evidencias/B/).
- **Notebook original del docente:** [material de referencia](jupyter/material_referencia/training_ai_model_docente.ipynb).

[Vista pública de las evidencias](https://pulseshop-b84.pages.dev/). Para ejecutar el generador en vivo, sigue los pasos de Docker Compose en este documento.

![PulseShop StressLab bajo estrés simultáneo](evidencias/capturas/04_dashboard_simultaneo.png)

---

## Arquitectura del servidor (6 servicios en Docker Compose)

El servicio `stress-web` se agregó sobre el `docker-compose.yml` existente **sin alterar los cinco servicios previos** (`web`, `api`, `db`, `pgadmin`, `jupyter`), compartiendo la red interna `bridge` llamada `laboratorio`:

```text
Windows · Navegador web (loopback 127.0.0.1)
  ├─ 127.0.0.1:3001 ──► stress-web (Next.js 14 · App Router · TS) ──► db:5432 (PostgreSQL 17)
  ├─ 127.0.0.1:8888 ──► jupyter (JupyterLab · PyTorch + psutil)   ──► entrenamiento CNN en CPU/RAM
  ├─ 127.0.0.1:5050 ──► pgadmin (pgAdmin 4)                       ──► db:5432
  └─ 127.0.0.1:8080 ──► web (Nginx) ──► api:3000 (Express)        ──► db:5432
```

| Servicio | Imagen / Build | Puerto en Windows | Función en el miniproyecto |
| :--- | :--- | :--- | :--- |
| `stress-web` | `./stress-web` (`node:20-alpine`, Next.js 14 standalone) | `http://localhost:3001` | **PulseShop StressLab**: generador de carga controlada (4 mecanismos) y dashboard de telemetría en tiempo real. |
| `db` | `postgres:17-alpine` | Solo red interna (`db:5432`) | Base de datos `laboratorio` con tablas base (`muestras`) + esquema e-commerce de estrés (`stress_*`). |
| `pgadmin` | `dpage/pgadmin4:9.19` | `http://localhost:5050` | Administración SQL y diagnóstico en vivo sobre `pg_stat_activity` y `pg_locks`. |
| `jupyter` | `./jupyter` (`python:3.12-slim` + PyTorch 2.6.0 CPU + `psutil`, `shm_size: 1gb`) | `http://localhost:8888/lab` | Ejecución de `training_ai_model.ipynb` (`HeavyStressCNN`, ~235,1M parámetros) y `recursos.ipynb`. |
| `web` | `nginx:stable-alpine` | `http://localhost:8080` | Monitor base del laboratorio previo (conservado intacto). |
| `api` | `./api` (`node:24-alpine`) | Solo red interna (`api:3000`) | API Express base del laboratorio previo (conservada intacta). |

> **Nota técnica sobre `/dev/shm`:** El contenedor `jupyter` incluye `shm_size: "1gb"` en `docker-compose.yml` porque el límite predeterminado de Docker (64 MiB) provoca `SIGBUS (Bus error)` en los workers de PyTorch `DataLoader` al compartir tensores sintéticos de alta resolución.

---

## Descripción de PulseShop StressLab (`stress-web/`)

**PulseShop StressLab** simula el motor de pedidos e inventario de un comercio electrónico conectado al contenedor PostgreSQL existente mediante el driver nativo `pg`. Al arrancar crea de forma idempotente cinco tablas (`stress_clientes`, `stress_productos`, `stress_pedidos` con 18.000 registros iniciales, `stress_detalle_pedidos` con 36.000 líneas y `stress_inventario_locks` con 10 filas calientes) sin tocar la tabla `muestras`.

Aplica el patrón **bulkhead** separando dos pools (`stressPool` de 60 conexiones para carga y `diagPool` de 5 conexiones para telemetría y recuperación) e implementa los **cuatro mecanismos mínimos requeridos** con concurrencia, duración y tamaño de lote configurables:

| Mecanismo | Qué hace técnicamente | Qué estresa y dónde observarlo |
| :--- | :--- | :--- |
| **HTTP Flood** | Inyecta peticiones HTTP concurrentes a `/api/work/http` con hashing SHA-256, ordenamiento en memoria y consulta SQL activa. | CPU del proceso `next-server` (Node.js) en `htop` / `docker stats` y sesiones `active` en `pg_stat_activity`. |
| **Query Flood** | Ejecuta consultas `SELECT` pesadas con triple `INNER JOIN`, agregaciones, `RANK() OVER` y `md5(repeat(...))`. | CPU multi-núcleo de los workers `postgres` en `htop` y consultas largas activas en `pg_stat_activity`. |
| **Insert Flood** | Inserta lotes masivos (`generate_series`) con `SET LOCAL synchronous_commit = on` y carga textual extensa. | I/O de disco y escrituras/fsync al WAL en `iostat -xz` (`wkB/s`, `f/s`, `%iowait`, `%util`) y `BLOCK I/O` en `docker stats`. |
| **Lock Contention** | Ejecuta transacciones concurrentes con `SELECT ... FOR UPDATE` sobre filas calientes + `pg_sleep` + `UPDATE`. | Sesiones `lock wait` (`wait_event_type = 'Lock'`) en `pg_stat_activity` y filas con `granted = f` en `pg_locks`. |

---

## Requisitos previos

- Windows 10/11 con **WSL2** y **Ubuntu** (probado en Ubuntu 26.04.1 LTS, kernel `6.18.58.1-microsoft-standard-WSL2`, 24 núcleos lógicos, 15,5 GiB RAM en WSL2).
- **Docker Engine** (`>= 24`) y **Docker Compose v2** (`docker compose`).
- Herramientas Linux de monitoreo en Ubuntu: `htop`, `vmstat` (`procps`) e `iostat` (`sysstat`).

```bash
sudo apt update
sudo apt install -y docker.io docker-compose-v2 docker-buildx git openssl curl htop sysstat stress-ng
sudo systemctl enable --now docker
```

---

## Instalación y ejecución desde cero

Ejecuta los siguientes pasos en la terminal **Bash de Ubuntu (WSL2)**:

```bash
# 1. Clonar el repositorio y entrar a la carpeta
git clone https://github.com/juanjosequevedo/laboratorio-contenedores-wsl2-estres.git
cd laboratorio-contenedores-wsl2-estres

# 2. Generar el archivo privado .env con credenciales locales (permisos 0600, excluido de Git)
bash scripts/configurar.sh

# 3. Validar configuración y levantar los 6 contenedores
sudo docker compose config --quiet
sudo docker compose up -d --build

# 4. Verificar que los 6 servicios estén activos y saludables
sudo docker ps --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'
sudo docker network ls
free -h && nproc && df -h /
```

### Accesos en el navegador (Windows)
- **PulseShop StressLab (App de Estrés Next.js 14):** `http://localhost:3001`
- **JupyterLab (`training_ai_model.ipynb`):** `http://localhost:8888/lab` *(consultar token local con `grep '^JUPYTER_TOKEN=' .env`)*
- **pgAdmin 4:** `http://localhost:5050` *(consultar correo y contraseña locales en `.env`)*
- **Monitor base del laboratorio previo (Nginx + Express):** `http://localhost:8080`

---

## Procedimiento de pruebas, monitoreo y optimización

### 1. Monitoreo en 4 terminales (Ubuntu WSL2)
```bash
# Terminal 1: árbol o CPU% en tiempo real (F5 árbol, F4 filtro 'docker')
htop -d 5

# Terminal 2: consumo por contenedor cada segundo
watch -n1 'sudo docker stats --no-stream'

# Terminal 3: registro reglamentario durante estrés simultáneo
vmstat 2 60 > evidencias/logs/vmstat_estres.txt
iostat -xz 2 10 > evidencias/logs/iostat_estres.txt

# Terminal 4: diagnóstico en vivo de PostgreSQL
sudo docker compose exec -T db psql -U administrador -d laboratorio \
  -c "SELECT state, wait_event_type, wait_event, count(*) FROM pg_stat_activity WHERE datname='laboratorio' GROUP BY 1,2,3;"
sudo docker compose exec -T db psql -U administrador -d laboratorio \
  -c "SELECT pid, relation::regclass, mode, granted FROM pg_locks WHERE NOT granted;"
```

También se incluye el script automatizado [scripts/capturar_diagnostico.sh](scripts/capturar_diagnostico.sh) para tomar instantáneas sincronizadas de `docker stats`, `vmstat`, `iostat`, `pg_stat_activity` y `pg_locks`.

### 2. Decisiones de gestión y optimización aplicadas
```bash
# Reducir prioridad de planificación Linux del proceso python3 de entrenamiento
PY_PID=$(sudo docker top laboratorio-so-estres-jupyter-1 -eo pid,pcpu,comm | awk 'NR>1 && $3 ~ /python/ {print $2, $1}' | sort -nr | head -n 1 | awk '{print $2}')
sudo renice -n 10 -p "$PY_PID"

# Limitar cuotas de CPU y RAM mediante cgroups v2 sobre el contenedor Jupyter
sudo docker update --cpus 1.0 --memory 3g --memory-swap 5g laboratorio-so-estres-jupyter-1

# Cancelar consultas bloqueadas/lentas en PostgreSQL
sudo docker compose exec -T db psql -U administrador -d laboratorio \
  -c "SELECT pid, pg_cancel_backend(pid) FROM pg_stat_activity WHERE state='active' AND query_start < now() - interval '30 seconds';"
```

*(En el notebook `training_ai_model.ipynb`, reducir además `IMG_RESIZE = 1500` y `NUM_WORKERS = 0` antes de reiniciar el entrenamiento bajo techo de 3 GiB.)*

---

## Resumen de resultados experimentales reales

### Ensayo A — 24 CPU lógicas y optimización combinada

| Escenario | CPU global (`vmstat`) | Cola `r` (prom/máx) | RAM sistema | `jupyter` CPU / RAM | HTTP Lat. / ops/s | Query Lat. / ops/s | IA Batch prom |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **0. Baseline** | 0,7% | 0,0 / 0 | 1,37 GB (8,6%) | 0,0% / 90 MiB | — / 0,0 | — / 0,0 | — |
| **1. Solo Web Comb.** | 39,2% | 8,6 / 14 | 1,92 GB (12,1%) | 0,0% / 83 MiB | 234,8 ms / 75,6 | 250,5 ms / 40,0 | — |
| **2. Solo Notebook IA** | 63,0% | 14,8 / 18 | 8,05 GB (52,5%) | 1504% / 6,86 GiB | — / 0,0 | — / 0,0 | 1,04 s |
| **3. Simultáneo (>6 min)** | **89,5% (pico 95%)** | **24,7 / 36** | **9,43 GB (57,6%)** | **1311% / 6,96 GiB** | **711,1 ms / 27,7** | **658,0 ms / 16,7** | **2,29 s** |
| **4. Optimizado (en vivo)** | **44,9%** | **10,1 / 15** | **4,60 GB (29,0%)** | **99,8% / 2,61 GiB** | **262,4 ms / 68,0** | **285,3 ms / 37,8** | **34,75 s** |
| **5. Recuperación (2 min)** | 0,3% | 0,1 / 1 | 1,43 GB (9,0%) | 0,0% / 45 MiB | — / 0,0 | — / 0,0 | — |

### Ensayo B — 12 CPU lógicas y perfil de la grabación final

Esta sesión independiente usa el perfil de Docker Compose incluido en video.override.yml. La única intervención registrada fue limitar Jupyter a una CPU. Sus métricas corresponden al equipo de 12 CPU lógicas y se presentan aparte del ensayo A.

Para repetir la configuración del video desde la raíz del repositorio:

```bash
docker compose -f docker-compose.yml -f video.override.yml up -d --build
```

| Escenario | CPU global | RAM del sistema | Sesiones total / activas / lock | HTTP ms / ops por segundo | Tiempo IA por lote |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Simultáneo sin cuota | 53,5% | 35,2% | 19 / 3 / 0 | 112,4 / 128,5 | 1,02 s |
| Cuota de 1 CPU para Jupyter | 33,0% | 29,9% | 20 / 3 / 0 | 130,6 / 111,5 | 3,12 s |
| Recuperación | 7,0% | 29,0% | 5 / 3 / 0 | — / 0 | — |

Para comparar ventanas HTTP de igual duración, la latencia bajó de 169,3 ms en los últimos 46 segundos antes de la cuota a 130,6 ms después de aplicarla. En esos escenarios el tiempo del lote de IA pasó de 1,02 s a 3,12 s. El informe registra la duración distinta de otras ventanas.

El archivo original del docente se conserva junto al cuaderno adaptado. El entrenamiento documentado utiliza el cuaderno adaptado del laboratorio.

### Evidencias destacadas

#### Saturación simultánea en `htop` (24/24 núcleos ocupados, Load average 21,16)
![htop en escenario simultáneo](evidencias/capturas/04_htop_simultaneo.png)

#### Aplicación en vivo de `renice`, `docker update` y `pg_cancel_backend`
![Comandos de optimización](evidencias/capturas/05_comandos_optimizacion.png)

#### Línea de tiempo completa hasta la recuperación tras 2 minutos
![Recuperación completa en PulseShop StressLab](evidencias/capturas/06_dashboard_recuperacion.png)

---

## Limpieza y apagado seguro

```bash
# Detener contenedores conservando los volúmenes de datos y cuadernos
sudo docker compose down
```
