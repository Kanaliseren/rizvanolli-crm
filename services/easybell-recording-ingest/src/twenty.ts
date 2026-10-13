import { z } from "zod";
import type { RecordingKind } from "./classification.js";
import type { CallCandidate } from "./correlation.js";
import {
  actionKindLabels,
  formatDutchLongDate,
  ownedActionItems,
  renderNextAction,
  type ActionItem,
  type CallSummary,
} from "./summary.js";
import type { SpeakerLabels } from "./transcript.js";
import { ProviderError } from "./retry.js";

const FIND_CALLS = `
query FindRecordingCallCandidates($filter: CallFilterInput!, $limit: Int!, $lastCursor: String) {
  calls(filter: $filter, first: $limit, after: $lastCursor, orderBy: [{ endedAt: AscNullsLast }, { id: AscNullsLast }]) {
    edges {
      node {
        id providerCallKey providerCallId internalExtension durationSeconds
        answeredAt endedAt status matchStatus processingStatus personId companyId
        person { name { firstName lastName } }
        company { name }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

const UPDATE_CALL = `
mutation UpdateRecordingCall($id: UUID!, $input: CallUpdateInput!) {
  updateCall(id: $id, data: $input) { id }
}`;

const FIND_TASK_TARGETS = `
query FindRecordingCallTaskTargets($callId: UUID!) {
  taskTargets(filter: { targetCallId: { eq: $callId } }, first: 1) {
    edges { node { id } }
  }
}`;

const FIND_OPEN_PERSON_TASKS = `
query FindOpenRecordingTasksForPerson($personId: UUID!, $limit: Int!, $lastCursor: String) {
  taskTargets(filter: { targetPersonId: { eq: $personId } }, first: $limit, after: $lastCursor) {
    edges { node { id task { id title status } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const CREATE_TASK = `
mutation CreateRecordingFollowUpTask($input: TaskCreateInput!) {
  createTask(data: $input) { id }
}`;

const CREATE_TASK_TARGET = `
mutation CreateRecordingFollowUpTaskTarget($input: TaskTargetCreateInput!) {
  createTaskTarget(data: $input) { id }
}`;

const candidateSchema = z.object({
  answeredAt: z.string().datetime({ offset: true }),
  company: z.object({ name: z.string().nullable().optional() }).nullable().optional(),
  companyId: z.string().uuid().nullable(),
  durationSeconds: z.number().nonnegative(),
  endedAt: z.string().datetime({ offset: true }),
  id: z.string().uuid(),
  internalExtension: z.string(),
  matchStatus: z.enum(["MATCHED", "NO_MATCH", "AMBIGUOUS", "ANONYMOUS"]),
  person: z.object({
    name: z.object({
      firstName: z.string().nullable().optional(),
      lastName: z.string().nullable().optional(),
    }).nullable().optional(),
  }).nullable().optional(),
  personId: z.string().uuid().nullable(),
  processingStatus: z.enum(["UPLOADED", "TRANSCRIBING", "SUMMARIZING", "COMPLETE", "FAILED"]).nullable().optional(),
  providerCallId: z.string(),
  providerCallKey: z.string(),
  status: z.enum(["ANSWERED", "UNANSWERED"]),
});

const callsResponseSchema = z.object({
  calls: z.object({
    edges: z.array(z.object({ node: candidateSchema })),
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
  }),
});

const mutationResponseSchema = z.object({ updateCall: z.object({ id: z.string().uuid() }) });
const taskTargetsResponseSchema = z.object({
  taskTargets: z.object({ edges: z.array(z.object({ node: z.object({ id: z.string().uuid() }) })) }),
});
const openPersonTasksResponseSchema = z.object({
  taskTargets: z.object({
    edges: z.array(z.object({
      node: z.object({
        task: z.object({ status: z.string().nullable(), title: z.string().nullable() }).nullable().optional(),
      }),
    })),
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
  }),
});
/** A Person with more linked Task Targets than this is not deduplicated further; the job still proceeds. */
const MAX_PERSON_TASK_TARGET_PAGES = 10;
const createTaskResponseSchema = z.object({ createTask: z.object({ id: z.string().uuid() }) });
const createTaskTargetResponseSchema = z.object({ createTaskTarget: z.object({ id: z.string().uuid() }) });

export interface FollowUpTaskContext {
  assigneeId?: string;
  /** Call end; undated action items get a reminder on the next business days after it. */
  callEndedAt: string;
  callId: string;
  callTitle: string;
  companyId: string | null;
  customerName?: string;
  employeeName: string;
  personId: string | null;
}

export interface TwentyClientOptions {
  apiKey: string;
  baseUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class TwentyClient {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: TwentyClientOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async findCandidates(input: { extensions: readonly string[]; uploadedAt: string }): Promise<CallCandidate[]> {
    const uploadedAt = Date.parse(input.uploadedAt);
    const candidates: CallCandidate[] = [];
    let lastCursor: string | null = null;
    const seen = new Set<string>();
    for (;;) {
      const data = await this.graphql(FIND_CALLS, {
        filter: {
          and: [
            { internalExtension: { in: [...input.extensions] } },
            { status: { eq: "ANSWERED" } },
            { endedAt: { gte: new Date(uploadedAt - 2 * 60 * 60_000).toISOString() } },
            { endedAt: { lte: new Date(uploadedAt + 60_000).toISOString() } },
          ],
        },
        lastCursor,
        limit: 60,
      });
      const parsed = callsResponseSchema.safeParse(data);
      if (!parsed.success) throw new ProviderError("twenty_invalid_candidates", true);
      candidates.push(...parsed.data.calls.edges.map((edge) => edge.node));
      if (candidates.length > 600) throw new ProviderError("twenty_candidate_window_too_large", false);
      if (!parsed.data.calls.pageInfo.hasNextPage) return candidates;
      const cursor = parsed.data.calls.pageInfo.endCursor;
      if (!cursor || seen.has(cursor)) throw new ProviderError("twenty_invalid_pagination", false);
      seen.add(cursor);
      lastCursor = cursor;
    }
  }

  async markProcessingStatus(id: string, status: ProcessingStatus): Promise<void> {
    await this.update(id, { processingStatus: status });
  }

  async storeNeutralTranscript(id: string, transcript: string): Promise<void> {
    await this.update(id, { processingStatus: "TRANSCRIBING", transcript: { markdown: transcript } });
  }

  /**
   * Records that the recording held no conversation: the carrier or a mailbox spoke, so nobody
   * picked up. The connector's `ANSWERED` only reflects the carrier answering the SIP leg; the
   * recording is the stronger evidence, so the Call becomes `UNANSWERED` with a title that says
   * why, keeps the transcript for verification, and never gets a model summary or Tasks.
   */
  async completeNonConversation(
    id: string,
    input: { kind: Exclude<RecordingKind, "CONVERSATION">; title: string; transcript: string },
  ): Promise<void> {
    const explanation = input.kind === "VOICEMAIL_LEFT"
      ? "De voicemail nam op en er is een bericht ingesproken. Er is niemand gesproken."
      : "Het netwerk of een voicemail nam op; er is niemand gesproken. De opname bevat alleen de automatische melding.";
    await this.update(id, {
      followUpAt: null,
      name: input.title,
      nextAction: input.kind === "VOICEMAIL_LEFT"
        ? "Wachten op terugbelactie, anders opnieuw bellen."
        : "Niet bereikt; opnieuw bellen.",
      processingStatus: "COMPLETE",
      status: "UNANSWERED",
      summary: { markdown: `## Niet opgenomen\n\n${explanation}` },
      transcript: { markdown: input.transcript },
    });
  }

  async complete(
    id: string,
    transcript: string,
    summary: CallSummary,
    renderedSummary: string,
    speakers: SpeakerLabels = {},
  ): Promise<void> {
    await this.update(id, {
      followUpAt: summary.followUpAt,
      language: summary.language,
      name: summary.title,
      nextAction: renderNextAction(summary, speakers),
      outcome: summary.outcome,
      processingStatus: "COMPLETE",
      summary: { markdown: renderedSummary },
      transcript: { markdown: transcript },
    });
  }

  /**
   * Creates one Task per explicitly owned action item and links each Task to the Call,
   * Person, and Company. Employee items become the employee's own to-do; customer items
   * become a "check whether this happened" Task for the employee. Returns the number of
   * Tasks created. Skips entirely when the Call already has any Task target so retries
   * never duplicate work.
   */
  async createFollowUpTasks(context: FollowUpTaskContext, summary: CallSummary): Promise<number> {
    const items = ownedActionItems(summary.actiepunten);
    if (items.length === 0) return 0;
    const existing = taskTargetsResponseSchema.safeParse(await this.graphql(FIND_TASK_TARGETS, { callId: context.callId }));
    if (!existing.success) throw new ProviderError("twenty_invalid_task_targets", true);
    if (existing.data.taskTargets.edges.length > 0) return 0;
    const openTitles = await this.openTaskTitlesForPerson(context.personId);
    let createdCount = 0;
    for (const item of items) {
      const title = renderTaskTitle(item, context);
      // The same promise made again in a later call with the same contact, or twice in one
      // summary, stays one Task.
      const titleKey = title.toLocaleLowerCase("nl-NL");
      if (openTitles.has(titleKey)) continue;
      openTitles.add(titleKey);
      const created = createTaskResponseSchema.safeParse(await this.graphql(CREATE_TASK, {
        input: {
          ...(context.assigneeId ? { assigneeId: context.assigneeId } : {}),
          bodyV2: { markdown: renderTaskBody(item, context) },
          dueAt: item.deadline ?? defaultDueAt(context.callEndedAt, item.owner),
          status: "TODO",
          title,
        },
      }));
      createdCount += 1;
      if (!created.success) throw new ProviderError("twenty_invalid_task_mutation", true);
      const taskId = created.data.createTask.id;
      const targets: Record<string, string>[] = [{ targetCallId: context.callId }];
      if (context.personId) targets.push({ targetPersonId: context.personId });
      if (context.companyId) targets.push({ targetCompanyId: context.companyId });
      for (const target of targets) {
        const linked = createTaskTargetResponseSchema.safeParse(
          await this.graphql(CREATE_TASK_TARGET, { input: { taskId, ...target } }),
        );
        if (!linked.success) throw new ProviderError("twenty_invalid_task_target_mutation", true);
      }
    }
    return createdCount;
  }

  /** Lower-cased titles of open Tasks already linked to the Person; empty when no Person is linked. */
  private async openTaskTitlesForPerson(personId: string | null): Promise<Set<string>> {
    const titles = new Set<string>();
    if (!personId) return titles;
    let lastCursor: string | null = null;
    const seen = new Set<string>();
    for (let page = 0; page < MAX_PERSON_TASK_TARGET_PAGES; page += 1) {
      const parsed = openPersonTasksResponseSchema.safeParse(
        await this.graphql(FIND_OPEN_PERSON_TASKS, { lastCursor, limit: 60, personId }),
      );
      if (!parsed.success) throw new ProviderError("twenty_invalid_person_tasks", true);
      for (const { node } of parsed.data.taskTargets.edges) {
        if (node.task?.title && node.task.status !== "DONE") titles.add(node.task.title.toLocaleLowerCase("nl-NL"));
      }
      if (!parsed.data.taskTargets.pageInfo.hasNextPage) break;
      const cursor = parsed.data.taskTargets.pageInfo.endCursor;
      if (!cursor || seen.has(cursor)) throw new ProviderError("twenty_invalid_pagination", false);
      seen.add(cursor);
      lastCursor = cursor;
    }
    return titles;
  }

  private async update(id: string, input: Record<string, unknown>): Promise<void> {
    const data = await this.graphql(UPDATE_CALL, { id, input });
    if (!mutationResponseSchema.safeParse(data).success) {
      throw new ProviderError("twenty_invalid_mutation", true);
    }
  }

  private async graphql(query: string, variables: Record<string, unknown>): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.options.baseUrl}/graphql`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.options.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 20_000),
      });
    } catch {
      throw new ProviderError("twenty_network", true);
    }
    if (!response.ok) {
      throw new ProviderError(
        `twenty_http_${response.status}`,
        response.status === 408 || response.status === 429 || response.status >= 500,
      );
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new ProviderError("twenty_invalid_json", true);
    }
    const envelope = z.object({
      data: z.unknown().optional(),
      errors: z.array(z.object({
        extensions: z.object({ code: z.string().optional() }).passthrough().optional(),
      }).passthrough()).optional(),
    }).safeParse(payload);
    if (!envelope.success) throw new ProviderError("twenty_invalid_response", true);
    if (envelope.data.errors?.length) {
      const permanent = new Set(["BAD_USER_INPUT", "FORBIDDEN", "GRAPHQL_VALIDATION_FAILED", "UNAUTHENTICATED"]);
      const isPermanent = envelope.data.errors.some((error) => {
        const code = error.extensions?.code;
        return code !== undefined && permanent.has(code);
      });
      throw new ProviderError("twenty_graphql_error", !isPermanent);
    }
    if (envelope.data.data === undefined) throw new ProviderError("twenty_invalid_response", true);
    return envelope.data.data;
  }
}

export function renderTaskTitle(item: ActionItem, context: Pick<FollowUpTaskContext, "customerName">): string {
  const who = context.customerName ? ` (${context.customerName})` : "";
  const label = item.owner === "KLANT" ? "Controleren" : actionKindLabels[item.kind];
  return `${label}${who}: ${item.action}`.slice(0, 200);
}

/**
 * Reminder for an action item without an agreed moment, at 09:00 Europe/Amsterdam: the next
 * business day for the employee's own promise, three business days later to check on the
 * customer's promise. A Task without a due date is never seen again in a date-sorted list.
 */
export function defaultDueAt(callEndedAt: string, owner: ActionItem["owner"]): string {
  const businessDays = owner === "KLANT" ? 3 : 1;
  let cursor = new Date(callEndedAt);
  let remaining = businessDays;
  while (remaining > 0) {
    cursor = new Date(cursor.getTime() + 24 * 60 * 60_000);
    if (!isAmsterdamWeekend(cursor)) remaining -= 1;
  }
  return amsterdamNineOClock(cursor).toISOString();
}

const amsterdamWeekday = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Amsterdam", weekday: "short" });
const amsterdamParts = new Intl.DateTimeFormat("en-US", {
  day: "2-digit", month: "2-digit", timeZone: "Europe/Amsterdam", timeZoneName: "longOffset", year: "numeric",
});

function isAmsterdamWeekend(date: Date): boolean {
  const weekday = amsterdamWeekday.format(date);
  return weekday === "Sat" || weekday === "Sun";
}

function amsterdamNineOClock(date: Date): Date {
  const parts = Object.fromEntries(amsterdamParts.formatToParts(date).map((part) => [part.type, part.value]));
  const offset = /GMT([+-]\d{2}):(\d{2})/u.exec(parts.timeZoneName ?? "") ?? ["", "+01", "00"];
  return new Date(`${parts.year}-${parts.month}-${parts.day}T09:00:00${offset[1]}:${offset[2]}`);
}

export function renderTaskBody(
  item: ActionItem,
  context: Pick<FollowUpTaskContext, "callTitle" | "employeeName"> & Partial<Pick<FollowUpTaskContext, "callEndedAt">>,
): string {
  const deadline = item.deadline
    ? `Deadline: ${formatDutchLongDate(item.deadline)}.`
    : context.callEndedAt
      ? `Geen deadline afgesproken; herinnering op ${formatDutchLongDate(defaultDueAt(context.callEndedAt, item.owner))}.`
      : "Geen deadline afgesproken.";
  const sections = item.owner === "KLANT"
    ? [
      "## Toezegging van de klant",
      `${item.action}\n\n${deadline}\n\nControleer of dit is gebeurd en volg zo nodig op.`,
    ]
    : ["## Afgesproken", `${item.action}\n\n${deadline}`];
  if (item.preparation && item.owner === "MEDEWERKER") {
    sections.push(item.kind === "EMAIL" ? "## Conceptmail" : "## Gespreksnotities", item.preparation);
  }
  sections.push(
    "## Bron",
    `Automatisch aangemaakt uit het opgenomen gesprek "${context.callTitle}" van ${context.employeeName}. Transcript en samenvatting staan op de gekoppelde Call.`,
  );
  return sections.join("\n\n");
}

export type ProcessingStatus = "UPLOADED" | "TRANSCRIBING" | "SUMMARIZING" | "COMPLETE" | "FAILED";
