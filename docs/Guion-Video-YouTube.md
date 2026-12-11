# Guion de Video de Sustentacion — Miniproyecto Sistemas Operativos

- **Proyecto:** Servidor de Aplicaciones Bajo Estres (`laboratorio-contenedores-wsl2-estres`)
- **Universidad del Valle · Sede Tulua · Ingenieria de Sistemas · Sistemas Operativos**
- **Docente:** Julian Enrique Castro Segura
- **Integrantes:**
  - **Juan Jose Quevedo Piedrahita** (`2559861-3743`)
  - **David Cordoba Garzon** (`2559903-3743`)
- **Duracion objetivo:** 11 a 13 minutos (requisito minimo: >= 10 minutos, subido a YouTube).
- **Regla clave de rubrica:** Ambos integrantes deben presentarse y participar activamente narrando durante el video.

---

## Preparacion previa antes de grabar (2 minutos antes)
1. Abrir **4 terminales de Ubuntu (WSL2)** en mosaico (2x2) o pantalla dividida + ventana de navegador:
   - **Terminal 1:** `htop -d 5` (presionar `F5` para arbol de procesos; listo para usar `F4` filtro `docker` o `node`/`postgres`/`python3`).
   - **Terminal 2:** `watch -n1 'docker stats --no-stream'`
   - **Terminal 3:** ubicada en la carpeta del proyecto para `vmstat 2 60 > vmstat_estres.txt`, `iostat -xz 2 10`, `renice` y `docker update`.
   - **Terminal 4:** lista para consultas `psql` (`pg_stat_activity` y `pg_locks`).
2. Abrir en el navegador:
   - Pestana 1: **PulseShop StressLab** (`http://localhost:3001`)
   - Pestana 2: **JupyterLab** (`http://localhost:8888/lab`, con `training_ai_model.ipynb` abierto)
   - Pestana 3: **pgAdmin 4** (`http://localhost:5050`) y/o Monitor base (`http://localhost:8080`).

---

## Escena 1 — Presentacion del grupo y del miniproyecto (0:00 – 1:15)
- **Juan Jose:** Saludo, presentacion personal (nombre y codigo `2559861-3743`), asignatura y objetivo del miniproyecto: evaluar bajo condiciones reales de saturacion un servidor multicapa en Docker (Next.js 14 + PostgreSQL + pgAdmin + JupyterLab + servicios base Nginx/Express).
- **David:** Presentacion personal (nombre y codigo `2559903-3743`). Explica brevemente la arquitectura: la app **PulseShop StressLab** (Next.js 14 App Router + TypeScript + `pg`) se sumo como servicio `stress-web` en `docker-compose.yml` sin alterar los servicios previos, conectada a PostgreSQL (`db:5432`) mediante dos pools aislados (estres + diagnostico) y conviviendo con el entrenamiento PyTorch en `jupyter`.

## Escena 2 — Estado inicial / Baseline en reposo (1:15 – 2:30)
- **Juan Jose:** Muestra en Terminal 3:
  ```bash
  sudo docker ps --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'
  sudo docker network ls
  free -h && nproc && df -h /
  ```
- **David:** Muestra `htop` en reposo (CPU bajo ~1-3%, RAM estable, load average cercano a 0), `docker stats --no-stream` en reposo y el dashboard `http://localhost:3001` en estado *"Sistema en reposo"*. Comenta cual es la linea base (baseline) antes de inyectar carga.

## Escena 3 — Actividad 1: Solo Aplicacion Web, mecanismo por mecanismo (2:30 – 4:45)
- **David:** En `http://localhost:3001`, demuestra cada uno de los **4 mecanismos por separado** (20–30 segundos cada uno):
  1. **HTTP Flood:** inicia con 24 workers → muestra en `docker stats` como sube la CPU del contenedor `stress-web` (`node`) y las sesiones `active` en `pg_stat_activity`. Lo detiene.
  2. **Query Flood:** inicia con 14 conexiones → explica que ejecuta `SELECT` con multiples `JOIN`s, agregaciones, `RANK()` y `md5(repeat(...))`. Muestra en `docker stats` el pico de CPU en `db` (`postgres`). Lo detiene.
  3. **Insert Flood:** inicia con 10 conexiones y lote de 1000 filas (`synchronous_commit = on`) → muestra en Terminal 3 `iostat -xz 2 5` y `BLOCK I/O` en `docker stats` por escritura masiva al WAL. Lo detiene.
  4. **Lock Contention:** inicia con 12 conexiones → ejecuta en Terminal 4:
     ```bash
     sudo docker compose exec -T db psql -U administrador -d laboratorio -c "SELECT state, wait_event_type, wait_event, count(*) FROM pg_stat_activity WHERE datname='laboratorio' GROUP BY 1,2,3;"
     sudo docker compose exec -T db psql -U administrador -d laboratorio -c "SELECT pid, relation::regclass, mode, granted FROM pg_locks WHERE NOT granted;"
     ```
     Muestra las sesiones en estado `lock wait` y los locks con `granted = f` (tanto en terminal como en la tabla del dashboard). Detiene el mecanismo.

