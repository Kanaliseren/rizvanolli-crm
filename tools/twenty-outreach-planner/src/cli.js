#!/usr/bin/env node

import { APPROVED_SENDER, buildOutreachPlan, OutreachPlanError } from "./planner.js";
import { TwentyApiError, TwentyOutreachClient } from "./twenty.js";

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const client = new TwentyOutreachClient({
    baseUrl: process.env.TWENTY_BASE_URL,
    apiKey: process.env.TWENTY_API_KEY,
  });
  const people = await client.loadPeople();
  const plan = buildOutreachPlan(people, { date: args.date, limit: args.limit });

  printPlan(plan, args.json, args.quiet);
  if (!args.apply) return;

  if (args.confirmSender !== APPROVED_SENDER || args.confirmDate !== args.date) {
    throw new OutreachPlanError("apply_confirmation_mismatch");
  }
  if (plan.selected.length === 0) return;

  let applied = 0;
  for (const person of plan.selected) {
    try {
      await client.markReady(person, plan.date);
    } catch {
      process.stderr.write(
        `outreach-planner: partial_apply_after_${applied}; rerun the read-only plan before retrying\n`,
      );
      process.exitCode = 1;
      return;
    }
    applied += 1;
  }
  process.stdout.write(
    `Queued ${applied} record(s) in Twenty; the planner did not call an email API.\n`,
  );
}

function parseArgs(argv) {
  const options = {
    apply: false,
    confirmDate: null,
    confirmSender: null,
    date: null,
    json: false,
    quiet: false,
    limit: 30,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--apply") options.apply = true;
    else if (arg === "--json") options.json = true;
    else if (arg === "--quiet") options.quiet = true;
    else if (arg === "--date") options.date = requireNext(argv, ++index, arg);
    else if (arg === "--limit") options.limit = Number(requireNext(argv, ++index, arg));
    else if (arg === "--confirm-date") options.confirmDate = requireNext(argv, ++index, arg);
    else if (arg === "--confirm-sender") options.confirmSender = requireNext(argv, ++index, arg);
    else throw new OutreachPlanError("unknown_argument", { argument: arg });
  }
  if (!options.date) throw new OutreachPlanError("date_is_required");
  return options;
}

function requireNext(argv, index, argument) {
  if (!argv[index]) throw new OutreachPlanError("missing_argument_value", { argument });
  return argv[index];
}

function printPlan(plan, json, quiet) {
  if (quiet) {
    process.stdout.write(
      `Outreach plan: date=${plan.date} round=${plan.currentRound ?? "complete"} reserved=${plan.reservedToday} selected=${plan.selected.length}\n`,
    );
    return;
  }
  if (json) {
    process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
    return;
  }
  process.stdout.write(
    [
      `Date: ${plan.date}`,
      `Sender: ${plan.sender}`,
      `Round: ${plan.currentRound ?? "complete"}`,
      `Already reserved today: ${plan.reservedToday}/${plan.maximumPerDay}`,
      `New records: ${plan.selected.length}`,
      ...plan.selected.map(
        (person) => `- ${person.firstName} ${person.lastName} — ${person.companyName}`,
      ),
      "",
    ].join("\n"),
  );
}

main().catch((error) => {
  const code =
    error instanceof OutreachPlanError || error instanceof TwentyApiError
      ? error.code
      : "unexpected_error";
  process.stderr.write(`outreach-planner: ${code}\n`);
  process.exitCode = 1;
});
