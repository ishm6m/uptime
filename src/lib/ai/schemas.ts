import { z } from "zod";

const level = z.enum(["low", "medium", "high"]);
const ids = z.array(z.string()).default([]);
const text = (max: number) => z.string().trim().min(1).max(max);

export const DiagnosisSchema = z.object({
  summary: text(600),
  plain_english: text(1200),
  impact: z.object({ description: text(800), known_affected: z.string().max(300).nullable().default(null) }),
  severity: z.enum(["low", "medium", "high", "critical"]),
  severity_reason: text(500),
  observed_facts: z.array(z.object({ statement: text(500), evidence: ids })).max(12).default([]),
  hypotheses: z.array(z.object({ cause: text(500), likelihood: level, evidence: ids })).max(8).default([]),
  investigation_steps: z.array(text(400)).max(10).default([]),
  recommended_action: text(600),
  confidence: level,
  confidence_reason: text(500),
  missing_information: z.array(text(300)).max(10).default([]),
  deployment_related: z.enum(["yes", "no", "unknown"]).default("unknown"),
});
export type Diagnosis = z.infer<typeof DiagnosisSchema>;

export const AnswerSchema = z.object({
  answer: text(3000),
  facts: z.array(z.object({ statement: text(500), evidence: ids })).max(12).default([]),
  hypotheses: z.array(text(500)).max(8).default([]),
  next_steps: z.array(text(400)).max(10).default([]),
  missing_information: z.array(text(300)).max(10).default([]),
});
export type Answer = z.infer<typeof AnswerSchema>;

/** Field list shown to the model; kept next to the schema so they never drift. */
export const DIAGNOSIS_SHAPE = `{
  "summary": string,                      // what happened, 1-2 sentences
  "plain_english": string,                // explanation for a non-developer
  "impact": { "description": string, "known_affected": string | null },  // null unless the evidence states who/what is affected
  "severity": "low" | "medium" | "high" | "critical",
  "severity_reason": string,
  "observed_facts": [{ "statement": string, "evidence": [evidence ids] }],   // only things directly visible in the evidence
  "hypotheses": [{ "cause": string, "likelihood": "low"|"medium"|"high", "evidence": [evidence ids] }],
  "investigation_steps": [string],
  "recommended_action": string,
  "confidence": "low" | "medium" | "high",
  "confidence_reason": string,
  "missing_information": [string],
  "deployment_related": "yes" | "no" | "unknown"
}`;

export const ANSWER_SHAPE = `{
  "answer": string,
  "facts": [{ "statement": string, "evidence": [evidence ids] }],
  "hypotheses": [string],
  "next_steps": [string],
  "missing_information": [string]
}`;
