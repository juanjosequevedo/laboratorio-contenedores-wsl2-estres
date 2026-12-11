import express from "express";
import pg from "pg";
import { readFile, statfs } from "node:fs/promises";
import { hostname } from "node:os";
import { setTimeout as esperar } from "node:timers/promises";

const app = express();
const pool = new pg.Pool({
  connectionTimeoutMillis: 3000,
  statement_timeout: 4000,
});
pool.on("error", (err) => console.error("PostgreSQL:", err.message));
const porcentaje = (parte, total) => Math.round((1000 * parte) / total) / 10;

async function relojCPU() {
  const [linea] = (await readFile("/proc/stat", "utf8")).split("\n");
  const tiempos = linea.trim().split(/\s+/).slice(1, 9).map(Number);
  return {
    total: tiempos.reduce((a, b) => a + b, 0),
    libre: tiempos[3] + tiempos[4],
  };
}

async function observar() {
  let anterior = await relojCPU();
  for (;;) {
    await esperar(5000);
    try {
      const actual = await relojCPU();
      const total = actual.total - anterior.total;
      const libre = actual.libre - anterior.libre;
      anterior = actual;
      if (total <= 0) continue;
      const memoria = await readFile("/proc/meminfo", "utf8");
      const kb = (nombre) =>
        Number(memoria.match(new RegExp("^" + nombre + ":\\s+(\\d+)", "m"))[1]);
      const disco = await statfs("/");
      const valores = [
        porcentaje(total - libre, total),
        porcentaje(kb("MemTotal") - kb("MemAvailable"), kb("MemTotal")),
        porcentaje(disco.blocks - disco.bfree, disco.blocks),
      ];
      await pool.query(
        "INSERT INTO muestras VALUES (clock_timestamp(), $1, $2, $3)",
        valores,
      );
      await pool.query(
        "DELETE FROM muestras WHERE instante < now() - interval '24 hours'",
      );
    } catch (err) {
      console.error("Muestreo:", err.message);
    }
  }
}

app.disable("x-powered-by");
app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
app.get("/api/salud", async (req, res) => {
  await pool.query("SELECT instante FROM muestras LIMIT 1");
  res.json({ estado: "ok", base: "laboratorio", nodo: hostname() });
});
app.get("/api/metricas", async (req, res) => {
  const { rows } = await pool.query(
    "SELECT * FROM muestras ORDER BY instante DESC LIMIT 60",
  );
  res.json({ intervaloSegundos: 5, muestras: rows.reverse() });
});
app.use((err, req, res, next) => {
  console.error("API:", err.message);
  res.status(503).json({ error: "No se pudo consultar PostgreSQL." });
});
app.listen(3000, "0.0.0.0", () => console.log("API disponible en 3000"));
observar().catch((err) => {
  console.error(err);
  process.exit(1);
});
