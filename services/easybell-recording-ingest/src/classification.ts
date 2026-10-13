import type { TranscriptTurn } from "./transcript.js";

/**
 * What a recording actually contains. The AMI connector marks a call `ANSWERED` whenever the
 * carrier answers the SIP leg, which Dutch mobile networks also do to play a busy or
 * unreachable announcement or a voicemail greeting. Only the recording can tell those apart
 * from a conversation, so this classification runs on the transcript before summarization.
 *
 * The rules deliberately err towards `CONVERSATION`: a wrongly suppressed conversation loses a
 * summary and its audio, while a wrongly kept announcement only yields an empty summary.
 */
export type RecordingKind =
  /** Two people talked. */
  | "CONVERSATION"
  /** The network or a mailbox spoke; our employee at most greeted. Nobody picked up. */
  | "ANNOUNCEMENT"
  /** A mailbox greeting played and our employee left a message. Nobody picked up. */
  | "VOICEMAIL_LEFT";

export interface RecordingClassification {
  kind: RecordingKind;
  /** Words our employee spoke, used for the thresholds and surfaced in logs. */
  employeeWords: number;
  /** Words the other track contained. */
  customerWords: number;
}

/** Up to this many employee words still count as "hallo? hallo? met Nand" rather than a message. */
const GREETING_WORD_LIMIT = 12;
/** Announcements and greetings are short loops; a longer other track means a person spoke. */
const AUTOMATED_WORD_LIMIT = 70;
/**
 * With our employee silent, this few words on the other track is a greeting that was hung up on
 * ("Ewoud Bleekemolen. Is op dit"), never a conversation. Personalised busy greetings are often
 * cut off before the recognisable phrase because the caller hangs up at once.
 */
const SILENT_EMPLOYEE_FRAGMENT_WORDS = 6;

/**
 * Network announcements: a stated unavailability, busy condition, or queue message. Each pattern
 * requires the negative or the automated wording so "ik ben nu beschikbaar" never matches.
 */
const NETWORK_PATTERNS: readonly RegExp[] = [
  /\b(op dit moment|momenteel|tijdelijk|helaas|nu)\s+niet\s+(bereikbaar|beschikbaar)\b/u,
  /\bis\s+(op dit moment\s+|momenteel\s+|nu\s+)?in gesprek\b/u,
  // A busy greeting cut off by the caller hanging up: "… is op dit" / "… is op dit moment".
  /\bis\s+op\s+dit(\s+moment)?\s*\.?\s*$/u,
  /\b(niet|geen)\s+(bereikbaar|beschikbaar|in gebruik|aangesloten|toegekend)\b/u,
  /\bniet\s+(worden\s+|kan\s+worden\s+)?bereikt\b/u,
  /\b(wordt|is)\s+(op dit moment\s+|momenteel\s+)?niet\s+(beantwoord|opgenomen)\b/u,
  /\bgeen gehoor\b/u,
  /\bbuiten gebruik\b/u,
  /\bprobeer(t)?\s+(u\s+)?het\s+(later|straks|op een ander moment|nog eens|opnieuw)\b/u,
  /\b(al\s+)?onze medewerkers zijn\s+(bezet|in gesprek)\b/u,
  /\bu wordt\s+(zo|zo spoedig mogelijk|zo snel mogelijk)\s+(geholpen|doorverbonden|te woord gestaan)\b/u,
  /\bblijft u aan de lijn\b/u,
  /\b(person|number|subscriber|party)\s+you\s+(are calling|have (dialed|dialled|called)|called)\b/u,
  /\b(is\s+)?(not available|unavailable|cannot be reached|currently busy|on another call|not in service)\b/u,
  /\ball (of )?our (agents|operators|representatives) are (busy|currently busy)\b/u,
];

