// What the agent is told about the steps, and how it answers back.
//
// The writer only ever saw the step it was prompted with. A note sent in
// the chat mid-extract got "I already extracted it" and an offer to run the
// rest of the process its own way, not the method's. So every chat message
// and every stage prompt carries this note: the eight steps as the rail shows
// them, which is running, and what the agent may do about them.
//
// It answers with a line of its own at the end of a reply -- "AnkiEngine:
// done extract", "AnkiEngine: run organize" -- which the app checks against
// the folder before acting. A line of text rather than a tool, so it works
// the same for every agent, the embedded OpenRouter loop included. No
// imports but types, so the tests run it as it is.
//
// When the deck is in Anki the note says so, where the agent can read every
// card there in full (.anki-cards.json, written just before), and how it
// proposes a change to one: anki-edits.json, then "AnkiEngine: edit anki".
// The app shows the person each change before and after; nothing the agent
// writes reaches Anki on its own (src/sidecar/anki-edits.ts).

import type { StageId } from '../../../dist/pipeline/index.js';

export const STAGES: readonly StageId[] = ['extract', 'inventory review', 'organize', 'plan review', 'cards', 'deck preview', 'audit', 'deliver'];

export type StepState = 'done' | 'running' | 'next' | 'not yet';

export interface Step {
  stage: StageId;
  state: StepState;
  /** What finishing it means, said once: the file a writing step leaves, the person's read of a review. */
  about: string;
}

/** The deck in Anki, as the app read it just now into .anki-cards.json. */
export interface InAnki {
  /** As Anki spells it. */
  deck: string;
  /** Notes in it, subdecks included. */
  total: number;
}

/** The note's paragraph on the cards already in Anki: where they are, and the one way to change them. */
export function ankiEditsNote(anki: InAnki): string {
  const notes = anki.total === 1 ? 'one note' : `${anki.total} notes`;
  return [
    `This deck is in Anki already: ${anki.deck} holds ${notes}, subdecks included. Every one, in full -- its noteId, note type, every field, its tags, and how many of its cards are studied -- is in .anki-cards.json in the course folder, read from Anki just now. Read it before saying anything about a card that is in Anki.`,
    'Nothing you write changes Anki by itself. To change cards that are already there -- when the person asks, when a verdict fixes a card that is in Anki, or when a file added later shows a card there is wrong -- write anki-edits.json in the course folder:',
    '  {"edits": [{"noteId": <from .anki-cards.json>, "fields": {"<field name>": "<its whole new text>"}, "tags": [<the whole new list; leave out when tags do not change>], "why": "<one sentence, for the person>"}]}',
    'Name only the fields that change, by the names .anki-cards.json gives them, each with its whole new text in the same HTML and conventions as the rest. Keep each cloze number as it is: taking one out leaves that card blank in Anki with its reviews, and adding one makes a new card. No new images. A card changed this way keeps its reviews; a reworded copy in deck.json would reach Anki as a second card instead. So for a card that is in Anki, do not change deck.json yourself -- the app changes it with Anki, once the person has said yes -- except when applying verdicts, where deck.json is changed as the verdict says and the edit also goes into anki-edits.json. A card that should go from Anki altogether stays there: say which, and the person deletes it in Anki.',
    'Then end your reply with the line  AnkiEngine: edit anki  -- the app shows the person every change, before and after, and only the ones they tick go into Anki.',
  ].join('\n');
}

/**
 * The note: where the deck stands, and how to move it. `added` names files
 * the person added after the deck's steps ran: the steps run again on just
 * those, adding to each file rather than starting over. `anki`, when the
 * deck is in Anki, adds how the cards there are read and changed.
 */
export function stepsNote(steps: Step[], deck: string, added: string[] = [], anki: InAnki | null = null): string {
  const running = steps.find((s) => s.state === 'running');
  const next = steps.find((s) => s.state === 'next');
  const lines = steps.map((s, i) => `  ${i + 1}. ${s.stage} — ${s.state}${s.state === 'done' || s.state === 'running' ? '' : ` (${s.about})`}`);
  return [
    `[From the AnkiEngine app, not typed by the person.] The person makes this deck${deck ? ` (${deck})` : ''} in eight steps, shown in the app's sidebar. The app starts each step itself and shows the person what a step wrote before the next one begins:`,
    ...lines,
    ...(added.length
      ? [`Files added to this deck after its steps ran: ${added.join(', ')}. The steps run again on those alone, each adding to its file -- inventory.md, plan.md, deck.json -- and leaving what is there as it is; the cards already written may be in Anki.`]
      : []),
    running ? `Running now: ${running.stage}.` : next ? `Nothing is running; next is ${next.stage}.` : 'Nothing is running.',
    'Keep to the step in front of you. Do not start another step\'s work on your own, and do not redo a step that is done unless the person asks.',
    'You can move the sidebar by ending your reply with a line of its own, one per action:',
    '  AnkiEngine: done <step>  — that step is finished. A writing step counts only if its file is in the course folder; a review step only when the person has said, here, that it is right.',
    '  AnkiEngine: run <step>   — start the step that is next, when the person wants to go on.',
    'The app checks each line against the folder, does it or says why not, and shows the person what happened.',
    ...(anki ? [ankiEditsNote(anki)] : []),
  ].join('\n');
}

/** A line the agent ends a reply with: a step done or to run, or changes to cards in Anki to show the person. */
export type Directive = { verb: 'done' | 'run'; stage: StageId } | { verb: 'edit'; stage: 'anki' };

// The app asks for "AnkiEngine:" and still reads "APE:", the name it asked
// for before: an agent partway through a conversation keeps writing what the
// note it was first given said.
const LINE = /^[ \t>*_`]*(?:AnkiEngine|APE):[ \t]*(done|run|edit)[ \t]+(.+?)[ \t*_`.]*$/gim;

/** The directives a reply ends with, in order; a step name the app does not have is left out. */
export function directives(text: string): Directive[] {
  const out: Directive[] = [];
  for (const m of text.matchAll(LINE)) {
    const verb = m[1]!.toLowerCase();
    const name = m[2]!.toLowerCase().replace(/\s+/g, ' ').trim();
    if (verb === 'edit') {
      if (name === 'anki') out.push({ verb: 'edit', stage: 'anki' });
      continue;
    }
    const stage = STAGES.find((s) => s === name);
    if (stage) out.push({ verb: verb as 'done' | 'run', stage });
  }
  return out;
}

/** The reply as the person reads it: the directive lines are the app's to act on and report, not prose. */
export function withoutDirectives(text: string): string {
  return text.replace(LINE, '').replace(/\n{3,}/g, '\n\n').trimEnd();
}