## Escena 4 — Analisis en `htop`: proceso causante, metrica y decision (4:45 – 5:45)
- **Juan Jose:** Enfoca Terminal 1 (`htop` con `F5` arbol de procesos y `F4` filtro `docker` / `postgres` / `node`). Aplica la cadena causal solicitada:
  - *Accion ejecutada* → *proceso causante (`node` o workers `postgres`)* → *recurso saturado (CPU / I/O WAL / locks)* → *metrica observable (`CPU%`, `load average`, `iostat`, `pg_locks`)* → *decision de gestion* (limitar concurrencia, cancelar queries con `pg_cancel_backend`, aislar pools).

## Escena 5 — Actividad 2: Solo Notebook de Entrenamiento IA (5:45 – 7:00)
- **Juan Jose:** Abre JupyterLab (`http://localhost:8888/lab`) y el notebook `training_ai_model.ipynb`. Explica brevemente las 5 secciones (setup, dataset sintetico de alta resolucion con `IMG_RESIZE=2000` y `BATCH_SIZE=1`, CNN pesada de ~235M parametros, loop de entrenamiento con `loss.backward()` y funcion auxiliar).
- Ejecuta celdas 1 a 4 en orden.
- **David:** Muestra en `htop` y `docker stats` como el proceso `python3` dentro de `jupyter` dispara el uso de CPU por encima del 100% (multi-thread PyTorch) y eleva sostenidamente la RAM en varios GB. Interrumpe el kernel al terminar la observacion individual.

## Escena 6 — Ejecucion Simultanea: App Web + Entrenamiento IA (7:00 – 9:00)
- **David:** En Terminal 3 inicia la captura `vmstat 2 60 > vmstat_estres.txt`. Desde el dashboard activa **Activar HTTP + Query** (y opcionalmente Lock Contention).
- **Juan Jose:** Inmediatamente vuelve a ejecutar el entrenamiento en `training_ai_model.ipynb`.
- **Ambos (narrando en vivo):** Muestran las 4 terminales y el dashboard:
  - En `htop`: competencia directa entre `python3`, `node` y multiples workers `postgres`; el `load average` supera los nucleos disponibles.
  - En `docker stats`: CPU% y RAM acumulados de `jupyter`, `stress-web` y `db`.
  - En el dashboard (`http://localhost:3001`): aumento visible de la latencia (ms) y caida de ops/s mientras el entrenamiento también ralentiza sus batches (tiempo por batch en segundos).
  - En Terminal 4 (`pg_stat_activity`): decenas de consultas activas / en espera compitiendo por CPU.

## Escena 7 — Decisiones de Optimizacion y Efecto Medible (9:00 – 10:45)
- **Juan Jose:** Mientras las cargas estan activas, aplica las medidas de gestion del SO desde Terminal 3:
  ```bash
  # 1. Reducir prioridad de CPU del proceso de entrenamiento python3
  PY_PID=$(pgrep -f "ipykernel_launcher" | head -n 1)
  sudo renice -n 10 -p "$PY_PID"

  # 2. Limitar cuota de CPU y memoria del contenedor Jupyter
  sudo docker update --cpus 1.0 --memory 3g --memory-swap 4g laboratorio-so-estres-jupyter-1
  ```
- **David:** Muestra el efecto inmediato en `docker stats` (Jupyter baja de >1000% CPU a ~100% = 1.0 CPU), en `htop` (`NI = 10`), y en el dashboard (`http://localhost:3001`): la latencia web cae y los ops/s se recuperan porque `node` y `postgres` vuelven a recibir tiempo de CPU. Muestra tambien el boton **Cancelar queries lentas (`pg_cancel_backend`)** y explica la reduccion de `NUM_WORKERS=0` / `IMG_RESIZE=1500` para evitar el OOM Killer.

## Escena 8 — Estado de Recuperacion y Cierre (10:45 – 12:00)
- **David:** Hace clic en **Detener Todo** en el dashboard; **Juan Jose** interrumpe el kernel en JupyterLab (icono cuadrado) y revierte el limite si desea.
- Esperan la estabilizacion (explicando la pausa de 2 minutos documentada en evidencias) y muestran `htop`, `docker stats`, `vmstat` y `pg_stat_activity` de vuelta en valores normales de reposo.
- **Ambos:** Conclusiones breves (importancia de cgroups, `nice`, bulkhead de conexiones y monitoreo correlacionado) y despedida.
