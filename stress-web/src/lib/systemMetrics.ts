import fs from 'node:fs';
import os from 'node:os';

interface CpuTimes {
  idle: number;
  total: number;
}

declare global {
  // eslint-disable-next-line no-var
  var __prevCpuTimes: CpuTimes | undefined;
}

function readProcCpu(): CpuTimes {
  const line = fs.readFileSync('/proc/stat', 'utf8').split('\n')[0] || '';
  const parts = line
    .trim()
    .split(/\s+/)
    .slice(1)
    .map((v) => Number(v) || 0);
  const idle = (parts[3] || 0) + (parts[4] || 0);
  const total = parts.reduce((acc, v) => acc + v, 0);
  return { idle, total };
}

function readProcMem() {
  const text = fs.readFileSync('/proc/meminfo', 'utf8');
  const map: Record<string, number> = {};
  for (const line of text.split('\n')) {
    const match = line.match(/^(\w+):\s+(\d+)/);
    if (match) map[match[1]] = Number(match[2]);
  }
  const totalKb = map.MemTotal || 1;
  const availKb = map.MemAvailable ?? map.MemFree ?? 0;
  const usedKb = Math.max(0, totalKb - availKb);
  const swapTotalKb = map.SwapTotal || 0;
  const swapFreeKb = map.SwapFree || 0;
  const swapUsedKb = Math.max(0, swapTotalKb - swapFreeKb);

  return {
    ramPercent: Number(((usedKb / totalKb) * 100).toFixed(1)),
    ramUsedMb: Math.round(usedKb / 1024),
    ramTotalMb: Math.round(totalKb / 1024),
    swapUsedMb: Math.round(swapUsedKb / 1024),
    swapTotalMb: Math.round(swapTotalKb / 1024),
  };
}

export interface SystemMetricsSnapshot {
  cpuPercent: number;
  ramPercent: number;
  ramUsedMb: number;
  ramTotalMb: number;
  swapUsedMb: number;
  swapTotalMb: number;
  loadAvg: [number, number, number];
  cpuCores: number;
  nodeRssMb: number;
  nodeHeapMb: number;
  hostname: string;
}

export function collectSystemMetrics(): SystemMetricsSnapshot {
  let cpuPercent = 0;
  try {
    const current = readProcCpu();
    const prev = globalThis.__prevCpuTimes;
    globalThis.__prevCpuTimes = current;
    if (prev && current.total > prev.total) {
      const dTotal = current.total - prev.total;
      const dIdle = current.idle - prev.idle;
      cpuPercent = Number(
        Math.max(0, Math.min(100, ((dTotal - dIdle) / dTotal) * 100)).toFixed(1)
      );
    }
  } catch {
    cpuPercent = 0;
  }

  let mem = {
    ramPercent: 0,
    ramUsedMb: 0,
    ramTotalMb: Math.round(os.totalmem() / 1048576),
    swapUsedMb: 0,
    swapTotalMb: 0,
  };
  try {
    mem = readProcMem();
  } catch {
    const used = os.totalmem() - os.freemem();
    mem.ramUsedMb = Math.round(used / 1048576);
    mem.ramPercent = Number(((used / os.totalmem()) * 100).toFixed(1));
  }

  const loads = os.loadavg().map((v) => Number(v.toFixed(2))) as [number, number, number];
  const nodeMem = process.memoryUsage();

  return {
    cpuPercent,
    ramPercent: mem.ramPercent,
    ramUsedMb: mem.ramUsedMb,
    ramTotalMb: mem.ramTotalMb,
    swapUsedMb: mem.swapUsedMb,
    swapTotalMb: mem.swapTotalMb,
    loadAvg: loads,
    cpuCores: os.cpus().length,
    nodeRssMb: Math.round(nodeMem.rss / 1048576),
    nodeHeapMb: Math.round(nodeMem.heapUsed / 1048576),
    hostname: os.hostname(),
  };
}
