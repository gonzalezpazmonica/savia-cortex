// Preloaded (--import) by scripts/measure_scale.ts into every process it measures: on exit it
// writes the peak resident memory (bytes) and the CPU time (microseconds) of the process to
// CORTEX_PEAK_FILE.
import { writeFileSync } from 'node:fs';

const file = process.env.CORTEX_PEAK_FILE;
if (file) process.on('exit', () => {
  const {maxRSS, userCPUTime, systemCPUTime} = process.resourceUsage();
  writeFileSync(file, JSON.stringify({rss: maxRSS * 1024, cpu: userCPUTime + systemCPUTime}));
});
