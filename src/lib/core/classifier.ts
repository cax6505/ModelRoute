/**
 * Task Classifier — determines the task type of an incoming prompt.
 *
 * Three modes (controlled by CLASSIFIER_MODE env var):
 * 1. 'rules' — fast, deterministic regex/heuristic classification
 * 2. 'llm' — uses cheapest available model for classification
 * 3. 'hybrid' — rules first, LLM only if confidence is low
 *
 * SECURITY: In LLM mode, user input is placed in the user message role,
 * never concatenated into system instructions. This prevents prompt injection
 * from influencing the classification system prompt.
 */

import type { ClassificationResult, Message, TaskType } from "./types";
import { TASK_TYPES } from "./types";
import { logger } from "@/lib/logger";

const log = logger.child({ component: "classifier" });

// ─── Rules-Based Classifier ─────────────────────────────────

interface ClassificationRule {
  taskType: TaskType;
  /** Keywords that strongly indicate this task type */
  keywords: RegExp[];
  /** Patterns in the prompt structure */
  patterns: RegExp[];
  /** Weight multiplier for prompt length heuristic */
  lengthBias: "short" | "medium" | "long" | "any";
}

const CLASSIFICATION_RULES: ClassificationRule[] = [
  {
    taskType: "creative_writing",
    keywords: [
      /\b(write|compose|create|craft|draft)\s+(a\s+)?(story|poem|haiku|essay|blog|article|description|narrative|dialogue|script|limerick|sonnet)\b/i,
      /\b(creative|fiction|imaginative|original)\s+(writing|piece|work|story)\b/i,
      /\b(haiku|poem|short\s+story|flash\s+fiction|product\s+description|origin\s+story)\b/i,
    ],
    patterns: [
      /\b(once\s+upon|in\s+a\s+world|imagine)\b/i,
      /\b(tone|style|voice|mood|genre)\b/i,
      /\b(\d+-\d+\s*words?)\b/i,
    ],
    lengthBias: "any",
  },
  {
    taskType: "translation",
    keywords: [
      /\b(translate|translation|convert)\s+(this\s+)?(to|into|from)\s+\w+/i,
      /\b(in\s+(spanish|french|german|japanese|chinese|korean|portuguese|italian|russian|arabic|hindi))\b/i,
      /\b(locali[sz]e|locali[sz]ation|i18n)\b/i,
    ],
    patterns: [/\b(target\s+language|source\s+language)\b/i],
    lengthBias: "any",
  },
  {
    taskType: "code_generation",
    keywords: [
      /\b(implement|build|code|function|class|method|script|program|algorithm)\b/i,
      /\b(write\s+(a\s+)?(function|class|method|script|program|module|component|hook|query|api|endpoint))\b/i,
      /\b(typescript|javascript|python|java|rust|golang|sql|html|css|react|vue|angular)\b/i,
      /\b(api|endpoint|component|hook|module|package|library)\b/i,
    ],
    patterns: [
      /```/, // Code blocks in prompt
      /\b(def |function |class |const |let |var |import |from )\b/,
      /\b(return|if|else|for|while|switch)\b.*[{(]/,
    ],
    lengthBias: "any",
  },
  {
    taskType: "summarization",
    keywords: [
      /\b(summarize|summary|summarise|tldr|tl;dr|brief|overview|recap|condense|digest)\b/i,
      /\b(key\s*(points|takeaways|findings|ideas))\b/i,
      /\b(in\s*(short|brief|a\s*nutshell))\b/i,
    ],
    patterns: [/\b(bullet\s*points?|numbered\s*list)\b/i],
    lengthBias: "long",
  },
  {
    taskType: "extraction",
    keywords: [
      /\b(extract|parse|find\s+all|identify|list\s+all|pull\s+out|get\s+the)\b/i,
      /\b(structured|json|csv|table|data|fields?|entities?|values?)\b/i,
    ],
    patterns: [
      /\b(from\s+(this|the|following)\s+(text|data|document|log|email))\b/i,
      /\breturn\s+(as\s+)?(json|structured|a\s+table)\b/i,
    ],
    lengthBias: "any",
  },
  {
    taskType: "reasoning",
    keywords: [
      /\b(explain|analyze|analyse|compare|evaluate|assess|reason|deduce|infer|prove|solve)\b/i,
      /\b(why|how\s+does|what\s+causes|what\s+if|trade-?offs?|pros?\s+and\s+cons?)\b/i,
      /\b(logic|mathematical|proof|theorem|hypothesis|estimate|calculate)\b/i,
    ],
    patterns: [
      /\b(step\s+by\s+step|show\s+(your\s+)?work|reasoning)\b/i,
      /\d+\s*[\+\-\*\/\^]\s*\d+/, // Math expressions
    ],
    lengthBias: "medium",
  },
  {
    taskType: "simple_qa",
    keywords: [
      /^(what|who|when|where|which|how\s+many|how\s+much|is|are|does|do|can|will)\b/i,
      /\b(definition|meaning|difference\s+between)\b/i,
    ],
    patterns: [
      /\?$/, // Ends with question mark
    ],
    lengthBias: "short",
  },
];

const LANGUAGES =
  "spanish|french|german|italian|portuguese|dutch|russian|ukrainian|polish|turkish|arabic|hebrew|hindi|telugu|tamil|bengali|urdu|japanese|chinese|mandarin|korean|vietnamese|thai|indonesian|swedish|norwegian|danish|finnish|greek|czech|romanian|hungarian|english|latin";

const TRANSLATION_REQUEST = new RegExp(
  `\\btranslat(e|ion)\\b|\\b(convert|say|write|put|rewrite)\\b.{0,60}\\b(in|to|into)\\s+(${LANGUAGES})\\b`,
  "i",
);

const CODE_REQUEST =
  /^(?:please\s+|can you\s+|could you\s+)?(?:write|create|build|implement|generate|make|fix|debug|refactor|code|convert|rewrite|optimi[sz]e|add|develop)\b.{0,80}?\b(?:function|class|method|(?:python|bash|shell|node|js|javascript|typescript|sql|deploy\w*|build)\s+script|script\s+(?:that|to|which)|program|algorithm|(?:sql|graphql|database)\s+query|regex|regular expression|unit tests?|react component|component|hook|endpoint|middleware|http client|cli)\b/i;

/**
 * Classify a prompt using rule-based heuristics.
 */
export function classifyWithRules(prompt: string): ClassificationResult {
  const normalizedPrompt = prompt.trim();

  // Explicit task verbs are stronger evidence than generic question words.
  // Code comes first: "write a script to extract emails" asks for code.
  if (CODE_REQUEST.test(normalizedPrompt)) {
    return { taskType: "code_generation", confidence: 0.95, method: "rules" };
  }
  if (TRANSLATION_REQUEST.test(normalizedPrompt)) {
    return { taskType: "translation", confidence: 0.98, method: "rules" };
  }
  if (
    /\b(write|compose|create|craft|draft)\b/i.test(normalizedPrompt) &&
    /\b(story|poem|haiku|essay|narrative|dialogue|screenplay|limerick|sonnet|taglines?|slogans?|poetic names?)\b/i.test(
      normalizedPrompt,
    )
  ) {
    return { taskType: "creative_writing", confidence: 0.96, method: "rules" };
  }
  if (
    /\b(extract|parse|find|identify|list|pull out|get)\b/i.test(
      normalizedPrompt,
    ) &&
    /\b(email|date|timestamp|order|total|field|entity|product|quantity|json|csv|table|log)\b/i.test(
      normalizedPrompt,
    )
  ) {
    return { taskType: "extraction", confidence: 0.95, method: "rules" };
  }
  if (
    /\b(summarize|summarise|summary|condense|recap|digest|key points|main conclusions)\b/i.test(
      normalizedPrompt,
    )
  ) {
    return { taskType: "summarization", confidence: 0.95, method: "rules" };
  }
  if (
    /\b(help me (think|decide|organize|organise)|not sure what (approach|to do)|what should i do next|tell me something useful)\b/i.test(
      normalizedPrompt,
    )
  ) {
    return { taskType: "general", confidence: 0.9, method: "rules" };
  }

  const scores: Map<TaskType, number> = new Map();

  // Initialize all task types with 0
  for (const tt of TASK_TYPES) {
    scores.set(tt, 0);
  }

  const promptLength = prompt.length;
  const promptLower = prompt.toLowerCase();

  for (const rule of CLASSIFICATION_RULES) {
    let score = 0;

    // Keyword matching (high weight)
    for (const keyword of rule.keywords) {
      if (keyword.test(promptLower)) {
        score += 3;
      }
    }

    // Pattern matching (medium weight)
    for (const pattern of rule.patterns) {
      if (pattern.test(prompt)) {
        score += 2;
      }
    }

    // Length bias
    if (rule.lengthBias === "short" && promptLength < 100) {
      score += 1;
    } else if (
      rule.lengthBias === "medium" &&
      promptLength >= 100 &&
      promptLength <= 500
    ) {
      score += 1;
    } else if (rule.lengthBias === "long" && promptLength > 500) {
      score += 1;
    }

    scores.set(rule.taskType, (scores.get(rule.taskType) ?? 0) + score);
  }

  // Find highest scoring task type
  let bestType: TaskType = "general";
  let bestScore = 0;
  let totalScore = 0;

  for (const [taskType, score] of scores.entries()) {
    totalScore += score;
    if (score > bestScore) {
      bestScore = score;
      bestType = taskType;
    }
  }

  // Length alone says nothing about the task, so ask for a real match.
  if (bestScore < 2) {
    return { taskType: "general", confidence: 0.2, method: "rules" };
  }
  const confidence = Math.min(bestScore / totalScore, 1);

  return {
    taskType: bestType,
    confidence: Math.round(confidence * 100) / 100,
    method: "rules",
  };
}

// ─── LLM-Based Classifier ───────────────────────────────────

const CLASSIFIER_SYSTEM_PROMPT = `You are a task classifier for an LLM routing system. Your job is to classify the user's prompt into exactly one of these task types:

- code_generation: Writing, debugging, or explaining code
- summarization: Condensing longer text into key points
- extraction: Pulling structured data from unstructured text
- creative_writing: Stories, poems, descriptions, marketing copy
- reasoning: Logic, math, analysis, comparisons, step-by-step thinking
- simple_qa: Factual questions with short answers
- translation: Converting text between languages
- general: Anything that doesn't clearly fit the above

Respond with ONLY a JSON object in this exact format, nothing else:
{"taskType": "<type>", "confidence": <0.0-1.0>}

Do not include any explanation, markdown formatting, or additional text.`;

/**
 * Classify a prompt using an LLM call.
 * Uses structured message roles to prevent prompt injection.
 */
export type AskModel = (messages: Message[]) => Promise<string>;

export async function classifyWithLLM(
  prompt: string,
  ask: AskModel,
): Promise<ClassificationResult> {
  // SECURITY: User input is in the user role, not concatenated into system instructions
  const messages: Message[] = [
    { role: "system", content: CLASSIFIER_SYSTEM_PROMPT },
    { role: "user", content: `Classify this prompt:\n\n${prompt}` },
  ];

  try {
    const reply = await ask(messages);
    // Models sometimes wrap the object in a code fence.
    const parsed = JSON.parse(reply.match(/\{[^{}]*\}/)?.[0] ?? reply);

    if (
      parsed.taskType &&
      TASK_TYPES.includes(parsed.taskType) &&
      typeof parsed.confidence === "number"
    ) {
      return {
        taskType: parsed.taskType as TaskType,
        confidence: Math.min(Math.max(parsed.confidence, 0), 1),
        method: "llm",
      };
    }

    log.warn("LLM classifier returned an invalid format; using rules");
    return classifyWithRules(prompt);
  } catch (error) {
    log.warn("LLM classification failed, falling back to rules", {
      error: error instanceof Error ? error.message : "Unknown",
    });
    return classifyWithRules(prompt);
  }
}

// ─── Hybrid Classifier ──────────────────────────────────────

const HYBRID_CONFIDENCE_THRESHOLD = 0.5;

/**
 * Hybrid classifier: rules first, LLM only if rules confidence is too low.
 */
export async function classifyHybrid(
  prompt: string,
  ask: AskModel,
): Promise<ClassificationResult> {
  const rulesResult = classifyWithRules(prompt);

  if (rulesResult.confidence >= HYBRID_CONFIDENCE_THRESHOLD) {
    return rulesResult;
  }

  log.info("Rules confidence too low, using LLM classifier", {
    rulesTaskType: rulesResult.taskType,
    rulesConfidence: rulesResult.confidence,
  });

  const llmResult = await classifyWithLLM(prompt, ask);
  return {
    ...llmResult,
    method: "hybrid",
  };
}

/**
 * Main classification entry point.
 * Routes to the appropriate classifier based on mode.
 */
export async function classify(
  prompt: string,
  mode: "rules" | "llm" | "hybrid",
  ask?: AskModel,
): Promise<ClassificationResult> {
  if (mode === "rules" || !ask) return classifyWithRules(prompt);
  return mode === "llm"
    ? classifyWithLLM(prompt, ask)
    : classifyHybrid(prompt, ask);
}
