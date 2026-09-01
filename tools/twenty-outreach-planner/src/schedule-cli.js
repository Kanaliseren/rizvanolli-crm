#!/usr/bin/env node

import { OutreachScheduleError, resolveScheduledRun } from "./schedule.js";

try {
  const schedule = readSchedule(process.argv.slice(2));
  const result = resolveScheduledRun({ schedule });
  process.stdout.write(`active=${result.active}\n`);
  if (result.businessDate) {
    process.stdout.write(`business_date=${result.businessDate}\n`);
  }
} catch (error) {
  const code = error instanceof OutreachScheduleError ? error.code : "unexpected_error";
  process.stderr.write(`outreach-schedule: ${code}\n`);
  process.exitCode = 1;
}

function readSchedule(argv) {
  if (argv.length !== 2 || argv[0] !== "--schedule" || !argv[1]) {
    throw new OutreachScheduleError("schedule_is_required");
  }
  return argv[1];
}