/** Mailbox greetings that invite a message. Mentioning a voicemail in passing does not match. */
const MAILBOX_PATTERNS: readonly RegExp[] = [
  /\b(de|het|mijn)\s+(voicemail|voice mail|antwoordapparaat|voicemailbox|mailbox)\s+van\b/u,
  /\bverbonden met\s+(de\s+|het\s+)?(voicemail|voice mail|antwoordapparaat|voicemailbox|mailbox)\b/u,
  /\bwelkom bij\s+(de\s+)?(voicemail|voice mail|voicemailbox)\b/u,
  /\bspreek\s+(uw|een|je|iets|hier|dan)\b.{0,40}\b(in|bericht|boodschap)\b/u,
  /\b(bericht|boodschap)\b.{0,30}\b(inspreken|achterlaten|in te spreken|achter te laten)\b/u,
  /\blaat\s+(een|uw|je)\s+(bericht|boodschap)\s+achter\b/u,
  /\bna de\s+(piep|toon|pieptoon|het signaal|signaal)\b/u,
  /\b(you have reached|you've reached)\s+(the\s+)?(voicemail|mailbox)\b/u,
  /\bleave\s+(a|your)\s+message\b/u,
  /\bafter the\s+(tone|beep)\b/u,
];

/**
 * Dialogue a machine never produces: offers and requests to the caller that need an answer. A
 * recorded greeting does make promises ("ik bel je terug"), so promises are deliberately absent.
 * Any of these on the other track means a person was there, whatever else the track contained.
 */
const DIALOGUE_MARKERS: readonly RegExp[] = [
  /\b(kan ik|zal ik|met wie|wacht even|momentje|ogenblikje|zegt u het maar)\b/u,
  /\b(met wie spreek ik|waarmee kan ik|hoe kan ik)\b/u,
];

/**
 * Signs of a person answering: greetings and acknowledgements, an introduction ("met Monique",
 * but not "met de voicemail"), or a question put to the caller. A network announcement never
 * contains them, but a personal mailbox greeting often starts with "Hoi, met Kitty …" and may ask
 * "Wilt u een bericht achterlaten?", so they only veto the network patterns.
 */
const PERSON_MARKERS: readonly RegExp[] = [
  /\b(hoi|hallo|hé|hey|ja|nee|oké|ok|okay|prima|doei|dag|daag|hoor|joh)\b/u,
  /\b(goedemorgen|goedemiddag|goedenavond|goedendag|goeiemorgen|goeiemiddag|goeienavond|goeiedag|good (morning|afternoon|evening))\b/u,
  /\bmet\s+(?!de\b|het\b|een\b|uw\b|je\b|jouw\b|jullie\b|ons\b|onze\b|mijn\b|dit\b|deze\b)\p{L}/u,
  /\?/u,
];

export function classifyRecording(
  turns: readonly TranscriptTurn[],
  employeeChannel: 0 | 1,
): RecordingClassification {
  const customerChannel = employeeChannel === 0 ? 1 : 0;
  const employeeText = channelText(turns, employeeChannel);
  const customerText = channelText(turns, customerChannel);
  const employeeWords = wordCount(employeeText);
  const customerWords = wordCount(customerText);
  const result = (kind: RecordingKind): RecordingClassification => ({ customerWords, employeeWords, kind });

  const customer = customerText.toLocaleLowerCase("nl-NL");
  if (employeeWords === 0 && customerWords > 0 && customerWords <= SILENT_EMPLOYEE_FRAGMENT_WORDS) return result("ANNOUNCEMENT");
  const automatedLength = customerWords > 0 && customerWords <= AUTOMATED_WORD_LIMIT;
  const dialogue = DIALOGUE_MARKERS.some((pattern) => pattern.test(customer));
  if (!automatedLength || dialogue) return result("CONVERSATION");

  const person = PERSON_MARKERS.some((pattern) => pattern.test(customer));
  const network = !person && NETWORK_PATTERNS.some((pattern) => pattern.test(customer));
  const mailbox = MAILBOX_PATTERNS.some((pattern) => pattern.test(customer));
  if (!network && !mailbox) return result("CONVERSATION");

  if (employeeWords <= GREETING_WORD_LIMIT) return result("ANNOUNCEMENT");
  // A message is only "left" when the mailbox spoke first and said nothing after the employee.
  if (mailbox && employeeSpokeLast(turns, customerChannel)) return result("VOICEMAIL_LEFT");
  return result("CONVERSATION");
}

function employeeSpokeLast(turns: readonly TranscriptTurn[], customerChannel: 0 | 1): boolean {
  const lastCustomerEnd = Math.max(...turns.filter((turn) => turn.channel === customerChannel).map((turn) => turn.end));
  const lastEmployeeEnd = Math.max(-1, ...turns.filter((turn) => turn.channel !== customerChannel).map((turn) => turn.end));
  return lastEmployeeEnd > lastCustomerEnd;
}

/** Dutch Call title for a recording that was not a conversation. */
export function nonConversationTitle(kind: Exclude<RecordingKind, "CONVERSATION">, customerText: string): string {
  if (kind === "VOICEMAIL_LEFT") return "Voicemail ingesproken";
  const lower = customerText.toLocaleLowerCase("nl-NL");
  if (/\bin gesprek\b|\bbusy\b|\banother call\b|\bbezet\b/u.test(lower)) return "Niet opgenomen: in gesprek";
  if (MAILBOX_PATTERNS.some((pattern) => pattern.test(lower))) return "Niet opgenomen: voicemail";
  if (/\bis\s+op\s+dit(\s+moment)?\s*\.?\s*$/u.test(lower)) return "Niet opgenomen: in gesprek";
  if (!NETWORK_PATTERNS.some((pattern) => pattern.test(lower))) return "Niet opgenomen: geen gesprek";
  return "Niet opgenomen: niet bereikbaar";
}

export function channelText(turns: readonly TranscriptTurn[], channel: 0 | 1): string {
  return turns.filter((turn) => turn.channel === channel).map((turn) => turn.text).join(" ");
}

function wordCount(text: string): number {
  return text.split(/\s+/u).filter((token) => /\p{L}|\p{N}/u.test(token)).length;
}
