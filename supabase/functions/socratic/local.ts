// Socratic 1 with a model on the owner's own computer (Muse Glimmer, 2026-12-17). docs/SOCRATIC.md, "Models, testers and the local model".
// Pure functions only: what the local model is told, and how the site works out the progress line when the model leaves it out.
// The tests that led here: 20 made-up student messages, a 13-turn made-up conversation, and the owner's blind comparison.

export const LOCAL = "muse-glimmer";
export const LOCAL_LABEL = "Muse Glimmer";
export const ONLINE_MS = 45_000;   // the laptop counts as on while its last sign of life is younger than this
export const LOCAL_PARAMS = { temperature: 1.0, top_p: 0.95, top_k: 64, max_tokens: 4000, chat_template_kwargs: { reasoning_strength: "low" } };
const MAX_HISTORY_CHARS = 90_000;   // about 30,000 tokens; the laptop's window is 49,152 with the bank, the reminder and the reply

type P = { pid: string; difficulty: number; opener: boolean; concepts: string[]; catalog: string; prompt: string; solution: string; rubric: string; scaffolds: string; extensions: string; misconceptions: string; answer: Record<string, unknown> | null };
type B = { title: string; topic: string; concepts: string[]; problems: P[] };
type S = { served: Record<string, any>; current_pid: string | null };

const openPid = (s: S) => (s.current_pid && s.served[s.current_pid]?.status === "open" ? s.current_pid : null);

// The owner's rule (2026-12-17): the verdict first, then what to change; never open by repeating the student. Each line is swapped only when
// the prompt in force still has it, so an edited prompt is respected; the reminder below carries the rule either way.
const SWAPS: [string, string][] = [
  ["Acknowledge what the student actually said, in their words, not a generic \"great job.\"", "When the student has answered, the first sentence is the verdict: right, partly right or not right, with the specific reason, not a generic \"great job.\" Never open by restating the answer (\"You said...\", \"You wrote...\"): the student knows what they wrote."],
  ["Acknowledge what they said in one plain sentence, choose", "Respond to it in one short plain sentence without repeating it back, choose"],
  ["Name the specific error, quoting the student's own words, and ask", "Say that it is not right, name the specific error directly, and ask"],
  ["name the error in their words, then one scaffold", "say so and name the error, then one scaffold"],
  ["Quote the student when naming an error, one scaffold at a time on wrong qualitative answers.", "Name the error directly, one scaffold at a time on wrong qualitative answers."],
];
const swap = (text: string) => SWAPS.reduce((t, [a, b]) => t.split(a).join(b), text);

// A local model reads slowly (about 150 tokens a second on the owner's Mac), so the bank goes over once as questions only, and the full
// record of a problem (solution, rubric, scaffolds) is put in the reminder while that problem is in play.
export function localSystem(prompt: string, bank: B): string {
  const lines = [swap(prompt), "", `# Problem bank: ${bank.title}`, `Topic: ${bank.topic}`, `Concepts to cover: ${bank.concepts.join(", ")}`,
    "Difficulty scale: 1 recall · 2 apply one idea · 3 compare two ideas · 4 weigh competing effects · 5 synthesize or evaluate a claim",
    "Only the questions are listed here. The solution, rubric, scaffolds and misconceptions of the problem in play are in the reminder at the end of the conversation.", ""];
  for (const p of bank.problems) lines.push(`## ${p.pid}  (difficulty ${p.difficulty}${p.opener ? ", opener" : ""}; concepts: ${p.concepts.join(", ")})`, `catalog: ${p.catalog}`, `prompt: ${p.prompt}`, "");
  return lines.join("\n");
}

const STYLE = `How to open your reply. If the student answered, the first sentence tells them how they did: right, partly right, or not right, and what decides it. Then what to change or add, if anything. Then one question or the next problem. Do not begin with "You said", "You wrote", "You say" or any retelling of their answer; it wastes their time. If they did not answer (a question, "I don't know", a request), respond to that directly. Examples of openings: "That's right, and the O–H is the reason." "Not quite: the two masses are nearly equal, so mass can't explain it." "Hydrogen bonding is the right idea, but I need the reasoning."

A wrong number is never sent back for another try: in this same reply say it is not right, show where it went wrong and the correct value, then pose a different problem.`;

export function localReminder(reminder: string, s: S, bank: B): string {
  const cur = openPid(s), p = bank.problems.find((x) => x.pid === cur), out = [swap(reminder), "", STYLE];
  if (p) {
    out.push("", `The problem in play, ${p.pid} (difficulty ${p.difficulty}). The student sees only its prompt.`, `prompt: ${p.prompt}`);
    if (p.answer) out.push(`answer: ${JSON.stringify(p.answer)}`);
    out.push(`solution: ${p.solution}`, `rubric:\n${p.rubric}`, `scaffolds:\n${p.scaffolds}`);
    if (p.misconceptions) out.push(`misconceptions:\n${p.misconceptions}`);
  }
  out.push("", "When you pose a problem, copy its prompt from the bank word for word.",
    "Every reply ends with the hidden state line, also when you stay on the same problem and only ask a question. A reply without it is incomplete." +
    (p ? ` If you stay on the current problem, the last line is exactly: <<state pid=${p.pid} status=open difficulty=${p.difficulty} flag=none>>` : ""));
  return out.join("\n");
}

// The whole request for one reply. history: the conversation as the model should see it, oldest first, ending with the student's message.
// The first two entries (the hidden note and the written opening) always stay; only a very long conversation loses its oldest turns after them.
export function localMessages(system: string, history: { role: string; content: string }[], reminder: string | null) {
  let h = history.slice();
  const size = (xs: typeof h) => xs.reduce((a, m) => a + m.content.length, 0);
  while (size(h) > MAX_HISTORY_CHARS && h.length > 6) h = [...h.slice(0, 2), ...h.slice(4)];
  return [{ role: "system", content: system }, ...h, ...(reminder ? [{ role: "system", content: reminder }] : [])];
}

// ---------- the progress line ----------
const norm = (t: string) => t.replace(/\\ce|\\text|[^A-Za-z0-9]/g, "").toLowerCase();
export function posedProblem(bank: B, text: string, notPid: string | null): P | null {   // a newly posed problem is recognised by the first words of its question
  const n = norm(text);
  return bank.problems.find((p) => { const k = norm(p.prompt).slice(0, 60); return p.pid !== notPid && k.length >= 20 && n.includes(k); }) || null;
}
export type Ask = { messages: { role: string; content: string }[]; schema: unknown };
// Works out what the reply did. Returns the state, or one short question for the model when only it can tell (was the answer accepted?).
// own: the state line the model wrote, if any. verdict: the answer to that question; undefined when it has not been asked, null when it failed.
export function resolveState(bank: B, s: S, student: string, text: string, own: any, verdict?: string | null): { state: any } | { ask: Ask } {
  const cur = openPid(s), next = posedProblem(bank, text, cur), first = !Object.keys(s.served).length;
  const known = (pid: unknown) => bank.problems.some((p) => p.pid === pid);
  const okStatus = (x: unknown) => ["open", "credited", "revealed"].includes(String(x));
  if (own && known(own.pid) && okStatus(own.status)) {
    const agrees = next ? own.pid === next.pid : own.pid === cur || !cur;
    const closes = !cur || own.pid === cur || (own.prev?.pid === cur && ["credited", "revealed", "skipped"].includes(own.prev.status));
    if (agrees && closes) return { state: first && !own.level ? { ...own, level: Math.min(4, Number(own.difficulty) || 2) } : own };
  }
  const base = next ? { pid: next.pid, status: "open", difficulty: next.difficulty, flag: "none" } : null;
  if (!cur) return { state: base ? { ...base, ...(first ? { level: Math.min(4, next!.difficulty) } : {}) } : null };
  const p = bank.problems.find((x) => x.pid === cur);
  if (!p) return { state: base };
  if (verdict === undefined) {
    const q = `A chemistry tutor is working on one problem with a student. Decide what the tutor's reply did with that problem.\n\nPROBLEM: ${p.prompt}\n\nCORRECT SOLUTION: ${p.solution}\n\nSTUDENT SAID: ${student}\n\nTUTOR REPLIED: ${text}\n\nChoose one verdict. "credited": the tutor accepted the student's answer as correct. "revealed": the student was wrong or stuck and the tutor gave the correct answer or full solution. "open": the tutor asked the student to keep working on this same problem, or only explained a concept, without accepting an answer or giving the solution.`;
    return { ask: { messages: [{ role: "user", content: q }], schema: { type: "object", properties: { verdict: { type: "string", enum: next ? ["credited", "revealed"] : ["credited", "revealed", "open"] } }, required: ["verdict"], additionalProperties: false } } };
  }
  const v = verdict && okStatus(verdict) ? verdict : "open";
  if (base) return { state: { ...base, prev: { pid: cur, status: v === "open" ? "revealed" : v } } };   // it moved on without a clear verdict: not credited
  return { state: { pid: cur, status: v, difficulty: p.difficulty, flag: "none" } };
}
export function stateLine(state: any): string {
  return `<<state pid=${state.pid} status=${state.status} difficulty=${state.difficulty} flag=${state.flag || "none"}${state.level ? ` level=${state.level}` : ""}${state.prev?.pid ? ` prev=${state.prev.pid}:${state.prev.status}` : ""}>>`;
}
// Banks may write formulas as bare \ce{...} (BANK-FORMAT.md), and a model that copies a prompt word for word copies that too; the page draws
// math only between dollar signs. This puts them around every \ce{...} or \pu{...} that is not already inside math or code.
export function dollars(t: string): string {
  if (!t || !/\\(ce|pu)\{/.test(t)) return t;
  const skip = /\$\$[\s\S]*?\$\$|\$[^$\n]+\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|`[^`\n]+`/y, cmd = /\\(?:ce|pu)\{/y;
  let out = "", i = 0;
  while (i < t.length) {
    skip.lastIndex = i; const m = skip.exec(t);
    if (m) { out += m[0]; i += m[0].length; continue; }
    cmd.lastIndex = i; const c = cmd.exec(t);
    if (c) {
      let j = i + c[0].length, depth = 1;
      while (j < t.length && depth) { if (t[j] === "{") depth++; else if (t[j] === "}") depth--; j++; }
      if (!depth) { out += "$" + t.slice(i, j) + "$"; i = j; continue; }   // still being written: left alone until the closing brace arrives
    }
    out += t[i++];
  }
  return out;
}

export const visible = (raw: string) => raw.replace(/\s*<<[\s\S]*$/, "").replace(/\s*<$/, "");   // what may be shown while the hidden line is still being written

export async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
export function sameText(a: string, b: string): boolean { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
